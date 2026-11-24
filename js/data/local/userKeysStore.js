import { LocalStore } from "../../core/storage/localStore.js";

// Fase 12: claves que aporta el usuario, guardadas en localStorage para que
// sobrevivan a las actualizaciones (entran en la copia de la Fase 11).
// El nombre de la clave ("nuvio.userKeys.v1") es leído además por el script
// clásico user-keys.js antes de cargar los bundles - si se renombra aquí,
// renombrar allí también.
export const USER_KEYS_STORAGE_KEY = "nuvio.userKeys.v1";

// Lista blanca: mismos nombres que local.example.properties / nuvio.env.js.
export const USER_KEY_NAMES = [
  "TMDB_API_KEY",
  "TRAKT_CLIENT_ID",
  "TRAKT_CLIENT_SECRET",
  "SIMKL_CLIENT_ID",
  "PREMIUMIZE_CLIENT_ID",
  "NUVIO_SUPABASE_URL",
  "NUVIO_SUPABASE_ANON_KEY"
];

export function getUserKeys() {
  const stored = LocalStore.get(USER_KEYS_STORAGE_KEY);
  const keys = {};
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const name of USER_KEY_NAMES) {
      const value = stored[name];
      if (typeof value === "string" && value.trim()) {
        keys[name] = value.trim();
      }
    }
  }
  return keys;
}

// Guarda (o borra, con valor vacío) una clave. Nunca registra el valor.
export function saveUserKey(name, value) {
  if (!USER_KEY_NAMES.includes(name)) {
    throw new Error(`Unknown user key: ${name}`);
  }
  const stored = LocalStore.get(USER_KEYS_STORAGE_KEY);
  const next = stored && typeof stored === "object" && !Array.isArray(stored) ? { ...stored } : {};
  const trimmed = String(value || "").trim();
  if (trimmed) {
    next[name] = trimmed;
  } else {
    delete next[name];
  }
  if (Object.keys(next).length === 0) {
    LocalStore.remove(USER_KEYS_STORAGE_KEY);
    return;
  }
  LocalStore.set(USER_KEYS_STORAGE_KEY, next);
}

export function clearUserKeys() {
  LocalStore.remove(USER_KEYS_STORAGE_KEY);
}
