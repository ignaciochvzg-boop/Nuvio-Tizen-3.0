// V5a: the gate behind css/tizen3-perf.css. localStorage must exist before
// the module pulls in the profile-scoped settings store chain.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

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

const {
  PERFORMANCE_EFFECTS_REDUCED_CLASS,
  shouldReduceVisualEffects,
  applyPerformanceEffectsClass
} = await import("./performanceEffectsClass.js");
const { PerformanceSettingsStore } = await import("../../data/local/performanceSettingsStore.js");

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

function fakeRoot(classes = []) {
  const set = new Set(classes);
  return {
    classList: {
      contains: (name) => set.has(name),
      toggle(name, force) {
        const next = force === undefined ? !set.has(name) : Boolean(force);
        if (next) set.add(name);
        else set.delete(name);
        return next;
      }
    },
    classes: set
  };
}

test("shouldReduceVisualEffects needs constrained + optimizations + REDUCED", () => {
  assert.equal(
    shouldReduceVisualEffects({
      constrained: true,
      optimizationsEnabled: true,
      visualEffects: "REDUCED"
    }),
    true
  );
  assert.equal(
    shouldReduceVisualEffects({
      constrained: false,
      optimizationsEnabled: true,
      visualEffects: "REDUCED"
    }),
    false,
    "an unconstrained profile keeps the legacy cascade"
  );
  assert.equal(
    shouldReduceVisualEffects({
      constrained: true,
      optimizationsEnabled: false,
      visualEffects: "REDUCED"
    }),
    false,
    "the Optimizaciones toggle gates every improvement"
  );
  assert.equal(
    shouldReduceVisualEffects({
      constrained: true,
      optimizationsEnabled: true,
      visualEffects: "COMPLETE"
    }),
    false,
    "Complete effects opts out"
  );
  assert.equal(shouldReduceVisualEffects(), false);
  assert.equal(
    shouldReduceVisualEffects({
      constrained: true,
      optimizationsEnabled: true,
      visualEffects: "reduced"
    }),
    true,
    "the stored value is normalised case-insensitively"
  );
});

test("applyPerformanceEffectsClass toggles only on a constrained root", () => {
  PerformanceSettingsStore.set({ optimizationsEnabled: true, visualEffects: "REDUCED" });

  const constrained = fakeRoot(["performance-constrained"]);
  assert.equal(applyPerformanceEffectsClass(constrained), true);
  assert.ok(constrained.classes.has(PERFORMANCE_EFFECTS_REDUCED_CLASS));

  const plain = fakeRoot([]);
  assert.equal(applyPerformanceEffectsClass(plain), false);
  assert.ok(!plain.classes.has(PERFORMANCE_EFFECTS_REDUCED_CLASS));

  PerformanceSettingsStore.set({ visualEffects: "COMPLETE" });
  assert.equal(applyPerformanceEffectsClass(constrained), false);
  assert.ok(
    !constrained.classes.has(PERFORMANCE_EFFECTS_REDUCED_CLASS),
    "switching to Complete removes the class live"
  );

  PerformanceSettingsStore.set({ visualEffects: "REDUCED", optimizationsEnabled: false });
  assert.equal(applyPerformanceEffectsClass(constrained), false);
  PerformanceSettingsStore.set({ optimizationsEnabled: true });

  assert.equal(applyPerformanceEffectsClass(undefined), false, "no DOM is safe");
});

test("tizen3-perf.css is scoped, loaded last and free of layout transitions", async () => {
  const css = await read("../../../css/tizen3-perf.css");
  // Comments may mention the patterns; the assertions run on declarations.
  const decls = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(decls, /html\.tizen3\.effects-reduced \*/);
  assert.match(decls, /backdrop-filter: none !important/);
  assert.match(decls, /transition-property:\s*opacity, transform/);
  assert.match(decls, /will-change: auto !important/);
  assert.match(decls, /outline: 2px solid var\(--focus-color/);
  assert.ok(!/transition:\s*all/.test(decls), "no transition: all");
  assert.ok(
    !/transition(?:-property)?:[^;]*\b(?:width|height|left|top)\b/.test(decls),
    "the sheet itself never re-introduces a layout transition"
  );

  // The unknown :focus-visible pseudo-class must sit in its own rule or
  // Chromium 47 would drop the whole selector list.
  const rules = css.split("}");
  const focusVisible = rules.filter((rule) => rule.includes(":focus-visible"));
  assert.equal(focusVisible.length, 1);
  assert.ok(!focusVisible[0].includes(".focused,"), "isolated from known selectors");

  const index = await read("../../../index.html");
  const themesAt = index.indexOf('href="css/themes.css');
  const perfAt = index.indexOf('href="css/tizen3-perf.css');
  assert.ok(themesAt >= 0 && perfAt > themesAt, "linked after themes.css");
  assert.match(index, /classList\.add\("tizen3"\)/);

  const build = await read("../../../scripts/build.mjs");
  assert.match(
    build,
    /\[\.\.\.orderedFiles, \.\.\.extraFiles, "themes\.css", "tizen3-perf\.css"\]/,
    "the bundle appends the sheet after themes.css"
  );
});
