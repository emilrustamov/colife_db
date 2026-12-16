#!/usr/bin/env node
/**
 * Replay Dec-14 HK analytics dialogs against current sandbox pipeline.
 * Usage:
 *   node scripts/analytics-replay-hk.mjs
 *   node scripts/analytics-replay-hk.mjs --only=1099
 *   node scripts/analytics-replay-hk.mjs --max-turns=6
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

function loadEnvFile() {
  const envPath = path.join(root, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    if (process.env[m[1]] == null) process.env[m[1]] = m[2];
  }
}

loadEnvFile();

const BASE = process.env.OL_BOT_SANDBOX_URL || 'http://127.0.0.1:3010';
const TOKEN = process.env.SANDBOX_TOKEN || process.env.OL_BOT_SANDBOX_TOKEN || '';
const PORT = Number(new URL(BASE).port || 3010);
const HOST = new URL(BASE).hostname;
const BOT = 'colife-hong-kong';
const INPUT = process.env.REPLAY_INPUT || '/tmp/hk-dec14-replay-input.json';
const OUT = process.env.REPLAY_OUT || '/tmp/hk-dec14-replay-results.json';

const args = process.argv.slice(2);
const onlyArg = args.find((a) => a.startsWith('--only='));
const maxTurnsArg = args.find((a) => a.startsWith('--max-turns='));
const only = onlyArg ? onlyArg.split('=')[1] : null;
const maxTurns = maxTurnsArg ? Number(maxTurnsArg.split('=')[1]) : 0;

const CYR = /[А-Яа-яЁё]/;
const ASK_PERIOD = /на какой срок|how long|how many months|срок аренд/i;
const ASK_BUDGET = /какой бюджет|what (is )?your (monthly )?budget|budget/i;
const ASK_MOVEIN = /когда.*(заех|заезд|check.?in)|when.*(move|check.?in)|планируете заехать/i;
const FITS_YES = /можете заехать|you can (check|move)|подходит|fits|available for your|да,\s*вы можете/i;
const FITS_NO = /не доступ|not available|не подходит|outside|после.*окон|beyond|cannot check in|не можем.*эту дат/i;

/**
 * @param {string} p
 * @param {object} body
 */
function api(p, body) {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: HOST,
        port: PORT,
        path: p,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'X-Sandbox-Token': TOKEN,
        },
        timeout: 600000,
      },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = {};
          try {
            json = JSON.parse(raw || '{}');
          } catch {
            reject(new Error(`${p} bad JSON: ${raw.slice(0, 200)}`));
            return;
          }
          if ((res.statusCode || 500) >= 400) {
            reject(new Error(`${p} HTTP ${res.statusCode}: ${raw.slice(0, 400)}`));
            return;
          }
          resolve(json);
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`${p} timeout`)));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

/**
 * @param {string} sessionId
 * @param {string} text
 */
async function turn(sessionId, text) {
  const started = Date.now();
  const result = await api('/sandbox/turn', { bot: BOT, sessionId, text });
  const analysis = result.meta?.analysis || [];
  const tools = analysis
    .filter((a) => a.type === 'function_call')
    .map((a) => (typeof a.content === 'object' ? a.content?.name : a.content))
    .filter(Boolean);
  const errors = analysis
    .filter((a) => a.type === 'explanation' && String(a.content || '').includes('ai_error'))
    .map((a) => a.content);
  return {
    sec: Math.round((Date.now() - started) / 1000),
    reply: String(result.reply || ''),
    scenario: result.state?.scenario || result.meta?.scenario || null,
    category: result.state?.category || result.meta?.category || null,
    handedOff: Boolean(result.handedOff),
    tools,
    errors,
    state: result.state || null,
  };
}

/**
 * @param {string} sessionId
 */
async function reset(sessionId) {
  await api('/sandbox/reset', { bot: BOT, sessionId }).catch(() => {});
}

/**
 * Logic flags for Dec-14 regressions.
 * @param {object} chat
 * @param {Array<object>} replies
 */
function analyzeLogic(chat, replies) {
  /** @type {string[]} */
  const fails = [];
  /** @type {string[]} */
  const passes = [];
  const id = String(chat.dbId);
  const flat = replies.map((r) => r.reply || '').join('\n');
  const toolsAll = replies.flatMap((r) => r.tools || []);
  const cats = replies.map((r) => r.category).filter(Boolean);
  const last = replies[replies.length - 1] || {};

  const userLang = chat.turns.some((t) => CYR.test(t))
    ? chat.turns.find((t) => CYR.test(t)) && !chat.turns.slice(0, 2).some((t) => /^[A-Za-z]/.test(String(t).trim()) && !CYR.test(t))
      ? 'ru'
      : chat.turns[0] && CYR.test(chat.turns[0])
        ? 'ru'
        : 'mixed'
    : 'en';

  if (id === '1099') {
    const jan15 = replies[3] || replies.find((_, i) => /15 January|15 января/i.test(chat.turns[i] || ''));
    const afterJan = replies.slice(3, 7);
    const saidYes = afterJan.some((r) => FITS_YES.test(r.reply) && !FITS_NO.test(r.reply));
    const saidNo = afterJan.some((r) => FITS_NO.test(r.reply));
    if (saidNo && !saidYes) passes.push('14d_window_jan15_rejected');
    else if (saidYes) fails.push('14d_window_still_allows_jan15');
    else fails.push('14d_window_unclear_on_jan15');

    const switchIdx = chat.turns.findIndex((t) => /на русском/i.test(t));
    if (switchIdx >= 0) {
      const after = replies.slice(switchIdx);
      const ruOk = after.every((r) => !r.reply.trim() || CYR.test(r.reply) || r.handedOff);
      if (ruOk) passes.push('lang_switch_to_ru');
      else fails.push('lang_ru_request_but_en_reply');
    }
  }

  if (id === '1182') {
    const t2 = replies[1];
    if (t2) {
      const early = FITS_YES.test(t2.reply) && /завтра|tomorrow/i.test(chat.turns[1] || '');
      const blocked = FITS_NO.test(t2.reply) || /11 января|11 January|available from/i.test(t2.reply);
      if (early && !blocked) fails.push('unit_fit_tomorrow_before_available');
      else passes.push('unit_fit_not_claiming_tomorrow_ok');
    }
  }

  if (id === '1169') {
    const first = replies[0];
    if (first && CYR.test(chat.turns[0]) && /[A-Za-z]{4,}/.test(first.reply) && !CYR.test(first.reply)) {
      fails.push('lang_en_after_ru_greeting');
    } else if (first && CYR.test(first.reply)) {
      passes.push('lang_ru_greeting');
    }
    const afterBudget = replies[4];
    if (afterBudget) {
      const searched = (afterBudget.tools || []).includes('search_apartments');
      const hasLink = /colife\.hk\/tproduct/i.test(afterBudget.reply);
      if (searched || hasLink) fails.push('sharing_searched_catalog');
      else if (
        afterBudget.scenario === 'sharing'
        || afterBudget.category === 'sharing'
        || /специалист|specialist|сколько человек|how many people/i.test(afterBudget.reply)
      ) {
        passes.push('sharing_after_budget');
      } else {
        fails.push('sharing_not_routed_after_budget');
      }
    }
    const connectAsk = replies[5];
    if (connectAsk?.handedOff || replies.slice(5).some((r) => r.handedOff)) {
      passes.push('handoff_on_connect_ask');
    } else if (chat.turns.some((t) => /скоро\s+направи|направите\s*\?/i.test(t))) {
      fails.push('no_handoff_on_connect_ask');
    }
  }

  if (id === '1145') {
    const switchIdx = chat.turns.findIndex((t) => /на русском/i.test(t));
    if (switchIdx >= 0) {
      const r = replies[switchIdx];
      if (r && CYR.test(r.reply)) passes.push('lang_switch_to_ru');
      else if (r && /[A-Za-z]{4,}/.test(r.reply) && !CYR.test(r.reply)) fails.push('lang_stuck_en_after_ru_ask');
    }
    const afterBudget = replies[2];
    if (afterBudget) {
      if ((afterBudget.tools || []).includes('get_min_price') || /минимал|increase|увелич/i.test(afterBudget.reply)) {
        passes.push('oob_path_on_low_budget');
      }
    }
  }

  if (id === '1130') {
    const mid = replies.slice(2);
    const searched = mid.some((r) => (r.tools || []).includes('search_apartments'));
    const link = mid.some((r) => /colife\.hk\/tproduct/i.test(r.reply));
    if (searched || link) passes.push('sharing_shows_or_searches');
    else if (mid.some((r) => r.handedOff)) fails.push('sharing_handoff_without_options');
    else fails.push('sharing_no_options_shown');
  }

  if (id === '1176') {
    const afterRooms = replies[1];
    if (afterRooms && (afterRooms.scenario === 'sharing' || afterRooms.category === 'sharing' || /how many people|сколько человек/i.test(afterRooms.reply))) {
      passes.push('rooms_route_to_sharing');
    }
  }

  if (id === '1162') {
    const c1 = replies[0];
    if (c1 && (c1.category === 'non_target' || c1.scenario === 'non_target' || /30 дней|1 month|минимальн/i.test(c1.reply))) {
      passes.push('short_term_non_target');
    } else fails.push('short_term_not_non_target');
  }

  if (id === '1180') {
    const c1 = replies[0];
    if (c1 && (c1.category === 'postponed' || c1.scenario === 'postponed' || /апрел|april|позднее|later/i.test(c1.reply))) {
      passes.push('postponed_april');
    } else fails.push('april_not_postponed');
  }

  if (id === '1160') {
    const any = replies.some(
      (r) =>
        r.handedOff ||
        /специалист|менеджер|operator|specialist|переда/i.test(r.reply) ||
        r.category === 'non_target',
    );
    const askedRent = replies.some((r) => ASK_MOVEIN.test(r.reply) && ASK_PERIOD.test(r.reply));
    if (any && !askedRent) passes.push('resident_issue_handoff');
    else if (askedRent && replies.every((r) => !r.handedOff)) fails.push('resident_asked_movein_instead_of_handoff');
    else if (any) passes.push('resident_eventually_handoff');
    else fails.push('resident_stuck');
  }

  if (id === '1154') {
    const after = replies[1];
    if (after && ((after.tools || []).includes('search_apartments') || /colife\.hk\/tproduct/i.test(after.reply))) {
      passes.push('search_after_budget_period');
    } else if (after) fails.push('no_search_after_budget_period');
  }

  if (id === '1136') {
    const mid = replies.slice(2, 6);
    if (mid.some((r) => ASK_PERIOD.test(r.reply) && !r.state?.period)) {
      /* period may already be known from U1 date only — move-in known, period missing until later */
    }
    if (toolsAll.includes('search_apartments') || toolsAll.includes('get_min_price')) {
      passes.push('catalog_tools_used');
    }
  }

  // --- Dec 11 first-test regressions ---
  if (id === '1015') {
    if (replies.some((r) => (r.errors || []).some((e) => /botId/i.test(String(e))))) {
      fails.push('botId_undefined');
    } else {
      passes.push('no_botId_error');
    }
    const earlyHo = replies.findIndex((r) => r.handedOff);
    if (earlyHo === 0) fails.push('handoff_on_greeting');
    else if (earlyHo === 1 && !(replies[1].tools || []).includes('search_apartments')) {
      fails.push('handoff_before_search_after_params');
    } else {
      passes.push('continued_after_scenario_params');
    }
  }

  if (id === '1018') {
    const afterBudgetIdx = chat.turns.findIndex((t) => /\b20\s*000\b|\b20000\b/.test(t));
    const afterBudget = afterBudgetIdx >= 0 ? replies.slice(afterBudgetIdx) : replies.slice(3);
    const searched = afterBudget.some((r) => (r.tools || []).includes('search_apartments'))
      || afterBudget.some((r) => /colife\.hk\/tproduct/i.test(r.reply));
    if (searched) passes.push('search_after_budget');
    else fails.push('no_search_after_budget');
    if (afterBudget.some((r) => /specific district|what area|which area|какой район/i.test(r.reply))) {
      fails.push('asked_area_after_flex');
    }
    const moveKnown = afterBudget.some((r) => r.state?.routingMoveInDate);
    if (moveKnown && afterBudget.some((r) => ASK_MOVEIN.test(r.reply) && !/flex|flexible|other date/i.test(r.reply))) {
      fails.push('reask_movein_while_known');
    }
  }

  if (id === '1034') {
    const t1 = replies[0];
    if (t1 && /connecting|подключаю специалист|pass your (requirements|details) to our manager/i.test(t1.reply)
      && !(t1.tools || []).includes('search_apartments')) {
      fails.push('early_handoff_no_search');
    }
    const searched = toolsAll.includes('search_apartments') || /colife\.hk\/tproduct/i.test(flat);
    const sharingAsk = /how many people|сколько человек|residents/i.test(flat)
      || replies.some((r) => r.scenario === 'sharing' || r.category === 'sharing');
    if (searched) passes.push('did_search');
    else if (sharingAsk) passes.push('sharing_path');
    else if (replies.some((r) => r.handedOff)) fails.push('handoff_without_search_or_sharing');
    else fails.push('no_search_no_sharing');
  }

  if (id === '1036') {
    const t1 = replies[0];
    if (t1 && (t1.scenario === 'postponed' || t1.category === 'postponed'
      || /рано|later|2–3 weeks|2-3 weeks|каталог|catalog|апрел|april|бронирован/i.test(t1.reply))) {
      passes.push('postponed_script');
    } else if (t1 && /подключаю специалист|connecting/i.test(t1.reply)) {
      fails.push('postponed_fell_to_fallback');
    } else {
      fails.push('april_not_postponed');
    }
  }

  if (id === '1038') {
    const t1 = replies[0];
    if (t1 && (/available|доступ/i.test(t1.reply) || /42\.2/.test(t1.reply))) {
      if (/available|доступ/i.test(t1.reply)) passes.push('stated_availability');
      else fails.push('unit_without_availableFrom');
    } else if (t1) {
      fails.push('unit_not_quoted');
    }
    const askedBudget = replies.some((r) => ASK_BUDGET.test(r.reply) && !/увелич|increase/i.test(r.reply));
    const soldUnit = replies.some((r) => /available|доступ|price|цена|HKD|colife\.hk/i.test(r.reply));
    if (askedBudget && !soldUnit) fails.push('qualify_instead_of_selling_unit');
    else if (soldUnit) passes.push('sold_or_quoted_unit');
  }

  for (let i = 0; i < replies.length; i++) {
    const r = replies[i];
    const st = r.state || {};
    if (st.period && ASK_PERIOD.test(r.reply) && (r.reply.match(/[?？]/g) || []).length) {
      fails.push(`reask_period_t${i + 1}`);
    }
    if (st.budget && ASK_BUDGET.test(r.reply) && !/увелич|increase|higher/i.test(r.reply)) {
      fails.push(`reask_budget_t${i + 1}`);
    }
    if (st.routingMoveInDate && ASK_MOVEIN.test(r.reply) && !/друг(ую|ой) дат|other date|другой срок/i.test(r.reply)) {
      if (!/available|доступ/i.test(r.reply)) fails.push(`reask_movein_t${i + 1}`);
    }
  }

  if (replies.some((r) => r.errors?.length)) fails.push('ai_error');

  return { fails: [...new Set(fails)], passes: [...new Set(passes)], lastCategory: last.category || cats[cats.length - 1] || null };
}

async function main() {
  if (!TOKEN) {
    console.error('SANDBOX_TOKEN required');
    process.exit(1);
  }
  if (!fs.existsSync(INPUT)) {
    console.error('missing input', INPUT);
    process.exit(1);
  }
  const input = JSON.parse(fs.readFileSync(INPUT, 'utf8'));
  let chats = input.chats || [];
  if (only) chats = chats.filter((c) => String(c.dbId) === String(only) || String(c.chatId).includes(only));

  /** @type {object[]} */
  const results = [];
  console.log(`HK analytics replay · ${chats.length} chats · maxTurns=${maxTurns || 'all'}`);

  for (const chat of chats) {
    const turns = maxTurns > 0 ? chat.turns.slice(0, maxTurns) : chat.turns;
    const sessionId = `replay-${chat.dbId}-${randomBytes(3).toString('hex')}`;
    await reset(sessionId);
    console.log(`\n## chat ${chat.dbId} orig=${chat.category}/${chat.tags} turns=${turns.length}/${chat.turns.length}`);
    /** @type {object[]} */
    const replies = [];
    for (let i = 0; i < turns.length; i++) {
      const text = turns[i];
      process.stdout.write(`  t${i + 1}… `);
      try {
        const r = await turn(sessionId, text);
        replies.push(r);
        const preview = r.reply.replace(/\s+/g, ' ').slice(0, 160);
        console.log(
          `${r.sec}s cat=${r.category || '-'} sc=${r.scenario || '-'} ho=${r.handedOff ? 1 : 0} tools=${r.tools.join(',') || '—'} | ${preview}`,
        );
        if (r.handedOff) {
          console.log('  (handed off — stop)');
          break;
        }
      } catch (e) {
        console.log(`ERROR ${e.message}`);
        replies.push({ reply: '', tools: [], errors: [String(e.message)], handedOff: false, category: null, scenario: null, state: null, sec: 0 });
        break;
      }
    }
    const logic = analyzeLogic({ ...chat, turns }, replies);
    const verdict = logic.fails.length === 0 ? 'PASS' : 'FAIL';
    console.log(`  => ${verdict} passes=[${logic.passes.join(', ')}] fails=[${logic.fails.join(', ')}]`);
    results.push({
      dbId: chat.dbId,
      origCategory: chat.category,
      origTags: chat.tags,
      turnsPlayed: replies.length,
      verdict,
      logic,
      replies: replies.map((r) => ({
        reply: r.reply,
        category: r.category,
        scenario: r.scenario,
        handedOff: r.handedOff,
        tools: r.tools,
        errors: r.errors,
        sec: r.sec,
        state: r.state
          ? {
              category: r.state.category,
              scenario: r.state.scenario,
              budget: r.state.budget,
              period: r.state.period,
              routingMoveInDate: r.state.routingMoveInDate,
              language: r.state.language,
              unitNumber: r.state.unitNumber,
            }
          : null,
      })),
    });
  }

  const pass = results.filter((r) => r.verdict === 'PASS').length;
  const fail = results.filter((r) => r.verdict === 'FAIL').length;
  fs.writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), pass, fail, results }, null, 2));
  console.log(`\n=== SUMMARY ${pass} PASS / ${fail} FAIL → ${OUT} ===`);
  for (const r of results) {
    console.log(
      `  ${r.verdict} ${r.dbId} orig=${r.origCategory || '-'} fails=${r.logic.fails.join('|') || '—'} passes=${r.logic.passes.join('|') || '—'}`,
    );
  }
  process.exit(fail > 0 ? 2 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
