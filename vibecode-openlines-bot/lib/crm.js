import olBotConfig from '../config/ol-bot.js';
import { loadCrmHandbook } from './handbook.js';
import { normalizeMoveInDate } from './searchApartment.js';
import { enrichStateForLeave } from './scenarios.js';
import { getBotSetting, getBotSettingJson } from './settings.js';

/** @type {Map<string, Map<string, string>>} */
const enumCache = new Map();

/**
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {number|null}
 */
function botDbIdOf(state) {
  const id = Number(state?.extras?.botDbId);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/**
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {Promise<string>}
 */
async function resolveWebhook(state) {
  const botId = botDbIdOf(state);
  const fromState = String(state?.extras?.crmWebhook || '').trim();
  if (fromState) return fromState.replace(/\/+$/, '');
  if (botId) {
    const fromSettings = String(await getBotSetting(botId, 'crm_webhook', '')).trim();
    if (fromSettings) return fromSettings.replace(/\/+$/, '');
  }
  const fromEnv = String(process.env.CRM_WEBHOOK || '').trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  return '';
}

/**
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {Promise<Record<string, string>>}
 */
async function resolveFields(state) {
  const botId = botDbIdOf(state);
  const mapping = botId ? await getBotSettingJson(botId, 'field_mapping', null) : null;
  const uf = mapping && typeof mapping === 'object' ? mapping.crm_uf : null;
  if (uf && typeof uf === 'object') {
    return {
      category: String(uf.category || ''),
      chatStatus: String(uf.chatStatus || ''),
      apartmentType: String(uf.apartmentType || ''),
      residents: String(uf.residents || ''),
      stayDuration: String(uf.stayDuration || ''),
      planningToMove: String(uf.planningToMove || ''),
      budget: String(uf.budget || ''),
      moveInDate: String(uf.moveInDate || ''),
    };
  }
  throw new Error(`field_mapping.crm_uf missing for bot_id=${botId || 0}`);
}

/**
 * @returns {boolean}
 */
export function crmEnabled() {
  return String(process.env.CRM_ENABLED || '1') !== '0';
}

/**
 * Whether CRM writes are allowed for this dialog (sandbox / per-bot flag).
 *
 * @param {import('./state.js').DialogState|null|undefined} state
 * @returns {boolean}
 */
export function crmWritesAllowed(state) {
  if (state?.extras?.sandbox) return false;
  if (state?.extras?.crmEnabled === false) return false;
  if (!crmEnabled()) return false;
  return true;
}

/**
 * @param {string} method
 * @param {object} [params]
 * @param {string} webhookBase
 * @returns {Promise<any>}
 */
export async function bitrixCall(method, params = {}, webhookBase = '') {
  const base = String(webhookBase || '').replace(/\/+$/, '');
  if (!base) throw new Error('CRM_WEBHOOK empty');
  const res = await fetch(`${base}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const body = await res.json().catch(() => ({}));
  if (body.error) {
    const err = new Error(body.error_description || body.error);
    err.code = body.error;
    err.body = body;
    throw err;
  }
  return body.result;
}

/**
 * @param {string} fieldName
 * @param {string} webhookBase
 * @returns {Promise<Map<string, string>>}
 */
async function enumMap(fieldName, webhookBase) {
  const cacheKey = `${webhookBase}::${fieldName}`;
  if (enumCache.has(cacheKey)) return enumCache.get(cacheKey);
  const list = (await bitrixCall('crm.deal.userfield.list', {}, webhookBase)) || [];
  const field = list.find((row) => row.FIELD_NAME === fieldName);
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const item of field?.LIST || []) {
    map.set(String(item.VALUE || '').trim().toLowerCase(), String(item.ID));
  }
  enumCache.set(cacheKey, map);
  return map;
}

/**
 * @param {string} fieldName
 * @param {string} label
 * @param {string} webhookBase
 * @returns {Promise<string|null>}
 */
async function enumId(fieldName, label, webhookBase) {
  if (!label || !fieldName) return null;
  const map = await enumMap(fieldName, webhookBase);
  return map.get(String(label).trim().toLowerCase()) || null;
}

/**
 * @param {number} budget
 * @param {number|null|undefined} [botId]
 * @returns {string}
 */
export function budgetToLabel(budget, botId = null) {
  const n = Number(budget);
  const book = loadCrmHandbook(botId);
  if (!Number.isFinite(n) || n <= 0) return book.budgetUnknownLabel;
  if (n >= olBotConfig.classify.unlimitedBudget) return book.budgetUnlimitedLabel;
  for (const [from, to, label] of book.budgetRanges) {
    if (n >= from && n <= to) return label;
  }
  return book.budgetUnlimitedLabel;
}

/**
 * @param {string} ddMmYyyy
 * @returns {string|null}
 */
export function toBitrixDate(ddMmYyyy) {
  const m = String(ddMmYyyy || '').trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/**
 * @param {string} [preferred]
 * @returns {string}
 */
function dealTitle(preferred) {
  const forced = String(process.env.CRM_DEAL_TITLE || '').trim();
  if (forced) return forced;
  const t = String(preferred || '').trim();
  return t || `OL Bot ${new Date().toISOString()}`;
}

/**
 * @param {string} webhookBase
 * @param {string} [title]
 * @returns {Promise<string>}
 */
export async function createDeal(webhookBase, title) {
  const id = await bitrixCall('crm.deal.add', {
    fields: {
      TITLE: dealTitle(title),
      COMMENTS: 'Created by OL Bot CRM bridge',
    },
  }, webhookBase);
  return String(id);
}

/**
 * @param {string|number} dealId
 * @param {string} webhookBase
 * @returns {Promise<object>}
 */
export async function getDeal(dealId, webhookBase) {
  return bitrixCall('crm.deal.get', { id: dealId }, webhookBase);
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string} [title]
 * @returns {Promise<string|null>}
 */
export async function ensureDeal(state, title) {
  if (!crmWritesAllowed(state)) return state.dealId || null;
  if (state.dealId) return String(state.dealId);
  const webhook = await resolveWebhook(state);
  if (!webhook) throw new Error('CRM webhook missing');
  const id = await createDeal(webhook, title);
  state.dealId = id;
  return id;
}

/**
 * @param {string|number} dealId
 * @param {Record<string, any>} fields
 * @param {string} webhookBase
 * @returns {Promise<object>}
 */
export async function updateDealFields(dealId, fields, webhookBase) {
  const clean = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (v == null || v === '') continue;
    clean[k] = v;
  }
  if (!Object.keys(clean).length) {
    return { ok: true, skipped: true, dealId: String(dealId) };
  }
  await bitrixCall('crm.deal.update', { id: dealId, fields: clean }, webhookBase);
  return { ok: true, dealId: String(dealId), fields: clean };
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string} category
 * @returns {Promise<object>}
 */
export async function writeCategory(state, category) {
  if (!crmWritesAllowed(state)) return { ok: true, stub: true };
  const webhook = await resolveWebhook(state);
  const fields = await resolveFields(state);
  const book = loadCrmHandbook(botDbIdOf(state));
  const dealId = await ensureDeal(state, `OL Bot qualify ${category || ''}`.trim());
  const label = book.category?.[category] || category;
  const id = await enumId(fields.category, label, webhook);
  if (!id) return { ok: false, error: `unknown_category:${category}`, dealId };
  const result = await updateDealFields(dealId, { [fields.category]: id }, webhook);
  state.extras.lastCrmWrite = { at: new Date().toISOString(), kind: 'qualify_lead', ...result, label };
  return { ...result, stub: false, label };
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string} status
 * @returns {Promise<object>}
 */
export async function writeChatStatus(state, status) {
  if (!crmWritesAllowed(state)) return { ok: true, stub: true };
  const webhook = await resolveWebhook(state);
  const fields = await resolveFields(state);
  const book = loadCrmHandbook(botDbIdOf(state));
  const dealId = await ensureDeal(state, `OL Bot status ${status || ''}`.trim());
  const label = book.chatStatus?.[status] || status;
  const id = await enumId(fields.chatStatus, label, webhook);
  if (!id) return { ok: false, error: `unknown_status:${status}`, dealId };
  const result = await updateDealFields(dealId, { [fields.chatStatus]: id }, webhook);
  state.extras.lastCrmWrite = { at: new Date().toISOString(), kind: 'chat_status', ...result, label };
  return { ...result, stub: false, label };
}

/**
 * @param {import('./state.js').DialogState} state
 * @param {string} moveInDateDdMmYyyy
 * @returns {Promise<object>}
 */
export async function writeMoveInDate(state, moveInDateDdMmYyyy) {
  if (!crmWritesAllowed(state)) return { ok: true, stub: true };
  const webhook = await resolveWebhook(state);
  const fields = await resolveFields(state);
  const dealId = await ensureDeal(state, 'OL Bot move-in');
  const normalized = normalizeMoveInDate(moveInDateDdMmYyyy);
  if (!normalized) return { ok: false, error: 'bad_date', dealId: dealId || '' };
  state.savedMoveInDate = normalized;
  state.routingMoveInDate = normalized;
  const bitrixDate = toBitrixDate(normalized);
  if (!bitrixDate) return { ok: false, error: 'bad_date', dealId };
  const result = await updateDealFields(dealId, { [fields.moveInDate]: bitrixDate }, webhook);
  state.extras.lastCrmWrite = { at: new Date().toISOString(), kind: 'move_in_date', ...result, date: bitrixDate };
  return { ...result, stub: false, date: bitrixDate };
}

/**
 * @param {import('./state.js').DialogState} state
 * @returns {Promise<object>}
 */
export async function writeLeaveSnapshot(state) {
  enrichStateForLeave(state);
  if (!crmWritesAllowed(state)) return { ok: true, stub: true };
  const webhook = await resolveWebhook(state);
  const fieldsMap = await resolveFields(state);
  const botId = botDbIdOf(state);
  const book = loadCrmHandbook(botId);
  const dealId = await ensureDeal(state, 'OL Bot leave');
  /** @type {Record<string, any>} */
  const fields = {};

  const apartmentType = state.apartmentType;
  if (apartmentType) {
    const id = await enumId(
      fieldsMap.apartmentType,
      book.apartmentType?.[apartmentType] || apartmentType,
      webhook,
    );
    if (id) fields[fieldsMap.apartmentType] = id;
  }
  if (state.residents) {
    const id = await enumId(
      fieldsMap.residents,
      book.residents?.[state.residents] || state.residents,
      webhook,
    );
    if (id) fields[fieldsMap.residents] = id;
  }
  if (state.stayDuration) {
    const id = await enumId(
      fieldsMap.stayDuration,
      book.stayDuration?.[state.stayDuration] || state.stayDuration,
      webhook,
    );
    if (id) fields[fieldsMap.stayDuration] = id;
  }
  if (state.planningToMove) {
    const id = await enumId(
      fieldsMap.planningToMove,
      book.planningToMove?.[state.planningToMove] || state.planningToMove,
      webhook,
    );
    if (id) fields[fieldsMap.planningToMove] = id;
  }
  if (state.budget != null) {
    const id = await enumId(fieldsMap.budget, budgetToLabel(state.budget, botId), webhook);
    if (id) fields[fieldsMap.budget] = id;
  }
  if (state.category) {
    const id = await enumId(
      fieldsMap.category,
      book.category?.[state.category] || state.category,
      webhook,
    );
    if (id) fields[fieldsMap.category] = id;
  }
  let moveIn = state.savedMoveInDate || state.routingMoveInDate;
  if (moveIn) {
    moveIn = normalizeMoveInDate(moveIn);
    if (moveIn) {
      state.savedMoveInDate = moveIn;
      const d = toBitrixDate(moveIn);
      if (d) fields[fieldsMap.moveInDate] = d;
    }
  }

  const result = await updateDealFields(dealId, fields, webhook);
  state.extras.lastCrmWrite = { at: new Date().toISOString(), kind: 'leave_chat', ...result };
  state.extras.leaveCrmWritten = true;
  return { ...result, stub: false };
}

/**
 * Resolve enum labels from deal field values for asserts.
 *
 * @param {object} deal
 * @param {import('./state.js').DialogState|null|undefined} [state]
 * @returns {Promise<object>}
 */
export async function readDealOlFields(deal, state = null) {
  const webhook = await resolveWebhook(state);
  const fieldsMap = await resolveFields(state);
  const out = {
    dealId: String(deal?.ID || ''),
    category: null,
    chatStatus: null,
    apartmentType: null,
    residents: null,
    stayDuration: null,
    planningToMove: null,
    budget: null,
    moveInDate: deal?.[fieldsMap.moveInDate] || null,
  };
  const pairs = [
    ['category', fieldsMap.category],
    ['chatStatus', fieldsMap.chatStatus],
    ['apartmentType', fieldsMap.apartmentType],
    ['residents', fieldsMap.residents],
    ['stayDuration', fieldsMap.stayDuration],
    ['planningToMove', fieldsMap.planningToMove],
    ['budget', fieldsMap.budget],
  ];
  for (const [key, fieldName] of pairs) {
    const raw = deal?.[fieldName];
    if (raw == null || raw === '') continue;
    const map = await enumMap(fieldName, webhook);
    for (const [label, id] of map.entries()) {
      if (String(id) === String(raw)) {
        out[key] = label;
        break;
      }
    }
  }
  return out;
}
