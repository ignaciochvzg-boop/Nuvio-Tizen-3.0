/* eslint-disable no-unused-vars */
import * as internals from "./playerController.js";

function readPlaybackBufferedRanges(video) {
  const ranges = [];
  try {
    const buffered = video?.buffered;
    const count = Number(buffered?.length || 0);
    for (let index = 0; index < count; index += 1) {
      const start = Number(buffered.start(index));
      const end = Number(buffered.end(index));
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
        ranges.push({ start, end });
      }
    }
  } catch (_) {
    // Buffered ranges are best-effort diagnostics only.
  }
  return ranges;
}

function readPlaybackBufferedAhead(ranges = [], currentTime = 0) {
  if (!Number.isFinite(currentTime)) {
    return 0;
  }
  for (let index = 0; index < ranges.length; index += 1) {
    const range = ranges[index];
    if (currentTime >= range.start - 0.25 && currentTime <= range.end + 0.25) {
      return Math.max(0, range.end - currentTime);
    }
  }
  return 0;
}

function formatPlaybackBufferedRanges(ranges = []) {
  if (!ranges.length) {
    return "none";
  }
  return ranges.map((range) => `${range.start.toFixed(3)}-${range.end.toFixed(3)}`).join(", ");
}

function readPerformanceMemorySnapshot() {
  try {
    const memory = globalThis.performance?.memory;
    if (!memory) {
      return null;
    }
    const pick = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
    return {
      usedJSHeapSize: pick(memory.usedJSHeapSize),
      totalJSHeapSize: pick(memory.totalJSHeapSize),
      jsHeapSizeLimit: pick(memory.jsHeapSizeLimit)
    };
  } catch (_) {
    return null;
  }
}

function summarizeHlsLevelsForSnapshot(levels) {
  if (!Array.isArray(levels) || !levels.length) {
    return [];
  }
  return levels.slice(0, 16).map((level, index) => ({
    index,
    bitrate: Number.isFinite(Number(level?.bitrate)) ? Number(level.bitrate) : null,
    width: Number.isFinite(Number(level?.width)) ? Number(level.width) : null,
    height: Number.isFinite(Number(level?.height)) ? Number(level.height) : null,
    name: String(level?.name || "").slice(0, 80) || null
  }));
}

function sanitizePlaybackUrlForDiagnostics(rawUrl) {
  const value = String(rawUrl || "").trim();
  if (!value) {
    return null;
  }
  try {
    const parsed = new URL(value);
    return {
      protocol: parsed.protocol,
      host: parsed.host.slice(0, 120),
      path: parsed.pathname.slice(0, 200)
    };
  } catch (_) {
    return { protocol: "", host: "", path: value.split("?")[0].slice(0, 200) };
  }
}

export function createPlayerControllerMethods11() {
  const { Platform, HLS_BUFFER_STALL_WARNING_DELAY_MS, TRANSIENT_HLS_BUFFER_ERROR_DETAILS } = internals;

  return {
    getAvPlayDiagnosticSnapshot() {
      if (!this.isUsingAvPlay()) {
        return null;
      }
      const state = this.getAvPlayState();
      const currentTimeMs = Number(this.avplayCurrentTimeMs || 0);
      const durationMs = Number(this.avplayDurationMs || 0);
      const bufferingStartedAt = Number(this.avplayBufferingStartedAt || 0);
      const bufferingProgress = this.avplayBufferingProgress;
      return {
        state: state || null,
        currentTimeMs: Number.isFinite(currentTimeMs) ? currentTimeMs : null,
        durationMs: Number.isFinite(durationMs) ? durationMs : null,
        buffering: Boolean(this.avplayBufferingStartedAt),
        bufferingProgress:
          bufferingProgress !== null && bufferingProgress !== undefined && Number.isFinite(Number(bufferingProgress))
            ? Math.max(0, Math.min(100, Number(bufferingProgress)))
            : null,
        bufferingDurationMs: bufferingStartedAt
          ? Math.max(0, Date.now() - bufferingStartedAt)
          : Number(this.avplayLastBufferingDurationMs || 0) || null,
        currentBandwidth: this.getAvPlayStreamingProperty("CURRENT_BANDWIDTH") || null,
        availableBitrate: this.getAvPlayStreamingProperty("AVAILABLE_BITRATE") || null,
        selectedAudioTrackIndex:
          Number.isFinite(Number(this.selectedAvPlayAudioTrackIndex)) && Number(this.selectedAvPlayAudioTrackIndex) >= 0
            ? Number(this.selectedAvPlayAudioTrackIndex)
            : null,
        audioTracks: this.getAvPlayTrackDiagnosticSummary(),
        currentStreams: this.getAvPlayCurrentStreamDiagnosticSummary()
      };
    },
    clearHlsBufferStallWarning() {
      if (this.hlsBufferStallWarningTimer) {
        clearTimeout(this.hlsBufferStallWarningTimer);
        this.hlsBufferStallWarningTimer = null;
      }
    },
    scheduleHlsBufferStallWarning(diagnostic) {
      const video = this.video;
      const hls = this.hlsInstance;
      if (!video || !hls || video.paused || video.ended) {
        return;
      }
      if (this.hlsBufferStallWarningTimer) {
        return;
      }

      const initialTime = Number(video.currentTime);
      const startedAt = Date.now();
      this.hlsBufferStallWarningTimer = setTimeout(() => {
        this.hlsBufferStallWarningTimer = null;
        const currentTime = Number(this.video?.currentTime);
        const hasAdvanced = Number.isFinite(currentTime) && Number.isFinite(initialTime) && currentTime > initialTime + 0.25;
        const samePlayback = this.hlsInstance === hls && this.video === video;
        const stillStalled = samePlayback && !video.paused && !video.ended && !hasAdvanced;
        const stallDurationMs = Math.max(0, Date.now() - startedAt);
        if (!stillStalled) {
          return;
        }
        console.warn("[Nuvio playback] hls.js error", {
          ...diagnostic,
          stallDurationMs,
          readyState: Number(video.readyState || 0),
          networkState: Number(video.networkState || 0),
          currentTime: Number.isFinite(currentTime) ? Number(currentTime.toFixed(3)) : null
        });
      }, HLS_BUFFER_STALL_WARNING_DELAY_MS);
    },
    captureHlsErrorDiagnostic(data = {}) {
      const video = this.video || null;
      const hls = this.hlsInstance || null;
      const bufferedRanges = readPlaybackBufferedRanges(video);
      const buffered = formatPlaybackBufferedRanges(bufferedRanges);
      const videoCurrentTime = Number(video?.currentTime);
      const bufferedAhead = readPlaybackBufferedAhead(bufferedRanges, Number.isFinite(videoCurrentTime) ? videoCurrentTime : 0);

      const fragment = data?.frag || null;
      const responseCode = Number(data?.response?.code || data?.networkDetails?.status || 0);
      const mediaErrorCode = Number(video?.error?.code || 0);
      const hlsCurrentLevel = Number(hls?.currentLevel);
      const hlsNextAutoLevel = Number(hls?.nextAutoLevel);
      const hlsAutoLevelCapping = Number(hls?.autoLevelCapping);
      const hlsBandwidthEstimate = Number(hls?.bandwidthEstimate);
      const hlsLatency = Number(hls?.latency);
      const hlsLiveSyncPosition = Number(hls?.liveSyncPosition);
      const hlsDiagnostics = this.hlsPlaybackDiagnostics || null;
      const hlsLevels = summarizeHlsLevelsForSnapshot(
        Array.isArray(hls?.levels) && hls.levels.length ? hls.levels : hlsDiagnostics?.levelsAtParse
      );
      const diagnostic = {
        fatal: Boolean(data?.fatal),
        type: this.sanitizePlaybackDiagnosticText(data?.type),
        details: this.sanitizePlaybackDiagnosticText(data?.details),
        reason: this.sanitizePlaybackDiagnosticText(data?.reason),
        error: this.sanitizePlaybackDiagnosticText(data?.error?.message || data?.error?.name),
        sourceBuffer: this.sanitizePlaybackDiagnosticText(data?.sourceBufferName || data?.parent || fragment?.type),
        responseCode: responseCode || null,
        level: Number.isFinite(Number(data?.level ?? fragment?.level)) ? Number(data?.level ?? fragment?.level) : null,
        currentLevel: Number.isFinite(hlsCurrentLevel) ? hlsCurrentLevel : null,
        nextAutoLevel: Number.isFinite(hlsNextAutoLevel) ? hlsNextAutoLevel : null,
        autoLevelCapping: Number.isFinite(hlsAutoLevelCapping) ? hlsAutoLevelCapping : null,
        levelCount: hlsLevels.length,
        levels: hlsLevels,
        bandwidthEstimate: Number.isFinite(hlsBandwidthEstimate) ? hlsBandwidthEstimate : null,
        latency: Number.isFinite(hlsLatency) ? Number(hlsLatency.toFixed(3)) : null,
        liveSyncPosition: Number.isFinite(hlsLiveSyncPosition) ? Number(hlsLiveSyncPosition.toFixed(3)) : null,
        fragmentSn: fragment?.sn == null ? null : this.sanitizePlaybackDiagnosticText(fragment.sn, 80),
        fragmentCc: Number.isFinite(Number(fragment?.cc)) ? Number(fragment.cc) : null,
        readyState: Number(video?.readyState || 0),
        networkState: Number(video?.networkState || 0),
        currentTime: Number.isFinite(videoCurrentTime) ? Number(videoCurrentTime.toFixed(3)) : null,
        buffered,
        bufferedRanges: bufferedRanges.map((range) => ({
          start: Number(range.start.toFixed(3)),
          end: Number(range.end.toFixed(3))
        })),
        bufferedAhead: Number(bufferedAhead.toFixed(3)),
        fragmentStats: hlsDiagnostics
          ? {
              fragLoading: Number(hlsDiagnostics.fragLoading || 0),
              fragLoaded: Number(hlsDiagnostics.fragLoaded || 0),
              fragBuffered: Number(hlsDiagnostics.fragBuffered || 0),
              fragLoadErrors: Number(hlsDiagnostics.fragLoadErrors || 0),
              lastFragLoadMs: hlsDiagnostics.lastFragLoadMs,
              lastFragFirstByteMs: hlsDiagnostics.lastFragFirstByteMs,
              lastFragBufferMs: hlsDiagnostics.lastFragBufferMs
            }
          : null,
        heap: readPerformanceMemorySnapshot(),
        mediaErrorCode: mediaErrorCode || null,
        mediaError: this.sanitizePlaybackDiagnosticText(video?.error?.message)
      };
      this.lastHlsErrorDiagnostic = diagnostic;
      const transientBufferError =
        !diagnostic.fatal && diagnostic.type === "mediaError" && TRANSIENT_HLS_BUFFER_ERROR_DETAILS.has(diagnostic.details);
      if (transientBufferError) {
        if (diagnostic.details === "bufferStalledError") {
          this.scheduleHlsBufferStallWarning(diagnostic);
        }
        return diagnostic;
      }
      this.clearHlsBufferStallWarning();
      console.warn("[Nuvio playback] hls.js error", diagnostic);
      return diagnostic;
    },
    getPlaybackDiagnosticsSnapshot() {
      const video = this.video || null;
      const hls = this.hlsInstance || null;
      const hlsDiagnostics = this.hlsPlaybackDiagnostics || null;
      const bufferedRanges = readPlaybackBufferedRanges(video);
      const videoCurrentTime = Number(video?.currentTime);
      const safeCurrentTime = Number.isFinite(videoCurrentTime) ? videoCurrentTime : 0;
      const bufferedAhead = readPlaybackBufferedAhead(bufferedRanges, safeCurrentTime);
      const hlsLevels = summarizeHlsLevelsForSnapshot(
        Array.isArray(hls?.levels) && hls.levels.length ? hls.levels : hlsDiagnostics?.levelsAtParse
      );
      const hlsAutoLevelCapping = Number(hls?.autoLevelCapping);
      const hlsLive = hls
        ? {
            currentLevel: Number.isFinite(Number(hls.currentLevel)) ? Number(hls.currentLevel) : null,
            nextAutoLevel: Number.isFinite(Number(hls.nextAutoLevel)) ? Number(hls.nextAutoLevel) : null,
            autoLevelCapping: Number.isFinite(hlsAutoLevelCapping) ? hlsAutoLevelCapping : null,
            bandwidthEstimate: Number.isFinite(Number(hls.bandwidthEstimate)) ? Number(hls.bandwidthEstimate) : null,
            latency: Number.isFinite(Number(hls.latency)) ? Number(Number(hls.latency).toFixed(3)) : null,
            liveSyncPosition: Number.isFinite(Number(hls.liveSyncPosition)) ? Number(Number(hls.liveSyncPosition).toFixed(3)) : null,
            levels: hlsLevels
          }
        : null;
      let hlsDiagnosticsCopy = null;
      if (hlsDiagnostics) {
        try {
          hlsDiagnosticsCopy = JSON.parse(JSON.stringify(hlsDiagnostics));
        } catch (_) {
          hlsDiagnosticsCopy = null;
        }
      }
      const avplay =
        typeof this.isUsingAvPlay === "function" && this.isUsingAvPlay() && typeof this.getAvPlayDiagnosticSnapshot === "function"
          ? this.getAvPlayDiagnosticSnapshot()
          : null;
      const error = video?.error
        ? {
            code: Number(video.error.code || 0),
            message: this.sanitizePlaybackDiagnosticText(video.error.message)
          }
        : null;
      return {
        at: Date.now(),
        engine: String(this.playbackEngine || "none"),
        url: sanitizePlaybackUrlForDiagnostics(this.currentPlaybackUrl || this.playbackUrl || video?.currentSrc || video?.src || ""),
        video: video
          ? {
              currentTime: Number(safeCurrentTime.toFixed(3)),
              duration: Number.isFinite(Number(video.duration)) ? Number(Number(video.duration).toFixed(3)) : null,
              readyState: Number(video.readyState || 0),
              networkState: Number(video.networkState || 0),
              paused: Boolean(video.paused),
              ended: Boolean(video.ended),
              playbackRate: Number.isFinite(Number(video.playbackRate)) ? Number(video.playbackRate) : null,
              width: Number(video.videoWidth || 0),
              height: Number(video.videoHeight || 0),
              buffered: formatPlaybackBufferedRanges(bufferedRanges),
              bufferedRanges: bufferedRanges.map((range) => ({
                start: Number(range.start.toFixed(3)),
                end: Number(range.end.toFixed(3))
              })),
              bufferedAhead: Number(bufferedAhead.toFixed(3)),
              error
            }
          : null,
        hls: {
          hasInstance: Boolean(hls),
          active: Boolean(hls) && hlsDiagnostics?.active !== false,
          live: hlsLive,
          diagnostics: hlsDiagnosticsCopy,
          levels: hlsLevels
        },
        lastHlsError: this.lastHlsErrorDiagnostic ? { ...this.lastHlsErrorDiagnostic } : null,
        avplay,
        heap: readPerformanceMemorySnapshot(),
        proxyStatsUrl: "http://127.0.0.1:29217/stats"
      };
    },
    getLastHlsErrorDetail() {
      const diagnostic = this.lastHlsErrorDiagnostic;
      if (!diagnostic) {
        return "";
      }
      const fields = [
        diagnostic.type,
        diagnostic.details,
        diagnostic.reason,
        diagnostic.error,
        diagnostic.sourceBuffer ? `buffer=${diagnostic.sourceBuffer}` : "",
        diagnostic.responseCode ? `HTTP ${diagnostic.responseCode}` : "",
        diagnostic.level == null ? "" : `level=${diagnostic.level}`,
        diagnostic.currentLevel == null ? "" : `currentLevel=${diagnostic.currentLevel}`,
        diagnostic.nextAutoLevel == null ? "" : `nextAutoLevel=${diagnostic.nextAutoLevel}`,
        diagnostic.bandwidthEstimate == null ? "" : `bandwidth=${diagnostic.bandwidthEstimate}`,
        diagnostic.latency == null ? "" : `latency=${diagnostic.latency}`,
        diagnostic.fragmentSn == null ? "" : `sn=${diagnostic.fragmentSn}`,
        diagnostic.fragmentCc == null ? "" : `cc=${diagnostic.fragmentCc}`,
        `fatal=${diagnostic.fatal}`,
        `readyState=${diagnostic.readyState}`,
        `networkState=${diagnostic.networkState}`,
        diagnostic.currentTime == null ? "" : `time=${diagnostic.currentTime}`,
        `buffered=${diagnostic.buffered}`,
        diagnostic.mediaErrorCode ? `mediaCode=${diagnostic.mediaErrorCode}` : "",
        diagnostic.mediaError
      ].filter(Boolean);
      return fields.join("; ");
    },
    getLastHlsErrorDiagnostic() {
      return this.lastHlsErrorDiagnostic ? { ...this.lastHlsErrorDiagnostic } : null;
    },
    forceAvPlayFallbackForCurrentSource(reason = "fallback") {
      const url = String(this.currentPlaybackUrl || this.video?.currentSrc || this.video?.src || "").trim();
      if (!url || this.avplayFallbackAttempts.has(url) || !this.canUseAvPlay()) {
        return false;
      }

      this.avplayFallbackAttempts.add(url);
      console.warn("Forcing AVPlay fallback:", { reason, url });
      this.play(url, {
        itemId: this.currentItemId,
        itemType: this.currentItemType || "movie",
        imdbId: this.currentImdbId,
        tmdbId: this.currentTmdbId,
        traktId: this.currentTraktId,
        videoId: this.currentVideoId,
        season: this.currentSeason,
        episode: this.currentEpisode,
        requestHeaders: { ...(this.currentPlaybackHeaders || {}) },
        mediaSourceType: this.currentPlaybackMediaSourceType || null,
        forceEngine: this.getPlatformAvplayEngineName()
      });
      return true;
    },
    getAttemptedPlaybackEngines(url = this.currentPlaybackUrl) {
      const normalizedUrl = String(url || "").trim();
      if (!normalizedUrl) {
        return new Set();
      }
      return new Set(this.playbackEngineAttempts.get(normalizedUrl) || []);
    },
    rememberPlaybackEngineAttempt(url, engineName, { reset = false } = {}) {
      const normalizedUrl = String(url || "").trim();
      const normalizedEngine = String(engineName || "").trim();
      if (!normalizedUrl || !normalizedEngine) {
        return;
      }
      const nextSet = reset ? new Set() : new Set(this.playbackEngineAttempts.get(normalizedUrl) || []);
      nextSet.add(normalizedEngine);
      this.playbackEngineAttempts.set(normalizedUrl, nextSet);
    },
    clearPlaybackEngineAttempts(url = null) {
      const normalizedUrl = String(url || "").trim();
      if (!normalizedUrl) {
        this.playbackEngineAttempts.clear();
        return;
      }
      this.playbackEngineAttempts.delete(normalizedUrl);
    },
    isLivePlaybackItemType(itemType = this.currentItemType) {
      const normalized = String(itemType || "")
        .trim()
        .toLowerCase();
      const hasEpisodeIdentity =
        this.currentSeason != null &&
        this.currentEpisode != null &&
        Number.isFinite(Number(this.currentSeason)) &&
        Number.isFinite(Number(this.currentEpisode));
      return (
        normalized === "channel" ||
        normalized === "live" ||
        normalized === "tvchannel" ||
        normalized === "stream" ||
        (normalized === "tv" && !hasEpisodeIdentity)
      );
    },
    isTizenHlsSource(url, sourceType = null) {
      const normalizedSourceType = String(sourceType || this.guessMediaMimeType(url) || "").trim();
      return Platform.isTizen() && this.isLikelyHlsMimeType(normalizedSourceType);
    }
  };
}
