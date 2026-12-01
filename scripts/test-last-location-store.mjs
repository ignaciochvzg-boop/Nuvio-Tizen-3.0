import test from "node:test";
import assert from "node:assert/strict";

// Revisión R2 (Fase 13): "Continuar donde lo dejaste" solo se ofrece si la
// sesión caducó o se cerró sin acción del usuario (nuvio.pendingResumeOffer),
// el botón Reanudar abre la ficha del contenido y lastLocationStore no guarda
// los params del reproductor (tope 8 KB).
// Revisión R6c: la escritura ocurre si cambia la ruta O los params serializados
// (detail→detail con otro contenido también se guarda).

function createLocalStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    raw() {
      return map;
    }
  };
}

globalThis.localStorage = createLocalStorage();
globalThis.sessionStorage = createLocalStorage();

const {
  LastLocationTracker,
  readLastLocation,
  markPendingResumeOffer,
  consumePendingResumeOffer,
  LAST_LOCATION_STORAGE_KEY,
  PENDING_RESUME_OFFER_STORAGE_KEY
} = await import("../js/data/local/lastLocationStore.js");
const { clearAccountLocalData } = await import("../js/core/auth/accountLocalDataReset.js");

function resetStorage(initial = {}) {
  globalThis.localStorage = createLocalStorage(initial);
}

test("los params del reproductor no se guardan", () => {
  resetStorage();

  LastLocationTracker.recordRouteChange("player", {
    url: "https://cdn.example.test/movie.mkv?token=" + "x".repeat(5000),
    streams: [{ url: "a" }, { url: "b" }]
  });

  const entry = readLastLocation();
  assert.equal(entry.route, "player");
  assert.deepEqual(entry.params, {});
  assert.equal(entry.paramsIncomplete, false, "no es una omisión por tamaño: es deliberada");
});

test("R6c: se escribe si cambia la ruta o los params (detail→detail)", () => {
  resetStorage();

  assert.equal(LastLocationTracker.recordRouteChange("detail", { itemId: "1" }), true);
  const first = globalThis.localStorage.getItem(LAST_LOCATION_STORAGE_KEY);

  // Mismo detail con otro contenido: hay que guardarlo (R6c).
  assert.equal(LastLocationTracker.recordRouteChange("detail", { itemId: "2" }), true);
  const second = globalThis.localStorage.getItem(LAST_LOCATION_STORAGE_KEY);
  assert.notEqual(second, first, "detail→detail reescribe con los params nuevos");
  assert.equal(readLastLocation().params.itemId, "2");

  // Mismos params en la misma ruta: no reescribe.
  assert.equal(LastLocationTracker.recordRouteChange("detail", { itemId: "2" }), false);
  assert.equal(
    globalThis.localStorage.getItem(LAST_LOCATION_STORAGE_KEY),
    second,
    "misma ruta y mismos params no reescriben"
  );

  assert.equal(LastLocationTracker.recordRouteChange("home", {}), true);
  assert.notEqual(globalThis.localStorage.getItem(LAST_LOCATION_STORAGE_KEY), second);
});

test("tope de 8 KB para los params", () => {
  resetStorage();

  LastLocationTracker.recordRouteChange("detail", { blob: "x".repeat(9 * 1024) });

  const entry = readLastLocation();
  assert.deepEqual(entry.params, {});
  assert.equal(entry.paramsIncomplete, true);
  assert.ok(globalThis.localStorage.getItem(LAST_LOCATION_STORAGE_KEY).length < 16 * 1024);
});

test("marcar y consumir la oferta pendiente: un solo intento", () => {
  resetStorage();

  assert.equal(consumePendingResumeOffer(), false, "sin marca no hay oferta");
  markPendingResumeOffer();
  assert.equal(globalThis.localStorage.getItem(PENDING_RESUME_OFFER_STORAGE_KEY), "1");
  assert.equal(consumePendingResumeOffer(), true, "la marca autoriza un intento");
  assert.equal(
    globalThis.localStorage.getItem(PENDING_RESUME_OFFER_STORAGE_KEY),
    null,
    "se borra al ofrecerse"
  );
  assert.equal(consumePendingResumeOffer(), false, "no se ofrece dos veces");
});

test("un storage roto no lanza al marcar ni al consumir", () => {
  const broken = {
    getItem() {
      throw new Error("quota");
    },
    setItem() {
      throw new Error("quota");
    },
    removeItem() {
      throw new Error("quota");
    }
  };

  assert.doesNotThrow(() => markPendingResumeOffer(broken));
  assert.equal(consumePendingResumeOffer(broken), false);
  assert.equal(consumePendingResumeOffer(null), false);
});

test("el cierre de sesión explícito limpia la última ubicación", () => {
  resetStorage({
    [LAST_LOCATION_STORAGE_KEY]: JSON.stringify({ route: "player", positionMs: 1000 }),
    [PENDING_RESUME_OFFER_STORAGE_KEY]: "1",
    profiles: "[]",
    access_token: "tok-device-level"
  });

  clearAccountLocalData(globalThis.localStorage, globalThis.sessionStorage);

  assert.equal(
    globalThis.localStorage.getItem(LAST_LOCATION_STORAGE_KEY),
    null,
    "nuvio.lastLocation.v1 debe estar en ACCOUNT_LOCAL_STORAGE_KEYS"
  );
  assert.equal(
    globalThis.localStorage.getItem(PENDING_RESUME_OFFER_STORAGE_KEY),
    null,
    "R6b: nuvio.pendingResumeOffer también es de cuenta (sin oferta tras cerrar a mano)"
  );
  assert.equal(globalThis.localStorage.getItem("profiles"), null);
  assert.equal(
    globalThis.localStorage.getItem("access_token"),
    "tok-device-level",
    "los tokens no son de cuenta local"
  );
});

test("recordPlayback conserva contentId/mediaType para la ficha", () => {
  resetStorage();
  // En producción la ruta del reproductor se registra al abrir la pantalla.
  LastLocationTracker.recordRouteChange("player", {});

  assert.equal(
    LastLocationTracker.recordPlayback(
      { itemId: "tt123", itemType: "movie", title: "Movie" },
      65000,
      600000,
      Date.now()
    ),
    true
  );

  const entry = readLastLocation();
  assert.equal(entry.contentId, "tt123");
  assert.equal(entry.mediaType, "movie");
  assert.equal(entry.positionMs, 65000);
});
