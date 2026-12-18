import { pickRelevantContext } from './kb.js';
import { loadApartments, warmApartmentsCache } from './catalog.js';
import { warmBotHandbooks } from './handbook.js';
import { refreshCatalogKb } from './refresh.js';
import { DialogStore } from './state.js';
import { buildSystemInstruction, loadToolSchemas, loadTemplate } from './templates.js';
import {
  assertHandoffAllowed,
  buildUnitQuote,
  ensureUnitCatalogLookup,
  executeTool,
  handoffSearchGate,
  searchFiltersReady,
} from './tools.js';
import {
  countMissingCoreQualify,
  explicitLanguageSwitch,
  guardMakeAnswer,
  looksLikeGoodbye,
  looksLikeImageMention,
  looksLikeNonCatalogLinkDump,
  nextMissingQualifyNoticeKey,
} from './answerGuard.js';
import { coerceTypesForApartmentIntent } from './types.js';
import {
  upsertChat,
  insertMessage,
  persistSandboxTurn,
  bucketEscalateReason,
  restoreDialogFromDb,
} from './analytics.js';
import {
  detectLang,
  detectLangFromTranscript,
  localizeCatalogType,
  parseModelReply,
  shouldHandleMessageEvent,
  wantsBookingHandoff,
  wantsOperator,
} from './reply.js';
import { parseClientNotices, renderClientNotice } from './clientNotices.js';
import {
  enrichStateForLeave,
  extractUnitNumber,
  hydrateStateFromText,
  freeClientText,
  hydrateStateFromTranscript,
  computePostponedFromDate,
  isPostponedMoveIn,
  isRobotOnlyMessage,
  languageSourceText,
  loadScenarioNames,
  needsOpeningGreeting,
  greetingIntroOnly,
  mergeOpeningGreeting,
  openingGreetingHasKnownSlots,
  isBareGreeting,
  looksLikeNegative,
  looksLikeRobotTemplate,
  prepareClientAnswer,
} from './scenarios.js';
import { applyCatalogUnitToState, findByUnitNumber } from './tools.js';
import { getAiModel, getBotSetting } from './settings.js';
import { createMessageDebouncer, mergeDebouncedTexts } from './messageDebounce.js';
import {
  chatCompletions,
  getEvents,
  handoffToOperator,
  sendMessage,
} from './vibe.js';
import {
  buildBitrixDealCardPreview,
  crmWritesAllowed,
  writeChatStatus,
  writeLeaveSnapshot,
} from './crm.js';

/**
 * @param {object} result
 * @param {string|null|undefined} [lang]
 * @returns {object}
 */
function summarizeToolResult(result, lang = null) {
  if (!result || typeof result !== 'object') return { ok: false };
  const out = {};
  if (result.error) out.error = result.error;
  if (result.ok != null) out.ok = result.ok;
  if (result.category) out.category = result.category;
  if (result.categoryChange) out.categoryChange = result.categoryChange;
  if (result.activeScenario != null) out.activeScenario = result.activeScenario;
  if (result.skipped) out.skipped = true;
  if (result.min_price != null) out.min_price = result.min_price;
  if (result.agentInstruction) out.agentInstruction = String(result.agentInstruction).slice(0, 240);
  if (Array.isArray(result.apartments)) {
    out.count = result.apartments.length;
    out.apartments = result.apartments.slice(0, 3).map((row) => ({
      id: row.apartment?.apartmentId,
      link: row.apartment?.link,
      title: row.apartment?.title,
      price: row.apartment?.priceForPeriod ?? row.apartment?.price,
      period: row.apartment?.period,
      availableFrom: row.apartment?.availableFrom || '',
      area: row.apartment?.area,
      type: localizeCatalogType(row.apartment?.type, lang) || row.apartment?.type,
      typeRaw: row.apartment?.type,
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
      periodSupported: result.apartment.periodSupported,
      type: localizeCatalogType(result.apartment.type, lang) || result.apartment.type,
      typeRaw: result.apartment.type,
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
 * Force search_apartments when filters are ready but the model skipped search
 * (e.g. qualify_lead + make_answer in the same tool loop).
 *
 * @param {object[]} attemptMessages
 * @param {object} runtime
 * @param {import('./state.js').DialogState} state
 * @param {number} step
 * @returns {Promise<boolean>} true if search was forced and the LLM loop should continue
 */
async function forceCatalogSearchIfNeeded(attemptMessages, runtime, state, step) {
  if (runtime.forcedSearch || runtime.searchedThisTurn) return false;
  if (!searchFiltersReady(state)) return false;
  if (step >= 5) return false;
  if (state.handedOff || runtime.pendingHandoff) return false;
  const lastUser = (() => {
    const lines = Array.isArray(state.transcript) ? state.transcript : [];
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = String(lines[i] || '');
      if (line.startsWith('User: ')) return line.slice(6);
    }
    return '';
  })();
  const rejectNeedsNext = Boolean(state.extras?.offerFeedbackDone)
    && (state.shownLinks || []).length > 0
    && !state.extras?.lastSearchNotFound;
  const firstSearchNeeded = !(Number(state.searchAttempts) > 0)
    && !(state.shownLinks || []).length;
  if (!firstSearchNeeded && !rejectNeedsNext) return false;
  if (
    state.unitLookupStatus === 'not_found'
    && isPostponedMoveIn(
      state.routingMoveInDate || state.savedMoveInDate,
      state.extras?.postponedFromDate,
    )
  ) {
    return false;
  }

  runtime.forcedSearch = true;
  runtime.pendingAnswers = [];
  const forcedId = `forced-search-${Date.now()}`;
  const forcedArgs = {
    price: state.budget,
    period: state.period,
    types: coerceTypesForApartmentIntent(state, state.types),
    area: state.area,
    move_in_date: state.routingMoveInDate || state.savedMoveInDate || undefined,
    exclude_ids: state.excludeIds,
  };
  pushAnalysis(runtime.analysis, 'function_call', 'Function call', 0, {
    name: 'search_apartments',
    args: forcedArgs,
    forced: true,
  });
  const toolStarted = Date.now();
  const result = await executeTool(state, 'search_apartments', forcedArgs, runtime);
  runtime.searchedThisTurn = true;
  const summarized = summarizeToolResult(result, state.language);
  runtime.toolTrace.push({ name: 'search_apartments', args: forcedArgs, result: summarized, forced: true });
  pushAnalysis(
    runtime.analysis,
    'function_call_result',
    'Function call result',
    secFromMs(Date.now() - toolStarted),
    summarized,
  );
  const n = Array.isArray(result?.apartments) ? result.apartments.length : 0;
  attemptMessages.push({
    role: 'assistant',
    content: null,
    tool_calls: [{
      id: forcedId,
      type: 'function',
      function: { name: 'search_apartments', arguments: JSON.stringify(forcedArgs) },
    }],
  });
  attemptMessages.push({
    role: 'tool',
    tool_call_id: forcedId,
    content: JSON.stringify(result),
  });
  const unitMiss = state.unitLookupStatus === 'not_found' && state.unitNumber
    ? ` Unit ${state.unitNumber} is unavailable — present these alternatives. Do not ask to raise budget or change type if those fields are already in Dialog state.`
    : '';
  attemptMessages.push({
    role: 'system',
    content: [
      'Code ran search_apartments because budget+period were ready and search was skipped.',
      `Result count N=${n}. Call make_answer now with these options.`,
      'Every option MUST include its link. Do not write "several/a few options" if N=1.',
      'Do not say wait / searching without sending the options in this same turn.',
      unitMiss,
    ].filter(Boolean).join(' '),
  });
  return true;
}

/**
 * Compact slot snapshot for turn meta / miss analysis.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {{ budget: boolean, period: boolean, move_in: boolean, type: boolean }}
 */
function slotsSnapshot(state) {
  return {
    budget: Number(state.budget) > 0,
    period: Number(state.period) > 0,
    move_in: Boolean(
      state.routingMoveInDate || state.savedMoveInDate || state.extras?.days_to_checkin != null,
    ),
    type: Boolean(state.apartmentType || (Array.isArray(state.types) && state.types.length)),
  };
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
 * After first connect, LLM may only call disconnected (with leave).
 *
 * @param {object[]} tools
 * @param {import('./state.js').DialogState} state
 * @returns {object[]}
 */
function restrictChatStatusTool(tools, state) {
  if (!state.statusConnected || !Array.isArray(tools)) return tools;
  return tools.map((row) => {
    if (row?.function?.name !== 'set_wikibot_in_chat_status') return row;
    const parameters = structuredClone(row.function.parameters || { type: 'object', properties: {} });
    if (parameters.properties?.status) {
      parameters.properties.status = {
        ...parameters.properties.status,
        enum: ['disconnected'],
        description: 'Only disconnected — chat already connected.',
      };
    }
    return {
      ...row,
      function: {
        ...row.function,
        description:
          'Disconnect the bot from the chat. Call ONLY status=disconnected with leave_chat. Do NOT call connected — already connected.',
        parameters,
      },
    };
  });
}

/**
 * CRM connected flag for turns that never call the tool (early notices / LLM miss).
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} dialogId
 * @param {string} text
 * @param {string} [source]
 * @returns {Promise<void>}
 */
async function ensureChatConnected(state, dialogId, text, source = 'ensure_connected') {
  if (state.statusConnected) return;
  state.statusConnected = true;
  state.extras.botChatStatus = 'connected';
  if (!crmWritesAllowed(state)) return;
  try {
    await writeChatStatus(state, 'connected');
    state.extras.crmWrites = [
      ...(state.extras.crmWrites || []),
      { tool: 'set_wikibot_in_chat_status', ok: true, source },
    ];
  } catch (err) {
    pushLog({
      question: text,
      answer: '',
      handedOff: false,
      error: `crm_status: ${err.message}`,
      dialogId,
    });
  }
}

/**
 * Sticky reply language for this turn (never invent EN from digits-only input).
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {'en'|'ru'|'yue'}
 */
function resolveReplyLang(state, text) {
  return state.language
    || detectLang(text)
    || detectLangFromTranscript(state.transcript)
    || 'en';
}

/**
 * Early canned replies skip the LLM loop — still fill lastTurn for sandbox analysis.
 *
 * @param {import('./state.js').DialogState} state
 * @param {number} started
 * @param {string} reply
 * @param {string} tag
 * @returns {Promise<void>}
 */
async function markEarlyClientTurn(state, started, reply, tag) {
  const elapsed = Math.round((Date.now() - started) / 1000);
  /** @type {object[]} */
  const analysis = [];
  pushAnalysis(analysis, 'explanation', 'Explanation of the result', 0, tag);
  const text = String(reply || '');
  if (text) {
    pushAnalysis(analysis, 'dialog', 'Dialog', null, text.slice(0, 2000));
  }
  let bitrixCard = null;
  try {
    bitrixCard = await buildBitrixDealCardPreview(state);
    pushAnalysis(
      analysis,
      'explanation',
      'Bitrix deal card',
      0,
      bitrixCard.display || bitrixCard.card || bitrixCard,
    );
  } catch (err) {
    pushAnalysis(analysis, 'explanation', 'Bitrix deal card', 0, {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  state.extras = state.extras || {};
  state.extras.lastTurn = {
    reply: text,
    meta: {
      model: null,
      category: state.category,
      scenario: state.activeScenario,
      analysis,
      bitrix_deal_card: bitrixCard,
      safety_tag: tag,
      slots_end: slotsSnapshot(state),
      filters: {
        budget: state.budget,
        period: state.period,
        types: state.types,
        area: state.area,
        routingMoveInDate: state.routingMoveInDate,
      },
    },
    response_sec: elapsed,
    handedOff: Boolean(state.handedOff),
  };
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
  const currency = String(config.currency || '').trim();
  /** @type {string[]|null} */
  let allowedScenarios = Array.isArray(config.allowedScenarios) ? config.allowedScenarios.map(String) : null;
  const templateOpts = { botId: botDbId };
  const defaultModel = config.model || 'bitrix/bitrixgpt-5.5-thinking';
  let currentModel = defaultModel;
  const pollMs = config.pollMs || 3000;
  const catalogRefreshMs = config.catalogRefreshMs || 60 * 60 * 1000;
  const messageDebounceMs = config.messageDebounceMs != null
    ? Math.max(0, Number(config.messageDebounceMs) || 0)
    : Math.max(0, Number(process.env.MESSAGE_DEBOUNCE_MS || 30000) || 0);
  const lineId = config.openlineId != null && String(config.openlineId) !== ''
    ? String(config.openlineId)
    : null;

  /**
   * Live settings for no-code (re-read; settings cache TTL 5s).
   *
   * @returns {Promise<{ postponedFromDate: string, catalogUrl: string }>}
   */
  async function liveBotConfig() {
    const postponedFromDate = computePostponedFromDate();
    const catalogUrlDefault = catalogSource === 'colife_hk'
      ? 'https://colife.hk/catalog'
      : 'https://colife.ae/catalog';
    const catalogUrl = String(
      await getBotSetting(botDbId, 'catalog_url', config.catalogUrl || catalogUrlDefault),
    ).trim() || catalogUrlDefault;
    templateOpts.postponedFromDate = postponedFromDate;
    return { postponedFromDate, catalogUrl };
  }

  /**
   * @returns {Promise<Record<string, { ru?: string, en?: string }>>}
   */
  async function noticesMap() {
    const body = await loadTemplate('skill:client_notices', 'instruction', templateOpts);
    if (!String(body || '').trim()) {
      throw new Error(`client_notices template empty botId=${botDbId ?? 'null'}`);
    }
    return parseClientNotices(body);
  }

  /**
   * Client-facing copy from admin skill:client_notices (gate logic stays in code).
   *
   * @param {string} key
   * @param {string|null|undefined} lang
   * @param {Record<string, string|number|null|undefined>} [vars]
   * @returns {Promise<string>}
   */
  /**
   * Human-readable postponed threshold for client notices.
   *
   * @param {string} raw
   * @param {string|null|undefined} lang
   * @returns {string}
   */
  function formatPostponedDateLabel(raw, lang) {
    const s = String(raw || '').trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return s;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (!(y > 0 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return s;
    if (lang === 'ru') {
      const months = [
        'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
        'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
      ];
      return `${d} ${months[mo - 1]} ${y}`;
    }
    const months = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    return `${d} ${months[mo - 1]} ${y}`;
  }

  async function clientNotice(key, lang, vars = {}) {
    const live = await liveBotConfig();
    return renderClientNotice(await noticesMap(), key, lang, {
      catalogUrl: live.catalogUrl,
      postponedFromDate: formatPostponedDateLabel(live.postponedFromDate, lang),
      ...vars,
    });
  }

  /**
   * First client-facing reply in a dialog always starts with greeting intro.
   *
   * @param {import('./state.js').DialogState} state
   * @param {string} lang
   * @param {string} body
   * @returns {Promise<string>}
   */
  async function ensureClientOpening(state, lang, body) {
    if (state.introduced) return String(body || '').trim();
    const intro = greetingIntroOnly(await clientNotice('greeting', lang));
    return mergeOpeningGreeting(intro, body);
  }

  /**
   * Operator keyboard labels from skill:client_notices#btn_operator.
   *
   * @returns {Promise<object[]>}
   */
  async function operatorKeyboard() {
    const map = await noticesMap();
    const en = renderClientNotice(map, 'btn_operator', 'en');
    const ru = renderClientNotice(map, 'btn_operator', 'ru');
    return [
      {
        TEXT: en,
        ACTION: 'SEND',
        ACTION_VALUE: '/operator',
        BG_COLOR_TOKEN: 'primary',
      },
      {
        TEXT: ru,
        ACTION: 'SEND',
        ACTION_VALUE: '/operator',
      },
    ];
  }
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
   * @returns {Promise<{ postponedFromDate: string, catalogUrl: string }>}
   */
  async function ensureBotExtras(state) {
    const live = await liveBotConfig();
    if (botDbId) {
      allowedScenarios = await loadScenarioNames(botDbId);
    }
    state.extras = state.extras || {};
    state.extras.crmEnabled = botCrmEnabled;
    state.extras.botDbId = botDbId;
    state.extras.portalId = portalId;
    state.extras.botSlug = botSlug;
    state.extras.postponedFromDate = live.postponedFromDate;
    state.extras.catalogUrl = live.catalogUrl;
    if (currency) state.extras.currency = currency;
    if (allowedScenarios) state.extras.allowedScenarios = allowedScenarios;
    if (crmWebhook) state.extras.crmWebhook = crmWebhook;
    return live;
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

  const messageDebouncer = createMessageDebouncer({
    delayMs: messageDebounceMs,
    /**
     * @param {string} dialogId
     * @param {Array<{ text: string, event: object }>} parts
     */
    async onFlush(dialogId, parts) {
      const mergedText = mergeDebouncedTexts(parts);
      const last = parts[parts.length - 1]?.event || {};
      const data = last.data || {};
      const message = { ...(data.message || {}), text: mergedText };
      const event = {
        ...last,
        data: {
          ...data,
          message,
          chat: data.chat || { dialogId },
        },
      };
      const state = store.get(dialogId);
      if (String(dialogId).startsWith('sandbox:')) {
        state.extras = state.extras || {};
        state.extras.sandbox = true;
        state.extras.sandboxOut = [];
        state.extras.lastTurn = null;
      }
      await processIncomingMessage(event, { debounceParts: parts.length });
      if (String(dialogId).startsWith('sandbox:')) {
        await finalizeSandboxFlush(dialogId, mergedText, parts.length);
      }
    },
  });

  /**
   * Persist sandbox flush and push into pull queue for the UI.
   *
   * @param {string} dialogId
   * @param {string} userText
   * @param {number} partsCount
   * @returns {Promise<object>}
   */
  async function finalizeSandboxFlush(dialogId, userText, partsCount) {
    const state = store.get(dialogId);
    const chatId = String(dialogId).replace(/^sandbox:[^:]+:/, 'sandbox-') || `sandbox-${Date.now()}`;
    const last = state.extras?.lastTurn || {};
    const out = Array.isArray(state.extras?.sandboxOut) ? state.extras.sandboxOut : [];
    const reply = String(last.reply || out.join('\n') || '').trim();
    const payload = {
      ok: true,
      bot: botSlug,
      reply,
      meta: last.meta || null,
      response_sec: last.response_sec ?? null,
      handedOff: Boolean(state.handedOff || last.handedOff),
      userText,
      parts: partsCount,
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
    }
    state.extras = state.extras || {};
    if (!Array.isArray(state.extras.sandboxPullQueue)) state.extras.sandboxPullQueue = [];
    state.extras.sandboxPullQueue.push(payload);
    return payload;
  }

  /**
   * Live Bitrix path: idle debounce (~30s), reset on each new message, then one reply.
   *
   * @param {object} event
   * @returns {Promise<void>|void}
   */
  function handleMessage(event) {
    const data = event?.data || {};
    const message = data.message || {};
    const dialogId = data.chat?.dialogId;
    const text = String(message.text || '').trim();
    if (!dialogId) return;

    const messageId = message.id ?? message.messageId ?? event.eventId;
    const dedupeKey = messageId != null
      ? `m:${messageId}`
      : `d:${dialogId}:${text}:${message.date || ''}`;
    if (markProcessed(dedupeKey)) return;

    if (String(dialogId).startsWith('sandbox:') || messageDebounceMs <= 0) {
      return processIncomingMessage(event, { debounceParts: 1 });
    }
    return messageDebouncer.enqueue(String(dialogId), { text, event });
  }

  /**
   * @param {object} event
   * @param {{ debounceParts?: number }} [opts]
   */
  async function processIncomingMessage(event, opts = {}) {
    const data = event.data || {};
    const message = data.message || {};
    const dialogId = data.chat?.dialogId;
    const chatId = data.chat?.id;
    const text = String(message.text || '').trim();
    if (!dialogId) return;

    const state = store.get(dialogId);
    const live = await ensureBotExtras(state);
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
    const parts = Number(opts.debounceParts);
    m.messages += Number.isFinite(parts) && parts > 0 ? parts : 1;

    if (!text) {
      state.attachmentAskCount += 1;
      const lang = state.language || 'en';
      if (state.attachmentAskCount === 1) {
        const ask = await ensureClientOpening(state, lang, await clientNotice('attachment', lang));
        await deliver(dialogId, state, { message: ask, keyboard: await operatorKeyboard() });
        state.introduced = true;
        return;
      }
      await runTerminal(dialogId, chatId, state, 'A', 'attachment_unreadable');
      return;
    }

    const langText = languageSourceText(text);
    const switchTo = explicitLanguageSwitch(text);
    if (switchTo) {
      state.language = switchTo;
    } else if (!state.language) {
      state.language = detectLang(langText || '')
        || detectLangFromTranscript(state.transcript)
        || 'en';
    }
    state.transcript.push(`User: ${text}`);
    if (state.transcript.length > 40) state.transcript.splice(0, state.transcript.length - 40);
    if (!isRobotOnlyMessage(text)) {
      const earlyUnit = extractUnitNumber(text);
      if (earlyUnit) state.unitNumber = earlyUnit;
      if (state.unitNumber) {
        const hit = ensureUnitCatalogLookup(state);
        if (hit) buildUnitQuote(state, hit);
      }
      const beforeHydrate = {
        category: state.category || null,
        scenario: state.activeScenario || null,
      };
      const slotsBefore = slotsSnapshot(state);
      const missingBefore = countMissingCoreQualify(state);
      hydrateStateFromText(state, text, {
        postponedFromDate: live.postponedFromDate,
        allowedScenarios,
      });
      state.extras.slotsAfterHydrate = slotsSnapshot(state);
      const afterHydrate = {
        category: state.category || null,
        scenario: state.activeScenario || null,
      };
      if (
        beforeHydrate.category !== afterHydrate.category
        || beforeHydrate.scenario !== afterHydrate.scenario
      ) {
        state.extras.pendingAnalysisNotes = [
          ...(state.extras.pendingAnalysisNotes || []),
          {
            title: 'Category / scenario (hydrate)',
            content: {
              source: 'hydrateStateFromText',
              from: beforeHydrate,
              to: afterHydrate,
              move_in: state.routingMoveInDate || state.savedMoveInDate || null,
              days_to_checkin: state.extras?.days_to_checkin ?? null,
              period: state.period ?? null,
              budget: state.budget ?? null,
              note: 'Code routing from client text before LLM tools.',
            },
          },
        ];
      }
      if (state.unitNumber && state.unitLookupStatus === 'found') {
        const hit = ensureUnitCatalogLookup(state);
        if (hit) buildUnitQuote(state, hit);
      }

      const slotsAfter = state.extras.slotsAfterHydrate || {};
      const advancedQualify = ['budget', 'period', 'move_in', 'type'].some(
        (k) => Boolean(slotsAfter[k]) && slotsAfter[k] !== slotsBefore[k],
      )
        || Boolean(earlyUnit)
        || Boolean(state.residents);
      const usefulOption = Boolean(earlyUnit)
        || /colife\.(?:hk|ae)|\/tproduct\//i.test(text);
      const missingAfter = countMissingCoreQualify(state);
      const botHasSpoken = state.transcript.some((l) => String(l).startsWith('Bot: '));
      if (
        missingAfter >= 3
        && missingBefore >= 3
        && !advancedQualify
        && !usefulOption
        && (looksLikeNonCatalogLinkDump(text) || botHasSpoken)
      ) {
        state.extras.qualifyStallCount = (Number(state.extras.qualifyStallCount) || 0) + 1;
      } else if (advancedQualify || usefulOption || missingAfter < 3) {
        state.extras.qualifyStallCount = 0;
      }
    }

    if (
      !state.handedOff
      && Number(state.extras?.qualifyStallCount) >= 3
      && countMissingCoreQualify(state) >= 3
    ) {
      const lang = resolveReplyLang(state, text);
      const notify = await ensureClientOpening(state, lang, await clientNotice('handoff', lang));
      state.introduced = true;
      await runTerminal(dialogId, chatId, state, 'A', 'qualify_stall', notify);
      return;
    }

    if (
      !state.handedOff
      && text
      && looksLikeImageMention(text)
      && !extractUnitNumber(text)
      && !/colife\.(?:hk|ae)|\/tproduct\//i.test(text)
    ) {
      const lang = resolveReplyLang(state, text);
      const notice = await ensureClientOpening(state, lang, await clientNotice('attachment', lang));
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'image_mention');
      await markEarlyClientTurn(state, started, notice, 'image_cannot_analyze');
      return;
    }

    if (state.terminalAPendingLeave) {
      await runTerminal(dialogId, chatId, state, 'A', 'terminal_a_continuity');
      return;
    }

    if (isRobotOnlyMessage(text)) {
      const unit = extractUnitNumber(text);
      let lookup = null;
      if (unit) {
        state.unitNumber = unit;
        const found = applyCatalogUnitToState(
          state,
          findByUnitNumber(unit, loadApartments(portalId)),
        );
        if (found) {
          lookup = {
            title: found.title,
            link: found.link,
            area: found.area,
            type: found.type,
            price: found.price,
            priceVariants: found.priceVariants || [],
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

    const operatorAsk = looksLikeRobotTemplate(text) ? freeClientText(text) : text;
    if (wantsOperator(operatorAsk) || wantsBookingHandoff(operatorAsk)) {
      const lang = resolveReplyLang(state, text);
      const notify = await ensureClientOpening(state, lang, await clientNotice('handoff', lang));
      state.introduced = true;
      const reason = wantsOperator(operatorAsk) ? 'requested_by_user' : 'booking_confirmed';
      await runTerminal(dialogId, chatId, state, 'A', reason, notify);
      return;
    }

    if (state.extras?.tenantIssue) {
      const lang = resolveReplyLang(state, text);
      const notice = await ensureClientOpening(state, lang, await clientNotice('tenant', lang));
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.introduced = true;
      await runTerminal(dialogId, chatId, state, 'A', 'tenant_issue');
      return;
    }

    if (
      state.activeScenario === 'short_term'
      && state.extras?.routedByCode
      && !state.extras?.shortTermNoticeSent
      && !state.extras?.shortTermAccepted
      && !(Number(state.period) >= 1)
    ) {
      const lang = resolveReplyLang(state, text);
      const notice = await ensureClientOpening(state, lang, await clientNotice('short_term', lang));
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.extras.shortTermNoticeSent = true;
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'early_short_term');
      await markEarlyClientTurn(state, started, notice, 'early_short_term_notice');
      return;
    }

    if (
      state.unitLookupStatus === 'not_found'
      && state.unitNumber
      && isPostponedMoveIn(
        state.routingMoveInDate || state.savedMoveInDate,
        live.postponedFromDate,
      )
      && !state.extras?.unitMissFarNoticeSent
    ) {
      const lang = resolveReplyLang(state, text);
      const postponed = await clientNotice('postponed', lang);
      const prefix = lang === 'ru'
        ? `Юнит ${state.unitNumber} сейчас недоступен. `
        : `Unit ${state.unitNumber} is currently unavailable. `;
      const notice = await ensureClientOpening(state, lang, `${prefix}${postponed}`);
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.extras.unitMissFarNoticeSent = true;
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'early_unit_miss_far');
      await markEarlyClientTurn(state, started, notice, 'early_unit_miss_far_notice');
      return;
    }

    if (
      state.activeScenario === 'postponed'
      && state.extras?.routedByCode
      && !state.extras?.postponedNoticeSent
      && !state.extras?.postponedKeepFar
      && !state.extras?.postponedEarlierOk
    ) {
      const lang = resolveReplyLang(state, text);
      const notice = await ensureClientOpening(state, lang, await clientNotice('postponed', lang));
      await deliver(dialogId, state, { message: notice, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${notice}`);
      state.extras.postponedNoticeSent = true;
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'early_postponed');
      await markEarlyClientTurn(state, started, notice, 'early_postponed_notice');
      return;
    }

    if (
      (state.activeScenario === 'postponed' || state.category === 'postponed')
      && state.extras?.postponedNoticeSent
      && state.extras?.postponedKeepFar
      && !state.extras?.postponedClosed
    ) {
      const lang = resolveReplyLang(state, text);
      const bye = await clientNotice('goodbye', lang);
      await deliver(dialogId, state, { message: bye, keyboard: await operatorKeyboard() });
      state.transcript.push(`Bot: ${bye}`);
      state.extras.postponedClosed = true;
      state.introduced = true;
      m.responses.push(Math.round((Date.now() - started) / 1000));
      await ensureChatConnected(state, dialogId, text, 'early_postponed_keep_far');
      await markEarlyClientTurn(state, started, bye, 'early_postponed_keep_far_close');
      const handoff = await clientNotice('handoff', lang);
      await runTerminal(dialogId, chatId, state, 'A', 'postponed_keep_far', handoff);
      return;
    }

    const userTurns = state.transcript.filter((line) => String(line).startsWith('User: ')).length;
    if (userTurns <= 1 && needsOpeningGreeting(state, text)) {
      const lang = resolveReplyLang(state, text);
      const greeting = await clientNotice('greeting', lang);
      const bareHi = isBareGreeting(text) && !openingGreetingHasKnownSlots(state);
      if (bareHi) {
        await deliver(dialogId, state, { message: greeting, keyboard: await operatorKeyboard() });
        state.transcript.push(`Bot: ${greeting}`);
        state.introduced = true;
        m.responses.push(Math.round((Date.now() - started) / 1000));
        await ensureChatConnected(state, dialogId, text, 'early_greeting');
        await markEarlyClientTurn(state, started, greeting, 'early_greeting_notice');
        return;
      }
      const intro = greetingIntroOnly(greeting);
      if (intro) {
        await deliver(dialogId, state, { message: intro, keyboard: await operatorKeyboard() });
        state.transcript.push(`Bot: ${intro}`);
        state.introduced = true;
        m.responses.push(Math.round((Date.now() - started) / 1000));
        await markEarlyClientTurn(state, started, intro, 'early_greeting_intro');
      }
    }

    const runtime = {
      pendingAnswers: [],
      pendingHandoff: null,
      toolTrace: [],
      thinking: [],
      analysis: [],
      searchedThisTurn: false,
      forcedSearch: false,
    };
    for (const note of state.extras.pendingAnalysisNotes || []) {
      pushAnalysis(runtime.analysis, 'explanation', note.title || 'Category / scenario', 0, note.content);
    }
    state.extras.pendingAnalysisNotes = [];
    const robotTurn = looksLikeRobotTemplate(text);
    const toolsScope = robotTurn
      ? 'skill:robot_message'
      : (state.activeScenario ? `scenario:${state.activeScenario}` : 'main');
    const tools = restrictChatStatusTool(
      await loadToolSchemas(toolsScope, templateOpts),
      state,
    );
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
      if (state.unitLookupStatus === 'not_found') {
        const known = [];
        if (Number(state.budget) > 0) known.push(`budget=${state.budget}`);
        if (Number(state.period) > 0) known.push(`period=${state.period}`);
        if (state.routingMoveInDate || state.savedMoveInDate) {
          known.push(`move_in=${state.routingMoveInDate || state.savedMoveInDate}`);
        }
        const farMoveIn = isPostponedMoveIn(
          state.routingMoveInDate || state.savedMoveInDate,
          state.extras?.postponedFromDate,
        );
        if (farMoveIn) {
          instructionParts.push(
            `Unit ${state.unitNumber} lookup=not_found and move-in is after postponed threshold. Do not activate postponed/sharing. Tell unit unavailable; booking opens only 2–3 weeks before move-in; ask if they can move earlier OR share catalogUrl. Do not ask budget/type flex.`,
          );
        } else {
          instructionParts.push(
            `Unit ${state.unitNumber} lookup=not_found (unavailable/booked). Do not activate postponed/sharing. Tell briefly it is unavailable;`
            + (known.length
              ? ` then search_apartments with known filters (${known.join(', ')}) and send alternative links. Do not re-ask known fields or abstract budget/type flex.`
              : ' ask only a missing qualify field, then search_apartments for alternatives.'),
          );
        }
      } else {
        instructionParts.push(
          `Pending unit from earlier robot/request: ${state.unitNumber} (lookup=${state.unitLookupStatus || 'unknown'}). If lookup is found — sell that unit (do not ask apartment type when type is already known). Only say booked when lookup/tool returns not_found. Call get_apartment_by_unit_number if you need a fresh tool payload; facts below already come from catalog.`,
        );
      }
    }
    const prior = state.transcript.slice(0, -1).slice(-16);
    if (prior.length) {
      instructionParts.push(`Dialog history (oldest→newest):\n${prior.join('\n')}`);
    }
    if (state.unitNumber && state.unitLookupStatus === 'found') {
      const quote = state.extras?.unitQuote || null;
      const from = quote?.availableFrom || state.extras?.unitAvailableFrom || '';
      const currency = quote?.currency || state.extras?.currency || '';
      const band = quote?.priceForPeriod != null
        ? ` For ${quote.periodMonths} months quote ONLY ${quote.priceForPeriod}${currency ? ` ${currency}` : ''}`
          + `${quote.matchedPeriodLabel ? ` (${quote.matchedPeriodLabel})` : ''}.`
        : '';
      const ladder = Array.isArray(quote?.priceVariants) && quote.priceVariants.length
        ? ` Full ladder: ${quote.priceVariants.map((v) => `${v.period}: ${v.price}${currency ? ` ${currency}` : ''}`).join('; ')}.`
        : '';
      instructionParts.push(
        from
          ? `Unit ${state.unitNumber} catalog facts: availableFrom=${from}.${band}${ladder} Always state availableFrom; never invent prices.`
          : `Unit ${state.unitNumber}: availableFrom unknown — do not claim the unit is free now.${band}${ladder}`,
      );
    }
    if (searchFiltersReady(state) && !(Number(state.searchAttempts) > 0)) {
      instructionParts.push(
        'Search filters are ready in Dialog state (budget+period'
        + `${state.apartmentType || (state.types || []).length ? '+type' : '+unit alternatives'}`
        + '). Area is optional. You MUST call search_apartments this turn before saying there are no options or handing off.',
      );
    } else if (
      Number(state.budget) > 0
      && Number(state.period) > 0
      && !(state.apartmentType || (Array.isArray(state.types) && state.types.length))
      && !state.unitNumber
      && !(Number(state.searchAttempts) > 0)
    ) {
      instructionParts.push(
        'Budget+period are known but apartment type is missing. Ask type once (ask_type / private vs room / studio/1br/…); do not call search_apartments until type is set.',
      );
    }
    const knownBits = [];
    if (Number(state.budget) > 0) knownBits.push(`budget=${state.budget}`);
    if (Number(state.period) > 0) knownBits.push(`period=${state.period}`);
    if (state.routingMoveInDate || state.savedMoveInDate) {
      knownBits.push(`move_in=${state.routingMoveInDate || state.savedMoveInDate}`);
    }
    if (state.apartmentType || (Array.isArray(state.types) && state.types.length)) {
      knownBits.push(`type=${state.apartmentType || state.types.join(',')}`);
    }
    if (Array.isArray(state.area) && state.area.length) {
      knownBits.push(`area=${state.area.join(',')}`);
    }
    if (state.residents) knownBits.push(`residents=${state.residents}`);
    if (state.unitNumber) knownBits.push(`unit=${state.unitNumber}`);
    if (knownBits.length) {
      instructionParts.push(
        `HARD RULE — already known (NEVER re-ask, not even “confirm”): ${knownBits.join(', ')}. Ask only a missing field, or search/quote/leave. Empty safety also uses nextMissingQualifyNoticeKey.`,
      );
    }
    instructionParts.push(
      'HARD RULE — noisy / typo / informal client text is not a missing field. If move-in, period, type, or budget are clear enough, call set_move_in_date / search_apartments / qualify_lead with normalized args this turn; do not re-ask. Re-ask only when genuinely ambiguous. Never invent a date or number when fully unclear.',
    );
    if (state.statusConnected) {
      instructionParts.push(
        'HARD RULE — set_wikibot_in_chat_status(connected) already done. Never call connected again. Only disconnected together with leave_chat.',
      );
    } else {
      instructionParts.push(
        'HARD RULE — call set_wikibot_in_chat_status(connected) exactly once this turn (first client message). Do not call connected on later turns.',
      );
    }
    if (state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget') {
      instructionParts.push(
        'Out of budget: quote min+gap via get_min_price; ladder budget → date → type down to studio; every search option needs a link; do not leave_chat before studio step unless client asks for a human.',
      );
    }
    instructionParts.push([
      `Reply language for this turn: ${
        state.language === 'ru'
          ? 'Russian'
          : state.language === 'yue'
            ? 'Cantonese (written Traditional Chinese, Hong Kong)'
            : 'English'
      } only.`,
      'Routing is applied in code into Dialog state (activeScenario/category). Follow the active scenario template; do not re-route against state.',
      'When quoting a catalog unit, use availableFrom and priceForPeriod/matchedPeriodLabel from catalog facts or tool result. If period is known — quote that band only; otherwise list every priceVariants band. Never invent prices or pick the cheapest by default.',
      'Sharing/room/Single/Ensuite: same flow as private_apartment but search_apartments only types [10,11]. Whole apartment/studio/1–3br → private_apartment/main pool [0–3].',
      'Do not re-introduce if Dialog history already has a Bot line. Never re-ask fields already set in Dialog state.',
      'Client text only via make_answer (or short plain final). No chain-of-thought.',
      'Do not call search_apartments before monthly budget is known (except catalog unit in focus). Qualification order: move_in → period → type → budget → search.',
      'qualify_lead(target) only when move-in + budget + stay (≥30 days) are all known. Move-in alone is not enough — use no_information or keep asking. Today/tomorrow + budget + stay: if stay < 30 days → short_term; else if budget below catalog min → out_of_budget; else supertarget.',
      'If budget+period known: search_apartments before “no options” / handoff (unless terminal A/B). Sharing uses types 10/11.',
      'After search: N options each with link; if N=1 do not say several/a few.',
      'Client rejected an offered unit (нет / not suitable): first ask ONE question what does not fit (area, price, type, or something else); after the answer search_apartments with exclude_ids of ALL already shown apartments; never re-offer the same unit twice; keep offering until not_found; then one flex → search again; only then leave_chat.',
      'Handoff gate: not_found → one flex → search_apartments again → only then leave_chat/notify. Empty catalog may leave immediately.',
      'Do not leave_chat while category is empty/no_information and no options were sent — search or continue the active scenario first.',
      'Never offer to book/view yourself («I can proceed with booking», «shall I book for you»). Booking/viewing confirm («can I book», «book it», «берём», «забронировать») → skill:client_notices#handoff + leave_chat / terminal A immediately.',
      'Never send chain-of-thought / internal reasoning / tool plans to the client — only make_answer / notices.',
      'If client intent is genuinely unclear for rental qualify/search/unit (not a typo you can normalize), do not invent — notices#handoff + leave_chat / terminal A.',
      'Sharing/room with residents other than alone: search without filtering by resident count, show catalog options, then say unique conditions (residents, private bath, etc.) will be confirmed by a specialist and leave_chat / terminal A.',
      'Qualify fast: ask ALL still-missing of move_in / period / type / budget in ONE client message (compound OK). At most TWO question marks; never 1./2./3. three-item questionnaires. Skip fields already in Dialog state. Area is never asked. After search offers: at most one closing question.',
      'Hard limit: make_answer must not echo or judge the client utterance (no «понятно/завтра срочно/отлично» openers); go straight to the next missing question(s) or instructed action.',
      'Bare Yes/Да without unit context → short hello + move-in (and other missing qualify fields if useful) only.',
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
              const summarized = summarizeToolResult(result, state.language);
              runtime.toolTrace.push({ name, args, result: summarized });
              pushAnalysis(
                runtime.analysis,
                'function_call_result',
                'Function call result',
                secFromMs(Date.now() - toolStarted),
                summarized,
              );
              if (name === 'qualify_lead' && result?.categoryChange) {
                pushAnalysis(
                  runtime.analysis,
                  'explanation',
                  'Category change',
                  0,
                  result.categoryChange,
                );
              }
              if (name === 'activate_scenario' && result?.ok) {
                pushAnalysis(
                  runtime.analysis,
                  'explanation',
                  'Scenario change',
                  0,
                  {
                    activeScenario: result.activeScenario || null,
                    category: state.category || null,
                    note: 'activate_scenario tool',
                  },
                );
              }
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
            if (await forceCatalogSearchIfNeeded(attemptMessages, runtime, state, step)) {
              continue;
            }
            continue;
          }

          finalText = String(choice.content || '').trim();
          if (await forceCatalogSearchIfNeeded(attemptMessages, runtime, state, step)) {
            finalText = '';
            continue;
          }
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
      finalText = await clientNotice('fallback', resolveReplyLang(state, text));
      runtime.pendingHandoff = { mode: 'A', reason: `ai_error:${aiError.message}` };
      pushAnalysis(runtime.analysis, 'explanation', 'Explanation of the result', 0, `ai_error: ${aiError.message}`);
      pushLog({ question: text, answer: finalText, handedOff: true, error: aiError.message, dialogId });
    }

    if (
      !state.statusConnected
      && !state.extras?.leftChat
      && !state.handedOff
      && !runtime.pendingHandoff
    ) {
      await ensureChatConnected(state, dialogId, text, 'connect_fallback');
      if (state.statusConnected) {
        pushAnalysis(
          runtime.analysis,
          'function_call',
          'Function call',
          0,
          { name: 'set_wikibot_in_chat_status', args: { status: 'connected' }, source: 'connect_fallback' },
        );
      }
    }

    runtime.pendingAnswers = runtime.pendingAnswers
      .map((a) => prepareClientAnswer(a, state.language))
      .filter(Boolean);
    const rawFinal = String(finalText || '').trim();

    /** @type {string[]} */
    const sentAnswers = [];
    const replyLang = resolveReplyLang(state, text);
    for (let i = 0; i < runtime.pendingAnswers.length; i += 1) {
      let answer = runtime.pendingAnswers[i];
      if (i === 0 && !state.introduced) {
        answer = await ensureClientOpening(state, replyLang, answer);
      }
      await deliver(dialogId, state, {
        message: answer,
        keyboard: await operatorKeyboard(),
      });
      state.transcript.push(`Bot: ${answer}`);
      state.introduced = true;
      sentAnswers.push(answer);
    }

    if (rawFinal && !sentAnswers.length) {
      const parsed = parseModelReply(rawFinal);
      if (parsed.handoff) {
        const handoffGate = assertHandoffAllowed(state, 'model_handoff', runtime);
        if (!handoffGate) {
          runtime.pendingHandoff = runtime.pendingHandoff || {
            mode: 'A',
            reason: 'model_handoff',
          };
        }
      }
      if (parsed.scenario) state.activeScenario = parsed.scenario;
      const guarded = guardMakeAnswer(state, parsed.answer || '', runtime);
      let answer = guarded.ok
        ? prepareClientAnswer(guarded.text, state.language)
        : '';
      if (answer) {
        if (!state.introduced) {
          answer = await ensureClientOpening(state, replyLang, answer);
        }
        await deliver(dialogId, state, {
          message: answer,
          keyboard: await operatorKeyboard(),
        });
        state.transcript.push(`Bot: ${answer}`);
        state.introduced = true;
        sentAnswers.push(answer);
      } else if (!guarded.ok && guarded.agentInstruction) {
        pushAnalysis(
          runtime.analysis,
          'explanation',
          'Explanation of the result',
          0,
          `raw_final_blocked:${guarded.error}`,
        );
      }
    }

    // Empty client reply: prefer a concrete safety ask over premature handoff.
    if (
      !sentAnswers.length
      && !runtime.pendingHandoff
      && !state.handedOff
      && !state.terminalAPendingLeave
    ) {
      const lang = resolveReplyLang(state, text);
      let notice = '';
      let safetyTag = 'empty_reply_safety';
      let reaskKey = null;
      if (state.extras?.tenantIssue) {
        notice = await clientNotice('tenant', lang);
        runtime.pendingHandoff = { mode: 'A', reason: 'tenant_issue' };
        safetyTag = 'tenant_empty_reply_safety';
      } else if (
        state.activeScenario === 'short_term'
        && !state.extras?.shortTermAccepted
        && !(Number(state.period) >= 1)
      ) {
        notice = await clientNotice('short_term', lang);
        safetyTag = 'short_term_empty_reply_safety';
      } else if (
        state.activeScenario === 'postponed'
        && isPostponedMoveIn(
          state.routingMoveInDate || state.savedMoveInDate,
          live.postponedFromDate,
        )
        && !state.extras?.postponedNoticeSent
        && !state.extras?.postponedKeepFar
      ) {
        notice = await clientNotice('postponed', lang);
        state.extras.postponedNoticeSent = true;
        safetyTag = 'postponed_empty_reply_safety';
      } else if (
        (state.activeScenario === 'postponed' || state.category === 'postponed')
        && state.extras?.postponedNoticeSent
        && (state.extras?.postponedKeepFar || looksLikeNegative(text))
      ) {
        notice = await clientNotice('goodbye', lang);
        state.extras.postponedKeepFar = true;
        state.extras.postponedClosed = true;
        runtime.pendingHandoff = { mode: 'A', reason: 'postponed_keep_far' };
        safetyTag = 'postponed_keep_far_empty_reply_safety';
      } else if (state.unitLookupStatus === 'found' && state.unitNumber) {
        const quote = state.extras?.unitQuote;
        if (quote && quote.fitsMoveIn === false) {
          notice = await clientNotice('unit_fit', lang, {
            unit: state.unitNumber,
            availableFrom: quote.availableFrom || (lang === 'ru' ? 'указанной даты' : 'its date'),
            maxMoveInSuffix: quote.maxMoveIn
              ? (lang === 'ru' ? `, окно до ${quote.maxMoveIn}` : `, max window ${quote.maxMoveIn}`)
              : '',
          });
          safetyTag = 'unit_fit_empty_reply_safety';
        } else if (quote && quote.periodSupported === false && Number(state.period) > 0) {
          notice = await clientNotice('unit_period', lang, {
            unit: state.unitNumber,
            period: state.period,
          });
          safetyTag = 'unit_period_empty_reply_safety';
        } else if (!(Number(state.period) > 0) || !(state.routingMoveInDate || state.savedMoveInDate)) {
          if (!(state.routingMoveInDate || state.savedMoveInDate)) {
            reaskKey = 'ask_move_in';
            notice = await clientNotice('ask_move_in', lang);
          } else {
            reaskKey = 'ask_period';
            notice = await clientNotice('ask_period', lang);
          }
          safetyTag = 'unit_empty_reply_safety';
        } else if (quote?.priceForPeriod != null) {
          const cur = quote.currency || state.extras?.currency || '';
          const link = String(quote.link || '').trim();
          notice = await clientNotice('unit_quote', lang, {
            unit: state.unitNumber,
            availableFrom: quote.availableFrom || (lang === 'ru' ? 'уточняется' : 'TBC'),
            period: state.period,
            price: quote.priceForPeriod,
            currencySuffix: cur ? ` ${cur}` : '',
            link,
            linkLine: link ? (lang === 'ru' ? ` Ссылка: ${link}` : ` Link: ${link}`) : '',
          });
          safetyTag = 'unit_quote_empty_reply_safety';
        } else {
          const link = String(quote?.link || state.shownLinks?.[0] || '').trim();
          notice = await clientNotice('unit_next', lang, {
            unit: state.unitNumber,
            link,
            linkLine: link ? (lang === 'ru' ? ` ${link}.` : ` ${link}.`) : '',
          });
          safetyTag = 'unit_empty_reply_safety';
        }
      } else if (handoffSearchGate(state)) {
        const gate = handoffSearchGate(state);
        reaskKey = gate?.error === 'offer_feedback_required'
          ? 'ask_offer_feedback'
          : nextMissingQualifyNoticeKey(state);
        notice = await clientNotice(reaskKey, lang);
        safetyTag = 'search_gate_empty_reply_safety';
      } else if (!state.introduced) {
        notice = await clientNotice('greeting', lang);
        safetyTag = 'greeting_empty_reply_safety';
      } else {
        const emptyGate = assertHandoffAllowed(state, 'empty_reply');
        if (emptyGate) {
          reaskKey = emptyGate.error === 'offer_feedback_required'
            ? 'ask_offer_feedback'
            : nextMissingQualifyNoticeKey(state);
          notice = await clientNotice(reaskKey, lang);
          safetyTag = `empty_reply_blocked:${emptyGate.error}`;
        } else {
          runtime.pendingHandoff = { mode: 'A', reason: 'empty_reply' };
          notice = await clientNotice('fallback', lang);
          safetyTag = 'empty_reply_handoff';
        }
      }
      const oobActive = state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget';
      const oobMin = Number(state.extras?.lastMinPrice);
      const oobBudget = Number(state.budget);
      const oobNeedsGap = oobActive
        && state.extras?.oobMinQuoted
        && !state.extras?.oobGapTold
        && state.apartmentType !== 'room'
        && state.activeScenario !== 'sharing'
        && state.category !== 'sharing'
        && Number.isFinite(oobMin)
        && Number.isFinite(oobBudget)
        && oobBudget > 0
        && oobMin > oobBudget;
      if (oobNeedsGap && (reaskKey === 'continue_known' || state.extras?.lastSearchNotFound)) {
        const gap = Math.round(oobMin - oobBudget);
        notice = lang === 'ru'
          ? `Минимум в каталоге ${oobMin}, до вашего бюджета не хватает ${gap}. Можете увеличить бюджет, сменить тип жилья или дату заезда?`
          : `Catalog minimum is ${oobMin} — that is +${gap} above your budget. Can you raise the budget, or change type/move-in?`;
        state.extras.oobGapTold = true;
        reaskKey = null;
        safetyTag = 'oob_gap_empty_reply_safety';
      } else if (reaskKey === 'continue_known' && state.extras?.lastSearchNotFound) {
        notice = lang === 'ru'
          ? 'По текущим параметрам свободных вариантов нет. Можете сдвинуть дату заезда, изменить тип жилья или увеличить бюджет?'
          : 'No apartments match your current filters. Would you like to change the move-in date, apartment type, or raise the budget?';
        reaskKey = null;
        safetyTag = 'empty_search_flex_safety';
      }
      runtime.reaskKey = reaskKey;
      runtime.safetyTag = safetyTag;
      if (!state.introduced && safetyTag !== 'greeting_empty_reply_safety') {
        notice = await ensureClientOpening(state, lang, notice);
      }
      await deliver(dialogId, state, {
        message: notice,
        keyboard: await operatorKeyboard(),
      });
      state.transcript.push(`Bot: ${notice}`);
      state.introduced = true;
      sentAnswers.push(notice);
      pushAnalysis(runtime.analysis, 'explanation', 'Explanation of the result', 0, safetyTag);
    }

    const elapsedMs = Date.now() - started;
    const elapsed = Math.round(elapsedMs / 1000);
    m.responses.push(elapsed);
    const clientAnswer = sentAnswers.join('\n');
    if (clientAnswer) {
      // Dialog content only — total wall time is response_sec / Analysis header.
      pushAnalysis(runtime.analysis, 'dialog', 'Dialog', null, clientAnswer.slice(0, 2000));
    }
    let bitrixCard = null;
    try {
      bitrixCard = await buildBitrixDealCardPreview(state);
      pushAnalysis(
        runtime.analysis,
        'explanation',
        'Bitrix deal card',
        0,
        bitrixCard.display || bitrixCard.card || bitrixCard,
      );
    } catch (err) {
      bitrixCard = { error: err instanceof Error ? err.message : String(err) };
      pushAnalysis(runtime.analysis, 'explanation', 'Bitrix deal card', 0, bitrixCard);
    }
    const turnMeta = {
      model,
      category: state.category,
      scenario: state.activeScenario,
      tools: runtime.toolTrace.slice(-12),
      tools_called: runtime.toolTrace.map((row) => row?.name).filter(Boolean).slice(-12),
      thinking: runtime.thinking.slice(-3),
      analysis: runtime.analysis.slice(-40),
      bitrix_deal_card: bitrixCard,
      searchedThisTurn: runtime.searchedThisTurn,
      unitNumber: state.unitNumber,
      slots_after_hydrate: state.extras?.slotsAfterHydrate || null,
      slots_end: slotsSnapshot(state),
      safety_tag: runtime.safetyTag || null,
      reask_key: runtime.reaskKey || null,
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

    if (
      state.extras?.sharingMultiResidentHandoff
      && sentAnswers.length
      && !runtime.pendingHandoff
      && !state.handedOff
    ) {
      runtime.pendingHandoff = { mode: 'A', reason: 'sharing_multi_resident' };
      state.extras.sharingMultiResidentHandoff = false;
    }

    if (runtime.pendingHandoff || state.handedOff || state.terminalAPendingLeave) {
      const mode = runtime.pendingHandoff?.mode || 'A';
      const reason = runtime.pendingHandoff?.reason || 'leave_chat';
      const isNonTarget = state.activeScenario === 'non_target' || state.category === 'non_target';
      const alreadyBye = sentAnswers.some((a) => looksLikeGoodbye(a))
        || runtime.pendingAnswers.some((a) => looksLikeGoodbye(a));
      if (isNonTarget && !alreadyBye) {
        const bye = await clientNotice('goodbye', state.language || 'en');
        await deliver(dialogId, state, { message: bye, keyboard: await operatorKeyboard() });
        state.transcript.push(`Bot: ${bye}`);
        sentAnswers.push(bye);
      }
      const needNotify = mode === 'A' && (
        reason === 'sharing_multi_resident'
        || reason === 'qualify_stall'
        || (!runtime.pendingAnswers.length && !sentAnswers.length)
      );
      const notify = needNotify
        ? await clientNotice('handoff', state.language || 'en')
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
    setTimeout(() => {
      refreshCatalog();
    }, 5000);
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
   * With debounce=true waits quiet period like live Bitrix (returns queued; UI pulls reply).
   *
   * @param {string} sessionId
   * @param {string} text
   * @param {{ debounce?: boolean }} [opts]
   * @returns {Promise<object>}
   */
  async function handleSandboxTurn(sessionId, text, opts = {}) {
    const sid = String(sessionId || '').trim() || 'default';
    const dialogId = `sandbox:${botSlug}:${sid}`;
    const chatId = `sandbox-${sid}`;
    const state = store.get(dialogId);
    await ensureBotExtras(state);
    state.extras.sandbox = true;
    if (!Array.isArray(state.extras.sandboxPullQueue)) state.extras.sandboxPullQueue = [];
    const userText = String(text || '');
    const event = {
      type: 'ONIMBOTV2MESSAGEADD',
      eventId: `sandbox-${botSlug}-${sid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      data: {
        bot: { id: botId },
        chat: { id: chatId, dialogId },
        message: {
          id: `sandbox-msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          text: userText,
          authorId: 1,
          date: new Date().toISOString(),
        },
      },
    };

    const useDebounce = opts.debounce === true && messageDebounceMs > 0;
    if (!useDebounce) {
      state.extras.sandboxOut = [];
      state.extras.lastTurn = null;
      await processIncomingMessage(event, { debounceParts: 1 });
      const payload = await finalizeSandboxFlush(dialogId, userText, 1);
      return {
        ...payload,
        sessionId: sid,
        queued: false,
        debounce_ms: 0,
      };
    }

    messageDebouncer.enqueue(dialogId, { text: userText, event });
    const st = messageDebouncer.status(dialogId);
    return {
      ok: true,
      bot: botSlug,
      sessionId: sid,
      queued: true,
      pending: st.pending,
      flushing: st.flushing,
      debounce_ms: messageDebounceMs,
    };
  }

  /**
   * Pull completed sandbox turns after debounce flush.
   *
   * @param {string} sessionId
   * @returns {object}
   */
  function handleSandboxPull(sessionId) {
    const sid = String(sessionId || '').trim() || 'default';
    const dialogId = `sandbox:${botSlug}:${sid}`;
    const state = store.get(dialogId);
    state.extras = state.extras || {};
    if (!Array.isArray(state.extras.sandboxPullQueue)) state.extras.sandboxPullQueue = [];
    const turns = state.extras.sandboxPullQueue.splice(0);
    const st = messageDebouncer.status(dialogId);
    return {
      ok: true,
      bot: botSlug,
      sessionId: sid,
      turns,
      pending: st.pending,
      flushing: st.flushing,
      debounce_ms: messageDebounceMs,
    };
  }

  /**
   * Force flush sandbox debounce buffer now (UI «ответить сейчас»).
   *
   * @param {string} sessionId
   * @returns {Promise<object>}
   */
  async function handleSandboxFlush(sessionId) {
    const sid = String(sessionId || '').trim() || 'default';
    const dialogId = `sandbox:${botSlug}:${sid}`;
    const before = messageDebouncer.status(dialogId);
    if (before.pending <= 0 && !before.flushing) {
      return {
        ok: true,
        bot: botSlug,
        sessionId: sid,
        flushed: false,
        pending: 0,
        flushing: false,
        debounce_ms: messageDebounceMs,
      };
    }
    await messageDebouncer.flush(dialogId);
    const st = messageDebouncer.status(dialogId);
    return {
      ok: true,
      bot: botSlug,
      sessionId: sid,
      flushed: true,
      pending: st.pending,
      flushing: st.flushing,
      debounce_ms: messageDebounceMs,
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
    messageDebouncer.clear(dialogId);
    store.clear(dialogId);
    return { ok: true, bot: botSlug, sessionId: sid };
  }

  return {
    start,
    pollOnce,
    handleMessage,
    processIncomingMessage,
    handleSandboxTurn,
    handleSandboxPull,
    handleSandboxFlush,
    resetSandbox,
    store,
    botSlug,
    botDbId,
    botId,
    messageDebounceMs,
  };
}

