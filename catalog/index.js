import { loadCatalog } from './catalogLoader.js';

let catalog = null;

/** The one catalog for the whole server. Loaded (and validated) on first use. */
export function getCatalog() {
  if (!catalog) catalog = loadCatalog();
  return catalog;
}
