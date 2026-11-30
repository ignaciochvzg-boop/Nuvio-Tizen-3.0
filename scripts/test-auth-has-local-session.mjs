import test from "node:test";
import assert from "node:assert/strict";

// Revisión R3 (Fase 13): AuthManager.hasLocalSession (AUTHENTICATED o
// SESSION_EXPIRED). Las guardas de UI, colas y marcado de cambios pendientes
// de sincronización "siguen como si hubiera sesión"; la red autenticada
// (pull/push/rpc) sigue exigiendo isAuthenticated (solo AUTHENTICATED).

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
    }
  };
}

// Los módulos leen localStorage en el top-level: el storage debe existir antes
// del import dinámico (mismo patrón que authManagerRefresh.test.mjs).
globalThis.localStorage = createStorage();

let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
};

const { AuthManager } = await import("../js/core/auth/authManager.js");
const { AuthState } = await import("../js/core/auth/authState.js");
const {
  queueProfileSettingsCloudSync,
  stopProfileSettingsCloudSync,
  hasProfileSettingsCloudSyncPending
} = await import("../js/data/local/profileScopedStore.js");
const { HomeCatalogSettingsSyncService } =
  await import("../js/core/profile/homeCatalogSettingsSyncService.js");

function reset() {
  globalThis.localStorage = createStorage();
  AuthManager.state = AuthState.LOADING;
  AuthManager.listeners = [];
  AuthManager.sessionGeneration = 0;
  AuthManager.lastRefreshFailureKind = null;
  AuthManager.sessionExpiredUserId = null;
  AuthManager.stopProactiveRefresh();
  fetchCalls = 0;
}

test.afterEach(async () => {
  await stopProfileSettingsCloudSync();
  AuthManager.stopProactiveRefresh();
});

test("hasLocalSession: AUTHENTICATED y SESSION_EXPIRED; nada más", () => {
  reset();

  AuthManager.state = AuthState.LOADING;
  assert.equal(AuthManager.hasLocalSession, false);
  assert.equal(AuthManager.isAuthenticated, false);

  AuthManager.state = AuthState.SIGNED_OUT;
  assert.equal(AuthManager.hasLocalSession, false);
  assert.equal(AuthManager.isAuthenticated, false);

  AuthManager.state = AuthState.AUTHENTICATED;
  assert.equal(AuthManager.hasLocalSession, true);
  assert.equal(AuthManager.isAuthenticated, true, "isAuthenticated no cambia de significado");

  AuthManager.state = AuthState.SESSION_EXPIRED;
  assert.equal(AuthManager.hasLocalSession, true, "la sesión caducada sigue siendo sesión local");
  assert.equal(
    AuthManager.isAuthenticated,
    false,
    "la red autenticada sigue pidiendo isAuthenticated"
  );
});

test("markSessionExpired deja hasLocalSession y marca la oferta pendiente", () => {
  reset();
  AuthManager.state = AuthState.AUTHENTICATED;

  AuthManager.markSessionExpired();

  assert.equal(AuthManager.getAuthState(), AuthState.SESSION_EXPIRED);
  assert.equal(AuthManager.hasLocalSession, true);
  assert.equal(
    globalThis.localStorage.getItem("nuvio.pendingResumeOffer"),
    "1",
    "caducar sin acción del usuario autoriza Continuar donde lo dejaste"
  );
});

test("queueProfileSettingsCloudSync marca el cambio con la sesión caducada", async () => {
  reset();
  AuthManager.state = AuthState.SESSION_EXPIRED;

  queueProfileSettingsCloudSync("1", 60000);

  assert.equal(
    hasProfileSettingsCloudSyncPending("1"),
    true,
    "un cambio hecho con la sesión caducada debe empujarse tras reautenticar"
  );
  await stopProfileSettingsCloudSync();
});

test("queueProfileSettingsCloudSync NO marca nada sin sesión local", async () => {
  reset();
  AuthManager.state = AuthState.SIGNED_OUT;

  queueProfileSettingsCloudSync("1", 60000);

  assert.equal(
    hasProfileSettingsCloudSyncPending("1"),
    false,
    "sin sesión (cierre explícito) los cambios se quedan locales"
  );
  await stopProfileSettingsCloudSync();
});

test("home catalog: triggerPush marca el pendiente con la sesión caducada", () => {
  reset();
  AuthManager.state = AuthState.SESSION_EXPIRED;

  HomeCatalogSettingsSyncService.triggerPush("1");

  const pending = JSON.parse(
    globalThis.localStorage.getItem("homeCatalogSettingsPendingPushTokens")
  );
  assert.ok(pending && typeof pending === "object", "el marcador de pendientes existe");
  assert.ok(
    Object.keys(pending).some((token) => token.endsWith(":1")),
    "el token de perfil queda marcado para empujar tras reautenticar"
  );
  assert.equal(fetchCalls, 0, "triggerPush no toca la red al marcar");
});

test("home catalog: push y pull siguen exigiendo red autenticada", async () => {
  reset();
  AuthManager.state = AuthState.SESSION_EXPIRED;

  const pushed = await HomeCatalogSettingsSyncService.push("1");
  const pulled = await HomeCatalogSettingsSyncService.pull("1");

  assert.equal(pushed, false, "el push de red NO cambió a hasLocalSession");
  assert.equal(pulled, false, "el pull de red NO cambió a hasLocalSession");
  assert.equal(fetchCalls, 0, "sin sesión viva no se hace ninguna llamada");
});
