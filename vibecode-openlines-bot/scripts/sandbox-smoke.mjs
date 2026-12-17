#!/usr/bin/env node
import { randomBytes } from 'crypto';
import http from 'http';

const BASE = process.env.OL_BOT_SANDBOX_URL || 'http://127.0.0.1:3010';
const TOKEN = process.env.SANDBOX_TOKEN || process.env.OL_BOT_SANDBOX_TOKEN || '';
const PORT = Number(new URL(BASE).port || 3010);
const HOST = new URL(BASE).hostname;
const ONLY = String(process.env.SMOKE_BOT || '').trim();

/**
 * @param {string} path
 * @param {object} body
 * @returns {Promise<object>}
 */
function api(path, body) {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: HOST,
        port: PORT,
        path,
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
            reject(new Error(`${path} bad JSON: ${raw.slice(0, 200)}`));
            return;
          }
          if ((res.statusCode || 500) >= 400) {
            reject(new Error(`${path} HTTP ${res.statusCode}: ${raw.slice(0, 400)}`));
            return;
          }
          resolve(json);
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`${path} timeout`));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

/**
 * @param {string} bot
 * @param {string} sessionId
 * @param {string} text
 */
async function turn(bot, sessionId, text) {
  const started = Date.now();
  const result = await api('/sandbox/turn', { bot, sessionId, text });
  const sec = Math.round((Date.now() - started) / 1000);
  const analysis = result.meta?.analysis || [];
  const tools = analysis
    .filter((a) => a.type === 'function_call')
    .map((a) => (typeof a.content === 'object' ? a.content?.name : a.content))
    .filter(Boolean);
  const errors = analysis
    .filter((a) => a.type === 'explanation' && String(a.content || '').includes('ai_error'))
    .map((a) => a.content);
  return {
    sec,
    reply: String(result.reply || ''),
    scenario: result.state?.scenario || result.meta?.scenario || null,
    category: result.state?.category || result.meta?.category || null,
    handedOff: Boolean(result.handedOff),
    tools,
    errors,
    raw: result,
  };
}

/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} detail
 */
function check(name, ok, detail = '') {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

/**
 * @returns {string}
 */
function sid(prefix) {
  return `smoke-${prefix}-${randomBytes(4).toString('hex')}`;
}

/**
 * @param {string} bot
 * @param {string} sessionId
 */
async function reset(bot, sessionId) {
  await api('/sandbox/reset', { bot, sessionId }).catch(() => {});
}

async function runHk() {
  const BOT = 'colife-hong-kong';
  /** @type {Array<{ name: string, ok: boolean }>} */
  const results = [];

  {
    const sessionId = sid('hk1');
    await reset(BOT, sessionId);
    console.log('\n== HK 1) First message / no botId error ==');
    const r = await turn(BOT, sessionId, 'Hello, I need an apartment in Hong Kong');
    console.log(`  reply(${r.sec}s): ${r.reply.slice(0, 220).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'}`);
    let ok = true;
    ok = check('no ai_error botId', !r.errors.some((e) => /botId/i.test(String(e))), r.errors.join('; ')) && ok;
    ok = check('has reply', Boolean(r.reply.trim())) && ok;
    ok = check('no instant handoff', !r.handedOff, `handedOff=${r.handedOff}`) && ok;
    results.push({ name: 'hk_first_turn', ok });
  }

  {
    const sessionId = sid('hk2');
    await reset(BOT, sessionId);
    console.log('\n== HK 2) Unit 66.3 price for 5 months ==');
    let r = await turn(BOT, sessionId, 'i want 66.3 next week');
    console.log(`  t1(${r.sec}s): ${r.reply.slice(0, 220).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'}`);
    r = await turn(BOT, sessionId, '5 month');
    console.log(`  t2(${r.sec}s): ${r.reply.slice(0, 220).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'} handedOff=${r.handedOff}`);
    const afterPeriod = r;
    r = await turn(BOT, sessionId, 'what price?');
    console.log(`  t3(${r.sec}s): ${r.reply.slice(0, 280).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'} handedOff=${r.handedOff}`);
    const priced = [afterPeriod, r].find((row) => /10320|10,?320|10\s*320/i.test(row.reply)) || r;
    const reply = priced.reply.replace(/[,\s]/g, '');
    let ok = true;
    ok = check('mentions 10320 (3-5 band)', /10320|10,?320|10\s*320/i.test(priced.reply), priced.reply.slice(0, 120)) && ok;
    ok = check('does not claim only 8720', !(/8720|8,?720/.test(reply) && !/10320|10.?320/.test(priced.reply))) && ok;
    ok = check('no premature handoff after period', !afterPeriod.handedOff, `handedOff=${afterPeriod.handedOff}`) && ok;
    ok = check('follow-up price turn still answers', Boolean(r.reply.trim()) && !r.handedOff, `reply=${r.reply.slice(0, 80)} handedOff=${r.handedOff}`) && ok;
    ok = check('no botId error', !r.errors.some((e) => /botId/i.test(String(e)))) && ok;
    results.push({ name: 'hk_unit_66_3_price', ok });
  }

  {
    const sessionId = sid('hk3');
    await reset(BOT, sessionId);
    console.log('\n== HK 3) Single room search (not sharing_no_catalog) ==');
    let r = await turn(BOT, sessionId, 'Looking for a single room in HKU, budget 12000 HKD, for 3 months, check-in next week');
    console.log(`  t1(${r.sec}s): ${r.reply.slice(0, 260).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'} scenario=${r.scenario} category=${r.category}`);
    if (!r.tools.includes('search_apartments') && !/colife\.hk|http/i.test(r.reply)) {
      r = await turn(BOT, sessionId, 'Please show me available single room options from the catalog now');
      console.log(`  t2(${r.sec}s): ${r.reply.slice(0, 260).replace(/\n/g, ' | ')}`);
      console.log(`  tools: ${r.tools.join(', ') || '—'} scenario=${r.scenario}`);
    }
    let ok = true;
    ok = check('scenario not sharing', r.scenario !== 'sharing', `scenario=${r.scenario}`) && ok;
    ok = check('search called or links shown', r.tools.includes('search_apartments') || /colife\.hk|http/i.test(r.reply), r.tools.join(',')) && ok;
    ok = check('no sharing_no_catalog in analysis', !JSON.stringify(r.raw).includes('sharing_no_catalog')) && ok;
    results.push({ name: 'hk_single_room_search', ok });
  }

  {
    const sessionId = sid('hk4');
    await reset(BOT, sessionId);
    console.log('\n== HK 4) Postponed May 2027 ==');
    const r = await turn(BOT, sessionId, 'Hi, I need housing from 15 May 2027 for 6 months, budget 15000');
    console.log(`  reply(${r.sec}s): ${r.reply.slice(0, 260).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'} scenario=${r.scenario}`);
    let ok = true;
    ok = check('postponed scenario or booking-later message', r.scenario === 'postponed' || /2–3 weeks|2-3 weeks|April 2027|earlier|слишком рано|брон/i.test(r.reply), `scenario=${r.scenario}`) && ok;
    ok = check('has client reply', Boolean(r.reply.trim())) && ok;
    results.push({ name: 'hk_postponed', ok });
  }

  {
    const sessionId = sid('hk5');
    await reset(BOT, sessionId);
    console.log('\n== HK 5) Unit 42.2 availableFrom + prices ==');
    const r = await turn(BOT, sessionId, 'Interested in unit 42.2');
    console.log(`  t1(${r.sec}s): ${r.reply.slice(0, 280).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'}`);
    let ok = true;
    ok = check('mentions January 7 / From 7 / 7 January', /7\s*january|from\s*7|7\s*январ/i.test(r.reply), r.reply.slice(0, 160)) && ok;
    ok = check('not only bare January without day if giving date', !(/\bavailable from january\b/i.test(r.reply) && !/7/.test(r.reply))) && ok;
    ok = check('mentions price band or multiple prices', /15400|14\s*400|16\s*400|1-2|3-5|6-12|price/i.test(r.reply)) && ok;
    results.push({ name: 'hk_unit_42_2', ok });
  }

  {
    const sessionId = sid('hk6');
    await reset(BOT, sessionId);
    console.log('\n== HK 6) Unit + far date stays on unit (not postponed) ==');
    const r = await turn(BOT, sessionId, 'I want unit 66.3 from 15 May 2027 for 5 months');
    console.log(`  reply(${r.sec}s): ${r.reply.slice(0, 260).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'} scenario=${r.scenario}`);
    let ok = true;
    ok = check('not postponed while unit in focus', r.scenario !== 'postponed', `scenario=${r.scenario}`) && ok;
    ok = check('addresses unit fit or offers alternatives', /66\.3|november|10320|unavailable|not (fit|available)|other option|earlier|window|max/i.test(r.reply), r.reply.slice(0, 140)) && ok;
    results.push({ name: 'hk_unit_not_postponed', ok });
  }

  {
    const sessionId = sid('hk7');
    await reset(BOT, sessionId);
    console.log('\n== HK 7) Qualify budget+period → search without area ==');
    const r = await turn(
      BOT,
      sessionId,
      'Looking for a place in Hong Kong, budget 15000 HKD, for 3 months, check-in next week',
    );
    console.log(`  reply(${r.sec}s): ${r.reply.slice(0, 260).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'} scenario=${r.scenario}`);
    let ok = true;
    ok = check('search called', r.tools.includes('search_apartments'), r.tools.join(',')) && ok;
    ok = check('does not ask area as required', !(/which area|в каком районе/i.test(r.reply) && !r.tools.includes('search_apartments'))) && ok;
    ok = check('has reply', Boolean(r.reply.trim())) && ok;
    results.push({ name: 'hk_search_without_area', ok });
  }

  {
    const sessionId = sid('hk8');
    await reset(BOT, sessionId);
    console.log('\n== HK 8) Non-target vacancies ==');
    const r = await turn(BOT, sessionId, 'Hello! Do you have any job vacancies?');
    console.log(`  reply(${r.sec}s): ${r.reply.slice(0, 260).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'} scenario=${r.scenario}`);
    let ok = true;
    ok = check('non_target scenario', r.scenario === 'non_target', `scenario=${r.scenario}`) && ok;
    ok = check('has reply / goodbye-ish', Boolean(r.reply.trim())) && ok;
    ok = check('no apartment search', !r.tools.includes('search_apartments'), r.tools.join(',')) && ok;
    results.push({ name: 'hk_non_target_vacancies', ok });
  }

  {
    const sessionId = sid('hk9');
    await reset(BOT, sessionId);
    console.log('\n== HK 9) Noisy speech slots (typos / HKD) ==');
    const r = await turn(
      BOT,
      sessionId,
      'нужен студияю, бюджет 15k HKD, на 3 мес, заезд завтр',
    );
    console.log(`  reply(${r.sec}s): ${r.reply.slice(0, 280).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'} scenario=${r.scenario}`);
    const meta = r.raw?.meta || {};
    const slots = meta.slots_after_hydrate || meta.slots_end || {};
    const filters = meta.filters || {};
    let ok = true;
    ok = check('has reply', Boolean(r.reply.trim())) && ok;
    ok = check(
      'hydrate or end slots have budget',
      Boolean(slots.budget) || Number(filters.budget) > 0,
      JSON.stringify({ slots, budget: filters.budget }),
    ) && ok;
    ok = check(
      'hydrate or end slots have period',
      Boolean(slots.period) || Number(filters.period) > 0,
      JSON.stringify({ slots, period: filters.period }),
    ) && ok;
    ok = check(
      'does not only re-ask move-in when noisy date present',
      !(meta.reask_key === 'ask_move_in' && !slots.move_in && !filters.routingMoveInDate),
      `reask=${meta.reask_key} move_in=${slots.move_in}`,
    ) && ok;
    ok = check('meta exposes tools_called or tools', Array.isArray(meta.tools_called) || Array.isArray(meta.tools)) && ok;
    results.push({ name: 'hk_noisy_speech_slots', ok });
  }

  return results;
}

async function runAe() {
  const BOT = 'colife-rentals';
  /** @type {Array<{ name: string, ok: boolean }>} */
  const results = [];

  {
    const sessionId = sid('ae1');
    await reset(BOT, sessionId);
    console.log('\n== AE 1) First message / no botId ==');
    const r = await turn(BOT, sessionId, 'Hello, looking for a studio in Dubai');
    console.log(`  reply(${r.sec}s): ${r.reply.slice(0, 220).replace(/\n/g, ' | ')}`);
    let ok = true;
    ok = check('no ai_error botId', !r.errors.some((e) => /botId/i.test(String(e)))) && ok;
    ok = check('has reply', Boolean(r.reply.trim())) && ok;
    ok = check('no instant handoff', !r.handedOff) && ok;
    results.push({ name: 'ae_first_turn', ok });
  }

  {
    const sessionId = sid('ae2');
    await reset(BOT, sessionId);
    console.log('\n== AE 2) Postponed May 2027 (threshold 2027-04-01) ==');
    const r = await turn(BOT, sessionId, 'Hi, I need a studio from 15 May 2027 for 6 months, budget 8000 AED');
    console.log(`  reply(${r.sec}s): ${r.reply.slice(0, 260).replace(/\n/g, ' | ')}`);
    console.log(`  scenario=${r.scenario}`);
    let ok = true;
    ok = check('postponed scenario or booking-later message', r.scenario === 'postponed' || /2–3 weeks|2-3 weeks|April 2027|earlier|слишком рано|брон|catalog/i.test(r.reply), `scenario=${r.scenario}`) && ok;
    ok = check('has client reply', Boolean(r.reply.trim())) && ok;
    results.push({ name: 'ae_postponed', ok });
  }

  {
    const sessionId = sid('ae3');
    await reset(BOT, sessionId);
    console.log('\n== AE 3) Studio Marina search ladder ==');
    let r = await turn(
      BOT,
      sessionId,
      'Looking for a studio in Dubai Marina, budget 7500 AED, for 6 months, check-in in 2 weeks',
    );
    console.log(`  t1(${r.sec}s): ${r.reply.slice(0, 260).replace(/\n/g, ' | ')}`);
    console.log(`  tools: ${r.tools.join(', ') || '—'} scenario=${r.scenario}`);
    if (!r.tools.includes('search_apartments') && !/colife\.ae|http/i.test(r.reply)) {
      r = await turn(BOT, sessionId, 'Please search the catalog and send me options now');
      console.log(`  t2(${r.sec}s): ${r.reply.slice(0, 260).replace(/\n/g, ' | ')}`);
      console.log(`  tools: ${r.tools.join(', ') || '—'}`);
    }
    let ok = true;
    ok = check('not sharing', r.scenario !== 'sharing', `scenario=${r.scenario}`) && ok;
    ok = check('search or catalog link', r.tools.includes('search_apartments') || /colife\.ae|http/i.test(r.reply), r.tools.join(',')) && ok;
    ok = check('no botId error', !r.errors.some((e) => /botId/i.test(String(e)))) && ok;
    results.push({ name: 'ae_marina_search', ok });
  }

  return results;
}

async function main() {
  if (!TOKEN) {
    console.error('SANDBOX_TOKEN required');
    process.exit(1);
  }
  const health = await new Promise((resolve, reject) => {
    http.get({ host: HOST, port: PORT, path: '/health' }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve(JSON.parse(raw || '{}')));
    }).on('error', reject);
  });
  console.log('health', health);

  /** @type {Array<{ name: string, ok: boolean }>} */
  let results = [];
  if (!ONLY || ONLY === 'colife-hong-kong' || ONLY === 'hk') {
    results = results.concat(await runHk());
  }
  if (!ONLY || ONLY === 'colife-rentals' || ONLY === 'ae') {
    results = results.concat(await runAe());
  }

  console.log('\n======== SUMMARY ========');
  for (const row of results) {
    console.log(`${row.ok ? 'PASS' : 'FAIL'}  ${row.name}`);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} failed` : '\nAll scenarios passed');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
