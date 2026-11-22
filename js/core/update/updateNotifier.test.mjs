import { test } from "node:test";
import assert from "node:assert/strict";
import {
  shouldCheckForkUpdate,
  isForkUpdateDismissed,
  readForkDismissedTag,
  FORK_UPDATE_CHECK_INTERVAL_MS,
  FORK_UPDATE_STARTUP_DELAY_MS,
  FORK_UPDATE_LAST_CHECK_KEY,
  FORK_UPDATE_DISMISSED_TAG_KEY,
  FORK_UPDATE_LEGACY_DISMISSED_TAG_KEY
} from "./updateNotifier.js";
import { shouldShowUpdate } from "./updateBannerPolicy.js";

function createFakeStore(initial = {}) {
  const memory = new Map(Object.entries(initial));
  return {
    memory,
    get(key, defaultValue = null) {
      return memory.has(key) ? memory.get(key) : defaultValue;
    },
    set(key, value) {
      memory.set(key, value);
    }
  };
}

test("retardo de arranque y límite de comprobación", () => {
  assert.equal(FORK_UPDATE_STARTUP_DELAY_MS, 20000);
  assert.equal(FORK_UPDATE_CHECK_INTERVAL_MS, 12 * 60 * 60 * 1000);
});

test("la primera comprobación siempre se permite", () => {
  assert.equal(shouldCheckForkUpdate({ now: 1_700_000_000_000, lastCheckAt: null }), true);
  assert.equal(shouldCheckForkUpdate({ now: 1_700_000_000_000, lastCheckAt: 0 }), true);
  assert.equal(shouldCheckForkUpdate({ now: 1_700_000_000_000, lastCheckAt: "garbage" }), true);
});

test("dentro de las 12 h no vuelve a comprobar; pasadas, sí", () => {
  const now = 1_700_000_000_000;
  const oneHourAgo = now - 60 * 60 * 1000;
  const thirteenHoursAgo = now - 13 * 60 * 60 * 1000;
  assert.equal(shouldCheckForkUpdate({ now, lastCheckAt: oneHourAgo }), false);
  assert.equal(shouldCheckForkUpdate({ now, lastCheckAt: thirteenHoursAgo }), true);
  assert.equal(
    shouldCheckForkUpdate({ now, lastCheckAt: now - FORK_UPDATE_CHECK_INTERVAL_MS }),
    true
  );
  assert.equal(
    shouldCheckForkUpdate({ now, lastCheckAt: now - FORK_UPDATE_CHECK_INTERVAL_MS + 1 }),
    false
  );
});

test("force ignora el límite (comprobación manual desde Ajustes)", () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldCheckForkUpdate({ now, lastCheckAt: now, force: true }), true);
});

test("flujo completo con LocalStore y Date.now simulados", () => {
  const store = createFakeStore();
  const t0 = 1_700_000_000_000;

  // Arranque: sin registro -> comprueba y guarda el intento.
  let lastCheckAt = store.get(FORK_UPDATE_LAST_CHECK_KEY, null);
  assert.equal(shouldCheckForkUpdate({ now: t0, lastCheckAt }), true);
  store.set(FORK_UPDATE_LAST_CHECK_KEY, t0);

  // Una hora después: no.
  lastCheckAt = store.get(FORK_UPDATE_LAST_CHECK_KEY, null);
  assert.equal(shouldCheckForkUpdate({ now: t0 + 60 * 60 * 1000, lastCheckAt }), false);

  // Trece horas después: sí.
  lastCheckAt = store.get(FORK_UPDATE_LAST_CHECK_KEY, null);
  assert.equal(shouldCheckForkUpdate({ now: t0 + 13 * 60 * 60 * 1000, lastCheckAt }), true);
});

test("el descarte es por tag: otra versión posterior vuelve a avisar", () => {
  assert.equal(
    isForkUpdateDismissed({ dismissedTag: "v1.4.4-t1", updateTag: "v1.4.4-t1" }),
    true
  );
  assert.equal(isForkUpdateDismissed({ dismissedTag: "v1.4.4-t1", updateTag: "v1.4.5" }), false);
  assert.equal(isForkUpdateDismissed({ dismissedTag: null, updateTag: "v1.4.4-t1" }), false);
});

test("readForkDismissedTag: clave nueva primero y la legada como respaldo", () => {
  const legacyOnly = createFakeStore({
    [FORK_UPDATE_LEGACY_DISMISSED_TAG_KEY]: "v1.4.3"
  });
  assert.equal(readForkDismissedTag(legacyOnly), "v1.4.3");

  const both = createFakeStore({
    [FORK_UPDATE_DISMISSED_TAG_KEY]: "v1.4.4-t1",
    [FORK_UPDATE_LEGACY_DISMISSED_TAG_KEY]: "v1.4.3"
  });
  assert.equal(readForkDismissedTag(both), "v1.4.4-t1");

  const empty = createFakeStore();
  assert.equal(readForkDismissedTag(empty), null);
  assert.equal(readForkDismissedTag(null), null);
});

test("shouldShowUpdate no repite un tag descartado y acepta versiones nuevas", () => {
  assert.equal(
    shouldShowUpdate({
      isRemoteNewer: true,
      dismissedTag: "v1.4.4-t1",
      updateTag: "v1.4.4-t1"
    }),
    false
  );
  assert.equal(
    shouldShowUpdate({ isRemoteNewer: true, dismissedTag: "v1.4.4-t1", updateTag: "v1.4.5" }),
    true
  );
  assert.equal(shouldShowUpdate({ isRemoteNewer: false, updateTag: "v1.4.5" }), false);
});
