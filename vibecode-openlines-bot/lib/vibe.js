const BASE = process.env.VIBE_API_BASE || 'https://vibecode.bitrix24.com/v1';

/**
 * @param {string} apiKey
 * @param {string} path
 * @param {object} [options]
 * @returns {Promise<any>}
 */
export async function vibeFetch(apiKey, path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      'X-Api-Key': apiKey,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    const err = new Error(body?.error?.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = body?.error?.code;
    err.body = body;
    throw err;
  }
  return body;
}

/**
 * @param {string} apiKey
 * @param {number|string} botId
 * @param {object} [query]
 */
export async function getEvents(apiKey, botId, query = {}) {
  const qs = new URLSearchParams();
  if (query.offset != null) qs.set('offset', String(query.offset));
  if (query.limit != null) qs.set('limit', String(query.limit));
  const suffix = qs.toString() ? `?${qs}` : '';
  return vibeFetch(apiKey, `/bots/${botId}/events${suffix}`);
}

/** @type {{ sendMessage?: Function, handoffToOperator?: Function }|null} */
let testHooks = null;

/**
 * @param {{ sendMessage?: Function, handoffToOperator?: Function }|null} hooks
 */
export function setVibeTestHooks(hooks) {
  testHooks = hooks;
}

/**
 * @param {string} apiKey
 * @param {number|string} botId
 * @param {string} dialogId
 * @param {object} fields
 */
export async function sendMessage(apiKey, botId, dialogId, fields) {
  if (testHooks?.sendMessage) {
    return testHooks.sendMessage(apiKey, botId, dialogId, fields);
  }
  return vibeFetch(apiKey, `/bots/${botId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ dialogId, fields }),
  });
}

/**
 * @param {string} apiKey
 * @param {number|string} botId
 * @param {number|string} chatId
 */
export async function handoffToOperator(apiKey, botId, chatId) {
  if (testHooks?.handoffToOperator) {
    return testHooks.handoffToOperator(apiKey, botId, chatId);
  }
  return vibeFetch(apiKey, `/bots/${botId}/openlines/session/operator`, {
    method: 'POST',
    body: JSON.stringify({ chatId }),
  });
}

/**
 * @param {string} apiKey
 * @param {object} payload
 */
export async function chatCompletions(apiKey, payload) {
  const timeoutMs = Math.max(60_000, Number(process.env.AI_HTTP_TIMEOUT_MS || 540_000));
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'X-Api-Key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await res.text();
  let body = {};
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    body = {};
  }
  if (!res.ok || body.error) {
    const msg = String(body?.error?.message || '').trim();
    const safe =
      msg && !/^\s*</.test(msg) && !/gateway timeout|nginx/i.test(msg)
        ? msg
        : `AI HTTP ${res.status}`;
    const err = new Error(safe);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}
