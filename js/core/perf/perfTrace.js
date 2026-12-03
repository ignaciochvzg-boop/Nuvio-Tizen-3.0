// On-screen performance metrics for the TV (V1 of the performance pass).
// Reads the boot marks recorded by js/core/diagnostics/bootTiming.js, adds an
// input-latency sampler (key press to the second painted frame, last 60
// samples) and renders a small overlay while the "Show performance metrics"
// setting is on. Pure diagnostics: nothing here changes application behaviour.
import {
  getBootTimings,
  markBootTiming,
  markBootTimingOnce,
  onFirstHomePaint
} from "../diagnostics/bootTiming.js";
import { PerformanceSettingsStore } from "../../data/local/performanceSettingsStore.js";

const LATENCY_WINDOW = 60;
const OVERLAY_REFRESH_MS = 1000;
const LATENCY_ABANDON_MS = 500;

const latencySamples = [];
let overlayElement = null;
let overlayTimerId = 0;
let latencyListenerInstalled = false;

function nowMs() {
  const perf = globalThis.performance;
  if (perf && typeof perf.now === "function") {
    return perf.now();
  }
  return Date.now();
}

// Nearest-rank percentile over a finite-only copy of the samples. Exported so
// the latency math can be tested without a DOM.
export function percentile(samples, p) {
  const values = (Array.isArray(samples) ? samples : [])
    .map(Number)
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (!values.length) {
    return null;
  }
  const clamped = Math.min(100, Math.max(0, Number(p) || 0));
  const rank = Math.ceil((clamped / 100) * values.length);
  return values[Math.min(values.length - 1, Math.max(0, rank - 1))];
}

// Summary of the latency window: { count, p50, p95, max } (nulls when empty).
export function summarizeLatency(samples) {
  const values = (Array.isArray(samples) ? samples : [])
    .map(Number)
    .filter((value) => Number.isFinite(value));
  if (!values.length) {
    return { count: 0, p50: null, p95: null, max: null };
  }
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: Math.max.apply(null, values)
  };
}

function pushLatencySample(sample) {
  latencySamples.push(sample);
  while (latencySamples.length > LATENCY_WINDOW) {
    latencySamples.shift();
  }
}

// Latency = key press to the second painted frame (2 x requestAnimationFrame).
// A safety timer drops the sample when the window never paints (hidden app),
// so a paused renderer cannot poison the window with huge values.
function scheduleLatencySample(fromMs) {
  let settled = false;
  const abandonId = setTimeout(() => {
    settled = true;
  }, LATENCY_ABANDON_MS);
  const finish = () => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(abandonId);
    pushLatencySample(nowMs() - fromMs);
  };
  if (typeof globalThis.requestAnimationFrame === "function") {
    globalThis.requestAnimationFrame(() => {
      globalThis.requestAnimationFrame(finish);
    });
  } else {
    setTimeout(finish, 16);
  }
}

function handleLatencyKeyDown() {
  scheduleLatencySample(nowMs());
}

function readHeapMb() {
  const perf = globalThis.performance;
  const memory = perf && perf.memory;
  const used = memory && Number(memory.usedJSHeapSize);
  return Number.isFinite(used) && used > 0 ? used / (1024 * 1024) : null;
}

// Text shown in the overlay: every boot mark, the input-latency percentiles
// and the JS heap when the engine exposes it. No DOM access, so tests can call
// it directly.
export function renderOverlayText() {
  const lines = getBootTimings().map((entry) => `${entry.name} ${entry.at}ms`);
  const latency = summarizeLatency(latencySamples);
  if (latency.count > 0) {
    lines.push(
      `input p50 ${Math.round(latency.p50)}ms p95 ${Math.round(latency.p95)}ms n=${latency.count}`
    );
  }
  const heapMb = readHeapMb();
  if (heapMb !== null) {
    lines.push(`heap ${heapMb.toFixed(1)}MB`);
  }
  return lines.join("\n");
}

function startOverlay() {
  if (typeof document === "undefined" || !document.body) {
    return;
  }
  if (!overlayElement) {
    overlayElement = document.createElement("div");
    overlayElement.id = "nuvio-perf-overlay";
    overlayElement.setAttribute("aria-hidden", "true");
    overlayElement.style.cssText =
      "position:fixed;top:8px;right:8px;z-index:2147483646;pointer-events:none;" +
      "padding:6px 10px;background:rgba(0,0,0,0.72);color:#9fe8a0;" +
      "font:13px/1.45 monospace;white-space:pre;text-align:left;border-radius:6px;";
    document.body.appendChild(overlayElement);
  }
  if (!latencyListenerInstalled) {
    latencyListenerInstalled = true;
    document.addEventListener("keydown", handleLatencyKeyDown, true);
  }
  overlayElement.textContent = renderOverlayText();
  if (!overlayTimerId) {
    overlayTimerId = setInterval(() => {
      if (overlayElement) {
        overlayElement.textContent = renderOverlayText();
      }
    }, OVERLAY_REFRESH_MS);
  }
}

function stopOverlay() {
  if (overlayTimerId) {
    clearInterval(overlayTimerId);
    overlayTimerId = 0;
  }
  if (latencyListenerInstalled) {
    latencyListenerInstalled = false;
    if (typeof document !== "undefined") {
      document.removeEventListener("keydown", handleLatencyKeyDown, true);
    }
  }
  if (overlayElement && overlayElement.parentNode) {
    overlayElement.parentNode.removeChild(overlayElement);
  }
  overlayElement = null;
}

// Shows or hides the overlay to match the stored "Show performance metrics"
// setting. Called at first Home paint and after the setting is toggled.
export function syncPerfOverlay() {
  if (typeof document === "undefined") {
    return;
  }
  let enabled = false;
  try {
    enabled = Boolean(PerformanceSettingsStore.get().showPerfMetrics);
  } catch (_) {
    enabled = false;
  }
  if (enabled) {
    startOverlay();
  } else {
    stopOverlay();
  }
}

// Keeps the re-exported mark helpers close to the measurement code for the
// boot instrumentation lines in app.js and the screens.
export { markBootTiming, markBootTimingOnce };

export function resetPerfTraceForTests() {
  latencySamples.length = 0;
  stopOverlay();
}

// The overlay follows the setting from the very first Home paint; toggling it
// later re-runs syncPerfOverlay() from the settings screen.
onFirstHomePaint(() => syncPerfOverlay());
