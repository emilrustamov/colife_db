import olBotConfig from '../config/ol-bot.js';
import { matchAreasInText } from './handbook.js';
import { typeToLabel } from './types.js';

const MAX_RESULT_SIZE = olBotConfig.search.maxResults;
const SUPER_TARGET_DAYS = olBotConfig.classify.superTargetDays;
const CLASSIFY_MAX_DAYS = olBotConfig.classify.maxDays;
const UNLIMITED_BUDGET = olBotConfig.classify.unlimitedBudget;
const PRICE_FLEX = olBotConfig.search.priceFlex;
const PREFER_RENT_TYPE = olBotConfig.search.preferRentType;
const PREFER_CATEGORY = olBotConfig.search.preferCategory;

/**
 * @typedef {object} SearchApartmentsArgs
 * @property {string[]} [area]
 * @property {number} [price]
 * @property {number[]} [types]
 * @property {number} [period]
 * @property {number[]} [exclude_ids]
 * @property {string[]} [exclude_links]
 * @property {number} [days_to_checkin]
 * @property {string} [move_in_date]
 * @property {boolean} [areaFlexible]
 * @property {number} [guests]
 * @property {boolean} [family]
 * @property {boolean} [hasChild]
 */

/**
 * Normalize a catalog URL for dedupe (strip trailing punctuation/slash).
 *
 * @param {string} url
 * @returns {string}
 */
export function normalizeCatalogLink(url) {
  return String(url || '')
    .trim()
    .replace(/[.,;:!?)\]]+$/g, '')
    .replace(/\/$/, '')
    .toLowerCase();
}

/**
 * Apartment uid(s) embedded in a Colife /tproduct/ URL (HK: uid-…, AE: storepart-uid-…).
 *
 * @param {string} url
 * @returns {number[]}
 */
export function extractApartmentIdsFromUrl(url) {
  const slug = String(url || '').match(/\/tproduct\/([^/?#]+)/i)?.[1] || '';
  const nums = slug.match(/\d{9,}/g) || [];
  if (nums.length >= 2) {
    const id = Number(nums[1]);
    return Number.isFinite(id) && id > 0 ? [id] : [];
  }
  if (nums.length === 1) {
    const id = Number(nums[0]);
    return Number.isFinite(id) && id > 0 ? [id] : [];
  }
  return [];
}

/**
 * Merge state + tool exclude_ids and ids parsed from already shown links.
 *
 * @param {{ excludeIds?: number[], shownLinks?: string[] }} state
 * @param {{ exclude_ids?: number[] }} [args]
 * @returns {number[]}
 */
export function mergeSearchExcludeIds(state, args = {}) {
  /** @type {Set<number>} */
  const ids = new Set();
  const add = (raw) => {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) ids.add(n);
  };
  for (const id of state?.excludeIds || []) add(id);
  if (Array.isArray(args?.exclude_ids)) {
    for (const id of args.exclude_ids) add(id);
  }
  for (const link of state?.shownLinks || []) {
    for (const id of extractApartmentIdsFromUrl(link)) add(id);
  }
  return [...ids];
}

/**
 * Remember catalog links/ids from client-facing text so each unit is offered once.
 *
 * @param {{ excludeIds?: number[], shownLinks?: string[] }} state
 * @param {string} text
 * @returns {void}
 */
export function rememberShownCatalogFromText(state, text) {
  if (!state) return;
  if (!Array.isArray(state.shownLinks)) state.shownLinks = [];
  if (!Array.isArray(state.excludeIds)) state.excludeIds = [];
  const urls = String(text || '').match(/https?:\/\/[^\s)\]]+/g) || [];
  for (const raw of urls) {
    const url = normalizeCatalogLink(raw);
    if (!/\/tproduct\//i.test(url)) continue;
    if (!state.shownLinks.some((l) => normalizeCatalogLink(l) === url)) {
      state.shownLinks.push(url);
    }
    for (const id of extractApartmentIdsFromUrl(url)) {
      if (!state.excludeIds.includes(id)) state.excludeIds.push(id);
    }
  }
}

const MONTH_ALIASES = [
  ['январ', 'jan'],
  ['феврал', 'feb'],
  ['март', 'mar'],
  ['апрел', 'apr'],
  ['ма', 'may'],
  ['июн', 'jun'],
  ['июл', 'jul'],
  ['август', 'aug'],
  ['сентябр', 'sep'],
  ['октябр', 'oct'],
  ['ноябр', 'nov'],
  ['декабр', 'dec'],
];

/**
 * @param {string} mon
 * @returns {number}
 */
function monthIndexFromName(mon) {
  const m = String(mon || '').toLowerCase();
  return MONTH_ALIASES.findIndex((aliases) => aliases.some((a) => m.startsWith(a)));
}

/**
 * @param {number} day
 * @param {number} month
 * @param {number} [year]
 * @returns {number|undefined}
 */
function daysUntilDate(day, month, year) {
  if (!Number.isFinite(day) || !Number.isFinite(month) || month < 0) return undefined;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let y = year != null ? year : now.getFullYear();
  let target = new Date(y, month, day);
  if (Number.isNaN(target.getTime())) return undefined;
  if (year == null && target.getTime() < today.getTime()) {
    target = new Date(y + 1, month, day);
  }
  const diff = Math.round((target.getTime() - today.getTime()) / 86400000);
  return Number.isFinite(diff) && diff >= 0 ? diff : undefined;
}

// RU stems need [а-яё]* endings; EN forms must not match inside "month"/"months".
const MONTH_RU_RE = 'январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр';
const MONTH_EN_RE =
  'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec';

/**
 * Calendar date at local midnight; rolls to next year when day/month already passed.
 *
 * @param {number} day
 * @param {number} month zero-based
 * @param {number|undefined} year
 * @param {{ nextDay?: boolean }} [opts]
 * @returns {Date|null}
 */
function calendarDate(day, month, year, opts = {}) {
  if (!Number.isFinite(day) || !Number.isFinite(month) || month < 0 || day < 1 || day > 31) {
    return null;
  }
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let y = year != null ? Number(year) : now.getFullYear();
  let d = new Date(y, month, day);
  if (Number.isNaN(d.getTime())) return null;
  if (year == null && d.getTime() < today.getTime()) {
    if (opts.pastAsToday) {
      const daysPast = Math.round((today.getTime() - d.getTime()) / 86400000);
      // Recent "From" badge (≤14d) → available today; older month/day → next year.
      d = daysPast <= 14
        ? today
        : new Date(y + 1, month, day);
    } else {
      d = new Date(y + 1, month, day);
    }
  }
  if (opts.nextDay) {
    d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    if (opts.pastAsToday && d.getTime() < today.getTime()) {
      const daysPast = Math.round((today.getTime() - d.getTime()) / 86400000);
      d = daysPast <= 14 ? today : new Date(d.getFullYear() + 1, d.getMonth(), d.getDate());
    }
  }
  return d;
}

/**
 * @param {string|null|undefined} value
 * @returns {Date|null}
 */
export function parseIsoDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^(now|available|immediately|asap|сразу|сейчас|сегодня|today)$/i.test(raw)) {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
  if (/^(tomorrow|завтр\p{L}*)$/iu.test(raw)) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() + 1);
    return d;
  }
  if (/^(day\s+after\s+tomorrow|послезавтра)$/i.test(raw)) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() + 2);
    return d;
  }
  if (/^(next\s+week|следующ\w*\s+недел\w*)$/i.test(raw)) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() + 7);
    return d;
  }
  let m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  m = raw.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (m) {
    const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  m = raw.match(
    new RegExp(
      `^(?:from|till|until|to)\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_EN_RE})\\b(?:\\s+(\\d{4}))?$`,
      'i',
    ),
  );
  if (m) {
    const till = /^till|^until|^to\b/i.test(raw);
    return calendarDate(
      Number.parseInt(m[1], 10),
      monthIndexFromName(m[2]),
      m[3] ? Number(m[3]) : undefined,
      { nextDay: till, pastAsToday: true },
    );
  }
  m = raw.match(
    new RegExp(
      `^(?:from\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_EN_RE})\\b(?:\\s+(\\d{4}))?$`,
      'i',
    ),
  );
  if (m) {
    const hasFrom = /^from\s+/i.test(raw);
    return calendarDate(
      Number.parseInt(m[1], 10),
      monthIndexFromName(m[2]),
      m[3] ? Number(m[3]) : undefined,
      { pastAsToday: hasFrom },
    );
  }
  m = raw.match(
    new RegExp(
      `^(?:from\\s+)?(${MONTH_EN_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+(\\d{4}))?$`,
      'i',
    ),
  );
  if (m) {
    return calendarDate(
      Number.parseInt(m[2], 10),
      monthIndexFromName(m[1]),
      m[3] ? Number(m[3]) : undefined,
    );
  }
  m = raw.match(new RegExp(`^(${MONTH_EN_RE})$`, 'i'));
  if (m) {
    return monthOnlyAvailability(monthIndexFromName(m[1]));
  }
  m = raw.match(new RegExp(`^(${MONTH_RU_RE})[а-яё]*$`, 'i'));
  if (m) {
    return monthOnlyAvailability(monthIndexFromName(m[1]));
  }
  return null;
}

/**
 * Bare month on a listing: if that month already started/passed this year — available today;
 * otherwise 1st of that month this year (no next-year roll).
 *
 * @param {number} month zero-based
 * @returns {Date|null}
 */
function monthOnlyAvailability(month) {
  if (!Number.isFinite(month) || month < 0) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const first = new Date(now.getFullYear(), month, 1);
  if (Number.isNaN(first.getTime())) return null;
  return first.getTime() <= today.getTime() ? today : first;
}

/**
 * Format local date as DD-MM-YYYY.
 *
 * @param {Date} date
 * @returns {string}
 */
function formatDdMmYyyyDate(date) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

/**
 * @param {number} days
 * @param {Date} [now]
 * @returns {string|null}
 */
export function moveInDateFromDays(days, now = new Date()) {
  const n = Number(days);
  if (!Number.isFinite(n) || n < 0) return null;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  d.setDate(d.getDate() + Math.round(n));
  return formatDdMmYyyyDate(d);
}

/**
 * Normalize client/tool move-in: relative phrases → today+days; past calendar years bump forward.
 *
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
export function normalizeMoveInDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const relativeDays = extractDaysToCheckin(raw);
  if (relativeDays != null && !/^\d{4}-\d{2}-\d{2}$/.test(raw) && !/^\d{2}-\d{2}-\d{4}$/.test(raw)) {
    return moveInDateFromDays(relativeDays);
  }
  const parsed = parseIsoDate(raw);
  if (!parsed) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let d = parsed;
  while (d.getTime() < today.getTime()) {
    d = new Date(d.getFullYear() + 1, d.getMonth(), d.getDate());
  }
  return formatDdMmYyyyDate(d);
}

/**
 * Shift a move-in date by N calendar months (DD-MM-YYYY).
 *
 * @param {string|null|undefined} value
 * @param {number} [months]
 * @returns {string|null}
 */
export function addMonthsToMoveInDate(value, months = 1) {
  const normalized = normalizeMoveInDate(value);
  if (!normalized) return null;
  const parsed = parseIsoDate(normalized);
  if (!parsed) return null;
  const n = Number(months);
  if (!Number.isFinite(n)) return null;
  const d = new Date(parsed.getFullYear(), parsed.getMonth() + n, parsed.getDate());
  return formatDdMmYyyyDate(d);
}

/**
 * Days from today until a normalized move-in date (DD-MM-YYYY / ISO).
 *
 * @param {string|null|undefined} value
 * @returns {number|null}
 */
export function daysToCheckinFromMoveInDate(value) {
  const normalized = normalizeMoveInDate(value);
  if (!normalized) return null;
  const parsed = parseIsoDate(normalized);
  if (!parsed) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((parsed.getTime() - today.getTime()) / 86400000);
  return Number.isFinite(diff) && diff >= 0 ? diff : null;
}

/**
 * Resolve tool move-in: relative phrase first; if model sends a past absolute date while
 * hydrate already has days_to_checkin, keep today+days (do not year-roll a wrong "today").
 *
 * @param {string|null|undefined} value
 * @param {{ daysToCheckin?: number|null }} [opts]
 * @returns {string|null}
 */
export function resolveMoveInDateInput(value, opts = {}) {
  const raw = String(value || '').trim();
  const stateDays = opts.daysToCheckin;
  const fromStateDays = stateDays != null && Number.isFinite(Number(stateDays))
    ? moveInDateFromDays(Number(stateDays))
    : null;
  if (!raw) return fromStateDays;

  const explicitAbsolute = /^\d{4}-\d{2}-\d{2}$/.test(raw) || /^\d{2}-\d{2}-\d{4}$/.test(raw);
  const parsedRaw = explicitAbsolute ? parseIsoDate(raw) : null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (fromStateDays && parsedRaw && parsedRaw.getTime() < today.getTime()) {
    return fromStateDays;
  }
  return normalizeMoveInDate(raw) || fromStateDays;
}

/**
 * Max allowed move-in for a unit (Main HK step 3): if already available → today+14,
 * else availableFrom+14.
 *
 * @param {Date} available
 * @param {Date} [today]
 * @returns {Date}
 */
export function maxMoveInFromAvailability(available, today = new Date()) {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const avail = new Date(available.getFullYear(), available.getMonth(), available.getDate());
  const anchor = avail.getTime() <= start.getTime() ? start : avail;
  const max = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
  max.setDate(max.getDate() + 14);
  return max;
}

/**
 * Unit fits move-in when move-in is on/after availableFrom and on/before maxMoveIn (14-day window).
 *
 * @param {string|null|undefined} availableFrom
 * @param {string|null|undefined} moveInDdMmYyyy
 * @returns {{ known: boolean, fits: boolean|null, availableFrom: string, moveIn: string|null, maxMoveIn: string|null, reason: string|null }}
 */
export function unitFitsMoveIn(availableFrom, moveInDdMmYyyy) {
  const availableRaw = String(availableFrom || '').trim();
  const moveRaw = String(moveInDdMmYyyy || '').trim() || null;
  const available = parseIsoDate(availableRaw);
  const moveIn = parseIsoDate(moveRaw);
  if (!availableRaw || !available) {
    return {
      known: false,
      fits: null,
      availableFrom: availableRaw,
      moveIn: moveRaw,
      maxMoveIn: null,
      reason: null,
    };
  }
  const maxMove = maxMoveInFromAvailability(available);
  const maxMoveIn = formatDdMmYyyyDate(maxMove);
  if (!moveIn) {
    return {
      known: true,
      fits: null,
      availableFrom: availableRaw,
      moveIn: moveRaw,
      maxMoveIn,
      reason: null,
    };
  }
  if (moveIn.getTime() < available.getTime()) {
    return {
      known: true,
      fits: false,
      availableFrom: availableRaw,
      moveIn: moveRaw,
      maxMoveIn,
      reason: 'before_available',
    };
  }
  if (moveIn.getTime() > maxMove.getTime()) {
    return {
      known: true,
      fits: false,
      availableFrom: availableRaw,
      moveIn: moveRaw,
      maxMoveIn,
      reason: 'after_max_window',
    };
  }
  return {
    known: true,
    fits: true,
    availableFrom: availableRaw,
    moveIn: moveRaw,
    maxMoveIn,
    reason: null,
  };
}

/**
 * Keep listing only when availableFrom is known and <= move-in.
 *
 * @param {string|null|undefined} availableFrom
 * @param {Date} moveIn
 * @returns {boolean}
 */
function availableByMoveIn(availableFrom, moveIn) {
  const yyyy = moveIn.getFullYear();
  const mm = String(moveIn.getMonth() + 1).padStart(2, '0');
  const dd = String(moveIn.getDate()).padStart(2, '0');
  const fit = unitFitsMoveIn(availableFrom, `${yyyy}-${mm}-${dd}`);
  return fit.known && fit.fits === true;
}

/**
 * @param {string} text
 * @returns {number|undefined}
 */
export function extractDaysToCheckin(text) {
  // Unit SKUs (7.1) are not stripped here — two-part dotted tokens are simply
  // not accepted as dates (year required for dots; / or - for day/month only).
  const t = String(text || '').replace(/\bunit\s+\d+(?:[./-]\d+[a-zA-Z]?)*/gi, ' ');
  // Same urgency bucket: today / now / asap → 0 days (planning=urgent).
  // Unicode boundaries: JS \\b is ASCII-only and misses Cyrillic «сегодня/завтра».
  if (
    /(?:^|[^\p{L}\p{N}])(?:today|сегодня|сейчас|immediately|немедленн\p{L}*|asap|urgent|as soon as)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    return 0;
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:day\s+after\s+tomorrow|послезавтра)(?=[^\p{L}\p{N}]|$)/iu.test(t)
  ) {
    return 2;
  }
  if (/(?:^|[^\p{L}\p{N}])(?:tomorrow|завтр\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(t)) return 1;
  if (
    /(?:^|[^\p{L}\p{N}])(?:next\s+week|следующ\p{L}*\s+недел\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(t)
  ) {
    return 7;
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:this\s+weekend|на\s+выходн\p{L}*|в\s+выходн\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    const now = new Date();
    const day = now.getDay();
    const toSat = (6 - day + 7) % 7 || 7;
    return toSat;
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:end\s+of\s+(?:the\s+)?month|конец\s+месяца|к\s+концу\s+месяца)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.max(0, Math.round((end.getTime() - today.getTime()) / 86400000));
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:beginning\s+of\s+next\s+month|start\s+of\s+next\s+month|начало\s+следующ\p{L}*\s+месяц\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.max(0, Math.round((next.getTime() - today.getTime()) / 86400000));
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:in\s+a\s+couple\s+of\s+days|a\s+couple\s+of\s+days|через\s+пару\s+дн\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    return 2;
  }
  if (
    /(?:^|[^\p{L}\p{N}])(?:in\s+a\s+few\s+days|a\s+few\s+days|через\s+несколько\s+дн\p{L}*)(?=[^\p{L}\p{N}]|$)/iu.test(
      t,
    )
  ) {
    return 3;
  }

  // Bare "N days/weeks" is often stay length ("30 days rent") — only treat as
  // move-in offset when not clearly a rental duration.
  const daysMatch = t.match(
    /(\d+)\s*(?:day|days|дн(?:я|ей|ень)?|сутки|суток)(?=[^\p{L}\p{N}]|$)(?!\s*(?:rent|stay|lease|rental|аренд|прожив|найм))/iu,
  );
  if (
    daysMatch
    && !/(?:^|[^\p{L}\p{N}])(?:for|на)(?=[^\p{L}\p{N}]|$)\s*\d+\s*(?:day|days|дн)/iu.test(t)
  ) {
    return Number.parseInt(daysMatch[1], 10);
  }

  const weeksMatch = t.match(
    /(\d+)\s*(?:week|weeks|недел\p{L}*)(?=[^\p{L}\p{N}]|$)(?!\s*(?:rent|stay|lease|rental|аренд|прожив))/iu,
  );
  if (
    weeksMatch
    && !/(?:^|[^\p{L}\p{N}])(?:for|на)(?=[^\p{L}\p{N}]|$)\s*\d+\s*(?:week|weeks|недел)/iu.test(t)
  ) {
    return Number.parseInt(weeksMatch[1], 10) * 7;
  }

  const monthsMatch = t.match(
    /(\d+)\s*(?:month|months|мес(?:яц|яца|яцев)?)\s*(?:до\s*заезд|before\s*check|до\s*переезд)?/i,
  );
  if (monthsMatch && /заезд|check[\s-]?in|переезд|заселен/i.test(t)) {
    return Number.parseInt(monthsMatch[1], 10) * 30;
  }

  const throughMatch = t.match(
    /через\s+(\d+(?:[.,]\d+)?)\s*(?:день|дня|дней|недел|неделю|недели|месяц)/i,
  );
  if (throughMatch) {
    const n = Number.parseFloat(throughMatch[1].replace(',', '.'));
    if (/недел/i.test(throughMatch[0])) return Math.round(n * 7);
    if (/месяц/i.test(throughMatch[0])) return Math.round(n * 30);
    return Math.round(n);
  }

  // "in about 1.5 months" / "in 2 months" — timing, not stay length.
  const inMatch = t.match(
    /\bin\s+(?:about|approximately|approx\.?|roughly|~|примерно|около)?\s*(\d+(?:[.,]\d+)?)\s*(days?|weeks?|months?)\b/i,
  );
  if (inMatch) {
    const n = Number.parseFloat(inMatch[1].replace(',', '.'));
    const unit = inMatch[2].toLowerCase();
    if (unit.startsWith('week')) return Math.round(n * 7);
    if (unit.startsWith('month')) return Math.round(n * 30);
    return Math.round(n);
  }

  const aboutMonths = t.match(
    /(?:about|approximately|approx\.?|roughly|~|примерно|около)\s+(\d+(?:[.,]\d+)?)\s*(?:months?|мес(?:яц|яца|яцев)?)\b/i,
  );
  if (aboutMonths) {
    return Math.round(Number.parseFloat(aboutMonths[1].replace(',', '.')) * 30);
  }

  const rangeDayMonth = t.match(
    new RegExp(
      `(?:с|from)?\\s*(\\d{1,2})\\s*[-–—]\\s*(\\d{1,2})\\s*(?:(${MONTH_RU_RE})[а-яё]*|(${MONTH_EN_RE})\\b)`,
      'i',
    ),
  );
  if (rangeDayMonth) {
    const idx = monthIndexFromName(rangeDayMonth[3] || rangeDayMonth[4]);
    if (idx >= 0) return daysUntilDate(Number.parseInt(rangeDayMonth[1], 10), idx);
  }

  /** @type {Array<{ re: RegExp, dayIdx: number, monIdx: number|number[] }>} */
  const singleDayMonthPatterns = [
    {
      re: new RegExp(
        `(?:с|from|заезд|check[\\s-]?in|переезд)\\s*(?:с|from)?\\s*(\\d{1,2})\\s*(?:(${MONTH_RU_RE})[а-яё]*|(${MONTH_EN_RE})\\b)`,
        'i',
      ),
      dayIdx: 1,
      monIdx: [2, 3],
    },
    // bare: 15 декабря / 15 December (no \\b before Cyrillic)
    {
      re: new RegExp(
        `(?:^|[^0-9A-Za-zА-Яа-яЁё])(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:(${MONTH_RU_RE})[а-яё]*|(${MONTH_EN_RE})\\b)`,
        'i',
      ),
      dayIdx: 1,
      monIdx: [2, 3],
    },
    // month-first: January 1st / January 1 / декабрь 22
    {
      re: new RegExp(
        `(?:(${MONTH_EN_RE})\\b|(${MONTH_RU_RE})[а-яё]*)\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`,
        'i',
      ),
      dayIdx: 3,
      monIdx: [1, 2],
    },
    // dashed EN month: 22-Dec / From 22-Dec
    {
      re: new RegExp(`(\\d{1,2})[-/ ]?(${MONTH_EN_RE})\\b`, 'i'),
      dayIdx: 1,
      monIdx: 2,
    },
    // glued EN month+day: Jan1 / Dec22 / january1st
    {
      re: new RegExp(`\\b(${MONTH_EN_RE})(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i'),
      dayIdx: 2,
      monIdx: 1,
    },
    // "1st of January" / "15 of December"
    {
      re: new RegExp(
        `(\\d{1,2})(?:st|nd|rd|th)?\\s+of\\s+(?:(${MONTH_EN_RE})\\b|(${MONTH_RU_RE})[а-яё]*)`,
        'i',
      ),
      dayIdx: 1,
      monIdx: [2, 3],
    },
  ];
  for (const { re, dayIdx, monIdx } of singleDayMonthPatterns) {
    const m = t.match(re);
    if (!m) continue;
    const day = Number.parseInt(m[dayIdx], 10);
    const monRaw = Array.isArray(monIdx) ? m[monIdx[0]] || m[monIdx[1]] : m[monIdx];
    const idx = monthIndexFromName(monRaw);
    if (idx >= 0 && day >= 1 && day <= 31) return daysUntilDate(day, idx);
  }

  // Mid-month: mid-December / середина декабря → 15th
  const midMonth = t.match(
    new RegExp(
      `(?:mid[-\\s]?|middle\\s+of\\s+|середин[аеы]\\s+)(?:(${MONTH_EN_RE})\\b|(${MONTH_RU_RE})[а-яё]*)`,
      'i',
    ),
  );
  if (midMonth) {
    const idx = monthIndexFromName(midMonth[1] || midMonth[2]);
    if (idx >= 0) return daysUntilDate(15, idx);
  }

  const dateWithYear = t.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/);
  if (dateWithYear) {
    let year = Number.parseInt(dateWithYear[3], 10);
    if (year < 100) year += 2000;
    return daysUntilDate(
      Number.parseInt(dateWithYear[1], 10),
      Number.parseInt(dateWithYear[2], 10) - 1,
      year,
    );
  }

  // Two-part numeric dates with / or - (unpadded ok).
  // Skip period ranges like "2-3 month" / "1-2 weeks".
  const dateNoYear = t.match(
    /(\d{1,2})[/-](\d{1,2})(?![./-\d])(?!\s*(?:months?|мес|weeks?|days?|дн|years?|год))/i,
  );
  if (dateNoYear) {
    const day = Number.parseInt(dateNoYear[1], 10);
    const month = Number.parseInt(dateNoYear[2], 10) - 1;
    if (day >= 1 && day <= 31 && month >= 0 && month <= 11) {
      return daysUntilDate(day, month);
    }
  }

  // Dotted DD.MM without year: require zero-padded month (06.01, 15.12)
  // so unit SKUs like 7.1 / 107.1 / 469.1 stay untouched.
  const dottedDayMonth = t.match(/(\d{1,2})\.(\d{2})(?!\d)/);
  if (dottedDayMonth) {
    const day = Number.parseInt(dottedDayMonth[1], 10);
    const month = Number.parseInt(dottedDayMonth[2], 10) - 1;
    if (day >= 1 && day <= 31 && month >= 0 && month <= 11) {
      return daysUntilDate(day, month);
    }
  }

  // Month-only: "in January" / "в январе" → 1st of that month.
  // Avoid \\b before Cyrillic — JS \\b is ASCII-only without the /u flag.
  const monthOnly = t.match(
    new RegExp(
      `(?:\\bin\\s+|\\bduring\\s+|(?:^|[^\\p{L}\\p{N}_])в\\s+)(?:(${MONTH_RU_RE})[а-яё]*|(${MONTH_EN_RE})\\b)`,
      'iu',
    ),
  );
  if (monthOnly) {
    const idx = monthIndexFromName(monthOnly[1] || monthOnly[2]);
    if (idx >= 0) return daysUntilDate(1, idx);
  }

  if (/\b(friday|пятниц)/i.test(t)) {
    const now = new Date();
    const day = now.getDay();
    const delta = (5 - day + 7) % 7 || 7;
    return delta;
  }

  return undefined;
}

/**
 * Whole months between two calendar dates (end after start; year-roll if needed).
 *
 * @param {Date|null} start
 * @param {Date|null} end
 * @returns {number|undefined}
 */
function monthsBetweenStay(start, end) {
  if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return undefined;
  }
  let e = end;
  if (e.getTime() <= start.getTime()) {
    e = new Date(e.getFullYear() + 1, e.getMonth(), e.getDate());
  }
  const days = Math.round((e.getTime() - start.getTime()) / 86400000);
  if (days < 20) return undefined;
  const months = Math.max(1, Math.round(days / 30.437));
  return months > 24 ? undefined : months;
}

/**
 * Stay window from→to (mid Feb–mid June, Feb to June, 15 Feb–15 Jun).
 * Explicit «N months» wins for period; start feeds move-in when no other date.
 *
 * @param {string} text
 * @returns {{ period: number, startDay: number, startMonth: number }|undefined}
 */
export function extractStayWindow(text) {
  const t = String(text || '');
  if (!t.trim()) return undefined;
  const mid = '(?:mid[-\\s]?|middle\\s+of\\s+|середин[аеы]\\s+)';
  const mon = `(?:(${MONTH_EN_RE})\\b|(${MONTH_RU_RE})[а-яё]*)`;
  const sep = '(?:\\s*[-–—]\\s*|\\s+(?:to|till|until|through|по|до)\\s+)';

  let m = t.match(
    new RegExp(
      `(?:(?:from|с)\\s+)?(${mid})?${mon}${sep}(${mid})?${mon}`,
      'iu',
    ),
  );
  if (m) {
    const startMon = monthIndexFromName(m[2] || m[3]);
    const endMon = monthIndexFromName(m[5] || m[6]);
    if (startMon >= 0 && endMon >= 0 && startMon !== endMon) {
      const startDay = m[1] ? 15 : 1;
      const endDay = m[4] ? 15 : 1;
      const months = monthsBetweenStay(
        calendarDate(startDay, startMon),
        calendarDate(endDay, endMon),
      );
      if (months != null) return { period: months, startDay, startMonth: startMon };
    }
  }

  m = t.match(
    new RegExp(
      `(\\d{1,2})(?:st|nd|rd|th)?\\s+${mon}${sep}(\\d{1,2})(?:st|nd|rd|th)?\\s+${mon}`,
      'iu',
    ),
  );
  if (m) {
    const startMon = monthIndexFromName(m[2] || m[3]);
    const endMon = monthIndexFromName(m[5] || m[6]);
    const startDay = Number.parseInt(m[1], 10);
    const endDay = Number.parseInt(m[4], 10);
    if (startMon >= 0 && endMon >= 0 && startDay >= 1 && endDay >= 1) {
      const months = monthsBetweenStay(
        calendarDate(startDay, startMon),
        calendarDate(endDay, endMon),
      );
      if (months != null) {
        return { period: months, startDay, startMonth: startMon };
      }
    }
  }

  m = t.match(
    /(?:from|с)\s*(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?\s*(?:to|till|until|по|до|-|–|—)\s*(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?/i,
  );
  if (m) {
    let y1 = m[3] != null ? Number.parseInt(m[3], 10) : undefined;
    let y2 = m[6] != null ? Number.parseInt(m[6], 10) : undefined;
    if (y1 != null && y1 < 100) y1 += 2000;
    if (y2 != null && y2 < 100) y2 += 2000;
    const startDay = Number.parseInt(m[1], 10);
    const startMonth = Number.parseInt(m[2], 10) - 1;
    const months = monthsBetweenStay(
      calendarDate(startDay, startMonth, y1),
      calendarDate(Number.parseInt(m[4], 10), Number.parseInt(m[5], 10) - 1, y2),
    );
    if (months != null) return { period: months, startDay, startMonth };
  }

  return undefined;
}

/**
 * @param {string} text
 * @returns {number|undefined}
 */
export function extractPeriodFromDateRange(text) {
  return extractStayWindow(text)?.period;
}

/**
 * @param {string} text
 * @param {number|null|undefined} [botId] handbook scope
 * @param {number|null|undefined} [portalId] catalog scope
 * @returns {SearchApartmentsArgs}
 */
export function extractSearchArgs(text, botId = null, portalId = null) {
  const t = String(text || '');
  const argsBotId = botId;
  const argsPortalId = portalId;

  /** @type {number[]} */
  const types = [];
  if (/\bensuite(?:\s+room)?\b|ensuit|ансьют|ансуит/i.test(t)) types.push(11);
  if (/\bsingle(?:\s+room)?\b|сингл/i.test(t)) types.push(10);
  if (/\bstudio\b|студи/i.test(t)) types.push(0);
  if (/\b2\s*-?\s*br\b|\b2\s*bedroom\b|2[- ]?комнат|двухкомнат/i.test(t)) types.push(2);
  if (/\b1\s*-?\s*br\b|\b1\s*bedroom\b|1[- ]?комнат|однокомнат/i.test(t)) types.push(1);

  let price;
  if (
    /бюджет\s*не\s*(ограничен|важен|имеет\s*значения)|не\s*ограничен\s*бюджет|unlimited\s*budget|no\s*budget\s*limit|budget\s*(doesn'?t|does\s*not)\s*matter|any\s*budget/i.test(
      t,
    )
  ) {
    price = UNLIMITED_BUDGET;
  } else {
    const kMatch = t.match(/(\d+(?:[.,]\d+)?)\s*k\b/i);
    if (kMatch) {
      const n = Number.parseFloat(kMatch[1].replace(',', '.')) * 1000;
      if (Number.isFinite(n) && n >= 1000) price = Math.round(n);
    }
    if (price == null) {
      const rangeMatch = t.match(
        /(\d{1,2})\s*[-–—]\s*(\d{1,2})\s*([0-9]{3})\b|(\d{3,5})\s*[-–—]\s*(\d{3,5})\b/,
      );
      if (rangeMatch) {
        let hi;
        if (rangeMatch[1] && rangeMatch[3]) {
          hi = Number.parseInt(`${rangeMatch[2]}${rangeMatch[3]}`, 10);
        } else {
          hi = Number.parseInt(rangeMatch[5], 10);
        }
        if (Number.isFinite(hi) && hi >= 1000) price = hi;
      }
    }
    if (price == null) {
      const moneyRe =
        /(?:(?:hkd|aed|hk\$|\$)\s*)?(\d{1,3}(?:[\s,]?\d{3})+|\d{4,6}|\d+)\s*(?:hkd|aed|hk\$|\$|дирхам|дерхам|дирхем|доллар|dollar|бюджет|budget|max|under|до)?/gi;
      let m;
      while ((m = moneyRe.exec(t)) != null) {
        const n = Number.parseInt(m[1].replace(/[\s,]/g, ''), 10);
        if (!Number.isFinite(n) || n < 1000) continue;
        const marked =
          /hkd|aed|hk\$|\$|дирхам|дерхам|дирхем|доллар|dollar|бюджет|budget|max|under|до/i.test(m[0]);
        if (marked || n >= 1000) {
          price = n;
          if (marked) break;
        }
      }
    }
  }

  let period;
  // Avoid "1.5 months" → matching the trailing "5 months".
  const periodMatch = t.match(/(?<![\d.,])(\d+)\s*(?:month|months|мес|месяц)/i);
  if (periodMatch) period = Number.parseInt(periodMatch[1], 10);
  else if (/на\s*месяц|for\s*a?\s*month|1\s*month|one\s*month|a\s*month/i.test(t)) period = 1;
  else if (/(?:two|2)\s*months?|(?:three|3)\s*months?/i.test(t)) {
    period = /\bthree\b|\b3\b/i.test(t) ? 3 : 2;
  }   else if (/год|year|ejari/i.test(t)) period = 12;

  const stayWindow = extractStayWindow(t);
  if (period == null && stayWindow) period = stayWindow.period;

  let guests;
  let family = false;
  let hasChild = false;
  const adultsChild = t.match(
    /(\d+)\s*adults?\s*(?:\+|and|&)?\s*(\d+)\s*(?:children|child|kids?)/i,
  );
  const adultsPlusChild = t.match(
    /(\d+)\s*adults?\s*[+]?\s*(?:and\s+)?(?:a\s+)?(?:child|kid)\b/i,
  );
  if (adultsChild) {
    guests = Number.parseInt(adultsChild[1], 10) + Number.parseInt(adultsChild[2], 10);
    family = true;
    hasChild = true;
  } else if (adultsPlusChild) {
    guests = Number.parseInt(adultsPlusChild[1], 10) + 1;
    family = true;
    hasChild = true;
  } else if (/\b(?:child|children|kids?|семья|с\s+реб[её]н|с\s+детьми)\b/i.test(t)) {
    hasChild = true;
    family = true;
    const adultsOnly = t.match(/(\d+)\s*adults?/i);
    if (adultsOnly) guests = Number.parseInt(adultsOnly[1], 10) + 1;
  } else if (/на\s*двоих|2\s*(человек|чел|people|persons|guests|adults?)|двое|couple|for\s*two/i.test(t)) {
    guests = 2;
  } else {
    const guestsMatch = t.match(/(\d+)\s*(человек|чел|people|persons|guests|adults?)/i);
    if (guestsMatch) guests = Number.parseInt(guestsMatch[1], 10);
  }

  const areaFlexible =
    /б[еэ]?з\s*разниц|без\s*разницы|любой\s*район|район\s*не\s*важен|area\s*(doesn'?t|does\s*not)\s*matter|any\s*area|no\s*area\s*preference/i.test(
      t,
    );

  let daysToCheckin = extractDaysToCheckin(t);
  if (daysToCheckin == null && stayWindow) {
    daysToCheckin = daysUntilDate(stayWindow.startDay, stayWindow.startMonth);
  }
  const area = matchAreasInText(t, argsBotId, argsPortalId);

  return {
    area,
    ...(price != null ? { price } : {}),
    ...(types.length ? { types } : {}),
    ...(period != null ? { period } : {}),
    ...(daysToCheckin != null ? { days_to_checkin: daysToCheckin } : {}),
    ...(guests != null ? { guests } : {}),
    ...(family ? { family: true } : {}),
    ...(hasChild ? { hasChild: true } : {}),
    ...(areaFlexible ? { areaFlexible: true } : {}),
    exclude_ids: [],
  };
}

/**
 * @param {string|null|undefined} label
 * @param {number} fallback
 * @returns {{ period: number, periodMax: number }}
 */
function parsePeriodBounds(label, fallback) {
  const s = String(label || '').trim();
  const range = s.match(/(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)/);
  if (range) {
    return { period: Number(range[1]), periodMax: Number(range[2]) };
  }
  const n = Number.parseFloat(s);
  if (Number.isFinite(n)) return { period: n, periodMax: n };
  return { period: fallback, periodMax: fallback };
}

/**
 * @param {object} item
 * @returns {Array<{period:number, periodMax:number, price:number}>}
 */
export function convertPriceVariants(item) {
  const fallback = item.priceUnit === 'year' ? 12 : 1;
  const raw = item.priceVariants || [];
  const variants = raw
    .map((v) => {
      const bounds = parsePeriodBounds(v.period, fallback);
      return {
        period: bounds.period,
        periodMax: bounds.periodMax,
        price: Number.parseFloat(String(v.price || '').replace(/\s+/g, '')),
      };
    })
    .filter((v) => Number.isFinite(v.price))
    .sort((a, b) => a.period - b.period);
  if (!variants.length && Number.isFinite(item.price)) {
    variants.push({
      period: fallback,
      periodMax: fallback,
      price: item.price,
    });
  }
  return variants;
}

/**
 * Stay months to try for ladder/search. Whole months → itself; 3.5 → [3, 4].
 *
 * @param {number|null|undefined} period
 * @returns {number[]}
 */
export function periodCandidates(period) {
  const p = Number(period);
  if (!Number.isFinite(p) || p <= 0) return [];
  if (p < 1) return [p];
  const rounded = Math.round(p);
  if (Math.abs(p - rounded) < 1e-9) return [rounded];
  const lo = Math.max(1, Math.floor(p));
  const hi = Math.ceil(p);
  return lo === hi ? [lo] : [lo, hi];
}

/**
 * Whether stay length is covered by a ladder band (exact or nearest whole months).
 *
 * @param {Array<{period:number, periodMax?:number, price?:number}>} priceVariants
 * @param {number|null|undefined} period
 * @returns {boolean}
 */
export function periodCoveredByLadder(priceVariants, period) {
  const cands = periodCandidates(period);
  if (!cands.length) return false;
  for (const stay of cands) {
    for (const pv of priceVariants || []) {
      const min = Number(pv.period);
      const max = pv.periodMax != null ? Number(pv.periodMax) : min;
      if (!Number.isFinite(min)) continue;
      if (stay >= min && stay <= (Number.isFinite(max) ? max : min)) return true;
    }
  }
  return false;
}

/**
 * Pick ladder price for a stay length (months). Without period — cheapest rung.
 * Fractional stay (e.g. 3.5) tries nearest whole months (3 then 4).
 *
 * @param {Array<{period:number, periodMax?:number, price:number}>} priceVariants
 * @param {number|null|undefined} period
 * @returns {number|null}
 */
export function getPriceToCheck(priceVariants, period) {
  if (!priceVariants.length) return null;
  if (period) {
    for (const stay of periodCandidates(period)) {
      const ranged = priceVariants.find((pv) => {
        const min = pv.period;
        const max = pv.periodMax != null ? pv.periodMax : pv.period;
        return stay >= min && stay <= max;
      });
      if (ranged) return ranged.price;
    }
    return null;
  }
  return Math.min(...priceVariants.map((item) => item.price));
}

/**
 * @param {SearchApartmentsArgs} args
 * @param {object[]} sourceApartments
 * @returns {{ matches: object[], apartmentsPool: object[], emptyCatalog: boolean }}
 */
function findMatchingApartments(args, sourceApartments) {
  if (!sourceApartments.length) {
    return { matches: [], apartmentsPool: [], emptyCatalog: true };
  }

  const excludeIds = args.exclude_ids ?? [];
  const excludeLinkKeys = new Set(
    (args.exclude_links || []).map((l) => normalizeCatalogLink(l)).filter(Boolean),
  );
  let apartments = sourceApartments
    .map((item) => ({
      ...item,
      apartmentId: Number(item.apartmentId ?? item.uid),
    }))
    .filter((item) => !excludeIds.some((v) => Number(v) === Number(item.apartmentId)))
    .filter((item) => {
      if (!excludeLinkKeys.size) return true;
      const key = normalizeCatalogLink(item.link);
      return !key || !excludeLinkKeys.has(key);
    });

  const moveIn = parseIsoDate(args.move_in_date);
  if (moveIn) {
    apartments = apartments.filter((item) => availableByMoveIn(item.availableFrom, moveIn));
  }

  const areas = (args.area ?? []).filter(Boolean);
  const types = (args.types ?? []).map((item) => typeToLabel(item)).filter(Boolean);
  const price = args.price ?? 0;
  const period = args.period;

  const downgradedType = (() => {
    const result = Math.min(...(args.types || [])) - 1;
    if (!Number.isFinite(result) || result < 0) return [];
    const label = typeToLabel(result);
    return label ? [label] : [];
  })();

  /**
   * @param {object} item
   */
  const checkArea = (item) =>
    !areas.length ||
    areas.some((v) => String(item.area || '').toLowerCase() === String(v).toLowerCase());

  /**
   * @param {object} item
   * @param {string[]} typeLabels
   */
  const checkType = (item, typeLabels) => {
    if (!typeLabels.length) return true;
    const itemType = String(item.type || '').toLowerCase();
    return typeLabels.some((v) => String(v).toLowerCase() === itemType);
  };

  /**
   * @param {object} item
   * @param {number} maxPrice
   */
  const checkPrice = (item, maxPrice) => {
    if (!maxPrice) return true;
    const priceVariants = convertPriceVariants(item);
    const priceToCheck = getPriceToCheck(priceVariants, period);
    return Boolean(priceToCheck) && priceToCheck <= maxPrice;
  };

  /** @type {object[]} */
  const result = [];

  /**
   * @param {object[]} list
   * @param {number} maxPrice
   * @param {string[]} typeLabels
   * @param {string} [comment]
   */
  const find = (list, maxPrice, typeLabels, comment) => {
    for (const item of list) {
      if (!checkArea(item)) continue;
      if (!checkType(item, typeLabels)) continue;
      if (!checkPrice(item, maxPrice)) continue;
      result.push(comment ? { ...item, comment } : item);
      apartments = apartments.filter((v) => v !== item);
      if (result.length === MAX_RESULT_SIZE) break;
    }
  };

  /**
   * @param {number} maxPrice
   * @param {string[]} typeLabels
   * @param {string} [comment]
   */
  const findPerPriceAndTypes = (maxPrice, typeLabels, comment) => {
    find(
      apartments.filter((v) => v.rentType === PREFER_RENT_TYPE && v.category === PREFER_CATEGORY),
      maxPrice,
      typeLabels,
      comment,
    );
    if (result.length < MAX_RESULT_SIZE) {
      find(
        apartments.filter((v) => v.rentType === PREFER_RENT_TYPE || v.category === PREFER_CATEGORY),
        maxPrice,
        typeLabels,
        comment,
      );
    }
    if (result.length < MAX_RESULT_SIZE) {
      find(apartments, maxPrice, typeLabels, comment);
    }
  };

  findPerPriceAndTypes(price, types);
  if (!result.length) {
    const increasedPrice = price * PRICE_FLEX;
    if (increasedPrice) {
      findPerPriceAndTypes(
        increasedPrice,
        types,
        'Цена повыше, потому что за запрашиваемую цену вариантов нет.',
      );
    }
    if (result.length < MAX_RESULT_SIZE && downgradedType.length) {
      findPerPriceAndTypes(
        price,
        downgradedType,
        'Количество комнат меньше, потому что других вариантов нет.',
      );
    }
    if (!result.length && increasedPrice && downgradedType.length) {
      findPerPriceAndTypes(
        increasedPrice,
        downgradedType,
        'Цена повыше и количество комнат меньше, потому что за запрашиваемую цену вариантов нет.',
      );
    }
  }

  return {
    matches: result,
    apartmentsPool: apartments,
    emptyCatalog: false,
    checkArea,
    checkType,
    checkPrice,
    types,
    period,
  };
}

/**
 * @param {SearchApartmentsArgs} args
 * @param {object[]} [sourceApartments]
 * @returns {{ apartments?: object[], error?: string, agentInstruction?: string }}
 */
export function searchApartments(args, sourceApartments) {
  if (!Array.isArray(sourceApartments)) {
    return { error: 'not_found', emptyCatalog: true, agentInstruction: 'Catalog source missing (portalId).' };
  }
  const found = findMatchingApartments(args, sourceApartments);
  if (found.emptyCatalog) {
    return {
      error: 'not_found',
      emptyCatalog: true,
      agentInstruction: 'каталог пустой, переведи на оператора',
    };
  }

  if (!found.matches.length) {
    const pricesToCheck = found.apartmentsPool
      .filter(
        (item) =>
          found.checkArea(item) &&
          found.checkType(item, found.types) &&
          found.checkPrice(item, 0),
      )
      .map((item) => getPriceToCheck(convertPriceVariants(item), found.period))
      .filter((v) => Number.isFinite(v));
    const minPrice = pricesToCheck.length ? Math.min(...pricesToCheck) : null;
    if (!minPrice) {
      return {
        error: 'not_found',
        agentInstruction:
          'No matches. Do NOT hand off yet. Ask ONE flex question only (budget OR area OR type OR move-in), wait for the answer, then call search_apartments again. Hand off only after that second search still fails.',
      };
    }
    return {
      error: 'not_found',
      agentInstruction:
        `Matches only from ${minPrice}. Do NOT hand off yet. Ask ONE question: can they raise budget toward ${minPrice} (or flex area/type/date)? Then search_apartments again. Hand off only after the retry still fails.`,
    };
  }

  return {
    apartments: found.matches.map((item) => {
      const variants = convertPriceVariants(item);
      const stay = found.period != null && Number(found.period) > 0 ? Number(found.period) : null;
      const priceForPeriod = stay != null ? getPriceToCheck(variants, stay) : null;
      const apartment = {
        apartmentId: item.apartmentId,
        link: item.link,
        area: item.area,
        type: item.type,
        title: item.title,
        price: priceForPeriod != null ? priceForPeriod : item.price,
        period: stay,
        priceUnit: item.priceUnit,
        priceVariants: item.priceVariants,
        availableFrom: item.availableFrom || '',
      };
      if (priceForPeriod != null) apartment.priceForPeriod = priceForPeriod;
      if (item.comment) apartment.comment = item.comment;
      return { apartment };
    }),
  };
}

/**
 * Early budget classification for target|supertarget|out_of_budget.
 * Call only when days_to_checkin <= 60 and budget was stated, before showing options.
 *
 * @param {SearchApartmentsArgs & { price: number }} args
 * @param {object[]} [sourceApartments]
 * @returns {{ category?: string, hasMatch?: boolean, agentInstruction: string, error?: string }}
 */
export function classifyBudgetTarget(args, sourceApartments) {
  const price = args.price ?? 0;
  const days = args.days_to_checkin;

  // Gate: only with stated budget and move-in within CLASSIFY_MAX_DAYS.
  if (!(price > 0) || days == null || days > CLASSIFY_MAX_DAYS) {
    return {
      agentInstruction: 'Продолжай сценарий в соответствии с инструкциями',
    };
  }

  if (!Array.isArray(sourceApartments) || !sourceApartments.length) {
    return {
      error: 'not_found',
      agentInstruction: 'каталог пустой, переведи на оператора',
    };
  }

  // Absolute catalog floor (no PRICE_FLEX): below min → out_of_budget even if today/tomorrow.
  const typeLabels = (args.types ?? []).map((item) => typeToLabel(item)).filter(Boolean);
  const floorPrices = sourceApartments
    .filter((item) => {
      if (!typeLabels.length) return true;
      const itemType = String(item.type || '').toLowerCase();
      return typeLabels.some((v) => String(v).toLowerCase() === itemType);
    })
    .map((item) => getPriceToCheck(convertPriceVariants(item), args.period))
    .filter((n) => Number.isFinite(n) && n > 0);
  const catalogMin = floorPrices.length ? Math.min(...floorPrices) : null;
  if (catalogMin != null && price < catalogMin) {
    return {
      category: 'out_of_budget',
      hasMatch: false,
      min_price: catalogMin,
      agentInstruction:
        `*ВЫЗОВИ* qualify_lead(out_of_budget). Budget ${price} < catalog min ${catalogMin}. Follow out_of_budget steps (flex date/area/type); do not quote room prices; do not leave quietly.`,
    };
  }

  const found = findMatchingApartments(args, sourceApartments);
  const period = Number(args.period);
  if (!(period >= 1)) {
    return {
      hasMatch: found.matches.length > 0,
      days_to_checkin: days,
      min_price: catalogMin ?? undefined,
      agentInstruction:
        'Stay length (≥30 days) still missing — do not qualify target/supertarget yet. Ask period (and any other missing slot), then classify/qualify again. If stay < 30 days use short_term instead.',
    };
  }
  // Today/tomorrow + budget at/above catalog floor → always supertarget (even if no exact match yet).
  if (days <= 1) {
    return {
      category: 'supertarget',
      hasMatch: found.matches.length > 0,
      days_to_checkin: days,
      min_price: catalogMin ?? undefined,
      agentInstruction:
        '*ВЫЗОВИ* qualify_lead(supertarget): move-in today/tomorrow and budget meets catalog minimum. Continue search/offer; do not use out_of_budget.',
    };
  }

  if (!found.matches.length) {
    return {
      hasMatch: false,
      agentInstruction:
        'No match for current filters — not automatically out_of_budget. Ask ONE flex (area OR type OR move-in OR budget), then search_apartments. qualify_lead(out_of_budget) only when budget is below catalog min.',
    };
  }

  const category = days <= SUPER_TARGET_DAYS ? 'supertarget' : 'target';
  return {
    category,
    hasMatch: true,
    days_to_checkin: days,
    agentInstruction:
      '*ВЫЗОВИ* qualify_lead с категорией target|supertarget в зависимости от срока заезда и затем продолжай сценарий в соответствии с инструкциями.',
  };
}

