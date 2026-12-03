import test from "node:test";
import assert from "node:assert/strict";

import {
  HOME_SNAPSHOT_MAX_ITEMS_PER_ROW,
  HOME_ROW_FETCH_BUDGET_MS,
  HOME_ROW_RETRY_INTERVAL_MS,
  HOME_SNAPSHOT_WRITE_DEBOUNCE_MS,
  createSnapshotWriteDebouncer,
  getHomeCatalogResilienceDeps,
  isHomeCatalogResilienceEnabled,
  limitSnapshotRowsForRestore,
  selectHomeCatalogRetryRows,
  scheduleHomeCatalogRowRetry
} from "./homeCatalogResilience.js";

const ON = { constrained: true, settings: { optimizationsEnabled: true } };
const OFF_NO_OPTIMIZATIONS = { constrained: true, settings: { optimizationsEnabled: false } };
const OFF_NOT_CONSTRAINED = { constrained: false, settings: { optimizationsEnabled: true } };

function item(index) {
  return {
    id: `tt${index}`,
    name: `Title ${index}`,
    poster: `https://image.tmdb.org/t/p/w185/${index}.jpg`
  };
}

function catalogRow(key, itemCount, status = "success") {
  return {
    addonId: "a",
    addonBaseUrl: "https://a.example/",
    catalogId: "top",
    type: "movie",
    homeCatalogKey: key,
    homeCatalogDisableKey: key,
    result: {
      status,
      data: { items: Array.from({ length: itemCount }, (_, index) => item(index)) }
    }
  };
}

test("V3 budgets are the documented 12 items / 5 s / 10 min / 2 s values", () => {
  assert.equal(HOME_SNAPSHOT_MAX_ITEMS_PER_ROW, 12);
  assert.equal(HOME_ROW_FETCH_BUDGET_MS, 5000);
  assert.equal(HOME_ROW_RETRY_INTERVAL_MS, 10 * 60 * 1000);
  assert.equal(HOME_SNAPSHOT_WRITE_DEBOUNCE_MS, 2000);
});

test("resilience requires a constrained profile with optimizations on", () => {
  assert.equal(isHomeCatalogResilienceEnabled(ON), true);
  assert.equal(isHomeCatalogResilienceEnabled(OFF_NO_OPTIMIZATIONS), false);
  assert.equal(isHomeCatalogResilienceEnabled(OFF_NOT_CONSTRAINED), false);
  // Non-constrained short-circuits before reading any settings.
  assert.equal(isHomeCatalogResilienceEnabled({ constrained: false }), false);
});

test("deps come from the Home screen when it can answer for itself", () => {
  assert.deepEqual(getHomeCatalogResilienceDeps({ isPerformanceConstrained: () => true }), {
    constrained: true
  });
  assert.deepEqual(getHomeCatalogResilienceDeps({ isPerformanceConstrained: () => false }), {
    constrained: false
  });
  assert.equal(
    typeof getHomeCatalogResilienceDeps(null).constrained,
    "boolean",
    "falls back to the runtime profile"
  );
});

test("snapshot restore caps oversized rows and leaves the rest untouched", () => {
  const rows = [
    catalogRow("a:movie:top", 60),
    catalogRow("b:series:new", 5),
    { rowKind: "collection", homeCatalogKey: "c" }
  ];
  const restored = limitSnapshotRowsForRestore(rows, ON);
  assert.equal(restored[0].result.data.items.length, 12);
  assert.equal(restored[1], rows[1], "rows inside the budget keep their identity");
  assert.equal(restored[2], rows[2]);
  assert.equal(rows[0].result.data.items.length, 60, "the input is not mutated");
  assert.equal(restored[0].homeCatalogKey, "a:movie:top", "the descriptor travels with the row");
});

test("snapshot restore is a no-op with the budget off or without rows", () => {
  const rows = [catalogRow("a:movie:top", 60)];
  assert.equal(limitSnapshotRowsForRestore(rows, OFF_NO_OPTIMIZATIONS), rows);
  assert.equal(limitSnapshotRowsForRestore(rows, OFF_NOT_CONSTRAINED), rows);
  assert.equal(limitSnapshotRowsForRestore([], ON).length, 0);
  assert.equal(limitSnapshotRowsForRestore(null, ON), null);
});

test("retry selection keeps unanswered catalog rows only", () => {
  const rows = [
    catalogRow("a:movie:top", 12, "loading"),
    catalogRow("b:series:new", 12, "error"),
    catalogRow("c:movie:pop", 12, "success"),
    { rowKind: "collection", homeCatalogKey: "collection:1", result: { status: "loading" } },
    { homeCatalogKey: "d:movie:bad", result: { status: "loading" } },
    null
  ];
  const selected = selectHomeCatalogRetryRows(rows);
  assert.deepEqual(
    selected.map((row) => row.homeCatalogKey),
    ["a:movie:top", "b:series:new"]
  );
  assert.deepEqual(selectHomeCatalogRetryRows([]), []);
  assert.deepEqual(selectHomeCatalogRetryRows(null), []);
});

function fakeTimers() {
  const pending = new Map();
  let nextId = 1;
  return {
    setTimeoutFn(fn, ms) {
      const id = nextId;
      nextId += 1;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeoutFn(id) {
      pending.delete(id);
    },
    count() {
      return pending.size;
    },
    fire() {
      const first = pending.entries().next();
      if (first.done) return null;
      const [id, entry] = first.value;
      pending.delete(id);
      entry.fn();
      return entry.ms;
    }
  };
}

function makeScreen({ rows = [], token = 1, retryResult = 1, retryThrow = false } = {}) {
  const calls = [];
  return {
    rows,
    homeLoadToken: token,
    isPerformanceConstrained: () => true,
    calls,
    retryPendingCatalogRows(options) {
      calls.push(options);
      if (retryThrow) throw new Error("boom");
      return retryResult;
    }
  };
}

test("retry timer arms only for pending rows with the budget on", () => {
  const timers = fakeTimers();
  const timersFor = (extra = {}) => ({
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    ...extra
  });

  const disabled = makeScreen({ rows: [catalogRow("a:movie:top", 2, "loading")] });
  assert.equal(scheduleHomeCatalogRowRetry(disabled, timersFor(OFF_NO_OPTIMIZATIONS)), false);
  assert.equal(timers.count(), 0);

  const noPending = makeScreen({ rows: [catalogRow("a:movie:top", 2, "success")] });
  assert.equal(scheduleHomeCatalogRowRetry(noPending, timersFor(ON)), false);
  assert.equal(timers.count(), 0);

  const armed = makeScreen({ rows: [catalogRow("a:movie:top", 2, "loading")] });
  assert.equal(scheduleHomeCatalogRowRetry(armed, timersFor(ON)), true);
  assert.equal(timers.count(), 1);
  // Re-arming replaces the pending timer instead of stacking a second one.
  assert.equal(scheduleHomeCatalogRowRetry(armed, timersFor(ON)), true);
  assert.equal(timers.count(), 1);
});

test("retry timer fires on the 10-minute cadence and re-arms while rows fail", () => {
  const timers = fakeTimers();
  const deps = { ...ON, setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn };
  const screen = makeScreen({ rows: [catalogRow("a:movie:top", 2, "loading")] });
  scheduleHomeCatalogRowRetry(screen, deps);

  assert.equal(timers.fire(), HOME_ROW_RETRY_INTERVAL_MS);
  assert.deepEqual(
    screen.calls,
    [{ includeErrors: true }],
    "the drain retries loading and error rows"
  );
  assert.equal(timers.count(), 1, "a failing row re-arms the next cycle");

  // Nothing left to retry: the chain ends instead of spinning forever.
  const doneTimers = fakeTimers();
  const doneDeps = {
    ...ON,
    setTimeoutFn: doneTimers.setTimeoutFn,
    clearTimeoutFn: doneTimers.clearTimeoutFn
  };
  const done = makeScreen({ rows: [catalogRow("a:movie:top", 2, "loading")], retryResult: 0 });
  scheduleHomeCatalogRowRetry(done, doneDeps);
  doneTimers.fire();
  assert.equal(doneTimers.count(), 0);
});

test("retry timer drops itself when its Home load changed and survives a throwing retry", () => {
  const timers = fakeTimers();
  const deps = { ...ON, setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn };

  const stale = makeScreen({ rows: [catalogRow("a:movie:top", 2, "loading")], token: 7 });
  scheduleHomeCatalogRowRetry(stale, deps);
  stale.homeLoadToken = 8;
  timers.fire();
  assert.equal(stale.calls.length, 0, "a stale load never retries");
  assert.equal(timers.count(), 0, "a stale load never re-arms");

  const throwing = makeScreen({
    rows: [catalogRow("a:movie:top", 2, "loading")],
    retryThrow: true
  });
  scheduleHomeCatalogRowRetry(throwing, deps);
  timers.fire();
  assert.equal(timers.count(), 0, "a throwing retry ends the chain instead of looping");
});

test("snapshot write debouncer coalesces writes into a single latest call", () => {
  const timers = fakeTimers();
  const debouncer = createSnapshotWriteDebouncer({
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn
  });
  const writes = [];
  assert.equal(
    debouncer.schedule(() => writes.push("first")),
    true
  );
  assert.equal(
    debouncer.schedule(() => writes.push("second")),
    true
  );
  assert.equal(debouncer.pending, true);
  assert.equal(timers.count(), 1, "back-to-back writes share one timer");
  assert.equal(timers.fire(), HOME_SNAPSHOT_WRITE_DEBOUNCE_MS);
  assert.deepEqual(writes, ["second"], "only the latest write survives");
  assert.equal(debouncer.pending, false);

  debouncer.schedule(() => writes.push("cancelled"));
  debouncer.cancel();
  assert.equal(debouncer.pending, false);
  assert.equal(timers.count(), 0);
  debouncer.schedule();
  assert.equal(timers.count(), 0, "non-function writes are ignored");
});
