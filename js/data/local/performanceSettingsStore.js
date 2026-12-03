// Performance preferences for the V1 speed-up pass (StremioK-inspired).
// Every improvement reads these through Store.get() at use time - no
// observer, matching the other profile-scoped settings stores. The values
// only take effect on performance-constrained devices (see
// isPerformanceConstrained); the toggles themselves are always editable.
import { createProfileScopedStore } from "./profileScopedStore.js";

// Defaults: optimizations ON, image quality BALANCED, visual effects
// REDUCED, on-screen metrics OFF.
export const PERFORMANCE_DEFAULTS = Object.freeze({
  optimizationsEnabled: true,
  imageQuality: "BALANCED",
  visualEffects: "REDUCED",
  showPerfMetrics: false
});

const IMAGE_QUALITY_MODES = new Set(["FAST", "BALANCED"]);
const VISUAL_EFFECT_MODES = new Set(["REDUCED", "COMPLETE"]);

// Pure normalizer: turns whatever was stored (or nothing at all) into the
// exact shape the app reads. Exported for tests.
export function normalizePerformanceSettings(value) {
  const source = value && typeof value === "object" ? value : {};
  const imageQuality = String(source.imageQuality || "").toUpperCase();
  const visualEffects = String(source.visualEffects || "").toUpperCase();
  return {
    optimizationsEnabled: source.optimizationsEnabled !== false,
    imageQuality: IMAGE_QUALITY_MODES.has(imageQuality)
      ? imageQuality
      : PERFORMANCE_DEFAULTS.imageQuality,
    visualEffects: VISUAL_EFFECT_MODES.has(visualEffects)
      ? visualEffects
      : PERFORMANCE_DEFAULTS.visualEffects,
    showPerfMetrics: source.showPerfMetrics === true
  };
}

const store = createProfileScopedStore({
  key: "performanceSettings",
  normalize: normalizePerformanceSettings
});

export const PerformanceSettingsStore = {
  get() {
    return store.get();
  },

  set(partial, options = {}) {
    return store.set(partial, options);
  },

  getForProfile(profileId) {
    return store.getForProfile(profileId);
  },

  setForProfile(profileId, partial, options = {}) {
    return store.setForProfile(profileId, partial, options);
  }
};
