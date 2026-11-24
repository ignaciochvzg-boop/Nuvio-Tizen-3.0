/* global __NUVIO_APP_VERSION__ */
// Sello de versión (Fase 11): se ejecuta muy temprano en el arranque, antes de
// restaurar la sesión. Si la versión+revisión del paquete cambió (actualización
// de .wgt encima), guarda una copia de seguridad de las claves críticas y la
// restaura una vez si la sesión aparece vacía y el usuario no cerró sesión de
// forma explícita.
import { FORK_REVISION } from "../../config.js";

export const LAST_RUN_VERSION_KEY = "nuvio.lastRunVersion";
export const BACKUP_KEY = "nuvio.backup.lastUpgrade";
export const EXPLICIT_SIGN_OUT_KEY = "nuvio.explicitSignOut";
// Copia acotada y solo la última (se sobreescribe en cada actualización).
export const BACKUP_MAX_BYTES = 200 * 1024;

// Nombres reales verificados en el código (no inventados):
// - access_token/refresh_token/is_anonymous_session: js/core/storage/sessionStore.js
// - profiles/activeProfileId: js/core/profile/profileScopedStore.js y
//   js/core/auth/accountLocalDataReset.js
// - nuvioServerConfigurationV1: js/data/local/serverConfigurationStore.js
// - themeSettings (idioma/tema) y fastHorizontalNavigationEnabled:
//   js/data/local/themeStore.js y js/data/local/layoutPreferences.js
// "nuvio.userKeys.v1" y "lastLocation" no existen en este fork; las claves de
// usuario viven dentro del sobre por perfil de "profiles" (ya incluido).
// Orden = prioridad: si algo no cabe en el tope, se corta por ahí.
export const CRITICAL_BACKUP_KEYS = [
  "access_token",
  "refresh_token",
  "is_anonymous_session",
  "profiles",
  "activeProfileId",
  "nuvioServerConfigurationV1",
  "themeSettings",
  "fastHorizontalNavigationEnabled",
  // Fase 12: claves del usuario (user-keys.js las aplica en cada arranque).
  "nuvio.userKeys.v1"
];

export function currentForkVersion() {
  const base = typeof __NUVIO_APP_VERSION__ !== "undefined" ? __NUVIO_APP_VERSION__ : "0.0.0";
  return FORK_REVISION > 0 ? `${base}-t${FORK_REVISION}` : base;
}

function hasSession(storage) {
  const token = storage.getItem("access_token");
  if (!token) {
    return false;
  }
  const normalized = String(token).trim();
  // Misma normalización que SessionStore.normalizeToken.
  return Boolean(normalized && normalized !== "null" && normalized !== "undefined");
}

// Restaura una vez: solo claves ausentes (nunca pisa datos vivos) y consume el
// backup para que no se repita en arranques siguientes.
function maybeRestoreBackup(storage) {
  if (storage.getItem(EXPLICIT_SIGN_OUT_KEY)) {
    return false;
  }
  if (hasSession(storage)) {
    return false;
  }
  const payload = storage.getItem(BACKUP_KEY);
  if (!payload) {
    return false;
  }
  let backup;
  try {
    backup = JSON.parse(payload);
  } catch (_) {
    return false;
  }
  const data = backup?.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return false;
  }
  let restoredAny = false;
  for (const key of Object.keys(data)) {
    if (storage.getItem(key) === null) {
      storage.setItem(key, String(data[key]));
      restoredAny = true;
    }
  }
  storage.removeItem(BACKUP_KEY);
  return restoredAny;
}

function writeBackup(storage, { from, to, now }) {
  const data = {};
  let usedBytes = 0;
  let included = 0;
  for (const key of CRITICAL_BACKUP_KEYS) {
    const raw = storage.getItem(key);
    if (raw === null || raw === undefined) {
      continue;
    }
    const entryBytes = String(raw).length + key.length + 8;
    if (usedBytes + entryBytes > BACKUP_MAX_BYTES) {
      if (included === 0) {
        // Ni la prioridad 1 (tokens) cabe: mejor no guardar una copia incompleta.
        console.warn("Version backup skipped: session data exceeds size cap");
        return false;
      }
      break;
    }
    data[key] = String(raw);
    usedBytes += entryBytes;
    included += 1;
  }
  if (included === 0) {
    return false;
  }
  const payload = JSON.stringify({ from, to, at: now, data });
  if (payload.length > BACKUP_MAX_BYTES) {
    console.warn("Version backup skipped: envelope exceeds size cap");
    return false;
  }
  storage.setItem(BACKUP_KEY, payload);
  return true;
}

export function runVersionStamp({
  storage = globalThis.localStorage,
  now = Date.now(),
  currentVersion = currentForkVersion()
} = {}) {
  if (!storage) {
    return { restored: false, backedUp: false };
  }
  try {
    const restored = maybeRestoreBackup(storage);
    const lastRunVersion = storage.getItem(LAST_RUN_VERSION_KEY);
    let backedUp = false;
    if (lastRunVersion !== currentVersion) {
      // Solo hay "actualización" si existía un sello anterior; el primer
      // arranque de una instalación nueva solo fija el sello.
      if (lastRunVersion !== null && lastRunVersion !== undefined) {
        backedUp = writeBackup(storage, { from: lastRunVersion, to: currentVersion, now });
      }
      storage.setItem(LAST_RUN_VERSION_KEY, currentVersion);
    }
    return { restored, backedUp };
  } catch (error) {
    // El sello nunca debe impedir el arranque de la app.
    console.warn("Version stamp failed", error);
    return { restored: false, backedUp: false };
  }
}

// Solo el cierre de sesión explícito (o cambio de cuenta confirmado) marca
// esta bandera; los caminos automáticos (keepAccountData) no la tocan.
export function markExplicitSignOut(storage = globalThis.localStorage) {
  try {
    storage?.setItem(EXPLICIT_SIGN_OUT_KEY, "1");
  } catch (_) {
    // Sin storage no hay nada que marcar.
  }
}

// Al iniciar sesión la bandera queda obsoleta: una sesión viva no necesita
// restauración de copia.
export function clearExplicitSignOut(storage = globalThis.localStorage) {
  try {
    storage?.removeItem(EXPLICIT_SIGN_OUT_KEY);
  } catch (_) {
    // Idem.
  }
}
