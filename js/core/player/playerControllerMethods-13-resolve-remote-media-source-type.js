import { createStreamRedirectReporter } from "./streamRedirect.js";
import { applyAdaptiveRequestHeaders } from "./adaptiveRequestHeaders.js";
import { createClearKeyPlaylistLoader } from "./clearKeyEme.js";
import { createExpiringHlsLoader } from "./expiringHls.js";
import { createDelayedAudioStreamController } from "./hlsAudioDelay.js";
import { stripAudioAdaptationSets } from "./dashVideoOnlyManifest.js";
import { TizenCapabilities } from "../../platform/tizen/tizenCapabilities.js";
/* eslint-disable no-unused-vars */
import * as internals from "./playerController.js";

// Tizen 3.0 (Chromium 47) decodes 1080p H.264 softly and has little memory for
// a 50 s HLS forward buffer, so long sessions degrade until playback crawls.
// Lean mode bounds the buffer and caps ABR at 720p. Explicit opt-out:
// globalThis.__NUVIO_TIZEN3_LEAN_HLS__ === false. Other platforms keep the
// upstream values.
const TIZEN3_LEAN_HLS_MAX_BUFFER_SECONDS = 30;
const TIZEN3_LEAN_HLS_MAX_LEVEL_HEIGHT = 720;
const TIZEN3_LEAN_HLS_MAX_LEVEL_BITRATE = 3000000;

function readTizenMajorYear(Platform) {
  try {
    const explicit = String(globalThis.__NUVIO_TIZEN_VERSION__ || "").trim();
    if (explicit) {
      return Number(explicit.split(".")[0]) || 0;
    }
  } catch (_) {
    // Fall through to capabilities/UA detection.
  }
  try {
    const capabilities = TizenCapabilities.get();
    if (capabilities?.tizenVersionKnown) {
      return Number(capabilities.tizenMajorVersion || 0);
    }
  } catch (_) {
    // Test stubs may not wire TizenCapabilities.
  }
  try {
    const match = String(globalThis.navigator?.userAgent || "").match(/Tizen[\s/]([0-9]+)/i);
    return match ? Number(match[1]) || 0 : 0;
  } catch (_) {
    return 0;
  }
}

function isTizen3LeanHlsEnabled(Platform) {
  if (globalThis.__NUVIO_TIZEN3_LEAN_HLS__ === false) {
    return false;
  }
  try {
    if (!Platform?.isTizen?.()) {
      return false;
    }
  } catch (_) {
    return false;
  }
  return readTizenMajorYear(Platform) === 3;
}

function summarizeHlsLevelsForDiagnostics(levels) {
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

function resolveTizen3LeanLevelCap(levels) {
  if (!Array.isArray(levels) || !levels.length) {
    return -1;
  }
  let bestEligibleHeightIndex = -1;
  let minKnownHeight = Infinity;
  let minKnownHeightIndex = -1;
  let bestEligibleBitrateIndex = -1;
  let minBitrate = Infinity;
  let minBitrateIndex = -1;
  for (let index = 0; index < levels.length; index += 1) {
    const level = levels[index] || {};
    const height = Number(level.height);
    const bitrate = Number(level.bitrate);
    if (Number.isFinite(height) && height > 0) {
      if (height <= TIZEN3_LEAN_HLS_MAX_LEVEL_HEIGHT && index > bestEligibleHeightIndex) {
        bestEligibleHeightIndex = index;
      }
      if (height < minKnownHeight) {
        minKnownHeight = height;
        minKnownHeightIndex = index;
      }
    }
    if (Number.isFinite(bitrate) && bitrate > 0) {
      if (bitrate <= TIZEN3_LEAN_HLS_MAX_LEVEL_BITRATE && index > bestEligibleBitrateIndex) {
        bestEligibleBitrateIndex = index;
      }
      if (bitrate < minBitrate) {
        minBitrate = bitrate;
        minBitrateIndex = index;
      }
    }
  }
  if (bestEligibleHeightIndex >= 0) return bestEligibleHeightIndex;
  if (minKnownHeightIndex >= 0) return minKnownHeightIndex;
  if (bestEligibleBitrateIndex >= 0) return bestEligibleBitrateIndex;
  if (minBitrateIndex >= 0) return minBitrateIndex;
  return -1;
}

const HLS_MAX_NETWORK_RECOVERY_ATTEMPTS = 2;
const HLS_NETWORK_RECOVERY_DELAY_MS = 1500;
// Samsung reports an audio track it cannot decode as a SourceBuffer error (for
// example MP3 in HLS) and hls.js keeps resetting the pipeline without a fatal
// event, so the engine ladder below never runs (#1614). The reset sequence
// differs between hls.js releases, so count every media error until playback
// presents its first frame instead of matching one specific detail.
const HLS_MAX_STARTUP_MEDIA_FAILURES = 3;
const HLS_MAX_FRAGMENTS_WITHOUT_VIDEO = 2;
// Android's player gives each socket read 15s (PlayerPlaybackNetworking.kt:64-65).
// hls.js aborts a fragment after 10s without its first byte and starts over,
// which on a slow proxy throws away requests that were about to arrive.
const HLS_FIRST_BYTE_TIMEOUT_MS = 15000;
// The extractor that resolves a provider URL can take 20s on its own, which is
// exactly the hls.js default total time for the manifest request.
const HLS_MANIFEST_MAX_LOAD_MS = 60000;

// Tizen 3.0 declared headers that AVPlay or browser XHR cannot set (Referer,
// Origin, Authorization, custom headers) travel in the local playback headers
// service query string. Requests hls.js makes to that loopback service must not
// add those headers again: Referer/Origin are forbidden in XHR and would only
// trigger a CORS preflight or a 403 from the browser.
function isLocalPlaybackHeadersProxyUrl(value = "") {
  try {
    const parsed = new URL(String(value || "").trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) {
      return false;
    }
    return parsed.pathname === "/stream-proxy" || parsed.pathname === "/fetch";
  } catch (_) {
    return false;
  }
}

export function createPlayerControllerMethods13() {
  const {
    Platform,
    hlsJsEngine,
    dashJsEngine,
    isTerminalHlsHttpStatus,
    WEBOS_LIVE_INITIAL_MANIFEST_SIZE,
    HLS_MAX_BUFFER_SECONDS,
    HLS_BACK_BUFFER_SECONDS,
    TRANSIENT_HLS_BUFFER_ERROR_DETAILS
  } = internals;

  return {
    async resolveRemoteMediaSourceType(url, sourceType = null, requestHeaders = {}, itemType = null) {
      const normalizedSourceType =
        this.resolveRuntimeSourceType(sourceType) || this.resolveRuntimeSourceType(this.guessMediaMimeType(url)) || null;
      if (
        !Platform.isWebOS() ||
        !this.isLivePlaybackItemType(itemType || this.currentItemType) ||
        !this.isRemoteDirectHttpSource(url) ||
        !this.isLikelyHlsMimeType(normalizedSourceType)
      ) {
        return normalizedSourceType;
      }

      const responseSourceType = await this.probeRemoteMediaSourceType(url, requestHeaders);
      return responseSourceType || normalizedSourceType;
    },
    buildHlsConfig(requestHeaders = {}) {
      const forwardedHeaders = this.headersForHls ? this.headersForHls(requestHeaders) : this.normalizePlaybackHeaders(requestHeaders);
      const isWebOs = Platform.isWebOS();
      const tizen3LeanHls = isTizen3LeanHlsEnabled(Platform);
      const maxBufferSeconds = tizen3LeanHls ? TIZEN3_LEAN_HLS_MAX_BUFFER_SECONDS : HLS_MAX_BUFFER_SECONDS;
      const isLivePlayback = this.isLivePlaybackItemType();
      const Hls = hlsJsEngine.getConstructor();
      const clearKeyLoader = this.currentClearKeys && Hls ? createClearKeyPlaylistLoader(Hls) : null;
      const expiringLoader =
        this.expiringHlsSession && Hls
          ? createExpiringHlsLoader(clearKeyLoader || Hls.DefaultConfig.loader, this.expiringHlsSession)
          : null;
      const delayedAudioController = this.currentStreamAudioDelay
        ? createDelayedAudioStreamController(Hls, this.currentStreamAudioDelay)
        : null;
      return {
        autoStartLoad: false,
        enableWorker: !isWebOs,
        lowLatencyMode: false,
        initialLiveManifestSize: isWebOs && isLivePlayback ? WEBOS_LIVE_INITIAL_MANIFEST_SIZE : 1,
        backBufferLength: HLS_BACK_BUFFER_SECONDS,
        maxBufferLength: maxBufferSeconds,
        maxMaxBufferLength: maxBufferSeconds,
        maxBufferHole: 0.5,
        startFragPrefetch: true,
        // Some live proxies sign the segment path again on every playlist refresh.
        // hls.js treats the changed path as a sequence mismatch and fails the
        // channel; Android matches segments by media sequence only (#2340).
        ignorePlaylistParsingErrors: true,
        // Android PlayerLoadErrorHandlingPolicy (DefaultLoadErrorHandlingPolicy(6)) keeps
        // retrying playlist 5xx for ~15s while buffered media plays. hls.js shares one
        // playlist error counter across video and audio playlists, hence 12 retries.
        playlistLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: HLS_FIRST_BYTE_TIMEOUT_MS,
            maxLoadTimeMs: 20000,
            timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
            errorRetry: { maxNumRetry: 12, retryDelayMs: 1000, maxRetryDelayMs: 5000 }
          }
        },
        manifestLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: HLS_MANIFEST_MAX_LOAD_MS,
            maxLoadTimeMs: HLS_MANIFEST_MAX_LOAD_MS,
            timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
            errorRetry: { maxNumRetry: 1, retryDelayMs: 1000, maxRetryDelayMs: 8000 }
          }
        },
        fragLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: HLS_FIRST_BYTE_TIMEOUT_MS,
            maxLoadTimeMs: 120000,
            timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 },
            errorRetry: { maxNumRetry: 6, retryDelayMs: 1000, maxRetryDelayMs: 8000 }
          }
        },
        keyLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: HLS_FIRST_BYTE_TIMEOUT_MS,
            maxLoadTimeMs: 20000,
            timeoutRetry: { maxNumRetry: 1, retryDelayMs: 1000, maxRetryDelayMs: 20000, backoff: "linear" },
            errorRetry: { maxNumRetry: 8, retryDelayMs: 1000, maxRetryDelayMs: 20000, backoff: "linear" }
          }
        },
        // normalizePlaybackHeaders() filters out Referer/Origin/User-Agent/
        // Cookie/Range/Sec-*; never try to set them from xhrSetup. Local
        // playback headers service URLs already carry the declared headers in
        // their query string.
        xhrSetup: (xhr, url) => {
          // An inline playlist has no server to send headers to.
          if (/^data:/i.test(url)) return;
          if (isLocalPlaybackHeadersProxyUrl(url)) {
            return;
          }
          Object.entries(forwardedHeaders).forEach(([headerName, headerValue]) => {
            try {
              xhr.setRequestHeader(headerName, headerValue);
            } catch (_) {
              // Ignore forbidden/unsupported browser headers.
            }
          });
        },
        fetchSetup: (context, initParams = {}) => {
          const headers = new Headers(initParams.headers || {});
          if (!isLocalPlaybackHeadersProxyUrl(context?.url)) {
            Object.entries(forwardedHeaders).forEach(([headerName, headerValue]) => {
              try {
                headers.set(headerName, headerValue);
              } catch (_) {
                // Ignore forbidden/unsupported browser headers.
              }
            });
          }
          return new Request(context.url, {
            ...initParams,
            headers
          });
        },
        // The ClearKey pairs are already in the CDM: skip the key tag hls.js
        // would otherwise download (see createClearKeyPlaylistLoader).
        ...(expiringLoader || clearKeyLoader ? { loader: expiringLoader || clearKeyLoader } : {}),
        ...(delayedAudioController ? { audioStreamController: delayedAudioController } : {})
      };
    },
    playWithHlsJs(url, requestHeaders = {}, playToken = null) {
      if (!this.video || !this.canUseHlsJs()) {
        return false;
      }
      if (!this.isPlaybackRequestActive(playToken, url)) {
        return false;
      }

      const Hls = hlsJsEngine.getConstructor();
      if (!Hls) {
        return false;
      }
      this.teardownHlsInstance();
      this.teardownDashInstance();
      const tizen3LeanHls = isTizen3LeanHlsEnabled(Platform);
      const hls = hlsJsEngine.create(this.buildHlsConfig(requestHeaders));
      if (!hls) {
        return false;
      }
      this.hlsInstance = hls;
      this.playbackEngine = "hls.js";
      let networkRecoveryAttempts = 0;
      let mediaRecoveryAttempts = 0;
      let startupMediaFailures = 0;
      const hlsDiagnostics = {
        active: true,
        createdAt: Date.now(),
        urlHost: "",
        urlPath: "",
        leanMode: tizen3LeanHls,
        leanMaxBufferSeconds: tizen3LeanHls ? TIZEN3_LEAN_HLS_MAX_BUFFER_SECONDS : null,
        fragLoading: 0,
        fragLoaded: 0,
        fragBuffered: 0,
        fragLoadErrors: 0,
        lastFragLoadError: null,
        lastFragLoading: null,
        lastFragLoaded: null,
        lastFragBuffered: null,
        lastFragLoadMs: null,
        lastFragFirstByteMs: null,
        lastFragBufferMs: null,
        fragLoadSamples: 0,
        totalFragLoadMs: 0,
        fragBufferSamples: 0,
        totalFragBufferMs: 0,
        manifestParsedAt: null,
        levelCapApplied: null,
        levelCapAttempted: false,
        levelCapSkipped: false,
        leanMaxLevelHeight: tizen3LeanHls ? TIZEN3_LEAN_HLS_MAX_LEVEL_HEIGHT : null,
        leanMaxLevelBitrate: tizen3LeanHls ? TIZEN3_LEAN_HLS_MAX_LEVEL_BITRATE : null,
        levelsAtParse: []
      };
      try {
        const parsedSourceUrl = new URL(String(url || ""));
        hlsDiagnostics.urlHost = parsedSourceUrl.host;
        hlsDiagnostics.urlPath = parsedSourceUrl.pathname.slice(0, 160);
      } catch (_) {
        // Keep diagnostics URL fields empty when the URL is not absolute.
      }
      this.hlsPlaybackDiagnostics = hlsDiagnostics;
      let expectsVideo = false;
      let videoBuffered = false;
      let fragmentsWithoutVideo = 0;

      const emitFatalHlsNetworkError = (data = {}, responseCode = 0) => {
        this.lastPlaybackErrorCode = 2;
        this.teardownHlsInstance();
        this.emitVideoEvent("error", {
          playbackEngine: "hls.js",
          mediaErrorCode: 2,
          hlsErrorType: String(data.type || ""),
          hlsErrorDetails: String(data.details || ""),
          hlsResponseCode: Number(responseCode) || null
        });
      };

      const emitFatalHlsMediaError = (data = {}) => {
        this.lastPlaybackErrorCode = 3;
        this.teardownHlsInstance();
        this.emitVideoEvent("error", {
          playbackEngine: "hls.js",
          mediaErrorCode: 3,
          hlsErrorType: String(data.type || ""),
          hlsErrorDetails: String(data.details || "")
        });
      };

      // Android fails a start that never reaches the first frame; do the same
      // instead of waiting for a pipeline that keeps erroring.
      const hasPresentedPlayback = () => {
        const video = this.video;
        if (!video) {
          return false;
        }
        return Number(video.currentTime || 0) > 0 || Number(video.readyState || 0) >= 3;
      };

      hls.on(Hls.Events.ERROR, (_, data = {}) => {
        if (!this.isPlaybackRequestActive(playToken, url)) {
          return;
        }
        if (hlsDiagnostics.active) {
          const errorDetail = String(data?.details || "");
          const isFragError = /frag/i.test(errorDetail) || Boolean(data?.frag);
          if (isFragError) {
            hlsDiagnostics.fragLoadErrors += 1;
            hlsDiagnostics.lastFragLoadError = {
              at: Date.now(),
              details: errorDetail.slice(0, 120),
              type: String(data?.type || "").slice(0, 60),
              fatal: Boolean(data?.fatal),
              sn: data?.frag?.sn == null ? null : String(data.frag.sn).slice(0, 80),
              level: Number.isFinite(Number(data?.frag?.level)) ? Number(data.frag.level) : null,
              responseCode: Number(data?.response?.code || data?.networkDetails?.status || 0) || null
            };
          }
        }
        this.captureHlsErrorDiagnostic(data);
        const responseCode = Number(data?.response?.code || data?.networkDetails?.status || 0);
        if (!data?.fatal) {
          // hls.js keeps retrying a 416 fragment for about a minute before
          // declaring it fatal, which is past the startup watchdog. The player
          // already recovers a 416 by replaying the source from the start (and,
          // on CNCVerse's legacy route, through the current bridge path), so
          // surface it at the first response instead of waiting for the retry
          // ladder to expire.
          if (responseCode === 416 && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            emitFatalHlsNetworkError(data, responseCode);
            return;
          }
          // A pipeline that keeps failing before playback presents its first
          // frame cannot decode the stream on this TV. hls.js retries it without
          // ever going fatal, which leaves the player frozen on the loading
          // screen; surface it so the engine ladder (AVPlay on Tizen) runs.
          if (
            data.type === Hls.ErrorTypes.MEDIA_ERROR &&
            !TRANSIENT_HLS_BUFFER_ERROR_DETAILS.has(String(data.details || "")) &&
            !hasPresentedPlayback()
          ) {
            startupMediaFailures += 1;
            if (startupMediaFailures >= HLS_MAX_STARTUP_MEDIA_FAILURES) {
              emitFatalHlsMediaError(data);
              return;
            }
          }
          return;
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          // Keep terminal playlist HTTP statuses aligned with Android TV; a 404
          // points to a missing bridge-generated playlist, not a recoverable load.
          if (responseCode === 416 || isTerminalHlsHttpStatus(responseCode)) {
            emitFatalHlsNetworkError(data, responseCode);
            return;
          }
          // Android attemptAutoRetry: two retries 1.5s apart before surfacing the error.
          if (networkRecoveryAttempts >= HLS_MAX_NETWORK_RECOVERY_ATTEMPTS) {
            emitFatalHlsNetworkError(data, responseCode);
            return;
          }
          networkRecoveryAttempts += 1;
          setTimeout(() => {
            if (this.hlsInstance !== hls || !this.isPlaybackRequestActive(playToken, url)) return;
            try {
              hls.stopLoad();
              hls.startLoad();
            } catch (_) {
              emitFatalHlsNetworkError(data, responseCode);
            }
          }, HLS_NETWORK_RECOVERY_DELAY_MS);
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          if (mediaRecoveryAttempts >= 1) {
            emitFatalHlsMediaError(data);
            return;
          }
          try {
            mediaRecoveryAttempts += 1;
            hls.recoverMediaError();
            return;
          } catch (_) {
            // Fall through and destroy on unrecoverable media errors.
          }
        }
        this.lastPlaybackErrorCode = 4;
        this.teardownHlsInstance();
        this.emitVideoEvent("error", {
          playbackEngine: "hls.js",
          mediaErrorCode: 4,
          hlsErrorType: String(data.type || ""),
          hlsErrorDetails: String(data.details || "")
        });
      });

      // Android resets its retry budget once playback progresses again.
      if (Hls.Events.FRAG_BUFFERED) {
        hls.on(Hls.Events.FRAG_BUFFERED, (_, data = {}) => {
          networkRecoveryAttempts = 0;
          startupMediaFailures = 0;
          // Some TVs accept the video of a stream without an error and buffer none
          // of it. Waiting for the startup watchdog only delays the next engine.
          if (data.frag?.type === "main" && expectsVideo && !videoBuffered) {
            fragmentsWithoutVideo += 1;
            if (fragmentsWithoutVideo >= HLS_MAX_FRAGMENTS_WITHOUT_VIDEO && this.isPlaybackRequestActive(playToken, url)) {
              console.warn("HLS video is not being buffered; leaving hls.js", { fragments: fragmentsWithoutVideo });
              emitFatalHlsMediaError({ type: Hls.ErrorTypes.MEDIA_ERROR, details: "videoNotBuffered" });
              return;
            }
          }
          if (!hlsDiagnostics.active) {
            return;
          }
          hlsDiagnostics.fragBuffered += 1;
          const frag = data?.frag || null;
          const bufferingStats = frag?.stats?.buffering || {};
          const bufferMs =
            Number.isFinite(Number(bufferingStats.end)) &&
            Number(bufferingStats.end) > 0 &&
            Number.isFinite(Number(bufferingStats.start)) &&
            Number(bufferingStats.start) >= 0 &&
            Number(bufferingStats.end) >= Number(bufferingStats.start)
              ? Math.round(Number(bufferingStats.end) - Number(bufferingStats.start))
              : null;
          if (bufferMs != null) {
            hlsDiagnostics.lastFragBufferMs = bufferMs;
            hlsDiagnostics.fragBufferSamples += 1;
            hlsDiagnostics.totalFragBufferMs += bufferMs;
          }
          hlsDiagnostics.lastFragBuffered = {
            at: Date.now(),
            sn: frag?.sn == null ? null : String(frag.sn).slice(0, 80),
            level: Number.isFinite(Number(frag?.level)) ? Number(frag.level) : null,
            cc: Number.isFinite(Number(frag?.cc)) ? Number(frag.cc) : null,
            bufferMs
          };
        });
      }

      if (Hls.Events.FRAG_LOADING) {
        hls.on(Hls.Events.FRAG_LOADING, (_, data = {}) => {
          if (!hlsDiagnostics.active) {
            return;
          }
          hlsDiagnostics.fragLoading += 1;
          const frag = data?.frag || null;
          hlsDiagnostics.lastFragLoading = {
            at: Date.now(),
            sn: frag?.sn == null ? null : String(frag.sn).slice(0, 80),
            level: Number.isFinite(Number(frag?.level)) ? Number(frag.level) : null,
            cc: Number.isFinite(Number(frag?.cc)) ? Number(frag.cc) : null,
            targetBufferTime: Number.isFinite(Number(data?.targetBufferTime)) ? Number(Number(data.targetBufferTime).toFixed(3)) : null
          };
        });
      }

      if (Hls.Events.FRAG_LOADED) {
        hls.on(Hls.Events.FRAG_LOADED, (_, data = {}) => {
          if (!hlsDiagnostics.active) {
            return;
          }
          hlsDiagnostics.fragLoaded += 1;
          const frag = data?.frag || null;
          const loadingStats = frag?.stats?.loading || {};
          const start = Number(loadingStats.start);
          const first = Number(loadingStats.first);
          const end = Number(loadingStats.end);
          const firstByteMs = Number.isFinite(first) && Number.isFinite(start) && first >= start ? Math.round(first - start) : null;
          const loadMs = Number.isFinite(end) && Number.isFinite(start) && end >= start ? Math.round(end - start) : null;
          if (loadMs != null) {
            hlsDiagnostics.lastFragLoadMs = loadMs;
            hlsDiagnostics.fragLoadSamples += 1;
            hlsDiagnostics.totalFragLoadMs += loadMs;
          }
          if (firstByteMs != null) {
            hlsDiagnostics.lastFragFirstByteMs = firstByteMs;
          }
          hlsDiagnostics.lastFragLoaded = {
            at: Date.now(),
            sn: frag?.sn == null ? null : String(frag.sn).slice(0, 80),
            level: Number.isFinite(Number(frag?.level)) ? Number(frag.level) : null,
            cc: Number.isFinite(Number(frag?.cc)) ? Number(frag.cc) : null,
            loadMs,
            firstByteMs,
            loadedBytes: Number.isFinite(Number(data?.payload?.byteLength)) ? Number(data.payload.byteLength) : null,
            loaded: Number.isFinite(Number(frag?.stats?.loaded)) ? Number(frag.stats.loaded) : null,
            total: Number.isFinite(Number(frag?.stats?.total)) ? Number(frag.stats.total) : null
          };
        });
      }
      hls.on(Hls.Events.BUFFER_CODECS, (_, data = {}) => {
        expectsVideo = expectsVideo || Boolean(data.video);
      });
      hls.on(Hls.Events.BUFFER_APPENDED, (_, data = {}) => {
        videoBuffered = videoBuffered || Number(data.timeRanges?.video?.length || 0) > 0;
      });

      hls.on(Hls.Events.MEDIA_ATTACHED, () => {
        if (!this.isPlaybackRequestActive(playToken, url)) {
          return;
        }
        try {
          hls.loadSource(url);
        } catch (error) {
          console.warn("HLS source attach failed", error);
          this.lastPlaybackErrorCode = 4;
          this.emitVideoEvent("error", {
            playbackEngine: "hls.js",
            mediaErrorCode: 4,
            hlsErrorType: "attach",
            hlsErrorDetails: String(error?.message || error || "")
          });
        }
      });

      const reportRedirect = createStreamRedirectReporter(this, url, playToken);
      hls.on(Hls.Events.MANIFEST_LOADED, (_, data = {}) => {
        reportRedirect(data.networkDetails?.responseURL || data.networkDetails?.url);
      });

      hls.on(Hls.Events.MANIFEST_PARSED, (_, data = {}) => {
        if (!this.isPlaybackRequestActive(playToken, url)) {
          return;
        }
        // Android's HlsMediaSource delegates the initial rendition to adaptive
        // track selection. Keep the same contract here instead of forcing the
        // highest level before hls.js has a bandwidth sample; that first request
        // can drain the short webOS buffer and make the media element stall.
        try {
          hls.startLevel = -1;
        } catch (_) {
          // Ignore unsupported hls.js builds.
        }
        const parsedLevels = Array.isArray(hls.levels) && hls.levels.length ? hls.levels : data?.levels;
        hlsDiagnostics.manifestParsedAt = Date.now();
        hlsDiagnostics.levelsAtParse = summarizeHlsLevelsForDiagnostics(parsedLevels);
        if (hlsDiagnostics.active) {
          hlsDiagnostics.levelCapAttempted = true;
          const levelCap = tizen3LeanHls ? resolveTizen3LeanLevelCap(parsedLevels) : -1;
          if (levelCap >= 0) {
            try {
              hls.autoLevelCapping = levelCap;
              hlsDiagnostics.levelCapApplied = levelCap;
            } catch (_) {
              hlsDiagnostics.levelCapSkipped = true;
            }
          } else if (tizen3LeanHls) {
            // Unknown heights and bitrates: skip the cap instead of forcing level 0.
            hlsDiagnostics.levelCapSkipped = true;
          }
        }
        if (this.clearKeyAudioDisabled) {
          try {
            hls.audioTrack = -1;
          } catch (_) {
            // Ignore hls.js builds without audio-track selection.
          }
        }
        try {
          hls.startLoad();
        } catch (_) {
          // hls.js may already be loading on older builds.
        }
        this.applyStartupAudioGateToVideo();
        const playPromise = this.video.play();
        this.handleNativePlayStartedUnderStartupGate(playPromise);
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch((error) => {
            if (this.isExpectedPlayInterruption(error)) {
              return;
            }
            console.warn("HLS playback start rejected", error);
          });
        }
      });

      [
        Hls.Events.AUDIO_TRACKS_UPDATED,
        Hls.Events.AUDIO_TRACK_SWITCHED,
        Hls.Events.AUDIO_TRACK_LOADED,
        Hls.Events.SUBTITLE_TRACKS_UPDATED,
        Hls.Events.SUBTITLE_TRACK_SWITCH,
        Hls.Events.SUBTITLE_TRACK_LOADED
      ]
        .filter(Boolean)
        .forEach((eventName) => {
          hls.on(eventName, () => {
            if (!this.isPlaybackRequestActive(playToken, url)) {
              return;
            }
            this.emitVideoEvent("hlstrackschanged", { playbackEngine: "hls.js" });
          });
        });

      this.video.removeAttribute("src");
      hls.attachMedia(this.video);
      return true;
    },
    playWithDashJs(url, playToken = null, requestHeaders = this.currentPlaybackHeaders || {}) {
      if (!this.video || !this.canUseDashJs()) {
        return false;
      }
      if (!this.isPlaybackRequestActive(playToken, url)) {
        return false;
      }

      this.teardownDashInstance();
      this.teardownHlsInstance();

      let player = null;
      try {
        player = dashJsEngine.createPlayer();
        if (!player) {
          return false;
        }
        const isWebOs = Platform.isWebOS();
        player.updateSettings?.({
          streaming: {
            buffer: {
              fastSwitchEnabled: !isWebOs,
              bufferToKeep: isWebOs ? 8 : 20,
              bufferPruningInterval: isWebOs ? 10 : 20,
              bufferTimeDefault: isWebOs ? 8 : 12
            },
            scheduling: {
              scheduleWhilePaused: false
            },
            ...(this.currentClearKeys
              ? {
                  // Our ClearKey CDM decrypts the samples; dash.js must not react
                  // to the media's `encrypted` event with a key system of its own.
                  protection: { ignoreEmeEncryptedEvent: true }
                }
              : {}),
            liveCatchup: {
              enabled: false
            }
          }
        });
        const forwardedHeaders = this.headersForHls ? this.headersForHls(requestHeaders) : this.normalizePlaybackHeaders(requestHeaders);
        if (Object.keys(forwardedHeaders).length || String(url).includes("/proxy/")) {
          player.addRequestInterceptor((request) => applyAdaptiveRequestHeaders(request, forwardedHeaders, url));
        }
        const reportRedirect = createStreamRedirectReporter(this, url, playToken);
        if (this.currentClearKeys) {
          // The MPD advertises Widevine/PlayReady for the same CENC samples. Our
          // ClearKey CDM decrypts them; without this dash.js would create a
          // session for that key system and request its license (on LG an
          // invalid endpoint that times out). Treat the stream as plain MSE.
          player.addResponseInterceptor((response) => {
            if (typeof response?.data === "string" && response.data.includes("<MPD")) {
              response.data = response.data.replace(/<ContentProtection\b[^>]*\/>|<ContentProtection\b[\s\S]*?<\/ContentProtection>/g, "");
              if (this.clearKeyAudioDisabled) {
                response.data = stripAudioAdaptationSets(response.data);
              }
            }
            return Promise.resolve(response);
          });
        }
        player.addResponseInterceptor((response) => {
          if (response.request?.url === url && response.status >= 200 && response.status < 300) {
            reportRedirect(response.url);
          }
          return Promise.resolve(response);
        });
        player.initialize(this.video, url, true);
        const dashEvents = dashJsEngine.getEvents();
        const emitTracksChanged = () => {
          if (!this.isPlaybackRequestActive(playToken, url)) {
            return;
          }
          this.emitVideoEvent("dashtrackschanged", { playbackEngine: "dash.js" });
        };
        const emitDashError = (event = {}) => {
          if (!this.isPlaybackRequestActive(playToken, url)) {
            return;
          }
          const errorText = String(event?.error?.message || event?.event?.message || event?.message || "").toLowerCase();
          let mediaErrorCode = 4;
          if (errorText.includes("network") || errorText.includes("download") || errorText.includes("manifest")) {
            mediaErrorCode = 2;
          } else if (errorText.includes("decode") || errorText.includes("mediasource") || errorText.includes("append")) {
            mediaErrorCode = 3;
          }
          this.lastPlaybackErrorCode = mediaErrorCode;
          this.emitVideoEvent("error", {
            playbackEngine: "dash.js",
            mediaErrorCode,
            dashError: String(event?.error?.message || event?.message || "")
          });
        };
        try {
          player.on?.(dashEvents.STREAM_INITIALIZED, emitTracksChanged);
          player.on?.(dashEvents.TRACK_CHANGE_RENDERED, emitTracksChanged);
          player.on?.(dashEvents.TEXT_TRACKS_ADDED, emitTracksChanged);
          player.on?.(dashEvents.PERIOD_SWITCH_COMPLETED, emitTracksChanged);
          if (dashEvents.ERROR) {
            player.on?.(dashEvents.ERROR, emitDashError);
          }
          if (dashEvents.PLAYBACK_ERROR) {
            player.on?.(dashEvents.PLAYBACK_ERROR, emitDashError);
          }
        } catch (_) {
          // Ignore dash event binding issues.
        }
        this.dashInstance = player;
        this.playbackEngine = "dash.js";
        return true;
      } catch (error) {
        console.warn("DASH source attach failed", error);
        try {
          player?.reset?.();
          player?.destroy?.();
        } catch (_) {
          // Ignore reset failures on partial init.
        }
        this.dashInstance = null;
        this.lastPlaybackErrorCode = 4;
        this.emitVideoEvent("error", {
          playbackEngine: "dash.js",
          mediaErrorCode: 4,
          dashError: String(error?.message || error || "")
        });
        return false;
      }
    },
    getDashAudioTracks() {
      const tracks = this.dashInstance?.getTracksFor?.("audio");
      if (!Array.isArray(tracks)) {
        return [];
      }
      return tracks.filter(Boolean).map((track, index) => ({
        id: String(track?.id ?? `dash-audio-${index}`),
        index,
        label: String(track?.labels?.[0]?.text || track?.lang || `Track ${index + 1}`),
        language: String(track?.lang || ""),
        raw: track
      }));
    }
  };
}
