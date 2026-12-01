import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

// Almacenamiento simulado con strings crudos (mismo contrato que localStorage
// y que authManagerRefresh.test.mjs: getItem → null si no existe). Nunca
// .clear() en un storage vivo (test-no-storage-wipe): se sustituye por una
// instancia nueva en cada test.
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
    keys() {
      return [...map.keys()];
    }
  };
}

globalThis.localStorage = createStorage();
globalThis.fetch = async () => {
  throw new Error("fetch no soportado en este test");
};

const service = await import("./homeCatalogSettingsSyncService.js");
const { AuthManager } = await import("../auth/authManager.js");
const { AuthState } = await import("../auth/authState.js");
const { SessionStore } = await import("../storage/sessionStore.js");
const { addonRepository } = await import("../../data/repository/addonRepository.js");
const { HomeCatalogStore } = await import("../../data/local/homeCatalogStore.js");
const { buildOrderedHomeCatalogItems, catalogToggleKey, matchEntryForOrphanKey } =
  await import("../addons/homeCatalogs.js");

const PROFILE = 1;
const BLOB_VIEJO = "2020-01-01T00:00:00.000Z";
const BASE_URL = "https://animess.example";
const ADDON_ID = "animess://";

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

function authenticate() {
  SessionStore.accessToken = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
  SessionStore.refreshToken = "refresh-1";
  AuthManager.setState(AuthState.AUTHENTICATED);
}

function makeOnAirAddons() {
  return [
    {
      id: ADDON_ID,
      baseUrl: BASE_URL,
      displayName: "AnimES",
      catalogs: [
        ...[1, 2, 3, 4].map((index) => ({
          id: `onair-${index}`,
          apiType: "movie",
          name: `On Air ${index}`,
          showInHome: true
        })),
        { id: "movies", apiType: "movie", name: "Movies", showInHome: true }
      ]
    }
  ];
}

function remotePayloadFor(entries, { enabled = true, excludeKeys = [] } = {}) {
  return {
    items: entries
      .filter((entry) => !excludeKeys.includes(entry.key))
      .map((entry, index) => ({
        addon_id: entry.addonId,
        type: entry.type,
        catalog_id: entry.catalogId,
        enabled,
        order: index,
        custom_title: "",
        is_collection: false,
        collection_id: ""
      }))
  };
}

function seedLocal(addons, { disabled = [], stamps = null, order = null } = {}) {
  addonRepository.getInstalledAddons = async () => addons;
  const entries = buildOrderedHomeCatalogItems(addons, [], [], [], {});
  HomeCatalogStore.setForProfile(
    PROFILE,
    {
      order: order || entries.map((entry) => entry.key),
      disabled,
      customTitles: {},
      ...(stamps ? { disabledUpdatedAt: stamps } : {})
    },
    { silentSync: true }
  );
  return entries;
}

beforeEach(() => {
  globalThis.localStorage = createStorage();
  resetAuthManager();
});

afterEach(() => {
  AuthManager.stopProactiveRefresh();
});

test("A: push pendiente + blob remoto más viejo con enabled:true no reactiva los catálogos", async () => {
  authenticate();
  const addons = makeOnAirAddons();
  const entries = seedLocal(addons);
  const onAirKeys = entries.map((entry) => entry.key);
  // Los 4 On Air deshabilitados, como los dejó el usuario.
  HomeCatalogStore.setForProfile(
    PROFILE,
    { disabled: onAirKeys.slice(0, 4) },
    { silentSync: true }
  );

  const token = service.currentPullToken(PROFILE);
  service.markPendingPush(token);
  assert.notEqual(service.pendingPushVersion(token), null, "precondición: push pendiente");

  const remote = remotePayloadFor(entries); // mismos catálogos, todos enabled:true
  await service.applyPayload(PROFILE, remote, remote, BLOB_VIEJO);

  const after = HomeCatalogStore.getForProfile(PROFILE);
  onAirKeys.slice(0, 4).forEach((key) => {
    assert.ok(after.disabled.includes(key), `la clave ${key} sigue deshabilitada`);
  });
});

test("A2: una clave ausente del blob remoto nunca se reactiva (ausencia ≠ habilitado)", async () => {
  authenticate();
  const addons = makeOnAirAddons();
  const entries = seedLocal(addons);
  const lonelyKey = entries.find((entry) => entry.catalogId === "movies").key;
  HomeCatalogStore.setForProfile(PROFILE, { disabled: [lonelyKey] }, { silentSync: true });

  // El blob remoto solo trae otro addon: el catálogo local no aparece.
  const remote = {
    items: [
      {
        addon_id: "otro://",
        type: "movie",
        catalog_id: "remoto",
        enabled: true,
        order: 0,
        custom_title: "",
        is_collection: false,
        collection_id: ""
      }
    ]
  };
  await service.applyPayload(PROFILE, remote, remote, new Date().toISOString());

  const after = HomeCatalogStore.getForProfile(PROFILE);
  assert.ok(
    after.disabled.includes(lonelyKey),
    "la clave ausente del blob se conserva deshabilitada"
  );
});

test("B: la clave con la que catalogOrderScreen deshabilita es la misma que deriva el sync", () => {
  const addons = makeOnAirAddons();
  const entries = buildOrderedHomeCatalogItems(addons, [], [], [], {});
  const entry = entries[0];

  // Valor que la pantalla escribe en data-catalog-key y pasa a toggleItem.
  const toggleKey = catalogToggleKey(entry);
  assert.equal(toggleKey, entry.key);
  // syncItemKey sobre el ítem que ve la pantalla.
  assert.equal(service.syncItemKey(entry), toggleKey);
  // syncItemKey sobre el ítem tal como viaja en el blob remoto.
  const payloadItem = { addon_id: entry.addonId, type: entry.type, catalog_id: entry.catalogId };
  assert.equal(service.syncItemKey(payloadItem), toggleKey);

  // Las colecciones también.
  const collectionEntry = buildOrderedHomeCatalogItems(
    [],
    [{ id: "c1", title: "Favoritos", folders: [] }],
    [],
    [],
    []
  )[0];
  assert.equal(catalogToggleKey(collectionEntry), service.syncItemKey(collectionEntry));
});

test("herencia: si el addon cambia el id del catálogo, la clave nueva nace deshabilitada", async () => {
  authenticate();
  // Local: deshabilitado con la clave LEGADA del id antiguo (onair-v1), con la
  // marca de la decisión del usuario.
  const legacyKey = `${BASE_URL}_movie_onair-v1_On Air`;
  const addons = makeOnAirAddonsConIdNuevo();
  const entries = seedLocal(addons, {
    disabled: [legacyKey],
    stamps: { [legacyKey]: Date.now() }
  });
  const newKey = entries.find((entry) => entry.originalCatalogName === "On Air").key;
  assert.notEqual(newKey, legacyKey, "precondición: el id del catálogo cambió");

  // El blob remoto (más viejo) trae el catálogo con el id nuevo, habilitado.
  const remote = remotePayloadFor(entries);
  await service.applyPayload(PROFILE, remote, remote, BLOB_VIEJO);

  const after = HomeCatalogStore.getForProfile(PROFILE);
  assert.ok(after.disabled.includes(newKey), "la clave nueva nace deshabilitada");
  assert.ok(after.disabled.includes(legacyKey), "la clave legada se conserva");
  assert.ok(
    Number(after.disabledUpdatedAt[newKey]) > 0,
    "la clave heredada queda sellada como decisión local"
  );

  // El render también la ve deshabilitada.
  const rendered = buildOrderedHomeCatalogItems(addons, [], [], after.disabled, {});
  const renderedOnAir = rendered.find((entry) => entry.originalCatalogName === "On Air");
  assert.equal(renderedOnAir.isDisabled, true, "Home la pinta deshabilitada");

  // El push la manda como enabled:false.
  const localPayload = await service.buildLocalPayload(PROFILE);
  const pushed = localPayload.items.find((item) => item.catalog_id === "onair-v2");
  assert.equal(pushed.enabled, false, "el blob que se sube la marca deshabilitada");
});

function makeOnAirAddonsConIdNuevo() {
  return [
    {
      id: ADDON_ID,
      baseUrl: BASE_URL,
      displayName: "AnimES",
      catalogs: [
        { id: "onair-v2", apiType: "movie", name: "On Air", showInHome: true },
        { id: "movies", apiType: "movie", name: "Movies", showInHome: true }
      ]
    }
  ];
}

test("control: sin push pendiente ni marca local, el remoto más reciente sí reactiva", async () => {
  authenticate();
  const addons = makeOnAirAddons();
  const entries = seedLocal(addons);
  const onAirKeys = entries.slice(0, 4).map((entry) => entry.key);
  HomeCatalogStore.setForProfile(PROFILE, { disabled: onAirKeys }, { silentSync: true });

  const remote = remotePayloadFor(entries);
  await service.applyPayload(PROFILE, remote, remote, new Date().toISOString());

  const after = HomeCatalogStore.getForProfile(PROFILE);
  assert.deepEqual(
    after.disabled,
    [],
    "la sincronización entre dispositivos sigue pudiendo reactivar cuando gana el remoto"
  );
});

test("R4: la herencia de deshabilitado exige base + tipo + nombre (sin rama por prefijo)", () => {
  // Un solo catálogo de película: antes, cualquier clave huérfana del mismo
  // addon + tipo empataba por prefijo con el único candidato y lo apagaba.
  const addons = [
    {
      id: ADDON_ID,
      baseUrl: BASE_URL,
      displayName: "AnimES",
      catalogs: [{ id: "onair-v2", apiType: "movie", name: "On Air", showInHome: true }]
    }
  ];
  const entries = buildOrderedHomeCatalogItems(addons, [], [], [], {});
  assert.equal(entries.length, 1, "precondición: un único candidato");

  // Clave de orden huérfana (id antiguo, sin nombre): no hay identidad.
  const orphanOrderKey = `${ADDON_ID}_movie_onair-v1`;
  assert.equal(matchEntryForOrphanKey(orphanOrderKey, entries), null);
  const rebuilt = buildOrderedHomeCatalogItems(addons, [], [], [orphanOrderKey], {});
  assert.equal(rebuilt[0].isDisabled, false, "sin nombre no hay nada que heredar");

  // La clave deshabilitado (base + tipo + nombre) sigue heredando.
  const legacyKey = `${BASE_URL}_movie_onair-v1_On Air`;
  assert.equal(matchEntryForOrphanKey(legacyKey, entries), entries[0]);
  const inherited = buildOrderedHomeCatalogItems(addons, [], [], [legacyKey], {});
  assert.equal(inherited[0].isDisabled, true, "base + tipo + nombre sigue heredando");
});

test("R4: applyPayload resuelve con la caché y no espera la red", async () => {
  authenticate();
  const addons = makeOnAirAddons();
  const entries = seedLocal(addons);
  const remote = remotePayloadFor(entries);
  const calls = [];
  addonRepository.getInstalledAddons = async (options = {}) => {
    calls.push(options);
    return addons;
  };

  await service.applyPayload(PROFILE, remote, remote, new Date().toISOString());

  assert.equal(calls.length, 1, "applyPayload consulta los addons una sola vez");
  assert.equal(calls[0].cacheOnly, true, "solo caché: el pull no espera manifiestos de red");
});

test("R6a: toggleDisabled alterna la clave canónica dentro de disabled", () => {
  const addons = makeOnAirAddons();
  const entries = buildOrderedHomeCatalogItems(addons, [], [], [], {});
  const entry = entries[0];
  assert.deepEqual(HomeCatalogStore.get().disabled, [], "precondición: nada deshabilitado");

  HomeCatalogStore.toggleDisabled(entry.key, { silentSync: true });
  assert.deepEqual(
    HomeCatalogStore.get().disabled,
    [entry.key],
    "la primera llamada deshabilita con la clave canónica"
  );

  // La pantalla reenvía la clave con espacios: se canóniza y se reactiva.
  HomeCatalogStore.toggleDisabled(`  ${entry.key}  `, { silentSync: true });
  assert.deepEqual(
    HomeCatalogStore.get().disabled,
    [],
    "la segunda llamada alterna la misma clave (sin duplicados ni claves sucias)"
  );
});
