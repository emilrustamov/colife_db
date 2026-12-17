import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseClientNotices, renderClientNotice } from '../lib/clientNotices.js';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

test('parse and render HK client_notices sections', () => {
  const body = readFileSync(join(fixtures, 'client_notices_hk.txt'), 'utf8');
  const map = parseClientNotices(body);
  assert.equal(renderClientNotice(map, 'greeting', 'ru').includes('Colife Hong Kong'), true);
  assert.equal((renderClientNotice(map, 'greeting', 'ru').match(/\?/g) || []).length, 1);
  assert.equal(renderClientNotice(map, 'handoff', 'en'), 'Connecting a Colife specialist.');
  assert.equal(renderClientNotice(map, 'short_term', 'ru').includes('30 дней'), true);
  assert.equal(renderClientNotice(map, 'ask_residents', 'ru').includes('человек'), true);
  assert.equal(renderClientNotice(map, 'btn_operator', 'en'), 'Call an operator');
  assert.equal(
    renderClientNotice(map, 'postponed', 'ru', {
      catalogUrl: 'https://colife.hk/catalog',
      postponedFromDate: '2027-04-01',
    }).includes('https://colife.hk/catalog'),
    true,
  );
  assert.equal(renderClientNotice(map, 'ask_offer_feedback', 'ru').includes('район'), true);
  assert.equal((renderClientNotice(map, 'ask_offer_feedback', 'ru').match(/\?/g) || []).length, 1);
  assert.equal(renderClientNotice(map, 'continue_known', 'ru').includes('известным'), true);
  assert.equal((renderClientNotice(map, 'continue_known', 'ru').match(/\?/g) || []).length, 0);
  assert.equal(
    renderClientNotice(map, 'unit_quote', 'ru', {
      unit: '72.1',
      availableFrom: 'сейчас',
      period: 3,
      price: 10000,
      currencySuffix: ' HKD',
      linkLine: ' Ссылка: https://colife.hk/x',
    }).includes('https://colife.hk/x'),
    true,
  );
  assert.throws(() => renderClientNotice(map, 'missing', 'ru'));
});

test('yue notices parse and fall back to en when missing', () => {
  const body = [
    '## greeting',
    '### en',
    'Hello HK',
    '### yue',
    '你好 HK',
    '## handoff',
    '### en',
    'Connecting',
  ].join('\n');
  const map = parseClientNotices(body);
  assert.equal(renderClientNotice(map, 'greeting', 'yue'), '你好 HK');
  assert.equal(renderClientNotice(map, 'handoff', 'yue'), 'Connecting');
});

test('AE tenant notice keeps support contacts', () => {
  const body = readFileSync(join(fixtures, 'client_notices_ae.txt'), 'utf8');
  const map = parseClientNotices(body);
  const tenant = renderClientNotice(map, 'tenant', 'ru');
  assert.equal(tenant.includes('support@colife.ae'), true);
  assert.equal(renderClientNotice(map, 'greeting', 'ru').includes('Dubai'), true);
});
