import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

globalThis.__NUVIO_PLATFORM__ = "tizen";
globalThis.__NUVIO_TIZEN_VERSION__ = "3.0";
globalThis.__NUVIO_TIZEN_PLAYBACK_HEADERS_SERVICE_ENABLED__ = true;
globalThis.__NUVIO_TIZEN_PLAYBACK_HEADERS_SERVICE_ID__ = "NuvioTV001.PlaybackHeadersService";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const serviceSource = readFileSync(
  path.join(rootDir, "services/tizen/playback-headers-service.js"),
  "utf8"
);
assert.equal(
  /\b(?:const|let|class)\b/.test(serviceSource),
  false,
  "playback-headers-service.js debe ser ES5 estricto (Node 4.4.3)"
);
const serviceModule = { exports: {} };
const serviceFactory = vm.runInNewContext(
  `(function (exports, require, module, __dirname) {\n${serviceSource}\n})`,
  { Buffer, console, process, setTimeout, clearTimeout },
  { filename: "playback-headers-service.js" }
);
serviceFactory(
  serviceModule.exports,
  require,
  serviceModule,
  path.join(rootDir, "services", "tizen")
);
const service = serviceModule.exports;
const {
  TizenPlaybackHeadersService,
  buildPlaybackHeadersFetchUrl,
  buildPlaybackHeadersProxyUrl,
  classifyTizenPlaybackHeaders,
  getTizenPlaybackHeadersStartMethods,
  hasUnsupportedTizenPlaybackHeaders,
  isPlaybackHeadersProxyUrl
} = await import("./tizenPlaybackHeadersService.js");
const { TizenPlaybackProxy } = await import("./tizenPlaybackProxy.js");

const FAKE_DNS = {
  "cdn.example.test": "93.184.216.34",
  "keys.example.test": "93.184.216.34",
  "public.example.test": "93.184.216.34",
  "internal.example.test": "10.0.0.5"
};

function loadServiceWithFakeUpstream(plan, { withAgent = false } = {}) {
  const calls = [];
  const agents = [];
  const makeTransport = (moduleName) => {
    const transport = {
      request(options, callback) {
        const request = new EventEmitter();
        request.setTimeout = (_ms, _handler) => request;
        request.abort = () => {
          request.aborted = true;
        };
        request.end = () => {
          const call = { moduleName, options };
          calls.push(call);
          process.nextTick(() => {
            if (request.aborted) return;
            const result = plan(call) || {};
            if (result.error) {
              request.emit("error", result.error);
              return;
            }
            const incoming = new PassThrough();
            incoming.statusCode = result.status || 200;
            incoming.headers = result.headers || {};
            callback(incoming);
            if (result.streamGate) {
              incoming.write(result.firstChunk || "");
              result.streamGate.then(() => {
                if (incoming.destroyed) return;
                incoming.write(result.lastChunk || "");
                incoming.end();
              });
              return;
            }
            if (result.body !== undefined) {
              incoming.end(result.body);
              return;
            }
            incoming.end();
          });
        };
        return request;
      }
    };
    if (withAgent) {
      transport.Agent = class FakeAgent {
        constructor(options) {
          this.options = options;
          this.destroyed = false;
          agents.push(this);
        }
        destroy() {
          this.destroyed = true;
        }
      };
    }
    return transport;
  };
  const fakeModules = {
    http: makeTransport("http"),
    https: makeTransport("https"),
    dns: {
      lookup(hostname, _options, callback) {
        process.nextTick(() => callback(null, FAKE_DNS[hostname] || "93.184.216.34"));
      }
    }
  };
  const fakeRequire = (id) => (fakeModules[id] ? fakeModules[id] : require(id));
  const exports = {};
  const factory = vm.runInNewContext(
    `(function (exports, require, module, __dirname) {\n${serviceSource}\n})`,
    { Buffer, console, process, setTimeout, clearTimeout },
    { filename: "playback-headers-service.js" }
  );
  factory(exports, fakeRequire, { exports }, path.join(rootDir, "services", "tizen"));
  return { service: exports, calls, agents };
}

async function startLoopbackServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

function decodeProxiedUrl(value, expectedOrigin = null, expectedRoute = "/stream-proxy") {
  const parsed = new URL(value);
  if (expectedOrigin) {
    assert.equal(parsed.origin, expectedOrigin);
    assert.equal(parsed.pathname, expectedRoute);
  }
  return {
    url: parsed.searchParams.get("url"),
    headers: JSON.parse(parsed.searchParams.get("headers") || "{}")
  };
}

test("detección de cabeceras: AVPlay no soporta Referer/Origin/Authorization/custom", () => {
  assert.equal(
    hasUnsupportedTizenPlaybackHeaders({
      Referer: "https://player.example/",
      Origin: "https://player.example",
      Authorization: "Bearer token",
      "X-Nuvio-Test": "1"
    }),
    true
  );
  assert.equal(classifyTizenPlaybackHeaders({ Referer: "https://player.example/" }), "proxy");
  assert.equal(classifyTizenPlaybackHeaders({ Origin: "https://player.example" }), "proxy");
  assert.equal(classifyTizenPlaybackHeaders({ Authorization: "Bearer token" }), "proxy");
  assert.equal(classifyTizenPlaybackHeaders({ "X-Custom-Header": "value" }), "proxy");

  assert.equal(hasUnsupportedTizenPlaybackHeaders({ Cookie: "sid=1" }), false);
  assert.equal(hasUnsupportedTizenPlaybackHeaders({ "User-Agent": "Nuvio" }), false);
  assert.equal(
    hasUnsupportedTizenPlaybackHeaders({ Cookie: "sid=1", "User-Agent": "Nuvio" }),
    false
  );
  assert.equal(classifyTizenPlaybackHeaders({ Cookie: "sid=1", "User-Agent": "Nuvio" }), "direct");
  assert.equal(
    classifyTizenPlaybackHeaders({ Cookie: "sid=1", Referer: "https://player.example/" }),
    "proxy"
  );
  assert.equal(classifyTizenPlaybackHeaders({}), "none");
  assert.equal(TizenPlaybackProxy.shouldUsePlaybackHeadersService({ Cookie: "sid=1" }), false);
  assert.equal(
    TizenPlaybackProxy.shouldUsePlaybackHeadersService({ Referer: "https://player.example/" }),
    true
  );
  assert.equal(
    TizenPlaybackProxy.getUnavailableMessage(),
    "Tizen playback proxy unavailable; declared request headers cannot be forwarded"
  );
});

test("URLs del servicio: /stream-proxy y /fetch conservan url y cabeceras en query", () => {
  const sourceUrl = "https://cdn.example.com/live/master.m3u8?token=abc&quality=hd";
  const headers = {
    Referer: "https://player.example/watch",
    "X-Nuvio-Test": "custom value",
    Cookie: "sid=1",
    Range: "bytes=0-99"
  };
  const proxyUrl = buildPlaybackHeadersProxyUrl("http://127.0.0.1:29217", sourceUrl, headers);
  assert.ok(proxyUrl.startsWith("http://127.0.0.1:29217/stream-proxy?"));
  const parsed = new URL(proxyUrl);
  assert.equal(parsed.pathname, "/stream-proxy");
  assert.equal(parsed.searchParams.get("url"), sourceUrl);
  assert.deepEqual(decodeProxiedUrl(proxyUrl, null, null).headers, {
    Referer: "https://player.example/watch",
    "X-Nuvio-Test": "custom value",
    Cookie: "sid=1"
  });
  assert.equal(isPlaybackHeadersProxyUrl(proxyUrl), true);

  const fetchUrl = buildPlaybackHeadersFetchUrl("http://127.0.0.1:29217", sourceUrl, {
    Referer: "https://player.example/watch"
  });
  assert.ok(fetchUrl.startsWith("http://127.0.0.1:29217/fetch?"));
  assert.equal(isPlaybackHeadersProxyUrl(fetchUrl), true);
  assert.deepEqual(decodeProxiedUrl(fetchUrl, null, null), {
    url: sourceUrl,
    headers: { Referer: "https://player.example/watch" }
  });
  assert.equal(isPlaybackHeadersProxyUrl("https://cdn.example.com/stream-proxy?url=x"), false);
  assert.equal(isPlaybackHeadersProxyUrl("http://127.0.0.1:29217/proxy/abc/x"), false);

  // El servicio local decodifica la misma query que genera el reproductor.
  const route = service.parseProxyQuery(`${parsed.pathname}${parsed.search}`);
  assert.ok(route);
  assert.equal(route.target, sourceUrl);
  assert.deepEqual(
    { ...route.headers },
    {
      Referer: "https://player.example/watch",
      "X-Nuvio-Test": "custom value",
      Cookie: "sid=1"
    }
  );
});

test("reescritura M3U8: líneas, URI= y playlists anidadas relativas/absolutas", () => {
  const headers = { Referer: "https://player.example/watch", "X-Nuvio-Test": "custom value" };
  const localOrigin = "http://127.0.0.1:29217";
  const baseUrl = "https://cdn.example.test/live/master.m3u8?token=1";
  const manifest = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="es",URI="audio/es.m3u8"',
    "#EXT-X-STREAM-INF:BANDWIDTH=800000",
    "video/720p.m3u8?token=1",
    '#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example.test/key.bin"',
    '#EXT-X-MAP:URI="data:application/octet-stream;base64,AAAA"',
    "#EXTINF:6.0,",
    "/absolute/segment.ts"
  ].join("\n");
  const rewritten = service.rewriteManifest(manifest, baseUrl, headers, localOrigin);
  const lines = rewritten.split("\n");
  assert.equal(lines[0], "#EXTM3U");

  const audioUri = lines[1].match(/URI="([^"]+)"/)?.[1];
  assert.deepEqual(decodeProxiedUrl(audioUri, localOrigin, "/stream-proxy"), {
    url: "https://cdn.example.test/live/audio/es.m3u8",
    headers
  });
  assert.deepEqual(decodeProxiedUrl(lines[3], localOrigin, "/stream-proxy"), {
    url: "https://cdn.example.test/live/video/720p.m3u8?token=1",
    headers
  });
  const keyUri = lines[4].match(/URI="([^"]+)"/)?.[1];
  assert.deepEqual(decodeProxiedUrl(keyUri, localOrigin, "/stream-proxy"), {
    url: "https://keys.example.test/key.bin",
    headers
  });
  assert.equal(lines[5], '#EXT-X-MAP:URI="data:application/octet-stream;base64,AAAA"');
  assert.deepEqual(decodeProxiedUrl(lines[7], localOrigin, "/stream-proxy"), {
    url: "https://cdn.example.test/absolute/segment.ts",
    headers
  });

  // Una URL ya reescrita no se vuelve a envolver.
  const alreadyProxied = service.rewriteManifest(lines[3], baseUrl, headers, localOrigin);
  assert.equal(alreadyProxied, lines[3]);
});

test("servicio local: loopback, ping, validación y bloqueo de destinos privados", async () => {
  assert.equal(service.isLoopbackAddress("127.0.0.1"), true);
  assert.equal(service.isLoopbackAddress("::1"), true);
  assert.equal(service.isLoopbackAddress("::ffff:127.0.0.1"), true);
  assert.equal(service.isLoopbackAddress("192.168.1.77"), false);

  const blocked = [
    ["http://127.0.0.1/secret", 403],
    ["http://localhost/secret", 403],
    ["http://192.168.1.77/x", 403],
    ["http://10.0.0.1/x", 403],
    ["http://169.254.169.254/latest/meta-data", 403],
    ["http://172.16.0.1/x", 403],
    ["http://100.64.0.1/x", 403],
    ["http://[::1]/x", 403],
    ["http://user:pass@example.com/x", 400],
    ["file:///etc/passwd", 400],
    ["not-a-url", 400]
  ];
  for (const [url, statusCode] of blocked) {
    await new Promise((resolve) => {
      service.validateTargetUrl(url, (error) => {
        assert.ok(error, `Debe bloquear ${url}`);
        assert.equal(error.statusCode, statusCode, `Estado para ${url}`);
        resolve();
      });
    });
  }
  await new Promise((resolve, reject) => {
    service.validateTargetUrl("http://93.184.216.34/video.m3u8", (error, parsed, address) => {
      try {
        assert.equal(error, null);
        assert.equal(parsed.hostname, "93.184.216.34");
        assert.equal(address, "93.184.216.34");
        resolve();
      } catch (assertionError) {
        reject(assertionError);
      }
    });
  });

  const local = await startLoopbackServer(service.handleRequest);
  try {
    const ping = await fetch(`${local.baseUrl}/ping`);
    assert.equal(ping.status, 200);
    assert.deepEqual(await ping.json(), { ok: true });
    assert.equal(ping.headers.get("access-control-allow-origin"), "*");

    const preflight = await fetch(`${local.baseUrl}/fetch`, {
      method: "OPTIONS",
      headers: { "Access-Control-Request-Headers": "range, referer" }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-headers"), "range, referer");

    const blockedResponse = await fetch(
      `${local.baseUrl}/stream-proxy?url=${encodeURIComponent("http://127.0.0.1:9/x")}`
    );
    assert.equal(blockedResponse.status, 403);

    const missingUrl = await fetch(`${local.baseUrl}/fetch`);
    assert.equal(missingUrl.status, 400);

    const badHeaders = await fetch(
      `${local.baseUrl}/fetch?url=${encodeURIComponent("https://cdn.example.test/x")}&headers=not-json`
    );
    assert.equal(badHeaders.status, 400);

    const blockedScheme = await fetch(
      `${local.baseUrl}/stream-proxy?url=${encodeURIComponent("file:///etc/passwd")}`
    );
    assert.equal(blockedScheme.status, 400);

    const method = await fetch(
      `${local.baseUrl}/stream-proxy?url=https%3A%2F%2Fcdn.example.test%2Fx`,
      {
        method: "POST"
      }
    );
    assert.equal(method.status, 405);

    const tooLargeStatus = await new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: "127.0.0.1",
          port: local.port,
          path: "/fetch?url=https%3A%2F%2Fcdn.example.test%2Fx",
          method: "POST",
          headers: { "Content-Length": String(service._constants.MAX_REQUEST_BODY_BYTES + 1) }
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        }
      );
      request.on("error", reject);
      request.end();
    });
    assert.equal(tooLargeStatus, 413);

    const missing = await fetch(`${local.baseUrl}/nope`);
    assert.equal(missing.status, 404);
  } finally {
    await local.close();
  }
});

test("/fetch: cabeceras declaradas, Range, CORS y límite de 4 MB", async () => {
  const { service: fakeService, calls } = loadServiceWithFakeUpstream(({ options }) => {
    if (options.headers.Host === "cdn.example.test" && options.path === "/data.json") {
      if (options.headers.Range) {
        return {
          status: 206,
          headers: {
            "content-type": "application/json",
            "content-range": "bytes 0-4/11",
            "content-length": "5"
          },
          body: '{"ok"'
        };
      }
      return {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength('{"ok":true}'))
        },
        body: '{"ok":true}'
      };
    }
    if (options.headers.Host === "cdn.example.test" && options.path === "/too-big") {
      return {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
        body: Buffer.alloc(fakeService._constants.MAX_FETCH_BODY_BYTES + 1, 0x61)
      };
    }
    return { status: 404, headers: { "content-type": "text/plain" }, body: "missing" };
  });
  const local = await startLoopbackServer(fakeService.handleRequest);
  const headers = {
    Referer: "https://player.example/watch",
    Authorization: "Bearer test-token",
    "X-Nuvio-Test": "42"
  };
  try {
    const dataUrl = buildPlaybackHeadersFetchUrl(
      local.baseUrl,
      "https://cdn.example.test/data.json",
      headers
    );
    const response = await fetch(dataUrl);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.equal(await response.text(), '{"ok":true}');
    const firstCall = calls[0];
    assert.equal(firstCall.moduleName, "https");
    assert.equal(firstCall.options.hostname, "93.184.216.34");
    assert.equal(firstCall.options.servername, "cdn.example.test");
    assert.equal(firstCall.options.headers.Host, "cdn.example.test");
    assert.equal(firstCall.options.headers.Referer, "https://player.example/watch");
    assert.equal(firstCall.options.headers.Authorization, "Bearer test-token");
    assert.equal(firstCall.options.headers["X-Nuvio-Test"], "42");
    assert.equal(firstCall.options.headers["accept-encoding"], undefined);

    const rangeResponse = await fetch(dataUrl, { headers: { Range: "bytes=0-4" } });
    assert.equal(rangeResponse.status, 206);
    assert.equal(rangeResponse.headers.get("content-range"), "bytes 0-4/11");
    assert.equal(rangeResponse.headers.get("accept-ranges"), null);
    assert.equal(await rangeResponse.text(), '{"ok"');
    assert.equal(calls[1].options.headers.Range, "bytes=0-4");

    const bigUrl = buildPlaybackHeadersFetchUrl(
      local.baseUrl,
      "https://cdn.example.test/too-big",
      headers
    );
    const bigResponse = await fetch(bigUrl);
    assert.equal(bigResponse.status, 413);
    assert.match((await bigResponse.json()).error, /too large/i);
  } finally {
    await local.close();
  }
});

test("/stream-proxy: reescritura M3U8 anidada, streaming binario y Range", async () => {
  let releaseSecondChunk = null;
  const secondChunkGate = new Promise((resolve) => {
    releaseSecondChunk = resolve;
  });
  const headers = {
    Referer: "https://player.example/watch",
    "X-Nuvio-Test": "custom value"
  };
  const { service: fakeService, calls } = loadServiceWithFakeUpstream(({ options }) => {
    const host = options.headers.Host;
    if (host === "cdn.example.test" && options.path === "/live/master.m3u8") {
      return {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" },
        body: [
          "#EXTM3U",
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="es",URI="audio/es.m3u8"',
          '#EXT-X-STREAM-INF:BANDWIDTH=800000,AUDIO="aud"',
          "video/720p.m3u8?token=1"
        ].join("\n")
      };
    }
    if (host === "cdn.example.test" && options.path === "/live/video/720p.m3u8?token=1") {
      return {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" },
        body: ["#EXTM3U", "#EXT-X-TARGETDURATION:6", "#EXTINF:6.0,", "seg-1.ts"].join("\n")
      };
    }
    if (host === "cdn.example.test" && options.path === "/live/video/seg-1.ts") {
      const range = options.headers.Range;
      if (range === "bytes=0-1") {
        return {
          status: 206,
          headers: {
            "content-type": "video/mp2t",
            "content-range": "bytes 0-1/4",
            "content-length": "2"
          },
          body: Buffer.from([0x47, 0x40])
        };
      }
      return {
        status: 200,
        headers: { "content-type": "video/mp2t", "content-length": "4" },
        body: Buffer.from([0x47, 0x40, 0x41, 0x42])
      };
    }
    if (host === "cdn.example.test" && options.path === "/pipe.bin") {
      return {
        status: 200,
        headers: { "content-type": "video/mp2t" },
        streamGate: secondChunkGate,
        firstChunk: Buffer.from("A"),
        lastChunk: Buffer.from("B")
      };
    }
    return { status: 404, headers: { "content-type": "text/plain" }, body: "missing" };
  });
  const local = await startLoopbackServer(fakeService.handleRequest);
  try {
    const masterUrl = buildPlaybackHeadersProxyUrl(
      local.baseUrl,
      "https://cdn.example.test/live/master.m3u8",
      headers
    );
    const masterResponse = await fetch(masterUrl);
    assert.equal(masterResponse.status, 200);
    const masterText = await masterResponse.text();
    const masterLines = masterText.split("\n");
    assert.match(masterLines[1], /URI="http:\/\/127\.0\.0\.1:\d+\/stream-proxy\?/);
    const audioProxyUrl = masterLines[1].match(/URI="([^"]+)"/)[1];
    assert.deepEqual(decodeProxiedUrl(audioProxyUrl, local.baseUrl), {
      url: "https://cdn.example.test/live/audio/es.m3u8",
      headers
    });
    assert.equal(new URL(masterLines[3]).pathname, "/stream-proxy");
    const nestedPlaylistUrl = masterLines[3];
    assert.deepEqual(decodeProxiedUrl(nestedPlaylistUrl, local.baseUrl), {
      url: "https://cdn.example.test/live/video/720p.m3u8?token=1",
      headers
    });

    const nestedResponse = await fetch(nestedPlaylistUrl);
    assert.equal(nestedResponse.status, 200);
    const nestedLines = (await nestedResponse.text()).split("\n");
    assert.equal(new URL(nestedLines[3]).pathname, "/stream-proxy");
    assert.deepEqual(decodeProxiedUrl(nestedLines[3], local.baseUrl), {
      url: "https://cdn.example.test/live/video/seg-1.ts",
      headers
    });

    const rangeResponse = await fetch(nestedLines[3], { headers: { Range: "bytes=0-1" } });
    assert.equal(rangeResponse.status, 206);
    assert.equal(rangeResponse.headers.get("content-range"), "bytes 0-1/4");
    assert.equal(rangeResponse.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(Array.from(new Uint8Array(await rangeResponse.arrayBuffer())), [0x47, 0x40]);
    const segmentCall = calls.find((call) => call.options.path === "/live/video/seg-1.ts");
    assert.equal(segmentCall.options.headers.Range, "bytes=0-1");
    assert.equal(segmentCall.options.headers.Referer, "https://player.example/watch");
    assert.equal(segmentCall.options.headers["X-Nuvio-Test"], "custom value");
    assert.equal(segmentCall.options.headers.Host, "cdn.example.test");

    // El cuerpo binario se envía en streaming: el primer trozo se lee antes de
    // que el upstream termine la respuesta.
    const pipeUrl = buildPlaybackHeadersProxyUrl(
      local.baseUrl,
      "https://cdn.example.test/pipe.bin",
      headers
    );
    const pipeResponse = await fetch(pipeUrl);
    assert.equal(pipeResponse.status, 200);
    const reader = pipeResponse.body.getReader();
    const firstRead = await Promise.race([
      reader.read(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("streaming body buffered")), 1500)
      )
    ]);
    assert.deepEqual(Array.from(firstRead.value || []), [0x41]);
    releaseSecondChunk();
    const secondRead = await reader.read();
    assert.deepEqual(Array.from(secondRead.value || []), [0x42]);
    assert.equal((await reader.read()).done, true);
  } finally {
    releaseSecondChunk?.();
    await local.close();
  }
});

test("redirecciones: límite de saltos y bloqueo de destino privado", async () => {
  {
    const { service: fakeService, calls } = loadServiceWithFakeUpstream(({ options }) => {
      if (calls.length > 10) {
        return { status: 200, headers: { "content-type": "text/plain" }, body: "loop" };
      }
      return {
        status: 302,
        headers: { location: `https://cdn.example.test${options.path}` }
      };
    });
    const local = await startLoopbackServer(fakeService.handleRequest);
    try {
      const response = await fetch(
        buildPlaybackHeadersProxyUrl(local.baseUrl, "https://cdn.example.test/redirect-loop", {})
      );
      assert.equal(response.status, 502);
      assert.match((await response.json()).error, /too many redirects/i);
      assert.equal(calls.length, fakeService._constants.MAX_REDIRECTS + 1);
    } finally {
      await local.close();
    }
  }
  {
    const { service: fakeService, calls } = loadServiceWithFakeUpstream(() => ({
      status: 302,
      headers: { location: "https://internal.example.test/private" }
    }));
    const local = await startLoopbackServer(fakeService.handleRequest);
    try {
      const response = await fetch(
        buildPlaybackHeadersProxyUrl(local.baseUrl, "https://public.example.test/redirect", {})
      );
      assert.equal(response.status, 403);
      assert.match((await response.json()).error, /redirect blocked/i);
      assert.equal(calls.length, 1);
    } finally {
      await local.close();
    }
  }
});

test("Tizen 3.0 arranca el servicio primero por tizen.application.launch", () => {
  assert.deepEqual(getTizenPlaybackHeadersStartMethods({ tizenMajorVersion: 3 }), [
    "tizen-application-launch",
    "tizen-application-control-default",
    "wrt-service"
  ]);
  assert.equal(getTizenPlaybackHeadersStartMethods({ tizenMajorVersion: 5 })[0], "wrt-service");
});

test("resolve reescribe a 127.0.0.1:29217/stream-proxy cuando el servicio responde", async () => {
  const originalFetch = globalThis.fetch;
  const originalTizen = globalThis.tizen;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true })
    };
  };
  delete globalThis.tizen;
  try {
    const result = await TizenPlaybackProxy.resolve(
      "https://cdn.example.com/stream/index.m3u8?x=1",
      { Referer: "https://player.example/", Cookie: "sid=1" },
      { playbackEngine: "hls.js" }
    );
    assert.equal(result.status, "success");
    assert.equal(result.proxied, true);
    assert.equal(result.baseUrl, "http://127.0.0.1:29217");
    const proxyUrl = new URL(result.url);
    assert.equal(proxyUrl.origin, "http://127.0.0.1:29217");
    assert.equal(proxyUrl.pathname, "/stream-proxy");
    assert.equal(proxyUrl.searchParams.get("url"), "https://cdn.example.com/stream/index.m3u8?x=1");
    assert.deepEqual(JSON.parse(proxyUrl.searchParams.get("headers")), {
      Referer: "https://player.example/",
      Cookie: "sid=1"
    });
    assert.ok(calls.some((url) => url.endsWith("/ping")));
    assert.deepEqual(result.headerNames, ["Referer", "Cookie"]);

    const direct = await TizenPlaybackProxy.resolve(
      "https://cdn.example.com/stream/index.m3u8",
      { Cookie: "sid=1", "User-Agent": "Nuvio" },
      { playbackEngine: "tizen-avplay" }
    );
    assert.equal(direct.status, "not-required");
    assert.equal(direct.proxied, false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalTizen === undefined) {
      delete globalThis.tizen;
    } else {
      globalThis.tizen = originalTizen;
    }
  }
});

test("degradación: sin servicio el proxy devuelve unavailable y no toca la URL", async () => {
  const originalFetch = globalThis.fetch;
  const originalTizen = globalThis.tizen;
  globalThis.fetch = async () => {
    throw new Error("connection refused");
  };
  globalThis.tizen = {
    application: {
      launch(_serviceId, _onSuccess, onError) {
        onError(new Error("launch denied"));
      }
    }
  };
  try {
    const sourceUrl = "https://cdn.example.com/stream/index.m3u8";
    const result = await TizenPlaybackProxy.resolve(
      sourceUrl,
      { Referer: "https://player.example/" },
      { playbackEngine: "hls.js" }
    );
    assert.equal(result.status, "unavailable");
    assert.equal(result.proxied, false);
    assert.equal(result.url, sourceUrl);
    assert.match(result.detail, /launch denied|unavailable/i);

    const started = await TizenPlaybackHeadersService.ensureStarted();
    assert.notEqual(started.status, "success");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalTizen === undefined) {
      delete globalThis.tizen;
    } else {
      globalThis.tizen = originalTizen;
    }
  }
});

test("/stats: solo loopback, contadores y /ping exacto sin Agent en transporte falso", async () => {
  const { service: fakeService, calls } = loadServiceWithFakeUpstream(({ options }) => ({
    status: 200,
    headers: { "content-type": "application/json" },
    body: Buffer.from(JSON.stringify({ path: options.path }))
  }));
  const local = await startLoopbackServer(fakeService.handleRequest);
  try {
    const ping = await fetch(`${local.baseUrl}/ping`);
    assert.equal(ping.status, 200);
    assert.deepEqual(await ping.json(), { ok: true });

    const statsBefore = await (await fetch(`${local.baseUrl}/stats`)).json();
    assert.equal(statsBefore.ok, true);
    assert.equal(statsBefore.stats.proxyRequests, 0);
    assert.equal(statsBefore.stats.keepAliveHttp, false);
    assert.equal(statsBefore.stats.keepAliveHttps, false);

    const proxied = await fetch(
      buildPlaybackHeadersFetchUrl(local.baseUrl, "https://cdn.example.test/one.json", {
        Referer: "https://player.example/watch"
      })
    );
    assert.equal(proxied.status, 200);
    assert.equal(await proxied.text(), '{"path":"/one.json"}');
    assert.equal(
      calls[0].options.agent,
      undefined,
      "sin Agent en el transporte falso no se inyecta agent"
    );

    const stats = fakeService.getStats();
    assert.equal(stats.proxyRequests, 1);
    assert.equal(stats.fetchRequests, 1);
    assert.equal(stats.streamRequests, 0);
    assert.equal(stats.upstreamRequests, 1);
    assert.equal(stats.completed, 1);
    assert.equal(stats.failed, 0);
    assert.equal(stats.activeExchanges, 0);
    assert.equal(stats.maxActiveExchanges, 1);

    const nonLoopback = new EventEmitter();
    nonLoopback.headersSent = false;
    nonLoopback.statusCode = 0;
    nonLoopback.body = "";
    nonLoopback.writeHead = (code) => {
      nonLoopback.statusCode = code;
      nonLoopback.headersSent = true;
    };
    nonLoopback.end = (chunk) => {
      if (chunk) nonLoopback.body += String(chunk);
    };
    fakeService.handleRequest(
      {
        socket: { remoteAddress: "192.168.1.5" },
        headers: {},
        url: "/stats",
        method: "GET",
        resume() {}
      },
      nonLoopback
    );
    assert.equal(nonLoopback.statusCode, 403);
    assert.equal(fakeService.getStats().blocked, 1);
  } finally {
    await local.close();
  }
});

test("keep-alive: Agent reutilizado con opciones acotadas y destruido en onStop", async () => {
  const {
    service: fakeService,
    calls,
    agents
  } = loadServiceWithFakeUpstream(
    () => ({
      status: 200,
      headers: { "content-type": "application/json" },
      body: '{"ok":true}'
    }),
    { withAgent: true }
  );
  const local = await startLoopbackServer(fakeService.handleRequest);
  try {
    for (const name of ["a.json", "b.json"]) {
      const response = await fetch(
        buildPlaybackHeadersFetchUrl(local.baseUrl, `https://cdn.example.test/${name}`, {})
      );
      assert.equal(response.status, 200);
      await response.text();
    }
    assert.equal(calls.length, 2);
    assert.ok(calls[0].options.agent);
    assert.equal(
      calls[0].options.agent,
      calls[1].options.agent,
      "mismo Agent keep-alive por transporte"
    );
    assert.equal(agents.length, 1);
    assert.equal(agents[0].options.keepAlive, true);
    assert.equal(agents[0].options.maxSockets, fakeService._constants.MAX_SOCKETS);
    assert.equal(agents[0].options.maxFreeSockets, fakeService._constants.MAX_FREE_SOCKETS);
    assert.equal(agents[0].options.keepAliveMsecs, fakeService._constants.KEEP_ALIVE_MSECS);
    assert.equal(fakeService.getStats().keepAliveHttps, true);
    assert.equal(fakeService.getStats().completed, 2);
    assert.equal(fakeService.getStats().activeExchanges, 0);

    fakeService.onStop();
    assert.equal(agents[0].destroyed, true);
    assert.equal(fakeService.getStats().keepAliveHttps, false);
  } finally {
    await local.close();
  }
});

test("cliente que aborta un stream: destruye incoming, limpia exchange y contabiliza aborted", async () => {
  let release = null;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { service: fakeService, calls } = loadServiceWithFakeUpstream(() => ({
    status: 200,
    headers: { "content-type": "video/mp2t" },
    streamGate: gate,
    firstChunk: Buffer.from("A"),
    lastChunk: Buffer.from("B")
  }));
  const local = await startLoopbackServer(fakeService.handleRequest);
  try {
    const response = await fetch(
      buildPlaybackHeadersProxyUrl(local.baseUrl, "https://cdn.example.test/live/segment.ts", {})
    );
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    const first = await reader.read();
    assert.deepEqual(Array.from(first.value || []), [0x41]);
    await reader.cancel();
    release();

    const deadline = Date.now() + 2000;
    let stats = fakeService.getStats();
    while (stats.activeExchanges !== 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      stats = fakeService.getStats();
    }
    assert.equal(stats.activeExchanges, 0);
    assert.ok(stats.aborted >= 1);
    assert.equal(stats.maxActiveExchanges, 1);
    assert.equal(calls.length, 1);
  } finally {
    release();
    await local.close();
  }
});
