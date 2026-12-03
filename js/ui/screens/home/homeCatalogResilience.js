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
// V4 adds the startup window on top of it: the first Home paint stamps
// screen.homeRenderedAt and, for ~3 s after it, Home mounts at most 30 cards
// per row, an idle re-render restores the rest, and non-critical startup
// work (the Ambient Mode idle watcher) waits for paint + ~3 s through
// requestIdleCallback with a timer fallback.
//
// Like the rest of the V-phase work, the behavior only applies with a
// performance-constrained profile and "Optimizaciones de rendimiento" on
// (the default). The helpers are pure with injected deps and the timers are
// injectable, so tests can drive the cadence without waiting.
import { PerformanceSettingsStore } from "../../../data/local/performanceSettingsStore.js";
import { getTvRuntimePerformanceProfile } from "../../../platform/tvRuntimePerformance.js";
import { runAfterFirstHomePaint } from "../../../runtime/startupScheduler.js";
import { runAfterIdleDelay } from "../../../runtime/idleStartupWork.js";

// First paint from the disk snapshot keeps at most this many items per row.
export const HOME_SNAPSHOT_MAX_ITEMS_PER_ROW = 12;
// A single catalog attempt from a retry pass gives up after 5 s so a dead
// addon cannot pin a Home row for the full upstream retry timeout.
export const HOME_ROW_FETCH_BUDGET_MS = 5000;
// Rows the addons never answered come back on this cadence.
export const HOME_ROW_RETRY_INTERVAL_MS = 10 * 60 * 1000;
// Back-to-back snapshot writes collapse into one disk hit.
export const HOME_SNAPSHOT_WRITE_DEBOUNCE_MS = 2000;
// V4: the startup window lasts this long after the first Home paint.
export const HOME_ROW_RENDER_DEFER_MIN_MS = 3000;
// V4: within that window no row mounts more than this many cards (the
// catalog rows' own limits were already at or under it; collections and the
// split-upcoming Continue Watching section were not).
export const HOME_ROW_RENDER_MAX_ITEMS = 30;
// V4: a D-pad press from fast Home navigation counts as "navigating" this
// long (the same 500 ms quiet window Home already uses to defer background
// renders while the user is pressing keys).
export const HOME_NAVIGATION_QUIET_MS = 500;
// V4: bounded wait for a first Home paint that may never come (sign-in,
// profile picker) before the startup window still runs its work.
export const HOME_STARTUP_WINDOW_FALLBACK_MS = 10000;

// Same clock basis as screen.homeRenderedAt (homePerfNow): performance.now
// when the engine has it, Date.now otherwise.
function perfNow() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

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

// V4: pure gate for the startup window - constrained profile + optimizations
// on + less than HOME_ROW_RENDER_DEFER_MIN ms since the first Home paint.
// Before the first paint there is no window yet. `now` injects the clock
// (same performance.now basis as screen.homeRenderedAt) and `deps` injects
// the gate inputs for tests.
export function isHomeRowRenderDeferred(screen, now = perfNow(), deps) {
  const activeDeps = deps ?? getHomeCatalogResilienceDeps(screen);
  if (!isHomeCatalogResilienceEnabled(activeDeps)) {
    return false;
  }
  const paintedAt = Number(screen?.homeRenderedAt);
  if (!Number.isFinite(paintedAt) || paintedAt <= 0) {
    return false;
  }
  return now - paintedAt < HOME_ROW_RENDER_DEFER_MIN_MS;
}

// V4: pure milliseconds left in the startup window (0 once it elapsed or
// before the first paint).
export function getHomeRowRenderDeferRemainingMs(screen, now = perfNow()) {
  const paintedAt = Number(screen?.homeRenderedAt);
  if (!Number.isFinite(paintedAt) || paintedAt <= 0) {
    return 0;
  }
  return Math.max(0, HOME_ROW_RENDER_DEFER_MIN_MS - (now - paintedAt));
}

// V4: stamps the first Home paint exactly once and, while the gate is on,
// schedules the idle re-render that lifts the 30-card ceiling. Without the
// gate the stamp is the only effect, so legacy rendering never changes.
// Returns whether this call took the stamp. `schedule` injects the idle
// runner for tests (defaults to runAfterIdleDelay).
export function noteHomeStartupPaint(
  screen,
  { restore, now = perfNow(), deps, schedule = runAfterIdleDelay } = {}
) {
  if (!screen || Number.isFinite(screen.homeRenderedAt)) {
    return false;
  }
  screen.homeRenderedAt = now;
  if (isHomeRowRenderDeferred(screen, now, deps)) {
    schedule(
      () => {
        try {
          if (typeof restore === "function") {
            restore();
          }
        } catch (error) {
          console.warn("Home startup restore render failed", error);
        }
      },
      { delayMs: getHomeRowRenderDeferRemainingMs(screen, now) }
    );
  }
  return true;
}

// V4: runs non-critical startup work after the first Home paint + ~3 s
// (requestIdleCallback with a timer fallback, see idleStartupWork). The
// gate-off path runs the work right away so non-constrained profiles keep
// the exact legacy order. Used for Ambient Mode's idle watcher in app.js.
export function runAfterHomeStartupWindow(
  work,
  {
    deps,
    fallbackMs = HOME_STARTUP_WINDOW_FALLBACK_MS,
    delayMs = HOME_ROW_RENDER_DEFER_MIN_MS
  } = {}
) {
  if (typeof work !== "function") {
    return undefined;
  }
  const activeDeps = deps ?? getHomeCatalogResilienceDeps({});
  if (!isHomeCatalogResilienceEnabled(activeDeps)) {
    work();
    return undefined;
  }
  return runAfterFirstHomePaint(() => runAfterIdleDelay(work, { delayMs }), { fallbackMs });
}

// V4: pure pause decision for Ambient Mode's 1 s tick. With the gate on it
// pauses while the app is hidden and while a D-pad press from fast Home
// navigation is still inside the quiet window; with the gate off the tick
// behaves exactly as before.
export function shouldPauseAmbientTick({
  hidden = false,
  screen = null,
  deps,
  now = Date.now()
} = {}) {
  const activeDeps = { ...getHomeCatalogResilienceDeps(screen), ...(deps ?? {}) };
  if (!isHomeCatalogResilienceEnabled(activeDeps)) {
    return false;
  }
  if (hidden) {
    return true;
  }
  const lastInputAt = Number(screen?.lastHomeInputAt || 0);
  return lastInputAt > 0 && now - lastInputAt < HOME_NAVIGATION_QUIET_MS;
}
