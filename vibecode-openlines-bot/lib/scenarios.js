import { canReplaceCategory } from './categories.js';
import { loadApartments } from './catalog.js';
import { getBotSettingJson } from './settings.js';
import {
  APARTMENT_TYPE_CODES,
  apartmentTypeFromRooms,
  roomsFromCatalogType,
} from './types.js';
import { hasOfferRejectReason, localizeReplyTypeLabels, looksLikeOfferReject } from './reply.js';
import {
  classifyBudgetTarget,
  daysToCheckinFromMoveInDate,
  extractApartmentIdsFromUrl,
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
 * Sharing lead: scenario/category or room / Single / Ensuite intent.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function isSharingLead(state) {
  const apt = String(state.apartmentType || '');
  return (
    isSharingRoute(state)
    || apt === 'room'
    || apt === 'single_room'
    || apt === 'ensuite_room'
    || isCatalogRoomType(state)
  );
}

/**
 * Sharing uses catalog Single/Ensuite search (same as private_apartment flow).
 * Kept for call sites; always allows catalog tools.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {false|{ error: string, agentInstruction: string }}
 */
export function blockApartmentCatalogTools(state) {
  void state;
  return false;
}

/**
 * @param {import('./state.js').DialogState} state
 * @returns {string|null}
 */
export function resolveApartmentType(state) {
  // Room wins only on an active sharing route (stale types must not override).
  if (isSharingRoute(state) && state.apartmentType === 'room') return 'room';
  const aptKey = String(state.apartmentType || '');
  const types = Array.isArray(state.types)
    ? state.types.map(Number).filter((n) => Number.isFinite(n))
    : [];
  // Generic "apartment" must not collapse to studio just because the search pool starts with 0.
  if (aptKey === 'apartment') {
    if (types.length === 1 && APARTMENT_TYPE_CODES.includes(types[0])) {
      return apartmentTypeFromRooms(types[0]);
    }
    return 'apartment';
  }
  if (types.length === 1) {
    return apartmentTypeFromRooms(types[0]);
  }
  if (aptKey) return aptKey;
  if (types.length) return apartmentTypeFromRooms(types[0]);
  if (isSharingRoute(state)) return 'room';
  return null;
}

/**
 * Postponed threshold: today + 4 months + 1 day (YYYY-MM-DD).
 *
 * @param {Date} [now]
 * @returns {string}
 */
export function computePostponedFromDate(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setMonth(d.getMonth() + 4);
  d.setDate(d.getDate() + 1);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Move-in strictly after postponed threshold (formula, or explicit override for tests).
 *
 * @param {string|null|undefined} ddMmYyyy
 * @param {string|null|undefined} [postponedFromDate]
 * @returns {boolean}
 */
export function isPostponedMoveIn(ddMmYyyy, postponedFromDate = null) {
  const move = parseIsoDate(ddMmYyyy);
  if (!move) return false;
  const from = parseIsoDate(postponedFromDate || computePostponedFromDate());
  if (!from) return false;
  return move.getTime() > from.getTime();
}

/**
 * Whole apartment / flat (not sharing room).
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeWholeApartment(text) {
  const t = String(text || '');
  if (looksLikeRoomRequest(t)) return false;
  return (
    /(?:^|[^\p{L}\p{N}])(?:квартир\p{L}*|апартамент\p{L}*|apartments?|flats?|whole\s+apartment|private\s+apartment|отдельн\p{L}*\s+квартир\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  );
}

export function looksLikeRoomRequest(text) {
  const t = String(text || '');
  // Whole apartments stay off sharing; Single/Ensuite/room → sharing catalog search.
  if (
    /(?:^|[^\p{L}\p{N}])(?:studio|[1-3]\s*-?\s*br|[1-3]\s*-?\s*bedrooms?|bedroom\s*apartment|квартир\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    return false;
  }
  return /(?:^|[^\p{L}\p{N}])(?:ensuite(?:\s+room)?|single\s*rooms?|private\s+room|rooms?|bedspaces?|bed\s*spaces?|partition|master[-\s]?rooms?|shared\s*rooms?|shared\s*accommodation|co-?living|комнат[аыуе]|койк\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
    t,
  );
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
    || /(?:^|[^\p{L}\p{N}])на\s+(?:неделю|две\s+недели|пару\s+недель)(?=[^\p{L}\p{N}]|$)/iu.test(t)
    || /\bless\s+than\s+a\s+month\b/i.test(t)
    || /(?:^|[^\p{L}\p{N}])меньше\s+месяца(?=[^\p{L}\p{N}]|$)/iu.test(t)
    || /(?:^|[^\p{L}\p{N}])(?:for|на|сроком)\s*([1-9]|[12]\d)\s*(?:days?|дн(?:я|ей|ень)?|weeks?|недел\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(t)
    || /(?:^|[^\p{L}\p{N}])([1-9]|[12]\d)\s*(?:days?|дн(?:я|ей|ень)?|weeks?|недел\p{L}*)\s*(?:rental|stay|аренд|прожив)/iu.test(t)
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
    || computePostponedFromDate();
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
    if (args.family || args.hasChild) state.residents = 'family';
    else if (args.guests <= 1) state.residents = 'alone';
    else if (args.guests === 2) state.residents = 'couple';
    else state.residents = 'friends';
  }
  if (!state.residents) {
    if (
      /\b(?:child|children|kids?|семья|с\s+реб[её]н|с\s+детьми)\b/i.test(text)
      || /\b\d+\s*adults?\b/i.test(text) && /\b(?:child|children|kids?)\b/i.test(text)
    ) {
      state.residents = 'family';
    } else if (/\b(myself|alone|1\s*person|one\s*person|один|одна|solo)\b/i.test(text)) {
      state.residents = 'alone';
    } else if (/\b(couple|двое|пара|for\s*two|2\s*people|2\s*adults?)\b/i.test(text)) {
      state.residents = 'couple';
    } else if (/\b(family|семь)\b/i.test(text)) {
      state.residents = 'family';
    } else if (/\b(friends|друзья)\b/i.test(text)) {
      state.residents = 'friends';
    }
  }
  if (args.days_to_checkin != null) {
    state.extras.days_to_checkin = args.days_to_checkin;
    state.planningToMove = planningFromDays(args.days_to_checkin);
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + Number(args.days_to_checkin));
    state.routingMoveInDate = formatDdMmYyyy(d);
    state.savedMoveInDate = state.routingMoveInDate;
  } else if (state.routingMoveInDate || state.savedMoveInDate) {
    const fromDate = daysToCheckinFromMoveInDate(
      state.routingMoveInDate || state.savedMoveInDate,
    );
    if (fromDate != null) {
      state.extras.days_to_checkin = fromDate;
      state.planningToMove = planningFromDays(fromDate);
    }
  }
  const extractedUnit = extractUnitNumber(text);
  if (extractedUnit && !state.unitNumber) state.unitNumber = extractedUnit;
  const unitInFocus = isUnitInFocus(state);

  if (looksLikeRoomRequest(text) && !unitInFocus) {
    if (/\bensuite(?:\s+room)?\b/i.test(text)) {
      state.apartmentType = 'ensuite_room';
      state.types = [11];
    } else if (/\bsingle\s*rooms?\b/i.test(text)) {
      state.apartmentType = 'single_room';
      state.types = [10];
    } else {
      state.apartmentType = 'room';
      state.types = [];
    }
  } else if (Array.isArray(args.types) && args.types.length) {
    state.apartmentType = apartmentTypeFromRooms(args.types[0]);
    const shareType = ['room', 'single_room', 'ensuite_room'].includes(String(state.apartmentType || ''));
    if (
      state.activeScenario === 'sharing'
      && state.apartmentType
      && !shareType
    ) {
      route(null);
      if (state.category === 'sharing') state.category = null;
    }
  } else if (
    looksLikeWholeApartment(text)
    && !['room', 'single_room', 'ensuite_room'].includes(String(state.apartmentType || ''))
  ) {
    state.apartmentType = 'apartment';
    if (state.activeScenario === 'sharing') {
      route(null);
      if (state.category === 'sharing') state.category = null;
    }
  }

  if (
    looksLikeShortTerm(text)
    && !state.extras?.shortTermAccepted
    && (state.period == null || Number(state.period) >= 1)
  ) {
    state.period = 0.5;
  }

  if (
    (state.activeScenario === 'short_term' || state.category === 'short_term')
    && looksLikeAffirmative(text)
    && !(Number(state.period) >= 1)
  ) {
    state.period = 1;
  }

  if (args.areaFlexible) state.extras.areaFlexible = true;

  if (looksLikeHousingBreakage(text)) state.extras.housingBreakageHint = true;
  if (looksLikeCurrentResident(text)) state.extras.tenantResidentHint = true;
  const tenantNow = !unitInFocus && looksLikeTenantIssue(text, state);

  const terminalLock = state.activeScenario === 'non_target'
    || state.category === 'non_target'
    || state.extras?.tenantIssue;

  if (tenantNow) {
    route('non_target');
    if (canReplaceCategory(state.category, 'non_target')) state.category = 'non_target';
    state.extras.tenantIssue = true;
  } else if (!terminalLock && looksLikeNonTarget(text) && !unitInFocus) {
    route('non_target');
    if (canReplaceCategory(state.category, 'non_target')) state.category = 'non_target';
  } else if (
    !terminalLock
    && isPostponedMoveIn(state.routingMoveInDate, postponedFrom)
    && !unitInFocus
  ) {
    route('postponed');
    if (canReplaceCategory(state.category, 'postponed')) state.category = 'postponed';
  } else if (
    !terminalLock
    && !unitInFocus
    && !state.extras?.shortTermAccepted
    && !(Number(state.period) >= 1)
    && (
      looksLikeShortTerm(text)
      || (Number(state.period) > 0 && Number(state.period) < 1)
    )
    && !['short_term', 'sharing', 'ejari'].includes(state.activeScenario || '')
  ) {
    route('short_term');
    if (canReplaceCategory(state.category, 'short_term')) state.category = 'short_term';
  } else if (!state.activeScenario) {
    if (looksLikeRoomRequest(text) && !unitInFocus) {
      route('sharing');
    } else if (args.days_to_checkin != null && args.days_to_checkin <= 1) {
      route('urgent_move_in');
    }
  }

  if (
    (state.activeScenario === 'postponed' || state.category === 'postponed')
    && state.extras?.postponedNoticeSent
  ) {
    const stillFar = isPostponedMoveIn(
      state.routingMoveInDate || state.savedMoveInDate,
      postponedFrom,
    );
    if (!stillFar) {
      state.extras.postponedEarlierOk = true;
      route(null);
      if (state.category === 'postponed') state.category = null;
    } else if (looksLikeAffirmative(text)) {
      state.extras.postponedEarlierOk = true;
      route(null);
      if (state.category === 'postponed') state.category = null;
    } else if (looksLikeNegative(text)) {
      state.extras.postponedKeepFar = true;
    }
  }

  if (
    (state.activeScenario === 'short_term' || state.category === 'short_term')
    && Number(state.period) >= 1
  ) {
    state.extras.shortTermAccepted = true;
    state.extras.shortTermNoticeSent = true;
    if (state.apartmentType === 'room') {
      const activated = route('sharing');
      if (activated?.ok === false || state.activeScenario === 'short_term') {
        state.activeScenario = null;
      }
      state.category = 'sharing';
    } else {
      route(null);
      state.activeScenario = null;
      if (state.category === 'short_term') state.category = null;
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
    if (classified.category && canReplaceCategory(state.category, classified.category)) {
      state.category = classified.category;
      if (classified.category === 'out_of_budget') {
        route('out_of_budget');
      } else if (
        classified.category === 'supertarget'
        && Number(state.extras.days_to_checkin) <= 1
        && !state.activeScenario
      ) {
        route('urgent_move_in');
      }
    }
  }

  const nextMoveIn = state.routingMoveInDate || state.savedMoveInDate || null;
  const paramsChanged =
    prevBudget !== state.budget
    || prevPeriod !== state.period
    || prevTypes !== JSON.stringify(state.types || [])
    || prevArea !== JSON.stringify(state.area || [])
    || prevMoveIn !== nextMoveIn;

  if ((state.shownLinks || []).length && looksLikeOfferReject(text)) {
    state.extras.lastOfferRejected = true;
    if (hasOfferRejectReason(text) || paramsChanged) {
      state.extras.offerFeedbackDone = true;
      state.extras.awaitingOfferFeedback = false;
    } else {
      state.extras.awaitingOfferFeedback = true;
      state.extras.offerFeedbackDone = false;
    }
  } else if (state.extras?.awaitingOfferFeedback && !state.extras?.offerFeedbackDone) {
    if (hasOfferRejectReason(text) || paramsChanged || String(text || '').trim().length >= 2) {
      state.extras.offerFeedbackDone = true;
      state.extras.awaitingOfferFeedback = false;
    }
  }

  // After a miss: any param change from the client counts as the required flex.
  if (state.extras?.lastSearchNotFound && !state.extras?.flexApplied) {
    const flexed =
      paramsChanged
      || /\b(yes|да|ok|okay|можно|согласен|raise|выше|другой|another|flex|гибк)\b/i.test(text);
    if (flexed) {
      state.extras.flexApplied = true;
      state.extras.searchedAfterFlex = false;
    }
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
    || /\bopen\s+vacations?\b/i.test(t)
    || /\b(?:looking|searching)\s+for\s+(?:a\s+)?jobs?\b/i.test(t)
    || /\b(?:find|need|want)\s+a\s+job\b/i.test(t)
    || /\bjob\s+search\b/i.test(t)
    || /\b(?:any|open)\s+jobs?\b/i.test(t)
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
 * Client accepts the 30-day minimum after short_term notice.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeAffirmative(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 64) return false;
  return (
    /^(да|yes|ok|okay|ага|угу|конечно|согласен|согласна|готов|готова|можно|sure|yep|yeah|fine)([.!,…]|$)/iu.test(t)
    || /^(да|yes)[,!]?\s+(?:готов|готова|можно|согласен|sure|ok|okay)\b/iu.test(t)
    || /готов\p{L}*\s+(?:рассмотр|на\s+месяц|от\s+месяц|30)/iu.test(t)
  );
}

/**
 * Short refusal (e.g. cannot move in earlier after postponed notice).
 *
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeNegative(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 80) return false;
  if (looksLikeAffirmative(t)) return false;
  return (
    /^(нет|no|nope|не\s+надо|не\s+нужно|не\s+хочу|не\s+могу|не\s+получится|не\s+выйдет|позже)([.!,…]|$)/iu.test(t)
    || /^(нет|no)[,!]?\s+(?:не\s+могу|позже|только|на\s+эту)/iu.test(t)
    || /не\s+могу\s+(?:раньше|ранее|раньше\s+заехать)/iu.test(t)
    || /только\s+(?:в\s+)?(?:ма[йяе]|июн|июл|авг|сент|окт|нояб|дек|январ|феврал|март|апрел)/iu.test(t)
  );
}

/**
 * Greeting copy without the trailing qualify question (when slots are already known).
 *
 * @param {string} greeting
 * @returns {string}
 */
export function greetingIntroOnly(greeting) {
  const t = String(greeting || '').trim();
  if (!t) return '';
  if (!t.includes('?')) return t;
  const markers = [
    'Когда вы',
    'Когда планируете',
    'When would',
    'When do',
    'When are',
    'What type',
    'How long',
    'Какой у вас',
    '你',
  ];
  let cut = -1;
  const lower = t.toLowerCase();
  for (const marker of markers) {
    const i = lower.indexOf(marker.toLowerCase());
    if (i > 0 && (cut < 0 || i < cut)) cut = i;
  }
  if (cut > 0) return t.slice(0, cut).trim();
  return t.replace(/\s+\S[\s\S]*\?\s*$/u, '').trim() || t.replace(/\?\s*$/u, '').trim();
}

const GREETING_OPENER_RE =
  /^(?:hello|hi|hey|здравствуй(?:те)?|добр(?:ый|ое|ого)\s+(?:день|дня|вечер|утро)|good\s+(?:morning|afternoon|evening))(?:\s*[!.,…😊👋🙂])*[\s]*/iu;

/**
 * Drop a leading hello when the official greeting intro is already prepended.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripLeadingGreetingOpener(text) {
  let t = String(text || '').trim();
  if (!t || !GREETING_OPENER_RE.test(t)) return t;
  t = t.replace(GREETING_OPENER_RE, '').trim();
  if (!t) return '';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Prepend greeting intro to the first client reply when not yet introduced.
 *
 * @param {string} intro
 * @param {string} body
 * @returns {string}
 */
export function mergeOpeningGreeting(intro, body) {
  const head = String(intro || '').trim();
  let text = String(body || '').trim();
  if (!head) return text;
  if (!text) return head;
  if (text.startsWith(head)) return text;
  const headStem = head.slice(0, Math.min(20, head.length));
  if (headStem && text.startsWith(headStem)) return text;
  if (GREETING_OPENER_RE.test(head) && GREETING_OPENER_RE.test(text)) {
    text = stripLeadingGreetingOpener(text);
  }
  if (!text) return head;
  if (text.startsWith(head)) return text;
  return `${head}\n\n${text}`;
}

/**
 * First-turn opener that should get skill:client_notices#greeting.
 * Early short_term/postponed paths prepend intro themselves.
 *
 * @param {object} state
 * @param {string} text
 * @returns {boolean}
 */
export function needsOpeningGreeting(state, text) {
  if (state?.introduced) return false;
  if (state?.extras?.tenantIssue) return false;
  if (state?.activeScenario === 'short_term' || state?.activeScenario === 'postponed') {
    return false;
  }
  if (isBareGreeting(text)) return true;
  const t = String(text || '').trim();
  if (!t || t.length > 160) return false;
  return (
    /(?:ищу|нужн\p{L}*|looking for|need|want|interested in).{0,40}(?:квартир|апартамент|комнат|жиль|apartment|flat|room|studio|housing|place to (?:live|stay))/iu.test(
      t,
    )
    || /^(?:квартир\p{L}*|апартамент\p{L}*|комнат\p{L}*|студи\p{L}*|apartment|studio|room)[\s!.]*$/iu.test(t)
  );
}

/**
 * Move-in or stay length already known — greeting should not re-ask.
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {boolean}
 */
export function openingGreetingHasKnownSlots(state) {
  if (!state) return false;
  if (state.routingMoveInDate || state.savedMoveInDate) return true;
  if (state.extras?.days_to_checkin != null) return true;
  if (Number(state.period) > 0 || state.period === 0.5) return true;
  if (Number(state.budget) > 0) return true;
  if (state.unitNumber) return true;
  return false;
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
  if (m) return m[1];
  const fromUrl = extractApartmentIdsFromUrl(t);
  if (fromUrl.length) return String(fromUrl[0]);
  return null;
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
 * Strip trailing punctuation commonly glued to URLs by the model.
 *
 * @param {string} url
 * @returns {string}
 */
function cleanHttpUrl(url) {
  return String(url || '').replace(/[.,;:!?）】\]]+$/g, '');
}

/**
 * Collapse nested/broken [url]…[/url] into one clean BBCode tag per href.
 *
 * @param {string} text
 * @returns {string}
 */
function normalizeUrlBbcode(text) {
  /** @type {string[]} */
  const kept = [];
  /**
   * @param {string} href
   * @param {string} [label]
   * @returns {string}
   */
  const keep = (href, label) => {
    const clean = cleanHttpUrl(href);
    let lab = String(label || '')
      .replace(/\[\/?url[^\]]*\]/gi, '')
      .trim();
    if (!lab || /^https?:\/\//i.test(lab)) lab = clean;
    const token = `\u0000BBURL${kept.length}\u0000`;
    kept.push(`[url=${clean}]${lab}[/url]`);
    return token;
  };

  let out = String(text || '');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, href) => keep(href, label));
  out = out.replace(/\[url=(https?:\/\/[^\s\]]+)\]([\s\S]*?)\[\/url\]/gi, (full, href, label) => {
    if (/\[url=/i.test(label) || /\[\/url/i.test(label)) return full;
    return keep(href, label);
  });

  // Broken / nested leftovers: strip chrome, keep bare URLs, dedupe adjacent repeats.
  out = out.replace(/\[url=[^\]]*\]/gi, ' ');
  out = out.replace(/\[\/url\]/gi, ' ');
  out = out.replace(/\[\/?url[^\]]*\]/gi, ' ');
  out = out.replace(/(?:(?:https?:\/\/[^\s\]<>"']+)\s*)+/g, (run) => {
    const urls = [...run.matchAll(/https?:\/\/[^\s\]<>"']+/g)].map((m) => cleanHttpUrl(m[0]));
    /** @type {string[]} */
    const unique = [];
    for (const u of urls) {
      if (u && !unique.includes(u)) unique.push(u);
    }
    return `${unique.map((u) => keep(u, u)).join(' ')} `;
  });

  out = out.replace(/[^\S\n]{2,}/g, ' ');
  kept.forEach((bb, i) => {
    out = out.split(`\u0000BBURL${i}\u0000`).join(bb);
  });
  return out;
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
    .replace(/<br\s*\/?>/gi, '\n');

  out = out.replace(/[^\S\n]+/g, ' ');
  out = out.replace(/ *\n */g, '\n');
  out = normalizeUrlBbcode(out);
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
 * Keep at most `maxQuestions` client-facing asks (qualify may pack remaining slots).
 * Drops numbered items from 3+; cuts after the Nth ? / ؟.
 *
 * @param {string} text
 * @param {number} [maxQuestions=2]
 * @returns {string}
 */
export function clampToMaxQuestions(text, maxQuestions = 2) {
  let t = String(text || '').trim();
  if (!t) return t;
  const max = Math.max(1, Math.min(3, Number(maxQuestions) || 2));

  const numbered = [...t.matchAll(/(?:^|\n)\s*(\d+)[\).:]\s*([^\n]+)/g)];
  const overflow = numbered.some((row) => Number(row[1]) > max);
  if (overflow || (max === 1 && numbered.some((row) => Number(row[1]) >= 2))) {
    const items = numbered
      .filter((row) => {
        const n = Number(row[1]);
        return n >= 1 && n <= max;
      })
      .map((row) => String(row[2] || '').trim())
      .filter(Boolean);
    if (items.length) {
      const headIdx = t.search(/(?:^|\n)\s*1[\).:]/m);
      const preamble = (headIdx >= 0 ? t.slice(0, headIdx) : '')
        .replace(/\s*(?:could you|please|tell me|let me know|подскажите|уточните)[:\s]*$/i, '')
        .trim();
      const body = items.map((line, i) => `${i + 1}. ${line}`).join('\n');
      t = preamble ? `${preamble}\n\n${body}` : body;
    }
  }

  const marks = [...t.matchAll(/[?？]/g)];
  if (marks.length > max) {
    const cutAt = marks[max - 1].index + 1;
    const cut = t.slice(0, cutAt).trim();
    const rest = t.slice(cutAt);
    const orphanLink = rest.match(/https?:\/\/\S+/i);
    t = orphanLink && !/https?:\/\//i.test(cut) ? `${cut} ${orphanLink[0]}`.trim() : cut;
  }
  return t;
}

/**
 * @param {string} text
 * @returns {string}
 */
export function clampToOneQuestion(text) {
  return clampToMaxQuestions(text, 1);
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
  return clampToMaxQuestions(out, 2);
}
