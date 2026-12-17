import { getPool, query } from './db.js';
import { getBotSetting } from './settings.js';

const CATALOG_CONFIG = {
  colife_ae: {
    referer: 'https://colife.ae/catalog',
    dedupeByUid: false,
    sources: [
      {
        name: 'catalog',
        storepartuid: '159370973241',
        recid: '605208928',
        rentType: 'R2R',
        category: 'A',
        priceUnit: 'month',
      },
      {
        name: 'featured',
        storepartuid: '569020387341',
        recid: '838849572',
        rentType: 'R2R',
        category: 'A',
        priceUnit: 'month',
      },
      {
        name: 'longterm',
        storepartuid: '102753062141',
        recid: '724758034',
        rentType: 'EJARI',
        category: 'L',
        priceUnit: 'year',
      },
    ],
  },
  colife_hk: {
    referer: 'https://colife.hk/catalog',
    dedupeByUid: true,
    sources: [
      {
        name: 'catalog',
        storepartuid: '902357546562',
        recid: '2368274621',
        rentType: 'R2R',
        category: 'A',
        priceUnit: 'month',
      },
      {
        name: 'promo',
        storepartuid: '998038101362',
        recid: '2381779731',
        rentType: 'R2R',
        category: 'A',
        priceUnit: 'month',
      },
    ],
  },
};

/**
 * @param {string} html
 * @returns {string}
 */
function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {Array} characteristics
 * @returns {Record<string, string>}
 */
function charsToMap(characteristics) {
  const map = {};
  for (const row of characteristics || []) {
    if (row?.title && row?.value != null) {
      map[String(row.title)] = String(row.value);
    }
  }
  return map;
}

/**
 * @param {object} product
 * @returns {string}
 */
function editionSku(product) {
  for (const ed of product.editions || []) {
    const sku = String(ed?.sku || '').trim();
    if (sku) return sku;
  }
  return '';
}

/**
 * @param {object} edition
 * @param {object} source
 * @returns {string}
 */
/**
 * AE editions use "Contract period"; HK uses "Period".
 *
 * @param {object} edition
 * @param {object} source
 * @returns {string}
 */
export function editionPeriodLabel(edition, source) {
  const raw = String(
    edition?.['Contract period']
      || edition?.Period
      || edition?.period
      || edition?.['Stay period']
      || edition?.['Rental period']
      || '',
  ).trim();
  if (raw) return raw;
  return '';
}

/**
 * @param {object} product
 * @param {object} source
 * @returns {Array<{ period: string, price: string }>}
 */
function editionPriceVariants(product, source) {
  /** @type {Map<string, number>} */
  const byPeriod = new Map();
  for (const ed of product.editions || []) {
    const price = Number.parseFloat(String(ed?.price || '').replace(/\s+/g, ''));
    if (!Number.isFinite(price)) continue;
    const period = editionPeriodLabel(ed, source);
    if (!period) continue;
    const rounded = Math.round(price);
    const prev = byPeriod.get(period);
    // Same band twice: keep the lower price (no silent climb to a promo rung).
    if (prev == null || rounded < prev) byPeriod.set(period, rounded);
  }
  if (byPeriod.size) {
    return [...byPeriod.entries()].map(([period, price]) => ({
      period,
      price: String(price),
    }));
  }
  const basePrice = Number.parseFloat(String(product.price || '').replace(/\s+/g, ''));
  if (!Number.isFinite(basePrice)) return [];
  return [
    {
      period: source.priceUnit === 'year' ? '12 months' : '1 month',
      price: String(Math.round(basePrice)),
    },
  ];
}

/**
 * Shortest-stay rung first (HK ranges like "1-2 months", AE "1 month").
 *
 * @param {string} periodLabel
 * @returns {number}
 */
function periodSortKey(periodLabel) {
  const s = String(periodLabel || '');
  const range = s.match(/(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)/);
  if (range) return Number(range[1]);
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

/**
 * Tilda mark is availability only when it looks like a date/from-badge, not promo ("NEW").
 *
 * @param {string} mark
 * @returns {boolean}
 */
export function isAvailabilityMark(mark) {
  const s = String(mark || '').trim();
  if (!s) return false;
  if (/^(new|sale|hit|hot|promo|top|-%|\d+\s*%)$/i.test(s)) return false;
  if (/^(now|available|immediately|asap|сразу|сейчас)\b/i.test(s)) return true;
  if (/^(from|till|until|to|с)\s+/i.test(s)) return true;
  if (
    /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december)$/i.test(
      s,
    )
  ) {
    return true;
  }
  if (
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december)\b/i.test(
      s,
    )
  ) {
    return true;
  }
  if (
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december)\s+\d{1,2}\b/i.test(
      s,
    )
  ) {
    return true;
  }
  return false;
}

/**
 * @param {string} mark
 * @param {Record<string, string>} chars
 * @returns {string}
 */
export function resolveAvailableFrom(mark, chars) {
  const m = String(mark || '').trim();
  if (isAvailabilityMark(m)) return m;
  return String(chars['Available from'] || chars['Moving date'] || '').trim();
}

/**
 * Field contract AE/HK Tilda → apartment row.
 * period: AE `Contract period`, HK `Period`; availableFrom: date-like mark else characteristics.
 *
 * @param {object} product
 * @param {object} source
 * @returns {object}
 */
export function normalizeCatalogProduct(product, source) {
  const chars = charsToMap(product.characteristics);
  const fromEditions = editionPriceVariants(product, source);
  const basePrice = Number.parseFloat(String(product.price || '').replace(/\s+/g, ''));
  const priceVariants = fromEditions.length
    ? fromEditions
    : Number.isFinite(basePrice)
      ? [
          {
            period: source.priceUnit === 'year' ? '12 months' : '1 month',
            price: String(Math.round(basePrice)),
          },
        ]
      : [];
  const sortedVariants = [...priceVariants].sort(
    (a, b) => periodSortKey(a.period) - periodSortKey(b.period),
  );
  const price = sortedVariants.length
    ? Number.parseFloat(sortedVariants[0].price)
    : Number.isFinite(basePrice)
      ? basePrice
      : null;
  const skuFromEdition = editionSku(product);
  const unitNumber =
    chars['Unit number'] ||
    chars['Unit Number'] ||
    chars.Unit ||
    chars.SKU ||
    product.sku ||
    skuFromEdition ||
    '';
  const availableFrom = resolveAvailableFrom(product.mark, chars);

  return {
    uid: String(product.uid),
    title: product.title || '',
    sku: product.sku || skuFromEdition || '',
    unitNumber: String(unitNumber || ''),
    link: product.url || '',
    area: chars.Area || '',
    type: chars.Type || '',
    capacity: chars.Capacity || '',
    availableFrom,
    rentType: source.rentType,
    category: source.category,
    source: source.name,
    priceUnit: source.priceUnit,
    price: Number.isFinite(price) ? price : null,
    priceVariants: sortedVariants.length ? sortedVariants : priceVariants,
    text: stripHtml(product.text || product.descr || '').slice(0, 2500),
  };
}

/**
 * @param {object} source
 * @param {string} referer
 * @returns {Promise<object[]>}
 */
/**
 * @param {string} url
 * @param {string} referer
 * @returns {Promise<Response>}
 */
async function fetchCatalogUrl(url, referer) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 ColifeAIBot/1.0',
          Referer: referer,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) {
        throw new Error(`Catalog HTTP ${res.status}`);
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || 'fetch failed'));
}

/**
 * @param {object} source
 * @param {string} referer
 * @returns {Promise<object[]>}
 */
async function fetchStorepart(source, referer) {
  const items = [];
  for (let slice = 1; slice <= 30; slice += 1) {
    const url =
      `https://store.tildaapi.com/api/getproductslist/` +
      `?storepartuid=${source.storepartuid}&recid=${source.recid}` +
      `&slice=${slice}&getparts=true&getoptions=true`;
    const res = await fetchCatalogUrl(url, referer);
    const data = await res.json();
    const products = data.products || [];
    if (!products.length) break;
    for (const product of products) {
      items.push(normalizeCatalogProduct(product, source));
    }
    if (items.length >= Number(data.total || 0)) break;
  }
  return items;
}

/** @type {Map<number, object[]>} */
/** @type {Map<number, object[]>} */
const apartmentsByPortal = new Map();

/**
 * @param {object} row
 * @returns {object}
 */
function rowToApartment(row) {
  let priceVariants = [];
  try {
    const raw = row.price_variants_json;
    priceVariants = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw || [];
  } catch {
    priceVariants = [];
  }
  if (!Array.isArray(priceVariants)) priceVariants = [];
  const price = row.price != null ? Number(row.price) : null;
  return {
    uid: String(row.uid),
    apartmentId: Number(row.uid) || row.uid,
    title: String(row.title || ''),
    sku: String(row.sku || ''),
    unitNumber: String(row.unit_number || ''),
    link: String(row.link || ''),
    area: String(row.area || ''),
    type: String(row.type || ''),
    capacity: String(row.capacity || ''),
    availableFrom: String(row.available_from || ''),
    rentType: String(row.rent_type || ''),
    category: String(row.category || ''),
    source: String(row.source || ''),
    priceUnit: String(row.price_unit || ''),
    price: Number.isFinite(price) ? price : null,
    priceVariants,
    text: String(row.text_body || ''),
  };
}

/**
 * Replace in-memory catalog cache for a portal.
 *
 * @param {object[]} apartments
 * @param {number|null|undefined} [portalId]
 */
export function setApartmentsCache(apartments, portalId = null) {
  const id = Number(portalId) || 0;
  apartmentsByPortal.set(id, Array.isArray(apartments) ? apartments : []);
}

/**
 * Load apartments from DB into memory for one portal (or all portals when omitted).
 *
 * @param {number|null|undefined} [portalId]
 * @returns {Promise<object[]>}
 */
export async function warmApartmentsCache(portalId = null) {
  const id = portalId != null ? Number(portalId) : null;
  try {
    if (!getPool()) {
      throw new Error('DB pool unavailable for catalog warm');
    }
    if (id != null && id > 0) {
      const rows = await query(
        `SELECT uid, source, title, sku, unit_number, link, area, type, capacity, available_from,
                rent_type, category, price_unit, price, price_variants_json, text_body
         FROM ol_bot_apartments
         WHERE portal_id = :portal_id`,
        { portal_id: id },
      );
      const list = Array.isArray(rows) ? rows.map(rowToApartment) : [];
      setApartmentsCache(list, id);
      return list;
    }

    const rows = await query(
      `SELECT portal_id, uid, source, title, sku, unit_number, link, area, type, capacity, available_from,
              rent_type, category, price_unit, price, price_variants_json, text_body
       FROM ol_bot_apartments`,
    );
    /** @type {Map<number, object[]>} */
    const grouped = new Map();
    for (const row of rows || []) {
      const portal = Number(row.portal_id) || 0;
      if (!portal) continue;
      if (!grouped.has(portal)) grouped.set(portal, []);
      grouped.get(portal).push(rowToApartment(row));
    }
    for (const [portal, list] of grouped.entries()) {
      setApartmentsCache(list, portal);
    }
    return id != null ? loadApartments(id) : [...apartmentsByPortal.values()].flat();
  } catch (err) {
    console.error('warmApartmentsCache failed', { portalId: id, error: err?.message || err });
    if (id != null) {
      setApartmentsCache([], id);
      return [];
    }
    throw err;
  }
}

/**
 * Resolve Tilda sources for a catalog_source setting.
 *
 * @param {string} catalogSource
 * @returns {{ referer: string, dedupeByUid: boolean, sources: object[] }|null}
 */
export function catalogConfigForSource(catalogSource) {
  const key = String(catalogSource || '').trim();
  return CATALOG_CONFIG[key] || null;
}

/**
 * Refresh Tilda catalog into the bot's portal scope (shared by all bots of that portal).
 *
 * @param {number} botId bot that owns catalog_source setting
 * @returns {Promise<{ ok: boolean, count: number, path: string, updatedAt: string, error?: string, filters?: object }>}
 */
export async function refreshCatalogFromApi(botId) {
  const id = Number(botId);
  if (!id) {
    return {
      ok: false,
      count: 0,
      path: 'ol_bot_apartments',
      updatedAt: new Date().toISOString(),
      error: 'bot_id_required',
    };
  }
  const updatedAt = new Date().toISOString();
  let portalId = 0;
  try {
    const catalogSource = await getBotSetting(id, 'catalog_source', '');
    const config = catalogConfigForSource(catalogSource);
    if (!config) {
      return {
        ok: false,
        count: 0,
        path: 'ol_bot_apartments',
        updatedAt,
        error: `unsupported_catalog_source:${catalogSource || 'empty'}`,
      };
    }

    const portalRows = await query(
      'SELECT portal_id FROM ol_bot_bots WHERE id = :id LIMIT 1',
      { id },
    );
    portalId = Number(portalRows?.[0]?.portal_id || 0);
    if (!portalId) {
      return {
        ok: false,
        count: 0,
        path: 'ol_bot_apartments',
        updatedAt,
        error: 'bot_portal_id_required',
      };
    }

    const all = [];
    const seen = new Set();
    let filters = null;
    for (const source of config.sources) {
      const items = await fetchStorepart(source, config.referer);
      for (const item of items) {
        const key = config.dedupeByUid ? String(item.uid) : `${item.source}:${item.uid}`;
        if (seen.has(key)) continue;
        seen.add(key);
        all.push(item);
      }
    }

    const primary = config.sources[0];
    if (primary) {
      const filterRes = await fetch(
        `https://store.tildaapi.com/api/getproductslist/?storepartuid=${primary.storepartuid}&recid=${primary.recid}&slice=1&getparts=true&getoptions=true`,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 ColifeAIBot/1.0',
            Referer: config.referer,
          },
        },
      );
      if (filterRes.ok) {
        const filterData = await filterRes.json();
        filters = filterData.filters || null;
      }
    }

    await syncApartmentsToDb(all, updatedAt, portalId, id);
    setApartmentsCache(all, portalId);

    return {
      ok: true,
      count: all.length,
      path: 'ol_bot_apartments',
      updatedAt,
      filters: summarizeFilters(filters),
    };
  } catch (err) {
    console.error('refreshCatalogFromApi failed', { botId: id, portalId, error: err?.message || err });
    return {
      ok: false,
      count: loadApartments(portalId).length,
      path: 'ol_bot_apartments',
      updatedAt,
      error: err.message,
    };
  }
}

/**
 * Replace catalog rows for one portal.
 *
 * @param {object[]} apartments
 * @param {string} updatedAt
 * @param {number} portalId
 * @param {number|null|undefined} [syncedByBotId]
 * @returns {Promise<void>}
 */
export async function syncApartmentsToDb(apartments, updatedAt, portalId, syncedByBotId = null) {
  const portal = Number(portalId);
  const botId = syncedByBotId != null ? Number(syncedByBotId) : null;
  if (!portal) throw new Error('syncApartmentsToDb requires portalId');
  if (!getPool()) throw new Error('DB pool unavailable for catalog sync');
  await query('DELETE FROM ol_bot_apartments WHERE portal_id = :portal_id', { portal_id: portal });
  for (const item of apartments) {
    await query(
      `INSERT INTO ol_bot_apartments
        (portal_id, bot_id, uid, source, title, sku, unit_number, link, area, type, capacity, available_from,
         rent_type, category, price_unit, price, price_variants_json, text_body, synced_at)
       VALUES
        (:portal_id, :bot_id, :uid, :source, :title, :sku, :unit_number, :link, :area, :type, :capacity, :available_from,
         :rent_type, :category, :price_unit, :price, :price_variants_json, :text_body, :synced_at)`,
      {
        portal_id: portal,
        bot_id: botId && botId > 0 ? botId : null,
        uid: String(item.uid),
        source: String(item.source || ''),
        title: String(item.title || ''),
        sku: String(item.sku || ''),
        unit_number: String(item.unitNumber || ''),
        link: String(item.link || ''),
        area: String(item.area || ''),
        type: String(item.type || ''),
        capacity: String(item.capacity || ''),
        available_from: String(item.availableFrom || ''),
        rent_type: String(item.rentType || ''),
        category: String(item.category || ''),
        price_unit: String(item.priceUnit || ''),
        price: item.price != null ? Number(item.price) : null,
        price_variants_json: JSON.stringify(item.priceVariants || []),
        text_body: String(item.text || '').slice(0, 5000),
        synced_at: updatedAt.slice(0, 19).replace('T', ' '),
      },
    );
  }
}

/**
 * @param {object|null} filters
 * @returns {object|null}
 */
function summarizeFilters(filters) {
  if (!filters?.filters) return null;
  const out = {};
  for (const f of filters.filters) {
    out[f.label] = (f.values || []).map((v) => v.value);
  }
  return out;
}

/**
 * In-memory catalog for a portal (warmed from DB on boot / refresh).
 *
 * @param {number|null|undefined} [portalId]
 * @returns {object[]}
 */
export function loadApartments(portalId) {
  const id = Number(portalId);
  if (!Number.isFinite(id) || id <= 0) {
    console.error('loadApartments: portalId required', { portalId });
    return [];
  }
  return apartmentsByPortal.get(id) || [];
}
