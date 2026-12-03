import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

// Almacenamiento simulado con strings crudos (mismo contrato que localStorage
// y que versionStamp.test.mjs: getItem → null si no existe).
function createStorage() {
  const map = new Map();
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
    clear() {
      map.clear();
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    get length() {
      return map.size;
    },
    keys() {
      return [...map.keys()];
    }
  };
}

// Los módulos leen localStorage en el top-level (syncBackoffPolicy,
// pluginCodeStore): el storage tiene que existir antes del import dinámico.
globalThis.localStorage = createStorage();

// fetch simulado: cada caso instala su handler. Se toleran varias llamadas
// por petición porque fetchSupabaseAuth reintenta con el backend fallback
// ante 5xx/red (el fallback no está configurado en Node, pero el mock no
// debe asumir un único intento).
let fetchHandler = null;
let fetchCalls = 0;
globalThis.fetch = async (...args) => {
  fetchCalls += 1;
  if (!fetchHandler) {
    throw new Error("fetch handler no configurado para este test");
  }
  return fetchHandler(...args);
};

const { AuthManager } = await import("./authManager.js");
const { AuthState } = await import("./authState.js");
const { SessionStore } = await import("../storage/sessionStore.js");

// JWT mínimo pero decodificable (decodeJwtPayload usa atob sobre base64url).
function makeJwt({ sub = "user-1", exp } = {}) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const payload = { sub };
  if (typeof exp === "number") {
    payload.exp = exp;
  }
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.sig`;
}

function resetAuthManager() {
  AuthManager.state = AuthState.LOADING;
  AuthManager.listeners = [];
  AuthManager.sessionGeneration = 0;
  AuthManager.cachedEffectiveUserId = null;
  AuthManager.cachedEffectiveUserSourceUserId = null;
  AuthManager.refreshPromise = null;
  AuthManager.lastRefreshFailureKind = null;
  AuthManager.sessionExpiredUserId = null;
  AuthManager.reauthFromSessionExpired = false;
  AuthManager.reauthSameAccount = false;
  AuthManager.stopProactiveRefresh();
}

beforeEach(() => {
  // Nunca .clear() en un storage vivo (test-no-storage-wipe): se sustituye
  // por una instancia nueva, mismo contrato getItem/setItem/removeItem.
  globalThis.localStorage = createStorage();
  resetAuthManager();
  fetchHandler = null;
  fetchCalls = 0;
});

afterEach(() => {
  // Nunca dejar timers proactivos colgados en Node.
  AuthManager.stopProactiveRefresh();
  fetchHandler = null;
});

test("refresh con 500: la sesión sigue autenticada (fallo transitorio)", async () => {
  SessionStore.accessToken = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
  SessionStore.refreshToken = "refresh-1";
  AuthManager.setState(AuthState.AUTHENTICATED);
  fetchHandler = async () => new Response("backend unavailable", { status: 500 });

  const refreshed = await AuthManager.refreshSessionIfNeeded({ force: true });

  assert.equal(refreshed, true, "con token vivo el refresh transitorio devuelve true");
  assert.equal(AuthManager.getAuthState(), AuthState.AUTHENTICATED);
  assert.equal(AuthManager.lastRefreshFailureKind, "transient");
  assert.equal(SessionStore.refreshToken, "refresh-1", "no se borra la sesión");
  assert.ok(fetchCalls >= 1);
});

test("refresh con error de red: la sesión sigue autenticada", async () => {
  SessionStore.accessToken = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
  SessionStore.refreshToken = "refresh-1";
  AuthManager.setState(AuthState.AUTHENTICATED);
  fetchHandler = async () => {
    throw new TypeError("Failed to fetch");
  };

  const refreshed = await AuthManager.refreshSessionIfNeeded({ force: true });

  assert.equal(refreshed, true);
  assert.equal(AuthManager.getAuthState(), AuthState.AUTHENTICATED);
  assert.equal(AuthManager.lastRefreshFailureKind, "transient");
  assert.equal(SessionStore.accessToken !== null, true, "el access token sigue ahí");
  assert.equal(SessionStore.refreshToken, "refresh-1");
});

test("400 invalid_grant: SESSION_EXPIRED sin borrado (R7a, divergencia deliberada del fork)", async () => {
  const profilesSentinel = JSON.stringify([{ id: "p1", name: "Nico" }]);
  SessionStore.accessToken = makeJwt({ sub: "user-1", exp: Math.floor(Date.now() / 1000) + 3600 });
  SessionStore.refreshToken = "refresh-1";
  globalThis.localStorage.setItem("profiles", profilesSentinel);
  AuthManager.setState(AuthState.AUTHENTICATED);

  const observedStates = [];
  const unsubscribe = AuthManager.subscribe((state) => observedStates.push(state));

  fetchHandler = async () =>
    new Response(
      JSON.stringify({ error: "invalid_grant", error_description: "Refresh Token not found" }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" }
      }
    );

  try {
    const refreshed = await AuthManager.refreshSessionIfNeeded({ force: true });

    assert.equal(refreshed, false);
    // R7a: divergencia deliberada del fork: no se pierden datos al caducar la
    // sesión. invalid_grant ya no hace signOut: la sesión pasa a
    // SESSION_EXPIRED (aviso QR, identidad para reautenticación) conservando
    // datos y tokens; un cierre pedido por el usuario sí borra todo.
    if (AuthManager.teardownPromise) {
      await AuthManager.teardownPromise.catch(() => {});
    }
    // subscribe() notifica el estado actual de inmediato (AUTHENTICATED).
    assert.deepEqual(observedStates, [AuthState.AUTHENTICATED, AuthState.SESSION_EXPIRED]);
    assert.equal(AuthManager.getAuthState(), AuthState.SESSION_EXPIRED);
    assert.equal(
      globalThis.localStorage.getItem("profiles"),
      profilesSentinel,
      "R7a: los datos locales se conservan en invalid_grant"
    );
    assert.equal(SessionStore.refreshToken, "refresh-1", "R7a: el refresh token se conserva");
    assert.ok(SessionStore.accessToken, "R7a: el access token se conserva");
    assert.equal(
      AuthManager.teardownPromise,
      null,
      "R7a: invalid_grant no dispara teardown de cierre"
    );
    assert.equal(
      AuthManager.wasLastSessionRefreshTransientFailure(),
      false,
      "el fallo por refresh inválido no queda marcado como transitorio"
    );
  } finally {
    unsubscribe();
  }
});

test("sin access token + fallo transitorio: error reintentable y SIN signOut", async () => {
  SessionStore.refreshToken = "refresh-1";
  globalThis.localStorage.setItem("profiles", JSON.stringify([{ id: "p1" }]));
  AuthManager.setState(AuthState.AUTHENTICATED);
  fetchHandler = async () => {
    throw new TypeError("Failed to fetch");
  };

  await assert.rejects(
    () => AuthManager.getEffectiveUserId(),
    (error) => {
      assert.equal(error.retryable, true, "el error es reintentable");
      assert.equal(error.code, "SESSION_REFRESH_TRANSIENT");
      return true;
    }
  );

  assert.equal(AuthManager.getAuthState(), AuthState.AUTHENTICATED, "no se cierra la sesión");
  assert.equal(SessionStore.refreshToken, "refresh-1", "el refresh token sigue intacto");
  assert.ok(globalThis.localStorage.getItem("profiles"), "los datos locales siguen intactos");
});
