// Pure measurement logic of js/core/perf/perfTrace.js: latency percentiles,
// the overlay text and the boot marks it reads. localStorage must exist before
// perfTrace pulls in the profile-scoped settings store.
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

const { percentile, summarizeLatency, renderOverlayText, resetPerfTraceForTests } =
  await import("./perfTrace.js");
const { markBootTiming, resetBootTimingsForTests } = await import("../diagnostics/bootTiming.js");

test("percentile returns null for empty or non-numeric samples", () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile(null, 95), null);
  assert.equal(percentile(["x", NaN], 50), null);
});

test("percentile uses nearest rank over a sorted copy", () => {
  assert.equal(percentile([5], 95), 5);
  assert.equal(percentile([50, 10, 40, 20, 30], 50), 30);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0), 1);
});

test("summarizeLatency reports count, p50, p95 and max", () => {
  const summary = summarizeLatency([10, 30, 20]);
  assert.equal(summary.count, 3);
  assert.equal(summary.p50, 20);
  assert.equal(summary.p95, 30);
  assert.equal(summary.max, 30);
});

test("summarizeLatency drops non-finite samples and handles the empty window", () => {
  const empty = summarizeLatency([]);
  assert.deepEqual(empty, { count: 0, p50: null, p95: null, max: null });
  const summary = summarizeLatency([10, "x", NaN, 30]);
  assert.equal(summary.count, 2);
  assert.equal(summary.p50, 10);
  assert.equal(summary.p95, 30);
  assert.equal(summary.max, 30);
});

test("renderOverlayText lists the recorded boot marks", () => {
  resetBootTimingsForTests();
  resetPerfTraceForTests();
  markBootTiming("home-first-paint");
  markBootTiming("app-ready");
  const text = renderOverlayText();
  assert.match(text, /home-first-paint \d+ms/);
  assert.match(text, /app-ready \d+ms/);
  resetBootTimingsForTests();
  resetPerfTraceForTests();
});
