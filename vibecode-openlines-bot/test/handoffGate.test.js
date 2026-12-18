import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogState } from '../lib/state.js';
import { handoffSearchGate, executeTool, searchFiltersReady } from '../lib/tools.js';
import { hydrateStateFromText } from '../lib/scenarios.js';
import { setApartmentsCache } from '../lib/catalog.js';
import { warmTestHandbooks } from './helpers.js';

warmTestHandbooks();

const sample = [
  {
    uid: '1',
    apartmentId: 1,
    title: 'Studio, Test, JVC',
    link: 'https://colife.ae/catalog/tproduct/1',
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6599,
    priceVariants: [{ period: '1 month', price: '6599' }],
    text: 'Studio in JVC',
  },
];

test('gate blocks leave before any search', () => {
  const state = createDialogState();
  state.budget = 7000;
  state.period = 1;
  const gated = handoffSearchGate(state);
  assert.equal(gated?.error, 'search_required');
});

test('gate allows terminal scenarios without search', () => {
  const state = createDialogState();
  state.activeScenario = 'postponed';
  state.extras.routedByCode = true;
  assert.equal(handoffSearchGate(state), null);
  const modelOnly = createDialogState();
  modelOnly.activeScenario = 'postponed';
  assert.equal(handoffSearchGate(modelOnly)?.error, 'terminal_not_code_routed');
});

test('gate blocks after first not_found until flex + retry', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  const runtime = { pendingAnswers: [], pendingHandoff: null };

  const miss = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 1000, period: 1 },
    runtime,
  );
  assert.equal(miss.error, 'not_found');
  assert.equal(state.searchAttempts, 1);
  assert.equal(state.extras.lastSearchNotFound, true);

  assert.equal(handoffSearchGate(state)?.error, 'flex_required');

  const leaveBlocked = await executeTool(state, 'leave_chat', { reason: 'early' }, runtime);
  assert.equal(leaveBlocked.blocked, true);

  const notifyBlocked = await executeTool(
    state,
    'make_answer',
    { text: 'Connecting you to a specialist now.' },
    runtime,
  );
  assert.equal(notifyBlocked.blocked, true);
  assert.deepEqual(runtime.pendingAnswers, []);

  hydrateStateFromText(state, 'ok I can do 7000');
  assert.equal(state.extras.flexApplied, true);
  assert.equal(handoffSearchGate(state)?.error, 'search_retry_required');

  const retry = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1 },
    runtime,
  );
  assert.ok(retry.apartments?.length || retry.error === 'not_found');
  assert.equal(state.searchAttempts, 2);
  assert.equal(handoffSearchGate(state), null);
});

test('gate allows leave when offers were already shown', () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.transcript = ['User: ок, спасибо'];
  assert.equal(handoffSearchGate(state), null);
});

test('gate asks offer feedback on bare reject before next search', () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.excludeIds = [1];
  state.transcript = ['User: нет'];
  assert.equal(handoffSearchGate(state)?.error, 'offer_feedback_required');
});

test('gate requires next search after reject feedback', () => {
  const state = createDialogState();
  state.searchAttempts = 1;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.excludeIds = [1];
  state.extras.offerFeedbackDone = true;
  state.transcript = ['User: дорого'];
  assert.equal(handoffSearchGate(state)?.error, 'next_options_required');
});

test('gate requires flex after reject exhausts catalog', () => {
  const state = createDialogState();
  state.searchAttempts = 2;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.extras.lastSearchNotFound = true;
  state.transcript = ['User: нет'];
  assert.equal(handoffSearchGate(state)?.error, 'flex_required');
});

test('gate allows leave after flex retry still empty', () => {
  const state = createDialogState();
  state.searchAttempts = 3;
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  state.extras.lastSearchNotFound = true;
  state.extras.flexApplied = true;
  state.extras.searchedAfterFlex = true;
  state.transcript = ['User: нет'];
  assert.equal(handoffSearchGate(state), null);
});

test('search_apartments requires budget before first offer', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const blocked = await executeTool(
    state,
    'search_apartments',
    { types: [0], period: 3 },
    runtime,
  );
  assert.equal(blocked.error, 'budget_required');
  assert.equal(state.searchAttempts || 0, 0);
});

test('not_found for move-in auto-searches +1 month and offers close dates', async () => {
  const catalog = [
    {
      apartmentId: 1,
      uid: 1,
      title: '3BR December',
      type: '3BR Apartment',
      area: 'Kennedy Town',
      link: 'https://colife.hk/tproduct/1',
      availableFrom: 'December',
      rentType: 'R2R',
      category: 'A',
      price: 27840,
      priceVariants: [{ period: '1-2 months', price: '27840' }],
    },
    {
      apartmentId: 2,
      uid: 2,
      title: 'Studio January',
      type: 'Studio',
      area: 'Sai Ying Pun',
      link: 'https://colife.hk/tproduct/2',
      availableFrom: 'From 11 January',
      rentType: 'R2R',
      category: 'A',
      price: 22900,
      priceVariants: [{ period: '1-2 months', price: '22900' }],
    },
  ];
  setApartmentsCache(catalog, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 25000;
  state.period = 1;
  state.apartmentType = 'apartment';
  state.types = [0, 1, 2, 3];
  state.routingMoveInDate = '21-12-2026';
  state.excludeIds = [1];
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    {
      price: 25000,
      period: 1,
      types: [0, 1, 2, 3],
      move_in_date: '21-12-2026',
      exclude_ids: [1],
    },
    runtime,
  );
  assert.equal(hit.dateFlexPlusMonth, true);
  assert.equal(hit.flexMoveIn, '21-01-2027');
  assert.ok((hit.apartments || []).some((row) => /studio/i.test(String(row.apartment?.type || ''))));
  assert.match(hit.agentInstruction || '', /close to their move-in|\+1 month/i);
  assert.equal(state.extras.flexApplied, true);
});

test('apartment intent searches studio–3BR pool; specific 3br stays [3]', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 20000;
  state.period = 1;
  state.apartmentType = 'apartment';
  state.types = [];
  state.routingMoveInDate = '18-12-2026';
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  await executeTool(
    state,
    'search_apartments',
    { price: 20000, period: 1, types: [0], move_in_date: '18-12-2026' },
    runtime,
  );
  assert.deepEqual(state.types, [0, 1, 2, 3]);

  const three = createDialogState();
  three.extras.portalId = 1;
  three.budget = 40000;
  three.period = 1;
  three.apartmentType = '3_bedroom';
  three.types = [3];
  three.routingMoveInDate = '18-12-2026';
  await executeTool(
    three,
    'search_apartments',
    { price: 40000, period: 1, types: [0, 1, 2, 3], move_in_date: '18-12-2026' },
    runtime,
  );
  assert.deepEqual(three.types, [3]);

  const oob = createDialogState();
  oob.extras.portalId = 1;
  oob.budget = 20000;
  oob.period = 1;
  oob.apartmentType = 'apartment';
  oob.category = 'out_of_budget';
  oob.activeScenario = 'out_of_budget';
  oob.types = [2];
  oob.routingMoveInDate = '18-12-2026';
  await executeTool(
    oob,
    'search_apartments',
    { price: 20000, period: 1, types: [2], move_in_date: '18-12-2026' },
    runtime,
  );
  assert.deepEqual(oob.types, [2]);

  const offer = await import('../lib/answerGuard.js').then((m) => m.guardMakeAnswer(
    state,
    'Here are some options:\n- Single Room, Jordan - 9520\nDo any work?',
    { searchedThisTurn: true, lastSearchCount: 3 },
  ));
  assert.equal(offer.ok, false);
  assert.equal(offer.error, 'apartment_only_no_room');
});

test('search_apartments keeps Matches only from min on apartment not_found', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 1000;
  state.period = 1;
  state.types = [0];
  state.apartmentType = 'apartment';
  state.routingMoveInDate = '18-12-2026';
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const miss = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 1000, period: 1 },
    runtime,
  );
  assert.equal(miss.error, 'not_found');
  assert.match(
    miss.agentInstruction || '',
    /Do NOT hand off yet|Matches only from|\+1 month|date \(and \+1 month retry\)/i,
  );
  assert.match(miss.agentInstruction || '', /whole apartment|do NOT suggest room/i);
});

test('search_apartments keeps shown units excluded even if model clears exclude_ids', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  state.budget = 7000;
  state.period = 1;
  state.types = [0];
  state.excludeIds = [1];
  state.shownLinks = ['https://colife.ae/catalog/tproduct/1'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const hit = await executeTool(
    state,
    'search_apartments',
    { area: ['JVC'], types: [0], price: 7000, period: 1, exclude_ids: [] },
    runtime,
  );
  assert.ok((hit.apartments || []).every((row) => Number(row.apartment?.apartmentId) !== 1));
  assert.ok(state.excludeIds.includes(1));
});

test('unit in focus blocks leave even when unit link was shown', () => {
  const state = createDialogState();
  state.unitNumber = '72.1';
  state.unitLookupStatus = 'found';
  state.shownLinks = ['https://colife.hk/x'];
  state.transcript = ['User: 5 month'];
  const gated = handoffSearchGate(state);
  assert.equal(gated?.error, 'unit_in_focus');
  state.transcript = ['User: please connect me to an operator'];
  assert.equal(handoffSearchGate(state), null);
});

test('unit in focus allows leave on booking confirmation', () => {
  const state = createDialogState();
  state.unitNumber = '72.1';
  state.unitLookupStatus = 'found';
  state.shownLinks = ['https://colife.hk/x'];
  state.transcript = ['User: хочу забронировать'];
  assert.equal(handoffSearchGate(state), null);
});

test('corporate does not force catalog search filters', () => {
  const state = createDialogState();
  state.activeScenario = 'corporate_accommodation';
  state.category = 'corporate_accommodation';
  state.budget = 20000;
  state.period = 6;
  state.types = [0];
  assert.equal(searchFiltersReady(state), false);
});

test('searchFiltersReady requires type unless unit in focus', () => {
  const state = createDialogState();
  state.budget = 15000;
  state.period = 3;
  assert.equal(searchFiltersReady(state), false);
  state.types = [0];
  assert.equal(searchFiltersReady(state), true);
  const withUnit = createDialogState();
  withUnit.budget = 15000;
  withUnit.period = 3;
  withUnit.unitNumber = '66.3';
  withUnit.unitLookupStatus = 'not_found';
  assert.equal(searchFiltersReady(withUnit), true);
});

test('two empty searches without client flex still require flex', async () => {
  setApartmentsCache(sample, 1);
  const state = createDialogState();
  state.extras.portalId = 1;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  await executeTool(state, 'search_apartments', { area: ['JVC'], types: [0], price: 1000, period: 1 }, runtime);
  await executeTool(state, 'search_apartments', { area: ['JVC'], types: [0], price: 1000, period: 1 }, runtime);
  assert.equal(state.searchAttempts, 2);
  assert.equal(state.extras.flexApplied, undefined);
  assert.equal(handoffSearchGate(state)?.error, 'flex_required');
});

test('corporate leave does not require catalog search', async () => {
  const state = createDialogState();
  state.activeScenario = 'corporate_accommodation';
  state.category = 'corporate_accommodation';
  state.transcript = ['User: company housing for 10 people'];
  assert.equal(handoffSearchGate(state)?.error, 'corporate_handoff_reason_required');
  assert.equal(
    handoffSearchGate(state, 'передаю специалисту по корпоративному размещению'),
    null,
  );
  const runtime = { pendingAnswers: ['Подключаю специалиста Colife.'], pendingHandoff: null };
  const leave = await executeTool(
    state,
    'leave_chat',
    { reason: 'передаю специалисту по корпоративному размещению' },
    runtime,
  );
  assert.equal(leave.left, true);
});
