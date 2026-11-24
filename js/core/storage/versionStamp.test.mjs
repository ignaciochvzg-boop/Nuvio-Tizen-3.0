import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runVersionStamp,
  markExplicitSignOut,
  clearExplicitSignOut,
  currentForkVersion,
  LAST_RUN_VERSION_KEY,
  BACKUP_KEY,
  EXPLICIT_SIGN_OUT_KEY,
  CRITICAL_BACKUP_KEYS,
  BACKUP_MAX_BYTES
} from "./versionStamp.js";

// Almacenamiento simulado con valores crudos (mismo contrato que localStorage:
// strings crudos, getItem → null si no existe).
function createStorage(initial = {}) {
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
    keys() {
      return [...map.keys()];
    }
  };
}

test("los nombres de clave del backup existen en el código (no inventados)", () => {
  // Si alguno de estos falla, la clave real fue renombrada en su Store: actualizar
  // CRITICAL_BACKUP_KEYS con el nombre real, no agregar nombres nuevos a ciegas.
  assert.ok(CRITICAL_BACKUP_KEYS.includes("access_token")); // sessionStore.js
  assert.ok(CRITICAL_BACKUP_KEYS.includes("refresh_token")); // sessionStore.js
  assert.ok(CRITICAL_BACKUP_KEYS.includes("profiles")); // profileScopedStore.js
  assert.ok(CRITICAL_BACKUP_KEYS.includes("nuvioServerConfigurationV1")); // serverConfigurationStore.js
  assert.ok(CRITICAL_BACKUP_KEYS.includes("themeSettings")); // themeStore.js
  assert.ok(CRITICAL_BACKUP_KEYS.includes("nuvio.userKeys.v1")); // userKeysStore.js (Fase 12)
  assert.ok(BACKUP_MAX_BYTES <= 200 * 1024);
});

test("actualización normal: copia creada, datos intactos, sello actualizado", () => {
  const storage = createStorage({
    [LAST_RUN_VERSION_KEY]: "1.4.3",
    access_token: "tok-abc",
    refresh_token: "ref-xyz",
    is_anonymous_session: "0",
    profiles: '[{"id":"1"}]'
  });

  const result = runVersionStamp({
    storage,
    now: 1_700_000_000_000,
    currentVersion: "1.4.4-t1"
  });

  assert.equal(result.backedUp, true);
  assert.equal(result.restored, false);

  const backup = JSON.parse(storage.getItem(BACKUP_KEY));
  assert.equal(backup.from, "1.4.3");
  assert.equal(backup.to, "1.4.4-t1");
  assert.equal(backup.at, 1_700_000_000_000);
  assert.equal(backup.data.access_token, "tok-abc");
  assert.equal(backup.data.refresh_token, "ref-xyz");
  assert.equal(backup.data.profiles, '[{"id":"1"}]');

  // Los datos originales siguen vivos (el backup solo lee).
  assert.equal(storage.getItem("access_token"), "tok-abc");
  assert.equal(storage.getItem("profiles"), '[{"id":"1"}]');
  assert.equal(storage.getItem(LAST_RUN_VERSION_KEY), "1.4.4-t1");
});

test("primer arranque sin sello: fija el sello y no crea copia", () => {
  const storage = createStorage({ access_token: "tok" });

  const result = runVersionStamp({ storage, now: 1, currentVersion: "1.4.4-t1" });

  assert.equal(result.backedUp, false);
  assert.equal(storage.getItem(LAST_RUN_VERSION_KEY), "1.4.4-t1");
  assert.equal(storage.getItem(BACKUP_KEY), null);
});

test("sesión vacía + copia + sin bandera: restaura una vez y consume la copia", () => {
  const backupPayload = JSON.stringify({
    from: "1.4.3",
    to: "1.4.4-t1",
    at: 1,
    data: { access_token: "tok-old", refresh_token: "ref-old", profiles: '[{"id":"1"}]' }
  });
  const storage = createStorage({
    [LAST_RUN_VERSION_KEY]: "1.4.4-t1",
    [BACKUP_KEY]: backupPayload
    // sin access_token: sesión vacía
  });

  const result = runVersionStamp({ storage, now: 2, currentVersion: "1.4.4-t1" });

  assert.equal(result.restored, true);
  assert.equal(storage.getItem("access_token"), "tok-old");
  assert.equal(storage.getItem("refresh_token"), "ref-old");
  assert.equal(storage.getItem("profiles"), '[{"id":"1"}]');
  // "una vez": la copia se consume tras restaurar.
  assert.equal(storage.getItem(BACKUP_KEY), null);
});

test("cierre explícito: no restaura la copia", () => {
  const backupPayload = JSON.stringify({
    from: "1.4.3",
    to: "1.4.4-t1",
    at: 1,
    data: { access_token: "tok-old", refresh_token: "ref-old" }
  });
  const storage = createStorage({
    [LAST_RUN_VERSION_KEY]: "1.4.4-t1",
    [BACKUP_KEY]: backupPayload,
    [EXPLICIT_SIGN_OUT_KEY]: "1"
  });

  const result = runVersionStamp({ storage, now: 2, currentVersion: "1.4.4-t1" });

  assert.equal(result.restored, false);
  assert.equal(storage.getItem("access_token"), null);
  // La copia queda intacta por si el usuario vuelve a iniciar sesión.
  assert.equal(storage.getItem(BACKUP_KEY), backupPayload);
});

test("con sesión viva no se restaura y la copia no se toca", () => {
  const backupPayload = JSON.stringify({
    from: "1.4.3",
    to: "1.4.4-t1",
    at: 1,
    data: { access_token: "tok-old" }
  });
  const storage = createStorage({
    [LAST_RUN_VERSION_KEY]: "1.4.4-t1",
    [BACKUP_KEY]: backupPayload,
    access_token: "tok-live"
  });

  const result = runVersionStamp({ storage, now: 2, currentVersion: "1.4.4-t1" });

  assert.equal(result.restored, false);
  assert.equal(storage.getItem("access_token"), "tok-live");
  assert.equal(storage.getItem(BACKUP_KEY), backupPayload);
});

test("si la sesión no cabe en el tope de 200 KB no se guarda copia incompleta", () => {
  const hugeToken = "x".repeat(BACKUP_MAX_BYTES + 1024);
  const storage = createStorage({
    [LAST_RUN_VERSION_KEY]: "1.4.3",
    access_token: hugeToken,
    refresh_token: "ref"
  });

  const result = runVersionStamp({ storage, now: 3, currentVersion: "1.4.4-t1" });

  assert.equal(result.backedUp, false);
  assert.equal(storage.getItem(BACKUP_KEY), null);
  // El sello se actualiza igual (no hay reintento en caliente).
  assert.equal(storage.getItem(LAST_RUN_VERSION_KEY), "1.4.4-t1");
  assert.equal(storage.getItem("access_token"), hugeToken);
});

test("bandera de cierre explícito: marcar y borrar", () => {
  const storage = createStorage();

  markExplicitSignOut(storage);
  assert.equal(storage.getItem(EXPLICIT_SIGN_OUT_KEY), "1");

  clearExplicitSignOut(storage);
  assert.equal(storage.getItem(EXPLICIT_SIGN_OUT_KEY), null);
});

test("runVersionStamp nunca lanza con un storage roto", () => {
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

  const result = runVersionStamp({ storage: broken, now: 4, currentVersion: "1.4.4-t1" });
  assert.deepEqual(result, { restored: false, backedUp: false });
});

test("currentForkVersion usa el formato versión[-tN]", () => {
  // En Node no hay define de build: base 0.0.0 y revisión 0 → sin sufijo.
  assert.equal(currentForkVersion(), "0.0.0");
});
