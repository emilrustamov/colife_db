import { getPool, query } from './db.js';
import { detectLangFromTranscript } from './reply.js';
import { rememberShownCatalogFromText } from './searchApartment.js';

/**
 * @param {object} row
 * @returns {Promise<void>}
 */
export async function upsertChat(row) {
  if (!getPool()) return;
  await query(
    `INSERT INTO ol_bot_chats
      (portal_id, bot_id, chat_id, dialog_id, deal_id, started_at, ended_at, messages_count, duration_sec,
       first_response_sec, avg_response_sec, max_response_sec, escalated, escalate_reason,
       escalate_bucket, credits, tags, category, line_id, is_sandbox)
     VALUES
      (:portal_id, :bot_id, :chat_id, :dialog_id, :deal_id, :started_at, :ended_at, :messages_count, :duration_sec,
       :first_response_sec, :avg_response_sec, :max_response_sec, :escalated, :escalate_reason,
       :escalate_bucket, :credits, :tags, :category, :line_id, :is_sandbox)
     ON DUPLICATE KEY UPDATE
       portal_id=COALESCE(VALUES(portal_id), portal_id),
       bot_id=COALESCE(VALUES(bot_id), bot_id),
       dialog_id=COALESCE(VALUES(dialog_id), dialog_id),
       deal_id=COALESCE(VALUES(deal_id), deal_id),
       ended_at=VALUES(ended_at),
       messages_count=VALUES(messages_count),
       duration_sec=VALUES(duration_sec),
       first_response_sec=VALUES(first_response_sec),
       avg_response_sec=VALUES(avg_response_sec),
       max_response_sec=VALUES(max_response_sec),
       escalated=VALUES(escalated),
       escalate_reason=VALUES(escalate_reason),
       escalate_bucket=VALUES(escalate_bucket),
       credits=VALUES(credits),
       tags=VALUES(tags),
       category=VALUES(category),
       is_sandbox=VALUES(is_sandbox)`,
    {
      ...row,
      portal_id: row.portal_id != null && row.portal_id !== '' ? Number(row.portal_id) : null,
      bot_id: row.bot_id != null && row.bot_id !== '' ? Number(row.bot_id) : null,
      deal_id: row.deal_id != null && row.deal_id !== '' ? String(row.deal_id) : null,
      is_sandbox: row.is_sandbox ? 1 : 0,
    },
  );
}

/**
 * Persist one sandbox turn (user + assistant) without OL/CRM side effects.
 *
 * @param {object} payload
 * @returns {Promise<void>}
 */
export async function persistSandboxTurn(payload) {
  if (!getPool()) return;
  const chatId = String(payload.chatId || '');
  const dialogId = String(payload.dialogId || '');
  if (!chatId) return;

  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const existing = await query(
    `SELECT started_at, first_response_sec, messages_count
     FROM ol_bot_chats
     WHERE chat_id = :chat_id
     LIMIT 1`,
    { chat_id: chatId },
  );
  const prev = Array.isArray(existing) ? existing[0] : null;
  const prevCount = Number(prev?.messages_count || 0);
  const responseSec = payload.responseSec == null ? null : Number(payload.responseSec);
  const firstResponse =
    prev?.first_response_sec != null
      ? Number(prev.first_response_sec)
      : responseSec;

  await upsertChat({
    portal_id: payload.portalId,
    bot_id: payload.botId,
    chat_id: chatId,
    dialog_id: dialogId,
    deal_id: null,
    started_at: prev?.started_at || now,
    ended_at: now,
    messages_count: prevCount + 2,
    duration_sec: null,
    first_response_sec: firstResponse,
    avg_response_sec: responseSec,
    max_response_sec: responseSec,
    escalated: Boolean(payload.escalated),
    escalate_reason: payload.escalateReason || null,
    escalate_bucket: null,
    credits: 0,
    tags: payload.tags || null,
    category: payload.category || null,
    line_id: null,
    is_sandbox: true,
  });

  await insertMessage({
    chat_id: chatId,
    dialog_id: dialogId,
    role: 'user',
    body: String(payload.userText || '').slice(0, 5000),
    response_sec: null,
    credits: 0,
    meta_json: null,
    created_at: now,
  });

  await insertMessage({
    chat_id: chatId,
    dialog_id: dialogId,
    role: 'assistant',
    body: String(payload.reply || '').slice(0, 5000),
    response_sec: responseSec,
    credits: 0,
    meta_json: payload.meta ? JSON.stringify(payload.meta) : null,
    created_at: now,
  });
}

/**
 * @param {object} row
 * @returns {Promise<void>}
 */
export async function insertMessage(row) {
  if (!getPool()) return;
  await query(
    `INSERT INTO ol_bot_messages
      (chat_id, dialog_id, role, body, response_sec, credits, meta_json, created_at)
     VALUES
      (:chat_id, :dialog_id, :role, :body, :response_sec, :credits, :meta_json, :created_at)`,
    row,
  );
}

/**
 * Reload in-memory dialog state from ol_bot_* after process restart.
 *
 * @param {string} dialogId
 * @param {string|number|null|undefined} chatId
 * @param {import('./state.js').DialogState} state
 * @returns {Promise<boolean>}
 */
export async function restoreDialogFromDb(dialogId, chatId, state) {
  if (!getPool() || !state || state.extras?.restoredFromDb) return false;
  state.extras = state.extras || {};
  state.extras.restoredFromDb = true;

  const dialogKey = String(dialogId || '');
  const chatKey = chatId != null && chatId !== ''
    ? String(chatId)
    : dialogKey.replace(/^chat/i, '');
  if (!dialogKey && !chatKey) return false;

  try {
    const chats = await query(
      `SELECT deal_id, category, escalated, tags, credits
       FROM ol_bot_chats
       WHERE chat_id = :chat_id OR dialog_id = :dialog_id
       ORDER BY id DESC
       LIMIT 1`,
      { chat_id: chatKey, dialog_id: dialogKey },
    );
    const chat = Array.isArray(chats) ? chats[0] : null;
    if (chat?.deal_id) state.dealId = String(chat.deal_id);
    if (chat?.category) state.category = String(chat.category);
    if (chat?.tags && !state.activeScenario) state.activeScenario = String(chat.tags);
    if (Number(chat?.escalated) === 1) state.handedOff = true;

    const rows = await query(
      `SELECT role, body
       FROM ol_bot_messages
       WHERE chat_id = :chat_id OR dialog_id = :dialog_id
       ORDER BY id ASC
       LIMIT 60`,
      { chat_id: chatKey, dialog_id: dialogKey },
    );
    if (!Array.isArray(rows) || !rows.length) return Boolean(chat);

    if (!state.transcript.length) {
      for (const row of rows) {
        const body = String(row.body || '').trim();
        if (!body) continue;
        const role = /^(assistant|bot)$/i.test(String(row.role || '')) ? 'Bot' : 'User';
        state.transcript.push(`${role}: ${body}`);
      }
      if (state.transcript.length > 40) {
        state.transcript.splice(0, state.transcript.length - 40);
      }
    }

    for (const line of state.transcript) {
      rememberShownCatalogFromText(state, line);
    }

    if (!state.language) {
      state.language = detectLangFromTranscript(state.transcript);
    }
    if (state.activeScenario === 'short_term' || state.category === 'short_term') {
      const alreadyAsked = state.transcript.some(
        (line) => /^Bot: /i.test(String(line))
          && /(?:минимальн\p{L}*\s+срок|minimum\s+stay|30\s*days|от\s*30)/iu.test(String(line)),
      );
      if (alreadyAsked) {
        state.extras.shortTermNoticeSent = true;
      }
    }
    if (state.activeScenario === 'postponed' || state.category === 'postponed') {
      const alreadyAsked = state.transcript.some(
        (line) => /^Bot: /i.test(String(line))
          && /бронирован\p{L}*\s+становится\s+доступн|booking becomes available|можете ли заехать раньше|can you move in before/iu.test(
            String(line),
          ),
      );
      if (alreadyAsked) {
        state.extras.postponedNoticeSent = true;
      }
    }

    state.introduced = true;
    state.statusConnected = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} reason
 * @returns {'unknown'|'user_requested'|'rule'|null}
 */
export function bucketEscalateReason(reason) {
  const t = String(reason || '').toLowerCase();
  if (!t) return null;
  if (/(operator|human|manager|человек|оператор|менеджер)/i.test(t) && /(ask|request|хочу|позов|need|speak)/i.test(t)) {
    return 'user_requested';
  }
  if (/(rule|terminal|scenario|non_target|short_term|sharing|postponed|no_information|policy)/i.test(t)) {
    return 'rule';
  }
  if (/(know|answer|не знаю|no answer|kb|knowledge)/i.test(t)) return 'unknown';
  return 'rule';
}
