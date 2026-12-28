/* eslint-disable no-unused-vars */
import * as internals from "./playerScreenContext.js";

const PLAYBACK_PROXY_STATS_URL = "http://127.0.0.1:29217/stats";
const PLAYBACK_PROXY_STATS_TIMEOUT_MS = 2500;
// Degradation watchdog: a playback that advances less than half of wall time
// (scaled by playback rate) over a 60 s window is treated as degraded even if
// no error fires. Tizen 3 can keep a frozen hls.js/AVPlay pipeline or land on
// engine "none" after auto-next with the loading overlay still up.
const PLAYBACK_DEGRADATION_WINDOW_MS = 60000;
const PLAYBACK_DEGRADATION_MIN_ADVANCE_RATIO = 0.5;
const PLAYBACK_DEGRADATION_ESCALATION_DELAY_MS = 1500;
const PLAYBACK_DEGRADATION_EXPECTED_CHANGE_MS = 30000;
const PLAYBACK_DEGRADATION_MAX_SIBLING_FALLBACKS = 3;
const PLAYBACK_DEGRADATION_PENDING_RESTORE_TIMEOUT_MS = 25000;
const PLAYBACK_DEGRADATION_EVENT_LIMIT = 12;

function createPlaybackDegradationState() {
  return {
    itemKey: "",
    windowStartedAt: 0,
    windowStartPlaybackSeconds: 0,
    windowUrl: "",
    windowEngine: "",
    windowPresented: false,
    windowMs: PLAYBACK_DEGRADATION_WINDOW_MS,
    lastSampleAt: 0,
    lastCurrentSeconds: 0,
    lastEngine: "",
    lastSkipReason: "",
    pendingRestoreStartedAt: 0,
    pendingRestoreTimeoutMs: PLAYBACK_DEGRADATION_PENDING_RESTORE_TIMEOUT_MS,
    degradationWindows: 0,
    recoveryLevel: 0,
    totalRecoveryActions: 0,
    fallbackAttempts: 0,
    lastAction: "",
    lastActionAt: 0,
    lastDegradedAt: 0,
    expectedUrlChangeUntil: 0,
    pendingEscalation: false,
    pendingEscalationAt: 0,
    pendingEscalationScheduledAt: 0,
    pendingEscalationBaseSeconds: 0,
    exhausted: false,
    triedFallbackUrls: [],
    triedFallbackIds: [],
    events: []
  };
}

function currentVideoBufferedSummary(video) {
  const ranges = [];
  try {
    const buffered = video?.buffered;
    const count = Number(buffered?.length || 0);
    for (let index = 0; index < count; index += 1) {
      const start = Number(buffered.start(index));
      const end = Number(buffered.end(index));
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        ranges.push({ start: Number(start.toFixed(3)), end: Number(end.toFixed(3)) });
      }
    }
  } catch (_) {
    // Diagnostics are best-effort only.
  }
  return ranges;
}

export function createPlayerScreenMethods78() {
  const { PlayerController, streamDirectPlaybackUrl } = internals;

  return {
    installPlaybackDiagnostics() {
      const snapshotFn = () => this.buildPlaybackDiagnosticsSnapshot();
      const proxyStatsFn = () => this.fetchPlaybackProxyStats();
      this.__playbackDiagnosticsGlobalFns = { snapshotFn, proxyStatsFn };
      try {
        globalThis.__NUVIO_PLAYBACK_DIAGNOSTICS__ = snapshotFn;
        globalThis.__NUVIO_PLAYBACK_PROXY_STATS__ = proxyStatsFn;
      } catch (_) {
        // Some test sandboxes expose a frozen globalThis object.
      }
    },
    uninstallPlaybackDiagnostics() {
      const refs = this.__playbackDiagnosticsGlobalFns;
      this.__playbackDiagnosticsGlobalFns = null;
      try {
        if (refs?.snapshotFn && globalThis.__NUVIO_PLAYBACK_DIAGNOSTICS__ === refs.snapshotFn) {
          delete globalThis.__NUVIO_PLAYBACK_DIAGNOSTICS__;
        }
        if (refs?.proxyStatsFn && globalThis.__NUVIO_PLAYBACK_PROXY_STATS__ === refs.proxyStatsFn) {
          delete globalThis.__NUVIO_PLAYBACK_PROXY_STATS__;
        }
      } catch (_) {
        // Ignore cleanup failures on locked globals.
      }
    },
    fetchPlaybackProxyStats() {
      if (typeof fetch !== "function") {
        return Promise.resolve({ ok: false, error: "fetch-unavailable" });
      }
      let timer = null;
      let fetchPromise;
      try {
        fetchPromise = fetch(PLAYBACK_PROXY_STATS_URL, { cache: "no-store" }).then(
          (response) => {
            if (typeof response?.json === "function") {
              return response.json().catch(() => ({ ok: false, status: Number(response.status || 0) }));
            }
            return { ok: false, status: Number(response?.status || 0) };
          },
          (error) => ({ ok: false, error: String(error?.message || error) })
        );
      } catch (error) {
        return Promise.resolve({ ok: false, error: String(error?.message || error) });
      }
      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, error: "timeout", url: PLAYBACK_PROXY_STATS_URL }), PLAYBACK_PROXY_STATS_TIMEOUT_MS);
      });
      return Promise.race([fetchPromise, timeoutPromise]).then(
        (result) => {
          if (timer) clearTimeout(timer);
          return result;
        },
        (error) => {
          if (timer) clearTimeout(timer);
          return { ok: false, error: String(error?.message || error) };
        }
      );
    },
    buildPlaybackDiagnosticsSnapshot() {
      const controllerSnapshot =
        typeof PlayerController?.getPlaybackDiagnosticsSnapshot === "function" ? PlayerController.getPlaybackDiagnosticsSnapshot() : {};
      const state = this.playbackDegradationState || null;
      const video = PlayerController?.video || null;
      return {
        ...controllerSnapshot,
        proxyStatsUrl: controllerSnapshot.proxyStatsUrl || PLAYBACK_PROXY_STATS_URL,
        screen: {
          at: Date.now(),
          routeActive: Boolean(this.playerRouteActive),
          item: {
            itemId: String(this.params?.itemId || ""),
            itemType: String(this.params?.itemType || "movie"),
            videoId: String(this.params?.videoId || ""),
            season: this.params?.season ?? null,
            episode: this.params?.episode ?? null
          },
          paused: Boolean(this.paused),
          loadingVisible: Boolean(this.loadingVisible),
          bufferingActive: Boolean(this.bufferingActive),
          hasPresentedPlaybackFrame: Boolean(this.hasPresentedPlaybackFrame),
          lastStablePlaybackSeconds: Number(this.lastStablePlaybackSeconds || 0),
          pendingPlaybackRestore: Boolean(this.pendingPlaybackRestore),
          seekLoading: Boolean(this.seekLoading),
          nextEpisodeLaunching: Boolean(this.nextEpisodeLaunching),
          expiredStreamRecoveryInFlight: Boolean(this.expiredStreamRecoveryInFlight),
          sourceFallbackInFlight: Boolean(this.sourceFallbackInFlight),
          sourceFallbackExhausted: Boolean(this.sourceFallbackExhausted),
          currentStreamIndex: Number(this.currentStreamIndex || 0),
          streamCandidateCount: Array.isArray(this.streamCandidates) ? this.streamCandidates.length : 0,
          videoBufferedRanges: currentVideoBufferedSummary(video),
          degradation: state
            ? {
                windowMs: Number(state.windowMs || PLAYBACK_DEGRADATION_WINDOW_MS),
                windowStartedAt: Number(state.windowStartedAt || 0),
                windowStartPlaybackSeconds: Number(state.windowStartPlaybackSeconds || 0),
                windowUrl: String(state.windowUrl || ""),
                windowEngine: String(state.windowEngine || ""),
                windowPresented: Boolean(state.windowPresented),
                lastSampleAt: Number(state.lastSampleAt || 0),
                lastCurrentSeconds: Number(state.lastCurrentSeconds || 0),
                lastEngine: String(state.lastEngine || ""),
                lastSkipReason: String(state.lastSkipReason || ""),
                pendingRestoreStartedAt: Number(state.pendingRestoreStartedAt || 0),
                pendingRestoreTimeoutMs: Number(state.pendingRestoreTimeoutMs || PLAYBACK_DEGRADATION_PENDING_RESTORE_TIMEOUT_MS),
                degradationWindows: Number(state.degradationWindows || 0),
                recoveryLevel: Number(state.recoveryLevel || 0),
                totalRecoveryActions: Number(state.totalRecoveryActions || 0),
                fallbackAttempts: Number(state.fallbackAttempts || 0),
                lastAction: String(state.lastAction || ""),
                lastActionAt: Number(state.lastActionAt || 0),
                lastDegradedAt: Number(state.lastDegradedAt || 0),
                pendingEscalation: Boolean(state.pendingEscalation),
                exhausted: Boolean(state.exhausted),
                triedFallbackUrls: Array.isArray(state.triedFallbackUrls) ? state.triedFallbackUrls.slice(0, 8) : [],
                events: Array.isArray(state.events) ? state.events.slice(-PLAYBACK_DEGRADATION_EVENT_LIMIT) : []
              }
            : null
        }
      };
    },
    resetPlaybackDegradationWatchdog({ resetLadder = true, reason = "" } = {}) {
      const previous = this.playbackDegradationState || null;
      const next = createPlaybackDegradationState();
      if (!resetLadder && previous) {
        next.itemKey = previous.itemKey;
        next.recoveryLevel = previous.recoveryLevel;
        next.totalRecoveryActions = previous.totalRecoveryActions;
        next.fallbackAttempts = previous.fallbackAttempts;
        next.triedFallbackUrls = Array.isArray(previous.triedFallbackUrls) ? previous.triedFallbackUrls.slice() : [];
        next.triedFallbackIds = Array.isArray(previous.triedFallbackIds) ? previous.triedFallbackIds.slice() : [];
        next.events = Array.isArray(previous.events) ? previous.events.slice(-PLAYBACK_DEGRADATION_EVENT_LIMIT) : [];
        next.exhausted = previous.exhausted;
      }
      if (reason) {
        next.lastSkipReason = reason;
      }
      this.playbackDegradationState = next;
      return next;
    },
    disposePlaybackDegradationWatchdog() {
      const state = this.playbackDegradationState;
      if (state) {
        state.pendingEscalation = false;
        state.windowStartedAt = 0;
      }
      this.playbackDegradationState = null;
    },
    recordPlaybackDegradationEvent(type, details = {}) {
      const state = this.playbackDegradationState;
      if (!state) {
        return;
      }
      if (!Array.isArray(state.events)) {
        state.events = [];
      }
      state.events.push({ at: Date.now(), type: String(type || ""), ...details });
      if (state.events.length > PLAYBACK_DEGRADATION_EVENT_LIMIT) {
        state.events = state.events.slice(-PLAYBACK_DEGRADATION_EVENT_LIMIT);
      }
    },
    schedulePlaybackDegradationEscalation(now = Date.now()) {
      const state = this.playbackDegradationState;
      if (!state) {
        return;
      }
      const eventNow = Number.isFinite(Number(now)) ? Number(now) : Date.now();
      state.pendingEscalation = true;
      state.pendingEscalationScheduledAt = eventNow;
      state.pendingEscalationAt = eventNow + PLAYBACK_DEGRADATION_ESCALATION_DELAY_MS;
      state.pendingEscalationBaseSeconds = Number(this.getPlaybackCurrentSeconds?.() || 0);
      this.recordPlaybackDegradationEvent("escalation-scheduled", {
        recoveryLevel: state.recoveryLevel
      });
    },
    checkPlaybackDegradation(now = Date.now()) {
      const eventNow = Number.isFinite(Number(now)) ? Number(now) : Date.now();
      const state = this.playbackDegradationState || (this.playbackDegradationState = createPlaybackDegradationState());
      const activeUrl = String(this.activePlaybackUrl || "").trim();
      if (!activeUrl || !this.playerRouteActive || this.isExternalFrameMode?.()) {
        state.lastSkipReason = !activeUrl ? "no-url" : !this.playerRouteActive ? "inactive-route" : "external-frame";
        state.windowStartedAt = 0;
        return false;
      }
      const engine = String(PlayerController?.playbackEngine || "none");
      const itemKey = [
        String(this.params?.itemId || this.params?.videoId || ""),
        this.params?.season ?? "",
        this.params?.episode ?? ""
      ].join(":");
      if (state.itemKey !== itemKey) {
        const keepEvents = Array.isArray(state.events) ? state.events.slice(-PLAYBACK_DEGRADATION_EVENT_LIMIT) : [];
        this.playbackDegradationState = createPlaybackDegradationState();
        this.playbackDegradationState.itemKey = itemKey;
        this.playbackDegradationState.events = keepEvents;
        this.recordPlaybackDegradationEvent("reset-item-change", { previous: state.itemKey, current: itemKey });
        return false;
      }

      const isAvPlay = typeof PlayerController?.isUsingAvPlay === "function" && Boolean(PlayerController.isUsingAvPlay());
      let userPaused = Boolean(this.paused);
      if (!userPaused && isAvPlay && typeof PlayerController?.getAvPlayState === "function") {
        userPaused = String(PlayerController.getAvPlayState() || "").toUpperCase() === "PAUSED";
      }
      if (!userPaused && !isAvPlay && engine !== "none") {
        const video = PlayerController?.video || null;
        if (this.hasPresentedPlaybackFrame && video?.paused && !this.loadingVisible && !this.bufferingActive) {
          userPaused = true;
        }
      }
      const loadingVisible = Boolean(this.loadingVisible || this.bufferingActive);
      const videoEnded = Boolean(
        !this.nextEpisodeLaunching &&
        (this.postPlayNaturalCompletionPrepared ||
          (typeof PlayerController?.isPlaybackEnded === "function" && PlayerController.isPlaybackEnded()) ||
          PlayerController?.video?.ended)
      );
      const pendingPlaybackRestore = Boolean(this.pendingPlaybackRestore);
      if (pendingPlaybackRestore) {
        if (!state.pendingRestoreStartedAt) {
          state.pendingRestoreStartedAt = eventNow;
        }
      } else {
        state.pendingRestoreStartedAt = 0;
      }
      const pendingRestoreElapsedMs = pendingPlaybackRestore ? Math.max(0, eventNow - state.pendingRestoreStartedAt) : 0;
      const pendingRestoreOverdue = pendingPlaybackRestore && pendingRestoreElapsedMs >= PLAYBACK_DEGRADATION_PENDING_RESTORE_TIMEOUT_MS;
      const seekOrRestoreActive =
        Boolean(this.seekLoading) ||
        pendingPlaybackRestore ||
        this.seekPreviewSeconds != null ||
        (typeof this.isTizenAvPlaySeekActive === "function" && this.isTizenAvPlaySeekActive());
      const skipForUserPause = userPaused && !pendingRestoreOverdue;
      const skipForSeekOrRestore = seekOrRestoreActive && !pendingRestoreOverdue;
      if (
        skipForUserPause ||
        videoEnded ||
        skipForSeekOrRestore ||
        this.sourceFallbackInFlight ||
        this.expiredStreamRecoveryInFlight ||
        this.isStartupErrorVisible?.()
      ) {
        state.lastSkipReason = skipForUserPause
          ? "paused"
          : videoEnded
            ? "ended"
            : skipForSeekOrRestore
              ? "seek-or-restore"
              : this.sourceFallbackInFlight
                ? "source-fallback"
                : this.expiredStreamRecoveryInFlight
                  ? "expired-recovery"
                  : "startup-error";
        state.windowStartedAt = 0;
        return false;
      }

      const currentSecondsRaw = Number(typeof this.getPlaybackCurrentSeconds === "function" ? this.getPlaybackCurrentSeconds() : 0);
      const currentSeconds = Number.isFinite(currentSecondsRaw) ? Math.max(0, currentSecondsRaw) : 0;
      const speedRaw = Number(typeof this.getPlaybackSpeed === "function" ? this.getPlaybackSpeed() : 1);
      const speed = Number.isFinite(speedRaw) && speedRaw > 0.1 ? Math.min(speedRaw, 4) : 1;
      const hasPresentedFrame = Boolean(this.hasPresentedPlaybackFrame);
      state.lastSampleAt = eventNow;
      state.lastCurrentSeconds = currentSeconds;
      state.lastEngine = engine;

      const urlOrEngineChanged =
        (Boolean(state.windowUrl) && state.windowUrl !== activeUrl) || (Boolean(state.windowEngine) && state.windowEngine !== engine);
      if (urlOrEngineChanged) {
        const expectedRecoveryChange = state.recoveryLevel > 0 && eventNow <= Number(state.expectedUrlChangeUntil || 0);
        this.recordPlaybackDegradationEvent("reset-url-or-engine", {
          expectedRecoveryChange,
          engine,
          previousUrlHost: state.windowUrl ? state.windowUrl.split("/")[2] || "" : ""
        });
        state.windowStartedAt = 0;
        if (!expectedRecoveryChange) {
          state.recoveryLevel = 0;
          state.totalRecoveryActions = 0;
          state.fallbackAttempts = 0;
          state.triedFallbackUrls = [];
          state.triedFallbackIds = [];
          state.exhausted = false;
          state.pendingEscalation = false;
        }
      } else if (hasPresentedFrame && !state.windowPresented) {
        // Startup buffering must not count against the post-first-frame window.
        state.windowStartedAt = 0;
      }

      if (state.pendingEscalation) {
        if (eventNow < Number(state.pendingEscalationAt || 0)) {
          state.lastSkipReason = "escalation-cooldown";
          return false;
        }
        state.pendingEscalation = false;
        const escalationElapsedS = Math.max(0, (eventNow - Number(state.pendingEscalationScheduledAt || eventNow)) / 1000);
        const baseSecondsRaw = Number(state.pendingEscalationBaseSeconds);
        const baseSeconds = Number.isFinite(baseSecondsRaw) ? baseSecondsRaw : currentSeconds;
        const advancedSinceAction = currentSeconds - baseSeconds;
        if (advancedSinceAction > 0 && advancedSinceAction >= escalationElapsedS * speed * PLAYBACK_DEGRADATION_MIN_ADVANCE_RATIO) {
          this.recordPlaybackDegradationEvent("escalation-cancelled-playback-advanced", {
            advancedSinceAction: Number(advancedSinceAction.toFixed(3))
          });
          state.windowStartedAt = 0;
          return false;
        }
        this.recordPlaybackDegradationEvent("degraded-escalation", {
          advancedSinceAction: Number(advancedSinceAction.toFixed(3)),
          recoveryLevel: state.recoveryLevel
        });
        state.degradationWindows += 1;
        state.lastDegradedAt = eventNow;
        if (hasPresentedFrame && !state.windowPresented) state.windowPresented = true;
        return this.performPlaybackDegradationRecovery({ now: eventNow, activeUrl, engine, currentSeconds });
      }

      const withinExpectedRecoveryChange = eventNow < Number(state.expectedUrlChangeUntil || 0);
      if (pendingRestoreOverdue && !state.windowStartedAt && !withinExpectedRecoveryChange) {
        // A pending restore that never completes must not disable the watchdog
        // forever: after the bounded timeout, treat it as a degraded window and
        // enter the same recovery ladder.
        state.degradationWindows += 1;
        state.lastDegradedAt = eventNow;
        state.lastSkipReason = "pending-restore-timeout";
        this.recordPlaybackDegradationEvent("degraded-window", {
          advanced: 0,
          expected: Number(((pendingRestoreElapsedMs / 1000) * speed * PLAYBACK_DEGRADATION_MIN_ADVANCE_RATIO).toFixed(3)),
          wallSeconds: Number((pendingRestoreElapsedMs / 1000).toFixed(1)),
          engine,
          loadingVisible,
          hasPresentedFrame,
          recoveryLevel: state.recoveryLevel,
          reason: "pending-playback-restore-timeout"
        });
        state.windowStartedAt = eventNow;
        state.windowStartPlaybackSeconds = currentSeconds;
        state.windowUrl = activeUrl;
        state.windowEngine = engine;
        state.windowPresented = hasPresentedFrame;
        return this.performPlaybackDegradationRecovery({ now: eventNow, activeUrl, engine, currentSeconds });
      }

      if (!state.windowStartedAt) {
        state.windowStartedAt = eventNow;
        state.windowStartPlaybackSeconds = currentSeconds;
        state.windowUrl = activeUrl;
        state.windowEngine = engine;
        state.windowPresented = hasPresentedFrame;
        state.lastSkipReason = "";
        return false;
      }
      if (currentSeconds < state.windowStartPlaybackSeconds - 1.5 || (hasPresentedFrame && !state.windowPresented)) {
        state.windowStartedAt = eventNow;
        state.windowStartPlaybackSeconds = currentSeconds;
        state.windowUrl = activeUrl;
        state.windowEngine = engine;
        state.windowPresented = hasPresentedFrame;
        return false;
      }

      const wallElapsedMs = eventNow - state.windowStartedAt;
      const windowMs = Number(state.windowMs || PLAYBACK_DEGRADATION_WINDOW_MS);
      if (wallElapsedMs < windowMs) {
        // A big forward jump is a seek or a recovered pipeline, not a stall.
        const advancedSoFar = currentSeconds - state.windowStartPlaybackSeconds;
        if (advancedSoFar > (wallElapsedMs / 1000) * speed + 5) {
          state.windowStartedAt = eventNow;
          state.windowStartPlaybackSeconds = currentSeconds;
          state.windowUrl = activeUrl;
          state.windowEngine = engine;
        }
        return false;
      }

      const wallSeconds = wallElapsedMs / 1000;
      const expectedAdvance = wallSeconds * speed * PLAYBACK_DEGRADATION_MIN_ADVANCE_RATIO;
      const advanced = currentSeconds - state.windowStartPlaybackSeconds;
      if (advanced > 0 && advanced >= expectedAdvance) {
        if (state.recoveryLevel > 0 || state.fallbackAttempts > 0 || state.exhausted) {
          this.recordPlaybackDegradationEvent("recovered-healthy-window", {
            advanced: Number(advanced.toFixed(3)),
            expected: Number(expectedAdvance.toFixed(3))
          });
          state.recoveryLevel = 0;
          state.totalRecoveryActions = 0;
          state.fallbackAttempts = 0;
          state.triedFallbackUrls = [];
          state.triedFallbackIds = [];
          state.exhausted = false;
        }
        state.windowStartedAt = eventNow;
        state.windowStartPlaybackSeconds = currentSeconds;
        state.windowUrl = activeUrl;
        state.windowEngine = engine;
        state.windowPresented = hasPresentedFrame;
        state.lastSkipReason = "";
        return false;
      }

      state.degradationWindows += 1;
      state.lastDegradedAt = eventNow;
      this.recordPlaybackDegradationEvent("degraded-window", {
        advanced: Number(advanced.toFixed(3)),
        expected: Number(expectedAdvance.toFixed(3)),
        wallSeconds: Number(wallSeconds.toFixed(1)),
        engine,
        loadingVisible,
        hasPresentedFrame,
        recoveryLevel: state.recoveryLevel
      });
      if (this.nextEpisodeLaunching) {
        // A countdown/navigation that stays stuck for a full window is a hung
        // auto-next, not the normal end-of-episode countdown.
        this.nextEpisodeLaunching = false;
        this.nextEpisodeLaunchToken = Number(this.nextEpisodeLaunchToken || 0) + 1;
        this.nextEpisodeCardSearching = false;
        this.recordPlaybackDegradationEvent("hung-auto-next-reset");
      }
      state.windowStartedAt = eventNow;
      state.windowStartPlaybackSeconds = currentSeconds;
      state.windowUrl = activeUrl;
      state.windowEngine = engine;
      state.windowPresented = hasPresentedFrame;
      return this.performPlaybackDegradationRecovery({ now: eventNow, activeUrl, engine, currentSeconds });
    },
    performPlaybackDegradationRecovery({ now = Date.now(), activeUrl = "", engine = "none", currentSeconds = 0 } = {}) {
      const state = this.playbackDegradationState;
      if (!state) {
        return false;
      }
      const eventNow = Number.isFinite(Number(now)) ? Number(now) : Date.now();
      const hls = PlayerController?.hlsInstance || this.hlsInstance || null;
      let iterations = 0;
      while (iterations < 6) {
        iterations += 1;
        if (state.exhausted || state.recoveryLevel >= 4) {
          return this.markPlaybackDegradationExhausted({ now: eventNow, activeUrl });
        }
        if (state.recoveryLevel === 0) {
          state.recoveryLevel = 1;
          if (engine === "hls.js" && hls && typeof hls.stopLoad === "function" && typeof hls.startLoad === "function") {
            const startedAt = Date.now();
            try {
              hls.stopLoad();
              hls.startLoad();
              state.totalRecoveryActions += 1;
              state.lastAction = "hls-restart";
              state.lastActionAt = Date.now();
              state.lastActionDurationMs = Math.max(0, Date.now() - startedAt);
              this.recordPlaybackDegradationEvent("recovery-action", {
                action: "hls-restart",
                tookMs: state.lastActionDurationMs,
                recoveryLevel: state.recoveryLevel
              });
              this.schedulePlaybackDegradationEscalation(eventNow);
              return true;
            } catch (error) {
              this.recordPlaybackDegradationEvent("recovery-action-failed", {
                action: "hls-restart",
                error: String(error?.message || error)
              });
              continue;
            }
          }
          continue;
        }
        if (state.recoveryLevel === 1) {
          state.recoveryLevel = 2;
          if (engine === "hls.js" && hls && typeof hls.recoverMediaError === "function") {
            try {
              hls.recoverMediaError();
              state.totalRecoveryActions += 1;
              state.lastAction = "hls-recover-media";
              state.lastActionAt = Date.now();
              this.recordPlaybackDegradationEvent("recovery-action", {
                action: "hls-recover-media",
                recoveryLevel: state.recoveryLevel
              });
              this.schedulePlaybackDegradationEscalation(eventNow);
              return true;
            } catch (error) {
              this.recordPlaybackDegradationEvent("recovery-action-failed", {
                action: "hls-recover-media",
                error: String(error?.message || error)
              });
              continue;
            }
          }
          continue;
        }
        if (state.recoveryLevel === 2) {
          state.recoveryLevel = 3;
          state.totalRecoveryActions += 1;
          state.lastAction = "fresh-url";
          state.lastActionAt = Date.now();
          state.expectedUrlChangeUntil = eventNow + PLAYBACK_DEGRADATION_EXPECTED_CHANGE_MS;
          this.recordPlaybackDegradationEvent("recovery-action", {
            action: "fresh-url",
            recoveryLevel: state.recoveryLevel
          });
          if (typeof this.recoverExpiredStreamPlayback === "function") {
            const sourceCandidate = this.getStreamCandidateByUrl?.(activeUrl) || this.getCurrentStreamCandidate?.() || null;
            let result = false;
            try {
              result = this.recoverExpiredStreamPlayback({
                playbackUrl: activeUrl,
                sourceCandidate,
                reason: "degraded-playback"
              });
            } catch (error) {
              this.recordPlaybackDegradationEvent("recovery-action-failed", {
                action: "fresh-url",
                error: String(error?.message || error)
              });
              result = false;
            }
            if (result && typeof result.then === "function") {
              result.then(
                (started) => {
                  if (!started) {
                    this.recordPlaybackDegradationEvent("fresh-url-not-started", { recoveryLevel: state.recoveryLevel });
                    this.schedulePlaybackDegradationEscalation();
                  }
                },
                (error) => {
                  this.recordPlaybackDegradationEvent("fresh-url-rejected", {
                    error: String(error?.message || error)
                  });
                  this.schedulePlaybackDegradationEscalation();
                }
              );
              return true;
            }
            if (result) {
              return true;
            }
            this.recordPlaybackDegradationEvent("fresh-url-unavailable", { recoveryLevel: state.recoveryLevel });
          } else {
            this.recordPlaybackDegradationEvent("fresh-url-unavailable", { reason: "method-missing" });
          }
          continue;
        }
        if (state.recoveryLevel === 3) {
          if (!this.hasPresentedPlaybackFrame && typeof this.tryFallbackToNextSourceAfterError === "function") {
            let fallbackStarted = false;
            try {
              fallbackStarted = this.tryFallbackToNextSourceAfterError("Playback degraded", {
                reason: "degraded-playback"
              });
            } catch (error) {
              this.recordPlaybackDegradationEvent("fallback-auto-failed", {
                error: String(error?.message || error)
              });
            }
            if (fallbackStarted) {
              state.totalRecoveryActions += 1;
              state.lastAction = "fallback-auto";
              state.lastActionAt = Date.now();
              state.expectedUrlChangeUntil = eventNow + PLAYBACK_DEGRADATION_EXPECTED_CHANGE_MS;
              this.recordPlaybackDegradationEvent("recovery-action", {
                action: "fallback-auto",
                recoveryLevel: state.recoveryLevel
              });
              return true;
            }
          }
          if (state.fallbackAttempts >= PLAYBACK_DEGRADATION_MAX_SIBLING_FALLBACKS) {
            state.recoveryLevel = 4;
            continue;
          }
          const candidates = Array.isArray(this.streamCandidates) ? this.streamCandidates : [];
          const triedUrls = new Set(Array.isArray(state.triedFallbackUrls) ? state.triedFallbackUrls : []);
          const triedIds = new Set(Array.isArray(state.triedFallbackIds) ? state.triedFallbackIds : []);
          const currentCandidate = this.getCurrentStreamCandidate?.() || null;
          const nextCandidate = candidates.find((candidate) => {
            if (!candidate || candidate === currentCandidate) return false;
            const url = String(streamDirectPlaybackUrl?.(candidate) || candidate.url || candidate.externalUrl || "").trim();
            const id = String(candidate.id || "").trim();
            if (url && (url === activeUrl || triedUrls.has(url))) return false;
            if (id && triedIds.has(id)) return false;
            return Boolean(url || id || candidate.infoHash || candidate.externalUrl);
          });
          if (nextCandidate && typeof this.playStreamCandidate === "function") {
            const nextUrl = String(streamDirectPlaybackUrl?.(nextCandidate) || nextCandidate.url || nextCandidate.externalUrl || "").trim();
            const nextId = String(nextCandidate.id || "").trim();
            if (nextUrl) triedUrls.add(nextUrl);
            if (nextId) triedIds.add(nextId);
            state.triedFallbackUrls = Array.from(triedUrls).slice(0, 12);
            state.triedFallbackIds = Array.from(triedIds).slice(0, 12);
            state.fallbackAttempts += 1;
            state.totalRecoveryActions += 1;
            state.lastAction = "fallback-sibling";
            state.lastActionAt = Date.now();
            state.expectedUrlChangeUntil = eventNow + PLAYBACK_DEGRADATION_EXPECTED_CHANGE_MS;
            const nextIndex = candidates.indexOf(nextCandidate);
            if (nextIndex >= 0) this.currentStreamIndex = nextIndex;
            if (currentCandidate && typeof this.markPlaybackSourceFailed === "function") {
              this.markPlaybackSourceFailed(activeUrl, currentCandidate);
            }
            this.recordPlaybackDegradationEvent("recovery-action", {
              action: "fallback-sibling",
              fallbackAttempt: state.fallbackAttempts,
              addonName: String(nextCandidate.addonName || "").slice(0, 80),
              recoveryLevel: state.recoveryLevel
            });
            try {
              const playPromise = this.playStreamCandidate(nextCandidate, {
                preservePlaybackState: true,
                preservePlaybackRecoveryState: Boolean(this.hasPresentedPlaybackFrame),
                mountToken: this.playerMountToken
              });
              if (playPromise && typeof playPromise.catch === "function") {
                playPromise.catch((error) => {
                  this.recordPlaybackDegradationEvent("fallback-sibling-rejected", {
                    error: String(error?.message || error)
                  });
                  this.schedulePlaybackDegradationEscalation();
                });
              }
              return true;
            } catch (error) {
              this.recordPlaybackDegradationEvent("fallback-sibling-failed", {
                error: String(error?.message || error)
              });
              continue;
            }
          }
          state.recoveryLevel = 4;
          continue;
        }
      }
      return false;
    },
    markPlaybackDegradationExhausted({ activeUrl = "" } = {}) {
      const state = this.playbackDegradationState;
      if (!state || state.exhausted) {
        return false;
      }
      state.recoveryLevel = 4;
      state.exhausted = true;
      state.lastAction = "exhausted";
      state.lastActionAt = Date.now();
      this.recordPlaybackDegradationEvent("recovery-exhausted", {
        engine: String(PlayerController?.playbackEngine || "none"),
        hasPresentedPlaybackFrame: Boolean(this.hasPresentedPlaybackFrame),
        fallbackAttempts: Number(state.fallbackAttempts || 0)
      });
      console.warn("[Nuvio playback] degradation watchdog exhausted recovery ladder", {
        url: String(activeUrl || this.activePlaybackUrl || "")
          .split("?")[0]
          .slice(0, 160),
        engine: String(PlayerController?.playbackEngine || "none"),
        hasPresentedPlaybackFrame: Boolean(this.hasPresentedPlaybackFrame),
        fallbackAttempts: Number(state.fallbackAttempts || 0)
      });
      if (!this.hasPresentedPlaybackFrame && typeof this.showStartupError === "function") {
        const sourceCandidate = this.getStreamCandidateByUrl?.(activeUrl) || this.getCurrentStreamCandidate?.() || null;
        const message =
          typeof this.mediaErrorMessage === "function"
            ? this.mediaErrorMessage(4, "", sourceCandidate)
            : "Playback is not advancing and no alternative source worked.";
        try {
          this.markPlaybackSourceFailed?.(activeUrl || this.activePlaybackUrl, sourceCandidate);
          this.showStartupError(message, {
            mediaErrorCode: 4,
            streamCandidate: sourceCandidate,
            playbackUrl: activeUrl || this.activePlaybackUrl,
            reason: "degraded-playback-exhausted"
          });
        } catch (error) {
          console.warn("[Nuvio playback] failed to present degraded-playback error", error);
        }
      }
      return false;
    }
  };
}
