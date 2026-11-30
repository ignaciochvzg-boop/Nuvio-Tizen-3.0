import test from "node:test";
import assert from "node:assert/strict";

// Fase 18 (Nuvio Tizen 3.0): "hide unplayable sources". The offline rules
// (classifyStream) and the two-byte Range probe (probeStreamUrl) decide what
// leaves the stream list; flattenStreams collects what the rules discard so
// the screen can offer a "show again" footer.

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
if (!globalThis.navigator) {
  Object.defineProperty(globalThis, "navigator", {
    value: { userAgent: "node" },
    configurable: true
  });
}
globalThis.window = globalThis.window || {
  addEventListener: () => {},
  location: { href: "" },
  matchMedia: () => ({ matches: false, addEventListener: () => {} })
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, addEventListener() {} }),
  addEventListener: () => {},
  documentElement: { style: {} },
  body: {}
};

const {
  classifyStream,
  probeStreamUrl,
  createProbeQueue,
  normalizeStreamPlayabilityMode,
  getStreamPlayabilityCaps
} = await import("../js/core/streams/streamPlayability.js");
const { flattenStreams } =
  await import("../js/ui/screens/stream/streamScreenHelpers-02-flatten-streams.js");

test("classifyStream: offline rules", () => {
  // A bare torrent cannot play on this build (no P2P service in the lean wgt).
  assert.deepEqual(classifyStream({ infoHash: "abcdef" }, {}), {
    verdict: "no",
    reason: "torrent-only"
  });
  // magnet: is not an http(s) scheme.
  assert.equal(classifyStream({ url: "magnet:?xt=urn:btih:abc" }, {}).verdict, "no");
  assert.equal(classifyStream({ url: "magnet:?xt=urn:btih:abc" }, {}).reason, "scheme");
  // Containers AVPlay cannot demux.
  assert.equal(classifyStream({ url: "https://example.test/movie.iso" }, {}).reason, "container");
  assert.equal(
    classifyStream({ url: "https://example.test/movie.part1.rar?dl=1" }, {}).reason,
    "container"
  );
  // Codec AV1 does not decode on 2017 panels.
  assert.equal(
    classifyStream({ url: "https://example.test/movie.mkv", name: "Movie AV1 1080p" }, {}).reason,
    "codec-av1"
  );
  // 4K only when the panel reports no UHD support.
  assert.equal(
    classifyStream({ url: "https://example.test/movie.mkv", name: "Movie 2160p" }, { uhd: false })
      .reason,
    "resolution"
  );
  assert.equal(
    classifyStream({ url: "https://example.test/movie.mkv", name: "Movie UHD" }, { uhd: false })
      .reason,
    "resolution"
  );
  assert.equal(
    classifyStream({ url: "https://example.test/movie.mkv", name: "Movie 2160p" }, { uhd: true })
      .verdict,
    "maybe"
  );
  assert.equal(
    classifyStream({ url: "https://example.test/movie.mkv", name: "Movie 2160p" }, {}).verdict,
    "maybe"
  );
  // Unknown panel capability never filters by resolution.
  assert.equal(getStreamPlayabilityCaps({}).uhd, undefined);
  // A resolvable stream without its own url stays listed.
  assert.deepEqual(
    classifyStream(
      { clientResolve: { mediaServer: { connectionId: "c" } } },
      {},
      { resolvable: true }
    ),
    {
      verdict: "maybe",
      reason: "resolvable"
    }
  );
  // Without the resolver hint, a url-less stream is dropped.
  assert.equal(classifyStream({}, {}).reason, "no-url");
  // Ordinary direct links need the probe to conclude.
  assert.deepEqual(classifyStream({ url: "https://example.test/movie.mkv" }, {}), {
    verdict: "maybe",
    reason: "needs-probe"
  });
});

test("normalizeStreamPlayabilityMode: defaults to FULL and rejects junk", () => {
  assert.equal(normalizeStreamPlayabilityMode(undefined), "FULL");
  assert.equal(normalizeStreamPlayabilityMode("basic"), "BASIC");
  assert.equal(normalizeStreamPlayabilityMode("DISABLED"), "DISABLED");
  assert.equal(normalizeStreamPlayabilityMode("sometimes"), "FULL");
});

class FakeXHR {
  constructor() {
    FakeXHR.instances.push(this);
    this.readyState = 0;
    this.status = 0;
    this.responseHeaders = {};
    this.requestHeaders = {};
    this.aborted = false;
    this.sent = false;
  }
  open(method, url) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name, value) {
    this.requestHeaders[String(name).toLowerCase()] = String(value);
  }
  getResponseHeader(name) {
    return this.responseHeaders[String(name).toLowerCase()] || null;
  }
  abort() {
    this.aborted = true;
  }
  send() {
    this.sent = true;
  }
  respond(status, contentType) {
    this.status = status;
    this.responseHeaders["content-type"] = contentType || "";
    this.readyState = 2;
    this.onreadystatechange?.();
  }
  fail() {
    this.onerror?.();
  }
  timeOut() {
    this.ontimeout?.();
  }
}
FakeXHR.instances = [];

test("probeStreamUrl: header-only verdicts", async (t) => {
  const realXHR = globalThis.XMLHttpRequest;
  const withFakeXHR = async (name, run) => {
    FakeXHR.instances = [];
    globalThis.XMLHttpRequest = FakeXHR;
    try {
      await t.test(name, run);
    } finally {
      globalThis.XMLHttpRequest = realXHR;
    }
  };

  await withFakeXHR("a dead status is dead", async () => {
    const promise = probeStreamUrl("https://example.test/gone.mkv");
    const xhr = FakeXHR.instances.at(-1);
    assert.equal(xhr.requestHeaders.range, "bytes=0-1");
    xhr.respond(404, "video/x-matroska");
    const result = await promise;
    assert.equal(result.verdict, "dead");
    assert.equal(result.status, 404);
    assert.equal(xhr.aborted, true, "the body must never be downloaded");
  });

  await withFakeXHR("an HTML error page behind 200 is dead", async () => {
    const promise = probeStreamUrl("https://example.test/error.mkv");
    FakeXHR.instances.at(-1).respond(200, "text/html; charset=utf-8");
    assert.equal((await promise).verdict, "dead");
  });

  await withFakeXHR("a real 206 is ok", async () => {
    const promise = probeStreamUrl("https://example.test/real.mkv");
    FakeXHR.instances.at(-1).respond(206, "video/x-matroska");
    const result = await promise;
    assert.equal(result.verdict, "ok");
    assert.equal(result.status, 206);
  });

  await withFakeXHR("403 is inconclusive, not dead", async () => {
    const promise = probeStreamUrl("https://example.test/protected.mkv");
    FakeXHR.instances.at(-1).respond(403, "text/plain");
    assert.equal((await promise).verdict, "unknown");
  });

  await withFakeXHR("a fast network failure is dead", async () => {
    const promise = probeStreamUrl("https://nxdomain.invalid/movie.mkv");
    FakeXHR.instances.at(-1).fail();
    const result = await promise;
    assert.equal(result.verdict, "dead");
    assert.ok(result.elapsedMs < 4500);
  });

  await withFakeXHR("a slow network failure is inconclusive", async () => {
    const realNow = Date.now;
    let shift = 0;
    Date.now = () => realNow() + shift;
    try {
      const promise = probeStreamUrl("https://slow.example.test/movie.mkv");
      shift = 10000;
      FakeXHR.instances.at(-1).fail();
      const result = await promise;
      assert.equal(result.verdict, "unknown");
      assert.equal(result.elapsedMs, 10000);
    } finally {
      Date.now = realNow;
    }
  });

  await withFakeXHR("a timeout is inconclusive", async () => {
    const promise = probeStreamUrl("https://stall.example.test/movie.mkv");
    FakeXHR.instances.at(-1).timeOut();
    assert.equal((await promise).verdict, "unknown");
  });

  await withFakeXHR("probe requests carry the Range header and are aborted", async () => {
    const promise = probeStreamUrl("https://example.test/keepalive.mkv");
    const xhr = FakeXHR.instances.at(-1);
    assert.equal(xhr.method, "GET");
    xhr.respond(200, "video/mp4");
    await promise;
    assert.equal(xhr.aborted, true);
  });
});

test("createProbeQueue: caps concurrency and caches by url", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  const probe = () => {
    calls += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise((resolve) => {
      setTimeout(() => {
        inFlight -= 1;
        resolve({ verdict: "ok", status: 206, contentType: "video/mp4", elapsedMs: 1 });
      }, 5);
    });
  };
  const queue = createProbeQueue({ concurrency: 3, probe });
  const urls = ["a", "b", "c", "d", "e", "f"].map((id) => `https://example.test/${id}.mkv`);
  const results = await Promise.all(urls.map((url) => queue.check(url)));
  assert.equal(maxInFlight, 3, "never more than three probes at once");
  assert.equal(calls, 6, "one probe per url");
  assert.ok(results.every((result) => result.verdict === "ok"));

  await queue.check(urls[0]);
  assert.equal(calls, 6, "a repeated url is served from cache");

  // In-flight entries are only cached once their probe settles.
  const slow = queue.check("https://example.test/slow.mkv");
  assert.equal(queue.size(), 6, "an in-flight url is not cached yet");
  await slow;
  assert.equal(queue.size(), 7);
});

test("createProbeQueue: a rejecting probe resolves as unknown and frees its slot", async () => {
  let calls = 0;
  const queue = createProbeQueue({
    concurrency: 1,
    probe: (url) => {
      calls += 1;
      return url === "https://bad.test/x.mkv"
        ? Promise.reject(new Error("boom"))
        : Promise.resolve({ verdict: "ok" });
    }
  });
  const dead = await queue.check("https://bad.test/x.mkv");
  assert.equal(dead.verdict, "unknown");
  const alive = await queue.check("https://good.test/x.mkv");
  assert.equal(alive.verdict, "ok");
  assert.equal(calls, 2, "a rejection must not stall the queue");
});

function mediaServerStream() {
  return {
    id: "conn-1:item-1:src-1",
    name: "K12 Jellyfin",
    addonName: "K12 Jellyfin",
    clientResolve: {
      mediaServer: { connectionId: "conn-1", itemId: "item-1", mediaSourceId: "src-1" }
    },
    behaviorHints: { filename: "Movie.2024.mkv" }
  };
}

function streamResult(streams) {
  return { status: "success", data: [{ addonName: "Addon", streams }] };
}

test("flattenStreams: FULL keeps resolvable url-less sources and collects the ones the rules reject", () => {
  const iso = { addonName: "Addon", url: "https://example.test/movie.iso", name: "Movie ISO" };
  const av1 = {
    addonName: "Addon",
    url: "https://example.test/movie.mkv",
    name: "Movie AV1 1080p"
  };
  const direct = { addonName: "Addon", url: "https://example.test/movie.mkv", name: "Movie 1080p" };
  const hidden = [];

  const flattened = flattenStreams(streamResult([mediaServerStream(), iso, av1, direct]), {
    mode: "FULL",
    hidden
  });

  assert.equal(
    flattened.length,
    2,
    "only the playable direct link and the media server entry survive"
  );
  assert.ok(
    flattened.some((entry) => entry.clientResolve),
    "a media server stream must never be dropped"
  );
  assert.deepEqual(
    hidden.map((entry) => entry.name),
    ["Movie ISO", "Movie AV1 1080p"],
    "the discarded entries are collected for the footer"
  );
});

test("flattenStreams: DISABLED leaves the legacy list untouched", () => {
  const iso = { addonName: "Addon", url: "https://example.test/movie.iso", name: "Movie ISO" };
  const hidden = [];

  const flattened = flattenStreams(streamResult([iso, mediaServerStream()]), {
    mode: "DISABLED",
    hidden
  });

  assert.equal(flattened.length, 2);
  assert.equal(hidden.length, 0);
});

test("flattenStreams: BASIC applies rules and collects, without needing a probe", () => {
  const rar = {
    addonName: "Addon",
    url: "https://example.test/movie.part1.rar",
    name: "Movie RAR"
  };
  const hidden = [];

  const flattened = flattenStreams(streamResult([rar]), { mode: "BASIC", hidden });

  assert.equal(flattened.length, 0);
  assert.equal(hidden.length, 1);
});
