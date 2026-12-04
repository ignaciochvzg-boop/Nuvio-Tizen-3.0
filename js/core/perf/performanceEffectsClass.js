// V5a: the "Efectos visuales" setting has to reach the stylesheet. The
// reduced-effects pass lives in css/tizen3-perf.css and activates only under
// `html.tizen3.effects-reduced`; this module owns that class. It is set only
// for a performance-constrained profile with "Optimizaciones de rendimiento"
// on (the default) and "Efectos visuales" = Reduced, so an unconstrained
// device, the optimizations toggle off, or the Complete setting all keep the
// exact legacy cascade. The class is re-applied at boot (applyPerformanceMode)
// and whenever one of those two settings changes in Ajustes.
import { PerformanceSettingsStore } from "../../data/local/performanceSettingsStore.js";

export const PERFORMANCE_EFFECTS_REDUCED_CLASS = "effects-reduced";

// Pure decision, exported for tests.
export function shouldReduceVisualEffects({
  constrained = false,
  optimizationsEnabled = true,
  visualEffects = ""
} = {}) {
  return (
    Boolean(constrained) &&
    optimizationsEnabled !== false &&
    String(visualEffects || "").toUpperCase() === "REDUCED"
  );
}

// Toggles the class on the given root (document.documentElement by default)
// and returns whether the reduced pass is active. Safe without a DOM: tests
// pass a fake root and Node has no document.
export function applyPerformanceEffectsClass(root = globalThis.document?.documentElement) {
  if (!root?.classList) {
    return false;
  }
  const settings = PerformanceSettingsStore.get();
  const reduced = shouldReduceVisualEffects({
    constrained: root.classList.contains("performance-constrained"),
    optimizationsEnabled: settings.optimizationsEnabled,
    visualEffects: settings.visualEffects
  });
  root.classList.toggle(PERFORMANCE_EFFECTS_REDUCED_CLASS, reduced);
  return reduced;
}
