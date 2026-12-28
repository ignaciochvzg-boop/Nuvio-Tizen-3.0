import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const { createPlayerControllerMethods11 } =
  await import("../../../core/player/playerControllerMethods-11-get-av-play-diagnostic-snapshot.js");
const { createPlayerControllerMethods12 } =
  await import("../../../core/player/playerControllerMethods-12-get-playback-engine-candidates.js");
const { createPlayerControllerMethods13 } =
  await import("../../../core/player/playerControllerMethods-13-resolve-remote-media-source-type.js");
const { Platform } = await import("../../../platform/index.js");
const { resetTizenCapabilitiesCache } =
  await import("../../../platform/tizen/tizenCapabilities.js");

const stripModule = (source) =>
  source
    .replace(/^import [\s\S]*?from\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^import\s+["'][^"']+["'];\r?\n/gm, "")
    .replace(/^export /gm, "");

const [methods38Source, methods78Source] = await Promise.all([
  readFile(
    new URL("./playerScreenMethods-38-schedule-playback-stall-guard.js", import.meta.url),
    "utf8"
  ),
  readFile(new URL("./playerScreenMethods-78-playback-degradation.js", import.meta.url), "utf8")
]);

function loadFactoryInSandbox(source, factoryName, internals, globals = {}) {
  const sandbox = {
    internals,
    console,
    Date,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Math,
    Set,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
    ...globals
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(`${stripModule(source)}\nglobalThis.__factory = ${factoryName};`, sandbox);
  return { factory: sandbox.__factory, sandbox };
}

function loadFactory(source, factoryName, internals, globals = {}) {
  return loadFactoryInSandbox(source, factoryName, internals, globals).factory;
}

function restorePlatformGlobals(originalNavigator) {
  delete globalThis.__NUVIO_PLATFORM__;
  delete globalThis.__NUVIO_TIZEN_VERSION__;
  delete globalThis.__NUVIO_TIZEN3_LEAN_HLS__;
  delete globalThis.tizen;
  delete globalThis.webapis;
  delete globalThis.Hls;
  Object.defineProperty(globalThis, "navigator", originalNavigator);
  Platform.current = null;
  resetTizenCapabilitiesCache();
}

function setupTizenVersion(version, { platform = "tizen" } = {}) {
  globalThis.__NUVIO_PLATFORM__ = platform;
  if (version != null) {
    globalThis.tizen = {
      systeminfo: {
        getCapability(name) {
          return /platform\.version$/i.test(String(name)) ? String(version) : "";
        }
      }
    };
  }
  Platform.current = null;
  resetTizenCapabilitiesCache();
}

function buildConfigFor(controller) {
  return createPlayerControllerMethods13().buildHlsConfig.call(controller, {});
}

test("QQ3: Tizen 3 lean HLS config bounds buffers; toggle and other platforms keep upstream values", () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const controller = {
    normalizePlaybackHeaders: () => ({}),
    isLivePlaybackItemType: () => false,
    currentClearKeys: null
  };
  try {
    setupTizenVersion("3.0");
    let config = buildConfigFor(controller);
    assert.equal(config.maxBufferLength, 30);
    assert.equal(config.maxMaxBufferLength, 30);

    globalThis.__NUVIO_TIZEN3_LEAN_HLS__ = false;
    config = buildConfigFor(controller);
    assert.equal(config.maxBufferLength, 50);
    assert.equal(config.maxMaxBufferLength, 50);
    delete globalThis.__NUVIO_TIZEN3_LEAN_HLS__;

    setupTizenVersion("5.0");
    config = buildConfigFor(controller);
    assert.equal(config.maxBufferLength, 50, "Tizen 5 must keep upstream buffer");
    assert.equal(config.maxMaxBufferLength, 50);

    setupTizenVersion("3.0", { platform: "webos" });
    config = buildConfigFor(controller);
    assert.equal(config.maxBufferLength, 50, "webOS must keep upstream buffer");

    setupTizenVersion("3.0", { platform: "browser" });
    config = buildConfigFor(controller);
    assert.equal(config.maxBufferLength, 50, "non-Tizen must keep upstream buffer");
  } finally {
    restorePlatformGlobals(originalNavigator);
  }
});

class FakeHls {
  static Events = {
    ERROR: "hlsError",
    MEDIA_ATTACHED: "mediaAttached",
    MANIFEST_LOADED: "manifestLoaded",
    MANIFEST_PARSED: "manifestParsed",
    FRAG_BUFFERED: "fragBuffered",
    FRAG_LOADING: "fragLoading",
    FRAG_LOADED: "fragLoaded",
    AUDIO_TRACKS_UPDATED: "audioTracksUpdated",
    AUDIO_TRACK_SWITCHED: "audioTrackSwitched",
    AUDIO_TRACK_LOADED: "audioTrackLoaded",
    SUBTITLE_TRACKS_UPDATED: "subtitleTracksUpdated",
    SUBTITLE_TRACK_SWITCH: "subtitleTrackSwitch",
    SUBTITLE_TRACK_LOADED: "subtitleTrackLoaded"
  };
  static ErrorTypes = { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError" };

  static isSupported() {
    return true;
  }

  constructor(config) {
    this.config = config;
    this.handlers = new Map();
    this.autoLevelCapping = -1;
    this.startLoadCalls = 0;
    this.destroyed = false;
    this.levels = [];
  }

  on(event, handler) {
    this.handlers.set(event, handler);
  }

  attachMedia() {
    this.handlers.get(FakeHls.Events.MEDIA_ATTACHED)?.();
  }

  loadSource(url) {
    this.loadedUrl = url;
  }

  startLoad() {
    this.startLoadCalls += 1;
  }

  stopLoad() {}

  destroy() {
    this.destroyed = true;
  }

  emit(event, data) {
    this.handlers.get(event)?.({}, data);
  }
}

function createHlsController({ useRealTeardown = true } = {}) {
  const controller = {
    video: {
      removeAttribute() {},
      play: () => Promise.resolve(),
      readyState: 4,
      networkState: 2,
      paused: false,
      ended: false,
      buffered: { length: 0 },
      currentTime: 0,
      duration: 100
    },
    events: [],
    hlsInstance: null,
    hlsPlaybackDiagnostics: null,
    lastPlaybackErrorCode: 0,
    playbackEngine: "none",
    canUseHlsJs: () => true,
    isPlaybackRequestActive: () => true,
    teardownHlsInstance() {
      this.hlsInstance = null;
    },
    teardownDashInstance() {},
    clearHlsBufferStallWarning() {},
    buildHlsConfig: createPlayerControllerMethods13().buildHlsConfig,
    captureHlsErrorDiagnostic(data) {
      this.hlsDiagnostic = data;
    },
    emitVideoEvent(name, detail) {
      this.events.push({ name, detail });
    },
    isExpectedPlayInterruption: () => false,
    handleNativePlayStartedUnderStartupGate() {},
    applyStartupAudioGateToVideo() {},
    normalizePlaybackHeaders: () => ({}),
    isLivePlaybackItemType: () => false,
    headersForHls: undefined,
    currentClearKeys: null,
    isPlaybackEngineValidated: () => false,
    isUsingAvPlay: () => false,
    resetPlaybackEngineValidation() {},
    startPlaybackRecovery: () => {},
    clearPlaybackError: () => {}
  };
  if (useRealTeardown) {
    const methods12 = createPlayerControllerMethods12();
    controller.teardownHlsInstance = methods12.teardownHlsInstance;
    controller.clearHlsBufferStallWarning = () => {};
  }
  return controller;
}

test("QQ3: MANIFEST_PARSED caps HLS level at 720p on Tizen 3, falls back to bitrate, skips unknown and tolerates missing FRAG events", () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    setupTizenVersion("3.0");
    globalThis.Hls = FakeHls;
    const methods13 = createPlayerControllerMethods13();

    const controller = createHlsController();
    controller.playWithHlsJs = methods13.playWithHlsJs;
    assert.equal(controller.playWithHlsJs("https://cdn.example/master.m3u8", {}, 1), true);
    const hls = controller.hlsInstance;
    hls.levels = [
      { height: 480, bitrate: 800000 },
      { height: 720, bitrate: 2500000 },
      { height: 1080, bitrate: 5000000 }
    ];
    hls.emit(FakeHls.Events.MANIFEST_PARSED, { levels: hls.levels });
    assert.equal(hls.autoLevelCapping, 1);
    assert.equal(controller.hlsPlaybackDiagnostics.levelCapApplied, 1);
    assert.equal(controller.hlsPlaybackDiagnostics.levelsAtParse.length, 3);
    assert.equal(hls.startLoadCalls, 1);

    hls.emit(FakeHls.Events.FRAG_LOADING, {
      frag: { sn: 1, level: 1, cc: 0 },
      targetBufferTime: 12.5
    });
    hls.emit(FakeHls.Events.FRAG_LOADED, {
      frag: {
        sn: 1,
        level: 1,
        cc: 0,
        stats: { loading: { start: 1000, first: 1200, end: 2500 }, loaded: 10, total: 10 }
      },
      payload: { byteLength: 512 }
    });
    hls.emit(FakeHls.Events.FRAG_BUFFERED, {
      frag: { sn: 1, level: 1, cc: 0, stats: { buffering: { start: 3000, end: 3400 } } }
    });
    assert.equal(controller.hlsPlaybackDiagnostics.fragLoading, 1);
    assert.equal(controller.hlsPlaybackDiagnostics.fragLoaded, 1);
    assert.equal(controller.hlsPlaybackDiagnostics.fragBuffered, 1);
    assert.equal(controller.hlsPlaybackDiagnostics.lastFragLoadMs, 1500);
    assert.equal(controller.hlsPlaybackDiagnostics.lastFragFirstByteMs, 200);
    assert.equal(controller.hlsPlaybackDiagnostics.lastFragBufferMs, 400);

    // Teardown marks the diagnostics inactive.
    controller.teardownHlsInstance();
    assert.equal(controller.hlsPlaybackDiagnostics.active, false);
    hls.emit(FakeHls.Events.FRAG_LOADING, { frag: { sn: 2 } });
    assert.equal(
      controller.hlsPlaybackDiagnostics.fragLoading,
      1,
      "inactive diagnostics ignore late events"
    );

    // Bitrate fallback when heights are unknown.
    const bitrateController = createHlsController();
    bitrateController.playWithHlsJs = methods13.playWithHlsJs;
    bitrateController.playWithHlsJs("https://cdn.example/bitrate.m3u8", {}, 1);
    const bitrateHls = bitrateController.hlsInstance;
    bitrateHls.levels = [{ bitrate: 900000 }, { bitrate: 2000000 }, { bitrate: 4000000 }];
    bitrateHls.emit(FakeHls.Events.MANIFEST_PARSED, { levels: bitrateHls.levels });
    assert.equal(bitrateHls.autoLevelCapping, 1);

    // Unknown heights and bitrates: skip the cap instead of forcing level 0.
    const unknownController = createHlsController();
    unknownController.playWithHlsJs = methods13.playWithHlsJs;
    unknownController.playWithHlsJs("https://cdn.example/unknown.m3u8", {}, 1);
    const unknownHls = unknownController.hlsInstance;
    assert.equal(unknownHls.autoLevelCapping, -1);
    unknownHls.levels = [{ name: "a" }, { name: "b" }];
    unknownHls.emit(FakeHls.Events.MANIFEST_PARSED, { levels: unknownHls.levels });
    assert.equal(unknownHls.autoLevelCapping, -1);
    assert.equal(unknownController.hlsPlaybackDiagnostics.levelCapSkipped, true);

    // Stub without FRAG_LOADING/FRAG_LOADED/FRAG_BUFFERED and without hls.levels.
    const MinimalHls = class extends FakeHls {
      static Events = {
        ERROR: "hlsError",
        MEDIA_ATTACHED: "mediaAttached",
        MANIFEST_LOADED: "manifestLoaded",
        MANIFEST_PARSED: "manifestParsed"
      };
    };
    globalThis.Hls = MinimalHls;
    const minimalController = createHlsController();
    minimalController.playWithHlsJs = methods13.playWithHlsJs;
    assert.equal(minimalController.playWithHlsJs("https://cdn.example/minimal.m3u8", {}, 1), true);
    const minimalHls = minimalController.hlsInstance;
    delete minimalHls.levels;
    minimalHls.emit(MinimalHls.Events.MANIFEST_PARSED, {
      levels: [
        { height: 720, bitrate: 2000000 },
        { height: 1080, bitrate: 5000000 }
      ]
    });
    assert.equal(minimalHls.autoLevelCapping, 0);

    // Non-lean Tizen 5 does not cap levels.
    setupTizenVersion("5.0");
    globalThis.Hls = FakeHls;
    const nonLeanController = createHlsController();
    nonLeanController.playWithHlsJs = methods13.playWithHlsJs;
    nonLeanController.playWithHlsJs("https://cdn.example/nonlean.m3u8", {}, 1);
    const nonLeanHls = nonLeanController.hlsInstance;
    nonLeanHls.levels = [
      { height: 720, bitrate: 2000000 },
      { height: 1080, bitrate: 5000000 }
    ];
    nonLeanHls.emit(FakeHls.Events.MANIFEST_PARSED, { levels: nonLeanHls.levels });
    assert.equal(nonLeanHls.autoLevelCapping, -1);
    assert.equal(nonLeanController.hlsPlaybackDiagnostics.levelCapApplied, null);
  } finally {
    restorePlatformGlobals(originalNavigator);
  }
});

test("QQ1: controller diagnostics snapshot and HLS error diagnostic expose buffered ranges, levels and fragment timings", () => {
  const methods11 = createPlayerControllerMethods11();
  const video = {
    currentTime: 12.5,
    duration: 100,
    readyState: 4,
    networkState: 2,
    paused: false,
    ended: false,
    playbackRate: 1,
    videoWidth: 1280,
    videoHeight: 720,
    error: null,
    buffered: {
      length: 2,
      start: (index) => [0, 12][index],
      end: (index) => [10, 25][index]
    }
  };
  const hls = {
    currentLevel: 1,
    nextAutoLevel: 1,
    autoLevelCapping: 1,
    bandwidthEstimate: 2000000,
    latency: 0.5,
    liveSyncPosition: null,
    levels: [
      { height: 480, width: 854, bitrate: 800000 },
      { height: 720, width: 1280, bitrate: 2500000 }
    ]
  };
  const controller = {
    video,
    hlsInstance: hls,
    playbackEngine: "hls.js",
    currentPlaybackUrl: "https://cdn.example/secret/path.m3u8?token=abc",
    hlsPlaybackDiagnostics: {
      active: true,
      fragLoading: 2,
      fragLoaded: 2,
      fragBuffered: 1,
      fragLoadErrors: 1,
      lastFragLoadMs: 1400,
      lastFragFirstByteMs: 180,
      lastFragBufferMs: 400,
      levelsAtParse: [
        { height: 480, width: 854, bitrate: 800000 },
        { height: 720, width: 1280, bitrate: 2500000 }
      ]
    },
    isUsingAvPlay: () => false,
    clearHlsBufferStallWarning: () => {},
    sanitizePlaybackDiagnosticText: (value, max = 160) => String(value ?? "").slice(0, max)
  };
  const snapshot = methods11.getPlaybackDiagnosticsSnapshot.call(controller);
  assert.equal(snapshot.engine, "hls.js");
  assert.deepEqual(snapshot.url, {
    protocol: "https:",
    host: "cdn.example",
    path: "/secret/path.m3u8"
  });
  assert.equal(snapshot.video.currentTime, 12.5);
  assert.equal(snapshot.video.buffered, "0.000-10.000, 12.000-25.000");
  assert.equal(snapshot.video.bufferedAhead, 12.5);
  assert.equal(snapshot.video.bufferedRanges.length, 2);
  assert.equal(snapshot.hls.live.autoLevelCapping, 1);
  assert.equal(snapshot.hls.live.bandwidthEstimate, 2000000);
  assert.equal(snapshot.hls.levels.length, 2);
  assert.equal(snapshot.hls.diagnostics.fragLoaded, 2);
  assert.equal(snapshot.proxyStatsUrl, "http://127.0.0.1:29217/stats");

  const errorDiagnostic = methods11.captureHlsErrorDiagnostic.call(controller, {
    fatal: true,
    type: "networkError",
    details: "fragLoadError",
    frag: { sn: 7, level: 1 },
    response: { code: 503 }
  });
  assert.equal(errorDiagnostic.autoLevelCapping, 1);
  assert.equal(errorDiagnostic.levelCount, 2);
  assert.equal(errorDiagnostic.bufferedAhead, 12.5);
  assert.equal(errorDiagnostic.fragmentStats.fragLoadErrors, 1);
  assert.equal(errorDiagnostic.fragmentStats.lastFragLoadMs, 1400);
});

function createDegradationHarness(controllerOverrides = {}, screenOverrides = {}) {
  const controller = {
    playbackEngine: "none",
    hlsInstance: null,
    video: { paused: false, ended: false },
    isUsingAvPlay: () => false,
    isPlaybackEnded: () => false,
    getPlaybackDiagnosticsSnapshot: () => ({
      engine: "none",
      video: { currentTime: 0 },
      hls: { hasInstance: false }
    }),
    ...controllerOverrides
  };
  const methods78 = loadFactory(methods78Source, "createPlayerScreenMethods78", {
    PlayerController: controller,
    streamDirectPlaybackUrl: (candidate) =>
      String(candidate?.url || candidate?.externalUrl || "").trim()
  })();
  const screen = {
    ...methods78,
    activePlaybackUrl: "https://cdn.example/a.m3u8",
    playerRouteActive: true,
    params: { itemId: "tt1", itemType: "series", videoId: "tt1:1:1", season: 1, episode: 1 },
    paused: false,
    loadingVisible: true,
    bufferingActive: false,
    hasPresentedPlaybackFrame: false,
    lastStablePlaybackSeconds: 0,
    pendingPlaybackRestore: false,
    seekLoading: false,
    seekPreviewSeconds: null,
    nextEpisodeLaunching: false,
    nextEpisodeLaunchToken: 0,
    nextEpisodeCardSearching: false,
    sourceFallbackInFlight: false,
    expiredStreamRecoveryInFlight: false,
    postPlayNaturalCompletionPrepared: false,
    streamCandidates: [],
    currentStreamIndex: 0,
    playerMountToken: 9,
    playbackDegradationState: null,
    __playbackDiagnosticsGlobalFns: null,
    currentSecondsValue: 0,
    speedValue: 1,
    getPlaybackCurrentSeconds() {
      return this.currentSecondsValue;
    },
    getPlaybackSpeed() {
      return this.speedValue;
    },
    getCurrentStreamCandidate() {
      return this.streamCandidates[this.currentStreamIndex] || null;
    },
    getStreamCandidateByUrl(url) {
      return this.streamCandidates.find((candidate) => (candidate.url || "") === url) || null;
    },
    isExternalFrameMode: () => false,
    isStartupErrorVisible: () => false,
    isLivePlayback: () => false,
    ...screenOverrides
  };
  return { screen, controller, methods78 };
}

function startWindow(screen, at) {
  assert.equal(screen.checkPlaybackDegradation(at), false);
  assert.equal(screen.checkPlaybackDegradation(at), false);
  assert.equal(screen.playbackDegradationState.windowStartedAt, at);
}

test("QQ1: screen diagnostics global mounts, serves snapshot/proxy stats, and uninstalls on cleanup", async () => {
  const controller = {
    playbackEngine: "none",
    video: null,
    getPlaybackDiagnosticsSnapshot: () => ({
      engine: "none",
      video: { currentTime: 0 },
      hls: { hasInstance: false }
    })
  };
  const fetchCalls = [];
  const { factory, sandbox } = loadFactoryInSandbox(
    methods78Source,
    "createPlayerScreenMethods78",
    {
      PlayerController: controller,
      streamDirectPlaybackUrl: (candidate) => String(candidate?.url || "")
    },
    {
      fetch: (url) => {
        fetchCalls.push(String(url));
        return Promise.resolve({
          json: () => Promise.resolve({ ok: true, stats: { totalRequests: 4 } })
        });
      }
    }
  );
  const target = {
    ...factory(),
    activePlaybackUrl: "https://cdn.example/a.m3u8",
    playerRouteActive: true,
    params: { itemId: "tt1", itemType: "series", videoId: "tt1:1:1", season: 1, episode: 1 },
    paused: false,
    loadingVisible: true,
    bufferingActive: false,
    hasPresentedPlaybackFrame: false,
    lastStablePlaybackSeconds: 0,
    pendingPlaybackRestore: false,
    seekLoading: false,
    seekPreviewSeconds: null,
    nextEpisodeLaunching: false,
    sourceFallbackInFlight: false,
    expiredStreamRecoveryInFlight: false,
    streamCandidates: [{ id: "s1", url: "https://cdn.example/a.m3u8" }],
    currentStreamIndex: 0,
    playbackDegradationState: null,
    __playbackDiagnosticsGlobalFns: null
  };

  target.installPlaybackDiagnostics();
  target.resetPlaybackDegradationWatchdog({ reason: "mount" });
  assert.equal(typeof sandbox.__NUVIO_PLAYBACK_DIAGNOSTICS__, "function");
  assert.equal(typeof sandbox.__NUVIO_PLAYBACK_PROXY_STATS__, "function");

  const snapshot = sandbox.__NUVIO_PLAYBACK_DIAGNOSTICS__();
  assert.equal(snapshot.engine, "none");
  assert.equal(snapshot.proxyStatsUrl, "http://127.0.0.1:29217/stats");
  assert.equal(snapshot.screen.item.itemId, "tt1");
  assert.equal(snapshot.screen.loadingVisible, true);
  assert.equal(snapshot.screen.hasPresentedPlaybackFrame, false);
  assert.equal(snapshot.screen.streamCandidateCount, 1);
  assert.equal(snapshot.screen.degradation.lastSkipReason, "mount");
  assert.equal(snapshot.screen.degradation.exhausted, false);

  const stats = await sandbox.__NUVIO_PLAYBACK_PROXY_STATS__();
  assert.equal(stats.ok, true);
  assert.equal(stats.stats.totalRequests, 4);
  assert.deepEqual(fetchCalls, ["http://127.0.0.1:29217/stats"]);

  target.uninstallPlaybackDiagnostics();
  assert.equal(sandbox.__NUVIO_PLAYBACK_DIAGNOSTICS__, undefined);
  assert.equal(sandbox.__NUVIO_PLAYBACK_PROXY_STATS__, undefined);

  // Foreign global functions are not deleted.
  const foreign = () => "foreign";
  sandbox.__NUVIO_PLAYBACK_DIAGNOSTICS__ = foreign;
  target.uninstallPlaybackDiagnostics();
  assert.equal(sandbox.__NUVIO_PLAYBACK_DIAGNOSTICS__, foreign);
});

test("QQ1: proxy stats fetch reports network failure without throwing", async () => {
  const { factory } = loadFactoryInSandbox(
    methods78Source,
    "createPlayerScreenMethods78",
    {
      PlayerController: { playbackEngine: "none", video: null },
      streamDirectPlaybackUrl: (candidate) => String(candidate?.url || "")
    },
    {
      fetch: () => Promise.reject(new Error("offline"))
    }
  );
  const methods = factory();
  const result = await methods.fetchPlaybackProxyStats.call({});
  assert.equal(result.ok, false);
  assert.match(result.error, /offline/);
});

test("QQ2: healthy playback advancing at least half wall time never triggers recovery", () => {
  const hls = { stopLoad() {}, startLoad() {}, recoverMediaError() {} };
  let stopLoads = 0;
  hls.stopLoad = () => {
    stopLoads += 1;
  };
  const { screen } = createDegradationHarness(
    { playbackEngine: "hls.js", hlsInstance: hls },
    { hasPresentedPlaybackFrame: true, currentSecondsValue: 10 }
  );
  const t0 = Date.now();
  startWindow(screen, t0);
  screen.currentSecondsValue = 75;
  assert.equal(screen.checkPlaybackDegradation(t0 + 61000), false);
  assert.equal(stopLoads, 0);
  assert.equal(screen.playbackDegradationState.degradationWindows, 0);
  assert.equal(screen.playbackDegradationState.recoveryLevel, 0);
});

test("QQ2: frozen hls.js escalates stopLoad/startLoad -> recoverMediaError -> fresh URL and resets on progress", async () => {
  const calls = [];
  const hls = {
    stopLoad: () => calls.push("stopLoad"),
    startLoad: () => calls.push("startLoad"),
    recoverMediaError: () => calls.push("recoverMediaError")
  };
  const freshCalls = [];
  const { screen } = createDegradationHarness(
    { playbackEngine: "hls.js", hlsInstance: hls },
    {
      hasPresentedPlaybackFrame: true,
      currentSecondsValue: 30,
      streamCandidates: [{ id: "s1", url: "https://cdn.example/a.m3u8" }],
      recoverExpiredStreamPlayback: async (args) => {
        freshCalls.push(args);
        return true;
      }
    }
  );
  const t0 = Date.now();
  startWindow(screen, t0);

  // Degraded 60 s window -> level 0 hls restart.
  screen.checkPlaybackDegradation(t0 + 61000);
  assert.deepEqual(calls, ["stopLoad", "startLoad"]);
  assert.equal(screen.playbackDegradationState.recoveryLevel, 1);
  assert.equal(screen.playbackDegradationState.pendingEscalation, true);
  assert.equal(screen.playbackDegradationState.totalRecoveryActions, 1);

  // No progress during cooldown -> level 1 recoverMediaError.
  screen.checkPlaybackDegradation(t0 + 62600);
  assert.deepEqual(calls, ["stopLoad", "startLoad", "recoverMediaError"]);
  assert.equal(screen.playbackDegradationState.recoveryLevel, 2);
  assert.equal(screen.playbackDegradationState.pendingEscalation, true);

  // Still frozen -> level 2 fresh URL.
  screen.checkPlaybackDegradation(t0 + 64200);
  await Promise.resolve();
  assert.equal(freshCalls.length, 1);
  assert.equal(freshCalls[0].playbackUrl, "https://cdn.example/a.m3u8");
  assert.equal(freshCalls[0].reason, "degraded-playback");
  assert.equal(screen.playbackDegradationState.recoveryLevel, 3);
  assert.equal(screen.playbackDegradationState.lastAction, "fresh-url");
  assert.ok(
    screen.playbackDegradationState.events.some(
      (event) => event.type === "recovery-action" && event.action === "fresh-url"
    )
  );

  // Progress after an action cancels the pending escalation.
  const { screen: healthy } = createDegradationHarness(
    { playbackEngine: "hls.js", hlsInstance: hls },
    { hasPresentedPlaybackFrame: true, currentSecondsValue: 0 }
  );
  const t1 = Date.now();
  startWindow(healthy, t1);
  healthy.checkPlaybackDegradation(t1 + 61000);
  assert.equal(healthy.playbackDegradationState.pendingEscalation, true);
  healthy.currentSecondsValue = 6;
  healthy.checkPlaybackDegradation(t1 + 62600);
  assert.equal(healthy.playbackDegradationState.recoveryLevel, 1);
  assert.equal(healthy.playbackDegradationState.pendingEscalation, false);
  assert.ok(
    healthy.playbackDegradationState.events.some(
      (event) => event.type === "escalation-cancelled-playback-advanced"
    )
  );
});

test("QQ2: pre-first-frame engine none falls back through sibling source then surfaces exhaustion error", async () => {
  const fails = [];
  const plays = [];
  const shownErrors = [];
  const { screen } = createDegradationHarness(
    { playbackEngine: "none" },
    {
      hasPresentedPlaybackFrame: false,
      loadingVisible: true,
      currentSecondsValue: 0,
      streamCandidates: [
        { id: "s1", url: "https://cdn.example/a.m3u8", addonName: "AddonA" },
        { id: "s2", url: "https://cdn.example/b.m3u8", addonName: "AddonB" }
      ],
      currentStreamIndex: 0,
      recoverExpiredStreamPlayback: async () => false,
      playStreamCandidate: (candidate, options) => {
        plays.push({ candidate, options });
        return Promise.resolve();
      },
      markPlaybackSourceFailed: (url, candidate) => fails.push({ url, candidate }),
      mediaErrorMessage: () => "Playback is not advancing",
      showStartupError: (message, options) => shownErrors.push({ message, options })
    }
  );
  const t0 = Date.now();
  startWindow(screen, t0);
  screen.checkPlaybackDegradation(t0 + 61000);
  await Promise.resolve();
  assert.equal(screen.playbackDegradationState.recoveryLevel, 3);
  assert.equal(screen.playbackDegradationState.lastAction, "fresh-url");
  assert.equal(screen.playbackDegradationState.pendingEscalation, true);

  // Fresh URL resolved false -> escalation picks sibling source.
  screen.checkPlaybackDegradation(t0 + 62600);
  assert.equal(screen.playbackDegradationState.fallbackAttempts, 1);
  assert.equal(screen.playbackDegradationState.lastAction, "fallback-sibling");
  assert.equal(screen.currentStreamIndex, 1);
  assert.equal(plays.length, 1);
  assert.equal(plays[0].candidate.id, "s2");
  assert.equal(plays[0].options.preservePlaybackState, true);
  assert.equal(plays[0].options.preservePlaybackRecoveryState, false);
  assert.equal(plays[0].options.mountToken, 9);
  assert.equal(fails.length, 1);
  assert.equal(fails[0].url, "https://cdn.example/a.m3u8");
  assert.equal(fails[0].candidate.id, "s1");

  // No untried sibling left -> exhausted + startup error for pre-frame failure.
  screen.checkPlaybackDegradation(t0 + 122000);
  assert.equal(screen.playbackDegradationState.exhausted, true);
  assert.equal(screen.playbackDegradationState.lastAction, "exhausted");
  assert.equal(shownErrors.length, 1);
  assert.equal(shownErrors[0].options.reason, "degraded-playback-exhausted");
  assert.ok(
    screen.playbackDegradationState.events.some((event) => event.type === "recovery-exhausted")
  );
});

test("QQ2: watchdog skips paused/seek/restore states, resets on URL change, and clears hung auto-next", async () => {
  const { screen: pausedScreen } = createDegradationHarness({}, { paused: true });
  const t0 = Date.now();
  pausedScreen.checkPlaybackDegradation(t0);
  assert.equal(pausedScreen.checkPlaybackDegradation(t0), false);
  assert.equal(pausedScreen.playbackDegradationState.lastSkipReason, "paused");

  const { screen: restoreScreen } = createDegradationHarness({}, { pendingPlaybackRestore: true });
  restoreScreen.checkPlaybackDegradation(t0);
  assert.equal(restoreScreen.checkPlaybackDegradation(t0), false);
  assert.equal(restoreScreen.playbackDegradationState.lastSkipReason, "seek-or-restore");

  const hls = { stopLoad() {}, startLoad() {}, recoverMediaError() {} };
  const { screen: urlScreen } = createDegradationHarness(
    { playbackEngine: "hls.js", hlsInstance: hls },
    { hasPresentedPlaybackFrame: true, currentSecondsValue: 10 }
  );
  startWindow(urlScreen, t0);
  urlScreen.checkPlaybackDegradation(t0 + 61000);
  assert.equal(urlScreen.playbackDegradationState.recoveryLevel, 1);
  assert.equal(urlScreen.playbackDegradationState.windowUrl, "https://cdn.example/a.m3u8");

  // URL change after an hls restart (which does not expect a new URL) resets the ladder.
  urlScreen.activePlaybackUrl = "https://cdn.example/b.m3u8";
  urlScreen.checkPlaybackDegradation(t0 + 66000);
  assert.equal(urlScreen.playbackDegradationState.recoveryLevel, 0);
  assert.equal(urlScreen.playbackDegradationState.windowStartedAt, t0 + 66000);

  // Fresh URL recovery expects a URL change within 30 s: the ladder survives it, then resets after expiry.
  const { screen: expectedScreen } = createDegradationHarness(
    { playbackEngine: "hls.js", hlsInstance: hls },
    {
      hasPresentedPlaybackFrame: true,
      currentSecondsValue: 10,
      recoverExpiredStreamPlayback: async () => true
    }
  );
  startWindow(expectedScreen, t0);
  expectedScreen.checkPlaybackDegradation(t0 + 61000);
  expectedScreen.checkPlaybackDegradation(t0 + 62600);
  expectedScreen.checkPlaybackDegradation(t0 + 64200);
  await Promise.resolve();
  assert.equal(expectedScreen.playbackDegradationState.recoveryLevel, 3);
  expectedScreen.activePlaybackUrl = "https://cdn.example/b.m3u8";
  expectedScreen.checkPlaybackDegradation(t0 + 66000);
  assert.equal(expectedScreen.playbackDegradationState.recoveryLevel, 3);
  const beyondExpected = expectedScreen.playbackDegradationState.expectedUrlChangeUntil + 1000;
  expectedScreen.activePlaybackUrl = "https://cdn.example/c.m3u8";
  expectedScreen.checkPlaybackDegradation(beyondExpected);
  assert.equal(expectedScreen.playbackDegradationState.recoveryLevel, 0);

  // Unexpected URL change after the expected window resets the ladder.
  const { screen: resetScreen } = createDegradationHarness(
    { playbackEngine: "hls.js", hlsInstance: hls },
    { hasPresentedPlaybackFrame: true, currentSecondsValue: 10 }
  );
  startWindow(resetScreen, t0);
  resetScreen.checkPlaybackDegradation(t0 + 61000);
  assert.equal(resetScreen.playbackDegradationState.recoveryLevel, 1);
  resetScreen.activePlaybackUrl = "https://cdn.example/c.m3u8";
  resetScreen.checkPlaybackDegradation(t0 + 95000);
  assert.equal(resetScreen.playbackDegradationState.recoveryLevel, 0);
  assert.equal(resetScreen.playbackDegradationState.fallbackAttempts, 0);
  assert.equal(resetScreen.playbackDegradationState.exhausted, false);

  // Hung auto-next is reset after a full degraded window.
  const { screen: autoNextScreen } = createDegradationHarness(
    {},
    {
      hasPresentedPlaybackFrame: true,
      loadingVisible: true,
      nextEpisodeLaunching: true,
      nextEpisodeLaunchToken: 4,
      nextEpisodeCardSearching: true,
      showStartupError: () => {}
    }
  );
  startWindow(autoNextScreen, t0);
  autoNextScreen.checkPlaybackDegradation(t0 + 61000);
  assert.equal(autoNextScreen.nextEpisodeLaunching, false);
  assert.equal(autoNextScreen.nextEpisodeLaunchToken, 5);
  assert.equal(autoNextScreen.nextEpisodeCardSearching, false);
  assert.ok(
    autoNextScreen.playbackDegradationState.events.some(
      (event) => event.type === "hung-auto-next-reset"
    )
  );
});

test("QQ2: prolonged pendingPlaybackRestore times out and enters the recovery ladder", async () => {
  const calls = [];
  const freshCalls = [];
  const hls = {
    stopLoad: () => calls.push("stopLoad"),
    startLoad: () => calls.push("startLoad"),
    recoverMediaError: () => calls.push("recoverMediaError")
  };
  const { screen } = createDegradationHarness(
    { playbackEngine: "hls.js", hlsInstance: hls },
    {
      paused: true,
      pendingPlaybackRestore: true,
      loadingVisible: true,
      hasPresentedPlaybackFrame: true,
      currentSecondsValue: 160,
      streamCandidates: [{ id: "s1", url: "https://cdn.example/a.m3u8" }],
      recoverExpiredStreamPlayback: async (args) => {
        freshCalls.push(args);
        return true;
      }
    }
  );
  const t0 = Date.now();
  screen.checkPlaybackDegradation(t0);
  assert.equal(screen.checkPlaybackDegradation(t0), false);
  assert.equal(screen.playbackDegradationState.lastSkipReason, "paused");
  assert.equal(screen.playbackDegradationState.pendingRestoreStartedAt, t0);
  assert.equal(screen.playbackDegradationState.pendingRestoreTimeoutMs, 25000);

  // Inside the bounded restore grace: skipped, no recovery yet.
  assert.equal(screen.checkPlaybackDegradation(t0 + 24000), false);
  assert.equal(screen.playbackDegradationState.recoveryLevel, 0);
  assert.equal(screen.playbackDegradationState.lastSkipReason, "paused");

  // Exceeding the 25 s cap treats the state as degraded and starts the ladder.
  assert.equal(screen.checkPlaybackDegradation(t0 + 25000), true);
  assert.deepEqual(calls, ["stopLoad", "startLoad"]);
  assert.equal(screen.playbackDegradationState.recoveryLevel, 1);
  assert.equal(screen.playbackDegradationState.lastSkipReason, "pending-restore-timeout");
  assert.ok(
    screen.playbackDegradationState.events.some(
      (event) =>
        event.type === "degraded-window" && event.reason === "pending-playback-restore-timeout"
    )
  );

  // The pending escalation cooldown still paces the rest of the ladder.
  assert.equal(screen.checkPlaybackDegradation(t0 + 26600), true);
  assert.deepEqual(calls, ["stopLoad", "startLoad", "recoverMediaError"]);
  assert.equal(screen.playbackDegradationState.recoveryLevel, 2);

  assert.equal(screen.checkPlaybackDegradation(t0 + 28200), true);
  await Promise.resolve();
  assert.equal(screen.playbackDegradationState.recoveryLevel, 3);
  assert.equal(screen.playbackDegradationState.lastAction, "fresh-url");
  assert.equal(freshCalls.length, 1);

  // A completed restore clears the timer and gives the next restore a fresh grace.
  const { screen: recovered } = createDegradationHarness(
    { playbackEngine: "hls.js", hlsInstance: hls },
    { pendingPlaybackRestore: true, hasPresentedPlaybackFrame: true, currentSecondsValue: 10 }
  );
  const tr = Date.now();
  recovered.checkPlaybackDegradation(tr);
  recovered.checkPlaybackDegradation(tr);
  assert.equal(recovered.playbackDegradationState.pendingRestoreStartedAt, tr);
  recovered.pendingPlaybackRestore = false;
  recovered.checkPlaybackDegradation(tr + 10000);
  assert.equal(recovered.playbackDegradationState.pendingRestoreStartedAt, 0);
  recovered.pendingPlaybackRestore = true;
  recovered.checkPlaybackDegradation(tr + 20000);
  recovered.checkPlaybackDegradation(tr + 42000);
  assert.equal(recovered.playbackDegradationState.recoveryLevel, 0);
  assert.equal(recovered.playbackDegradationState.lastSkipReason, "seek-or-restore");
});

function createFakeTimers() {
  let nextId = 1;
  const timers = new Map();
  return {
    timers,
    setTimeout(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    runAll() {
      const entries = Array.from(timers.entries());
      timers.clear();
      for (const [, entry] of entries) {
        entry.fn();
      }
    }
  };
}

test("QQ2: post-first-frame stall guard requires real progress when readyState >= 3", async () => {
  const fakeTimers = createFakeTimers();
  let currentSeconds = 10;
  let readyState = 4;
  let recoverCalls = 0;
  let updateLoadingCalls = 0;
  const prevWarn = console.warn;
  console.warn = () => {};
  try {
    const internals = {
      PlayerController: {
        playbackEngine: "hls.js",
        getPlaybackReadyState: () => readyState,
        getCurrentTimeSeconds: () => currentSeconds,
        getLastPlaybackErrorCode: () => 0,
        getLastHlsErrorDetail: () => "",
        getLastHlsErrorDiagnostic: () => null,
        getAlternativePlaybackEngine: () => null,
        video: { readyState, networkState: 2, currentTime: currentSeconds }
      },
      isRecoverableHlsFragmentTimeout: () => false,
      isExpiredStreamUrl: () => false,
      isTerminalHlsHttpStatus: () => false,
      Environment: { isWebOS: () => false, isTizen: () => true },
      WEBOS_NATIVE_STARTUP_LOADING_EXTENSION_MS: 10000,
      WEBOS_HLS_PLAYBACK_RECOVERY_MAX_ATTEMPTS: 2,
      logEngineFsDebug: () => {},
      t: (_key, _params, fallback) => fallback || ""
    };
    const methods38 = loadFactory(methods38Source, "createPlayerScreenMethods38", internals, {
      setTimeout: fakeTimers.setTimeout,
      clearTimeout: fakeTimers.clearTimeout
    })();
    const baseScreen = {
      ...methods38,
      activePlaybackUrl: "https://cdn.example/frozen.m3u8",
      hasPresentedPlaybackFrame: true,
      loadingVisible: true,
      bufferingActive: false,
      paused: false,
      isExternalFrameMode: () => false,
      clearPlaybackStallGuard() {
        if (this.playbackStallTimer) {
          fakeTimers.clearTimeout(this.playbackStallTimer);
          this.playbackStallTimer = null;
        }
        this.playbackStallBaselineSeconds = null;
        this.playbackStallBaselineKnown = false;
      },
      getPlaybackStallTimeoutMs: () => 1000,
      isPlaybackEngineValidated: () => true,
      recoverValidatedPlaybackOnStall: () => {
        recoverCalls += 1;
        return true;
      },
      updateLoadingVisibility: () => {
        updateLoadingCalls += 1;
      },
      updateUiTick() {},
      clearBufferingSpinnerTimer() {}
    };

    // Frozen at readyState 4: must not clear loading; falls through to recovery.
    const frozen = { ...baseScreen };
    frozen.schedulePlaybackStallGuard();
    fakeTimers.runAll();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(recoverCalls, 1);
    assert.equal(frozen.loadingVisible, true);
    assert.equal(frozen.bufferingActive, false);

    // Real progress at readyState 4: clears loading cleanly.
    const advancing = { ...baseScreen };
    advancing.schedulePlaybackStallGuard();
    currentSeconds = 12;
    fakeTimers.runAll();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(recoverCalls, 1, "advancing playback must not hit recovery");
    assert.equal(advancing.loadingVisible, false);
    assert.ok(updateLoadingCalls >= 1);
  } finally {
    console.warn = prevWarn;
  }
});
