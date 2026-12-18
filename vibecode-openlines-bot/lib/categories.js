const RANK = {
  no_information: 10,
  student: 20,
  target: 40,
  private_apartment: 45,
  corporate_accommodation: 48,
  sharing: 50,
  short_term: 55,
  ejari: 55,
  postponed: 60,
  out_of_budget: 70,
  non_target: 80,
  supertarget: 90,
};

const RENTAL_FLOW = new Set([
  'no_information',
  'student',
  'target',
  'supertarget',
  'short_term',
  'postponed',
  'out_of_budget',
  'sharing',
  'private_apartment',
  'corporate_accommodation',
  'ejari',
]);

/**
 * Mid-dialog facts may move between rental buckets either way
 * (e.g. today/supertarget → far date/postponed). non_target stays sticky.
 *
 * @param {string|null|undefined} current
 * @param {string} next
 * @returns {boolean}
 */
export function canReplaceCategory(current, next) {
  if (!next) return false;
  if (!current) return true;
  if (current === next) return false;
  if (current === 'non_target') return false;
  if (next === 'non_target') return true;
  if (RENTAL_FLOW.has(current) && RENTAL_FLOW.has(next)) return true;
  return (RANK[next] || 0) > (RANK[current] || 0);
}
