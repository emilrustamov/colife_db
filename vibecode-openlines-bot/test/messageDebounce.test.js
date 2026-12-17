import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessageDebouncer, mergeDebouncedTexts } from '../lib/messageDebounce.js';

test('mergeDebouncedTexts joins non-empty parts', () => {
  assert.equal(mergeDebouncedTexts([{ text: 'a' }, { text: '  b  ' }, { text: '' }]), 'a\nb');
});

test('debounce resets wait and flushes merged packet once', async () => {
  /** @type {Array<Array<{ text: string }>>} */
  const flushes = [];
  /** @type {Array<{ id: object, ms: number, fn: Function }>} */
  const timers = [];
  let now = 0;

  const debouncer = createMessageDebouncer({
    delayMs: 30_000,
    schedule(fn, ms) {
      const id = { ms, at: now + ms };
      timers.push({ id, ms, fn });
      return id;
    },
    clearSchedule(id) {
      const idx = timers.findIndex((t) => t.id === id);
      if (idx >= 0) timers.splice(idx, 1);
    },
    async onFlush(_dialogId, parts) {
      flushes.push(parts.map((p) => ({ text: p.text })));
    },
  });

  debouncer.enqueue('d1', { text: 'ищу квартиру', event: { n: 1 } });
  assert.equal(timers.length, 1);
  now = 15_000;
  debouncer.enqueue('d1', { text: 'через 2 недели', event: { n: 2 } });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 30_000);
  now = 45_000;
  const due = timers.splice(0, timers.length);
  for (const t of due) await t.fn();
  assert.equal(flushes.length, 1);
  assert.deepEqual(flushes[0].map((p) => p.text), ['ищу квартиру', 'через 2 недели']);
  assert.equal(mergeDebouncedTexts(flushes[0]), 'ищу квартиру\nчерез 2 недели');
});

test('delayMs 0 flushes immediately', async () => {
  /** @type {string[]} */
  const seen = [];
  const debouncer = createMessageDebouncer({
    delayMs: 0,
    async onFlush(_id, parts) {
      seen.push(mergeDebouncedTexts(parts));
    },
  });
  await debouncer.enqueue('d1', { text: 'hello', event: {} });
  assert.deepEqual(seen, ['hello']);
});
