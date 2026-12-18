import { wantsBookingHandoff, wantsOperator } from './reply.js';
import { isCatalogUnitConfirmed } from './scenarios.js';
import { apartmentTypeFromRooms } from './types.js';

const BOT_SELF_BOOK_RE =
  /(?:would you like me to|shall i|can i|let me|i('?ll| will| can)|we can)\s+(?:proceed with (?:the )?book|book(?:ing)?(?:\s+(?:it|this|for you))?|arrange (?:the )?(?:book|view)|handle (?:the )?book)|proceed with the booking for you|я\s+(?:могу\s+)?(?:оформ|провед|заброн)|оформить\s+бронь\s+за\s+вас|провести\s+бронирован/i;

const PLURAL_OPTIONS_RE =
  /\b(several|a few|some|multiple|a couple of)\s+(options?|variants?|apartments?|rooms?|units?)\b/i;
const PLURAL_OPTIONS_RU_RE =
  /(^|[^\p{L}\p{N}])(несколько|пара|ряд)\s+(вариант\w*|опци\w*|квартир\w*|комнат\w*)/iu;

const WAIT_PHRASE_RE =
  /one moment|please wait|подождите|секунд[уы](?:\s+пожалуйста)?|минутк[ау]|одну\s+минуту|момент|hang on|one sec|сейчас (посмотрю|найду|проверю)|i('?ll| will) look|checking.{0,40}(moment|you)|wait a (moment|sec)/i;

const FALSE_FIT_RE =
  /(?:да[, ]+)?(?:вы\s+)?можете заехать|you can (?:check[\s-]?in|move-?in)|подходит(?:\s+ли)?(?:\s+вам)?(?:\s+эт\w*)?(?:\s+дата|\s+заезд)?|fits your (?:date|move)|available for your (?:requested )?date|да,\s*вы можете/i;

const FALSE_FIT_NEG_RE =
  /не\s+подходит|не\s+доступ|not (?:available|fit)|cannot check in|won'?t fit|outside the|beyond the|только с|only (?:from|after)/i;

const FALSE_PERIOD_CLAIM_RE =
  /(?:срок|period|stay).{0,24}подходит|подходит.{0,24}(?:срок|месяц|period)|fits.{0,24}(?:\d+\s*)?months?|(?:can|може[тм]).{0,36}(?:\d+\s*)?(?:months?|мес)|available for (?:your )?(?:\d+\s*)?months?|этот срок (?:вам )?подходит|срок аренды подходит/i;

const AREA_ASK_RE =
  /(?:what|which)\s+(?:area|district|neighbourhood|neighborhood)|preferred area|какой\s+район|в каком районе|какой район (?:вас )?интересу|where (?:do you|would you).{0,20}(?:live|stay|prefer)|which district/i;

const GOODBYE_RE =
  /хорошего дня|всего доброго|до свидания|спасибо за обращение|have a (great|nice|good) day|thank you for (reaching|contacting|your interest)|goodbye|all the best|приятного дня/i;

const POSTPONED_NOTICE_RE =
  /бронирован\p{L}*\s+становится\s+доступн|booking becomes available|можете ли заехать раньше|can you move in before|максимум за\s*3-4\s*месяц|2–3\s*недел/iu;

const EMPTY_SEARCH_EXPLAIN_RE =
  /не\s+нашёл|не\s+нашел|не\s+нашл|нет\s+(?:подход|свободн|вариант)|(?:don'?t|do not)\s+have\s+(?:any\s+)?(?:apartments?|options?|units?)|no (?:matching |suitable |available )?options?|couldn'?t find|could not find|nothing (?:available|matched|found)|no apartments?\b|по\s+этим\s+(?:параметр|фильтр)|for (?:your |these )?filters|at (?:your )?budget|на\s+ваш\s+бюджет|сейчас нет|currently (?:no|not)|unavailable for|minimum (?:price|in (?:our |the )?catalog)|каталог\w*\s+минимум|минимум\s+в\s+каталог/i;

const ROOM_PUSH_RE =
  /\bshared\s+apartment\b|\bsharing\b|\bsingle\s*room\b|\bensuite(?:\s+room)?\b|look(?:ing)? for a room|room in a (?:shared|coliving)|комнат[ауы]\s+в\s+(?:шеринг|sharing)|совместн\w*\s+квартир|подселен/i;

const REASK_PATTERNS = [
  {
    field: 'period',
    has: (s) => Number(s.period) > 0,
    re: /how long|how many months|на какой срок|на сколько\s+(?:месяц|мес)|срок аренд|how long (are you|do you).*(stay|rent)|duration of (your )?stay|confirm.{0,20}(?:period|stay|срок)|подтверд\w*.{0,20}срок/i,
  },
  {
    field: 'budget',
    has: (s) => Number(s.budget) > 0,
    re: /what('?s| is) your (monthly )?budget|какой\s+у\s+вас\s+бюджет|бюджет в месяц|how much.*(pay|spend)|confirm.{0,20}budget|подтверд\w*.{0,20}бюджет/i,
  },
  {
    field: 'move_in',
    has: (s) => Boolean(s.routingMoveInDate || s.savedMoveInDate || s.extras?.days_to_checkin != null),
    re: /when (would you|do you|are you).*(check in|move in)|когда.*(заезд|заехать|переезд)|(?<!different |another |later |earlier |other |new |смен\w* |друг\w* )move-?in date|(?<!друг\w* |смен\w* )дата заезда|confirm.{0,24}(?:move-?in|check-?in|date)|подтверд\w*.{0,24}(?:заезд|дат)/i,
  },
  {
    field: 'type',
    has: (s) => Boolean(s.apartmentType) || (Array.isArray(s.types) && s.types.length > 0),
    re: /what (?:type|kind) of (?:apartment|flat|unit|housing)|which (?:apartment )?type|studio or|1\s*br or|какой\s+тип|какой\s+вариант\s+жиль|студия или|сколько\s+комнат|1\s*или\s*2\s*спальн|confirm.{0,20}type|подтверд\w*.{0,20}тип/i,
  },
  {
    field: 'residents',
    has: (s) => Boolean(s.residents),
    re: /how many (?:people|persons|guests|residents)|who will (?:stay|live)|сколько\s+человек|кто\s+будет\s+прожив|на\s+сколько\s+человек|confirm.{0,20}residents|подтверд\w*.{0,20}(?:жильц|человек)/i,
  },
  {
    field: 'unit',
    has: (s) => Boolean(s.unitNumber),
    re: / wh(?:at|ich) unit|unit number|какой\s+(?:номер\s+)?(?:юнит|unit|объект)|номер\s+юнит|which apartment (?:number|code)|confirm.{0,20}unit|подтверд\w*.{0,20}(?:юнит|объект)/i,
  },
  {
    field: 'area',
    has: (s) => Array.isArray(s.area) && s.area.length > 0,
    re: /(?:what|which)\s+(?:area|district)|preferred area|какой\s+район|в каком районе|confirm.{0,20}(?:area|district|район)|подтверд\w*.{0,20}район/i,
  },
];

/** Apartment type downgrade order for out_of_budget (rooms codes). */
export const OOB_TYPE_LADDER = [3, 2, 1, 0];

/**
 * Next lower apartment type for out_of_budget ladder (3→2→1→studio).
 *
 * @param {number[]|null|undefined} types
 * @returns {number|null}
 */
export function nextOobTypeDown(types) {
  const cur = Array.isArray(types) && types.length ? Number(types[0]) : null;
  if (!Number.isFinite(cur)) return 1;
  if (cur === 10 || cur === 11) return null;
  const idx = OOB_TYPE_LADDER.indexOf(cur);
  if (idx === -1) {
    if (cur > 3) return 3;
    return 0;
  }
  if (idx >= OOB_TYPE_LADDER.length - 1) return null;
  return OOB_TYPE_LADDER[idx + 1];
}

/**
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function oobApartmentLadderExhausted(state) {
  const types = state.types || [];
  if (!types.length) return Boolean(state.extras?.oobStudioOffered);
  const t = Number(types[0]);
  return t === 0 || Boolean(state.extras?.oobStudioOffered);
}

/**
 * Block early leave while out_of_budget ladder is incomplete.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function oobLeaveGate(state) {
  const oob = state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget';
  if (!oob) return null;
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  let lastUser = '';
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (String(lines[i]).startsWith('User: ')) {
      lastUser = String(lines[i]).slice(6);
      break;
    }
  }
  if (wantsOperator(lastUser)) return null;
  if (!state.extras?.oobMinQuoted) {
    return {
      ok: false,
      blocked: true,
      error: 'oob_min_required',
      agentInstruction:
        'Out of budget: call get_min_price, tell the client the catalog minimum and how much to raise the budget, then continue the ladder. Do not leave_chat yet.',
    };
  }
  if (!oobApartmentLadderExhausted(state)) {
    const next = nextOobTypeDown(state.types);
    const label = next == null ? 'studio' : apartmentTypeFromRooms(next) || String(next);
    return {
      ok: false,
      blocked: true,
      error: 'oob_ladder',
      agentInstruction:
        `Out of budget ladder incomplete. Offer the next lower type (${label}) after budget/date flex refusals, then search_apartments. Do not leave_chat or say you are transferring until studio (or room) step is done or the client asks for a human.`,
    };
  }
  return null;
}

/**
 * Sharing may leave only after residents known, client asked for a human,
 * or scripted sharing-specialist handoff reason.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string|null|undefined} [leaveReason]
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function sharingLeaveGate(state, leaveReason = null) {
  void leaveReason;
  const sharing = state.activeScenario === 'sharing' || state.category === 'sharing';
  if (!sharing) return null;
  // Same leave rules as private_apartment: handoffSearchGate / operator intent — not early specialist.
  return null;
}

/**
 * Block leave/show when catalog unit does not fit move-in window.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function unitFitLeaveGate(state) {
  if (!isCatalogUnitConfirmed(state)) return null;
  const quote = state.extras?.unitQuote;
  const hasMoveIn = Boolean(state.routingMoveInDate || state.savedMoveInDate);
  if (!quote) {
    if (!hasMoveIn) return null;
    return {
      ok: false,
      blocked: true,
      error: 'unit_fit_unknown',
      agentInstruction:
        `Unit ${state.unitNumber} is in focus but unitQuote is missing. Call get_apartment / rebuild quote, tell fit vs move-in, then continue. Do not leave_chat for a viewing yet.`,
    };
  }
  if (quote.fitsMoveIn !== false) return null;
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  let lastUser = '';
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (String(lines[i]).startsWith('User: ')) {
      lastUser = String(lines[i]).slice(6);
      break;
    }
  }
  if (wantsOperator(lastUser) || wantsBookingHandoff(lastUser)) return null;
  if (
    /\b(other|another)\s+(unit|option|apartment|room|variant)|друг(ой|ие|ую)\s+вариант|альтернатив|другие вариант|else\s+(please|options?)/i
      .test(lastUser)
  ) {
    return null;
  }
  return {
    ok: false,
    blocked: true,
    error: 'unit_fit_block',
    agentInstruction:
      `Unit ${state.unitNumber} does not fit the client move-in (availableFrom ${quote.availableFrom || '?'}`
      + `${quote.maxMoveIn ? `, max ${quote.maxMoveIn}` : ''}). Tell them it does not fit; offer to change the date inside the window or search other units. Do not leave_chat for a viewing yet.`,
  };
}

/**
 * False “fits move-in” claim in a sentence that is not negated in that same sentence.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasFalseFitClaim(text) {
  const parts = String(text || '').split(/(?<=[.!?…])(?:\s+|$)/).filter(Boolean);
  const chunks = parts.length ? parts : [String(text || '')];
  return chunks.some((s) => FALSE_FIT_RE.test(s) && !FALSE_FIT_NEG_RE.test(s));
}

/**
 * False “stay/period fits” claim when periodSupported=false.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function hasFalsePeriodClaim(text) {
  const parts = String(text || '').split(/(?<=[.!?…])(?:\s+|$)/).filter(Boolean);
  const chunks = parts.length ? parts : [String(text || '')];
  return chunks.some((s) => FALSE_PERIOD_CLAIM_RE.test(s) && !FALSE_FIT_NEG_RE.test(s));
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeGoodbye(text) {
  return GOODBYE_RE.test(String(text || ''));
}

export { looksLikeOfferReject, hasOfferRejectReason } from './reply.js';

/**
 * Non-target leave requires a goodbye already sent this turn or just before.
 *
 * @param {import('./state.js').DialogState} state
 * @param {{ pendingAnswers?: string[] }|null|undefined} runtime
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function nonTargetGoodbyeGate(state, runtime = null) {
  const nt = state.activeScenario === 'non_target' || state.category === 'non_target';
  if (!nt) return null;
  const pending = (runtime?.pendingAnswers || []).join('\n');
  if (looksLikeGoodbye(pending)) return null;
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '');
    if (line.startsWith('Bot: ') && looksLikeGoodbye(line.slice(5))) return null;
    if (line.startsWith('User: ')) break;
  }
  const lang = state.language === 'ru'
    ? 'Russian'
    : state.language === 'yue'
      ? 'Cantonese'
      : 'English';
  return {
    ok: false,
    blocked: true,
    error: 'non_target_goodbye_required',
    agentInstruction:
      `non_target: call make_answer with a polite goodbye in ${lang} first (e.g. «Спасибо за обращение, хорошего дня!» / «Thank you for reaching out — have a great day!» / «多謝聯絡，祝你有美好嘅一日！»), then leave_chat.`,
  };
}

/**
 * Explicit client request to switch reply language.
 *
 * @param {string} text
 * @returns {'en'|'ru'|'yue'|null}
 */
export function explicitLanguageSwitch(text) {
  const t = String(text || '');
  if (/(?:english\s+please|in\s+english|speak\s+english|switch to english|на английск)/i.test(t)) {
    return 'en';
  }
  if (/(?:на\s+русском|по[- ]?русски|russian\s+please|speak\s+russian|switch to russian)/i.test(t)) {
    return 'ru';
  }
  if (
    /(?:cantonese|in\s+cantonese|speak\s+cantonese|switch to cantonese|广东话|廣東話|粤语|粵語|用中文|繁體中文|中文\s*please)/i.test(
      t,
    )
  ) {
    return 'yue';
  }
  return null;
}

/**
 * Client-facing reply that only asks to wait, with no options/action.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isWaitOnlyReply(text) {
  const t = String(text || '').trim();
  if (!t || /https?:\/\//i.test(t) || t.length >= 120) return false;
  if (!WAIT_PHRASE_RE.test(t)) return false;
  const stripped = t.replace(WAIT_PHRASE_RE, '').replace(/[.!,…?\s]+/g, '').trim();
  return stripped.length < 8;
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {string|null}
 */
export function detectKnownFieldReask(state, text) {
  const t = String(text || '');
  if (!t.includes('?') && !/[?？]/.test(t)) return null;
  for (const row of REASK_PATTERNS) {
    if (row.has(state) && row.re.test(t)) return row.field;
  }
  return null;
}

/**
 * Next client_notices key for qualification: never re-ask a field already in state.
 * Priority: move_in → period → type → budget → continue_known (area never asked).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {'ask_move_in'|'ask_period'|'ask_type'|'ask_budget'|'continue_known'}
 */
export function nextMissingQualifyNoticeKey(state) {
  const hasMoveIn = Boolean(
    state.routingMoveInDate || state.savedMoveInDate || state.extras?.days_to_checkin != null,
  );
  if (!hasMoveIn) return 'ask_move_in';
  if (!(Number(state.period) >= 1)) return 'ask_period';
  const hasType = Boolean(state.apartmentType)
    || (Array.isArray(state.types) && state.types.length > 0)
    || isCatalogUnitConfirmed(state);
  if (!hasType) return 'ask_type';
  if (!(Number(state.budget) > 0)) return 'ask_budget';
  return 'continue_known';
}

/**
 * Core qualify slots still missing (move-in / period / budget).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {number}
 */
export function countMissingCoreQualify(state) {
  let n = 0;
  if (!(state.routingMoveInDate || state.savedMoveInDate || state.extras?.days_to_checkin != null)) {
    n += 1;
  }
  if (!(Number(state.period) >= 1)) n += 1;
  if (!(Number(state.budget) > 0)) n += 1;
  return n;
}

/**
 * Client mentions a photo/image the bot cannot see.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeImageMention(text) {
  const t = String(text || '');
  return (
    /\b(photo|photos|picture|pictures|image|images|screenshot|pic|pics)\b/i.test(t)
    || /(?:^|[^\p{L}\p{N}])(?:фото|картинк\p{L}*|изображен\p{L}*|скрин\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(t)
    || /\[\s*image\s*\]|attached (?:a |an )?(?:photo|image|picture)/i.test(t)
  );
}

/**
 * Non-catalog URLs only (Instagram / site dump) with little free text.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeNonCatalogLinkDump(text) {
  const t = String(text || '').trim();
  const urls = t.match(/https?:\/\/[^\s)\]]+/gi) || [];
  if (!urls.length) return false;
  const allForeign = urls.every((u) => !/colife\.(?:hk|ae)|\/tproduct\//i.test(u));
  if (!allForeign) return false;
  const rest = t.replace(/https?:\/\/[^\s)\]]+/gi, ' ').replace(/\s+/g, ' ').trim();
  return rest.length < 48;
}

/**
 * Reply language mismatches locked dialog language.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @returns {boolean}
 */
export function isLanguageMismatch(state, text) {
  const lang = state.language || 'en';
  const t = String(text || '');
  const cyr = (t.match(/[А-Яа-яЁё]/g) || []).length;
  const lat = (t.match(/[A-Za-z]/g) || []).length;
  const cjk = (t.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g) || []).length;
  if (lang === 'ru') return cyr < 3 && (lat >= 6 || cjk >= 4);
  if (lang === 'yue') return cjk < 2 && (lat >= 8 || cyr >= 5);
  if (lang === 'en') return lat < 3 && (cyr >= 5 || cjk >= 4);
  return false;
}

/**
 * Harden client-facing make_answer.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @param {{ searchedThisTurn?: boolean, lastSearchCount?: number }|null|undefined} runtime
 * @returns {{ ok: true, text: string }|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function guardMakeAnswer(state, text, runtime = null) {
  let t = String(text || '').trim();
  if (!t) {
    return {
      ok: false,
      blocked: true,
      error: 'empty_answer',
      agentInstruction: 'make_answer text is empty. Send a concrete client reply.',
    };
  }

  if (isWaitOnlyReply(t)) {
    return {
      ok: false,
      blocked: true,
      error: 'wait_without_action',
      agentInstruction:
        'Do not tell the client to wait. Call search_apartments / get_apartment / the next script step and send a concrete reply with options or the next question.',
    };
  }

  if (BOT_SELF_BOOK_RE.test(t)) {
    return {
      ok: false,
      blocked: true,
      error: 'bot_self_book',
      agentInstruction:
        'Never offer to book/view yourself. Call leave_chat and send skill:client_notices#handoff (terminal A). Operator handles booking.',
    };
  }

  if (isLanguageMismatch(state, t)) {
    const need = state.language === 'ru'
      ? 'Russian'
      : state.language === 'yue'
        ? 'Cantonese (Traditional Chinese)'
        : 'English';
    return {
      ok: false,
      blocked: true,
      error: 'language_mismatch',
      agentInstruction: `Rewrite the entire client reply in ${need} only (Dialog state language=${state.language}). Keep links and unit codes as-is.`,
    };
  }

  if (
    state.extras?.postponedNoticeSent
    && (state.activeScenario === 'postponed' || state.category === 'postponed' || state.extras?.postponedKeepFar)
    && POSTPONED_NOTICE_RE.test(t)
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'postponed_notice_repeat',
      agentInstruction:
        'postponed notice already sent. Do NOT repeat skill:client_notices#postponed. Follow scenario step 6: if client refuses earlier move-in («нет») — warm goodbye + leave_chat / terminal A (handoff). If client accepts earlier date — exit to Main. If asks price only — say prices cannot be predicted yet (no goodbye).',
    };
  }

  if (state.extras?.tenantIssue || state.extras?.housingBreakageHint) {
    if (
      /(?:заезд|заехать|дата заезда|move-?in|check-?in|бюджет|budget|на какой срок|how long|how many months|продолжим подбор|подбер)/i.test(t)
    ) {
      return {
        ok: false,
        blocked: true,
        error: 'tenant_no_qualify',
        agentInstruction:
          'This is a current tenant / maintenance case (non_target). Do not ask for move-in, budget, or stay length. Acknowledge the issue and leave_chat / connect a specialist.',
      };
    }
  }

  const quote = state.extras?.unitQuote;
  if (quote?.fitsMoveIn === false && hasFalseFitClaim(t)) {
    return {
      ok: false,
      blocked: true,
      error: 'unit_fit_false_claim',
      agentInstruction:
        `Do not say the unit fits. fitsMoveIn=false (availableFrom ${quote.availableFrom || '?'}`
        + `${quote.maxMoveIn ? `, maxMoveIn ${quote.maxMoveIn}` : ''}). State that the date does not fit and offer another date in the window or other units.`,
    };
  }

  if (quote?.periodSupported === false && (hasFalsePeriodClaim(t) || hasFalseFitClaim(t))) {
    const bands = Array.isArray(quote.priceVariants)
      ? quote.priceVariants.map((v) => v.period).filter(Boolean).join(', ')
      : '';
    return {
      ok: false,
      blocked: true,
      error: 'unit_period_false_claim',
      agentInstruction:
        `Do not say the stay fits. periodSupported=false for ${quote.periodMonths || state.period} months.`
        + ` Offer only listed bands${bands ? `: ${bands}` : ''} or another unit.`,
    };
  }

  if (AREA_ASK_RE.test(t) && (/[?？]/.test(t) || /уточните|подскажите|please tell|could you/i.test(t))) {
    return {
      ok: false,
      blocked: true,
      error: 'area_ask_forbidden',
      agentInstruction:
        'Do not ask for area/district — it is optional. Search with budget+period (and known filters). Area only if the client names it.',
    };
  }

  if (
    !(Number(state.budget) > 0)
    && !isCatalogUnitConfirmed(state)
    && state.activeScenario !== 'sharing'
    && state.category !== 'sharing'
  ) {
    const offersCatalog =
      /\/tproduct\//i.test(t)
      || /colife\.(?:hk|ae)\//i.test(t)
      || /подходящ\p{L}*\s+вариант|вот\s+(?:подходящ\p{L}*\s+)?вариант|here(?:'s| is) (?:a |an |one )?option|found (?:a |an )?(?:studio|apartment|unit)|рекомендую\s+(?:студи|квартир|вариант)/iu.test(
        t,
      );
    if (offersCatalog) {
      return {
        ok: false,
        blocked: true,
        error: 'budget_required_before_offer',
        agentInstruction:
          'Ask monthly budget (ask_budget) before offering catalog units or links. Do not invent listings. Order: move_in → period → type → budget → search_apartments.',
      };
    }
  }

  const oob = state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget';
  const sharingFlex = state.activeScenario === 'sharing'
    || state.category === 'sharing'
    || state.apartmentType === 'room';
  let oobGapMentioned = false;
  if (oob && state.extras?.oobMinQuoted && !state.extras?.oobGapTold && !sharingFlex) {
    const min = Number(state.extras?.lastMinPrice);
    const budget = Number(state.budget);
    if (Number.isFinite(min) && Number.isFinite(budget) && budget > 0 && min > budget) {
      const gap = Math.round(min - budget);
      const compact = t.replace(/[\s,\u00a0]/g, '');
      oobGapMentioned = compact.includes(String(gap)) || compact.includes(String(min));
      if (!oobGapMentioned) {
        return {
          ok: false,
          blocked: true,
          error: 'oob_gap_required',
          agentInstruction:
            `Out of budget: tell the catalog minimum ${min} and that the client needs +${gap} on the budget (or flex date/type). Include the numbers in make_answer.`,
        };
      }
    }
  }

  if (
    state.apartmentType === 'apartment'
    && ROOM_PUSH_RE.test(t)
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'apartment_only_no_room',
      agentInstruction:
        'Client asked for a whole apartment (not a room). Do not suggest sharing/room. After empty search: state that no apartment matched the filters, then ONE flex among area / move-in / apartment type (studio–3BR) / budget — keep apartment, not room.',
    };
  }

  const emptyExplained = EMPTY_SEARCH_EXPLAIN_RE.test(t) || oobGapMentioned;
  if (
    state.extras?.lastSearchNotFound
    && (runtime?.searchedThisTurn || state.extras?.lastSearchNotFound)
    && /[?？]/.test(t)
    && !emptyExplained
  ) {
    return {
      ok: false,
      blocked: true,
      error: 'empty_search_reason_required',
      agentInstruction:
        'Search returned no options. First say clearly that nothing matched the current filters (budget/type/date), then ask ONE flex question. Do not jump to alternatives without stating why.',
    };
  }

  const reask = detectKnownFieldReask(state, t);
  if (reask) {
    const shortTermPeriodAsk = reask === 'period' && state.activeScenario === 'short_term';
    const flexAfterEmpty = Boolean(state.extras?.lastSearchNotFound)
      && ['budget', 'move_in', 'period', 'type'].includes(reask)
      && /increase|raise|higher|увелич|поднят|выше|гибк|flex|different|another|later|earlier|other|смен|измен|друг(ой|ая|ое|ие)|позднее|раньше/i.test(
        t,
      );
    if (!shortTermPeriodAsk && !flexAfterEmpty) {
      return {
        ok: false,
        blocked: true,
        error: 'reask_known_field',
        agentInstruction:
          `Do not ask for ${reask} — it is already set in Dialog state. Proceed with search/quote or ask only a missing field.`,
      };
    }
  }

  const n = Number(runtime?.lastSearchCount);
  const recentLinks = (state.shownLinks || []).slice(-5);
  const searchJustRan = Boolean(runtime?.searchedThisTurn) || (Number.isFinite(n) && n > 0);

  if (searchJustRan && recentLinks.length && Number(n) > 0) {
    const hasLink = /https?:\/\//i.test(t) || recentLinks.some((link) => t.includes(link));
    if (!hasLink) {
      return {
        ok: false,
        blocked: true,
        error: 'links_required',
        agentInstruction:
          `Include option link(s) in make_answer. N=${n}. Links: ${recentLinks.join(' ')}`,
      };
    }
  }

  const count = Number.isFinite(n) ? n : (recentLinks.length === 1 && searchJustRan ? 1 : null);
  if (count === 1 && (PLURAL_OPTIONS_RE.test(t) || PLURAL_OPTIONS_RU_RE.test(t))) {
    t = t
      .replace(PLURAL_OPTIONS_RE, 'an option')
      .replace(PLURAL_OPTIONS_RU_RE, '$1один вариант');
  }

  if (oobGapMentioned) {
    state.extras.oobGapTold = true;
  }

  return { ok: true, text: t };
}
