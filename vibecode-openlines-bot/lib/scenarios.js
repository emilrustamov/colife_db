import olBotConfig from '../config/ol-bot.js';
import { canReplaceCategory } from './categories.js';
import { loadApartments } from './catalog.js';
import { getBotSettingJson } from './settings.js';
import { apartmentTypeFromRooms, roomsFromCatalogType } from './types.js';
import { localizeReplyTypeLabels } from './reply.js';
import {
  classifyBudgetTarget,
  extractDaysToCheckin,
  extractSearchArgs,
  parseIsoDate,
} from './searchApartment.js';

/**
 * Scenario ↔ CRM category (null = scenario-only, e.g. urgent).
 * Allowed keys per bot come from ol_bot_settings.scenario_keys.
 *
 * @type {Record<string, { scenario: string, category: string|null }>}
 */
export const ROUTES = {
  ejari: { scenario: 'ejari', category: 'ejari' },
  non_target: { scenario: 'non_target', category: 'non_target' },
  out_of_budget: { scenario: 'out_of_budget', category: 'out_of_budget' },
  postponed: { scenario: 'postponed', category: 'postponed' },
  sharing: { scenario: 'sharing', category: 'sharing' },
  short_term: { scenario: 'short_term', category: 'short_term' },
  urgent_move_in: { scenario: 'urgent_move_in', category: null },
  private_apartment: { scenario: 'private_apartment', category: 'private_apartment' },
  corporate_accommodation: { scenario: 'corporate_accommodation', category: 'corporate_accommodation' },
};

export const SCENARIO_NAMES = Object.keys(ROUTES);

/**
 * Unit mentioned or confirmed — blocks postponed/sharing/private auto-routes.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {boolean}
 */
export function isUnitInFocus(state) {
  if (!state) return false;
  if (state.unitLookupStatus === 'found') return true;
  return Boolean(String(state.unitNumber || '').trim());
}

/**
 * Catalog hit confirmed — sell/quote/leave gates for that unit.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {boolean}
 */
export function isCatalogUnitConfirmed(state) {
  if (!state) return false;
  return state.unitLookupStatus === 'found' && Boolean(String(state.unitNumber || '').trim());
}

/**
 * @param {string|null|undefined} name
 * @returns {boolean}
 */
export function isValidScenarioKey(name) {
  return /^[a-z][a-z0-9_]*$/.test(String(name || ''));
}

/**
 * @param {string|null|undefined} name
 * @returns {boolean}
 */
export function isScenarioName(name) {
  const key = String(name || '');
  return SCENARIO_NAMES.includes(key) || isValidScenarioKey(key);
}

/**
 * Allowed scenario keys for a bot from ol_bot_settings.scenario_keys.
 *
 * @param {number|null|undefined} botId
 * @returns {Promise<string[]>}
 */
export async function loadScenarioNames(botId = null) {
  const id = botId != null ? Number(botId) : 0;
  const fromSettings = await getBotSettingJson(id || null, 'scenario_keys', null);
  if (Array.isArray(fromSettings) && fromSettings.length) {
    return [...new Set(fromSettings.map(String).filter(isValidScenarioKey))];
  }
  if (id > 0) {
    throw new Error(`scenario_keys missing for bot_id=${id}`);
  }
  return [...SCENARIO_NAMES];
}

/**
 * @param {string|null|undefined} category
 * @returns {string|null}
 */
export function scenarioForCategory(category) {
  const key = String(category || '');
  const hit = Object.values(ROUTES).find((r) => r.category === key);
  return hit ? hit.scenario : null;
}

/**
 * @param {string|null|undefined} scenario
 * @returns {string|null}
 */
export function categoryForScenario(scenario) {
  const hit = ROUTES[String(scenario || '')];
  return hit?.category || null;
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string|null} scenario
 * @param {string[]|null} [allowedNames]
 * @returns {{ ok: boolean, activeScenario: string|null, error?: string, agentInstruction?: string }}
 */
export function activateScenario(state, scenario, allowedNames = null) {
  if (!scenario || scenario === 'main') {
    state.activeScenario = null;
    return { ok: true, activeScenario: null };
  }
  const key = String(scenario);
  if (Array.isArray(allowedNames)) {
    if (!allowedNames.includes(key)) {
      return { ok: false, activeScenario: state.activeScenario, error: 'unknown_scenario' };
    }
  } else if (!isScenarioName(key)) {
    return { ok: false, activeScenario: state.activeScenario, error: 'unknown_scenario' };
  }
  state.activeScenario = key;
  if (key === 'sharing' && !state.apartmentType) {
    state.apartmentType = 'room';
  }
  const mappedCategory = categoryForScenario(key);
  if (mappedCategory && !state.category) {
    state.category = mappedCategory;
  }
  return {
    ok: true,
    activeScenario: key,
    agentInstruction:
      `Scenario "${key}" is now active for THIS turn. Follow that scenario's first-reply steps and call make_answer with the required client message before ending. Do not end the turn silently.`,
  };
}

export { apartmentTypeFromRooms, roomsFromCatalogType };

/**
 * Active sharing scenario/category (not merely apartmentType=room).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function isSharingRoute(state) {
  return state.category === 'sharing' || state.activeScenario === 'sharing';
}

/**
 * HK catalog room products (Single/Ensuite), not AE sharing bedspace.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {boolean}
 */
export function isCatalogRoomType(state) {
  return (state?.types || []).some((t) => Number(t) === 10 || Number(t) === 11);
}

/**
 * Sharing lead for catalog guards (route or explicit room).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function isSharingLead(state) {
  if (isCatalogRoomType(state)) return false;
  return isSharingRoute(state) || state.apartmentType === 'room';
}

/**
 * Block apartment catalog tools for sharing/room leads.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {false|{ error: string, agentInstruction: string }}
 */
export function blockApartmentCatalogTools(state) {
  if (!isSharingLead(state)) return false;
  return {
    error: 'sharing_no_catalog',
    agentInstruction:
      'Sharing/room lead: catalog has apartments only. Do not quote room prices. Collect missing params, qualify_lead(sharing), terminal A — no search/get_min_price.',
  };
}

/**
 * @param {import('./state.js').DialogState} state
 * @returns {string|null}
 */
export function resolveApartmentType(state) {
  // Room wins only on an active sharing route (stale types must not override).
  if (isSharingRoute(state) && state.apartmentType === 'room') return 'room';
  if (Array.isArray(state.types) && state.types.length) {
    return apartmentTypeFromRooms(state.types[0]);
  }
  if (state.apartmentType) return String(state.apartmentType);
  if (isSharingRoute(state)) return 'room';
  return null;
}

/**
 * Move-in strictly after bot postponedFromDate (settings), else config default.
 *
 * @param {string|null|undefined} ddMmYyyy
 * @param {string|null|undefined} [postponedFromDate]
 * @returns {boolean}
 */
export function isPostponedMoveIn(ddMmYyyy, postponedFromDate = null) {
  const move = parseIsoDate(ddMmYyyy);
  if (!move) return false;
  const from = parseIsoDate(postponedFromDate || olBotConfig.postponedFromDate);
  if (!from) return false;
  return move.getTime() > from.getTime();
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeRoomRequest(text) {
  const t = String(text || '');
  // Catalog products (HK Single/Ensuite, whole apartments) are not sharing leads.
  if (
    /\b(?:ensuite(?:\s+room)?|single\s+room|private\s+room|studio|[1-3]\s*-?\s*br|[1-3]\s*-?\s*bedrooms?|bedroom\s*apartment|квартир)\b/i.test(
      t,
    )
  ) {
    return false;
  }
  return /\b(room|bedspace|bed\s*space|partition|master[-\s]?room|shared\s*room|shared\s*accommodation|co-?living|комнат[аыу]|койк)/i.test(t);
}

/**
 * Stay duration is short-term — not "move in in N days".
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeShortTerm(text) {
  const t = String(text || '');
  return (
    /\b(weekly|per\s*week|week\s*option|short[-\s]?term)\b/i.test(t)
    || /посуточ|понедельн|подмесяц/i.test(t)
    || /(?:^|[^\p{L}\p{N}])на\s+неделю(?=[^\p{L}\p{N}]|$)/iu.test(t)
    || /\bless\s+than\s+a\s+month\b/i.test(t)
    || /(?:^|[^\p{L}\p{N}])меньше\s+месяца(?=[^\p{L}\p{N}]|$)/iu.test(t)
    || /(?:^|[^\p{L}\p{N}])(?:for|на|сроком)\s*([1-9]|[12]\d)\s*(?:days?|дн(?:я|ей|ень)?)(?=[^\p{L}\p{N}]|$)/iu.test(t)
    || /(?:^|[^\p{L}\p{N}])([1-9]|[12]\d)\s*(?:days?|дн(?:я|ей|ень)?)\s*(?:rental|stay|аренд|прожив)/iu.test(t)
  );
}

/**
 * @param {Date} date
 * @returns {string}
 */
function formatDdMmYyyy(date) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

/**
 * @param {number|null|undefined} period
 * @returns {string|null}
 */
export function stayDurationFromPeriod(period) {
  const p = Number(period);
  if (!Number.isFinite(p) || p <= 0) return null;
  if (p <= 0.5) return '1-14_days';
  if (p < 1) return '15-29_days';
  if (p < 2) return '1_month';
  if (p <= 3) return '2-3_months';
  if (p <= 6) return '4-6_months';
  if (p <= 8) return '7-8_months';
  return '9-12_months';
}

/**
 * @param {number|null|undefined} days
 * @returns {string|null}
 */
export function planningFromDays(days) {
  if (days == null || !Number.isFinite(Number(days))) return null;
  const n = Number(days);
  if (n <= 1) return 'urgent';
  if (n <= 14) return 'within_two_weeks';
  if (n <= 31) return 'during_this_month';
  return 'in_a_month_or_more';
}

/**
 * Enrich CRM leave fields from known dialog state before snapshot write.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {void}
 */
export function enrichStateForLeave(state) {
  const resolvedType = resolveApartmentType(state);
  if (resolvedType) state.apartmentType = resolvedType;
  if (state.period != null) {
    const derived = stayDurationFromPeriod(state.period);
    if (derived) state.stayDuration = derived;
  }
  if (state.extras?.days_to_checkin != null) {
    state.planningToMove = planningFromDays(state.extras.days_to_checkin);
  }
  if (!state.savedMoveInDate && state.routingMoveInDate && /^\d{2}-\d{2}-\d{4}$/.test(state.routingMoveInDate)) {
    state.savedMoveInDate = state.routingMoveInDate;
  }
  if (!state.category) {
    state.category = categoryForScenario(state.activeScenario) || 'no_information';
  }
  state.extras.leaveSnapshot = {
    budget: state.budget,
    residents: state.residents,
    stay_duration: state.stayDuration,
    apartment_type: state.apartmentType,
    planning_to_move: state.planningToMove,
    category: state.category,
    move_in: state.savedMoveInDate || state.routingMoveInDate || null,
  };
}

/**
 * Re-scan transcript user lines into state (before leave).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {void}
 */
export function hydrateStateFromTranscript(state) {
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  for (const line of lines) {
    if (!String(line).startsWith('User: ')) continue;
    const body = String(line).slice(6);
    if (isRobotOnlyMessage(body)) continue;
    hydrateStateFromText(state, body);
  }
}

/**
 * Drop Bitrix/WhatsApp quote echoes (dashed previous-bot blocks) so hydrate
 * does not pick dates/types from the pasted assistant message.
 *
 * @param {string} text
 * @returns {string}
 */
export function clientTextForHydrate(text) {
  let t = String(text || '');
  // Blocks between long dash separators: keep only the client tail.
  if (/-{20,}/.test(t)) {
    const parts = t.split(/\n?-{20,}\n?/);
    const last = parts[parts.length - 1] || '';
    if (String(last).trim()) t = last;
    else t = parts.filter((p) => String(p).trim()).pop() || t;
  }
  return String(t).trim();
}

/**
 * Fill dialog state from the latest user utterance and route scenario when obvious.
 *
 * @param {import('./state.js').DialogState} state
 * @param {string} text
 * @param {{ postponedFromDate?: string|null, allowedScenarios?: string[]|null }} [opts]
 * @returns {void}
 */
export function hydrateStateFromText(state, text, opts = {}) {
  text = clientTextForHydrate(text);
  if (!text) return;

  const prevBudget = state.budget;
  const prevPeriod = state.period;
  const prevTypes = JSON.stringify(state.types || []);
  const prevArea = JSON.stringify(state.area || []);
  const prevMoveIn = state.routingMoveInDate || state.savedMoveInDate || null;

  const botId = Number(state?.extras?.botDbId) || null;
  const portalId = Number(state?.extras?.portalId) || null;
  const postponedFrom = opts.postponedFromDate
    || state.extras?.postponedFromDate
    || olBotConfig.postponedFromDate;
  const allowedScenarios = Array.isArray(opts.allowedScenarios)
    ? opts.allowedScenarios
    : (Array.isArray(state.extras?.allowedScenarios) ? state.extras.allowedScenarios : null);
  const route = (name) => {
    const activated = activateScenario(state, name, allowedScenarios);
    if (activated?.ok !== false && name) state.extras.routedByCode = true;
    return activated;
  };
  const args = extractSearchArgs(text, botId, portalId);
  if (args.price != null && args.price > 0) state.budget = args.price;
  if (args.period != null && args.period > 0) state.period = args.period;
  if (Array.isArray(args.types) && args.types.length) {
    state.types = args.types.map(Number);
  }
  if (Array.isArray(args.area) && args.area.length) {
    state.area = args.area.map(String);
  }
  if (args.guests != null && !state.residents) {
    if (args.guests <= 1) state.residents = 'alone';
    else if (args.guests === 2) state.residents = 'couple';
    else state.residents = 'friends';
  }
  if (!state.residents) {
    if (/\b(myself|alone|1\s*person|one\s*person|один|одна|solo)\b/i.test(text)) state.residents = 'alone';
    else if (/\b(couple|двое|пара|for\s*two|2\s*people)\b/i.test(text)) state.residents = 'couple';
    else if (/\b(family|семь)\b/i.test(text)) state.residents = 'family';
    else if (/\b(friends|друзья)\b/i.test(text)) state.residents = 'friends';
  }
  if (args.days_to_checkin != null) {
    state.extras.days_to_checkin = args.days_to_checkin;
    state.planningToMove = planningFromDays(args.days_to_checkin);
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + Number(args.days_to_checkin));
    state.routingMoveInDate = formatDdMmYyyy(d);
    state.savedMoveInDate = state.routingMoveInDate;
  }
  const extractedUnit = extractUnitNumber(text);
  if (extractedUnit && !state.unitNumber) state.unitNumber = extractedUnit;
  const unitInFocus = isUnitInFocus(state);

  if (looksLikeRoomRequest(text) && !unitInFocus) {
    const canShare = !state.activeScenario
      || state.activeScenario === 'sharing'
      || state.activeScenario === 'main';
    if (canShare) {
      state.apartmentType = 'room';
      state.types = [];
    }
  } else if (Array.isArray(args.types) && args.types.length) {
    state.apartmentType = apartmentTypeFromRooms(args.types[0]);
    // Whole apartment after sharing: leave the sharing route.
    if (
      state.activeScenario === 'sharing'
      && state.apartmentType
      && state.apartmentType !== 'room'
    ) {
      route(null);
      if (state.category === 'sharing') state.category = null;
    }
  }

  if (looksLikeShortTerm(text) && (state.period == null || state.period >= 1)) {
    state.period = 0.5;
  }

  if (args.areaFlexible) state.extras.areaFlexible = true;

  if (looksLikeHousingBreakage(text)) state.extras.housingBreakageHint = true;
  if (looksLikeCurrentResident(text)) state.extras.tenantResidentHint = true;
  const tenantNow = !unitInFocus && looksLikeTenantIssue(text, state);

  if (tenantNow) {
    route('non_target');
    if (canReplaceCategory(state.category, 'non_target')) state.category = 'non_target';
    state.extras.tenantIssue = true;
  } else if (!state.activeScenario) {
    if (looksLikeNonTarget(text) && !unitInFocus) {
      route('non_target');
      if (canReplaceCategory(state.category, 'non_target')) state.category = 'non_target';
    } else if (
      isPostponedMoveIn(state.routingMoveInDate, postponedFrom)
      && !unitInFocus
    ) {
      route('postponed');
      if (canReplaceCategory(state.category, 'postponed')) state.category = 'postponed';
    } else if (looksLikeRoomRequest(text) && !unitInFocus) {
      route('sharing');
    } else if (looksLikeShortTerm(text) && !unitInFocus) {
      route('short_term');
    } else if (args.days_to_checkin != null && args.days_to_checkin <= 1) {
      route('urgent_move_in');
    }
  }

  if (
    Number(state.budget) > 0
    && state.extras.days_to_checkin != null
    && !['sharing', 'short_term', 'ejari', 'non_target', 'postponed'].includes(state.activeScenario || '')
  ) {
    const classified = classifyBudgetTarget({
      price: Number(state.budget),
      types: state.types,
      area: state.area,
      period: state.period,
      days_to_checkin: state.extras.days_to_checkin,
      move_in_date: state.routingMoveInDate,
      exclude_ids: state.excludeIds,
    }, loadApartments(portalId));
    if (
      classified.category === 'out_of_budget'
      && canReplaceCategory(state.category, 'out_of_budget')
    ) {
      route('out_of_budget');
      state.category = 'out_of_budget';
    }
  }

  // After a miss: any param change from the client counts as the required flex.
  if (state.extras?.lastSearchNotFound && !state.extras?.flexApplied) {
    const nextMoveIn = state.routingMoveInDate || state.savedMoveInDate || null;
    const flexed =
      prevBudget !== state.budget
      || prevPeriod !== state.period
      || prevTypes !== JSON.stringify(state.types || [])
      || prevArea !== JSON.stringify(state.area || [])
      || prevMoveIn !== nextMoveIn
      || /\b(yes|да|ok|okay|можно|согласен|raise|выше|другой|another|flex|гибк)\b/i.test(text);
    if (flexed) state.extras.flexApplied = true;
  }
}

/**
 * Vacancies / partnerships / non-rental intents → non_target before LLM.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeNonTarget(text) {
  const t = String(text || '');
  return (
    /\b(vacanc(?:y|ies)|hiring|job\s*opening|open\s*position|career|recruit)/i.test(t)
    || /ваканси|трудоустр|рекрут|работа\s+у\s+вас|ищ[уе]\s+работ/i.test(t)
    || /\b(cooperat|partners?hip|collaborat|franchise|b2b)\b/i.test(t)
    || /сотрудничеств|партн[её]рств|совместн\w*\s+проект/i.test(t)
  );
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeCurrentResident(text) {
  const t = String(text || '');
  return (
    /(?:уже\s+)?живу\s+(?:у\s+вас|в\s+вашей|в\s+colife)|я\s+ваш\s+жилец|я\s+уже\s+жилец|живу\s+в\s+вашей\s+квартир/i.test(t)
    || /\b(already\s+(live|living)\s+(here|with\s+you|at\s+colife)|i\s+live\s+in\s+your|current\s+tenant)\b/i.test(t)
  );
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeHousingBreakage(text) {
  const t = String(text || '');
  return (
    /поломк|протечк|сломал|теч[её]т|засор/i.test(t)
    || /не\s+работает.{0,30}(кран|смесител|унитаз|двер|замк|кондицион|интернет|свет|розетк)/i.test(t)
    || /у меня в квартире.{0,40}(поломк|протечк|теч|не работает|сломал)/i.test(t)
    || /\b(maintenance|repair|broken|leak)\b.{0,40}\b(flat|apartment|room|unit)\b/i.test(t)
    || /\b(flat|apartment|room|unit)\b.{0,40}\b(broken|leak|repair|maintenance)\b/i.test(t)
  );
}

/**
 * Current tenant / maintenance issues → non_target (not new rental qualify).
 * Hints may accumulate across turns (breakage, then «живу у вас»).
 *
 * @param {string} text
 * @param {import('./state.js').DialogState|null|undefined} [state]
 * @returns {boolean}
 */
export function looksLikeTenantIssue(text, state = null) {
  const t = String(text || '');
  const residentHere = looksLikeCurrentResident(t) || Boolean(state?.extras?.tenantResidentHint);
  const housingBreakage = looksLikeHousingBreakage(t) || Boolean(state?.extras?.housingBreakageHint);
  const myFlatBreakage = /у меня в квартире.{0,40}(поломк|протечк|теч|не работает|сломал)/i.test(t);
  return myFlatBreakage || (residentHere && housingBreakage);
}

/**
 * Short greeting with no rental params — first reply can be a code template.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isBareGreeting(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 48) return false;
  return /^(hi|hello|hey|привет|здравствуй(?:те)?|добр(?:ый|ое|ого)\s+(?:дн[яь]|вечер|утро)|good\s+(?:morning|afternoon|evening))(?:\s+there)?[\s!.🙂😊👋]*$/iu.test(t);
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeRobotTemplate(text) {
  const t = String(text || '');
  return (
    /отправлено роботом|sent by a robot/i.test(t) ||
    /we have received your apartment request/i.test(t) ||
    /заявк[аи].*актуальн/i.test(t) ||
    /подтвердите актуальность/i.test(t) ||
    /please confirm us if we should keep your request/i.test(t) ||
    /Colife\s+[\w-]+(?:\s+[\w-]+)?\s+manager[\s\S]{0,200}(unit|request|заявк)/i.test(t)
  );
}

/**
 * @param {string} text
 * @returns {string|null}
 */
export function extractUnitNumber(text) {
  const t = String(text || '');
  const m =
    t.match(/\b(?:unit|юнит)\s*[#:]?\s*(\d+(?:[./-]\d+[a-zA-Z]?)*)\b/i)
    || t.match(/\b(\d{1,4}\.\d{1,3})\b/);
  return m ? m[1] : null;
}

/**
 * Free client text after stripping robot-template boilerplate.
 *
 * @param {string} text
 * @returns {string}
 */
export function freeClientText(text) {
  return String(text || '')
    .replace(/\[B\]Отправлено роботом\[\/B\]/gi, '')
    .replace(/Отправлено роботом/gi, '')
    .replace(/Sent by a robot/gi, '')
    .replace(/\|?\s*\[(?:Yes|No(?:,\s*thanks)?|Да|Нет)\]\s*/gi, ' ')
    .replace(/Hello,[\s\S]*?continue processing it\.?/gi, ' ')
    .replace(/Здравствуйте![\s\S]*?статус\.?/gi, ' ')
    .replace(
      /(?:Hello,\s*)?(?:I am\s+)?Colife\s+[\w-]+(?:\s+[\w-]+)?\s+manager[\s\S]{0,500}?(?:keep your request|request|заявк)[\s\S]{0,80}?(?:\bunit\b\s*)?[\d./-]+[a-zA-Z]?\s*\.?/gi,
      ' ',
    )
    .replace(/please confirm us if we should keep your request[^.!?\n]*[.!?]?/gi, ' ')
    .replace(/we have received your apartment request[^.!?\n]*[.!?]?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Robot template only (no separate free client reply in the same message).
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isRobotOnlyMessage(text) {
  if (!looksLikeRobotTemplate(text)) return false;
  const rest = freeClientText(text);
  if (!rest) return true;
  if (/^(yes|no|no[, ]?thanks|да|нет)$/i.test(rest)) return false;
  const unit = extractUnitNumber(rest);
  if (unit) {
    const withoutUnit = rest
      .replace(new RegExp(String(unit).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), ' ')
      .replace(/\b(?:unit|юнит)\s*[#:]?\s*/gi, ' ')
      .replace(/hello,?\s*i am\.?/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!withoutUnit || withoutUnit.length < 8) return true;
  }
  return rest.length < 8;
}

/**
 * Text used for reply-language detection (ignore robot RU wrappers).
 *
 * @param {string} text
 * @returns {string|null} null → keep previous language
 */
export function languageSourceText(text) {
  if (!looksLikeRobotTemplate(text)) return String(text || '');
  const rest = freeClientText(text);
  if (!rest) return null;
  return rest;
}

/**
 * Detect model chain-of-thought leaked as client text.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeReasoningLeak(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  // Hard markers — any length.
  if (/^\[?\s*end of turn\s*\]?$/i.test(t)) return true;
  if (/dialog state json|tool_call|function call|unified decision cycle/i.test(t)) return true;
  if (/exact next step\s*:/i.test(t)) return true;
  // Soft heuristics only on long dumps (avoid eating short client replies).
  if (t.length < 120) return false;
  return (
    /according to the|following the `|robot_message`|step\s*[123]\s*:/i.test(t) ||
    /identify (?:boundaries|template)|extract unit number|verify unit|handle free text/i.test(t) ||
    /as per the (?:skill|protocol|algorithm)/i.test(t) ||
    /^the input is (?:a |recognized as )/i.test(t) ||
    /original (?:late )?move-in date\s*:/i.test(t) ||
    /^summary\s*:\s*-\s*original/i.test(t)
  );
}

/**
 * Strip model meta markers and normalize client-facing Bitrix message text.
 *
 * @param {string} text
 * @returns {string}
 */
export function sanitizeClientText(text) {
  let out = String(text || '')
    .replace(/\[?\s*End of Turn\s*\]?/gi, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '[url=$2]$1[/url]')
    .replace(/<br\s*\/?>/gi, '\n');

  out = out.replace(/[^\S\n]+/g, ' ');
  out = out.replace(/ *\n */g, '\n');
  out = out.replace(/([^\n])\s+(\d{1,2})\.\s+(?=\[url=|[A-Za-zА-Яа-яЁё«"0-9])/g, '$1\n$2. ');
  if (/\n\d+\.\s/.test(out)) {
    out = out.replace(
      /([.!?])\s+(?=(?:Рассматриваете|Хотите|Могу|Может|Would you|Do you|Are you|Shall I|Should I|Could you))/i,
      '$1\n\n',
    );
  }
  out = out.replace(/\n{3,}/g, '\n\n');
  return out.trim();
}

/**
 * Keep at most one client-facing question (Wikibot-style turns).
 * Collapses "1. …? 2. …?" lists and cuts after the first ? / ؟.
 *
 * @param {string} text
 * @returns {string}
 */
export function clampToOneQuestion(text) {
  let t = String(text || '').trim();
  if (!t) return t;

  // Numbered multi-ask: keep preamble + first item only.
  if (/\n\s*2[\).:]/.test(t) || /\n\s*2\s+/.test(t)) {
    const m = t.match(/^([\s\S]*?)(?:^|\n)\s*1[\).:]\s*([^\n]+)/m);
    if (m) {
      const preamble = m[1]
        .replace(/\s*(?:could you|please|tell me|let me know|подскажите|уточните)[:\s]*$/i, '')
        .trim();
      const first = String(m[2] || '').trim();
      t = preamble ? `${preamble}\n\n${first}` : first;
    }
  }

  const marks = [...t.matchAll(/[?？]/g)];
  if (marks.length >= 2) {
    const cut = t.slice(0, marks[0].index + 1).trim();
    const rest = t.slice(marks[0].index + 1);
    const orphanLink = rest.match(/https?:\/\/\S+/i);
    t = orphanLink && !/https?:\/\//i.test(cut) ? `${cut} ${orphanLink[0]}`.trim() : cut;
  }
  return t;
}

/**
 * Format outbound text; drop reasoning leaks. Localize catalog type prefixes for RU.
 *
 * @param {string} text
 * @param {string|null|undefined} [lang]
 * @returns {string}
 */
export function prepareClientAnswer(text, lang = null) {
  let out = sanitizeClientText(text);
  if (!out || looksLikeReasoningLeak(out)) return '';
  out = localizeReplyTypeLabels(out, lang);
  return clampToOneQuestion(out);
}
