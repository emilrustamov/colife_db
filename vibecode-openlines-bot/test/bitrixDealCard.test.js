import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBitrixDealCardPreview } from '../lib/crm.js';
import { seedHandbooks } from '../lib/handbook.js';
import { createDialogState } from '../lib/state.js';
import { warmTestHandbooks } from './helpers.js';

warmTestHandbooks();
seedHandbooks(2, {
  crm: {
    category: {
      target: 'Target',
      short_term: 'Short-term',
      no_information: 'No information',
      supertarget: 'Supertarget',
    },
    chatStatus: { connected: 'Connected', not_connected: 'Not connected' },
    apartmentType: { apartment: 'Apartment', studio: 'Studio', room: 'Room' },
    residents: { alone: 'Alone' },
    stayDuration: { '1_month': '1 month', '2-3_months': '2-3 month' },
    planningToMove: { urgent: 'Urgent', within_two_weeks: 'Within two weeks' },
    budgetRanges: [[0, 19999, '15000-19999'], [20000, 999999, '20000+']],
    budgetUnlimitedLabel: '20000+',
    budgetUnknownLabel: 'No information',
  },
  areas: { aliases: {}, names: [] },
});

test('bitrix deal card preview maps dialog state to handbook labels', async () => {
  const state = createDialogState();
  state.extras.botDbId = 2;
  state.extras.sandbox = true;
  state.extras.botChatStatus = 'connected';
  state.statusConnected = true;
  state.category = 'target';
  state.budget = 20000;
  state.period = 1;
  state.apartmentType = 'studio';
  state.routingMoveInDate = '18-12-2026';
  state.savedMoveInDate = '18-12-2026';
  state.extras.days_to_checkin = 0;

  const card = await buildBitrixDealCardPreview(state);
  assert.equal(card.sandbox, true);
  assert.equal(card.would_write_to_bitrix, false);
  assert.equal(card.card['OL Bot Lead Category'], 'Target');
  assert.equal(card.card['OL Bot Chat Status'], 'Connected');
  assert.equal(card.card['OL Bot Budget'], '20000+');
  assert.equal(card.card['OL Bot Stay Duration'], '1 month');
  assert.equal(card.card['OL Bot Planning To Move'], 'Urgent');
  assert.equal(card.card['OL Bot Move-in Date'], '2026-12-18');
  assert.match(card.display, /OL Bot Lead Category: Target/);
  assert.match(card.display, /OL Bot Budget: 20000\+/);
});
