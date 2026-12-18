import test from 'node:test';
import assert from 'node:assert/strict';
import { canReplaceCategory } from '../lib/categories.js';
import { createDialogState } from '../lib/state.js';
import { hydrateStateFromText } from '../lib/scenarios.js';
import { warmTestHandbooks } from './helpers.js';

warmTestHandbooks();

test('rental categories may move either way mid-dialog', () => {
  assert.equal(canReplaceCategory('supertarget', 'postponed'), true);
  assert.equal(canReplaceCategory('supertarget', 'short_term'), true);
  assert.equal(canReplaceCategory('target', 'postponed'), true);
  assert.equal(canReplaceCategory('postponed', 'supertarget'), true);
  assert.equal(canReplaceCategory('short_term', 'sharing'), true);
  assert.equal(canReplaceCategory('out_of_budget', 'target'), true);
  assert.equal(canReplaceCategory(null, 'supertarget'), true);
  assert.equal(canReplaceCategory('supertarget', 'supertarget'), false);
});

test('non_target stays sticky', () => {
  assert.equal(canReplaceCategory('non_target', 'target'), false);
  assert.equal(canReplaceCategory('non_target', 'postponed'), false);
  assert.equal(canReplaceCategory('supertarget', 'non_target'), true);
});

test('hydrate can downgrade urgent/supertarget to postponed on far move-in', () => {
  const state = createDialogState();
  state.activeScenario = 'urgent_move_in';
  state.category = 'supertarget';
  state.budget = 20000;
  state.period = 1;
  state.routingMoveInDate = '18-12-2026';
  state.extras.days_to_checkin = 0;
  state.extras.postponedFromDate = '2027-04-19';
  hydrateStateFromText(state, 'actually move-in 20 May 2027', {
    postponedFromDate: '2027-04-19',
  });
  assert.equal(state.activeScenario, 'postponed');
  assert.equal(state.category, 'postponed');
});
