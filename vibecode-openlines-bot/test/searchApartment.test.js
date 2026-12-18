import test from 'node:test';
import assert from 'node:assert/strict';
import { setApartmentsCache } from '../lib/catalog.js';
import {
  classifyBudgetTarget,
  convertPriceVariants,
  extractDaysToCheckin,
  extractPeriodFromDateRange,
  extractSearchArgs,
  getPriceToCheck,
  moveInDateFromDays,
  normalizeMoveInDate,
  parseIsoDate,
  periodCandidates,
  periodCoveredByLadder,
  resolveMoveInDateInput,
  searchApartments,
  unitFitsMoveIn,
} from '../lib/searchApartment.js';
import {
  countMissingCoreQualify,
  looksLikeImageMention,
  looksLikeNonCatalogLinkDump,
} from '../lib/answerGuard.js';
import { createDialogState } from '../lib/state.js';
import olBotConfig from '../config/ol-bot.js';
import { getMinPrice } from '../lib/tools.js';
import { expectedDaysUntil, warmTestHandbooks } from './helpers.js';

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
    priceVariants: [
      { period: '1 month', price: '6599' },
      { period: '6 months', price: '6199' },
      { period: '12 months', price: '5499' },
    ],
    text: 'Studio in JVC',
  },
  {
    uid: '2',
    apartmentId: 2,
    title: 'Studio, Other, JVC',
    link: 'https://colife.ae/catalog/tproduct/2',
    area: 'JVC',
    type: 'Studio',
    rentType: 'R2R',
    category: 'A',
    priceUnit: 'month',
    price: 6899,
    priceVariants: [
      { period: '1 month', price: '6899' },
      { period: '12 months', price: '5799' },
    ],
    text: 'Studio 2',
  },
  {
    uid: '3',
    apartmentId: 3,
    title: '1br Apartment, Hamilton Residency, Business Bay',
    link: 'https://colife.ae/longterm/ru/tproduct/3',
    area: 'Business Bay',
    type: '1br Apartment',
    rentType: 'EJARI',
    category: 'L',
    priceUnit: 'year',
    price: 80000,
    priceVariants: [{ period: '12 months', price: '80000' }],
    text: 'Hamilton',
  },
];

setApartmentsCache(sample, 1);

test('extracts area/type/price', () => {
  const args = extractSearchArgs('Looking for studio in JVC under 7000 AED');
  assert.deepEqual(args.area, ['JVC']);
  assert.deepEqual(args.types, [0]);
  assert.equal(args.price, 7000);
});

test('searchApartments returns up to 3 and supports exclude_ids', () => {
  const first = searchApartments(
    { area: ['JVC'], types: [0], price: 7000, exclude_ids: [] },
    sample,
  );
  assert.equal(first.error, undefined);
  assert.ok((first.apartments || []).length >= 1);
  assert.equal(first.apartments[0].apartment.link, 'https://colife.ae/catalog/tproduct/1');

  const second = searchApartments(
    { area: ['JVC'], types: [0], price: 7000, exclude_ids: [1] },
    sample,
  );
  assert.equal(second.apartments[0].apartment.apartmentId, 2);
});

test('extractApartmentIdsFromUrl handles HK and AE tproduct links', async () => {
  const { extractApartmentIdsFromUrl, mergeSearchExcludeIds, rememberShownCatalogFromText } =
    await import('../lib/searchApartment.js');
  assert.deepEqual(
    extractApartmentIdsFromUrl('https://colife.hk/tproduct/328909883953-studio-sai-ying-pun'),
    [328909883953],
  );
  assert.deepEqual(
    extractApartmentIdsFromUrl(
      'https://colife.ae/catalog/tproduct/605208928-177383254123-studio-vitality-residence-jvc',
    ),
    [177383254123],
  );
  const state = { excludeIds: [1], shownLinks: ['https://colife.hk/tproduct/328909883953-studio-x'] };
  assert.deepEqual(mergeSearchExcludeIds(state, { exclude_ids: [] }).sort(), [1, 328909883953]);
  rememberShownCatalogFromText(state, 'see https://colife.ae/catalog/tproduct/605208928-177383254123-studio-x');
  assert.ok(state.excludeIds.includes(177383254123));
});

test('searchApartments never returns a unit already in exclude_links', () => {
  const again = searchApartments(
    {
      area: ['JVC'],
      types: [0],
      price: 7000,
      exclude_ids: [],
      exclude_links: ['https://colife.ae/catalog/tproduct/1'],
    },
    sample,
  );
  assert.ok((again.apartments || []).every((row) => row.apartment.apartmentId !== 1));
});

test('search can find yearly longterm by area/type', () => {
  const result = searchApartments(
    { area: ['Business Bay'], types: [1], price: undefined, period: 12 },
    sample,
  );
  assert.match(result.apartments[0].apartment.title, /Hamilton/);
});

test('not_found with min price instruction', () => {
  const result = searchApartments(
    { area: ['JVC'], types: [0], price: 1000, exclude_ids: [] },
    sample,
  );
  assert.equal(result.error, 'not_found');
  assert.match(result.agentInstruction || '', /Do NOT hand off|flex|Matches only from/i);
  assert.doesNotMatch(result.agentInstruction || '', /переведи на оператора/i);
});

test('extracts days to checkin and unlimited budget', () => {
  assert.equal(extractDaysToCheckin('заезд через 10 дней'), 10);
  assert.equal(extractDaysToCheckin('check-in in 2 weeks'), 14);
  assert.equal(extractSearchArgs('бюджет не ограничен').price, 99999);
});

test('does not treat unit SKUs as calendar dates', () => {
  assert.equal(extractDaysToCheckin('unit 7.1'), undefined);
  assert.equal(extractDaysToCheckin('unit 853.1 Please confirm'), undefined);
  assert.equal(extractDaysToCheckin('107.1'), undefined);
  const future = new Date();
  future.setDate(future.getDate() + 20);
  const dd = String(future.getDate()).padStart(2, '0');
  const mm = String(future.getMonth() + 1).padStart(2, '0');
  const yyyy = future.getFullYear();
  assert.ok(extractDaysToCheckin(`${dd}.${mm}.${yyyy}`) != null);
  assert.ok(extractDaysToCheckin('15/12') != null);
  assert.ok(extractDaysToCheckin('06.01') != null);
  assert.ok(extractDaysToCheckin('from 06.01 to 28.02') != null);
  assert.equal(extractDaysToCheckin('7.1'), undefined);
});

test('parses bare RU and EN day+month move-in dates', () => {
  assert.ok(extractDaysToCheckin('15 декабря') != null);
  assert.ok(extractDaysToCheckin('15 января') != null);
  assert.ok(extractDaysToCheckin('29 dec') != null);
  assert.ok(extractDaysToCheckin('23 november') != null);
  assert.equal(extractDaysToCheckin('want to move in today'), 0);
  assert.equal(extractDaysToCheckin('сегодня'), 0);
  assert.equal(extractDaysToCheckin('завтра'), 1);
  assert.equal(extractDaysToCheckin('заезд завтра'), 1);
  assert.equal(extractDaysToCheckin('послезавтра'), 2);
  assert.equal(extractDaysToCheckin('day after tomorrow'), 2);
  assert.equal(extractDaysToCheckin('через пару дней'), 2);
  assert.equal(extractDaysToCheckin('in a few days'), 3);
  assert.equal(extractDaysToCheckin('сейчас'), 0);
  assert.equal(extractDaysToCheckin('немедленно'), 0);
  assert.equal(extractDaysToCheckin('следующую неделю'), 7);
  assert.equal(extractDaysToCheckin('next week'), 7);
  assert.ok(extractDaysToCheckin('конец месяца') != null);
  assert.ok(extractDaysToCheckin('начало следующего месяца') != null);
  assert.ok(extractDaysToCheckin('this weekend') != null);
  assert.equal(extractDaysToCheckin('2-3 month 18000'), undefined);
  assert.equal(extractDaysToCheckin('Need to move immediately'), 0);
  assert.equal(extractDaysToCheckin('Need to move asap'), 0);
  assert.equal(extractDaysToCheckin('urgent move-in please'), 0);
  assert.equal(extractDaysToCheckin('in about 1.5 months'), 45);
  assert.ok(extractDaysToCheckin('в январе') != null);
  assert.ok(extractDaysToCheckin('in January') != null);
  assert.equal(extractSearchArgs('in about 1.5 months').period, undefined);
  assert.ok(extractDaysToCheckin('January 1st for 3 months') != null);
  assert.ok(extractDaysToCheckin('From 22-Dec need for 1 month') != null);
  assert.ok(extractDaysToCheckin('Mid December') != null);
  assert.ok(extractDaysToCheckin('Yes\nJan1\n1 year') != null);
  assert.ok(extractDaysToCheckin('Dec22') != null);
  assert.ok(extractDaysToCheckin('1st of January for 3 months') != null);
  // Stay length must not override an explicit calendar move-in date.
  const nov = extractDaysToCheckin(
    'Is the flat available for 30 days rent starting from Friday 20 November?',
  );
  assert.equal(nov, expectedDaysUntil(20, 11));
});

test('parses HKD and dollar budgets', () => {
  assert.equal(extractSearchArgs('15k HKD').price, 15000);
  assert.equal(extractSearchArgs('бюджет 10000 hkd').price, 10000);
  assert.equal(extractSearchArgs('$12000').price, 12000);
  assert.equal(extractSearchArgs('budget 12000 HKD').price, 12000);
});

test('noisy speech aliases for move-in type period', () => {
  assert.equal(extractDaysToCheckin('завтр'), 1);
  assert.equal(extractDaysToCheckin('заезд завтр'), 1);
  assert.deepEqual(extractSearchArgs('студияю').types, [0]);
  assert.deepEqual(extractSearchArgs('сингл').types, [10]);
  assert.equal(extractSearchArgs('на 3 мес').period, 3);
});

test('priceFlex is +10% and fractional period uses nearest months', () => {
  assert.equal(olBotConfig.search.priceFlex, 1.1);
  assert.deepEqual(periodCandidates(3.5), [3, 4]);
  assert.deepEqual(periodCandidates(3), [3]);
  const ladder = convertPriceVariants({
    priceVariants: [
      { period: '1-2 months', price: '10000' },
      { period: '3-5 months', price: '9000' },
    ],
    priceUnit: 'month',
  });
  assert.equal(periodCoveredByLadder(ladder, 3.5), true);
  assert.equal(getPriceToCheck(ladder, 3.5), 9000);
});

test('qualify stall helpers detect image and foreign link dumps', () => {
  assert.equal(looksLikeImageMention('I sent a photo of the room'), true);
  assert.equal(looksLikeImageMention('budget 20k'), false);
  assert.equal(
    looksLikeNonCatalogLinkDump('https://www.instagram.com/p/abc123/'),
    true,
  );
  assert.equal(
    looksLikeNonCatalogLinkDump('https://colife.hk/tproduct/791862827053-single-room-x'),
    false,
  );
  const state = createDialogState();
  assert.equal(countMissingCoreQualify(state), 3);
  state.budget = 20000;
  state.period = 4;
  state.routingMoveInDate = '15-02-2027';
  assert.equal(countMissingCoreQualify(state), 0);
});

test('adults+child household sets guests and family', () => {
  const a = extractSearchArgs('2 adults+ 1 child');
  assert.equal(a.guests, 3);
  assert.equal(a.family, true);
  assert.equal(a.hasChild, true);
  const b = extractSearchArgs('2 adults and a child');
  assert.equal(b.guests, 3);
  assert.equal(b.family, true);
  assert.equal(extractSearchArgs('couple for two').guests, 2);
});

test('date range mid Feb–mid June sets period and move-in', () => {
  assert.equal(extractPeriodFromDateRange('Hi Kate. Would be around mid feb- mid June'), 4);
  assert.equal(extractPeriodFromDateRange('mid February to mid June'), 4);
  assert.equal(extractPeriodFromDateRange('from Feb to June'), 4);
  assert.equal(extractPeriodFromDateRange('15 Feb - 15 June'), 4);
  assert.equal(extractPeriodFromDateRange('с середины февраля до середины июня'), 4);
  const args = extractSearchArgs('Hi Kate. Would be around mid feb- mid June');
  assert.equal(args.period, 4);
  assert.ok(args.days_to_checkin != null);
  assert.equal(extractSearchArgs('for 3 months mid feb- mid June').period, 3);
  assert.equal(extractSearchArgs('in about 1.5 months').period, undefined);
  assert.equal(extractPeriodFromDateRange('2-3 month 18000'), undefined);
  const febJune = extractSearchArgs('from Feb to June');
  assert.equal(febJune.period, 4);
  assert.ok(febJune.days_to_checkin != null);
});

test('parses budgets with k suffix and after dates', () => {
  assert.equal(extractSearchArgs('3 month and 4k').price, 4000);
  assert.equal(extractSearchArgs('year 15k 1br').price, 15000);
  assert.equal(extractSearchArgs('13k AED Maximum').price, 13000);
  assert.equal(
    extractSearchArgs(
      'Want to start contract by 22 nov and 5000 max budget for 4 months',
    ).price,
    5000,
  );
  assert.equal(extractSearchArgs('2-3 month 18000').days_to_checkin, undefined);
  assert.equal(extractSearchArgs('2-3 month 18000').period, 3);
  assert.equal(extractSearchArgs('2-3 month 18000').price, 18000);
});

test('parses informal RU lead with budget range and Dec dates', () => {
  const msg =
    'Добрый день! Я иду квартиру 7-9 000 дерхам на двоих на месяц, с 8-15 декабря по 8-15 января, может и дольше 2 человека';
  const args = extractSearchArgs(msg);
  assert.equal(args.price, 9000);
  assert.equal(args.period, 1);
  assert.equal(args.guests, 2);
  assert.deepEqual(args.types || [], []);
  assert.ok(args.days_to_checkin != null && args.days_to_checkin > 0);
  assert.ok(extractDaysToCheckin(msg) != null);
  const follow = extractSearchArgs('район бз разницы, студия');
  assert.equal(follow.areaFlexible, true);
  assert.deepEqual(follow.types, [0]);
});

test('get_min_price and ladder use period, not scalar month only', () => {
  const ladder = convertPriceVariants(sample[0]);
  assert.equal(getPriceToCheck(ladder, 1), 6599);
  assert.equal(getPriceToCheck(ladder, 6), 6199);
  assert.equal(getPriceToCheck(ladder, 12), 5499);
  assert.equal(getPriceToCheck(ladder, null), 5499);

  assert.equal(getMinPrice([0], 1, 1).min_price, 6599);
  assert.equal(getMinPrice([0], 1, 12).min_price, 5499);
  assert.equal(getMinPrice([0], 1, null).min_price, 5499);
});

test('HK period ranges match stay length, not first edition only', () => {
  const ladder = convertPriceVariants({
    priceUnit: 'month',
    price: 14400,
    priceVariants: [
      { period: '6-12 months', price: '14400' },
      { period: '1-2 months', price: '15400' },
      { period: '3-5 months', price: '16400' },
    ],
  });
  assert.equal(getPriceToCheck(ladder, 1), 15400);
  assert.equal(getPriceToCheck(ladder, 2), 15400);
  assert.equal(getPriceToCheck(ladder, 4), 16400);
  assert.equal(getPriceToCheck(ladder, 8), 14400);
  assert.equal(getPriceToCheck(ladder, null), 14400);
});

test('HK 72.1 five months is 3-5 band, not 6-12 promo', () => {
  const item = {
    priceUnit: 'month',
    price: 9520,
    priceVariants: [
      { period: '1-2 months', price: '9520' },
      { period: '3-5 months', price: '10320' },
      { period: '6-12 months', price: '8720' },
    ],
  };
  const ladder = convertPriceVariants(item);
  assert.equal(getPriceToCheck(ladder, 5), 10320);
  assert.equal(getPriceToCheck(ladder, 6), 8720);
  assert.notEqual(getPriceToCheck(ladder, 5), 8720);
});

test('badge availableFrom dates parse for move-in fit', () => {
  assert.ok(parseIsoDate('From 7 January'));
  assert.ok(parseIsoDate('Now'));
  assert.ok(parseIsoDate('Immediately'));
  assert.ok(parseIsoDate('November'));
  assert.ok(parseIsoDate('Till 21 December'));
  const fit = unitFitsMoveIn('From 7 January', '15-01-2027');
  assert.equal(fit.known, true);
  assert.equal(fit.fits, true);
  const today = new Date();
  const todayDd = `${String(today.getDate()).padStart(2, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${today.getFullYear()}`;
  assert.equal(unitFitsMoveIn('November', todayDd).known, true);
  assert.equal(unitFitsMoveIn('November', todayDd).fits, true);
  const soon = new Date();
  soon.setDate(soon.getDate() + 5);
  const soonDd = `${String(soon.getDate()).padStart(2, '0')}-${String(soon.getMonth() + 1).padStart(2, '0')}-${soon.getFullYear()}`;
  assert.equal(unitFitsMoveIn('Immediately', soonDd).fits, true);
  assert.equal(unitFitsMoveIn('Immediately', '15-01-2027').fits, false);
  assert.equal(unitFitsMoveIn('Immediately', '15-01-2027').reason, 'after_max_window');
  const inWindow = new Date();
  inWindow.setDate(inWindow.getDate() + 5);
  const inWindowDd = `${String(inWindow.getDate()).padStart(2, '0')}-${String(inWindow.getMonth() + 1).padStart(2, '0')}-${inWindow.getFullYear()}`;
  const pastFrom = unitFitsMoveIn('From 10 December', inWindowDd);
  assert.equal(pastFrom.known, true);
  assert.equal(pastFrom.fits, true);
  const till = parseIsoDate('Till 21 December');
  const fromDay = parseIsoDate('From 21 December');
  assert.ok(till && fromDay && till.getTime() > fromDay.getTime());
});

test('14-day max move-in window from availability', () => {
  assert.equal(unitFitsMoveIn('26 December', '15-01-2027').fits, false);
  assert.equal(unitFitsMoveIn('26 December', '15-01-2027').reason, 'after_max_window');
  assert.equal(unitFitsMoveIn('26 December', '05-01-2027').fits, true);
  assert.equal(unitFitsMoveIn('From 11 January', '16-01-2027').fits, true);
  assert.equal(unitFitsMoveIn('From 11 January', '01-01-2027').reason, 'before_available');
  assert.equal(unitFitsMoveIn('From 7 January', '15-01-2027').fits, true);
});

test('period outside ladder is not covered and has no price', () => {
  const onlyOne = convertPriceVariants({
    priceUnit: 'month',
    price: 10000,
    priceVariants: [{ period: '1 month', price: '10000' }],
  });
  assert.equal(periodCoveredByLadder(onlyOne, 1), true);
  assert.equal(periodCoveredByLadder(onlyOne, 3), false);
  assert.equal(getPriceToCheck(onlyOne, 3), null);
  assert.equal(getPriceToCheck(onlyOne, 1), 10000);
});

test('same-day month date is today not next year', () => {
  const now = new Date();
  const dd = now.getDate();
  const months = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
  ];
  const mon = months[now.getMonth()];
  assert.equal(extractDaysToCheckin(`${mon} ${dd}`), 0);
  assert.equal(extractDaysToCheckin(`${dd} ${mon}`), 0);
});

test('normalizeMoveInDate bumps past years forward', () => {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const pastYear = now.getFullYear() - 1;
  const bumped = normalizeMoveInDate(`${dd}-${mm}-${pastYear}`);
  assert.match(String(bumped), new RegExp(`^${dd}-${mm}-${now.getFullYear()}$`));
  assert.match(String(normalizeMoveInDate('2025-01-10')), /^\d{2}-\d{2}-202[67]$/);
  const future = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3);
  const futureDd = `${String(future.getDate()).padStart(2, '0')}-${String(future.getMonth() + 1).padStart(2, '0')}-${future.getFullYear()}`;
  assert.equal(normalizeMoveInDate(futureDd), futureDd);
});

test('normalizeMoveInDate resolves tomorrow/сегодня relative words', () => {
  const tomorrow = normalizeMoveInDate('завтра');
  const today = normalizeMoveInDate('сегодня');
  const enTomorrow = normalizeMoveInDate('tomorrow');
  assert.match(String(tomorrow), /^\d{2}-\d{2}-\d{4}$/);
  assert.match(String(today), /^\d{2}-\d{2}-\d{4}$/);
  assert.match(String(enTomorrow), /^\d{2}-\d{2}-\d{4}$/);
  assert.notEqual(tomorrow, 'завтра');
  const now = new Date();
  const expectedToday = `${String(now.getDate()).padStart(2, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${now.getFullYear()}`;
  assert.equal(today, expectedToday);
  assert.equal(normalizeMoveInDate('asap please'), expectedToday);
  assert.equal(normalizeMoveInDate('in 3 days'), moveInDateFromDays(3));
  assert.equal(normalizeMoveInDate('через 2-3 недели'), moveInDateFromDays(21));
  assert.match(String(normalizeMoveInDate('next week')), /^\d{2}-\d{2}-\d{4}$/);
});

test('resolveMoveInDateInput keeps hydrate days when model past absolute date', () => {
  const expected = moveInDateFromDays(21);
  assert.equal(
    resolveMoveInDateInput('2026-05-26', { daysToCheckin: 21 }),
    expected,
  );
  assert.equal(
    resolveMoveInDateInput('2026-06-11', { daysToCheckin: 14 }),
    moveInDateFromDays(14),
  );
  assert.equal(resolveMoveInDateInput('через 2-3 недели'), expected);
  const future = new Date();
  future.setMonth(future.getMonth() + 6);
  const futureIso = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}`;
  assert.equal(
    resolveMoveInDateInput(futureIso, { daysToCheckin: 21 }),
    normalizeMoveInDate(futureIso),
  );
});

test('searchApartments quotes band price when period known', () => {
  const hk = [
    {
      uid: '72',
      apartmentId: 72,
      title: 'Single Room 72.1',
      link: 'https://colife.hk/x',
      area: 'HKU',
      type: 'Single room',
      rentType: 'R2R',
      category: 'A',
      priceUnit: 'month',
      price: 9520,
      priceVariants: [
        { period: '1-2 months', price: '9520' },
        { period: '3-5 months', price: '10320' },
        { period: '6-12 months', price: '8720' },
      ],
      availableFrom: 'November',
      text: 'room',
    },
  ];
  const withPeriod = searchApartments(
    { area: ['HKU'], price: 20000, period: 5, exclude_ids: [] },
    hk,
  );
  assert.equal(withPeriod.apartments[0].apartment.price, 10320);
  assert.equal(withPeriod.apartments[0].apartment.priceForPeriod, 10320);
  const noPeriod = searchApartments(
    { area: ['HKU'], price: 20000, exclude_ids: [] },
    hk,
  );
  assert.equal(noPeriod.apartments[0].apartment.price, 9520);
  assert.equal(noPeriod.apartments[0].apartment.priceForPeriod, undefined);
});

test('classify_budget_target target vs out_of_budget', () => {
  assert.equal(
    classifyBudgetTarget({ price: 7000, days_to_checkin: 90 }, sample).category,
    undefined,
  );

  const ok = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 7000, days_to_checkin: 20, period: 1, exclude_ids: [] },
    sample,
  );
  assert.equal(ok.category, 'supertarget');
  assert.match(ok.agentInstruction, /qualify_lead|target|supertarget/i);

  const target = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 7000, days_to_checkin: 45, period: 1, exclude_ids: [] },
    sample,
  );
  assert.equal(target.category, 'target');

  const needPeriod = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 7000, days_to_checkin: 45, exclude_ids: [] },
    sample,
  );
  assert.equal(needPeriod.category, undefined);
  assert.match(needPeriod.agentInstruction, /Stay length|period/i);

  const oob = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 1000, days_to_checkin: 10, exclude_ids: [] },
    sample,
  );
  assert.equal(oob.category, 'out_of_budget');

  // Today/tomorrow: OOB when budget is below absolute catalog min (no flex).
  const urgentOob = classifyBudgetTarget(
    { price: 4000, days_to_checkin: 0, exclude_ids: [] },
    sample,
  );
  assert.equal(urgentOob.category, 'out_of_budget');
  assert.equal(urgentOob.min_price, 5499);

  // Today/tomorrow + budget OK → always supertarget even without exact match.
  const urgentSt = classifyBudgetTarget(
    { area: ['Mars'], types: [0], price: 20000, days_to_checkin: 1, period: 1, exclude_ids: [] },
    sample,
  );
  assert.equal(urgentSt.category, 'supertarget');
  assert.equal(urgentSt.hasMatch, false);

  const oobForMonth = classifyBudgetTarget(
    { price: 6000, days_to_checkin: 10, period: 1, exclude_ids: [] },
    sample,
  );
  assert.equal(oobForMonth.category, 'out_of_budget');
  assert.equal(oobForMonth.min_price, 6599);

  const okForYear = classifyBudgetTarget(
    { price: 6000, days_to_checkin: 10, period: 12, exclude_ids: [] },
    sample,
  );
  assert.notEqual(okForYear.category, 'out_of_budget');

  const areaMiss = classifyBudgetTarget(
    { area: ['Mars'], types: [0], price: 20000, days_to_checkin: 10, period: 1, exclude_ids: [] },
    sample,
  );
  assert.notEqual(areaMiss.category, 'out_of_budget');
  assert.equal(areaMiss.hasMatch, false);
});
