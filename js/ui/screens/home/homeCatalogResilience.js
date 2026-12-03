// V3: Home catalog resilience in the StremioK spirit. 1.5.4 already ships
// the underlying pieces (catalogRepository paging, the disk snapshot store,
// deferred row hydration); this module extends them in place instead of
// duplicating them:
//
// - the disk snapshot restore paints at most HOME_SNAPSHOT_MAX_ITEMS_PER_ROW
//   items per row, so a cold start stays inside the ~150 KB budget and the
//   network refresh replaces each row with its full content;
// - snapshot writes are debounced so back-to-back loads coalesce into one
//   disk hit;
// - rows the addons never answered are re-asked on a ~10-minute cadence with
//   a 5 s per-attempt budget instead of living as placeholders forever, and
//   the initial batch trickles in small groups (3-4 requests in flight) on
//   constrained profiles instead of one parallel burst.
//
// Like the rest of the V-phase work, the behavior only applies with a
// performance-constrained profile and "Optimizaciones de rendimiento" on
// (the default). The helpers are pure with injected deps and the timers are
// injectable, so tests can drive the cadence without waiting.
import { PerformanceSettingsStore } from "../../../data/local/performanceSettingsStore.js";
import { getTvRuntimePerformanceProfile } from "../../../platform/tvRuntimePerformance.js";

// First paint from the disk snapshot keeps at most this many items per row.
export const HOME_SNAPSHOT_MAX_ITEMS_PER_ROW = 12;
// A single catalog attempt from a retry pass gives up after 5 s so a dead
// addon cannot pin a Home row for the full upstream retry timeout.
export const HOME_ROW_FETCH_BUDGET_MS = 5000;
// Rows the addons never answered come back on this cadence.
export const HOME_ROW_RETRY_INTERVAL_MS = 10 * 60 * 1000;
// Back-to-back snapshot writes collapse into one disk hit.
export const HOME_SNAPSHOT_WRITE_DEBOUNCE_MS = 2000;

// The Home screen decides constrained state itself (profile or the
// performance-constrained body class); ask it when there is one so this gate
// never disagrees with the rest of the screen.
export function getHomeCatalogResilienceDeps(screen) {
  const constrained =
    typeof screen?.isPerformanceConstrained === "function"
      ? Boolean(screen.isPerformanceConstrained())
      : Boolean(getTvRuntimePerformanceProfile()?.isPerformanceConstrained);
  return { constrained };
}

// Pure: constrained profile + optimizations on (default) is the only state
// where the V3 budget applies. The non-constrained path short-circuits
// before touching the settings store.
export function isHomeCatalogResilienceEnabled({ constrained, settings } = {}) {
  const isConstrained =
    constrained ?? Boolean(getTvRuntimePerformanceProfile()?.isPerformanceConstrained);
  if (!isConstrained) {
    return false;
  }
  const effective = settings ?? PerformanceSettingsStore.get();
  return effective?.optimizationsEnabled === true;
}

// Pure: bound the rows painted from the disk snapshot. Rows at or under the
// budget keep their identity; oversized rows are re-sliced without mutating
// the input. Disabled, the snapshot paints exactly as before.
export function limitSnapshotRowsForRestore(rows, deps) {
  if (!Array.isArray(rows) || !rows.length) {
    return rows;
  }
  if (!isHomeCatalogResilienceEnabled(deps)) {
    return rows;
  }
  let changed = false;
  const limited = rows.map((row) => {
    const items = row?.result?.data?.items;
    if (!Array.isArray(items) || items.length <= HOME_SNAPSHOT_MAX_ITEMS_PER_ROW) {
      return row;
    }
    changed = true;
    return {
      ...row,
      result: {
        ...row.result,
        data: {
          ...row.result.data,
          items: items.slice(0, HOME_SNAPSHOT_MAX_ITEMS_PER_ROW)
        }
      }
    };
  });
  return changed ? limited : rows;
}

// Pure: the catalog rows an addon never answered (loading or error
// placeholders) that deserve another attempt. Collections are rebuilt from
// the collection store and never go through the catalog repository.
export function selectHomeCatalogRetryRows(rows = []) {
  return (Array.isArray(rows) ? rows : []).filter(
    (row) =>
      row?.rowKind !== "collection" &&
      Boolean(row?.homeCatalogKey) &&
      Boolean(row?.catalogId) &&
      (row?.result?.status === "loading" || row?.result?.status === "error")
  );
}

// Arms (or re-arms) the single ~10-minute retry timer for the screen. One
// timer at a time: a newer load replaces the pending one, a load with no
// pending rows cancels it, and a timer that fires after its load changed
// token drops itself without re-arming. While retries keep failing the timer
// re-arms; when nothing is pending anymore the chain ends.
export function scheduleHomeCatalogRowRetry(screen, deps) {
  if (!screen || typeof screen.retryPendingCatalogRows !== "function") {
    return false;
  }
  const activeDeps = { ...getHomeCatalogResilienceDeps(screen), ...(deps ?? {}) };
  const clearTimeoutFn = activeDeps.clearTimeoutFn ?? clearTimeout;
  const setTimeoutFn = activeDeps.setTimeoutFn ?? setTimeout;
  if (screen.homeRowRetryTimer != null) {
    clearTimeoutFn(screen.homeRowRetryTimer);
    screen.homeRowRetryTimer = null;
  }
  if (!isHomeCatalogResilienceEnabled(activeDeps)) {
    return false;
  }
  if (!selectHomeCatalogRetryRows(screen.rows).length) {
    return false;
  }
  const token = screen.homeLoadToken;
  screen.homeRowRetryTimer = setTimeoutFn(() => {
    screen.homeRowRetryTimer = null;
    if (screen.homeLoadToken !== token) {
      return;
    }
    let attempted = 0;
    try {
      attempted = Number(screen.retryPendingCatalogRows({ includeErrors: true }) || 0);
    } catch (_) {
      attempted = 0;
    }
    if (attempted > 0 || screen.catalogRetryInFlight) {
      scheduleHomeCatalogRowRetry(screen, activeDeps);
    }
  }, HOME_ROW_RETRY_INTERVAL_MS);
  return true;
}

// Debounced writer: coalesces every write request inside the window into a
// single call carrying the latest data. Used by the snapshot persist path
// when the V3 budget is on; without it Home writes immediately as before.
export function createSnapshotWriteDebouncer({
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  delayMs = HOME_SNAPSHOT_WRITE_DEBOUNCE_MS
} = {}) {
  let timerId = null;
  return {
    schedule(write) {
      if (typeof write !== "function") {
        return false;
      }
      if (timerId != null) {
        clearTimeoutFn(timerId);
      }
      timerId = setTimeoutFn(() => {
        timerId = null;
        write();
      }, delayMs);
      return true;
    },
    cancel() {
      if (timerId != null) {
        clearTimeoutFn(timerId);
        timerId = null;
      }
    },
    get pending() {
      return timerId != null;
    }
  };
}
