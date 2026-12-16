import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseClientNotices, renderClientNotice } from '../lib/clientNotices.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../database/seeders/data/ol_bot');

test('parse and render HK client_notices sections', () => {
  const body = readFileSync(join(root, 'hk/client_notices.txt'), 'utf8');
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
  assert.equal((renderClientNotice(map, 'ask_continue', 'ru').match(/\?/g) || []).length, 1);
  assert.throws(() => renderClientNotice(map, 'missing', 'ru'));
});

test('AE tenant notice keeps support contacts', () => {
  const body = readFileSync(join(root, 'ae/client_notices.txt'), 'utf8');
  const map = parseClientNotices(body);
  const tenant = renderClientNotice(map, 'tenant', 'ru');
  assert.equal(tenant.includes('support@colife.ae'), true);
  assert.equal(renderClientNotice(map, 'greeting', 'ru').includes('Dubai'), true);
});
