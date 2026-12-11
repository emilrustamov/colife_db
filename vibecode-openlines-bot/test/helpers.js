import { seedHandbooks } from '../lib/handbook.js';

const TEST_CRM = {
  category: {
    non_target: 'Non-target',
    out_of_budget: 'Out of budget',
    target: 'Target',
    postponed: 'Postponed',
    sharing: 'Sharing',
    short_term: 'Short-term',
    ejari: 'Ejari',
    no_information: 'No information',
  },
};

const TEST_AREAS = {
  aliases: {
    marina: 'Dubai Marina',
    'dubai marina': 'Dubai Marina',
    jbr: 'JBR',
    jvc: 'JVC',
  },
  names: ['JVC', 'Dubai Marina', 'JBR'],
};

/**
 * Seed in-memory handbooks for unit tests (no DB / no kb files).
 */
export function warmTestHandbooks() {
  seedHandbooks(0, { crm: TEST_CRM, areas: TEST_AREAS });
}

/**
 * Expected DD-MM-YYYY for a bare day+month (same rollover as daysUntilDate).
 *
 * @param {number} day
 * @param {number} month1to12
 * @returns {string}
 */
export function expectedMoveInDdMm(day, month1to12) {
  const now = new Date();
  let y = now.getFullYear();
  const target = new Date(y, month1to12 - 1, day);
  if (target < now) y += 1;
  return `${String(day).padStart(2, '0')}-${String(month1to12).padStart(2, '0')}-${y}`;
}

/**
 * Days until bare day+month (same as product daysUntilDate).
 *
 * @param {number} day
 * @param {number} month1to12
 * @returns {number}
 */
export function expectedDaysUntil(day, month1to12) {
  const now = new Date();
  let y = now.getFullYear();
  const target = new Date(y, month1to12 - 1, day);
  if (target < now) target.setFullYear(y + 1);
  return Math.ceil((target.getTime() - now.getTime()) / 86400000);
}
