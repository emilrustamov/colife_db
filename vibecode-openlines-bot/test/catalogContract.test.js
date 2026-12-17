import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  editionPeriodLabel,
  isAvailabilityMark,
  normalizeCatalogProduct,
  resolveAvailableFrom,
  setApartmentsCache,
} from '../lib/catalog.js';
import { convertPriceVariants, getPriceToCheck } from '../lib/searchApartment.js';
import {
  buildUnitQuote,
  ensureUnitCatalogLookup,
  searchFiltersReady,
} from '../lib/tools.js';
import { createDialogState } from '../lib/state.js';

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const hkSource = { name: 'catalog', rentType: 'R2R', category: 'A', priceUnit: 'month' };
const aeSource = { name: 'catalog', rentType: 'R2R', category: 'A', priceUnit: 'month' };

/**
 * @param {string} name
 * @returns {object}
 */
function loadFixture(name) {
  return JSON.parse(readFileSync(join(fixturesDir, name), 'utf8'));
}

test('HK Period label and AE Contract period both normalize', () => {
  assert.equal(editionPeriodLabel({ Period: '3-5 months' }, hkSource), '3-5 months');
  assert.equal(
    editionPeriodLabel({ 'Contract period': '6 months' }, aeSource),
    '6 months',
  );
  assert.equal(editionPeriodLabel({ price: '10000' }, hkSource), '');
});

test('editions without Period do not fake three identical 1 month rungs', () => {
  const product = {
    uid: 'broken-76',
    title: 'Broken ladder',
    sku: '76',
    url: 'https://colife.hk/x',
    price: '9520',
    mark: 'Now',
    characteristics: [{ title: 'Unit number', value: '76' }],
    editions: [
      { price: '9520', sku: '76' },
      { price: '10320', sku: '76' },
      { price: '8720', sku: '76' },
    ],
  };
  const item = normalizeCatalogProduct(product, hkSource);
  assert.deepEqual(item.priceVariants, [{ period: '1 month', price: '9520' }]);
  assert.equal(getPriceToCheck(convertPriceVariants(item), 1), 9520);
  assert.equal(getPriceToCheck(convertPriceVariants(item), 5), null);
});

test('duplicate Period bands keep the lower price', () => {
  const product = {
    uid: 'dup',
    title: 'Dup',
    sku: '1',
    url: 'https://colife.hk/x',
    price: '10000',
    characteristics: [{ title: 'Unit number', value: '1' }],
    editions: [
      { Period: '1-2 months', price: '12000' },
      { Period: '1-2 months', price: '10000' },
      { Period: '3-5 months', price: '11000' },
    ],
  };
  const item = normalizeCatalogProduct(product, hkSource);
  assert.deepEqual(
    item.priceVariants.map((v) => `${v.period}:${v.price}`),
    ['1-2 months:10000', '3-5 months:11000'],
  );
});

test('promo mark NEW is not availability; date mark wins over characteristics', () => {
  assert.equal(isAvailabilityMark('NEW'), false);
  assert.equal(isAvailabilityMark('From 7 January'), true);
  assert.equal(isAvailabilityMark('November'), true);
  assert.equal(
    resolveAvailableFrom('NEW', { 'Available from': 'Immediately' }),
    'Immediately',
  );
  assert.equal(
    resolveAvailableFrom('From 7 January', { 'Available from': '15 February' }),
    'From 7 January',
  );
});

test('fixture HK 72.1: Period ladder + November mark + 5mo band 10320', () => {
  const product = loadFixture('tilda-hk-72-1.json');
  const item = normalizeCatalogProduct(product, hkSource);
  assert.equal(item.unitNumber, '72.1');
  assert.equal(item.availableFrom, 'November');
  assert.deepEqual(
    item.priceVariants.map((v) => v.period),
    ['1-2 months', '3-5 months', '6-12 months'],
  );
  assert.equal(getPriceToCheck(convertPriceVariants(item), 5), 10320);
  assert.notEqual(getPriceToCheck(convertPriceVariants(item), 5), 8720);
});

test('fixture HK 42.2: mark From 7 January beats characteristics February', () => {
  const product = loadFixture('tilda-hk-42-2.json');
  const item = normalizeCatalogProduct(product, hkSource);
  assert.equal(item.unitNumber, '42.2');
  assert.equal(item.availableFrom, 'From 7 January');
  assert.equal(getPriceToCheck(convertPriceVariants(item), 1), 15400);
  assert.equal(getPriceToCheck(convertPriceVariants(item), 4), 16400);
  assert.equal(getPriceToCheck(convertPriceVariants(item), 8), 14400);
});

test('fixture AE studio: Contract period + NEW falls back to Available from', () => {
  const product = loadFixture('tilda-ae-studio.json');
  const item = normalizeCatalogProduct(product, aeSource);
  assert.equal(item.unitNumber, 'AE-1001');
  assert.equal(item.availableFrom, 'Immediately');
  assert.equal(item.priceVariants[0].period, '1 month');
  assert.equal(getPriceToCheck(convertPriceVariants(item), 6), 6199);
});

test('ensureUnitCatalogLookup resolves unit before routing; searchFiltersReady', () => {
  const product = loadFixture('tilda-hk-72-1.json');
  const item = normalizeCatalogProduct(product, hkSource);
  setApartmentsCache([item], 2);
  const state = createDialogState();
  state.extras.portalId = 2;
  state.unitNumber = '72.1';
  const found = ensureUnitCatalogLookup(state);
  assert.ok(found);
  assert.equal(state.unitLookupStatus, 'found');
  state.period = 5;
  const quote = buildUnitQuote(state, found);
  assert.equal(quote.priceForPeriod, 10320);
  assert.equal(quote.availableFrom, 'November');

  const searchState = createDialogState();
  searchState.budget = 12000;
  searchState.period = 3;
  assert.equal(searchFiltersReady(searchState), false);
  searchState.types = [10];
  assert.equal(searchFiltersReady(searchState), true);
  searchState.unitLookupStatus = 'found';
  searchState.unitNumber = '72.1';
  assert.equal(searchFiltersReady(searchState), false);
  searchState.unitLookupStatus = null;
  searchState.unitNumber = null;
  searchState.types = [];
  searchState.apartmentType = 'room';
  searchState.activeScenario = 'sharing';
  searchState.category = 'sharing';
  assert.equal(searchFiltersReady(searchState), false);
});
