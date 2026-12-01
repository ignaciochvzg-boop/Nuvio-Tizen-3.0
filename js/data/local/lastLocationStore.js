import { LocalStore } from "../../core/storage/localStore.js";

// Fase 13: última ubicación conocida (ruta + contenido + posición) para
// ofrecer "Continuar donde lo dejaste" en un arranque en frío. Se graba en
// cada cambio de ruta y, durante la reproducción, cada ~15 s. Es datos de
// cuenta (R2): se limpia con el cierre de sesión explícito.
export const LAST_LOCATION_STORAGE_KEY = "nuvio.lastLocation.v1";

// Reproducción: una muestra cada ~15 s (el timer del reproductor también
// llama a esta cadencia; el tope evita escrituras rápidas accidentales).
export const LAST_LOCATION_PLAYBACK_SAMPLE_MS = 15000;

// Límite de los params de navegación guardados (localStorage es escaso).
// Revisión R2: 8 KB (antes 64 KB); los params del reproductor ni se guardan.
const MAX_PARAMS_JSON_BYTES = 8 * 1024;

// Revisión R2: marca que la sesión caducó o se cerró sin acción del usuario
// (markSessionExpired / signOut con keepAccountData). Autoriza UN intento de
// oferta "Continuar donde lo dejaste" en el próximo arranque en frío y se
// consume al ofrecerse. Un cierre pedido por el usuario no la pone.
export const PENDING_RESUME_OFFER_STORAGE_KEY = "nuvio.pendingResumeOffer";

export function markPendingResumeOffer(storage = globalThis.localStorage) {
  try {
    storage?.setItem(PENDING_RESUME_OFFER_STORAGE_KEY, "1");
  } catch (_) {
    // Sin storage no hay nada que marcar.
  }
}

export function consumePendingResumeOffer(storage = globalThis.localStorage) {
  try {
    if (!storage) {
      return false;
    }
    const pending = storage.getItem(PENDING_RESUME_OFFER_STORAGE_KEY);
    if (!pending) {
      return false;
    }
    storage.removeItem(PENDING_RESUME_OFFER_STORAGE_KEY);
    return true;
  } catch (_) {
    return false;
  }
}

let lastPlaybackSampleAt = 0;

function sanitizeParams(params) {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return { value: {}, omitted: false };
  }
  try {
    const json = JSON.stringify(params);
    if (json.length > MAX_PARAMS_JSON_BYTES) {
      return { value: {}, omitted: true };
    }
    return { value: JSON.parse(json), omitted: false };
  } catch (_) {
    return { value: {}, omitted: true };
  }
}

function toFiniteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function readLastLocation() {
  const value = LocalStore.get(LAST_LOCATION_STORAGE_KEY);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const route = String(value.route || "").trim();
  if (!route) {
    return null;
  }
  const params =
    value.params && typeof value.params === "object" && !Array.isArray(value.params)
      ? value.params
      : {};
  return {
    route,
    params,
    paramsIncomplete: Boolean(value.paramsIncomplete),
    contentId: String(value.contentId || "").trim() || null,
    mediaType: String(value.mediaType || "").trim() || null,
    title: String(value.title || "").trim() || null,
    episodeTitle: String(value.episodeTitle || "").trim() || null,
    season:
      Number.isFinite(Number(value.season)) && value.season !== null ? Number(value.season) : null,
    episode:
      Number.isFinite(Number(value.episode)) && value.episode !== null
        ? Number(value.episode)
        : null,
    positionMs: Math.max(0, Math.trunc(toFiniteNumber(value.positionMs))),
    durationMs: Math.max(0, Math.trunc(toFiniteNumber(value.durationMs))),
    updatedAt: Math.trunc(toFiniteNumber(value.updatedAt))
  };
}

export function saveLastLocation(entry) {
  if (!entry || typeof entry !== "object") {
    return false;
  }
  LocalStore.set(LAST_LOCATION_STORAGE_KEY, entry);
  return true;
}

export function clearLastLocation() {
  LocalStore.remove(LAST_LOCATION_STORAGE_KEY);
}

export const LastLocationTracker = {
  // Llamado por el Router en cada cambio de ruta: conserva el contenido y la
  // posición conocidos y actualiza la ruta/params a la pantalla actual.
  // Revisión R2: nunca guarda los params del reproductor (pueden traer URLs de
  // stream enormes); "Continuar donde lo dejaste" reanuda por contentId/mediaType.
  // Revisión R6c: además de la ruta se comparan los params serializados (con el
  // tope de 8 KB ya aplicado), para que un detail→detail con otro contenido se
  // guarde; si no cambió nada, no hay escritura.
  recordRouteChange(route, params) {
    try {
      const routeName = String(route || "").trim();
      if (!routeName) {
        return false;
      }
      const sanitized =
        routeName === "player" ? { value: {}, omitted: false } : sanitizeParams(params);
      const previous = readLastLocation() || {};
      const previousParams = JSON.stringify(previous.params || {});
      const nextParams = JSON.stringify(sanitized.value);
      const paramsIncomplete = Boolean(previous.paramsIncomplete);
      if (
        previous.route === routeName &&
        previousParams === nextParams &&
        paramsIncomplete === sanitized.omitted
      ) {
        return false;
      }
      saveLastLocation({
        ...previous,
        route: routeName,
        params: sanitized.value,
        paramsIncomplete: sanitized.omitted,
        updatedAt: Date.now()
      });
      return true;
    } catch (error) {
      console.warn("Last location route record failed", error);
      return false;
    }
  },

  // Llamado por el reproductor cada ~15 s durante la reproducción: guarda
  // contenido, temporada/episodio y posición. La ruta ya apunta al reproductor
  // (se registró al abrir la pantalla).
  recordPlayback(context, positionMs, durationMs, now = Date.now()) {
    try {
      if (now - lastPlaybackSampleAt < LAST_LOCATION_PLAYBACK_SAMPLE_MS) {
        return false;
      }
      const safePosition = Math.max(0, Math.trunc(toFiniteNumber(positionMs)));
      if (!context?.itemId || safePosition <= 0) {
        return false;
      }
      lastPlaybackSampleAt = now;
      const previous = readLastLocation() || {};
      saveLastLocation({
        ...previous,
        contentId: String(context.itemId),
        mediaType: String(context.itemType || "movie"),
        title: String(context.episodeTitle || context.title || "").trim() || null,
        episodeTitle: String(context.episodeTitle || "").trim() || null,
        season:
          Number.isFinite(Number(context.season)) && context.season !== null
            ? Number(context.season)
            : null,
        episode:
          Number.isFinite(Number(context.episode)) && context.episode !== null
            ? Number(context.episode)
            : null,
        positionMs: safePosition,
        durationMs: Math.max(0, Math.trunc(toFiniteNumber(durationMs))),
        updatedAt: now
      });
      return true;
    } catch (error) {
      console.warn("Last location playback record failed", error);
      return false;
    }
  }
};
