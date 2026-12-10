/**
 * Community provider worker for Tizen 3.0 (classic Web Worker, no QuickJS).
 *
 * The runtime executes a provider whose contract is
 * `module.exports.getStreams(tmdbId, mediaType, season, episode)`.
 * `cheerio` and `crypto-js` are provided through the module wrapper exactly
 * like the measured POC (`C:\Users\ignac\poc-es5-scraper`), and every network
 * call is forwarded to the page through the XHR bridge so the worker never
 * depends on `fetch` support in Chromium 47.
 *
 * Protocol (page -> worker):
 *   { type: "run", requestId, code, providerName, args, settings }
 *   { type: "fetch-result", fetchId, ok, status, statusText, body, headers, error, url }
 * Worker -> page:
 *   { type: "fetch", fetchId, url, options }
 *   { type: "done", requestId, results, durationMs }
 *   { type: "error", requestId, error }
 */
import * as CheerioModule from "cheerio/slim";
import CryptoJS from "crypto-js";

var workerScope = typeof self !== "undefined" ? self : globalThis;
// `cheerio/slim` only exports named helpers; providers call `cheerio.load()`
// (the measured POC did the same), so the namespace itself is the module.
var cheerio = CheerioModule;
var pendingFetches = Object.create(null);
var nextFetchId = 1;
var activeRequestId = null;

function post(message) {
  try {
    workerScope.postMessage(message);
  } catch (_) {
    // Nothing else can be done if the page is already gone.
  }
}

function providerConsole(providerName) {
  var prefix = "[es5:" + String(providerName || "provider") + "]";
  function forward(level) {
    return function () {
      try {
        var target = workerScope.console && workerScope.console[level];
        if (typeof target === "function") {
          var args = Array.prototype.slice.call(arguments);
          args.unshift(prefix);
          target.apply(workerScope.console, args);
        }
      } catch (_) {
        // Logging must never break a provider.
      }
    };
  }
  return {
    log: forward("log"),
    info: forward("info"),
    warn: forward("warn"),
    error: forward("error"),
    debug: forward("debug")
  };
}

function headerValue(headers, name) {
  if (!headers) return null;
  var target = String(name || "").toLowerCase();
  var keys = Object.keys(headers);
  for (var i = 0; i < keys.length; i += 1) {
    if (String(keys[i]).toLowerCase() === target) return String(headers[keys[i]]);
  }
  return null;
}

function makeResponse(message) {
  var body = message && message.body != null ? String(message.body) : "";
  var status = Number(message && message.status) || 0;
  var headers = (message && message.headers) || {};
  return {
    ok: status >= 200 && status < 300,
    status: status,
    statusText: String((message && message.statusText) || ""),
    url: String((message && message.url) || ""),
    headers: {
      get: function (name) {
        return headerValue(headers, name);
      }
    },
    text: function () {
      return Promise.resolve(body);
    },
    json: function () {
      return new Promise(function (resolve, reject) {
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    },
    clone: function () {
      return makeResponse(message);
    },
    arrayBuffer: function () {
      return Promise.resolve(new ArrayBuffer(0));
    }
  };
}

function normalizeHeaders(value) {
  var out = {};
  if (!value) return out;
  if (typeof value.forEach === "function" && !Array.isArray(value)) {
    value.forEach(function (headerValue, headerName) {
      out[String(headerName)] = String(headerValue);
    });
    return out;
  }
  Object.keys(value).forEach(function (key) {
    if (value[key] != null) out[String(key)] = String(value[key]);
  });
  return out;
}

function bridgedFetch(input, init) {
  var url = typeof input === "string" ? input : String((input && input.url) || input || "");
  var options = init || {};
  var fetchId = "f" + nextFetchId;
  nextFetchId += 1;
  return new Promise(function (resolve, reject) {
    pendingFetches[fetchId] = { resolve: resolve, reject: reject };
    post({
      type: "fetch",
      requestId: activeRequestId,
      fetchId: fetchId,
      url: url,
      options: {
        method: String(options.method || "GET").toUpperCase(),
        headers: normalizeHeaders(options.headers),
        body: options.body == null ? null : String(options.body),
        timeoutMs: Number(options.timeoutMs) || 0
      }
    });
  });
}

function safeResults(value, limit) {
  if (!Array.isArray(value)) return [];
  var capped = value.slice(0, limit);
  try {
    return JSON.parse(JSON.stringify(capped));
  } catch (_) {
    var out = [];
    for (var i = 0; i < capped.length && out.length < limit; i += 1) {
      var entry = capped[i];
      if (!entry || typeof entry !== "object") continue;
      var copy = {};
      [
        "name",
        "title",
        "description",
        "url",
        "quality",
        "size",
        "language",
        "provider",
        "type",
        "mimeType",
        "infoHash",
        "fileIdx",
        "externalUrl"
      ].forEach(function (key) {
        if (entry[key] != null) copy[key] = entry[key];
      });
      if (entry.headers && typeof entry.headers === "object") copy.headers = entry.headers;
      out.push(copy);
    }
    return out;
  }
}

function errorText(error) {
  if (!error) return "Unknown provider error";
  return String(error && error.message ? error.message : error);
}

function runProvider(data) {
  var requestId = data.requestId;
  activeRequestId = requestId;
  var startedAt = Date.now();
  var settings = data.settings && typeof data.settings === "object" ? data.settings : {};
  var args = data.args && typeof data.args === "object" ? data.args : {};
  var providerName = String(data.providerName || "provider");

  workerScope.global = workerScope;
  workerScope.SCRAPER_SETTINGS = settings;

  function requireModule(name) {
    var normalized = String(name || "");
    if (
      normalized === "cheerio" ||
      normalized === "cheerio-without-node-native" ||
      normalized === "cheerio/slim"
    ) {
      return cheerio;
    }
    if (normalized === "crypto-js") {
      return CryptoJS;
    }
    throw new Error("Unsupported module in the ES5 provider runtime: " + normalized);
  }

  try {
    var code = String(data.code || "");
    if (!code.trim()) throw new Error("Provider code is empty");
    var providerModule = { exports: {} };
    var factory;
    try {
      factory = new Function(
        "require",
        "module",
        "exports",
        "global",
        "self",
        "window",
        "fetch",
        "console",
        code +
          "\n//# sourceURL=nuvio-es5-provider-" +
          providerName.replace(/[^\w.-]+/g, "_") +
          ".js"
      );
    } catch (compileError) {
      // The page runtime uses this marker to decide whether an on-device
      // transpile can help (BB1 layer 2). A runtime SyntaxError, like an
      // unsupported RegExp flag, is not a compile error.
      post({
        type: "error",
        requestId: requestId,
        error: errorText(compileError),
        errorName: String((compileError && compileError.name) || "SyntaxError"),
        phase: "compile",
        durationMs: Date.now() - startedAt
      });
      return Promise.resolve();
    }
    factory(
      requireModule,
      providerModule,
      providerModule.exports,
      workerScope,
      workerScope,
      workerScope,
      bridgedFetch,
      providerConsole(providerName)
    );

    var api = providerModule.exports;
    if (typeof api === "function" && typeof api.getStreams !== "function") {
      api = { getStreams: api };
    }
    if (!api || typeof api.getStreams !== "function") {
      throw new Error("Provider does not export getStreams()");
    }
    return Promise.resolve(
      api.getStreams(args.tmdbId, args.mediaType, args.season, args.episode)
    ).then(function (streams) {
      post({
        type: "done",
        requestId: requestId,
        results: safeResults(streams, 150),
        durationMs: Date.now() - startedAt
      });
    });
  } catch (error) {
    post({
      type: "error",
      requestId: requestId,
      error: errorText(error),
      errorName: String((error && error.name) || "Error"),
      phase: "runtime",
      durationMs: Date.now() - startedAt
    });
    return Promise.resolve();
  }
}

workerScope.onmessage = function (event) {
  var data = (event && event.data) || {};
  if (data.type === "fetch-result") {
    var pending = pendingFetches[data.fetchId];
    if (!pending) return;
    delete pendingFetches[data.fetchId];
    if (data.error) pending.reject(new Error(String(data.error)));
    else pending.resolve(makeResponse(data));
    return;
  }
  if (data.type === "run") {
    runProvider(data).catch(function (error) {
      post({ type: "error", requestId: data.requestId, error: errorText(error) });
    });
  }
};
