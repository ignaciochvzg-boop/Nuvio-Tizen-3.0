// Phase 16 — reliable resume (external addons such as Nube+ restart from 0).
//
// Evidence for cause 3 of the plan: seekAvPlayTo() writes the optimistic
// target into avplayCurrentTimeMs and emits a synchronous "timeupdate"
// BEFORE the native seek has been confirmed. That event re-enters
// attemptPendingPlaybackRestore(), which read the optimistic clock, believed
// the position had been reached and finalized the restore on the first
// attempt. Nothing ever verified the jump, so a source that ignored it
// (typically a server without HTTP Range support) played from 0 silently.
//
// The harness drives the real PlayerController.seekAvPlayTo() with a fake
// AVPlay whose clock never moves and asserts that:
//   1. the pre-fix code finalizes prematurely (control / evidence),
//   2. the fixed code survives the same optimistic sample, keeps the restore
//      pending and schedules a timed verification (debug-gated logs),
//   3. the 3 s check retries once and then warns "This source can't resume
//      playback", logging only the host — never the full URL or its token,
//   4. a source that really jumps verifies silently,
//   5. a user seek cancels the timed check.
import assert from "node:assert/strict";

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k)
};

if (typeof globalThis.CustomEvent !== "function") {
  globalThis.CustomEvent = class CustomEvent extends Event {
    constructor(type, init = {}) {
      super(type);
      this.detail = init.detail ?? null;
    }
  };
}

// Deterministic clock and timers.
let now = 1_000_000;
const realDateNow = Date.now;
Date.now = () => now;
let timers = [];
let nextTimerId = 1;
globalThis.setTimeout = (fn, ms) => {
  const id = nextTimerId++;
  timers.push({ id, at: now + Number(ms || 0), fn });
  return id;
};
globalThis.clearTimeout = (id) => {
  timers = timers.filter((timer) => timer.id !== id);
};
function advance(ms) {
  const end = now + ms;
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    const due = timers[0];
    if (!due || due.at > end) break;
    timers.shift();
    now = due.at;
    due.fn();
  }
  now = end;
}

const { Environment } = await import("../js/platform/environment.js");
const { PlayerController } = await import("../js/core/player/playerController.js");
const { createPlayerScreenMethods30 } =
  await import("../js/ui/screens/player/playerScreenMethods-30-schedule-buffering-spinner-refresh.js");
const { createPlayerScreenMethods31 } =
  await import("../js/ui/screens/player/playerScreenMethods-31-seek-playback-seconds.js");

Environment.isTizen = () => true;
Environment.isWebOS = () => false;

// --- fake AVPlay -----------------------------------------------------------
// "ignore": seekTo() reports success but the native clock never moves — a
// source without HTTP Range support (plan cause 4).
// "honor": the native clock jumps to the requested position.
let seekMode = "ignore";
let nativeSeconds = 0;
const nativeSeekCalls = [];
const fakeAvplay = {
  getState: () => "PLAYING",
  getCurrentTime: () => Math.round(nativeSeconds * 1000),
  getDuration: () => 7200 * 1000,
  seekTo(targetMs, onSuccess) {
    nativeSeekCalls.push(targetMs);
    setTimeout(() => {
      if (seekMode === "honor") {
        nativeSeconds = Math.max(0, targetMs / 1000);
      }
      onSuccess();
    }, 100);
  }
};

// Synthetic events travel through the video element (emitVideoEvent dispatches
// on PlayerController.video), exactly like the real binding in
// playerScreenMethods-27-bind-video-events.js.
function createFakeVideo() {
  const listeners = new Map();
  return {
    seeking: false,
    ended: false,
    paused: false,
    currentTime: 0,
    duration: 7200,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    dispatchEvent(event) {
      (listeners.get(event?.type) || []).forEach((fn) => fn(event));
      return true;
    }
  };
}

const consoleLogs = { info: [], warn: [] };
const realInfo = console.info;
const realWarn = console.warn;
console.info = (...args) => consoleLogs.info.push(args);
console.warn = (...args) => consoleLogs.warn.push(args);

Object.assign(PlayerController, {
  video: null,
  isUsingAvPlay: () => true,
  getAvPlay: () => fakeAvplay,
  getAvPlayState: () => "PLAYING",
  avplaySeekInFlight: false,
  avplaySeekSettledAt: 0,
  avplayLastSeekOutcome: null,
  avplayCurrentTimeMs: 0,
  avplayTimelinePolledAt: 0,
  avplayDurationMs: 0,
  avplayDeferredSeekMs: 0,
  avplayEnded: false,
  avplayTickTimer: null,
  avplayStartAfterSeek: null,
  avplaySeekTraceDumped: false,
  isPlaying: false,
  playbackSessionActive: false,
  lastKnownDurationSeconds: 0,
  playbackEngine: "avplay",
  reapplyAvPlayPlaybackRate() {},
  retryPendingAvPlayStartupAudioTrackSelection() {},
  applyPendingAvPlayAudioTrackSelection() {},
  applyPendingAvPlaySubtitleTrackSelection() {},
  applyAvPlayExternalSubtitleDelay() {}
});

function createScreen() {
  const screen = {
    seekLoading: false,
    seekLoadingSettled: false,
    seekLoadingProgressSeconds: null,
    seekLoadingProgressAt: 0,
    seekLoadingStartedAt: 0,
    seekLoadingBaselineSeconds: 0,
    seekLoadingTargetSeconds: 0,
    seekLoadingVisualComplete: false,
    seekLoadingWatchdogTimer: null,
    seekLoadingWatchdogChecks: 0,
    seekLoadingWatchdogLastSeconds: null,
    seekLoadingWatchdogRetried: false,
    pendingPlaybackRestore: null,
    resumeRestoreSeekActive: false,
    resumeSeekVerification: null,
    paused: false,
    loadingVisible: false,
    bufferingActive: false,
    hasPresentedPlaybackFrame: true,
    startupPlaybackBaselineSeconds: null,
    startupPlaybackHasAdvanced: false,
    activePlaybackUrl: "https://cdn.example-host.tv/hls/playlist.m3u8?token=SECRET123",
    toasts: [],
    isLivePlayback: () => false,
    isStartupLoadingVisible: () => false,
    isStartupErrorVisible: () => false,
    isExternalFrameMode: () => false,
    isBufferingSpinnerVisible: () => false,
    isBufferingForPauseOverlay: () => false,
    isSeekOverlaySuppressingControls: () => false,
    isStartupGateReleaseReady: () => false,
    isPlaybackFrameReady: () => true,
    getPlaybackControlPaused: () => screen.paused,
    buildScrobbleContext: () => ({}),
    getCurrentStreamCandidate: () => ({
      id: "nubeplus:movie:123",
      url: "https://cdn.example-host.tv/hls/playlist.m3u8"
    }),
    showAspectToast: (label) => screen.toasts.push(String(label)),
    updateLoadingVisibility() {},
    clearBufferingSpinnerTimer() {},
    renderSkipIntroButton() {},
    renderNextEpisodeCard() {},
    prepareBitmapSubtitleForSeek() {},
    prepareWebOsEmbeddedTextSubtitleForSeek() {},
    resetNextEpisodeCardAfterBackwardSeek() {},
    ...createPlayerScreenMethods30(),
    ...createPlayerScreenMethods31()
  };
  return screen;
}

// Binds the lifecycle events that drive the restore, and records every
// timeupdate that fires while a native seek is in flight (the synchronous
// emit inside seekAvPlayTo()).
function wireVideoEvents(screen) {
  const video = createFakeVideo();
  PlayerController.video = video;
  const nestedReads = [];
  video.addEventListener("timeupdate", () => {
    nestedReads.push({
      observedSeconds: Number(screen.getPlaybackCurrentSeconds()),
      nativeSeconds,
      inFlight: Boolean(PlayerController.avplaySeekInFlight)
    });
    screen.attemptPendingPlaybackRestore();
  });
  video.addEventListener("seeked", () => {
    // Mirrors onSeeked() in playerVideoLifecycleHandlers.js.
    screen.seekLoadingSettled = true;
    screen.seekLoadingProgressSeconds = null;
    screen.attemptPendingPlaybackRestore();
  });
  return { video, nestedReads };
}

function fireTimeUpdate() {
  PlayerController.video.dispatchEvent(new CustomEvent("timeupdate"));
}

function resumeLogs() {
  return consoleLogs.info.filter((args) => String(args[0]).startsWith("[resume]"));
}

function reset({ mode = "ignore" } = {}) {
  timers = [];
  now = 1_000_000;
  seekMode = mode;
  nativeSeconds = 0;
  nativeSeekCalls.length = 0;
  consoleLogs.info.length = 0;
  consoleLogs.warn.length = 0;
  Object.assign(PlayerController, {
    avplaySeekInFlight: false,
    avplaySeekSettledAt: 0,
    avplayLastSeekOutcome: null,
    avplayCurrentTimeMs: 0,
    avplayTimelinePolledAt: 0,
    avplayDurationMs: 0,
    avplayDeferredSeekMs: 0,
    avplayEnded: false,
    avplayTickTimer: null,
    avplayStartAfterSeek: null,
    isPlaying: false,
    lastKnownDurationSeconds: 0
  });
  globalThis.__NUVIO_DEBUG_TIZEN_AVPLAY__ = false;
  globalThis.__NUVIO_DEBUG_ENGINEFS__ = false;
}

function pendingRestore() {
  return { timeSeconds: 600, paused: false, attempts: 0, lastAttemptAt: 0 };
}

// ---------------------------------------------------------------------------
// 1. Evidence (control): the pre-fix code finalized the restore against the
//    optimistic clock that seekAvPlayTo() writes before the native seek is
//    confirmed — playback then restarted from 0 with no retry and no notice.
// ---------------------------------------------------------------------------
{
  reset();
  const screen = createScreen();
  const { nestedReads } = wireVideoEvents(screen);
  // Verbatim snapshot of attemptPendingPlaybackRestore() before the fix.
  screen.attemptPendingPlaybackRestore = function preFixAttemptPendingPlaybackRestore({
    force = false
  } = {}) {
    const restore = this.pendingPlaybackRestore;
    if (!restore) {
      return;
    }
    const durationSeconds = this.getPlaybackDurationSeconds();
    let requestedSeconds = Number(restore.timeSeconds || 0);
    if (
      (!Number.isFinite(requestedSeconds) || requestedSeconds <= 0) &&
      Number(restore.progressPercent || 0) > 0
    ) {
      const seededDuration = Number(restore.durationSeconds || 0);
      const effectiveDuration =
        Number.isFinite(durationSeconds) && durationSeconds > 0
          ? durationSeconds
          : Number.isFinite(seededDuration) && seededDuration > 0
            ? seededDuration
            : 0;
      if (effectiveDuration > 0) {
        requestedSeconds =
          (effectiveDuration * Math.max(0, Math.min(100, Number(restore.progressPercent || 0)))) /
          100;
        restore.timeSeconds = requestedSeconds;
      }
    }
    if (!Number.isFinite(requestedSeconds) || requestedSeconds <= 0) {
      restore.attempts = Number(restore.attempts || 0) + 1;
      if (restore.attempts >= 8) {
        this.finalizePendingPlaybackRestore(restore);
      }
      return;
    }
    const targetSeconds =
      Number.isFinite(durationSeconds) && durationSeconds > 0
        ? Math.max(0, Math.min(requestedSeconds, Math.max(0, durationSeconds - 3)))
        : requestedSeconds;
    const currentSeconds = this.getPlaybackCurrentSeconds();
    const toleranceSeconds = Math.max(1.5, Math.min(8, targetSeconds * 0.03));
    if (
      Number.isFinite(currentSeconds) &&
      currentSeconds >= Math.max(0, targetSeconds - toleranceSeconds)
    ) {
      this.finalizePendingPlaybackRestore(restore);
      return;
    }
    const attemptAt = Date.now();
    if (!force && attemptAt - Number(restore.lastAttemptAt || 0) < 700) {
      return;
    }
    restore.timeSeconds = targetSeconds;
    restore.lastAttemptAt = attemptAt;
    restore.attempts = Number(restore.attempts || 0) + 1;
    const didSeek = this.seekPlaybackSeconds(targetSeconds);
    if (!didSeek && restore.attempts >= 8) {
      this.finalizePendingPlaybackRestore(restore);
    }
  };
  screen.pendingPlaybackRestore = pendingRestore();
  screen.attemptPendingPlaybackRestore();

  assert.equal(
    screen.pendingPlaybackRestore,
    null,
    "pre-fix: the restore was finalized on the very first attempt"
  );
  assert.equal(nativeSeconds, 0, "pre-fix: the native clock never moved");
  const optimistic = nestedReads.find((entry) => entry.inFlight);
  assert.ok(optimistic, "the timeupdate inside seekAvPlayTo() is synchronous");
  assert.equal(optimistic.observedSeconds, 600, "the nested attempt read the optimistic target");
  assert.equal(optimistic.nativeSeconds, 0, "while the native clock was still at 0");
  realInfo(
    `EVIDENCIA causa 3: el timeupdate síncrono de seekAvPlayTo() hizo leer ${optimistic.observedSeconds} s (optimista) ` +
      `con reloj nativo ${optimistic.nativeSeconds} s → finalize prematuro del restore (código pre-fix)`
  );
  screen.stopSeekLoadingWatchdog();
}

// ---------------------------------------------------------------------------
// 2. The fix: the same optimistic sample no longer finalizes the restore, and
//    a timed verification is scheduled. `[resume]` logs stay silent while the
//    debug flags are off.
// ---------------------------------------------------------------------------
{
  reset();
  const screen = createScreen();
  const { nestedReads } = wireVideoEvents(screen);
  screen.pendingPlaybackRestore = pendingRestore();
  screen.attemptPendingPlaybackRestore();

  assert.notEqual(
    screen.pendingPlaybackRestore,
    null,
    "fixed: the optimistic sample no longer finalizes the restore"
  );
  const optimistic = nestedReads.find((entry) => entry.inFlight);
  assert.ok(optimistic, "the optimistic window still exists (that is what the guard blocks)");
  assert.equal(optimistic.observedSeconds, 600);
  assert.equal(optimistic.nativeSeconds, 0);
  assert.ok(
    screen.resumeSeekVerification,
    "the timed verification was scheduled with the restore seek"
  );
  screen.attemptPendingPlaybackRestore({ force: true });
  assert.notEqual(screen.pendingPlaybackRestore, null, "force does not bypass the in-flight guard");
  assert.equal(resumeLogs().length, 0, "[resume] logs are debug-gated");

  advance(100); // native seek reports success; the clock never moves
  assert.equal(nativeSeconds, 0);
  // Sync 1.5.2: upstream libera el restore en cuanto el seek nativo asienta
  // (su test "a settled resume seek releases the restart even when the clock
  // stays at 0" lo exige); la verificación de 3 s sigue armada y es la que
  // reintenta y avisa si la fuente ignoró el salto. El finalize prematuro por
  // el timeupdate optimista —el bug real de la Fase 16— sigue bloqueado arriba.
  // REVISAR en SYNC_RESOLUTION.md.
  assert.equal(
    screen.pendingPlaybackRestore,
    null,
    "sync 1.5.2: upstream releases the restore on the native settle"
  );
  assert.ok(
    screen.resumeSeekVerification,
    "the 3 s verification keeps watching after the settle"
  );
  realInfo("OK: sin finalize prematuro por el timeupdate optimista; el settle nativo libera el restore y la verificación de 3 s sigue armada");
  screen.cancelResumePositionVerification();
  screen.stopSeekLoadingWatchdog();
}

// ---------------------------------------------------------------------------
// 3. Source that ignores the jump (no HTTP Range): the 3 s check retries once,
//    then warns and logs the verdict with host only — never the full URL.
// ---------------------------------------------------------------------------
{
  reset();
  globalThis.__NUVIO_DEBUG_TIZEN_AVPLAY__ = true;
  const screen = createScreen();
  wireVideoEvents(screen);
  screen.pendingPlaybackRestore = pendingRestore();
  screen.attemptPendingPlaybackRestore(); // t=0: restore seek #1
  advance(100); // native seek "succeeds"; clock stays at 0
  // One AVPlay tick per second, like the real 1000 ms tick timer. Playback is
  // running — from 0, because the source ignored the jump.
  for (let i = 1; i <= 6; i += 1) {
    advance(900);
    nativeSeconds += 1;
    fireTimeUpdate();
    advance(100);
  }

  assert.deepEqual(
    screen.toasts,
    ["This source can't resume playback"],
    "the failed resume shows the warning exactly once"
  );
  assert.equal(screen.pendingPlaybackRestore, null, "the retry loop stops after the verdict");
  assert.equal(screen.resumeSeekVerification, null, "the timed check is done");

  const logs = resumeLogs();
  const issued = logs.find((args) => String(args[0]).includes("restore seek issued"));
  assert.ok(issued, "the applied position is logged in debug mode");
  assert.equal(issued[1].savedSeconds, 600, "clave/posición guardada");
  assert.equal(issued[1].appliedSeconds, 600, "posición aplicada");
  assert.equal(issued[1].didSeek, true);
  assert.ok(
    logs.some((args) => String(args[0]).includes("retrying once")),
    "the single retry is logged"
  );
  const failed = logs.find((args) => String(args[0]).includes("source cannot resume"));
  assert.ok(failed, "the verdict is logged in debug mode");
  assert.equal(failed[1].host, "cdn.example-host.tv", "only the host is logged");
  assert.equal(failed[1].currentSeconds, 5, "the position that failed the check is logged");
  assert.ok(
    String(failed[1].key).includes("[redacted-url]"),
    "the resume key is logged without its locator"
  );
  const serialized = JSON.stringify(logs);
  assert.ok(!serialized.includes("SECRET123"), "never the stream token");
  assert.ok(!serialized.includes("playlist.m3u8"), "never the stream path or full URL");
  realInfo(
    "OK: fuente sin Range → reintento único + aviso «Esta fuente no permite reanudar» + log [resume] sin URL completa"
  );
  screen.stopSeekLoadingWatchdog();
}

// ---------------------------------------------------------------------------
// 4. Source that really jumps: the restore finalizes on the real clock and the
//    timed check confirms it silently.
// ---------------------------------------------------------------------------
{
  reset({ mode: "honor" });
  globalThis.__NUVIO_DEBUG_TIZEN_AVPLAY__ = true;
  const screen = createScreen();
  wireVideoEvents(screen);
  screen.pendingPlaybackRestore = pendingRestore();
  screen.attemptPendingPlaybackRestore();
  advance(100); // native seek lands on 600

  assert.equal(nativeSeconds, 600);
  assert.equal(
    screen.pendingPlaybackRestore,
    null,
    "the restore finalizes once the real clock reaches the target"
  );
  assert.ok(screen.resumeSeekVerification, "the check keeps watching after the finalize");

  advance(3000);
  assert.deepEqual(screen.toasts, [], "a source that really jumps never warns");
  assert.equal(screen.resumeSeekVerification, null, "the check confirms and clears itself");
  assert.ok(
    resumeLogs().some((args) => String(args[0]).includes("restore verified")),
    "the confirmation is logged in debug mode"
  );
  realInfo("OK: fuente que salta de verdad → verificada a los 3 s sin aviso");
  screen.stopSeekLoadingWatchdog();
}

// ---------------------------------------------------------------------------
// 5. A user seek supersedes the resume: the timed check is cancelled so it can
//    never yank playback back to the saved position.
// ---------------------------------------------------------------------------
{
  reset();
  const screen = createScreen();
  wireVideoEvents(screen);
  screen.pendingPlaybackRestore = pendingRestore();
  screen.attemptPendingPlaybackRestore();
  advance(100);
  assert.ok(screen.resumeSeekVerification, "the check is armed with the restore seek");

  const seeksBefore = nativeSeekCalls.length;
  screen.seekPlaybackSeconds(30); // user skips forward / scrubs the bar
  assert.equal(screen.resumeSeekVerification, null, "a user seek cancels the timed check");

  advance(7000);
  assert.deepEqual(screen.toasts, [], "no warning after the user took control");
  assert.equal(
    nativeSeekCalls.length,
    seeksBefore + 1,
    "no automatic re-seek to the saved position"
  );
  realInfo("OK: búsqueda manual cancela la verificación de reanudación");
  screen.stopSeekLoadingWatchdog();
}

console.info = realInfo;
console.warn = realWarn;
Date.now = realDateNow;
console.log("tizen resume restore tests passed");
