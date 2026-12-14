import { test } from "node:test";
import assert from "node:assert/strict";
import * as versionStamp from "./versionStamp.js";
import { runVersionStamp, currentForkVersion, LAST_RUN_VERSION_KEY } from "./versionStamp.js";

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

// Revisión R1: el módulo solo lleva el sello nuvio.lastRunVersion. Si vuelve a
// aparecer una copia de claves (nuvio.backup.*) o la bandera de cierre
// explícito, esta prueba falla y hay que revertir el cambio.
test("R1: el sello no copia ni restaura datos (solo nuvio.lastRunVersion)", () => {
  assert.equal(versionStamp.LAST_RUN_VERSION_KEY, "nuvio.lastRunVersion");
  const removed = [
    "BACKUP_KEY",
    "EXPLICIT_SIGN_OUT_KEY",
    "BACKUP_MAX_BYTES",
    "CRITICAL_BACKUP_KEYS",
    "markExplicitSignOut",
    "clearExplicitSignOut"
  ];
  for (const name of removed) {
    assert.equal(versionStamp[name], undefined, `${name} no debe existir tras R1`);
  }

  const storage = createStorage({
    [LAST_RUN_VERSION_KEY]: "1.4.3",
    access_token: "tok-abc",
    refresh_token: "ref-xyz"
  });
  runVersionStamp({ storage, currentVersion: "1.4.4-t1" });

  // Ni la copia vieja ni la bandera se reintroducen en el almacenamiento.
  assert.equal(storage.getItem("nuvio.backup.lastUpgrade"), null);
  assert.equal(storage.getItem("nuvio.explicitSignOut"), null);
  // Los datos originales siguen intactos y no se duplican en otro lado.
  assert.deepEqual(
    storage.keys().sort(),
    [LAST_RUN_VERSION_KEY, "access_token", "refresh_token"].sort()
  );
});

// Revisión R6d: una sola pasada de borrado de las claves heredadas. Los
// literales viven en versionStampLegacyKeys.js: la guarda de
// scripts/test-no-storage-wipe.mjs sigue leyendo versionStamp.js como texto
// (R1) y solo allí están prohibidos.
test("R6d: runVersionStamp borra una sola vez las claves heredadas", () => {
  const storage = createStorage({
    "nuvio.backup.lastUpgrade": "1.4.3",
    "nuvio.explicitSignOut": "1",
    strictDpadGridNavigation: "1",
    rotatedDpadMapping: "1",
    access_token: "tok-abc"
  });
  const removals = [];
  const originalRemoveItem = storage.removeItem;
  storage.removeItem = (key) => {
    removals.push(key);
    originalRemoveItem.call(storage, key);
  };

  const result = runVersionStamp({ storage, currentVersion: "1.4.4-t1" });

  assert.deepEqual(result, { stamped: true });
  assert.deepEqual(
    removals,
    [
      "nuvio.backup.lastUpgrade",
      "nuvio.explicitSignOut",
      "strictDpadGridNavigation",
      "rotatedDpadMapping"
    ],
    "una eliminación por clave heredada, en una sola pasada"
  );
  assert.equal(storage.getItem("nuvio.backup.lastUpgrade"), null);
  assert.equal(storage.getItem("nuvio.explicitSignOut"), null);
  assert.equal(storage.getItem("strictDpadGridNavigation"), null);
  assert.equal(storage.getItem("rotatedDpadMapping"), null);
  assert.equal(storage.getItem("access_token"), "tok-abc", "los datos de cuenta no se tocan");
  assert.equal(storage.getItem(LAST_RUN_VERSION_KEY), "1.4.4-t1");
});

test("actualización normal: el sello se actualiza y no toca otros datos", () => {
  const storage = createStorage({
    [LAST_RUN_VERSION_KEY]: "1.4.3",
    access_token: "tok-abc",
    profiles: '[{"id":"1"}]'
  });

  const result = runVersionStamp({ storage, currentVersion: "1.4.4-t1" });

  assert.deepEqual(result, { stamped: true });
  assert.equal(storage.getItem(LAST_RUN_VERSION_KEY), "1.4.4-t1");
  assert.equal(storage.getItem("access_token"), "tok-abc");
  assert.equal(storage.getItem("profiles"), '[{"id":"1"}]');
});

test("misma versión: el sello no se reescribe", () => {
  const storage = createStorage({ [LAST_RUN_VERSION_KEY]: "1.4.4-t1" });

  const result = runVersionStamp({ storage, currentVersion: "1.4.4-t1" });

  assert.deepEqual(result, { stamped: false });
  assert.equal(storage.getItem(LAST_RUN_VERSION_KEY), "1.4.4-t1");
});

test("primer arranque sin sello: fija el sello", () => {
  const storage = createStorage({ access_token: "tok" });

  const result = runVersionStamp({ storage, currentVersion: "1.4.4-t1" });

  assert.deepEqual(result, { stamped: true });
  assert.equal(storage.getItem(LAST_RUN_VERSION_KEY), "1.4.4-t1");
});

test("sin storage no hay sello y no lanza", () => {
  assert.deepEqual(runVersionStamp({ storage: null, currentVersion: "1.4.4-t1" }), {
    stamped: false
  });
});

test("runVersionStamp nunca lanza con un storage roto", () => {
  const broken = {
    getItem() {
      throw new Error("quota");
    },
    setItem() {
      throw new Error("quota");
    }
  };

  const result = runVersionStamp({ storage: broken, currentVersion: "1.4.4-t1" });
  assert.deepEqual(result, { stamped: false });
});

test("currentForkVersion usa el formato versión[-tN]", () => {
  // En Node no hay define de build: base 0.0.0 y revisión 0 → sin sufijo.
  assert.equal(currentForkVersion(), "0.0.0");
});
