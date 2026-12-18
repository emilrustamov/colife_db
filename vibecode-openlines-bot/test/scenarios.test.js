import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogState } from '../lib/state.js';
import {
  activateScenario,
  clampToOneQuestion,
  clampToMaxQuestions,
  enrichStateForLeave,
  extractUnitNumber,
  hydrateStateFromText,
  computePostponedFromDate,
  isBareGreeting,
  needsOpeningGreeting,
  greetingIntroOnly,
  mergeOpeningGreeting,
  isPostponedMoveIn,
  languageSourceText,
  looksLikeAffirmative,
  looksLikeNegative,
  looksLikeNonTarget,
  looksLikeRobotTemplate,
  looksLikeRoomRequest,
  looksLikeShortTerm,
  looksLikeTenantIssue,
  prepareClientAnswer,
  resolveApartmentType,
  stayDurationFromPeriod,
  stripLeadingGreetingOpener,
} from '../lib/scenarios.js';
import { setApartmentsCache } from '../lib/catalog.js';
import { buildUnitQuote, ensureUnitCatalogLookup, executeTool, handoffSearchGate } from '../lib/tools.js';
import { unitFitsMoveIn } from '../lib/searchApartment.js';
import { warmTestHandbooks } from './helpers.js';

warmTestHandbooks();

test('tproduct link and adults+child hydrate unit focus and family', () => {
  assert.equal(
    extractUnitNumber(
      'https://colife.hk/tproduct/791862827053-single-room-bowring-st-jordan 2 adults+ 1 child',
    ),
    '791862827053',
  );
  setApartmentsCache(
    [
      {
        uid: '791862827053',
        apartmentId: 791862827053,
        unitNumber: '150',
        sku: '150',
        title: 'Single Room, Bowring St, Jordan',
        type: 'Single room',
        area: 'Jordan',
        link: 'https://colife.hk/tproduct/791862827053-single-room-bowring-st-jordan',
        availableFrom: 'December',
        price: 9520,
        priceVariants: [{ period: '1-2 months', price: '9520' }],
        text: '',
      },
    ],
    2,
  );
  const state = createDialogState();
  state.extras.botDbId = 2;
  state.extras.portalId = 2;
  state.unitNumber = extractUnitNumber(
    'https://colife.hk/tproduct/791862827053-single-room-bowring-st-jordan 2 adults+ 1 child',
  );
  const hit = ensureUnitCatalogLookup(state);
  assert.ok(hit);
  assert.equal(state.unitLookupStatus, 'found');
  assert.equal(state.unitNumber, '150');
  hydrateStateFromText(state, 'https://colife.hk/tproduct/791862827053-single-room-bowring-st-jordan 2 adults+ 1 child', {
    postponedFromDate: '2027-04-18',
  });
  assert.equal(state.residents, 'family');
  const missing = createDialogState();
  missing.extras.botDbId = 2;
  missing.extras.portalId = 2;
  missing.unitNumber = extractUnitNumber(
    'https://colife.hk/tproduct/964912417122-single-room-27-paterson-st-causeway-bay',
  );
  assert.equal(missing.unitNumber, '964912417122');
  assert.equal(ensureUnitCatalogLookup(missing), null);
  assert.equal(missing.unitLookupStatus, 'not_found');
});

test('room request ignores N-bedroom apartments', () => {
  assert.equal(looksLikeRoomRequest('I want a master-room from 20 november'), true);
  assert.equal(
    looksLikeRoomRequest(
      'looking for a room with a view so 1 bedroom I have a dog',
    ),
    false,
  );
  assert.equal(looksLikeRoomRequest('2 bedroom in marina'), false);
});

test('specific unit with ensuite room stays off sharing route', () => {
  const state = createDialogState();
  hydrateStateFromText(state, 'Interested in ensuite room unit 42.2 in Causeway Bay');
  assert.equal(state.unitNumber, '42.2');
  assert.notEqual(state.activeScenario, 'sharing');
  assert.notEqual(state.apartmentType, 'room');

  const withUnit = createDialogState();
  withUnit.unitNumber = '42.2';
  withUnit.unitLookupStatus = 'found';
  hydrateStateFromText(withUnit, 'Yes, ensuite room please for 2 months');
  assert.notEqual(withUnit.activeScenario, 'sharing');
});

test('robot template matches Colife Hong Kong manager', () => {
  assert.equal(
    looksLikeRobotTemplate(
      'Hello, I am Colife Hong Kong manager. Please confirm unit 72.1 request.',
    ),
    true,
  );
});

test('activate_scenario blocks sharing when unit is confirmed', async () => {
  const state = createDialogState();
  state.unitNumber = '42.2';
  state.unitLookupStatus = 'found';
  state.extras.allowedScenarios = ['sharing', 'private_apartment', 'postponed'];
  const result = await executeTool(state, 'activate_scenario', { scenario: 'sharing' }, {
    pendingAnswers: [],
    pendingHandoff: null,
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'unit_in_focus');
});

test('activate_scenario blocks postponed when unit number present but not found', async () => {
  const state = createDialogState();
  state.unitNumber = '66.3';
  state.unitLookupStatus = 'not_found';
  state.extras.allowedScenarios = ['sharing', 'private_apartment', 'postponed'];
  const result = await executeTool(state, 'activate_scenario', { scenario: 'postponed' }, {
    pendingAnswers: [],
    pendingHandoff: null,
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'unit_in_focus');
});

test('weekly stay maps to 1-14 days', () => {
  assert.equal(stayDurationFromPeriod(0.5), '1-14_days');
  assert.equal(stayDurationFromPeriod(0.75), '15-29_days');
});

test('hydrate overwrites move-in and type from latest utterance', () => {
  const state = createDialogState();
  hydrateStateFromText(state, '1 bedroom next week');
  assert.deepEqual(state.types, [1]);
  assert.equal(state.apartmentType, '1_bedroom');
  assert.ok(state.routingMoveInDate);

  hydrateStateFromText(state, '2 bedroom for 3 months');
  assert.deepEqual(state.types, [2]);
  assert.equal(state.apartmentType, '2_bedroom');
  assert.equal(state.period, 3);
});

test('hydrate ignores dashed quote of previous bot message', () => {
  const state = createDialogState();
  hydrateStateFromText(
    state,
    [
      '------------------------------------------------------',
      'Unit 833.1 is available only from 22 December, so it won’t be available for a move-in next Monday.',
      '------------------------------------------------------',
      'No I cannot wait that longer will good if you can help me with other options 3-4 months I ll be here 1BH or studio my budget is 8500 to 9000AED',
    ].join('\n'),
  );
  assert.ok(Number(state.budget) >= 8500);
  assert.ok(Number(state.period) >= 3);
  assert.ok((state.types || []).length >= 1);
  assert.notEqual(state.activeScenario, 'postponed');
});

test('non_target scenario sets category for CRM leave snapshot', () => {
  const state = createDialogState();
  activateScenario(state, 'non_target');
  assert.equal(state.category, 'non_target');
  enrichStateForLeave(state);
  assert.equal(state.extras.leaveSnapshot.category, 'non_target');
});

test('language source ignores robot RU wrapper', () => {
  const robot =
    '[B]Отправлено роботом[/B] Hello, my name is Elizabeth, I am Colife Dubai manager! We have received your apartment request from Bayut for unit 7.1 Please confirm us if we should keep your request open and continue processing it. | [Yes] | [No, thanks]';
  assert.equal(languageSourceText(robot), null);
  assert.equal(languageSourceText(`${robot} Yes`), 'Yes');
  assert.equal(languageSourceText('english please'), 'english please');
});

test('leave snapshot keeps room when sharing without types', () => {
  const state = createDialogState();
  hydrateStateFromText(state, 'master-room next week 4k');
  enrichStateForLeave(state);
  assert.equal(state.activeScenario, 'sharing');
  assert.equal(state.extras.leaveSnapshot.apartment_type, 'room');
});

test('stale types do not overwrite sharing room on leave', () => {
  const state = createDialogState();
  state.types = [1];
  state.apartmentType = 'room';
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  enrichStateForLeave(state);
  assert.equal(state.extras.leaveSnapshot.apartment_type, 'room');
});

test('sharing lead searches Single/Ensuite pool not apartments', async () => {
  setApartmentsCache(
    [
      {
        apartmentId: 10,
        uid: 10,
        title: 'Single Room Test',
        type: 'Single room',
        area: 'Jordan',
        link: 'https://colife.hk/tproduct/10',
        availableFrom: 'December',
        rentType: 'R2R',
        category: 'A',
        price: 9000,
        priceVariants: [{ period: '1-2 months', price: '9000' }],
      },
      {
        apartmentId: 1,
        uid: 1,
        title: 'Studio Test',
        type: 'Studio',
        area: 'Central',
        link: 'https://colife.hk/tproduct/1',
        availableFrom: 'December',
        rentType: 'R2R',
        category: 'A',
        price: 20000,
        priceVariants: [{ period: '1-2 months', price: '20000' }],
      },
    ],
    1,
  );
  const state = createDialogState();
  state.extras.portalId = 1;
  activateScenario(state, 'sharing');
  state.apartmentType = 'room';
  state.budget = 15000;
  state.period = 1;
  state.routingMoveInDate = '18-12-2026';
  const runtime = { pendingAnswers: [] };
  const search = await executeTool(
    state,
    'search_apartments',
    { price: 15000, period: 1, types: [], move_in_date: '18-12-2026' },
    runtime,
  );
  assert.deepEqual(state.types, [10, 11]);
  assert.ok((search.apartments || []).length >= 1);
  assert.ok((search.apartments || []).every((row) => /single|ensuite/i.test(String(row.apartment?.type || ''))));
  const min = await executeTool(state, 'get_min_price', { types: [] }, runtime);
  assert.equal(min.error, undefined);
  assert.ok(Number(min.min_price) > 0);
});

test('postponed threshold and unit availability fit', () => {
  assert.equal(computePostponedFromDate(new Date(2026, 11, 17)), '2027-04-18');
  assert.equal(isPostponedMoveIn('15-05-2027', '2027-04-18'), true);
  assert.equal(isPostponedMoveIn('15-03-2027', '2027-04-18'), false);
  assert.equal(isPostponedMoveIn('18-04-2027', '2027-04-18'), false);
  assert.equal(isPostponedMoveIn('19-04-2027', '2027-04-18'), true);
  assert.equal(unitFitsMoveIn('2026-11-30', '23-11-2026').fits, false);
  assert.equal(unitFitsMoveIn('2026-11-20', '23-11-2026').fits, true);
  assert.equal(unitFitsMoveIn('', '23-11-2026').known, false);
});

test('unit in catalog blocks postponed auto-route on same turn', () => {
  setApartmentsCache(
    [
      {
        uid: '72',
        unitNumber: '72.1',
        title: 'Single Room 72.1',
        area: 'HKU',
        type: 'Single room',
        availableFrom: 'November',
        price: 9520,
        priceVariants: [{ period: '3-5 months', price: '10320' }],
        priceUnit: 'month',
        rentType: 'R2R',
        category: 'A',
        link: 'https://colife.hk/x',
      },
    ],
    2,
  );
  const state = createDialogState();
  state.extras.portalId = 2;
  state.extras.postponedFromDate = '2027-04-01';
  state.unitNumber = '72.1';
  ensureUnitCatalogLookup(state);
  hydrateStateFromText(state, 'unit 72.1 from 15 May 2027 for 5 months', {
    postponedFromDate: '2027-04-01',
  });
  assert.equal(state.unitLookupStatus, 'found');
  assert.notEqual(state.activeScenario, 'postponed');
  state.period = 5;
  const quote = buildUnitQuote(state, ensureUnitCatalogLookup(state));
  assert.equal(quote.priceForPeriod, 10320);
});

test('unit number in text blocks postponed even when catalog miss', () => {
  setApartmentsCache([], 2);
  const state = createDialogState();
  state.extras.portalId = 2;
  state.extras.postponedFromDate = '2027-04-01';
  hydrateStateFromText(state, 'I want unit 66.3 from 15 May 2027 for 5 months', {
    postponedFromDate: '2027-04-01',
  });
  assert.equal(state.unitNumber, '66.3');
  assert.notEqual(state.unitLookupStatus, 'found');
  assert.notEqual(state.activeScenario, 'postponed');
});

test('vacancies and cooperation route to non_target in hydrate', () => {
  assert.equal(looksLikeNonTarget('здравствуйте! какие у вас есть вакансии?'), true);
  assert.equal(looksLikeNonTarget('здравствуйте! рассматриваете сотрудничества?'), true);
  assert.equal(looksLikeNonTarget('please can you send me open vacations?'), true);
  assert.equal(looksLikeNonTarget('no, im searching for a job'), true);
  assert.equal(looksLikeNonTarget('looking for vacation rental next week'), false);
  const state = createDialogState();
  hydrateStateFromText(state, 'Hello, any job vacancies?');
  assert.equal(state.activeScenario, 'non_target');
  assert.equal(state.category, 'non_target');
  const job = createDialogState();
  hydrateStateFromText(job, 'hello please can you send me open vacations?');
  assert.equal(job.activeScenario, 'non_target');
  assert.equal(job.category, 'non_target');
});

test('short_term routes when allowed for HK', () => {
  assert.equal(looksLikeShortTerm('на неделю'), true);
  assert.equal(looksLikeShortTerm('weekly rental'), true);

  const blocked = createDialogState();
  blocked.extras.allowedScenarios = ['postponed', 'sharing', 'non_target'];
  const blockedAct = activateScenario(blocked, 'short_term', blocked.extras.allowedScenarios);
  assert.equal(blockedAct.ok, false);

  const allowed = createDialogState();
  allowed.extras.allowedScenarios = ['postponed', 'sharing', 'short_term', 'non_target'];
  const ok = activateScenario(allowed, 'short_term', allowed.extras.allowedScenarios);
  assert.equal(ok.ok, true);
  assert.equal(allowed.activeScenario, 'short_term');
});

test('tenant breakage routes to non_target and leave is allowed', async () => {
  assert.equal(looksLikeTenantIssue('Я живу у вас, поломка крана'), true);
  assert.equal(looksLikeTenantIssue('Я живу в Дубае и ищу квартиру'), false);
  assert.equal(looksLikeTenantIssue('у вас сайт не работает'), false);
  assert.equal(looksLikeTenantIssue('живу у вас, хочу ещё квартиру'), false);
  assert.equal(looksLikeTenantIssue('здравствуйте! у меня в квартире поломка'), true);
  const state = createDialogState();
  hydrateStateFromText(state, 'Я уже живу в вашей квартире, поломка — течёт вода');
  assert.equal(state.activeScenario, 'non_target');
  assert.equal(state.category, 'non_target');
  assert.equal(state.extras.tenantIssue, true);
  assert.equal(state.extras.routedByCode, true);
  assert.equal(handoffSearchGate(state), null);
  const runtime = {
    pendingAnswers: ['Спасибо за обращение, хорошего дня!'],
    pendingHandoff: null,
  };
  const leave = await executeTool(state, 'leave_chat', { reason: 'tenant_cs' }, runtime);
  assert.equal(leave.left, true);
});

test('tenant hints accumulate across turns', () => {
  const state = createDialogState();
  hydrateStateFromText(state, 'здравствуйте! поломка крана');
  assert.equal(state.extras.housingBreakageHint, true);
  hydrateStateFromText(state, 'я уже живу в вашей квартире');
  assert.equal(state.extras.tenantResidentHint, true);
  assert.equal(state.activeScenario, 'non_target');
  assert.equal(state.extras.tenantIssue, true);
});

test('May move-in before sharing routes postponed', () => {
  const state = createDialogState();
  state.extras.postponedFromDate = '2027-04-01';
  hydrateStateFromText(state, 'Need a master-room from 15 May 2027', {
    postponedFromDate: '2027-04-01',
  });
  assert.equal(state.activeScenario, 'postponed');
  assert.notEqual(state.activeScenario, 'sharing');
});

test('postponed step6: нет keeps far date, да exits to main', () => {
  assert.equal(looksLikeNegative('нет'), true);
  assert.equal(looksLikeAffirmative('да'), true);
  const keep = createDialogState();
  keep.activeScenario = 'postponed';
  keep.category = 'postponed';
  keep.routingMoveInDate = '20-05-2027';
  keep.extras.postponedFromDate = '2027-04-19';
  keep.extras.postponedNoticeSent = true;
  hydrateStateFromText(keep, 'нет', { postponedFromDate: '2027-04-19' });
  assert.equal(keep.extras.postponedKeepFar, true);
  assert.equal(keep.activeScenario, 'postponed');

  const earlier = createDialogState();
  earlier.activeScenario = 'postponed';
  earlier.category = 'postponed';
  earlier.routingMoveInDate = '20-05-2027';
  earlier.extras.postponedFromDate = '2027-04-19';
  earlier.extras.postponedNoticeSent = true;
  hydrateStateFromText(earlier, 'да', { postponedFromDate: '2027-04-19' });
  assert.equal(earlier.extras.postponedEarlierOk, true);
  assert.equal(earlier.activeScenario, null);
});

test('bare greeting and RU type titles in prepareClientAnswer', () => {
  assert.equal(isBareGreeting('привет'), true);
  assert.equal(isBareGreeting('Hello!'), true);
  assert.equal(isBareGreeting('привет, ищу студию'), false);
  const open = createDialogState();
  assert.equal(needsOpeningGreeting(open, 'привет'), true);
  assert.equal(needsOpeningGreeting(open, 'ищу квартиру'), true);
  assert.equal(needsOpeningGreeting(open, 'Looking for an apartment'), true);
  open.routingMoveInDate = '01-01-2027';
  assert.equal(needsOpeningGreeting(open, 'ищу квартиру'), true);
  assert.equal(
    greetingIntroOnly('Здравствуйте! Спасибо, что обратились в Colife! 😊 Когда вы планируете заехать?'),
    'Здравствуйте! Спасибо, что обратились в Colife! 😊',
  );
  assert.equal(
    mergeOpeningGreeting('Здравствуйте! Спасибо!', 'Минимальный срок — 30 дней. Подходит?'),
    'Здравствуйте! Спасибо!\n\nМинимальный срок — 30 дней. Подходит?',
  );
  assert.equal(
    mergeOpeningGreeting('Здравствуйте! Спасибо!', 'Здравствуйте! Спасибо!\n\nУже с intro'),
    'Здравствуйте! Спасибо!\n\nУже с intro',
  );
  assert.equal(
    mergeOpeningGreeting(
      'Hello! Thank you for contacting Colife Hong Kong! 😊',
      'Hello! To help you find the best accommodation, could you tell me your move-in date?',
    ),
    'Hello! Thank you for contacting Colife Hong Kong! 😊\n\nTo help you find the best accommodation, could you tell me your move-in date?',
  );
  assert.equal(stripLeadingGreetingOpener('Hello! To help you'), 'To help you');
  assert.equal(
    mergeOpeningGreeting('Здравствуйте! Спасибо!', 'Здравствуйте! Подскажите дату заезда?'),
    'Здравствуйте! Спасибо!\n\nПодскажите дату заезда?',
  );
  const out = prepareClientAnswer(
    'Single Room in Kennedy Town looks good. Ensuite Room too?',
    'ru',
  );
  assert.match(out, /личная комната/i);
  assert.match(out, /комната с санузлом/i);
  assert.doesNotMatch(out, /Single Room/i);
});

test('на 2 недели is short_term even with room request', () => {
  assert.equal(looksLikeShortTerm('ищу комнату на 2 недели, заезжаю послезавтра'), true);
  assert.equal(looksLikeRoomRequest('ищу комнату на 2 недели'), true);
  const state = createDialogState();
  hydrateStateFromText(state, 'ищу комнату на 2 недели, заезжаю послезавтра', {
    postponedFromDate: '2027-04-18',
  });
  assert.equal(state.activeScenario, 'short_term');
  assert.equal(state.apartmentType, 'room');
  assert.equal(state.period, 0.5);
  assert.equal(needsOpeningGreeting(state, 'ищу комнату на 2 недели, заезжаю послезавтра'), false);
});

test('short_term yes keeps room type and exits to sharing', () => {
  const state = createDialogState();
  hydrateStateFromText(state, 'ищу комнату на 2 недели, заезжаю послезавтра', {
    postponedFromDate: '2027-04-18',
  });
  assert.equal(state.activeScenario, 'short_term');
  assert.equal(state.apartmentType, 'room');
  state.activeScenario = 'short_term';
  state.category = 'short_term';
  hydrateStateFromText(state, 'да', { postponedFromDate: '2027-04-18' });
  assert.equal(state.period, 1);
  assert.equal(state.apartmentType, 'room');
  assert.equal(state.activeScenario, 'sharing');
  assert.equal(state.category, 'sharing');
  assert.equal(state.extras.shortTermAccepted, true);
  assert.equal(state.extras.shortTermNoticeSent, true);
  hydrateStateFromText(state, '17000', { postponedFromDate: '2027-04-18' });
  assert.notEqual(state.activeScenario, 'short_term');
  assert.equal(state.budget, 17000);
});

test('short_term not re-routed after accept when transcript has weeks', () => {
  const state = createDialogState();
  hydrateStateFromText(state, 'ищу комнату на 2 недели, заезжаю послезавтра', {
    postponedFromDate: '2027-04-18',
  });
  hydrateStateFromText(state, 'да', { postponedFromDate: '2027-04-18' });
  hydrateStateFromText(state, 'на месяц', { postponedFromDate: '2027-04-18' });
  assert.equal(state.extras.shortTermAccepted, true);
  assert.notEqual(state.activeScenario, 'short_term');
  hydrateStateFromText(state, 'комнату', { postponedFromDate: '2027-04-18' });
  hydrateStateFromText(state, '17000', { postponedFromDate: '2027-04-18' });
  assert.notEqual(state.activeScenario, 'short_term');
  assert.equal(state.period, 1);
});

test('room type still set when short_term already active', () => {
  const state = createDialogState();
  state.activeScenario = 'short_term';
  state.category = 'short_term';
  hydrateStateFromText(state, 'ищу комнату на 2 недели, заезжаю послезавтра', {
    postponedFromDate: '2027-04-18',
  });
  assert.equal(state.apartmentType, 'room');
});

test('ищу квартиру sets whole-apartment type and skips room ask', () => {
  const state = createDialogState();
  hydrateStateFromText(state, 'привет! ищу квартиру');
  assert.equal(state.apartmentType, 'apartment');
  hydrateStateFromText(state, 'через 2 недели на 3 месяца', {
    postponedFromDate: '2027-04-01',
  });
  assert.equal(state.period, 3);
  assert.notEqual(state.activeScenario, 'postponed');
  hydrateStateFromText(state, 'квартиру');
  assert.equal(state.apartmentType, 'apartment');
});

test('generic apartment intent stays apartment when search pool is studio–3BR', () => {
  const state = createDialogState();
  state.apartmentType = 'apartment';
  state.types = [0, 1, 2, 3];
  enrichStateForLeave(state);
  assert.equal(state.apartmentType, 'apartment');
  assert.equal(resolveApartmentType(state), 'apartment');

  state.types = [0];
  state.activeScenario = 'out_of_budget';
  assert.equal(resolveApartmentType(state), 'studio');
});

test('HK single/ensuite/room routes to sharing catalog search', async () => {
  assert.equal(looksLikeRoomRequest('I want a single room in HKU'), true);
  assert.equal(looksLikeRoomRequest('ensuite room Causeway Bay'), true);
  assert.equal(looksLikeRoomRequest('master-room in marina'), true);
  assert.equal(looksLikeRoomRequest('studio in Central'), false);
  const state = createDialogState();
  state.extras.botDbId = 0;
  hydrateStateFromText(state, 'single room next week budget 12000', {
    postponedFromDate: '2027-04-18',
  });
  assert.equal(state.activeScenario, 'sharing');
  assert.equal(state.apartmentType, 'single_room');
  assert.deepEqual(state.types, [10]);
  const activated = await executeTool(state, 'activate_scenario', { scenario: 'sharing' }, {
    pendingAnswers: [],
    pendingHandoff: null,
  });
  assert.equal(activated.ok, true);
  assert.equal(activated.activeScenario, 'sharing');
});

test('clampToOneQuestion keeps a single ask', () => {
  const multi =
    'To help me find options, could you please tell me:\n1. When are you planning to move in?\n2. What type of apartment?\n3. What is your budget?';
  const clamped = clampToOneQuestion(multi);
  assert.equal((clamped.match(/[?？]/g) || []).length, 1);
  assert.equal(/\n\s*2[\).:]/.test(clamped), false);
});

test('prepareClientAnswer allows up to two qualify asks', () => {
  const multi =
    'To help me find options, could you please tell me:\n1. When are you planning to move in?\n2. What type of apartment?\n3. What is your budget?';
  const two = clampToMaxQuestions(multi, 2);
  assert.equal((two.match(/[?？]/g) || []).length, 2);
  assert.match(two, /1\.\s*When/);
  assert.match(two, /2\.\s*What type/);
  assert.doesNotMatch(two, /3\.\s*What is your budget/);
  const prepared = prepareClientAnswer(multi);
  assert.equal((prepared.match(/[?？]/g) || []).length, 2);
  const compound =
    'Когда планируете заехать и на какой срок? Какой тип жилья и бюджет в месяц?';
  assert.equal((prepareClientAnswer(compound).match(/[?？]/g) || []).length, 2);
});
