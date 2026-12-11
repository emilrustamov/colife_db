import { refreshCatalogFromApi } from './catalog.js';

/**
 * Refresh catalog for a bot that has catalog_source=colife_ae|colife_hk.
 *
 * @param {number} botId
 * @returns {Promise<{ ok: boolean, count: number, path: string, updatedAt: string, error?: string, filters?: object }>}
 */
export async function refreshCatalogKb(botId) {
  return refreshCatalogFromApi(Number(botId));
}
