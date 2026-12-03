// Wiring of the four V1 performance rows: action registration, option dialog
// payloads and the rendered markup. localStorage must exist before the
// settings section pulls in the store chain through perfTrace.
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

const { registerPerformanceSettingsActions, renderPerformanceSettingsRows } =
  await import("./settingsScreenPerformanceSection.js");
const { PerformanceSettingsStore } =
  await import("../../../data/local/performanceSettingsStore.js");

function createScreenStub() {
  return {
    actionMap: new Map(),
    lastDialog: null,
    openOptionDialog(dialog) {
      this.lastDialog = dialog;
    },
    renderToggleRow(row) {
      return `toggle:${row.focusKey}:${row.checked ? "on" : "off"}`;
    },
    renderActionRow(row) {
      return `action:${row.focusKey}:${row.value}`;
    }
  };
}

test("registers one action per performance row", () => {
  const screen = createScreenStub();
  registerPerformanceSettingsActions(screen);
  assert.deepEqual([...screen.actionMap.keys()].sort(), [
    "performance:imageQuality",
    "performance:optimizations",
    "performance:showMetrics",
    "performance:visualEffects"
  ]);
});

test("the optimizations toggle flips the stored flag", () => {
  const screen = createScreenStub();
  registerPerformanceSettingsActions(screen);
  const before = PerformanceSettingsStore.get().optimizationsEnabled;
  screen.actionMap.get("performance:optimizations")();
  assert.equal(PerformanceSettingsStore.get().optimizationsEnabled, !before);
  screen.actionMap.get("performance:optimizations")();
  assert.equal(PerformanceSettingsStore.get().optimizationsEnabled, before);
});

test("image quality opens a segmented dialog and stores the selection", () => {
  const screen = createScreenStub();
  registerPerformanceSettingsActions(screen);
  screen.actionMap.get("performance:imageQuality")();
  assert.ok(screen.lastDialog);
  assert.deepEqual(
    screen.lastDialog.options.map((option) => option.id),
    ["FAST", "BALANCED"]
  );
  assert.equal(screen.lastDialog.selectedId, PerformanceSettingsStore.get().imageQuality);
  assert.equal(screen.lastDialog.returnFocusKey, "performance:imageQuality");
  screen.lastDialog.onSelect({ id: "FAST" });
  assert.equal(PerformanceSettingsStore.get().imageQuality, "FAST");
  PerformanceSettingsStore.set({ imageQuality: "BALANCED" });
});

test("visual effects opens a segmented dialog and stores the selection", () => {
  const screen = createScreenStub();
  registerPerformanceSettingsActions(screen);
  screen.actionMap.get("performance:visualEffects")();
  assert.deepEqual(
    screen.lastDialog.options.map((option) => option.id),
    ["REDUCED", "COMPLETE"]
  );
  screen.lastDialog.onSelect({ id: "COMPLETE" });
  assert.equal(PerformanceSettingsStore.get().visualEffects, "COMPLETE");
  PerformanceSettingsStore.set({ visualEffects: "REDUCED" });
});

test("the metrics toggle flips the overlay flag", () => {
  const screen = createScreenStub();
  registerPerformanceSettingsActions(screen);
  const before = PerformanceSettingsStore.get().showPerfMetrics;
  screen.actionMap.get("performance:showMetrics")();
  assert.equal(PerformanceSettingsStore.get().showPerfMetrics, !before);
  screen.actionMap.get("performance:showMetrics")();
  assert.equal(PerformanceSettingsStore.get().showPerfMetrics, before);
});

test("renders the four rows with their focus keys and current values", () => {
  const screen = createScreenStub();
  PerformanceSettingsStore.set({ imageQuality: "FAST", visualEffects: "REDUCED" });
  const markup = renderPerformanceSettingsRows(screen);
  assert.match(markup, /toggle:performance:optimizations:/);
  assert.match(markup, /action:performance:imageQuality:Fast/);
  assert.match(markup, /action:performance:visualEffects:Reduced/);
  assert.match(markup, /toggle:performance:showMetrics:/);
  PerformanceSettingsStore.set({ imageQuality: "BALANCED" });
});
