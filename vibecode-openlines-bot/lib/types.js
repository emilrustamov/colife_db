/**
 * Single apartment-type vocabulary: search rooms int ↔ catalog label ↔ CRM key.
 */

/** @type {Array<{ rooms: number, catalog: string, crm: string }>} */
export const ROOM_TYPES = [
  { rooms: 0, catalog: 'Studio', crm: 'studio' },
  { rooms: 1, catalog: '1br Apartment', crm: '1_bedroom' },
  { rooms: 2, catalog: '2br Apartment', crm: '2_bedroom' },
  { rooms: 3, catalog: '3br Apartment', crm: '3_bedroom' },
  { rooms: 10, catalog: 'Single room', crm: 'single_room' },
  { rooms: 11, catalog: 'Ensuite room', crm: 'ensuite_room' },
];

/**
 * @param {number|null|undefined} rooms
 * @returns {string}
 */
export function typeToLabel(rooms) {
  const row = ROOM_TYPES.find((r) => r.rooms === Number(rooms));
  return row ? row.catalog : '';
}

/**
 * @param {number|null|undefined} rooms
 * @returns {string|null}
 */
export function apartmentTypeFromRooms(rooms) {
  const row = ROOM_TYPES.find((r) => r.rooms === Number(rooms));
  return row ? row.crm : null;
}

/**
 * Catalog / tool type label → rooms filter code.
 *
 * @param {string|null|undefined} type
 * @returns {number|null}
 */
export function roomsFromCatalogType(type) {
  const t = String(type || '').toLowerCase();
  if (/\bensuite\b/.test(t)) return 11;
  if (/\bsingle\s*room\b/.test(t)) return 10;
  if (/\bstudio\b|студи/.test(t)) return 0;
  if (/\b3\s*br\b|\b3\b.*bed|\b3\s*bedroom/.test(t)) return 3;
  if (/\b2\s*br\b|\b2\b.*bed|\b2\s*bedroom/.test(t)) return 2;
  if (/\b1\s*br\b|\b1\b.*bed|\b1\s*bedroom/.test(t)) return 1;
  return null;
}

/** Whole-apartment catalog codes (studio–3BR), excluding Single/Ensuite rooms. */
export const APARTMENT_TYPE_CODES = [0, 1, 2, 3];

/**
 * Client asked for a whole apartment (not Single/Ensuite/sharing).
 *
 * @param {object|null|undefined} state
 * @returns {boolean}
 */
export function isWholeApartmentIntent(state) {
  return String(state?.apartmentType || '') === 'apartment';
}

/**
 * Search types from dialog intent:
 * - apartment (generic) → studio–3BR pool, never Single/Ensuite
 * - out_of_budget step-down with one apartment code → keep that code (3→2→1→0)
 * - studio / 1_bedroom / … → only that rooms code
 * - room / sharing → keep incoming (or empty)
 *
 * @param {object|null|undefined} state
 * @param {unknown} types
 * @returns {number[]}
 */
export function coerceTypesForApartmentIntent(state, types) {
  const incoming = Array.isArray(types)
    ? types.map(Number).filter((n) => Number.isFinite(n))
    : [];
  const aptKey = String(state?.apartmentType || '');
  const oob = state?.activeScenario === 'out_of_budget' || state?.category === 'out_of_budget';
  const onlyApt = incoming.filter((t) => APARTMENT_TYPE_CODES.includes(t));

  if (aptKey === 'apartment') {
    // OOB scenario step 5: single type is an intentional ladder step — do not re-expand.
    if (oob && onlyApt.length === 1) return onlyApt;
    return [...APARTMENT_TYPE_CODES];
  }
  const specific = ROOM_TYPES.find((r) => r.crm === aptKey && APARTMENT_TYPE_CODES.includes(r.rooms));
  if (specific) {
    return [specific.rooms];
  }
  if (aptKey === 'room' || aptKey === 'single_room' || aptKey === 'ensuite_room') {
    return incoming;
  }
  if (onlyApt.length && onlyApt.length !== incoming.length) return onlyApt;
  return incoming;
}
