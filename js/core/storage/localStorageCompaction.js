// FASE 5: recuperación de cuota de localStorage sin tocar datos del usuario.
// Solo se borran caches reconstruibles (se vuelven a pedir a la red o se
// rellenan al navegar). Nunca se tocan sesión, perfiles, ajustes, historial,
// biblioteca ni claves de proveedores.
const CACHE_KEYS = [
  "homeImageCache.v1",
  "streamLinkCache",
  "addonManifestCacheV2",
  "homeContinueWatchingDisplaySnapshot",
  "homeContinueWatchingEnrichmentCache",
  "homeContinueWatchingNoNextUpSeeds",
  "settingsScreenUiState",
  "nuvio_tmdb_negative_v1",
  "memberAccessCache",
  "nuvioSyncBackoffState",
  "webos_last_resume_route"
];

const CACHE_PREFIXES = ["traktCachedStats:"];

export function isStorageQuotaError(error) {
  if (!error) return false;
  const name = String(error.name || "");
  if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return true;
  }
  return /quota/i.test(String(error.message || ""));
}

function removeKey(storage, key) {
  let raw = null;
  try {
    raw = storage.getItem(key);
  } catch (_) {
    return 0;
  }
  if (raw == null) return 0;
  try {
    storage.removeItem(key);
  } catch (_) {
    return 0;
  }
  return typeof raw === "string" ? raw.length : 0;
}

/**
 * Libera espacio borrando solo caches reconstruibles. Devuelve los bytes
 * aproximados liberados (longitud de las cadenas eliminadas) para que el
 * llamador pueda decidir si merece la pena reintentar la escritura.
 */
export function compactLocalStorage(storage = globalThis.localStorage) {
  if (!storage || typeof storage.getItem !== "function") return 0;
  let freed = 0;
  CACHE_KEYS.forEach((key) => {
    freed += removeKey(storage, key);
  });
  const prefixed = [];
  try {
    const length = Number(storage.length || 0);
    for (let index = 0; index < length; index += 1) {
      const key = storage.key(index);
      if (typeof key !== "string") continue;
      if (CACHE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        prefixed.push(key);
      }
    }
  } catch (_) {
    // Si el navegador no expone length/key, ya se han borrado las claves fijas.
  }
  prefixed.forEach((key) => {
    freed += removeKey(storage, key);
  });
  return freed;
}
