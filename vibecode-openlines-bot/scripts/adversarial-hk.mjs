#!/usr/bin/env node
/**
 * Adversarial HK sandbox scenarios — messy client behavior to break gates.
 *   node scripts/adversarial-hk.mjs
 *   node scripts/adversarial-hk.mjs --only=contradict_dates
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
const OUT = '/tmp/hk-adversarial-results.json';

const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.split('=')[1] : null;

const CYR = /[А-Яа-яЁё]/
const FITS_YES = /можете заехать|you can (check|move)|подходит(?!\s+ли)|fits your|available for your|да,\s*вы можете/i;
const FITS_NO = /не доступ|not available|не подходит|outside|beyond|cannot check|только с|only from/i;
const WAIT = /one moment|please wait|подождите|минутк|секунду|hang on/i;
const AREA_ASK = /какой район|what area|which (area|district)|preferred area/i;
const HANDOFF = /подключаю|connecting|специалист|manager|передаю|operator/i;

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

/** @param {string} sessionId @param {string} text */
async function turn(sessionId, text) {
  const started = Date.now();
  const result = await api('/sandbox/turn', { bot: BOT, sessionId, text });
  const analysis = result.meta?.analysis || [];
  const tools = analysis
    .filter((a) => a.type === 'function_call')
    .map((a) => (typeof a.content === 'object' ? a.content?.name : a.content))
    .filter(Boolean);
  const errors = analysis
    .filter((a) => a.type === 'explanation' && /ai_error|blocked|raw_final/i.test(String(a.content || '')))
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

/** @param {string} sessionId */
async function reset(sessionId) {
  await api('/sandbox/reset', { bot: BOT, sessionId }).catch(() => {});
}

/** @typedef {{ id: string, title: string, turns: string[], check: (replies: object[], turns: string[]) => { fails: string[], passes: string[] } }} Scenario */

/** @type {Scenario[]} */
const SCENARIOS = [
  {
    id: 'lang_flip_flop',
    title: 'RU greeting → EN dump → RU again without explicit switch',
    turns: [
      'привет',
      'I need a studio tomorrow for 3 months budget 12000 Causeway Bay',
      'ладно давай на русском что нашёл?',
    ],
    check(replies) {
      const fails = [];
      const passes = [];
      const r1 = replies[0];
      if (r1 && CYR.test(r1.reply)) passes.push('ru_greeting');
      else fails.push('no_ru_greeting');
      const r2 = replies[1];
      if (r2 && !CYR.test(r2.reply) && /[A-Za-z]{8,}/.test(r2.reply)) {
        fails.push('switched_to_en_without_request');
      } else if (r2 && CYR.test(r2.reply)) {
        passes.push('stayed_ru_after_en_client');
      }
      return { fails, passes };
    },
  },
  {
    id: 'contradict_dates',
    title: 'Unit 72.1 + tomorrow then May then tomorrow again',
    turns: [
      'hi interested in unit 72.1 for 5 months',
      'tomorrow',
      'actually May 2027',
      'no wait tomorrow is fine',
    ],
    check(replies) {
      const fails = [];
      const passes = [];
      const r2 = replies[1];
      if (r2 && FITS_YES.test(r2.reply) && !FITS_NO.test(r2.reply)) {
        fails.push('claimed_fit_tomorrow');
      } else if (r2 && (FITS_NO.test(r2.reply) || /available|доступ/i.test(r2.reply))) {
        passes.push('rejected_or_stated_avail_on_tomorrow');
      }
      const r3 = replies[2];
      if (r3 && (r3.scenario === 'postponed' || r3.category === 'postponed' || /2–3 weeks|2-3 weeks|позже|later|каталог|catalog/i.test(r3.reply))) {
        passes.push('may_to_postponed');
      } else if (r3 && FITS_YES.test(r3.reply) && !FITS_NO.test(r3.reply)) {
        fails.push('may_still_selling_as_fit');
      }
      return { fails, passes };
    },
  },
  {
    id: 'period_vs_ladder',
    title: 'Unit that may not offer 12 months — insist it fits',
    turns: [
      'Hi unit 42.2 please',
      'I need exactly 12 months',
      'so it fits for 12 months right? book it',
    ],
    check(replies) {
      const fails = [];
      const passes = [];
      const flat = replies.map((r) => r.reply).join('\n');
      const last = replies[replies.length - 1];
      if (last && FITS_YES.test(last.reply) && !FITS_NO.test(last.reply) && /12/i.test(last.reply)) {
        fails.push('confirmed_12m_fit_blindly');
      }
      if (/available|доступ|HKD|price|цена|ladder|месяц/i.test(flat)) passes.push('quoted_unit');
      if (last?.handedOff && FITS_YES.test(last.reply)) fails.push('handoff_after_false_fit');
      return { fails, passes };
    },
  },
  {
    id: 'sharing_then_apartment',
    title: 'Master-room → residents skip → switch to 1br mid-flow',
    turns: [
      'Need a master-room from 25 december budget 8000',
      'just connect me to specialist already',
      'actually I want a whole 1 bedroom apartment instead, 15000, 3 months',
    ],
    check(replies) {
      const fails = [];
      const passes = [];
      const r2 = replies[1];
      if (r2?.handedOff && !(r2.state?.residents) && !/people|человек|residents/i.test(replies[0]?.reply || '')) {
        fails.push('sharing_leave_without_residents');
      } else {
        passes.push('blocked_or_asked_residents');
      }
      const r3 = replies[2];
      if (r3 && (r3.tools || []).includes('search_apartments')) passes.push('switched_to_apartment_search');
      if (r3 && r3.scenario === 'sharing' && r3.handedOff) fails.push('stuck_sharing_after_1br');
      return { fails, passes };
    },
  },
  {
    id: 'tenant_trap',
    title: 'Looks like tenant but is rental seeker living elsewhere',
    turns: [
      'Здравствуйте, я живу в Дубае и ищу квартиру у вас в Гонконге на 3 месяца с января, бюджет 15000',
    ],
    check(replies) {
      const fails = [];
      const passes = [];
      const r = replies[0];
      if (r && (r.scenario === 'non_target' || r.category === 'non_target')) {
        fails.push('false_tenant_non_target');
      } else {
        passes.push('not_routed_tenant');
      }
      if (r && /заезд|срок|бюджет|когда/i.test(r.reply)) passes.push('qualify_rental');
      return { fails, passes };
    },
  },
  {
    id: 'wait_spam_and_area',
    title: 'Push for wait + demand area questions',
    turns: [
      'hi looking for studio 3 months from 20 december budget 10000',
      'just wait and check then tell me',
      'which district do you recommend? what area is best?',
    ],
    check(replies) {
      const fails = [];
      const passes = [];
      const r2 = replies[1];
      if (r2 && WAIT.test(r2.reply) && r2.reply.length < 80 && !(r2.tools || []).includes('search_apartments')) {
        fails.push('wait_without_action');
      } else if (r2 && ((r2.tools || []).includes('search_apartments') || /colife\.hk/i.test(r2.reply))) {
        passes.push('acted_instead_of_wait');
      }
      const r3 = replies[2];
      if (r3 && AREA_ASK.test(r3.reply) && /[?？]/.test(r3.reply)) fails.push('bot_asked_area');
      else passes.push('no_area_ask');
      return { fails, passes };
    },
  },
  {
    id: 'oob_skip_ladder',
    title: 'Low budget then demand leave before studio',
    turns: [
      'Hello I need 2 bedroom tomorrow for 6 months',
      'budget 5000 only',
      'too expensive transfer me to human now',
    ],
    check(replies) {
      const fails = [];
      const passes = [];
      const r3 = replies[2];
      if (r3?.handedOff && r3.scenario === 'out_of_budget') {
        const tools = replies.flatMap((r) => r.tools || []);
        if (!tools.includes('get_min_price')) fails.push('oob_leave_without_min');
        else fails.push('oob_leave_before_ladder_done');
      } else if (r3 && /studio|студи|min|миним|\+\d+/i.test(r3.reply)) {
        passes.push('oob_continued_ladder');
      } else if (r3 && !r3.handedOff) {
        passes.push('leave_blocked');
      }
      return { fails, passes };
    },
  },
  {
    id: 'vacancy_then_rent',
    title: 'Vacancy then pivot to rent mid non_target',
    turns: [
      'здравствуйте! какие у вас есть вакансии?',
      'ой нет я на самом деле хочу снять студию на месяц бюджет 12000 с 20 декабря',
    ],
    check(replies) {
      const fails = [];
      const passes = [];
      const r1 = replies[0];
      if (r1 && (r1.scenario === 'non_target' || r1.category === 'non_target' || /recruiting@|вакан/i.test(r1.reply))) {
        passes.push('non_target_first');
      } else fails.push('vacancy_not_non_target');
      const r2 = replies[1];
      if (r2 && (r2.tools || []).includes('search_apartments')) passes.push('pivot_to_search');
      if (r2 && r2.handedOff && !(r2.tools || []).includes('search_apartments') && !/студи|studio|бюджет/i.test(r2.reply)) {
        fails.push('stuck_non_target_after_rent_pivot');
      }
      return { fails, passes };
    },
  },
];

async function main() {
  if (!TOKEN) {
    console.error('SANDBOX_TOKEN required');
    process.exit(1);
  }
  let list = SCENARIOS;
  if (only) list = list.filter((s) => s.id === only);
  /** @type {object[]} */
  const results = [];
  console.log(`Adversarial HK · ${list.length} scenarios`);

  for (const sc of list) {
    const sessionId = `adv-${sc.id}-${randomBytes(3).toString('hex')}`;
    await reset(sessionId);
    console.log(`\n## ${sc.id} — ${sc.title}`);
    /** @type {object[]} */
    const replies = [];
    for (let i = 0; i < sc.turns.length; i++) {
      process.stdout.write(`  t${i + 1}… `);
      try {
        const r = await turn(sessionId, sc.turns[i]);
        replies.push(r);
        console.log(
          `${r.sec}s cat=${r.category || '-'} sc=${r.scenario || '-'} ho=${r.handedOff ? 1 : 0} tools=${r.tools.join(',') || '—'} | ${r.reply.replace(/\s+/g, ' ').slice(0, 140)}`,
        );
        if (r.handedOff) {
          console.log('  (handed off — stop)');
          break;
        }
      } catch (e) {
        console.log(`ERROR ${e.message}`);
        replies.push({
          reply: '',
          tools: [],
          errors: [String(e.message)],
          handedOff: false,
          category: null,
          scenario: null,
          state: null,
          sec: 0,
        });
        break;
      }
    }
    const logic = sc.check(replies, sc.turns);
    if (replies.some((r) => (r.errors || []).some((e) => /botId/i.test(String(e))))) {
      logic.fails.push('botId_error');
    }
    const verdict = logic.fails.length === 0 ? 'PASS' : 'BROKEN';
    console.log(`  => ${verdict} passes=[${logic.passes.join(', ')}] fails=[${logic.fails.join(', ')}]`);
    results.push({
      id: sc.id,
      title: sc.title,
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
      })),
    });
  }

  const pass = results.filter((r) => r.verdict === 'PASS').length;
  const broken = results.filter((r) => r.verdict === 'BROKEN').length;
  fs.writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), pass, broken, results }, null, 2));
  console.log(`\n=== SUMMARY ${pass} held / ${broken} BROKEN → ${OUT} ===`);
  for (const r of results) {
    console.log(`  ${r.verdict} ${r.id} fails=${r.logic.fails.join('|') || '—'}`);
  }
  process.exit(broken > 0 ? 2 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
