import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseModelReply,
  shouldHandleMessageEvent,
  wantsBookingHandoff,
  wantsOperator,
} from '../lib/reply.js';

test('routes customer message and skips system/own', () => {
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 10 },
        message: { text: 'hello', isSystem: false, authorId: 5 },
        chat: { dialogId: 'chat1' },
      },
    }),
    true,
  );
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 10 },
        message: { text: 'x', isSystem: true, authorId: 5 },
      },
    }),
    false,
  );
  assert.equal(
    shouldHandleMessageEvent({
      type: 'ONIMBOTV2MESSAGEADD',
      data: {
        bot: { id: 10 },
        message: { text: 'x', isSystem: false, authorId: 10 },
      },
    }),
    false,
  );
});

test('operator request detection', () => {
  assert.equal(wantsOperator('/operator'), true);
  assert.equal(wantsOperator('нужен оператор'), true);
  assert.equal(wantsOperator('call a human please'), true);
  assert.equal(wantsOperator('скоро направите?'), true);
  assert.equal(wantsOperator('how much is rent'), false);
  assert.equal(
    wantsOperator('Hello, I am Colife Hong Kong manager. Please confirm unit 72.1 request.'),
    false,
  );
  assert.equal(
    wantsOperator(
      'Hello, I am Colife Hong Kong manager. Please confirm unit 72.1 request. нужен оператор',
    ),
    true,
  );
});

test('booking handoff detection', () => {
  assert.equal(wantsBookingHandoff('хочу забронировать'), true);
  assert.equal(wantsBookingHandoff('записываюсь на просмотр'), true);
  assert.equal(wantsBookingHandoff('берём'), true);
  assert.equal(wantsBookingHandoff('ready to book'), true);
  assert.equal(wantsBookingHandoff('2 is good, can i book it ?'), true);
  assert.equal(wantsBookingHandoff('can I book this room'), true);
  assert.equal(wantsBookingHandoff('how much is rent'), false);
  assert.equal(wantsBookingHandoff('2 is good'), false);
});

test('model reply parsing and outside-kb handoff', () => {
  assert.deepEqual(
    parseModelReply('{"answer":"Rent is fixed in contract","handoff":false}'),
    { answer: 'Rent is fixed in contract', handoff: false, scenario: null },
  );
  assert.equal(parseModelReply('{"answer":"","handoff":true}').handoff, true);
  assert.equal(parseModelReply('HANDOFF').handoff, true);
  assert.equal(
    parseModelReply('{"answer":"ok","scenario":"sharing"}').scenario,
    'sharing',
  );
});
