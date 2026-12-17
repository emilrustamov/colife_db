import { query, getPool } from './db.js';
import { computePostponedFromDate } from './scenarios.js';

/**
 * @typedef {object} TemplateLoadOpts
 * @property {number|null|undefined} botId
 * @property {string} [postponedFromDate]
 */

/**
 * @param {string} key
 * @param {string} kind
 * @param {TemplateLoadOpts} [opts]
 * @returns {Promise<string>}
 */
export async function loadTemplate(key, kind = 'instruction', opts = {}) {
  const botId = opts.botId != null ? Number(opts.botId) : null;
  const db = getPool();
  if (!db || !botId) {
    return '';
  }
  try {
    const rows = await query(
      `SELECT body FROM ol_bot_template_versions
       WHERE bot_id = :bot_id AND template_key = :key AND kind = :kind AND is_active = 1
       ORDER BY id DESC LIMIT 1`,
      { bot_id: botId, key, kind },
    );
    if (rows?.[0]?.body) return String(rows[0].body);
    return '';
  } catch (err) {
    console.error('loadTemplate DB failed', { botId, key, kind, error: err?.message || err });
    throw err;
  }
}

/**
 * Resolve tool names for a Wikibot-like scope.
 *
 * @param {string|null|undefined} scopeKey main | scenario:x | skill:x
 * @param {TemplateLoadOpts} [opts]
 * @returns {Promise<string[]>}
 */
export async function loadScopeToolNames(scopeKey = 'main', opts = {}) {
  const key = String(scopeKey || 'main');
  const botId = opts.botId != null ? Number(opts.botId) : null;
  const db = getPool();
  if (!db || !botId) {
    return [];
  }
  try {
    const rows = await query(
      `SELECT tool_key FROM ol_bot_scope_tools
       WHERE bot_id = :bot_id AND scope_key = :scope
       ORDER BY sort_order ASC, id ASC`,
      { bot_id: botId, scope: key },
    );
    return (rows || []).map((row) => String(row.tool_key)).filter(Boolean);
  } catch (err) {
    console.error('loadScopeToolNames DB failed', { botId, scope: key, error: err?.message || err });
    throw err;
  }
}

/**
 * @param {string|null|undefined} scopeKey
 * @param {TemplateLoadOpts} [opts]
 * @returns {Promise<object[]>}
 */
export async function loadToolSchemas(scopeKey = 'main', opts = {}) {
  const names = await loadScopeToolNames(scopeKey, opts);
  const tools = [];
  for (const name of names) {
    const raw = await loadTemplate(name, 'tool', opts);
    if (!raw) {
      console.error('tool schema body missing', { name, botId: opts.botId });
      continue;
    }
    try {
      const schema = JSON.parse(raw);
      tools.push({
        type: 'function',
        function: {
          name: schema.name,
          description: schema.description,
          parameters: schema.parameters,
        },
      });
    } catch (err) {
      console.error('tool schema parse failed', { name, error: err?.message || err });
    }
  }
  return tools;
}

/**
 * @param {string|null} activeScenario
 * @param {TemplateLoadOpts} [opts]
 * @returns {Promise<string>}
 */
export async function buildSystemInstruction(activeScenario = null, opts = {}) {
  const postponedFrom = opts.postponedFromDate || computePostponedFromDate();
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const parts = [
    await loadTemplate('shared_preamble', 'instruction', opts),
    `TODAY=${today}`,
    `POSTPONED_FROM_DATE=${postponedFrom}`,
    await loadTemplate('main', 'instruction', opts),
  ];
  if (activeScenario) {
    const body = await loadTemplate(`scenario:${activeScenario}`, 'instruction', opts);
    if (body) {
      parts.push(`\n# Active scenario: ${activeScenario}\n${body}`);
    }
  }
  return parts.filter(Boolean).join('\n\n');
}
