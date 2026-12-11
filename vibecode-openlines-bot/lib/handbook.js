import { loadApartments } from './catalog.js';
import { getBotSettingJson } from './settings.js';

/** @type {Map<string, object>} */
const crmCache = new Map();
/** @type {Map<string, { aliases: Record<string, string>, names: string[] }>} */
const areasCache = new Map();

/**
 * @param {Record<string, string|string[]>|undefined} raw
 * @returns {Record<string, string>}
 */
function normalizeAliases(raw) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, val] of Object.entries(raw || {})) {
    if (Array.isArray(val)) {
      const canonical = String(val[0] || key).trim();
      if (!canonical) continue;
      out[String(key).toLowerCase()] = canonical;
      for (const item of val) {
        const label = String(item || '').trim();
        if (label) out[label.toLowerCase()] = canonical;
      }
      continue;
    }
    const label = String(val || '').trim();
    if (label) out[String(key).toLowerCase()] = label;
  }
  return out;
}

/**
 * @param {object} raw
 * @returns {{ aliases: Record<string, string>, names: string[] }}
 */
function normalizeAreasBook(raw) {
  return {
    aliases: normalizeAliases(raw?.aliases),
    names: Array.isArray(raw?.names) ? raw.names.map(String) : [],
  };
}

/**
 * Warm CRM/areas handbooks for a bot from ol_bot_settings.
 *
 * @param {number|null|undefined} botId
 * @returns {Promise<void>}
 */
export async function warmBotHandbooks(botId = null) {
  const id = Number(botId) || 0;

  const crm = await getBotSettingJson(id || null, 'handbook_crm', null);
  if (!crm || typeof crm !== 'object') {
    throw new Error(`CRM handbook missing in settings for bot_id=${id}`);
  }
  crmCache.set(String(id), crm);

  const areasRaw = await getBotSettingJson(id || null, 'handbook_areas', null);
  if (!areasRaw || typeof areasRaw !== 'object') {
    throw new Error(`Areas handbook missing in settings for bot_id=${id}`);
  }
  areasCache.set(String(id), normalizeAreasBook(areasRaw));
}

/**
 * @param {number|null|undefined} botId
 * @returns {object}
 */
export function loadCrmHandbook(botId = null) {
  const id = Number(botId) || 0;
  const hit = crmCache.get(String(id)) || crmCache.get('0');
  if (!hit) {
    throw new Error(`CRM handbook not warmed for bot_id=${id}`);
  }
  return hit;
}

/**
 * @param {number|null|undefined} botId
 * @returns {{ aliases: Record<string, string>, names: string[] }}
 */
export function loadAreasHandbook(botId = null) {
  const id = Number(botId) || 0;
  const hit = areasCache.get(String(id)) || areasCache.get('0');
  if (!hit) {
    throw new Error(`Areas handbook not warmed for bot_id=${id}`);
  }
  return hit;
}

/**
 * @param {number|null|undefined} botId handbook scope
 * @param {number|null|undefined} [portalId] catalog scope
 * @returns {{ names: string[], aliases: Record<string, string> }}
 */
export function areaDirectory(botId = null, portalId = null) {
  const areasBook = loadAreasHandbook(botId);
  const aliases = { ...(areasBook.aliases || {}) };
  /** @type {Set<string>} */
  const names = new Set((areasBook.names || []).map(String));
  for (const item of loadApartments(portalId)) {
    const area = String(item.area || '').trim();
    if (area) names.add(area);
  }
  for (const key of Object.keys(aliases)) names.add(key);
  for (const val of Object.values(aliases)) names.add(val);
  return { names: [...names], aliases };
}

/**
 * @param {string} text
 * @param {number|null|undefined} [botId] handbook scope
 * @param {number|null|undefined} [portalId] catalog scope
 * @returns {string[]}
 */
export function matchAreasInText(text, botId = null, portalId = null) {
  const lower = String(text || '').toLowerCase();
  const { names, aliases } = areaDirectory(botId, portalId);
  /** @type {Array<{ needle: string, out: string }>} */
  const needles = [];
  for (const name of names) {
    const key = String(name).toLowerCase();
    needles.push({ needle: key, out: aliases[key] || name });
  }
  needles.sort((a, b) => b.needle.length - a.needle.length);

  /** @type {string[]} */
  const area = [];
  for (const { needle, out } of needles) {
    if (!needle || !lower.includes(needle)) continue;
    if (!area.some((row) => row.toLowerCase() === String(out).toLowerCase())) {
      area.push(out);
    }
  }
  return area;
}

/**
 * Seed handbook caches (tests / explicit warm without DB).
 *
 * @param {number|null|undefined} botId
 * @param {{ crm?: object, areas?: object }} books
 */
export function seedHandbooks(botId, books = {}) {
  const id = String(Number(botId) || 0);
  if (books.crm && typeof books.crm === 'object') {
    crmCache.set(id, books.crm);
  }
  if (books.areas && typeof books.areas === 'object') {
    areasCache.set(id, normalizeAreasBook(books.areas));
  }
}

/**
 * Clear in-memory handbook caches.
 */
export function clearHandbookCache() {
  crmCache.clear();
  areasCache.clear();
}
