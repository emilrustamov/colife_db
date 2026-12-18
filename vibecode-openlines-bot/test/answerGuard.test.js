import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectKnownFieldReask,
  explicitLanguageSwitch,
  guardMakeAnswer,
  isLanguageMismatch,
  looksLikeOfferReject,
  nextMissingQualifyNoticeKey,
  nextOobTypeDown,
  oobApartmentLadderExhausted,
  oobLeaveGate,
  sharingLeaveGate,
  unitFitLeaveGate,
} from '../lib/answerGuard.js';
import { createDialogState } from '../lib/state.js';
import { executeTool } from '../lib/tools.js';

test('nextOobTypeDown walks 3→2→1→studio', () => {
  assert.equal(nextOobTypeDown([3]), 2);
  assert.equal(nextOobTypeDown([2]), 1);
  assert.equal(nextOobTypeDown([1]), 0);
  assert.equal(nextOobTypeDown([0]), null);
  assert.equal(nextOobTypeDown([10]), null);
});

test('looksLikeOfferReject covers short no and not suitable', () => {
  assert.equal(looksLikeOfferReject('нет'), true);
  assert.equal(looksLikeOfferReject('No'), true);
  assert.equal(looksLikeOfferReject('не подходит'), true);
  assert.equal(looksLikeOfferReject('another option please'), true);
  assert.equal(looksLikeOfferReject('connect me to operator'), false);
  assert.equal(looksLikeOfferReject('да'), false);
});

test('hasOfferRejectReason detects price/area in reject', async () => {
  const { hasOfferRejectReason } = await import('../lib/reply.js');
  assert.equal(hasOfferRejectReason('нет'), false);
  assert.equal(hasOfferRejectReason('нет, дорого'), true);
  assert.equal(hasOfferRejectReason('не подходит район'), true);
  assert.equal(hasOfferRejectReason('too expensive'), true);
});

test('budget flex increase is not treated as reask of known budget', () => {
  const state = createDialogState();
  state.budget = 15000;
  state.period = 5;
  assert.equal(
    detectKnownFieldReask(state, 'Would you like to increase your budget to see more options?'),
    null,
  );
  assert.equal(detectKnownFieldReask(state, 'What is your monthly budget?'), 'budget');
});

test('guardMakeAnswer blocks re-ask of known period/budget', () => {
  const state = createDialogState();
  state.period = 5;
  state.budget = 12000;
  state.routingMoveInDate = '20-12-2026';
  assert.equal(detectKnownFieldReask(state, 'How long are you planning to stay?'), 'period');
  assert.equal(detectKnownFieldReask(state, 'What is your monthly budget?'), 'budget');
  assert.equal(detectKnownFieldReask(state, 'When would you like to check in?'), 'move_in');
  state.types = [1];
  state.apartmentType = '1_bedroom';
  assert.equal(detectKnownFieldReask(state, 'Какой тип жилья вам нужен?'), 'type');
  const blocked = guardMakeAnswer(state, 'How long are you planning to stay?', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'reask_known_field');
});

test('guardMakeAnswer blocks catalog offer before budget', () => {
  const state = createDialogState();
  state.period = 3;
  state.types = [0];
  state.routingMoveInDate = '19-12-2026';
  const blocked = guardMakeAnswer(
    state,
    'Вот подходящий вариант: [url=https://colife.hk/tproduct/1]Studio[/url] за 22900. Подходит?',
    {},
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'budget_required_before_offer');
  state.budget = 25000;
  assert.equal(
    guardMakeAnswer(
      state,
      'Вот подходящий вариант: [url=https://colife.hk/tproduct/1]Studio[/url] за 22900. Подходит?',
      { searchedThisTurn: true, lastSearchCount: 1 },
    ).ok,
    true,
  );
});

test('nextMissingQualifyNoticeKey never re-asks known fields', () => {
  const state = createDialogState();
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_move_in');
  state.routingMoveInDate = '20-01-2027';
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_period');
  state.period = 3;
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_type');
  state.types = [1];
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_budget');
  state.budget = 15000;
  assert.equal(nextMissingQualifyNoticeKey(state), 'continue_known');
});

test('reask blocks residents/unit/area when already known', () => {
  const state = createDialogState();
  state.residents = 'couple';
  state.unitNumber = '72.1';
  state.area = ['Jordan'];
  assert.equal(detectKnownFieldReask(state, 'Сколько человек будет проживать?'), 'residents');
  assert.equal(detectKnownFieldReask(state, 'Какой номер юнита вас интересует?'), 'unit');
  assert.equal(detectKnownFieldReask(state, 'Какой район вам нужен?'), 'area');
});

test('guardMakeAnswer requires links after search and fixes plural for N=1', () => {
  const state = createDialogState();
  state.budget = 20000;
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  const noLink = guardMakeAnswer(state, 'Here are several options for you.', {
    searchedThisTurn: true,
    lastSearchCount: 1,
  });
  assert.equal(noLink.ok, false);
  assert.equal(noLink.error, 'links_required');

  const withLink = guardMakeAnswer(
    state,
    'Here are several options for you: https://colife.hk/tproduct/1',
    { searchedThisTurn: true, lastSearchCount: 1 },
  );
  assert.equal(withLink.ok, true);
  assert.match(withLink.text, /an option/i);
  assert.doesNotMatch(withLink.text, /several options/i);
});

test('oobLeaveGate blocks leave before min quote and studio step', async () => {
  const state = createDialogState();
  state.activeScenario = 'out_of_budget';
  state.category = 'out_of_budget';
  state.types = [1];
  state.transcript = ['User: too expensive'];
  assert.equal(oobLeaveGate(state)?.error, 'oob_min_required');
  state.extras.oobMinQuoted = true;
  assert.equal(oobLeaveGate(state)?.error, 'oob_ladder');
  assert.equal(oobApartmentLadderExhausted(state), false);
  state.types = [10];
  assert.equal(oobApartmentLadderExhausted(state), false);
  assert.equal(oobLeaveGate(state)?.error, 'oob_ladder');
  state.types = [0];
  state.extras.oobStudioOffered = true;
  assert.equal(oobLeaveGate(state), null);

  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const leave = await executeTool(state, 'leave_chat', { reason: 'done' }, runtime);
  assert.equal(leave.left, true);
});

test('make_answer tool applies guard', async () => {
  const state = createDialogState();
  state.period = 3;
  const runtime = { pendingAnswers: [], pendingHandoff: null, searchedThisTurn: false };
  const blocked = await executeTool(
    state,
    'make_answer',
    { text: 'How long are you planning to stay?' },
    runtime,
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'reask_known_field');
  assert.deepEqual(runtime.pendingAnswers, []);
});

test('qualify_lead target needs move_in + budget + period', async () => {
  const state = createDialogState();
  state.extras.sandbox = true;
  state.routingMoveInDate = '18-12-2026';
  state.extras.days_to_checkin = 0;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const early = await executeTool(
    state,
    'qualify_lead',
    { category: 'target', reason: 'today only', move_in_date: '2026-12-18' },
    runtime,
  );
  assert.equal(early.ok, true);
  assert.equal(early.category, 'no_information');
  assert.equal(state.category, 'no_information');
  assert.match(String(early.categoryChange?.overrides?.join(' ') || ''), /target requires/);

  state.budget = 20000;
  state.period = 3;
  const full = await executeTool(
    state,
    'qualify_lead',
    {
      category: 'target',
      reason: 'all slots',
      move_in_date: '2026-12-18',
      budget: 20000,
      period: 3,
    },
    runtime,
  );
  assert.equal(full.ok, true);
  assert.ok(['target', 'supertarget'].includes(full.category));
});

test('set_wikibot_in_chat_status connected is no-op when already connected', async () => {
  const state = createDialogState();
  state.statusConnected = true;
  state.extras.sandbox = true;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const again = await executeTool(
    state,
    'set_wikibot_in_chat_status',
    { status: 'connected', reason: 'again' },
    runtime,
  );
  assert.equal(again.ok, true);
  assert.equal(again.skipped, true);
  assert.equal((state.extras.crmWrites || []).length, 0);
});

test('language mismatch blocks EN reply when state.language=ru', () => {
  const state = createDialogState();
  state.language = 'ru';
  assert.equal(isLanguageMismatch(state, 'Sure, I can help you find an apartment today.'), true);
  const blocked = guardMakeAnswer(state, 'Sure, I can help you find an apartment today.', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'language_mismatch');
  const ok = guardMakeAnswer(state, 'Конечно, помогу подобрать вариант.', {});
  assert.equal(ok.ok, true);
});

test('wait-only reply is blocked', () => {
  const state = createDialogState();
  const blocked = guardMakeAnswer(state, 'One moment', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'wait_without_action');
  const mid = guardMakeAnswer(state, 'Конечно. One moment', {});
  assert.equal(mid.ok, false);
  assert.equal(mid.error, 'wait_without_action');
  const selfBook = guardMakeAnswer(
    state,
    'Yes, you can! Would you like me to proceed with the booking for you?',
    {},
  );
  assert.equal(selfBook.ok, false);
  assert.equal(selfBook.error, 'bot_self_book');
});

test('short EN reply blocked when language=ru', () => {
  const state = createDialogState();
  state.language = 'ru';
  const blocked = guardMakeAnswer(state, 'OK, got it!', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'language_mismatch');
});

test('RU plural options for N=1 uses unicode boundary', () => {
  const state = createDialogState();
  state.budget = 20000;
  state.shownLinks = ['https://colife.hk/tproduct/1'];
  const fixed = guardMakeAnswer(
    state,
    'Вот несколько вариантов: https://colife.hk/tproduct/1',
    { searchedThisTurn: true, lastSearchCount: 1 },
  );
  assert.equal(fixed.ok, true);
  assert.match(fixed.text, /вариант/i);
  assert.doesNotMatch(fixed.text, /несколько\s+вариант/i);
});

test('fitsMoveIn false blocks fit claims and leave', async () => {
  const state = createDialogState();
  state.language = 'ru';
  state.unitNumber = '72.1';
  state.unitLookupStatus = 'found';
  state.extras.unitQuote = {
    fitsMoveIn: false,
    availableFrom: '2026-12-20',
    maxMoveIn: '03-01-2027',
    fitReason: 'before_available',
  };
  state.transcript = ['User: завтра'];
  const claim = guardMakeAnswer(state, 'Да, вы можете заехать завтра.', {});
  assert.equal(claim.ok, false);
  assert.equal(claim.error, 'unit_fit_false_claim');
  assert.equal(unitFitLeaveGate(state)?.error, 'unit_fit_block');
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const leave = await executeTool(state, 'leave_chat', { reason: 'show' }, runtime);
  assert.equal(leave.blocked, true);
  assert.equal(leave.error, 'unit_fit_block');
});

test('sharingLeaveGate allows private_apartment-style leave gates only', () => {
  const state = createDialogState();
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.transcript = ['User: master room'];
  assert.equal(sharingLeaveGate(state), null);
  assert.equal(sharingLeaveGate(state, 'передаю специалисту по sharing'), null);
});

test('tenantIssue blocks qualify questions', () => {
  const state = createDialogState();
  state.language = 'ru';
  state.extras.tenantIssue = true;
  state.activeScenario = 'non_target';
  const blocked = guardMakeAnswer(state, 'Когда планируете заезд?', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'tenant_no_qualify');
});

test('handoff notice covers передаю менеджеру', async () => {
  const state = createDialogState();
  state.budget = 7000;
  state.period = 3;
  state.transcript = ['User: hi'];
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const blocked = await executeTool(
    state,
    'make_answer',
    { text: 'Передаю вас менеджеру Colife.' },
    runtime,
  );
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.error, 'search_required');
});

test('RU wait минутку and move-in hyphen false fit', () => {
  const state = createDialogState();
  assert.equal(guardMakeAnswer(state, 'Минутку', {}).error, 'wait_without_action');
  state.extras.unitQuote = { fitsMoveIn: false, availableFrom: '2026-12-20', maxMoveIn: '03-01-2027' };
  assert.equal(
    guardMakeAnswer(state, 'Yes, you can move-in tomorrow.', {}).error,
    'unit_fit_false_claim',
  );
});

test('periodSupported false blocks fit claims', () => {
  const state = createDialogState();
  state.language = 'en';
  state.period = 3;
  state.extras.unitQuote = {
    fitsMoveIn: true,
    periodSupported: false,
    periodMonths: 3,
    priceVariants: [{ period: '1 month', price: '10000' }],
  };
  const blocked = guardMakeAnswer(state, 'This stay fits — you can rent for 3 months.', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'unit_period_false_claim');
});

test('area ask is forbidden', () => {
  const state = createDialogState();
  state.language = 'ru';
  const blocked = guardMakeAnswer(state, 'Какой район вас интересует?', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'area_ask_forbidden');
});

test('oob make_answer must include budget gap numbers', () => {
  const state = createDialogState();
  state.language = 'ru';
  state.activeScenario = 'out_of_budget';
  state.category = 'out_of_budget';
  state.budget = 5000;
  state.extras.oobMinQuoted = true;
  state.extras.lastMinPrice = 8000;
  const blocked = guardMakeAnswer(state, 'Бюджета мало, давайте рассмотрим другие типы.', {});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'oob_gap_required');
  const ok = guardMakeAnswer(state, 'Минимум в каталоге 8000, нужно +3000 к бюджету.', {});
  assert.equal(ok.ok, true);
  assert.equal(state.extras.oobGapTold, true);

  const stateEn = createDialogState();
  stateEn.language = 'en';
  stateEn.activeScenario = 'out_of_budget';
  stateEn.category = 'out_of_budget';
  stateEn.budget = 20000;
  stateEn.extras.oobMinQuoted = true;
  stateEn.extras.lastMinPrice = 22900;
  const withCommas = guardMakeAnswer(
    stateEn,
    'The minimum price for an apartment is 22,900 HKD, which is 2,900 HKD above your budget. Are you open to increasing your budget?',
    {},
  );
  assert.equal(withCommas.ok, true);
  assert.equal(stateEn.extras.oobGapTold, true);

  const sharing = createDialogState();
  sharing.activeScenario = 'sharing';
  sharing.category = 'out_of_budget';
  sharing.apartmentType = 'room';
  sharing.budget = 20000;
  sharing.extras.oobMinQuoted = true;
  sharing.extras.lastMinPrice = 22900;
  const roomAsk = guardMakeAnswer(
    sharing,
    'How many people will be living in the room?',
    {},
  );
  assert.equal(roomAsk.ok, true);
});

test('language switches only on explicit request', () => {
  assert.equal(explicitLanguageSwitch('english please'), 'en');
  assert.equal(explicitLanguageSwitch('давайте на русском'), 'ru');
  assert.equal(explicitLanguageSwitch('cantonese please'), 'yue');
  assert.equal(explicitLanguageSwitch('用中文'), 'yue');
  assert.equal(explicitLanguageSwitch('I need a studio tomorrow for 3 months'), null);
});

test('empty-search flex may mention budget/move-in without reask block', () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 20000;
  state.period = 1;
  state.apartmentType = 'apartment';
  state.types = [0];
  state.routingMoveInDate = '18-12-2026';
  state.extras.lastSearchNotFound = true;
  const ok = guardMakeAnswer(
    state,
    "I couldn't find any apartments matching your budget and move-in date. Would you like to increase your budget or perhaps consider a different move-in date?",
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(ok.ok, true);
});

test('OOB catalog-min answer is not blocked by empty_search guard', () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 20000;
  state.period = 1;
  state.apartmentType = 'apartment';
  state.types = [0];
  state.category = 'out_of_budget';
  state.activeScenario = 'out_of_budget';
  state.extras.lastSearchNotFound = true;
  state.extras.oobMinQuoted = true;
  state.extras.lastMinPrice = 22900;
  const text =
    "Unfortunately, we don't have any apartments available for 20,000 HKD. The minimum price in our catalog starts from 22,900 HKD. Would you be able to increase your budget to at least 22,900 HKD?";
  const ok = guardMakeAnswer(state, text, { searchedThisTurn: true, lastSearchCount: 0 });
  assert.equal(ok.ok, true);
  assert.equal(state.extras.oobGapTold, true);

  const state2 = createDialogState();
  state2.budget = 20000;
  state2.period = 1;
  state2.apartmentType = 'apartment';
  state2.category = 'out_of_budget';
  state2.activeScenario = 'out_of_budget';
  state2.extras.lastSearchNotFound = true;
  state2.extras.oobMinQuoted = true;
  state2.extras.lastMinPrice = 22900;
  const blocked = guardMakeAnswer(
    state2,
    'Would you like to change the move-in date, apartment type, or raise the budget?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'oob_gap_required');
  assert.equal(state2.extras.oobGapTold, undefined);
});

test('empty search must state reason before flex; apartment-only blocks room push', () => {
  const state = createDialogState();
  state.language = 'en';
  state.budget = 20000;
  state.period = 1;
  state.apartmentType = 'apartment';
  state.types = [0];
  state.extras.lastSearchNotFound = true;
  const noReason = guardMakeAnswer(
    state,
    'Would you like to try a different area or perhaps look for a room in a shared apartment?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(noReason.ok, false);
  assert.ok(['empty_search_reason_required', 'apartment_only_no_room'].includes(noReason.error));

  const withReasonRoom = guardMakeAnswer(
    state,
    'I could not find an apartment for your filters at this budget. Would you like a room in a shared apartment?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(withReasonRoom.ok, false);
  assert.equal(withReasonRoom.error, 'apartment_only_no_room');

  const ok = guardMakeAnswer(
    state,
    'I could not find an apartment matching your filters today at 20000. Would you like to try a later move-in date or a different apartment type?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(ok.ok, true);

  const budgetFlex = guardMakeAnswer(
    state,
    'No matching apartments for these filters. Would you like to increase your budget?',
    { searchedThisTurn: true, lastSearchCount: 0 },
  );
  assert.equal(budgetFlex.ok, true);
});

test('postponed notice cannot repeat after first send', () => {
  const state = createDialogState();
  state.activeScenario = 'postponed';
  state.category = 'postponed';
  state.language = 'ru';
  state.extras.postponedNoticeSent = true;
  const blocked = guardMakeAnswer(
    state,
    'Бронирование становится доступно максимум за 3-4 месяца до даты заезда. Можете ли заехать раньше 19 апреля 2027?',
    {},
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'postponed_notice_repeat');
});

test('detectLang ignores digit-only and restores from transcript', async () => {
  const { detectLang, detectLangFromTranscript } = await import('../lib/reply.js');
  assert.equal(detectLang('17000'), null);
  assert.equal(detectLang('да'), 'ru');
  assert.equal(detectLang('yes please'), 'en');
  assert.equal(
    detectLangFromTranscript([
      'User: ищу комнату на 2 недели, заезжаю послезавтра',
      'Bot: Минимальный срок?',
      'User: 17000',
    ]),
    'ru',
  );
});

test('period 0.5 still asks stay length after short_term', () => {
  const state = createDialogState();
  state.routingMoveInDate = '19-12-2026';
  state.period = 0.5;
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_period');
  state.period = 1;
  assert.equal(nextMissingQualifyNoticeKey(state), 'ask_type');
});

test('cantonese language mismatch and sticky switch', () => {
  const state = createDialogState();
  state.language = 'yue';
  assert.equal(isLanguageMismatch(state, 'Sure, I can help you find an apartment today.'), true);
  assert.equal(isLanguageMismatch(state, '你好，想搵單位租。'), false);
});

test('non_target leave requires goodbye', async () => {
  const state = createDialogState();
  state.activeScenario = 'non_target';
  state.category = 'non_target';
  state.extras.routedByCode = true;
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const blocked = await executeTool(state, 'leave_chat', { reason: 'done' }, runtime);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.error, 'non_target_goodbye_required');
  runtime.pendingAnswers = ['Спасибо за обращение, хорошего дня!'];
  const leave = await executeTool(state, 'leave_chat', { reason: 'done' }, runtime);
  assert.equal(leave.left, true);
});

test('leave_chat always sets wikibot status disconnected', async () => {
  const state = createDialogState();
  state.statusConnected = true;
  state.extras.botChatStatus = 'connected';
  state.extras.sandbox = true;
  state.extras.routedByCode = true;
  state.activeScenario = 'sharing';
  state.category = 'sharing';
  state.residents = 'alone';
  const runtime = { pendingAnswers: [], pendingHandoff: null };
  const leave = await executeTool(
    state,
    'leave_chat',
    { reason: 'передаю специалисту по sharing' },
    runtime,
  );
  assert.equal(leave.left, true);
  assert.equal(leave.status, 'disconnected');
  assert.equal(state.statusConnected, false);
  assert.equal(state.extras.botChatStatus, 'disconnected');
  assert.equal(state.extras.leftChat, true);
});
