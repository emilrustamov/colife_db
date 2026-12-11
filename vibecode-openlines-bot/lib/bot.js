import { pickRelevantContext } from './kb.js';
import { warmApartmentsCache } from './catalog.js';
import { warmBotHandbooks } from './handbook.js';
import { refreshCatalogKb } from './refresh.js';
import { DialogStore } from './state.js';
import { buildSystemInstruction, loadToolSchemas, loadTemplate } from './templates.js';
import { executeTool } from './tools.js';
import {
  upsertChat,
  insertMessage,
  persistSandboxTurn,
  bucketEscalateReason,
  restoreDialogFromDb,
} from './analytics.js';
import {
  detectLang,
  FALLBACK_TEXT,
  OPERATOR_KEYBOARD,
  parseModelReply,
  shouldHandleMessageEvent,
  wantsOperator,
} from './reply.js';
import {
  enrichStateForLeave,
  extractUnitNumber,
  hydrateStateFromText,
  hydrateStateFromTranscript,
  isRobotOnlyMessage,
  languageSourceText,
  loadScenarioNames,
  looksLikeRobotTemplate,
  prepareClientAnswer,
} from './scenarios.js';
import { applyCatalogUnitToState, findByUnitNumber } from './tools.js';
import { getAiModel } from './settings.js';
import olBotConfig from '../config/ol-bot.js';
import {
  chatCompletions,
  getEvents,
  handoffToOperator,
  sendMessage,
} from './vibe.js';
import { crmWritesAllowed, writeChatStatus, writeLeaveSnapshot } from './crm.js';

/**
 * @param {object} result
 * @returns {object}
 */
function summarizeToolResult(result) {
  if (!result || typeof result !== 'object') return { ok: false };
  const out = {};
  if (result.error) out.error = result.error;
  if (result.ok != null) out.ok = result.ok;
  if (result.category) out.category = result.category;
  if (result.skipped) out.skipped = true;
  if (result.min_price != null) out.min_price = result.min_price;
  if (result.agentInstruction) out.agentInstruction = String(result.agentInstruction).slice(0, 240);
  if (Array.isArray(result.apartments)) {
    out.apartments = result.apartments.slice(0, 3).map((row) => ({
      id: row.apartment?.apartmentId,
      link: row.apartment?.link,
      price: row.apartment?.priceForPeriod ?? row.apartment?.price,
      period: row.apartment?.period,
      availableFrom: row.apartment?.availableFrom || '',
      area: row.apartment?.area,
      type: row.apartment?.type,
    }));
  }
  if (result.apartment) {
    out.apartment = {
      id: result.apartment.apartmentId,
      link: result.apartment.link,
      title: result.apartment.title,
      availableFrom: result.apartment.availableFrom || '',
      price: result.apartment.price,
      priceVariants: result.apartment.priceVariants,
      fitsMoveIn: result.apartment.fitsMoveIn,
      availabilityKnown: result.apartment.availabilityKnown,
    };
  }
  return out;
}

/**
 * @param {number} ms
 * @returns {number}
 */
function secFromMs(ms) {
  return Math.round(Math.max(0, Number(ms) || 0) / 10) / 100;
}

/**
 * @param {Array<object>} analysis
 * @param {string} type
 * @param {string} title
 * @param {number} durationSec
 * @param {unknown} content
 */
function pushAnalysis(analysis, type, title, durationSec, content) {
  analysis.push({
    type,
    title,
    duration_sec: durationSec,
    content: content == null ? null : content,
  });
}

/**
 * @typedef {object} BotConfig
 * @property {string} apiKey
 * @property {number|string} botId
 * @property {string} [model]
 * @property {number} [pollMs]
 * @property {number} [catalogRefreshMs]
 */

/**
 * @param {BotConfig} config
 */
export function createBotWorker(config) {
  const apiKey = config.apiKey;
  const botId = config.botId;
  const botDbId = config.botDbId != null ? Number(config.botDbId) : null;
  const portalId = config.portalId != null ? Number(config.portalId) : null;
  const botSlug = String(config.botSlug || botId || 'bot');
  const botCrmEnabled = config.crmEnabled !== false;
  const catalogSource = String(config.catalogSource || '').trim();
  const crmWebhook = String(config.crmWebhook || '').trim();
  const postponedFromDate = String(config.postponedFromDate || olBotConfig.postponedFromDate).trim();
  const currency = String(config.currency || '').trim();
  /** @type {string[]|null} */
  let allowedScenarios = Array.isArray(config.allowedScenarios) ? config.allowedScenarios.map(String) : null;
  const templateOpts = { botId: botDbId, postponedFromDate };
  const defaultModel = config.model || 'bitrix/bitrixgpt-5.5-thinking';
  let currentModel = defaultModel;
  const pollMs = config.pollMs || 3000;
  const catalogRefreshMs = config.catalogRefreshMs || 60 * 60 * 1000;
  const lineId = config.openlineId != null && String(config.openlineId) !== ''
    ? String(config.openlineId)
    : null;
  let offset;
  let stopped = false;
  let busy = false;
  let lastCatalogRefresh = null;
  const store = new DialogStore();
  /** @type {Set<string>} */
  const processedMessageIds = new Set();
  const log = [];
  /** @type {Map<string, {startedAt: number, responses: number[], credits: number, messages: number}>} */
  const chatMetrics = new Map();

  function pushLog(entry) {
    log.push({ ...entry, at: new Date().toISOString() });
    if (log.length > 200) log.shift();
  }

  function markProcessed(key) {
    if (!key) return false;
    if (processedMessageIds.has(key)) return true;
    processedMessageIds.add(key);
    if (processedMessageIds.size > 2000) {
      const first = processedMessageIds.values().next().value;
      processedMessageIds.delete(first);
    }
    return false;
  }

  /**
   * @param {import('./state.js').DialogState|null|undefined} state
   * @param {string} [dialogId]
   */
  function isSandbox(state, dialogId = '') {
    return Boolean(state?.extras?.sandbox) || String(dialogId || '').startsWith('sandbox:');
  }

  /**
   * @param {import('./state.js').DialogState} state
   */
  function ensureBotExtras(state) {
    state.extras = state.extras || {};
    state.extras.crmEnabled = botCrmEnabled;
    state.extras.botDbId = botDbId;
    state.extras.portalId = portalId;
    state.extras.botSlug = botSlug;
    state.extras.postponedFromDate = postponedFromDate;
    if (currency) state.extras.currency = currency;
    if (allowedScenarios) state.extras.allowedScenarios = allowedScenarios;
    if (crmWebhook) state.extras.crmWebhook = crmWebhook;
  }

  /**
   * @param {string} dialogId
   * @param {import('./state.js').DialogState} state
   * @param {object} fields
   */
  async function deliver(dialogId, state, fields) {
    if (isSandbox(state, dialogId)) {
      const msg = String(fields?.message || '');
      if (!Array.isArray(state.extras.sandboxOut)) state.extras.sandboxOut = [];
      if (msg) state.extras.sandboxOut.push(msg);
      return { success: true };
    }
    return sendMessage(apiKey, botId, dialogId, fields);
  }

  /**
   * @param {number|string} chatId
   * @param {import('./state.js').DialogState} state
   */
  async function deliverHandoff(chatId, state) {
    if (isSandbox(state)) return { success: true };
    return handoffToOperator(apiKey, botId, chatId);
  }

  /**
   * @param {string} dialogId
   * @param {number|string|null} chatId
   */
  function metricsFor(dialogId, chatId) {
    const key = String(chatId || dialogId);
    if (!chatMetrics.has(key)) {
      chatMetrics.set(key, {
        startedAt: Date.now(),
        responses: [],
        credits: 0,
        messages: 0,
        dialogId: String(dialogId),
        chatId: chatId != null ? String(chatId) : String(dialogId),
      });
    }
    return chatMetrics.get(key);
  }

  /**
   * @param {import('./state.js').DialogState} state
   * @returns {Promise<string>}
   */
  async function buildOperatorSummary(state) {
    const skill = await loadTemplate('skill:operator_summary', 'instruction', templateOpts);
    const facts = [
      `category=${state.category || ''}`,
      `move_in=${state.routingMoveInDate || state.savedMoveInDate || ''}`,
      `period=${state.period || ''}`,
      `budget=${state.budget || ''}`,
      `types=${(state.types || []).join(',')}`,
      `area=${(state.area || []).join(',')}`,
      `unit=${state.unitNumber || ''}`,
      `links=${state.shownLinks.slice(0, 3).join(' ')}`,
      `transcript=${state.transcript.slice(-8).join(' | ')}`,
    ].join('\n');
    try {
      const model = await getAiModel(botDbId, defaultModel);
      currentModel = model;
      const completion = await chatCompletions(apiKey, {
        model,
        temperature: 0.1,
        messages: [
          { role: 'system', content: skill || 'Summarize for operator in 3 short bullets.' },
          { role: 'user', content: facts },
        ],
      });
      return String(completion?.choices?.[0]?.message?.content || '').trim();
    } catch (err) {
      console.error('operator summary failed', { botSlug, error: err?.message || err });
      return [
        `Результат: category ${state.category || '—'}; budget ${state.budget || '—'}; move-in ${state.routingMoveInDate || '—'}`,
        state.shownLinks[0] ? `Ссылки: ${state.shownLinks[0]}` : null,
        'Следующее действие: продолжить диалог с клиентом',
      ]
        .filter(Boolean)
        .join('\n');
    }
  }

  /**
   * @param {string} dialogId
   * @param {number|string} chatId
   * @param {import('./state.js').DialogState} state
   * @param {'A'|'B'} mode
   * @param {string} reason
   * @param {string} [notifyText]
   */
  async function runTerminal(dialogId, chatId, state, mode, reason, notifyText = '') {
    if (state.handedOff && !state.terminalAPendingLeave && mode !== 'B') return;
    hydrateStateFromTranscript(state);
    enrichStateForLeave(state);
    const summary = await buildOperatorSummary(state);
    state.extras.operatorSummary = summary;
    // Client sees only the short handoff notice — summary stays in extras for CRM/logs.
    if (mode === 'A' && notifyText) {
      try {
        await deliver(dialogId, state, { message: notifyText });
      } catch {
        // ignore
      }
    }
    state.handedOff = true;
    state.terminalAPendingLeave = false;
    if (crmWritesAllowed(state)) {
      try {
        state.extras.botChatStatus = 'disconnected';
        await writeChatStatus(state, 'disconnected');
        if (!state.extras.leaveCrmWritten) {
          await writeLeaveSnapshot(state);
          state.extras.crmWrites = [
            ...(state.extras.crmWrites || []),
            { tool: 'leave_chat', ok: true, source: 'runTerminal' },
          ];
        }
        state.extras.crmWrites = [
          ...(state.extras.crmWrites || []),
          { tool: 'set_wikibot_in_chat_status', ok: true, source: 'runTerminal' },
        ];
      } catch (err) {
        pushLog({ question: reason, answer: '', handedOff: true, error: `crm_leave: ${err.message}`, dialogId });
      }
    }
    if (chatId != null) {
      try {
        await deliverHandoff(chatId, state);
      } catch (err) {
        pushLog({ question: reason, answer: '', handedOff: true, error: `handoff: ${err.message}`, dialogId });
      }
    }
    const m = metricsFor(dialogId, chatId);
    const now = Date.now();
    if (!isSandbox(state, dialogId)) await upsertChat({
      portal_id: portalId || null,
      bot_id: botDbId || null,
      chat_id: m.chatId,
      dialog_id: m.dialogId,
      deal_id: state.dealId || null,
      started_at: new Date(m.startedAt).toISOString().slice(0, 19).replace('T', ' '),
      ended_at: new Date(now).toISOString().slice(0, 19).replace('T', ' '),
      messages_count: m.messages,
      duration_sec: Math.round((now - m.startedAt) / 1000),
      first_response_sec: m.responses[0] ?? null,
      avg_response_sec: m.responses.length
        ? Math.round(m.responses.reduce((a, b) => a + b, 0) / m.responses.length)
        : null,
      max_response_sec: m.responses.length ? Math.max(...m.responses) : null,
      escalated: 1,
      escalate_reason: reason.slice(0, 255),
      escalate_bucket: bucketEscalateReason(reason),
      credits: m.credits,
      tags: state.activeScenario || state.category || null,
      category: state.category,
      line_id: lineId,
    }).catch(() => {});
  }

  /**
   * @param {object} event
   */
  async function handleMessage(event) {
    const data = event.data || {};
    const message = data.message || {};
    const dialogId = data.chat?.dialogId;
    const chatId = data.chat?.id;
    const text = String(message.text || '').trim();
    if (!dialogId) return;

    const messageId = message.id ?? message.messageId ?? event.eventId;
    const dedupeKey = messageId != null
      ? `m:${messageId}`
      : `d:${dialogId}:${text}:${message.date || ''}`;
    if (markProcessed(dedupeKey)) return;

    const state = store.get(dialogId);
    ensureBotExtras(state);
    if (String(dialogId).startsWith('sandbox:')) {
      state.extras.sandbox = true;
      if (!Array.isArray(state.extras.sandboxOut)) state.extras.sandboxOut = [];
    }
    if (!state.extras?.restoredFromDb) {
      const restored = await restoreDialogFromDb(dialogId, chatId, state);
      if (restored) hydrateStateFromTranscript(state);
    }
    if (state.handedOff) return;

    const started = Date.now();
    const m = metricsFor(dialogId, chatId);
    m.messages += 1;

    if (!text) {
      state.attachmentAskCount += 1;
      const lang = state.language || 'en';
      const ask = lang === 'ru'
        ? 'Пожалуйста, кратко опишите, что на вложении или какой у вас вопрос по аренде.'
        : 'Please briefly describe what is in the attachment or what rental question you have.';
      if (state.attachmentAskCount === 1) {
        await deliver(dialogId, state, { message: ask, keyboard: OPERATOR_KEYBOARD });
        return;
      }
      await runTerminal(dialogId, chatId, state, 'A', 'attachment_unreadable');
      return;
    }

    const langText = languageSourceText(text);
    if (langText) state.language = detectLang(langText);
    else if (!state.language) state.language = 'en';
    state.transcript.push(`User: ${text}`);
    if (state.transcript.length > 40) state.transcript.splice(0, state.transcript.length - 40);
    if (!isRobotOnlyMessage(text)) {
      hydrateStateFromText(state, text, {
        postponedFromDate,
        allowedScenarios,
      });
    }

    if (state.terminalAPendingLeave) {
      await runTerminal(dialogId, chatId, state, 'A', 'terminal_a_continuity');
      return;
    }

    if (wantsOperator(text)) {
      const notify = state.language === 'ru'
        ? 'Подключаю специалиста Colife.'
        : 'Connecting a Colife specialist.';
      await runTerminal(dialogId, chatId, state, 'A', 'requested_by_user', notify);
      return;
    }

    if (!state.statusConnected) {
      state.statusConnected = true;
      state.extras.botChatStatus = 'connected';
      if (crmWritesAllowed(state)) {
        try {
          await writeChatStatus(state, 'connected');
          state.extras.crmWrites = [
            ...(state.extras.crmWrites || []),
            { tool: 'set_wikibot_in_chat_status', ok: true, source: 'first_message' },
          ];
        } catch (err) {
          pushLog({ question: text, answer: '', handedOff: false, error: `crm_status: ${err.message}`, dialogId });
        }
      }
    }

    if (isRobotOnlyMessage(text)) {
      const unit = extractUnitNumber(text);
      let lookup = null;
      if (unit) {
        state.unitNumber = unit;
        const found = applyCatalogUnitToState(state, findByUnitNumber(unit));
        if (found) {
          lookup = {
            title: found.title,
            link: found.link,
            area: found.area,
            type: found.type,
            price: found.price,
            availableFrom: found.availableFrom,
          };
        }
      } else {
        state.unitLookupStatus = 'not_found';
      }
      const elapsed = Math.round((Date.now() - started) / 1000);
      m.responses.push(elapsed);
      if (!isSandbox(state, dialogId)) {
        await insertMessage({
          chat_id: m.chatId,
          dialog_id: m.dialogId,
          role: 'user',
          body: text.slice(0, 5000),
          response_sec: null,
          credits: 0,
          meta_json: JSON.stringify({ kind: 'robot_template' }),
          created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
        }).catch(() => {});
        await insertMessage({
          chat_id: m.chatId,
          dialog_id: m.dialogId,
          role: 'assistant',
          body: '',
          response_sec: elapsed,
          credits: 0,
          meta_json: JSON.stringify({
            kind: 'robot_silent',
            unitNumber: state.unitNumber,
            unitLookupStatus: state.unitLookupStatus,
            lookup,
          }),
          created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
        }).catch(() => {});
      }
      pushLog({
        question: text.slice(0, 200),
        answer: '',
        handedOff: false,
        dialogId,
        scenario: 'robot_message',
        unitNumber: state.unitNumber,
      });
      return;
    }

    const runtime = {
      pendingAnswers: [],
      pendingHandoff: null,
      toolTrace: [],
      thinking: [],
      analysis: [],
      searchedThisTurn: false,
    };
    const robotTurn = looksLikeRobotTemplate(text);
    const toolsScope = robotTurn
      ? 'skill:robot_message'
      : (state.activeScenario ? `scenario:${state.activeScenario}` : 'main');
    const tools = await loadToolSchemas(toolsScope, templateOpts);
    const scenarioNames = await loadScenarioNames(botDbId);
    const scenarioEnum = [...scenarioNames, 'main'].join('|');
    tools.push(
      {
        type: 'function',
        function: {
          name: 'activate_scenario',
          description: 'Switch active scenario body (or main when scenario=main/null)',
          parameters: {
            type: 'object',
            properties: {
              scenario: {
                type: 'string',
                description: scenarioEnum,
              },
            },
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'make_answer',
          description:
            'Send a compact client-facing message. Only client-visible text. No reasoning, no echo of what the client just said, no urgency/empathy commentary, no filler openers.',
          parameters: {
            type: 'object',
            required: ['text'],
            properties: {
              text: {
                type: 'string',
                description:
                  'Short client text. Prefer one question. Do not restate date/budget/type the client just gave; do not add comments like urgency judgments.',
              },
            },
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'redirect_to_operator',
          description: 'Silent handoff to operator (terminal B)',
          parameters: {
            type: 'object',
            properties: { reason: { type: 'string' } },
          },
        },
      },
    );

    if (!allowedScenarios && botDbId) {
      allowedScenarios = await loadScenarioNames(botDbId);
      state.extras.allowedScenarios = allowedScenarios;
    }
    const instructionParts = [await buildSystemInstruction(state.activeScenario, templateOpts)];
    if (robotTurn) {
      const robot = await loadTemplate('skill:robot_message', 'instruction', templateOpts);
      if (robot) instructionParts.push(`# Active skill: robot_message\n${robot}`);
    }
    const kbStarted = Date.now();
    const knowledgeBase = await loadTemplate('memory', 'instruction', templateOpts);
    const kbSnippet = pickRelevantContext(knowledgeBase, text, 3500);
    instructionParts.push(kbSnippet);
    if (kbSnippet) {
      pushAnalysis(
        runtime.analysis,
        'kb_search',
        'Search in Knowledge base',
        secFromMs(Date.now() - kbStarted),
        String(kbSnippet).slice(0, 1200),
      );
      pushAnalysis(
        runtime.analysis,
        'kb_found',
        'Found information',
        0,
        String(kbSnippet).slice(0, 800),
      );
    }
    const dialogStateJson = {
      category: state.category,
      activeScenario: state.activeScenario,
      statusConnected: state.statusConnected,
      handedOff: state.handedOff,
      introduced: state.introduced,
      routingMoveInDate: state.routingMoveInDate,
      savedMoveInDate: state.savedMoveInDate,
      apartmentType: state.apartmentType,
      budget: state.budget,
      period: state.period,
      types: state.types,
      area: state.area,
      excludeIds: state.excludeIds,
      unitNumber: state.unitNumber,
      unitLookupStatus: state.unitLookupStatus,
      days_to_checkin: state.extras?.days_to_checkin ?? null,
      planningToMove: state.planningToMove,
      dealId: state.dealId || '',
      contactId: state.contactId || '',
      shownLinks: state.shownLinks.slice(-5),
      language: state.language,
    };
    instructionParts.push(`Dialog state JSON: ${JSON.stringify(dialogStateJson)}`);
    pushAnalysis(runtime.analysis, 'parameters', 'Parameters', 0, dialogStateJson);
    if (state.unitNumber) {
      instructionParts.push(
        `Pending unit from earlier robot/request: ${state.unitNumber} (lookup=${state.unitLookupStatus || 'unknown'}). If client confirms Yes — call get_apartment_by_unit_number once if lookup is not found yet. Only say booked when tool returns not_found. If found — continue with that unit (do not ask apartment type when type is already known).`,
      );
    }
    const prior = state.transcript.slice(0, -1).slice(-16);
    if (prior.length) {
      instructionParts.push(`Dialog history (oldest→newest):\n${prior.join('\n')}`);
    }
    if (state.unitNumber && state.unitLookupStatus === 'found') {
      const from = state.extras?.unitAvailableFrom || '';
      instructionParts.push(
        from
          ? `Unit ${state.unitNumber}: availableFrom=${from}. Always tell the client this availability date when discussing the unit; never say it is free without that date.`
          : `Unit ${state.unitNumber}: availableFrom unknown — do not claim the unit is free now.`,
      );
    }
    instructionParts.push([
      `Reply language for this turn: ${state.language === 'ru' ? 'Russian' : 'English'} only.`,
      'Routing is applied in code into Dialog state (activeScenario/category). Follow the active scenario template; do not re-route against state.',
      'When quoting a catalog unit, use availableFrom and priceVariants from the tool result — never invent prices.',
      'Catalog = apartments only. Sharing/room: no search/get_min_price; qualify_lead(sharing) → terminal A.',
      'Do not re-introduce if Dialog history already has a Bot line. Never re-ask fields already set in Dialog state.',
      'Client text only via make_answer (or short plain final). No chain-of-thought.',
      'If budget+period known and not sharing: search_apartments before “no options” / handoff (unless terminal A/B).',
      'Handoff gate: not_found → one flex → search_apartments again → only then leave_chat/notify. Empty catalog may leave immediately.',
      'Do not leave_chat while category is empty/no_information and no options were sent — search or continue the active scenario first.',
      'Hard limit: at most ONE question mark in make_answer this turn. Never 1./2./3. questionnaires.',
      'Hard limit: make_answer must not echo or judge the client utterance (no «понятно/завтра срочно/отлично» openers); go straight to the next missing question or instructed action.',
      'Bare Yes/Да without unit context → short hello + one move-in question only.',
    ].join(' '));
    const system = instructionParts.filter(Boolean).join('\n\n');

    /** @type {object[]} */
    const messages = [
      { role: 'system', content: system },
      ...prior.map((line) => {
        if (line.startsWith('User: ')) return { role: 'user', content: line.slice(6) };
        if (line.startsWith('Bot: ')) return { role: 'assistant', content: line.slice(5) };
        return { role: 'user', content: line };
      }),
      { role: 'user', content: text },
    ];

    const model = await getAiModel(botDbId, defaultModel);
    currentModel = model;
    let finalText = '';
    /** @type {Error|null} */
    let aiError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        // Fresh tool loop each attempt (retry only on thrown API errors).
        const attemptMessages = messages.map((row) => ({ ...row }));
        for (let step = 0; step < 6; step += 1) {
          const llmStarted = Date.now();
          const completion = await chatCompletions(apiKey, {
            model,
            temperature: 0.2,
            tools,
            tool_choice: 'auto',
            messages: attemptMessages,
          });
          const llmSec = secFromMs(Date.now() - llmStarted);
          const usage = completion?.usage || {};
          const credits = Number(usage.total_tokens || usage.prompt_tokens || 0) / 1000;
          if (Number.isFinite(credits)) m.credits += credits;

          const choice = completion?.choices?.[0]?.message || {};
          const thinkingText = String(
            choice.reasoning || choice.thinking || choice.reasoning_content || '',
          ).trim();
          if (thinkingText) {
            runtime.thinking.push(thinkingText.slice(0, 4000));
            pushAnalysis(
              runtime.analysis,
              'explanation',
              'Explanation of the result',
              llmSec,
              thinkingText.slice(0, 4000),
            );
          } else if (llmSec > 0) {
            pushAnalysis(runtime.analysis, 'explanation', 'Explanation of the result', llmSec, choice.content || null);
          }
          const toolCalls = choice.tool_calls || [];
          if (toolCalls.length) {
            attemptMessages.push({
              role: 'assistant',
              content: choice.content || null,
              tool_calls: toolCalls,
            });
            for (const call of toolCalls) {
              const name = call.function?.name || call.name;
              let args = {};
              try {
                args = JSON.parse(call.function?.arguments || call.arguments || '{}');
              } catch {
                args = {};
              }
              if (name === 'search_apartments') runtime.searchedThisTurn = true;
              pushAnalysis(runtime.analysis, 'function_call', 'Function call', 0, { name, args });
              const toolStarted = Date.now();
              const result = await executeTool(state, name, args, runtime);
              const summarized = summarizeToolResult(result);
              runtime.toolTrace.push({ name, args, result: summarized });
              pushAnalysis(
                runtime.analysis,
                'function_call_result',
                'Function call result',
                secFromMs(Date.now() - toolStarted),
                summarized,
              );
              attemptMessages.push({
                role: 'tool',
                tool_call_id: call.id,
                content: JSON.stringify(result),
              });
              // Mid-turn scenario switch: inject scenario template so the model can
              // still produce the required first client reply (avoids empty_reply FALLBACK).
              if (
                name === 'activate_scenario'
                && result?.ok
                && result.activeScenario
              ) {
                const scenBody = await loadTemplate(`scenario:${result.activeScenario}`, 'instruction', templateOpts);
                if (scenBody) {
                  attemptMessages.push({
                    role: 'system',
                    content: [
                      `# Active scenario now: ${result.activeScenario}`,
                      'Follow this scenario for the rest of THIS turn.',
                      'You MUST call make_answer with the scenario first client reply before ending.',
                      'Do not end the turn without a client-facing message.',
                      '',
                      String(scenBody).slice(0, 14000),
                    ].join('\n'),
                  });
                }
              }
            }
            if (state.handedOff || runtime.pendingHandoff) break;
            continue;
          }

          finalText = String(choice.content || '').trim();
          break;
        }
        aiError = null;
        break;
      } catch (err) {
        aiError = err instanceof Error ? err : new Error(String(err));
        pushLog({
          question: text,
          answer: '',
          handedOff: false,
          error: `ai_error_attempt_${attempt + 1}: ${aiError.message}`,
          dialogId,
        });
      }
    }
    if (aiError) {
      finalText = FALLBACK_TEXT[state.language || detectLang(text)];
      runtime.pendingHandoff = { mode: 'A', reason: `ai_error:${aiError.message}` };
      pushAnalysis(runtime.analysis, 'explanation', 'Explanation of the result', 0, `ai_error: ${aiError.message}`);
      pushLog({ question: text, answer: finalText, handedOff: true, error: aiError.message, dialogId });
    }

    runtime.pendingAnswers = runtime.pendingAnswers
      .map((a) => prepareClientAnswer(a))
      .filter(Boolean);
    const rawFinal = String(finalText || '').trim();

    /** @type {string[]} */
    const sentAnswers = [];
    for (const answer of runtime.pendingAnswers) {
      await deliver(dialogId, state, {
        message: answer,
        keyboard: OPERATOR_KEYBOARD,
      });
      state.transcript.push(`Bot: ${answer}`);
      state.introduced = true;
      sentAnswers.push(answer);
    }

    if (rawFinal && !sentAnswers.length) {
      const parsed = parseModelReply(rawFinal);
      if (parsed.handoff) {
        runtime.pendingHandoff = runtime.pendingHandoff || {
          mode: 'A',
          reason: 'model_handoff',
        };
      }
      if (parsed.scenario) state.activeScenario = parsed.scenario;
      const answer = prepareClientAnswer(parsed.answer);
      if (answer) {
        await deliver(dialogId, state, {
          message: answer,
          keyboard: OPERATOR_KEYBOARD,
        });
        state.transcript.push(`Bot: ${answer}`);
        state.introduced = true;
        sentAnswers.push(answer);
      }
    }

    // Empty client reply is a hard failure → handoff, not invented clarify questions.
    // Exception: postponed already routed in code — send the required first client reply
    // instead of FALLBACK handoff (model often stops after qualify_lead without make_answer).
    if (
      !sentAnswers.length
      && !runtime.pendingHandoff
      && !state.handedOff
      && !state.terminalAPendingLeave
    ) {
      const lang = state.language || detectLang(text);
      if (state.activeScenario === 'postponed') {
        const notice = lang === 'ru'
          ? 'Бронирование становится доступно только за 2–3 недели до даты заезда. Актуальные варианты в любое время можно посмотреть в нашем каталоге: https://colife.ae/catalog'
          : 'Booking becomes available only 2–3 weeks before your move-in date. In the meantime, you can always browse the latest available options in our catalogue: https://colife.ae/catalog';
        await deliver(dialogId, state, {
          message: notice,
          keyboard: OPERATOR_KEYBOARD,
        });
        state.transcript.push(`Bot: ${notice}`);
        state.introduced = true;
        sentAnswers.push(notice);
        pushAnalysis(runtime.analysis, 'explanation', 'Explanation of the result', 0, 'postponed_empty_reply_safety');
      } else {
        runtime.pendingHandoff = { mode: 'A', reason: 'empty_reply' };
        const notice = FALLBACK_TEXT[lang] || FALLBACK_TEXT.en;
        await deliver(dialogId, state, {
          message: notice,
          keyboard: OPERATOR_KEYBOARD,
        });
        state.transcript.push(`Bot: ${notice}`);
        state.introduced = true;
        sentAnswers.push(notice);
      }
    }

    const elapsedMs = Date.now() - started;
    const elapsed = Math.round(elapsedMs / 1000);
    m.responses.push(elapsed);
    const clientAnswer = sentAnswers.join('\n');
    if (clientAnswer) {
      // Dialog content only — total wall time is response_sec / Analysis header.
      pushAnalysis(runtime.analysis, 'dialog', 'Dialog', null, clientAnswer.slice(0, 2000));
    }
    const turnMeta = {
      model,
      category: state.category,
      scenario: state.activeScenario,
      tools: runtime.toolTrace.slice(-12),
      thinking: runtime.thinking.slice(-3),
      analysis: runtime.analysis.slice(-40),
      searchedThisTurn: runtime.searchedThisTurn,
      unitNumber: state.unitNumber,
      filters: {
        budget: state.budget,
        period: state.period,
        types: state.types,
        area: state.area,
        routingMoveInDate: state.routingMoveInDate,
      },
    };
    state.extras.lastTurn = {
      reply: clientAnswer,
      meta: turnMeta,
      response_sec: elapsed,
      handedOff: Boolean(state.handedOff || runtime.pendingHandoff),
    };
    if (!isSandbox(state, dialogId)) {
      await insertMessage({
        chat_id: m.chatId,
        dialog_id: m.dialogId,
        role: 'user',
        body: text.slice(0, 5000),
        response_sec: null,
        credits: 0,
        meta_json: null,
        created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
      }).catch(() => {});
      await insertMessage({
        chat_id: m.chatId,
        dialog_id: m.dialogId,
        role: 'assistant',
        body: clientAnswer.slice(0, 5000),
        response_sec: elapsed,
        credits: m.credits,
        meta_json: JSON.stringify(turnMeta),
        created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
      }).catch(() => {});

      await upsertChat({
        portal_id: portalId || null,
        bot_id: botDbId || null,
        chat_id: m.chatId,
        dialog_id: m.dialogId,
        deal_id: state.dealId || null,
        started_at: new Date(m.startedAt).toISOString().slice(0, 19).replace('T', ' '),
        ended_at: null,
        messages_count: m.messages,
        duration_sec: Math.round((Date.now() - m.startedAt) / 1000),
        first_response_sec: m.responses[0] ?? null,
        avg_response_sec: Math.round(m.responses.reduce((a, b) => a + b, 0) / m.responses.length),
        max_response_sec: Math.max(...m.responses),
        escalated: 0,
        escalate_reason: null,
        escalate_bucket: null,
        credits: m.credits,
        tags: state.activeScenario || state.category || null,
        category: state.category,
        line_id: lineId,
      }).catch(() => {});
    }

    if (runtime.pendingHandoff || state.handedOff || state.terminalAPendingLeave) {
      const mode = runtime.pendingHandoff?.mode || 'A';
      const reason = runtime.pendingHandoff?.reason || 'leave_chat';
      const needNotify = mode === 'A' && !runtime.pendingAnswers.length;
      const notify = needNotify
        ? (state.language === 'ru'
          ? 'Подключаю специалиста Colife.'
          : 'Connecting a Colife specialist.')
        : '';
      await runTerminal(dialogId, chatId, state, mode, reason, notify);
    }

    pushLog({
      question: text,
      answer: runtime.pendingAnswers.join('\n') || finalText,
      handedOff: Boolean(state.handedOff),
      dialogId,
      category: state.category,
      scenario: state.activeScenario,
    });
  }

  async function pollOnce() {
    if (busy || stopped) return;
    busy = true;
    try {
      let hasMore = true;
      while (hasMore) {
        const query = { limit: 50 };
        if (offset != null) query.offset = offset;
        let body;
        try {
          body = await getEvents(apiKey, botId, query);
        } catch (err) {
          if (err.code === 'BOT_EVENTS_BUSY' || err.status === 409) return;
          throw err;
        }
        const events = body?.data?.events || body?.data || [];
        const list = Array.isArray(events) ? events : [];
        for (const event of list) {
          if (!shouldHandleMessageEvent(event)) continue;
          try {
            await handleMessage(event);
          } catch (err) {
            pushLog({ question: '', answer: '', handedOff: false, error: err.message });
          }
        }
        const next = body?.data?.nextOffset ?? body?.meta?.nextOffset ?? body?.nextOffset;
        if (next != null && next !== offset && list.length) {
          offset = next;
          hasMore = list.length >= 50;
        } else {
          hasMore = false;
          if (next != null) offset = next;
        }
      }
    } finally {
      busy = false;
    }
  }

  async function refreshCatalog() {
    if ((catalogSource !== 'colife_ae' && catalogSource !== 'colife_hk') || !botDbId) {
      return;
    }
    try {
      const result = await refreshCatalogKb(botDbId);
      lastCatalogRefresh = new Date().toISOString();
      pushLog({ question: '', answer: '', handedOff: false, error: result.ok ? null : result.error, catalog: result.count });
    } catch (err) {
      console.error('refreshCatalog failed', { botSlug, error: err?.message || err });
      pushLog({ question: '', answer: '', handedOff: false, error: `catalog: ${err.message}` });
    }
  }

  function start() {
    stopped = false;
    Promise.resolve()
      .then(async () => {
        if (botDbId) {
          await warmBotHandbooks(botDbId);
        }
        if (portalId) {
          await warmApartmentsCache(portalId);
        }
      })
      .catch((err) => {
        console.error('bot warm failed', { botSlug, error: err?.message || err });
      });
    refreshCatalog();
    const pollTimer = setInterval(() => {
      pollOnce().catch((err) => pushLog({ question: '', answer: '', handedOff: false, error: err.message }));
    }, pollMs);
    const catalogTimer = setInterval(() => {
      refreshCatalog();
    }, catalogRefreshMs);
    pollOnce().catch((err) => {
      console.error('initial poll failed', { botSlug, error: err?.message || err });
    });

    return {
      stop() {
        stopped = true;
        clearInterval(pollTimer);
        clearInterval(catalogTimer);
      },
      getStatus() {
        return {
          botId,
          botDbId,
          botSlug,
          model: currentModel,
          lineId,
          offset: offset ?? null,
          lastCatalogRefresh,
          log: log.slice(-20),
        };
      },
    };
  }

  /**
   * Safe sandbox turn: same AI pipeline, no Bitrix/CRM writes; transcript saved with is_sandbox.
   *
   * @param {string} sessionId
   * @param {string} text
   * @returns {Promise<object>}
   */
  async function handleSandboxTurn(sessionId, text) {
    const sid = String(sessionId || '').trim() || 'default';
    const dialogId = `sandbox:${botSlug}:${sid}`;
    const chatId = `sandbox-${sid}`;
    const state = store.get(dialogId);
    ensureBotExtras(state);
    state.extras.sandbox = true;
    state.extras.sandboxOut = [];
    state.extras.lastTurn = null;
    const userText = String(text || '');
    const event = {
      type: 'ONIMBOTV2MESSAGEADD',
      eventId: `sandbox-${botSlug}-${sid}-${Date.now()}`,
      data: {
        bot: { id: botId },
        chat: { id: chatId, dialogId },
        message: {
          id: `sandbox-msg-${Date.now()}`,
          text: userText,
          authorId: 1,
          date: new Date().toISOString(),
        },
      },
    };
    await handleMessage(event);
    const out = Array.isArray(state.extras.sandboxOut) ? state.extras.sandboxOut : [];
    const last = state.extras.lastTurn || {};
    const reply = String(last.reply || out.join('\n') || '').trim();
    try {
      await persistSandboxTurn({
        botId: botDbId,
        portalId,
        chatId,
        dialogId,
        userText,
        reply,
        responseSec: last.response_sec ?? null,
        meta: last.meta || null,
        category: state.category || null,
        tags: state.activeScenario || null,
        escalated: Boolean(state.handedOff || last.handedOff),
      });
    } catch (err) {
      console.error('persistSandboxTurn failed', { chatId, error: err?.message || err });
      throw err;
    }
    return {
      ok: true,
      bot: botSlug,
      sessionId: sid,
      reply,
      meta: last.meta || null,
      response_sec: last.response_sec ?? null,
      handedOff: Boolean(state.handedOff || last.handedOff),
      state: {
        category: state.category,
        scenario: state.activeScenario,
        language: state.language,
        budget: state.budget,
        period: state.period,
        types: state.types,
        area: state.area,
        unitNumber: state.unitNumber,
      },
    };
  }

  /**
   * Drop sandbox dialog state.
   *
   * @param {string} sessionId
   */
  function resetSandbox(sessionId) {
    const sid = String(sessionId || '').trim() || 'default';
    const dialogId = `sandbox:${botSlug}:${sid}`;
    store.clear(dialogId);
    return { ok: true, bot: botSlug, sessionId: sid };
  }

  return { start, pollOnce, handleMessage, handleSandboxTurn, resetSandbox, store, botSlug, botDbId, botId };
}

