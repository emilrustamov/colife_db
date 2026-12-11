import { getPool, query } from './db.js';

/** @type {Map<string, { value: string, at: number }>} */
const settingCache = new Map();

/**
 * @param {number|null|undefined} botId
 * @param {string} key
 * @returns {string}
 */
function cacheKey(botId, key) {
  return `${Number(botId) || 0}:${key}`;
}

/**
 * Invalidate cached settings (all bots or one bot).
 *
 * @param {number|null|undefined} [botId]
 */
export function clearBotSettingsCache(botId = null) {
  if (botId == null) {
    settingCache.clear();
    return;
  }
  const prefix = `${Number(botId)}:`;
  for (const key of [...settingCache.keys()]) {
    if (key.startsWith(prefix)) settingCache.delete(key);
  }
}

/**
 * Read ol_bot_settings value for a bot.
 *
 * @param {number|null|undefined} botId
 * @param {string} key
 * @param {string} [fallback]
 * @returns {Promise<string>}
 */
export async function getBotSetting(botId = null, key, fallback = '') {
  const id = botId != null ? Number(botId) : 0;
  const ck = cacheKey(id, key);
  const cached = settingCache.get(ck);
  if (cached && Date.now() - cached.at < 5000) {
    return cached.value;
  }
  if (id && getPool()) {
    try {
      const rows = await query(
        'SELECT `value` FROM ol_bot_settings WHERE bot_id = :bot_id AND `key` = :key LIMIT 1',
        { bot_id: id, key },
      );
      const value = String(rows?.[0]?.value || '').trim();
      if (value) {
        settingCache.set(ck, { value, at: Date.now() });
        return value;
      }
    } catch (err) {
      console.error('getBotSetting failed', { botId: id, key, error: err?.message || err });
      throw err;
    }
  }
  const last = String(fallback || '').trim();
  settingCache.set(ck, { value: last, at: Date.now() });
  return last;
}

/**
 * Read JSON setting for a bot.
 *
 * @param {number|null|undefined} botId
 * @param {string} key
 * @param {object|Array|null} [fallback]
 * @returns {Promise<object|Array|null>}
 */
export async function getBotSettingJson(botId = null, key, fallback = null) {
  const raw = await getBotSetting(botId, key, '');
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.error('getBotSettingJson parse failed', { botId, key, error: err?.message || err });
    throw err;
  }
}

/**
 * Active AI model from ol_bot_settings for a bot.
 *
 * @param {number|null|undefined} botId
 * @param {string} [fallback]
 * @returns {Promise<string>}
 */
export async function getAiModel(botId = null, fallback = 'bitrix/bitrixgpt-5.5-thinking') {
  const value = await getBotSetting(botId, 'ai_model', '');
  if (value) return value;
  const fromEnv = String(process.env.AI_MODEL || '').trim();
  if (fromEnv) return fromEnv;
  return fallback;
}
