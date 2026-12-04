// The four rows of the "Performance & navigation" group added by the V1
// performance pass. Kept in its own file so the upstream settings render only
// gains a three-line hook (import + action registration + markup).
import { I18n } from "../../../i18n/index.js";
import { PerformanceSettingsStore } from "../../../data/local/performanceSettingsStore.js";
import { syncPerfOverlay } from "../../../core/perf/perfTrace.js";
import { applyPerformanceEffectsClass } from "../../../core/perf/performanceEffectsClass.js";

const t = (key, params = {}, fallback = key) => I18n.t(key, params, { fallback });

export function registerPerformanceSettingsActions(screen) {
  screen.actionMap.set("performance:optimizations", () => {
    PerformanceSettingsStore.set({
      optimizationsEnabled: !PerformanceSettingsStore.get().optimizationsEnabled
    });
    // V5a: the reduced-effects stylesheet keys off this toggle too.
    applyPerformanceEffectsClass();
  });
  screen.actionMap.set("performance:imageQuality", () => {
    screen.openOptionDialog({
      title: t("performance_image_quality", {}, "Image quality"),
      options: [
        { id: "FAST", labelKey: "performance_image_quality_fast", label: "Fast" },
        { id: "BALANCED", labelKey: "performance_image_quality_balanced", label: "Balanced" }
      ],
      selectedId: PerformanceSettingsStore.get().imageQuality,
      returnFocusKey: "performance:imageQuality",
      onSelect: (option) => {
        PerformanceSettingsStore.set({ imageQuality: String(option.id) });
      }
    });
  });
  screen.actionMap.set("performance:visualEffects", () => {
    screen.openOptionDialog({
      title: t("performance_visual_effects", {}, "Visual effects"),
      options: [
        { id: "REDUCED", labelKey: "performance_visual_effects_reduced", label: "Reduced" },
        { id: "COMPLETE", labelKey: "performance_visual_effects_complete", label: "Complete" }
      ],
      selectedId: PerformanceSettingsStore.get().visualEffects,
      returnFocusKey: "performance:visualEffects",
      onSelect: (option) => {
        PerformanceSettingsStore.set({ visualEffects: String(option.id) });
        // V5a: css/tizen3-perf.css follows the selection without a restart.
        applyPerformanceEffectsClass();
      }
    });
  });
  screen.actionMap.set("performance:showMetrics", () => {
    PerformanceSettingsStore.set({
      showPerfMetrics: !PerformanceSettingsStore.get().showPerfMetrics
    });
    syncPerfOverlay();
  });
}

export function renderPerformanceSettingsRows(screen) {
  const settings = PerformanceSettingsStore.get();
  const imageQualityValue =
    settings.imageQuality === "FAST"
      ? t("performance_image_quality_fast", {}, "Fast")
      : t("performance_image_quality_balanced", {}, "Balanced");
  const visualEffectsValue =
    settings.visualEffects === "COMPLETE"
      ? t("performance_visual_effects_complete", {}, "Complete")
      : t("performance_visual_effects_reduced", {}, "Reduced");
  return (
    screen.renderToggleRow({
      focusKey: "performance:optimizations",
      title: t("performance_optimizations", {}, "Performance optimizations"),
      subtitle: t(
        "performance_optimizations_subtitle",
        {},
        "Apply speed-ups tuned for older TVs. Turn off to compare the original behaviour."
      ),
      checked: settings.optimizationsEnabled
    }) +
    screen.renderActionRow({
      focusKey: "performance:imageQuality",
      title: t("performance_image_quality", {}, "Image quality"),
      subtitle: t(
        "performance_image_quality_subtitle",
        {},
        "Balance artwork sharpness against memory use."
      ),
      value: imageQualityValue
    }) +
    screen.renderActionRow({
      focusKey: "performance:visualEffects",
      title: t("performance_visual_effects", {}, "Visual effects"),
      subtitle: t(
        "performance_visual_effects_subtitle",
        {},
        "Reduce blur, shadows, and animated layout changes."
      ),
      value: visualEffectsValue
    }) +
    screen.renderToggleRow({
      focusKey: "performance:showMetrics",
      title: t("performance_show_perf_metrics", {}, "Show performance metrics"),
      subtitle: t(
        "performance_show_perf_metrics_subtitle",
        {},
        "Overlay boot, paint, and memory timings on screen."
      ),
      checked: settings.showPerfMetrics
    })
  );
}
