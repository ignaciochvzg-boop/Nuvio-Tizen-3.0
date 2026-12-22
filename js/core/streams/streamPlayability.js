// Playability classification for the stream list (Tizen 3.0 / Chromium 47).
//
// classifyStream() is synchronous and offline: it only inspects the shape the
// addon already reported (url, filename hints, codec and resolution text).
// probeStreamUrl() is the optional network check behind the "Full" hide mode:
// a two-byte Range GET that reads the response headers and aborts the body, so
// one dead link costs a header round-trip instead of a download.

const UNSUPPORTED_EXT = /\.(iso|rar|zip|7z|wmv|avi|flv|divx|vob|img)(\?|#|$)/i;
const BAD_CONTENT_TYPE = /^(text\/html|application\/json|text\/plain)/i;
const DEAD_STATUS = { 404: true, 410: true, 451: true, 500: true, 502: true, 503: true, 504: true };

// "BASIC" applies the offline rules only. "FULL" also probes every visible
// http(s) link. "DISABLED" keeps the legacy list untouched.
export const STREAM_PLAYABILITY_MODES = ["DISABLED", "BASIC", "FULL"];

export function normalizeStreamPlayabilityMode(value) {
  const normalized = String(value || "")
    .trim()
    .toUpperCase();
  return STREAM_PLAYABILITY_MODES.includes(normalized) ? normalized : "FULL";
}

// options.resolvable marks a stream that carries no url of its own but is
// resolved at play time (media server, debrid, ytId, P2P). flattenStreams()
// passes true because it already ran those resolvers' listing checks; without
// the hint a bare infoHash stream classifies as "no" (torrent-only).
export function classifyStream(stream, caps = {}, options = {}) {
  const url = String((stream && stream.url) || "");
  if (!url) {
    if (options.resolvable === true) {
      return { verdict: "maybe", reason: "resolvable" };
    }
    if (stream && stream.infoHash) {
      return { verdict: "no", reason: "torrent-only" };
    }
    if (
      stream &&
      (stream.ytId || stream.clientResolve || (stream.raw && stream.raw.clientResolve))
    ) {
      return { verdict: "maybe", reason: "resolvable" };
    }
    return { verdict: "no", reason: "no-url" };
  }
  if (options.resolvable === true && (/^magnet:/i.test(url) || stream.infoHash)) {
    return { verdict: "maybe", reason: "resolvable" };
  }
  if (!/^https?:\/\//i.test(url)) {
    return { verdict: "no", reason: "scheme" };
  }
  const hints = (stream && stream.behaviorHints) || {};
  const fileName = String(hints.filename || url.split("?")[0]);
  if (UNSUPPORTED_EXT.test(fileName)) {
    return { verdict: "no", reason: "container" };
  }
  const label = [stream.name, stream.title, stream.description, hints.filename].join(" ");
  if (/\bAV1\b/i.test(label)) {
    return { verdict: "no", reason: "codec-av1" };
  }
  if (caps.uhd === false && /\b(2160p|4k|uhd)\b/i.test(label)) {
    return { verdict: "no", reason: "resolution" };
  }
  return { verdict: "maybe", reason: "needs-probe" };
}

// Reads the panel capability used by classifyStream. A missing or throwing
// productinfo API leaves uhd undefined, which never filters by resolution.
export function getStreamPlayabilityCaps(runtime = globalThis) {
  const caps = {};
  try {
    const productInfo = runtime && runtime.webapis && runtime.webapis.productinfo;
    if (productInfo && typeof productInfo.isUdPanelSupported === "function") {
      caps.uhd = Boolean(productInfo.isUdPanelSupported());
    }
  } catch (_) {
    // productinfo is optional; without it resolution filtering stays off.
  }
  return caps;
}

export function probeStreamUrl(url, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (verdict, status, contentType) => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        xhr.abort();
      } catch (error) {
        // already closed
      }
      resolve({
        verdict,
        status,
        contentType: contentType || "",
        elapsedMs: Date.now() - startedAt
      });
    };
    try {
      xhr.open("GET", url, true);
      xhr.setRequestHeader("Range", "bytes=0-1");
      xhr.timeout = timeoutMs;
      xhr.onreadystatechange = () => {
        if (xhr.readyState !== 2) {
          return; // headers in; never download the body
        }
        const status = xhr.status;
        const contentType = xhr.getResponseHeader("Content-Type") || "";
        if (DEAD_STATUS[status]) {
          return finish("dead", status, contentType);
        }
        if ((status === 200 || status === 206) && BAD_CONTENT_TYPE.test(contentType)) {
          return finish("dead", status, contentType); // error page in disguise
        }
        if (status === 200 || status === 206) {
          return finish("ok", status, contentType);
        }
        return finish("unknown", status, contentType); // 401/403/405/416... inconclusive
      };
      xhr.onerror = () => {
        // A fast network failure (DNS/refused) is a dead link; a slow one is
        // inconclusive because the server may simply be struggling.
        const fast = Date.now() - startedAt < timeoutMs - 500;
        finish(fast ? "dead" : "unknown", 0, "");
      };
      xhr.ontimeout = () => finish("unknown", 0, "");
      xhr.send();
    } catch (error) {
      finish("unknown", 0, "");
    }
  });
}

export function createProbeQueue({ concurrency = 3, ttlMs = 600000, probe = probeStreamUrl } = {}) {
  const cache = new Map();
  const waiting = [];
  let running = 0;
  const settle = (job, result) => {
    cache.set(job.url, { result, at: Date.now() });
    running -= 1;
    job.resolve(result);
    pump();
  };
  const pump = () => {
    while (running < concurrency && waiting.length) {
      const job = waiting.shift();
      running += 1;
      Promise.resolve()
        .then(() => probe(job.url))
        .then(
          (result) => settle(job, result),
          () => settle(job, { verdict: "unknown", status: 0, contentType: "", elapsedMs: 0 })
        );
    }
  };
  return {
    check(url) {
      const hit = cache.get(url);
      if (hit && Date.now() - hit.at < ttlMs) {
        return Promise.resolve(hit.result);
      }
      return new Promise((resolve) => {
        waiting.push({ url, resolve });
        pump();
      });
    },
    size() {
      return cache.size;
    }
  };
}
