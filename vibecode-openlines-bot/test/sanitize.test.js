import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeClientText } from '../lib/scenarios.js';

test('formats apartment list with newlines and BBCode links', () => {
  const raw =
    'Для 2-спальных апартаментов (2bd) сейчас есть следующие варианты, но они немного превышают ваш бюджет: 1. [2br Apartment, The V Tower, Wadi Al Safa 5](https://colife.ae/catalog/tproduct/605208928-533217317022-2br-apartment-the-v-tower-wadi-al-safa-5) — 10 699 AED в месяц. 2. [2br Apartment, Golfville Block A, Dubai Hills](https://colife.ae/catalog/tproduct/605208928-297570960622-2br-apartment-golfville-block-a-dubai-hi) — 12 999 AED в месяц. Рассматриваете ли вы варианты чуть дороже вашего бюджета или мне поискать что-то другое?';
  const out = sanitizeClientText(raw);
  assert.match(out, /\[url=https:\/\/colife\.ae\/catalog\/tproduct\/605208928-533217317022-2br-apartment-the-v-tower-wadi-al-safa-5\]/);
  assert.match(out, /\n1\. /);
  assert.match(out, /\n2\. /);
  assert.match(out, /\n\nРассматриваете/);
  assert.equal(out.includes(']('), false);
});

test('wraps bare https URLs in Bitrix BBCode', () => {
  const out = sanitizeClientText(
    'Смотрите каталог: https://colife.hk/catalog Можете заехать раньше?',
  );
  assert.match(out, /\[url=https:\/\/colife\.hk\/catalog\]https:\/\/colife\.hk\/catalog\[\/url\]/);
});

test('does not double-wrap already BBCode URLs', () => {
  const out = sanitizeClientText(
    'See [url=https://colife.hk/catalog]https://colife.hk/catalog[/url] please',
  );
  assert.equal(
    out,
    'See [url=https://colife.hk/catalog]https://colife.hk/catalog[/url] please',
  );
  assert.equal((out.match(/\[url=/gi) || []).length, 1);
});

test('repairs nested broken apartment BBCode links', () => {
  const raw =
    'Here are some studios nearby: [url=https://colife.hk/tproduct/328909883953-studio-21-mui-fong-street-sai-ying-pun.][url=https://colife.hk/tproduct/328909883953-studio-21-mui-fong-street-sai-ying-pun[/url]https://colife.hk/tproduct/328909883953-studio-21-mui-fong-street-sai-ying-pun[/url[/url]] (HKD 23,900/mo) and [url=https://colife.hk/tproduct/950566345633-studio-kam-hei-mansion-central.][url=https://colife.hk/tproduct/950566345633-studio-kam-hei-mansion-central[/url]https://colife.hk/tproduct/950566345633-studio-kam-hei-mansion-central[/url[/url]] (HKD 24,500/mo). When would you like to move in?';
  const out = sanitizeClientText(raw);
  assert.equal((out.match(/\[url=/gi) || []).length, 2);
  assert.match(
    out,
    /\[url=https:\/\/colife\.hk\/tproduct\/328909883953-studio-21-mui-fong-street-sai-ying-pun\]https:\/\/colife\.hk\/tproduct\/328909883953-studio-21-mui-fong-street-sai-ying-pun\[\/url\]/,
  );
  assert.match(
    out,
    /\[url=https:\/\/colife\.hk\/tproduct\/950566345633-studio-kam-hei-mansion-central\]https:\/\/colife\.hk\/tproduct\/950566345633-studio-kam-hei-mansion-central\[\/url\]/,
  );
  assert.equal(out.includes('[/url[/url]]'), false);
  assert.equal(out.includes('pun.]'), false);
});
