import test from 'node:test';
import assert from 'node:assert/strict';
import { setApartmentsCache } from '../lib/catalog.js';
import {
  classifyBudgetTarget,
  convertPriceVariants,
  extractDaysToCheckin,
  extractSearchArgs,
  getPriceToCheck,
  searchApartments,
} from '../lib/searchApartment.js';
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

setApartmentsCache(sample);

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
  assert.ok(extractDaysToCheckin('15.12.2026') != null);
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
  assert.equal(extractDaysToCheckin('next week'), 7);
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

  assert.equal(getMinPrice([0], null, 1).min_price, 6599);
  assert.equal(getMinPrice([0], null, 12).min_price, 5499);
  assert.equal(getMinPrice([0], null, null).min_price, 5499);
});

test('classify_budget_target target vs out_of_budget', () => {
  assert.equal(
    classifyBudgetTarget({ price: 7000, days_to_checkin: 90 }, sample).category,
    undefined,
  );

  const ok = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 7000, days_to_checkin: 20, exclude_ids: [] },
    sample,
  );
  assert.equal(ok.category, 'supertarget');
  assert.match(ok.agentInstruction, /qualify_lead|target|supertarget/i);

  const target = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 7000, days_to_checkin: 45, exclude_ids: [] },
    sample,
  );
  assert.equal(target.category, 'target');

  const oob = classifyBudgetTarget(
    { area: ['JVC'], types: [0], price: 1000, days_to_checkin: 10, exclude_ids: [] },
    sample,
  );
  assert.equal(oob.category, 'out_of_budget');

  // Urgent window still OOB when budget is below absolute catalog min (no flex).
  const urgentOob = classifyBudgetTarget(
    { price: 4000, days_to_checkin: 0, exclude_ids: [] },
    sample,
  );
  assert.equal(urgentOob.category, 'out_of_budget');
  assert.equal(urgentOob.min_price, 5499);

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
});
