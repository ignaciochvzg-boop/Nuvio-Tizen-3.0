// Normalization and persistence of the V1 performance preferences store.
// localStorage must exist before the profile-scoped store chain loads.
import test from "node:test";
import assert from "node:assert/strict";

const storage = new Map();
globalThis.localStorage = {
  getItem(key) {
    return storage.has(String(key)) ? storage.get(String(key)) : null;
  },
  setItem(key, value) {
    storage.set(String(key), String(value));
  },
  removeItem(key) {
    storage.delete(String(key));
  },
  key(index) {
    return Array.from(storage.keys())[index] ?? null;
  },
  get length() {
    return storage.size;
  }
};

const { normalizePerformanceSettings, PERFORMANCE_DEFAULTS, PerformanceSettingsStore } =
  await import("./performanceSettingsStore.js");

test("defaults: optimizations on, balanced images, reduced effects, metrics off", () => {
  assert.deepEqual(normalizePerformanceSettings(undefined), {
    optimizationsEnabled: true,
    imageQuality: "BALANCED",
    visualEffects: "REDUCED",
    showPerfMetrics: false
  });
  assert.equal(PERFORMANCE_DEFAULTS.imageQuality, "BALANCED");
  assert.equal(PERFORMANCE_DEFAULTS.visualEffects, "REDUCED");
});

test("normalize accepts valid values case-insensitively", () => {
  const normalized = normalizePerformanceSettings({
    optimizationsEnabled: false,
    imageQuality: "fast",
    visualEffects: "complete",
    showPerfMetrics: true
  });
  assert.deepEqual(normalized, {
    optimizationsEnabled: false,
    imageQuality: "FAST",
    visualEffects: "COMPLETE",
    showPerfMetrics: true
  });
});

test("normalize falls back to the defaults for invalid or missing values", () => {
  assert.deepEqual(
    normalizePerformanceSettings({ imageQuality: "ultra", visualEffects: "wild" }),
    PERFORMANCE_DEFAULTS
  );
  assert.deepEqual(normalizePerformanceSettings(null), PERFORMANCE_DEFAULTS);
  assert.deepEqual(normalizePerformanceSettings("not-an-object"), PERFORMANCE_DEFAULTS);
  assert.deepEqual(normalizePerformanceSettings({ showPerfMetrics: "true" }), PERFORMANCE_DEFAULTS);
});

test("store round-trips a change for the active profile", () => {
  const before = PerformanceSettingsStore.get();
  assert.equal(before.imageQuality, "BALANCED");
  PerformanceSettingsStore.set({ imageQuality: "FAST" });
  assert.equal(PerformanceSettingsStore.get().imageQuality, "FAST");
  assert.equal(PerformanceSettingsStore.get().optimizationsEnabled, true);
  PerformanceSettingsStore.set({ imageQuality: "BALANCED" });
  assert.equal(PerformanceSettingsStore.get().imageQuality, "BALANCED");
});
