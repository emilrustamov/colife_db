import { query, getPool } from './db.js';

/**
 * @typedef {object} OlBotRow
 * @property {number} id
 * @property {number} portal_id
 * @property {string} slug
 * @property {string} name
 * @property {string} bitrix_bot_id
 * @property {string|null} openline_id
 * @property {boolean} enabled
 * @property {boolean} crm_enabled
 */

/**
 * Load OL bots from DB.
 *
 * @param {{ enabledOnly?: boolean }} [opts]
 * @returns {Promise<OlBotRow[]>}
 */
export async function loadBots(opts = {}) {
  const enabledOnly = Boolean(opts.enabledOnly);
  if (!getPool()) {
    console.error('loadBots: DB pool unavailable');
    return [];
  }
  try {
    const rows = await query(
      `SELECT id, portal_id, slug, name, bitrix_bot_id, openline_id, enabled, crm_enabled
       FROM ol_bot_bots
       ${enabledOnly ? 'WHERE enabled = 1' : ''}
       ORDER BY id ASC`,
    );
    if (!Array.isArray(rows) || !rows.length) {
      console.error('loadBots: ol_bot_bots is empty');
      return [];
    }
    return rows.map(normalizeBot);
  } catch (err) {
    console.error('loadBots failed', err?.message || err);
    throw err;
  }
}

/**
 * @param {string} slug
 * @returns {Promise<OlBotRow|null>}
 */
export async function findBotBySlug(slug) {
  const bots = await loadBots({ enabledOnly: false });
  return bots.find((bot) => bot.slug === String(slug || '')) || null;
}

/**
 * @param {object} row
 * @returns {OlBotRow}
 */
function normalizeBot(row) {
  return {
    id: Number(row.id) || 0,
    portal_id: Number(row.portal_id) || 0,
    slug: String(row.slug || ''),
    name: String(row.name || row.slug || ''),
    bitrix_bot_id: String(row.bitrix_bot_id || ''),
    openline_id: row.openline_id != null && String(row.openline_id) !== ''
      ? String(row.openline_id)
      : null,
    enabled: Boolean(Number(row.enabled)),
    crm_enabled: Boolean(Number(row.crm_enabled)),
  };
}
