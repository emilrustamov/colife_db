import { loadTemplate } from './templates.js';

/**
 * Parse skill:client_notices body into { key: { ru, en } }.
 *
 * Format:
 * ## greeting
 * ### ru
 * …
 * ### en
 * …
 *
 * @param {string} body
 * @returns {Record<string, { ru?: string, en?: string }>}
 */
export function parseClientNotices(body) {
  /** @type {Record<string, { ru?: string, en?: string }>} */
  const map = Object.create(null);
  let key = null;
  let lang = null;
  /** @type {string[]} */
  let buf = [];

  const flush = () => {
    if (!key || !lang) {
      buf = [];
      return;
    }
    if (!map[key]) map[key] = {};
    map[key][lang] = buf.join('\n').trim();
    buf = [];
  };

  for (const line of String(body || '').split(/\r?\n/)) {
    const mKey = /^##\s+([a-z0-9_]+)\s*$/i.exec(line);
    if (mKey) {
      flush();
      key = mKey[1].toLowerCase();
      lang = null;
      continue;
    }
    const mLang = /^###\s+(ru|en)\s*$/i.exec(line);
    if (mLang) {
      flush();
      lang = mLang[1].toLowerCase();
      continue;
    }
    if (key && lang) buf.push(line);
  }
  flush();
  return map;
}

/**
 * @param {Record<string, { ru?: string, en?: string }>} map
 * @param {string} key
 * @param {string|null|undefined} lang
 * @param {Record<string, string|number|null|undefined>} [vars]
 * @returns {string}
 */
export function renderClientNotice(map, key, lang, vars = {}) {
  const L = lang === 'ru' ? 'ru' : 'en';
  const text = map?.[key]?.[L];
  if (!text) {
    throw new Error(`client_notices missing section ${key}/${L}`);
  }
  return text.replace(/\{([a-z0-9_]+)\}/gi, (_, name) => {
    const v = vars[name];
    return v == null ? '' : String(v);
  });
}

/**
 * Load and render one client notice from admin skill:client_notices.
 *
 * @param {{ botId?: number|null, postponedFromDate?: string }} opts
 * @param {string} key
 * @param {string|null|undefined} lang
 * @param {Record<string, string|number|null|undefined>} [vars]
 * @returns {Promise<string>}
 */
export async function loadClientNotice(opts, key, lang, vars = {}) {
  const body = await loadTemplate('skill:client_notices', 'instruction', opts);
  if (!String(body || '').trim()) {
    throw new Error(`client_notices template empty botId=${opts?.botId ?? 'null'}`);
  }
  return renderClientNotice(parseClientNotices(body), key, lang, vars);
}
