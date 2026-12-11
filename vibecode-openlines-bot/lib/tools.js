import { loadApartments } from './catalog.js';
import { canReplaceCategory } from './categories.js';
import {
  classifyBudgetTarget,
  convertPriceVariants,
  getPriceToCheck,
  searchApartments,
  unitFitsMoveIn,
} from './searchApartment.js';
import { bucketEscalateReason } from './analytics.js';
import {
  activateScenario,
  blockApartmentCatalogTools,
  loadScenarioNames,
  resolveApartmentType,
  roomsFromCatalogType,
  scenarioForCategory,
} from './scenarios.js';
import {
  crmWritesAllowed,
  writeCategory,
  writeChatStatus,
  writeLeaveSnapshot,
  writeMoveInDate,
} from './crm.js';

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

export function findByUnitNumber(unitNumber, apartments = loadApartments()) {
  const needle = String(unitNumber || '').trim().toLowerCase();
  if (!needle) return null;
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
  state.extras.unitAvailableFrom = String(found.availableFrom || '');
  if (found.link && !state.shownLinks.includes(found.link)) {
    state.shownLinks.push(found.link);
  }
  const rooms = roomsFromCatalogType(found.type);
  if (rooms != null && !state.types.length) state.types = [rooms];
  if (found.area && !state.area.length) state.area = [String(found.area)];
  return found;
}

const HANDOFF_NOTICE_RE =
  /подключа|перевед|специалист|оператор|connect(ing)? you|specialist|transfer(ring)? you|manager who/i;

const TERMINAL_HANDOFF_OK = new Set([
  'non_target',
  'sharing',
  'short_term',
  'ejari',
  'postponed',
]);

/**
 * Block early operator handoff until: search → one flex → search again.
 * Terminal scenarios and empty catalog skip the gate.
 *
 * @param {import('./state.js').DialogState} state
 * @returns {null|{ ok: false, blocked: true, error: string, agentInstruction: string }}
 */
export function handoffSearchGate(state) {
  const scenario = state.activeScenario || '';
  const category = state.category || '';
  if (TERMINAL_HANDOFF_OK.has(scenario) || TERMINAL_HANDOFF_OK.has(category)) {
    return null;
  }
  if (state.extras?.catalogEmpty) return null;
  // Client already saw offers — further handoff is allowed.
  if ((state.shownLinks || []).length) return null;

  const attempts = Number(state.searchAttempts) || 0;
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
    if (attempts < 2) {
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
    const prevNotFound = Boolean(state.extras?.lastSearchNotFound);
    if (Array.isArray(a.types) && a.types.length) state.types = a.types.map(Number);
    if (a.period != null && Number(a.period) > 0) state.period = Number(a.period);
    if (a.price != null && Number(a.price) > 0) state.budget = Number(a.price);
    if (a.move_in_date) state.routingMoveInDate = String(a.move_in_date);
    if (Array.isArray(a.area) && a.area.length) state.area = a.area.map(String);
    const exclude = Array.isArray(a.exclude_ids) ? a.exclude_ids.map(Number) : state.excludeIds.slice();
    const result = searchApartments({
      area: a.area || state.area,
      price: a.price ?? state.budget,
      types: a.types || state.types,
      period: a.period ?? state.period,
      exclude_ids: exclude,
      move_in_date: a.move_in_date || state.routingMoveInDate,
    }, loadApartments(portalId));
    state.searchAttempts = (Number(state.searchAttempts) || 0) + 1;
    if (result.emptyCatalog) state.extras.catalogEmpty = true;
    const currency = String(state.extras?.currency || '').trim();
    if (currency) result.currency = currency;
    if (result.apartments) {
      state.extras.lastSearchNotFound = false;
      for (const row of result.apartments) {
        if (currency && row.apartment) row.apartment.currency = currency;
        const id = Number(row.apartment?.apartmentId);
        if (Number.isFinite(id) && !state.excludeIds.includes(id)) state.excludeIds.push(id);
        if (row.apartment?.link && !state.shownLinks.includes(row.apartment.link)) {
          state.shownLinks.push(row.apartment.link);
        }
      }
    } else if (result.error === 'not_found') {
      state.extras.lastSearchNotFound = true;
      if (prevNotFound || state.searchAttempts >= 2) state.extras.flexApplied = true;
    }
    return result;
  }

  if (name === 'get_min_price') {
    const blocked = blockApartmentCatalogTools(state);
    if (blocked) return { ...blocked };
    const period = a.period != null ? Number(a.period) : state.period;
    return getMinPrice(a.types, portalId, period);
  }

  if (name === 'get_apartment_by_unit_number') {
    const unit = String(a.unitNumber || '').trim();
    state.unitNumber = unit || state.unitNumber;
    const found = applyCatalogUnitToState(state, findByUnitNumber(unit, loadApartments(portalId)));
    if (!found) return { error: 'not_found' };
    const fit = unitFitsMoveIn(
      found.availableFrom,
      state.routingMoveInDate || state.savedMoveInDate,
    );
    const agentInstruction = !fit.known
      ? 'availableFrom unknown — confirm availability; do not claim the unit is free now. Use priceVariants for period.'
      : fit.fits === false
        ? `availableFrom ${fit.availableFrom} is AFTER move-in ${fit.moveIn}. Tell that date; offer wait or alternatives — not free on move-in.`
        : `availableFrom ${fit.availableFrom || 'n/a'}; use priceVariants for period. State availableFrom when quoting.`;
    const currency = String(state.extras?.currency || '').trim();
    return {
      apartment: {
        apartmentId: Number(found.uid) || found.uid,
        title: found.title,
        link: found.link,
        area: found.area,
        type: found.type,
        price: found.price,
        priceUnit: found.priceUnit,
        currency: currency || undefined,
        priceVariants: found.priceVariants || [],
        availableFrom: found.availableFrom || '',
        unitNumber: found.unitNumber || unit,
        fitsMoveIn: fit.fits,
        availabilityKnown: fit.known,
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
    const price = Number(a.price);
    if (a.move_in_date) state.routingMoveInDate = String(a.move_in_date);
    if (Number.isFinite(price) && price > 0) state.budget = price;
    const result = classifyBudgetTarget({
      price,
      types: a.types || state.types,
      area: a.area || state.area,
      period: a.period ?? state.period,
      days_to_checkin: a.days_to_checkin ?? state.extras.days_to_checkin,
      exclude_ids: state.excludeIds,
      move_in_date: a.move_in_date || state.routingMoveInDate,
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
    const category = String(a.category || '');
    if (category && canReplaceCategory(state.category, category)) {
      state.category = category;
      const mapped = scenarioForCategory(category);
      if (mapped) {
        activateScenario(state, mapped, state.extras?.allowedScenarios || null);
      }
    }
    if (category === 'sharing' && !state.apartmentType) state.apartmentType = 'room';
    if (a.move_in_date) state.routingMoveInDate = String(a.move_in_date);
    if (a.budget != null) state.budget = Number(a.budget);
    if (a.period != null) state.period = Number(a.period);
    if (Array.isArray(a.types)) state.types = a.types.map(Number);
    if (Array.isArray(a.area)) state.area = a.area.map(String);
    if (!state.apartmentType) state.apartmentType = resolveApartmentType(state);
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
    return {
      ok: Boolean(crm.ok),
      category: state.category,
      stub: Boolean(crm.stub),
      sandbox: Boolean(crm.sandbox),
      dealId: state.dealId || '',
      reason: a.reason || '',
      crm,
    };
  }

  if (name === 'activate_scenario') {
    const allowed = botId ? await loadScenarioNames(botId) : null;
    return activateScenario(state, a.scenario || a.name || null, allowed);
  }

  if (name === 'set_wikibot_in_chat_status') {
    const status = String(a.status || '');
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
    if (!state.dealId && !crmWritesAllowed(state) && !a.contactId && !state.contactId) {
      if (state.extras?.sandbox) {
        state.savedMoveInDate = String(a.move_in_date || '');
        return {
          ok: true,
          stub: true,
          sandbox: true,
          dealId: '',
          move_in_date: state.savedMoveInDate,
        };
      }
      return { ok: false, skipped: true, reason: 'dealId required' };
    }
    state.savedMoveInDate = String(a.move_in_date || '');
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
      crm,
    };
  }

  if (name === 'leave_chat') {
    // CRM enums come from enrichStateForLeave — do not take stay/type/planning from model args.
    if (a.budget != null) state.budget = Number(a.budget);
    if (a.residents && !state.residents) state.residents = String(a.residents);
    if (a.dealId) state.dealId = String(a.dealId);
    if (a.contactId) state.contactId = String(a.contactId);

    const gated = handoffSearchGate(state);
    if (gated) return { ...gated };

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
      dealId: state.dealId || '',
      crm,
    };
  }

  if (name === 'make_answer') {
    const text = String(a.text || '').trim();
    if (text && HANDOFF_NOTICE_RE.test(text)) {
      const gated = handoffSearchGate(state);
      if (gated) return { ...gated };
    }
    // One client bubble per turn — last make_answer wins (stops duplicate spam).
    if (text) runtime.pendingAnswers = [text];
    return { ok: true };
  }

  if (name === 'redirect_to_operator') {
    const gated = handoffSearchGate(state);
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
