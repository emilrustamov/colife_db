import { loadApartments } from './catalog.js';
import { canReplaceCategory } from './categories.js';
import {
  classifyBudgetTarget,
  convertPriceVariants,
  daysToCheckinFromMoveInDate,
  getPriceToCheck,
  addMonthsToMoveInDate,
  mergeSearchExcludeIds,
  normalizeMoveInDate,
  periodCoveredByLadder,
  rememberShownCatalogFromText,
  resolveMoveInDateInput,
  searchApartments,
  unitFitsMoveIn,
} from './searchApartment.js';
import { bucketEscalateReason } from './analytics.js';
import {
  activateScenario,
  blockApartmentCatalogTools,
  isCatalogUnitConfirmed,
  isPostponedMoveIn,
  isUnitInFocus,
  loadScenarioNames,
  looksLikeNonTarget,
  resolveApartmentType,
  roomsFromCatalogType,
  scenarioForCategory,
} from './scenarios.js';
import { coerceTypesForApartmentIntent, isWholeApartmentIntent } from './types.js';
import {
  crmWritesAllowed,
  writeCategory,
  writeChatStatus,
  writeLeaveSnapshot,
  writeMoveInDate,
} from './crm.js';
import { looksLikeOfferReject, wantsBookingHandoff, wantsOperator } from './reply.js';
import {
  guardMakeAnswer,
  nextOobTypeDown,
  oobApartmentLadderExhausted,
  nonTargetGoodbyeGate,
  oobLeaveGate,
  sharingLeaveGate,
  unitFitLeaveGate,
} from './answerGuard.js';

/**
 * @param {string} unitNumber
 * @param {object[]} apartments
 * @returns {object|null}
 */
/**
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {number}
 */
function catalogPortalId(state) {
  const id = Number(state?.extras?.portalId);
  return Number.isFinite(id) && id > 0 ? id : 0;
}

export function findByUnitNumber(unitNumber, apartments) {
  const needle = String(unitNumber || '').trim().toLowerCase();
  if (!needle || !Array.isArray(apartments)) return null;
  for (const item of apartments) {
    const uid = String(item.uid ?? item.apartmentId ?? '').trim().toLowerCase();
    const unit = String(item.unitNumber || '').trim().toLowerCase();
    const sku = String(item.sku || '').trim().toLowerCase();
    if (uid && uid === needle) return item;
    if (unit && unit === needle) return item;
    if (sku && sku === needle) return item;
  }
  for (const item of apartments) {
    const hay = [item.unitNumber, item.sku, item.title, item.uid, item.text]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (hay.includes(needle)) return item;
    const m = String(item.title || '').match(/\b(\d+(?:[./-]\d+[a-zA-Z]?)*)\b/);
    if (m && m[1].toLowerCase() === needle) return item;
  }
  return null;
}

/**
 * @param {number[]|undefined} types
 * @param {number|null|undefined} [portalId]
 * @param {number|null|undefined} [period] stay length in months
 * @returns {{ min_price?: number, count?: number, period?: number|null, error?: string }}
 */
export function getMinPrice(types, portalId = null, period = null) {
  const apartments = loadApartments(portalId);
  let pool = apartments;
  if (Array.isArray(types) && types.length) {
    const wanted = new Set(types.map(Number));
    pool = apartments.filter((item) => wanted.has(roomsFromCatalogType(item.type)));
  }
  const stay = period != null && Number(period) > 0 ? Number(period) : null;
  const prices = pool
    .map((item) => getPriceToCheck(convertPriceVariants(item), stay))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!prices.length) return { error: 'not_found' };
  return { min_price: Math.min(...prices), count: pool.length, period: stay };
}

/**
 * Raw catalog period label for a stay length (months).
 *
 * @param {Array<{ period?: string, price?: string|number }>} variants
 * @param {number|null|undefined} periodMonths
 * @returns {string}
 */
export function matchPeriodLabel(variants, periodMonths) {
  if (periodMonths == null || !Number.isFinite(Number(periodMonths))) return '';
  const stay = Number(periodMonths);
  for (const v of variants || []) {
    const label = String(v?.period || '').trim();
    if (!label) continue;
    const range = label.match(/(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)/);
    if (range) {
      const min = Number(range[1]);
      const max = Number(range[2]);
      if (stay >= min && stay <= max) return label;
      continue;
    }
    const n = Number.parseFloat(label);
    if (Number.isFinite(n) && n === stay) return label;
  }
  const ladder = convertPriceVariants({ priceVariants: variants || [], priceUnit: 'month' });
  const price = getPriceToCheck(ladder, stay);
  if (price == null) return '';
  for (const v of variants || []) {
    const label = String(v?.period || '').trim();
    const n = Number.parseFloat(label);
    const p = Number.parseFloat(String(v?.price || '').replace(/\s+/g, ''));
    if (Number.isFinite(n) && n >= stay && p === price) return label;
  }
  for (const v of variants || []) {
    const p = Number.parseFloat(String(v?.price || '').replace(/\s+/g, ''));
    if (p === price) return String(v?.period || '').trim();
  }
  return '';
}

/**
 * Apply a catalog unit hit onto dialog state (robot path + get_apartment tool).
 *
 * @param {import('./state.js').DialogState} state
 * @param {object|null} found
 * @returns {object|null}
 */
export function applyCatalogUnitToState(state, found) {
  if (!found) {
    state.unitLookupStatus = 'not_found';
    return null;
  }
  state.unitLookupStatus = 'found';
  const catalogUnit = String(found.unitNumber || found.sku || '').trim();
  if (catalogUnit) state.unitNumber = catalogUnit;
  state.extras.unitAvailableFrom = String(found.availableFrom || '');
  if (found.link && !state.shownLinks.includes(found.link)) {
    state.shownLinks.push(found.link);
  }
  const rooms = roomsFromCatalogType(found.type);
  if (rooms != null && !state.types.length) state.types = [rooms];
  if (found.area && !state.area.length) state.area = [String(found.area)];
  return found;
}

/**
 * Resolve catalog unit into state when number is known but lookup not done yet.
 * Marks not_found only when catalog is already loaded and the unit is absent.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {object|null}
 */
export function ensureUnitCatalogLookup(state) {
  const unit = String(state.unitNumber || '').trim();
  if (!unit) return null;
  if (state.unitLookupStatus === 'found' || state.unitLookupStatus === 'not_found') {
    if (state.unitLookupStatus !== 'found') return null;
    return findByUnitNumber(unit, loadApartments(catalogPortalId(state)));
  }
  const apartments = loadApartments(catalogPortalId(state));
  const found = findByUnitNumber(unit, apartments);
  if (!found) {
    if (Array.isArray(apartments) && apartments.length > 0) {
      state.unitLookupStatus = 'not_found';
    }
    return null;
  }
  return applyCatalogUnitToState(state, found);
}

/**
 * Build quote facts for a resolved catalog unit (period band + availability).
 *
 * @param {import('./state.js').DialogState} state
 * @param {object} found
 * @returns {object}
 */
export function buildUnitQuote(state, found) {
  const period = state.period != null && Number(state.period) > 0 ? Number(state.period) : null;
  const ladder = convertPriceVariants(found);
  const periodSupported = period == null ? true : periodCoveredByLadder(ladder, period);
  const priceForPeriod = periodSupported ? getPriceToCheck(ladder, period) : null;
  const matchedPeriodLabel = periodSupported
    ? matchPeriodLabel(found.priceVariants || [], period)
    : '';
  const currency = String(state.extras?.currency || '').trim();
  const fit = unitFitsMoveIn(
    found.availableFrom,
    state.routingMoveInDate || state.savedMoveInDate,
  );
  const quote = {
    unitNumber: found.unitNumber || state.unitNumber,
    title: found.title,
    link: found.link,
    area: found.area,
    type: found.type,
    availableFrom: found.availableFrom || '',
    price: priceForPeriod != null ? priceForPeriod : found.price,
    priceForPeriod: priceForPeriod != null ? priceForPeriod : null,
    periodMonths: period,
    periodSupported,
    matchedPeriodLabel: matchedPeriodLabel || null,
    priceVariants: found.priceVariants || [],
    currency: currency || null,
    fitsMoveIn: fit.fits,
    availabilityKnown: fit.known,
    fitReason: fit.reason || null,
    maxMoveIn: fit.maxMoveIn || null,
  };
  state.extras.unitQuote = quote;
  return quote;
}

const HANDOFF_NOTICE_RE =
  /подключа|перевед|передаю|менеджер|специалист|оператор|connect(ing)? you|specialist|transfer(ring)? you|manager(?:\s+who)?/i;

const TERMINAL_HANDOFF_OK = new Set([
  'non_target',
  'short_term',
  'ejari',
  'postponed',
]);

/**
 * Filters are complete enough that search must run before “no options” / handoff.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {boolean}
 */
export function searchFiltersReady(state) {
  if (isCatalogUnitConfirmed(state)) return false;
  const scenario = state.activeScenario || '';
  const category = state.category || '';
  if (TERMINAL_HANDOFF_OK.has(scenario) || TERMINAL_HANDOFF_OK.has(category)) return false;
  if (scenario === 'corporate_accommodation' || category === 'corporate_accommodation') return false;
  if (blockApartmentCatalogTools(state)) return false;
  if (!(Number(state.budget) > 0)) return false;
  if (!(Number(state.period) > 0)) return false;
  const hasType = Boolean(state.apartmentType)
    || (Array.isArray(state.types) && state.types.length > 0);
  if (!hasType && !isUnitInFocus(state)) return false;
  return true;
}

/**
 * Latest client utterance from transcript (for handoff intent checks).
 *
 * @param {import('./state.js').DialogState} state
 * @returns {string}
 */
function lastUserUtterance(state) {
  const lines = Array.isArray(state.transcript) ? state.transcript : [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = String(lines[i] || '');
    if (line.startsWith('User: ')) return line.slice(6);
  }
  return '';
}

/**
 * Unified leave/redirect/handoff notice gate (fit → oob → sharing → search/terminal).
 *
 * @param {import('./state.js').DialogState} state
 * @param {string|null|undefined} [leaveReason]
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function assertHandoffAllowed(state, leaveReason = null, runtime = null) {
  if (isCatalogUnitConfirmed(state)) {
    const hit = ensureUnitCatalogLookup(state);
    if (hit) buildUnitQuote(state, hit);
  }
  const fitGate = unitFitLeaveGate(state);
  if (fitGate) return fitGate;
  const oobGate = oobLeaveGate(state);
  if (oobGate) return oobGate;
  const sharingGate = sharingLeaveGate(state, leaveReason);
  if (sharingGate) return sharingGate;
  const byeGate = nonTargetGoodbyeGate(state, runtime);
  if (byeGate) return byeGate;
  return handoffSearchGate(state, leaveReason);
}

export function handoffSearchGate(state, leaveReason = null) {
  const scenario = state.activeScenario || '';
  const category = state.category || '';
  if (scenario === 'sharing' || category === 'sharing') {
    return sharingLeaveGate(state, leaveReason);
  }
  const lastUser = lastUserUtterance(state);
  if (scenario === 'corporate_accommodation' || category === 'corporate_accommodation') {
    if (wantsOperator(lastUser)) return null;
    const reason = String(leaveReason || '');
    if (/корпоративн|corporate\s+(accommodation|housing|placement|specialist)/i.test(reason)) {
      return null;
    }
    return {
      ok: false,
      blocked: true,
      error: 'corporate_handoff_reason_required',
      agentInstruction:
        'Corporate accommodation: leave_chat only if the client asked for a human, or with reason like «передаю специалисту по корпоративному размещению». Do not require catalog search.',
    };
  }
  if (TERMINAL_HANDOFF_OK.has(scenario) || TERMINAL_HANDOFF_OK.has(category)) {
    if (
      state.extras?.routedByCode
      || state.extras?.tenantIssue
      || wantsOperator(lastUser)
    ) {
      return null;
    }
    return {
      ok: false,
      blocked: true,
      error: 'terminal_not_code_routed',
      agentInstruction:
        'Terminal scenario/category was not set by code routing. Continue the active flow (search / script steps). Do not leave_chat until the route is confirmed or the client asks for a human.',
    };
  }
  if (state.extras?.catalogEmpty) return null;
  if (isCatalogUnitConfirmed(state)) {
    if (wantsOperator(lastUser) || wantsBookingHandoff(lastUser)) return null;
    return {
      ok: false,
      blocked: true,
      error: 'unit_in_focus',
      agentInstruction:
        'Catalog unit is in focus. Keep answering price/dates/availability for that unit. leave_chat only if the client asked for a human/operator or confirmed viewing/booking.',
    };
  }

  const attempts = Number(state.searchAttempts) || 0;
  const shown = (state.shownLinks || []).length > 0;
  const rejected = looksLikeOfferReject(lastUser);

  if (
    shown
    && (
      rejected
      || state.extras?.lastSearchNotFound
      || state.extras?.awaitingOfferFeedback
      || state.extras?.offerFeedbackDone
    )
  ) {
    if (!state.extras?.lastSearchNotFound && !state.extras?.offerFeedbackDone) {
      return {
        ok: false,
        blocked: true,
        error: 'offer_feedback_required',
        agentInstruction:
          'Client rejected the last option. Ask ONE short question: what does not fit — area, price, type, or something else? Wait for the answer. Do not leave_chat and do not search yet.',
      };
    }
    if (!state.extras?.lastSearchNotFound && state.extras?.offerFeedbackDone) {
      return {
        ok: false,
        blocked: true,
        error: 'next_options_required',
        agentInstruction:
          'Client said what does not fit. Call search_apartments with exclude_ids of already shown apartments and offer the next matches. Do not leave_chat.',
      };
    }
    if (!state.extras?.flexApplied) {
      const budgetHint = !(Number(state.budget) > 0)
        ? ' Prefer asking monthly budget if still unknown.'
        : '';
      return {
        ok: false,
        blocked: true,
        error: 'flex_required',
        agentInstruction:
          `No more options with current filters after excludes.${budgetHint} Ask ONE flex (budget OR area OR type OR move-in), wait for the answer, then call search_apartments again. Do not leave_chat yet.`,
      };
    }
    if (!state.extras?.searchedAfterFlex) {
      return {
        ok: false,
        blocked: true,
        error: 'search_retry_required',
        agentInstruction:
          'Client flexed after exhausted options — call search_apartments again with updated params (keep exclude_ids). Hand off only if that retry still fails.',
      };
    }
    return null;
  }

  if (shown) return null;

  if (attempts < 1) {
    return {
      ok: false,
      blocked: true,
      error: 'search_required',
      agentInstruction:
        'Do not hand off yet. Call search_apartments first (or get_min_price → out_of_budget). Offer concrete options before leaving.',
    };
  }

  if (state.extras?.lastSearchNotFound) {
    if (!state.extras?.flexApplied) {
      return {
        ok: false,
        blocked: true,
        error: 'flex_required',
        agentInstruction:
          'Do not hand off yet. After the empty search ask ONE flex (budget OR area OR type OR move-in), wait for the answer, then call search_apartments again.',
      };
    }
    if (attempts < 2 || !state.extras?.searchedAfterFlex) {
      return {
        ok: false,
        blocked: true,
        error: 'search_retry_required',
        agentInstruction:
          'Do not hand off yet. Client flexed — call search_apartments again with the updated params. Hand off only if that retry still fails.',
      };
    }
  }

  return null;
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string} name
 * @param {object} args
 * @param {{ pendingAnswers?: string[], pendingHandoff?: object|null }} runtime
 * @returns {Promise<object>}
 */
export async function executeTool(state, name, args, runtime) {
  const a = args && typeof args === 'object' ? args : {};
  const portalId = catalogPortalId(state);

  if (name === 'search_apartments') {
    const blocked = blockApartmentCatalogTools(state);
    if (blocked) return { ...blocked };
    const priceArg = a.price != null && Number(a.price) > 0 ? Number(a.price) : Number(state.budget);
    if (!(priceArg > 0) && !isUnitInFocus(state) && !isCatalogUnitConfirmed(state)) {
      return {
        ok: false,
        error: 'budget_required',
        agentInstruction:
          'Ask monthly budget (ask_budget) before search_apartments. Do not invent a budget. Qualification order: move_in → period → type → budget → search.',
      };
    }
    if (
      (state.shownLinks || []).length
      && state.extras?.awaitingOfferFeedback
      && !state.extras?.offerFeedbackDone
    ) {
      return {
        ok: false,
        error: 'offer_feedback_required',
        agentInstruction:
          'Ask what does not fit in the last option (area, price, type, or something else) before searching again.',
      };
    }
    if (Array.isArray(a.types) && a.types.length) {
      state.types = a.types.map(Number);
    }
    if (a.period != null && Number(a.period) > 0) state.period = Number(a.period);
    if (a.price != null && Number(a.price) > 0) state.budget = Number(a.price);
    if (a.move_in_date) {
      const normalized = normalizeMoveInDate(a.move_in_date);
      if (normalized) state.routingMoveInDate = normalized;
    }
    if (Array.isArray(a.area) && a.area.length) state.area = a.area.map(String);
    const exclude = mergeSearchExcludeIds(state, a);
    state.excludeIds = exclude;
    const moveIn = normalizeMoveInDate(a.move_in_date || state.routingMoveInDate);
    if (moveIn) state.routingMoveInDate = moveIn;
    if (state.extras?.flexApplied) state.extras.searchedAfterFlex = true;
    const searchTypes = coerceTypesForApartmentIntent(state, a.types || state.types);
    if (searchTypes.length) state.types = searchTypes;
    const catalog = loadApartments(portalId);
    const searchArgs = {
      area: a.area || state.area,
      price: a.price ?? state.budget,
      types: searchTypes,
      period: a.period ?? state.period,
      exclude_ids: exclude,
      exclude_links: state.shownLinks || [],
      move_in_date: moveIn || state.routingMoveInDate,
    };
    let result = searchApartments(searchArgs, catalog);
    const wantedMoveIn = moveIn || state.routingMoveInDate || state.savedMoveInDate || null;
    if (
      result.error === 'not_found'
      && wantedMoveIn
      && !isPostponedMoveIn(wantedMoveIn, state.extras?.postponedFromDate)
    ) {
      const plusMonth = addMonthsToMoveInDate(wantedMoveIn, 1);
      if (plusMonth && plusMonth !== wantedMoveIn) {
        const flexed = searchApartments({
          ...searchArgs,
          move_in_date: plusMonth,
        }, catalog);
        if (flexed.apartments?.length) {
          const n = flexed.apartments.length;
          flexed.count = n;
          flexed.dateFlexPlusMonth = true;
          flexed.requestedMoveIn = wantedMoveIn;
          flexed.flexMoveIn = plusMonth;
          flexed.agentInstruction = [
            `No options for client move-in ${wantedMoveIn} (for that date inventory is busy/unavailable).`,
            `Auto-searched move-in +1 month (${plusMonth}): N=${n} option(s).`,
            'Tell the client clearly that nothing is free on their date, then offer these as close to their move-in date (+1 month).',
            'Each option MUST include link + availableFrom + price. Ask if this later date works.',
            isWholeApartmentIntent(state)
              ? 'Keep apartment types only — do not offer Single/Ensuite/sharing.'
              : '',
          ].filter(Boolean).join(' ');
          result = flexed;
        }
      }
    }
    state.searchAttempts = (Number(state.searchAttempts) || 0) + 1;
    if (result.emptyCatalog) state.extras.catalogEmpty = true;
    const currency = String(state.extras?.currency || '').trim();
    if (currency) result.currency = currency;
    if (result.apartments) {
      state.extras.lastSearchNotFound = false;
      state.extras.offerFeedbackDone = false;
      state.extras.awaitingOfferFeedback = false;
      state.extras.lastOfferRejected = false;
      if (result.dateFlexPlusMonth) state.extras.flexApplied = true;
      runtime.lastSearchCount = result.apartments.length;
      runtime.searchedThisTurn = true;
      const n = result.apartments.length;
      result.count = n;
      if (!result.agentInstruction) {
        result.agentInstruction = [
          `N=${n} option(s). Every option in make_answer MUST include its link.`,
          n === 1 ? 'Do not say several/a few options — there is exactly one.' : '',
        ].filter(Boolean).join(' ');
      }
      const sharingMulti = (state.activeScenario === 'sharing' || state.category === 'sharing')
        && state.residents
        && state.residents !== 'alone';
      if (sharingMulti) {
        result.agentInstruction = [
          result.agentInstruction,
          'Client wants a room but is not living alone. Show these catalog options (search ignores resident count).',
          'Then tell them unique conditions (number of residents, private bathroom, etc.) will be confirmed by a specialist.',
          'Immediately after that message: skill:client_notices#handoff + leave_chat / terminal A.',
        ].filter(Boolean).join(' ');
        state.extras.sharingMultiResidentHandoff = true;
      }
      for (const row of result.apartments) {
        if (currency && row.apartment) row.apartment.currency = currency;
        const id = Number(row.apartment?.apartmentId);
        if (Number.isFinite(id) && !state.excludeIds.includes(id)) state.excludeIds.push(id);
        if (row.apartment?.link && !state.shownLinks.includes(row.apartment.link)) {
          state.shownLinks.push(row.apartment.link);
        }
      }
      if ((state.types || []).some((t) => Number(t) === 0) && n > 0) {
        state.extras.oobStudioOffered = true;
      }
    } else if (result.error === 'not_found') {
      state.extras.lastSearchNotFound = true;
      runtime.lastSearchCount = 0;
      if ((state.types || []).some((t) => Number(t) === 0)) {
        state.extras.oobStudioOffered = true;
      }
      const moveInDate = state.routingMoveInDate || state.savedMoveInDate;
      if (isPostponedMoveIn(moveInDate, state.extras?.postponedFromDate)) {
        result.agentInstruction = state.unitLookupStatus === 'not_found' && state.unitNumber
          ? `Unit ${state.unitNumber} unavailable and move-in is after postponed threshold. Do not ask budget flex. Tell unit unavailable; booking opens 2–3 weeks before move-in; ask if they can move earlier or share catalogUrl. Do not activate postponed.`
          : 'Move-in is after postponed threshold — search for that date is empty. Ask if they can move earlier (before postponed_from_date) or share catalog for browsing. Do not lead with budget flex.';
      } else {
        const apartmentOnly = isWholeApartmentIntent(state);
        const fromSearch = String(result.agentInstruction || '').trim();
        const apartmentNote = apartmentOnly
          ? 'Client wants a whole apartment — do NOT suggest room/sharing. Flex among area, move-in date, apartment type (studio–3BR), or budget — keep apartment.'
          : '';
        const plusTried = wantedMoveIn ? addMonthsToMoveInDate(wantedMoveIn, 1) : null;
        result.agentInstruction = [
          wantedMoveIn && plusTried
            ? `No options for move-in ${wantedMoveIn}, and none for +1 month (${plusTried}) either.`
            : fromSearch || 'No matches for current filters.',
          'In make_answer first state clearly that nothing matched for their date (and +1 month retry), then ask ONE flex only.',
          apartmentNote || 'Flex among budget OR area OR type OR move-in.',
          'Hand off only after a second search still fails.',
        ].filter(Boolean).join(' ');
      }
    }
    return result;
  }

  if (name === 'get_min_price') {
    const blocked = blockApartmentCatalogTools(state);
    if (blocked) return { ...blocked };
    const period = a.period != null ? Number(a.period) : state.period;
    const types = coerceTypesForApartmentIntent(
      state,
      Array.isArray(a.types) && a.types.length ? a.types.map(Number) : state.types,
    );
    const result = getMinPrice(types, portalId, period);
    if (result.min_price != null) {
      state.extras.oobMinQuoted = true;
      state.extras.lastMinPrice = result.min_price;
      const budget = Number(state.budget);
      if (Number.isFinite(budget) && budget > 0 && result.min_price > budget) {
        result.budget_gap = Math.round(result.min_price - budget);
        result.agentInstruction =
          `Catalog minimum is ${result.min_price}. Client budget ${budget} — need +${result.budget_gap}. Tell this delta, then continue out_of_budget ladder (date flex → type down to studio).`;
      }
    }
    return result;
  }

  if (name === 'get_apartment_by_unit_number') {
    const unit = String(a.unitNumber || '').trim();
    state.unitNumber = unit || state.unitNumber;
    const found = applyCatalogUnitToState(state, findByUnitNumber(unit, loadApartments(portalId)));
    if (!found) {
      const known = [];
      if (Number(state.budget) > 0) known.push(`budget=${state.budget}`);
      if (Number(state.period) > 0) known.push(`period=${state.period}`);
      if (state.routingMoveInDate || state.savedMoveInDate) {
        known.push(`move_in=${state.routingMoveInDate || state.savedMoveInDate}`);
      }
      if (Array.isArray(state.types) && state.types.length) known.push(`types=${state.types.join(',')}`);
      return {
        error: 'not_found',
        unitNumber: state.unitNumber,
        agentInstruction: [
          `Unit ${state.unitNumber || unit} is unavailable/booked.`,
          'Do not activate postponed/sharing.',
          known.length
            ? `Known filters (${known.join(', ')}): call search_apartments now for alternatives with those filters; do not re-ask known fields or abstract budget/type flex.`
            : 'Ask only a missing qualify field, then search_apartments for alternatives.',
        ].join(' '),
      };
    }
    if (a.period != null && Number(a.period) > 0) state.period = Number(a.period);
    const quote = buildUnitQuote(state, found);
    const currency = quote.currency || '';
    const ladderText = (found.priceVariants || [])
      .map((v) => `${v.period}: ${v.price}${currency ? ` ${currency}` : ''}`)
      .join('; ');
    let agentInstruction = !quote.availabilityKnown
      ? 'availableFrom unknown — confirm availability; do not claim the unit is free now.'
      : quote.fitsMoveIn === false && quote.fitReason === 'before_available'
        ? `availableFrom ${quote.availableFrom} is AFTER client move-in. Tell that date; ask if they can wait from availableFrom or want another unit — not free on move-in.`
        : quote.fitsMoveIn === false && quote.fitReason === 'after_max_window'
          ? `Client move-in is after the max window (maxMoveIn=${quote.maxMoveIn}, availableFrom=${quote.availableFrom}). Unit does NOT fit — do not offer viewing/booking for that date; offer other units or a later/earlier move-in inside the window.`
          : `availableFrom ${quote.availableFrom || 'n/a'}; maxMoveIn=${quote.maxMoveIn || 'n/a'}; state availableFrom when quoting.`;
    if (quote.periodMonths && quote.periodSupported === false) {
      agentInstruction += ` Stay of ${quote.periodMonths} months is NOT offered for this unit. Available bands only: ${ladderText || 'none'}. Do not say the unit fits that stay; offer listed bands or another unit.`;
    } else if (quote.periodMonths && quote.priceForPeriod != null) {
      agentInstruction += ` For ${quote.periodMonths} months quote ONLY ${quote.priceForPeriod}${currency ? ` ${currency}` : ''}`
        + `${quote.matchedPeriodLabel ? ` (${quote.matchedPeriodLabel})` : ''}. Do not use other bands.`;
    } else {
      agentInstruction += ' List every priceVariants band; never pick the cheapest by default.';
    }
    if (ladderText) agentInstruction += ` Full ladder: ${ladderText}.`;
    return {
      apartment: {
        apartmentId: Number(found.uid) || found.uid,
        title: quote.title,
        link: quote.link,
        area: quote.area,
        type: quote.type,
        price: quote.price,
        priceForPeriod: quote.priceForPeriod != null ? quote.priceForPeriod : undefined,
        periodMonths: quote.periodMonths,
        periodSupported: quote.periodSupported,
        matchedPeriodLabel: quote.matchedPeriodLabel || undefined,
        priceUnit: found.priceUnit,
        currency: currency || undefined,
        priceVariants: quote.priceVariants,
        availableFrom: quote.availableFrom,
        unitNumber: quote.unitNumber || unit,
        fitsMoveIn: quote.fitsMoveIn,
        availabilityKnown: quote.availabilityKnown,
        fitReason: quote.fitReason || undefined,
        maxMoveIn: quote.maxMoveIn || undefined,
      },
      currency: currency || undefined,
      agentInstruction,
    };
  }

  if (name === 'classify_budget_target') {
    if (state.category && state.category !== 'no_information') {
      return {
        skipped: true,
        category: state.category,
        agentInstruction: 'category already set; do not re-qualify this turn',
      };
    }
    const price = Number(a.price ?? a.budget);
    if (a.move_in_date) {
      const normalized = normalizeMoveInDate(a.move_in_date);
      if (normalized) state.routingMoveInDate = normalized;
    }
    if (Number.isFinite(price) && price > 0) state.budget = price;
    const result = classifyBudgetTarget({
      price,
      types: a.types || state.types,
      area: a.area || state.area,
      period: a.period ?? state.period,
      days_to_checkin: a.days_to_checkin ?? state.extras.days_to_checkin,
      exclude_ids: state.excludeIds,
      move_in_date: state.routingMoveInDate,
    }, loadApartments(portalId));
    if (result.category && canReplaceCategory(state.category, result.category)) {
      state.category = result.category;
      const mapped = scenarioForCategory(result.category);
      if (mapped) {
        activateScenario(state, mapped, state.extras?.allowedScenarios || null);
      }
    }
    return result;
  }

  if (name === 'qualify_lead') {
    const prevCategory = state.category || null;
    const requestedCategory = String(a.category || '');
    let category = requestedCategory;
    /** @type {string[]} */
    const overrides = [];
    const lastUser = lastUserUtterance(state);
    const jobOrVacancyIntent = looksLikeNonTarget(lastUser)
      || looksLikeNonTarget(String(a.reason || ''))
      || /(?:searching|looking)\s+for\s+a\s+job|job\s+search|vacanc|hiring|open\s+vacation/i.test(
        String(a.reason || ''),
      );
    if (jobOrVacancyIntent && category !== 'non_target') {
      category = 'non_target';
      overrides.push('forced non_target (job/vacancy intent)');
    }
    if (
      category === 'short_term'
      && (state.extras?.shortTermAccepted || Number(state.period) >= 1)
    ) {
      return {
        ok: false,
        error: 'short_term_accepted',
        category: state.category,
        agentInstruction:
          'Client already accepted 30+ days. Do not qualify short_term. Use sharing (room) or target/supertarget and continue qualify questions.',
      };
    }
    if (state.extras?.days_to_checkin == null) {
      const fromDate = daysToCheckinFromMoveInDate(
        state.routingMoveInDate || state.savedMoveInDate || a.move_in_date,
      );
      if (fromDate != null) {
        state.extras.days_to_checkin = fromDate;
      }
    }
    if (a.budget != null && Number(a.budget) > 0) state.budget = Number(a.budget);
    if (a.period != null) state.period = Number(a.period);
    const days = state.extras?.days_to_checkin;
    const budget = Number(state.budget);
    const periodVal = Number(state.period);
    const shortStay = Number.isFinite(periodVal) && periodVal > 0 && periodVal < 1
      && !state.extras?.shortTermAccepted;
    const hasMoveIn = Boolean(
      state.routingMoveInDate || state.savedMoveInDate || a.move_in_date,
    );
    const hasBudget = Number.isFinite(budget) && budget > 0;
    const hasPeriodLong = Number.isFinite(periodVal) && periodVal >= 1;
    if (category === 'target' && !(hasMoveIn && hasBudget && hasPeriodLong)) {
      overrides.push(
        'target requires move_in + budget + period≥1; not enough slots',
      );
      if (!prevCategory || prevCategory === 'no_information') {
        category = 'no_information';
      } else {
        return {
          ok: false,
          error: 'target_requires_slots',
          category: state.category,
          categoryChange: {
            from: prevCategory,
            requested: requestedCategory || null,
            final: state.category || null,
            replaced: false,
            scenario: state.activeScenario || null,
            reason: a.reason || '',
            overrides,
            move_in: state.routingMoveInDate || state.savedMoveInDate || null,
            days_to_checkin: state.extras?.days_to_checkin ?? null,
            period: state.period ?? null,
            budget: state.budget ?? null,
          },
          agentInstruction:
            'Do not qualify target yet. Need move-in date + monthly budget + stay length (≥30 days). Ask missing slots or use no_information / the matching terminal category.',
        };
      }
    }
    if (
      shortStay
      && !['sharing', 'ejari', 'non_target', 'postponed'].includes(category)
    ) {
      category = 'short_term';
      overrides.push(`forced short_term (period=${periodVal} < 1 month)`);
    } else if (
      Number.isFinite(budget)
      && budget > 0
      && days != null
      && Number(days) <= 1
      && !['sharing', 'short_term', 'ejari', 'non_target', 'postponed'].includes(category)
    ) {
      const classified = classifyBudgetTarget({
        price: budget,
        types: Array.isArray(a.types) && a.types.length ? a.types.map(Number) : state.types,
        area: Array.isArray(a.area) ? a.area : state.area,
        period: periodVal,
        days_to_checkin: Number(days),
        move_in_date: state.routingMoveInDate || state.savedMoveInDate,
        exclude_ids: state.excludeIds,
      }, loadApartments(portalId));
      if (classified.category === 'out_of_budget') {
        category = 'out_of_budget';
        overrides.push(`classify_budget_target → out_of_budget (days=${days}, budget=${budget})`);
      } else if (classified.category === 'supertarget') {
        category = 'supertarget';
        overrides.push(`classify_budget_target → supertarget (days=${days}, budget=${budget})`);
      }
    }
    if (state.extras?.tenantIssue && category !== 'non_target') {
      return {
        ok: false,
        error: 'tenant_issue',
        category: state.category,
        agentInstruction:
          'Current tenant / maintenance case. Keep non_target. Acknowledge the issue and leave_chat / connect a specialist — do not re-qualify into rental categories.',
      };
    }
    if (Array.isArray(a.types) && a.types.length) {
      state.types = a.types.map(Number);
    }
    if (
      isUnitInFocus(state)
      && (category === 'sharing' || category === 'private_apartment' || category === 'postponed')
    ) {
      return {
        ok: false,
        error: 'unit_in_focus',
        category: state.category,
        agentInstruction: isCatalogUnitConfirmed(state)
          ? 'Catalog unit already confirmed. Keep selling that unit with availableFrom + full priceVariants; do not re-qualify into sharing/private_apartment/postponed.'
          : `Unit ${state.unitNumber} is in focus (lookup=${state.unitLookupStatus || 'pending'}). Do not switch to sharing/private_apartment/postponed. If not_found — search_apartments with known budget/period/move-in for alternatives.`,
      };
    }
    if (
      category === 'postponed'
      && !isPostponedMoveIn(
        state.routingMoveInDate || state.savedMoveInDate,
        state.extras?.postponedFromDate,
      )
    ) {
      return {
        ok: false,
        error: 'move_in_not_postponed',
        category: state.category,
        agentInstruction:
          'Client move-in is before postponed_from_date. Do not qualify postponed. Continue main search/qualify with known filters.',
      };
    }
    let replaced = false;
    if (category && canReplaceCategory(state.category, category)) {
      state.category = category;
      replaced = true;
      const mapped = scenarioForCategory(category);
      if (mapped) {
        activateScenario(state, mapped, state.extras?.allowedScenarios || null);
      }
    } else if (category && category !== state.category) {
      overrides.push(
        `kept ${state.category || 'null'} (canReplaceCategory blocked ${category})`,
      );
    }
    if (category === 'sharing' && !state.apartmentType) state.apartmentType = 'room';
    if (a.move_in_date) {
      const normalized = normalizeMoveInDate(a.move_in_date);
      if (normalized) state.routingMoveInDate = normalized;
    }
    if (Array.isArray(a.area)) state.area = a.area.map(String);
    if (!state.apartmentType) state.apartmentType = resolveApartmentType(state);
    if (isCatalogUnitConfirmed(state)) {
      const hit = ensureUnitCatalogLookup(state);
      if (hit) buildUnitQuote(state, hit);
    }
    state.extras.lastQualifyReason = a.reason || '';
    if (a.dealId) state.dealId = String(a.dealId);
    if (a.contactId) state.contactId = String(a.contactId);
    let crm = { ok: true, stub: !crmWritesAllowed(state), sandbox: Boolean(state.extras?.sandbox) };
    try {
      if (state.category && crmWritesAllowed(state)) crm = await writeCategory(state, state.category);
    } catch (err) {
      crm = { ok: false, stub: false, error: err.message };
    }
    state.extras.crmWrites = [...(state.extras.crmWrites || []), { tool: 'qualify_lead', ...crm }];
    const categoryChange = {
      from: prevCategory,
      requested: requestedCategory || null,
      final: state.category || null,
      replaced,
      scenario: state.activeScenario || null,
      reason: a.reason || '',
      overrides,
      move_in: state.routingMoveInDate || state.savedMoveInDate || null,
      days_to_checkin: state.extras?.days_to_checkin ?? null,
      period: state.period ?? null,
      budget: state.budget ?? null,
    };
    return {
      ok: Boolean(crm.ok),
      category: state.category,
      categoryChange,
      stub: Boolean(crm.stub),
      sandbox: Boolean(crm.sandbox),
      dealId: state.dealId || '',
      reason: a.reason || '',
      crm,
    };
  }

  if (name === 'activate_scenario') {
    const botDbId = Number(state.extras?.botDbId) || null;
    const allowed = Array.isArray(state.extras?.allowedScenarios)
      ? state.extras.allowedScenarios
      : (botDbId ? await loadScenarioNames(botDbId) : null);
    const next = String(a.scenario || a.name || '');
    if (
      next === 'short_term'
      && (state.extras?.shortTermAccepted || Number(state.period) >= 1)
    ) {
      return {
        ok: false,
        activeScenario: state.activeScenario,
        error: 'short_term_accepted',
        agentInstruction:
          'Client already accepted 30+ days. Do not activate short_term. Continue with sharing (room) or main qualify/search.',
      };
    }
    if (
      isUnitInFocus(state)
      && (next === 'sharing' || next === 'private_apartment' || next === 'postponed')
    ) {
      return {
        ok: false,
        activeScenario: state.activeScenario,
        error: 'unit_in_focus',
        agentInstruction: isCatalogUnitConfirmed(state)
          ? 'A catalog unit is already confirmed. Stay on that unit: sell it with availableFrom + priceVariants. Do not switch to sharing/private_apartment/postponed.'
          : `Unit ${state.unitNumber} is in focus. Do not activate sharing/private_apartment/postponed. If lookup not_found — search_apartments with known filters for alternatives.`,
      };
    }
    if (
      next === 'postponed'
      && !isPostponedMoveIn(
        state.routingMoveInDate || state.savedMoveInDate,
        state.extras?.postponedFromDate,
      )
    ) {
      return {
        ok: false,
        activeScenario: state.activeScenario,
        error: 'move_in_not_postponed',
        agentInstruction:
          'Client move-in is before postponed_from_date. Do not activate postponed. Continue main: search/ask missing filters.',
      };
    }
    const activated = activateScenario(state, next || null, allowed);
    if (activated?.ok && activated.activeScenario === 'out_of_budget') {
      const nextType = nextOobTypeDown(state.types);
      activated.agentInstruction = [
        activated.agentInstruction || '',
        'Out of budget: get_min_price first, tell catalog min and budget gap.',
        nextType != null
          ? `Type ladder next step if client refuses budget/date flex: types=[${nextType}] then search.`
          : 'Apartment type ladder exhausted — offer room only if still below catalog min, else leave_chat after goodbye.',
        'Do not leave_chat before studio step unless the client asks for a human.',
      ].filter(Boolean).join(' ');
    }
    return activated;
  }

  if (name === 'set_wikibot_in_chat_status') {
    const status = String(a.status || '');
    if (status === 'connected' && state.statusConnected) {
      return {
        ok: true,
        status: 'connected',
        skipped: true,
        agentInstruction:
          'Already connected. Do not call set_wikibot_in_chat_status(connected) again. Use disconnected only with leave_chat.',
      };
    }
    state.extras.botChatStatus = status;
    if (status === 'connected') state.statusConnected = true;
    if (status === 'disconnected') state.statusConnected = false;
    if (a.dealId) state.dealId = String(a.dealId);
    if (a.contactId) state.contactId = String(a.contactId);
    let crm = { ok: true, stub: !crmWritesAllowed(state), sandbox: Boolean(state.extras?.sandbox) };
    try {
      if (status && crmWritesAllowed(state)) crm = await writeChatStatus(state, status);
    } catch (err) {
      crm = { ok: false, stub: false, error: err.message };
    }
    state.extras.crmWrites = [...(state.extras.crmWrites || []), { tool: 'set_wikibot_in_chat_status', ...crm }];
    return {
      ok: Boolean(crm.ok),
      status,
      stub: Boolean(crm.stub),
      sandbox: Boolean(crm.sandbox),
      dealId: state.dealId || '',
      reason: a.reason || '',
      crm,
    };
  }

  if (name === 'set_move_in_date') {
    if (a.dealId) state.dealId = String(a.dealId);
    if (a.contactId) state.contactId = String(a.contactId);
    const resolvedMoveIn = resolveMoveInDateInput(a.move_in_date, {
      daysToCheckin: state.extras?.days_to_checkin,
    });
    if (!state.dealId && !crmWritesAllowed(state) && !a.contactId && !state.contactId) {
      if (state.extras?.sandbox) {
        if (!resolvedMoveIn) {
          return { ok: false, error: 'invalid_move_in_date', move_in_date: String(a.move_in_date || '') };
        }
        state.savedMoveInDate = resolvedMoveIn;
        state.routingMoveInDate = resolvedMoveIn;
        if (isCatalogUnitConfirmed(state)) {
          const hit = ensureUnitCatalogLookup(state);
          if (hit) buildUnitQuote(state, hit);
        }
        return {
          ok: true,
          stub: true,
          sandbox: true,
          dealId: '',
          move_in_date: state.savedMoveInDate,
          fitsMoveIn: state.extras?.unitQuote?.fitsMoveIn ?? null,
        };
      }
      return { ok: false, skipped: true, reason: 'dealId required' };
    }
    if (!resolvedMoveIn) {
      return { ok: false, error: 'invalid_move_in_date', move_in_date: String(a.move_in_date || '') };
    }
    state.savedMoveInDate = resolvedMoveIn;
    state.routingMoveInDate = resolvedMoveIn;
    if (isCatalogUnitConfirmed(state)) {
      const hit = ensureUnitCatalogLookup(state);
      if (hit) buildUnitQuote(state, hit);
    }
    let crm = { ok: true, stub: !crmWritesAllowed(state), sandbox: Boolean(state.extras?.sandbox) };
    try {
      if (state.savedMoveInDate && crmWritesAllowed(state)) crm = await writeMoveInDate(state, state.savedMoveInDate);
    } catch (err) {
      crm = { ok: false, stub: false, error: err.message };
    }
    state.extras.crmWrites = [...(state.extras.crmWrites || []), { tool: 'set_move_in_date', ...crm }];
    return {
      ok: Boolean(crm.ok),
      stub: Boolean(crm.stub),
      sandbox: Boolean(crm.sandbox),
      dealId: state.dealId || '',
      move_in_date: state.savedMoveInDate,
      fitsMoveIn: state.extras?.unitQuote?.fitsMoveIn ?? null,
      crm,
    };
  }

  if (name === 'leave_chat') {
    // CRM enums come from enrichStateForLeave — do not take stay/type/planning/residents from model args.
    if (a.budget != null) state.budget = Number(a.budget);
    if (a.dealId) state.dealId = String(a.dealId);
    if (a.contactId) state.contactId = String(a.contactId);
    if (a.move_in_date) {
      const normalized = normalizeMoveInDate(a.move_in_date);
      if (normalized) {
        state.savedMoveInDate = normalized;
        state.routingMoveInDate = normalized;
      }
    } else if (state.routingMoveInDate && !state.savedMoveInDate) {
      state.savedMoveInDate = state.routingMoveInDate;
    }

    if (isCatalogUnitConfirmed(state)) {
      const hit = ensureUnitCatalogLookup(state);
      if (hit) buildUnitQuote(state, hit);
    }
    const fitGate = unitFitLeaveGate(state);
    if (fitGate) return { ...fitGate };
    const oobGate = oobLeaveGate(state);
    if (oobGate) return { ...oobGate };
    const sharingGate = sharingLeaveGate(state, a.reason);
    if (sharingGate) return { ...sharingGate };
    const byeGate = nonTargetGoodbyeGate(state, runtime);
    if (byeGate) return { ...byeGate };
    const oobDone =
      (state.activeScenario === 'out_of_budget' || state.category === 'out_of_budget')
      && Boolean(state.extras?.oobMinQuoted)
      && oobApartmentLadderExhausted(state);
    const gated = handoffSearchGate(state, a.reason);
    if (gated && !oobDone) return { ...gated };

    state.statusConnected = false;
    state.extras.botChatStatus = 'disconnected';
    state.extras.leftChat = true;
    let statusCrm = { ok: true, stub: !crmWritesAllowed(state), sandbox: Boolean(state.extras?.sandbox) };
    try {
      if (crmWritesAllowed(state)) statusCrm = await writeChatStatus(state, 'disconnected');
    } catch (err) {
      statusCrm = { ok: false, stub: false, error: err.message };
    }
    state.extras.crmWrites = [
      ...(state.extras.crmWrites || []),
      { tool: 'set_wikibot_in_chat_status', status: 'disconnected', source: 'leave_chat', ...statusCrm },
    ];

    let crm = { ok: true, stub: !crmWritesAllowed(state), sandbox: Boolean(state.extras?.sandbox) };
    try {
      if (crmWritesAllowed(state)) crm = await writeLeaveSnapshot(state);
    } catch (err) {
      crm = { ok: false, stub: false, error: err.message };
    }
    state.extras.crmWrites = [...(state.extras.crmWrites || []), { tool: 'leave_chat', ...crm }];
    runtime.pendingHandoff = {
      mode: runtime.pendingHandoff?.mode || 'A',
      reason: a.reason || 'leave_chat',
      bucket: bucketEscalateReason(a.reason || 'leave_chat'),
    };
    if (runtime.pendingHandoff.mode === 'A') {
      state.terminalAPendingLeave = true;
    }
    return {
      ok: Boolean(crm.ok),
      stub: Boolean(crm.stub),
      sandbox: Boolean(crm.sandbox),
      left: true,
      status: 'disconnected',
      dealId: state.dealId || '',
      crm,
      statusCrm,
    };
  }

  if (name === 'make_answer') {
    const text = String(a.text || '').trim();
    if (text && HANDOFF_NOTICE_RE.test(text)) {
      const gated = assertHandoffAllowed(state, null, runtime);
      if (gated) return { ...gated };
    }
    const guarded = guardMakeAnswer(state, text, runtime);
    if (!guarded.ok) return { ...guarded };
    // One client bubble per turn — last make_answer wins (stops duplicate spam).
    if (guarded.text) {
      runtime.pendingAnswers = [guarded.text];
      rememberShownCatalogFromText(state, guarded.text);
      if (
        state.activeScenario === 'short_term'
        || state.category === 'short_term'
        || /(?:минимальн\p{L}*\s+срок|minimum\s+stay|30\s*days|от\s*30)/iu.test(guarded.text)
      ) {
        state.extras.shortTermNoticeSent = true;
      }
      if (
        state.activeScenario === 'postponed'
        || state.category === 'postponed'
        || /бронирован\p{L}*\s+становится\s+доступн|booking becomes available|можете ли заехать раньше|can you move in before/iu.test(
          guarded.text,
        )
      ) {
        state.extras.postponedNoticeSent = true;
      }
    }
    return { ok: true };
  }

  if (name === 'redirect_to_operator') {
    const gated = assertHandoffAllowed(state, a.reason, runtime);
    if (gated) return { ...gated };
    runtime.pendingHandoff = {
      mode: 'B',
      reason: a.reason || 'redirect_to_operator',
      bucket: bucketEscalateReason(a.reason || 'redirect_to_operator'),
    };
    return { ok: true };
  }

  return { error: `unknown_tool:${name}` };
}
