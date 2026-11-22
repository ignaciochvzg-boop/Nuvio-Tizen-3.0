// Temporización y descarte del aviso de actualización del fork. Vive aparte
// de app.js para poder probarla con Date.now y LocalStore simulados.

// Máximo una comprobación automática cada 12 h (la API sin autenticar del
// GitHub permite 60 peticiones/h por IP; sobra con una comprobación al día).
export const FORK_UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
// El aviso arranca con retardo para no competir con el arranque de la TV.
export const FORK_UPDATE_STARTUP_DELAY_MS = 20000;
export const FORK_UPDATE_LAST_CHECK_KEY = "fork.update.lastCheckAt";
export const FORK_UPDATE_DISMISSED_TAG_KEY = "fork.update.dismissedTag";
// Clave usada antes del esquema -t del fork; se sigue leyendo para no volver
// a mostrar un aviso que el usuario ya descartó.
export const FORK_UPDATE_LEGACY_DISMISSED_TAG_KEY = "app_update_dismissed_tag";

export function shouldCheckForkUpdate({
  now = Date.now(),
  lastCheckAt = null,
  force = false
} = {}) {
  if (force) {
    return true;
  }
  const last = Number(lastCheckAt);
  if (!Number.isFinite(last) || last <= 0) {
    return true;
  }
  return Number(now) - last >= FORK_UPDATE_CHECK_INTERVAL_MS;
}

// El descarte es por tag: si aparece otra versión posterior, el aviso vuelve.
export function isForkUpdateDismissed({ dismissedTag = null, updateTag } = {}) {
  return Boolean(dismissedTag) && dismissedTag === String(updateTag || "");
}

// Lee el tag descartado: clave nueva primero y, si no, la legada.
export function readForkDismissedTag(store) {
  if (!store || typeof store.get !== "function") {
    return null;
  }
  const current = store.get(FORK_UPDATE_DISMISSED_TAG_KEY, null);
  if (current) {
    return current;
  }
  return store.get(FORK_UPDATE_LEGACY_DISMISSED_TAG_KEY, null);
}
