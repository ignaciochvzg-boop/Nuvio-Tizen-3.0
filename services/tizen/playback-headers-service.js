/* global module, require, process, Buffer, __dirname */
"use strict";

// Loopback-only playback header proxy for Nuvio on Tizen 3.0 (Chromium 47).
// Written from scratch for this fork; Node 4.4.3 compatible ES5.
//
// Endpoints (only reachable from a loopback socket and bound to 127.0.0.1):
//   GET /ping
//   GET /fetch?url=<encoded>&headers=<encoded JSON object>
//     Buffered generic fetch: follows validated redirects, forwards declared
//     headers and Range, caps the response body (4 MB) and the whole request
//     timeout. Meant for small text/JSON resources, not for media.
//   GET /stream-proxy?url=<encoded>&headers=<encoded JSON object>
//     Streaming proxy: follows validated redirects, forwards declared headers
//     and Range and pipes binary bodies. HLS playlists (M3U8) are buffered up
//     to 4 MB and rewritten so every segment, nested playlist and URI="..."
//     attribute points back to /stream-proxy with the same declared headers;
//     nested playlists are rewritten again when fetched.
//
// Both routes read the target URL and headers from the query string with no
// per-domain rules. Every hop (including redirects) is validated with
// dns.lookup: localhost, loopback, private, link-local, CGNAT and multicast
// destinations are blocked. An old Node runtime (Tizen 3.0) uses the CA bundle
// shipped with the WGT (services/plugin-ca.pem). TLS verification stays on.

var SERVICE_TAG = "[Nuvio PlaybackHeaders]";
var HOST = "127.0.0.1";
var PORT = 29217;
var MAX_REQUEST_BODY_BYTES = 64 * 1024;
var MAX_FETCH_BODY_BYTES = 4 * 1024 * 1024;
var MAX_MANIFEST_BODY_BYTES = 4 * 1024 * 1024;
var MAX_PROXY_URL_CHARS = 64 * 1024;
var MAX_DECLARED_HEADERS = 64;
var UPSTREAM_TIMEOUT_MS = 30000;
var MAX_REDIRECTS = 5;
var PEM_CERTIFICATE_PATTERN = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
var HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
var URI_ATTRIBUTE_PATTERN = /URI="([^"]*)"/g;
var LOCAL_HOST_PATTERN = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

var HOP_BY_HOP_HEADERS = {
  connection: true,
  "keep-alive": true,
  "proxy-authenticate": true,
  "proxy-authorization": true,
  te: true,
  trailer: true,
  "transfer-encoding": true,
  upgrade: true
};

var server = null;
var started = false;
var caList;
var caLoaded = false;
var httpAgent = null;
var httpsAgent = null;
var KEEP_ALIVE_MSECS = 1000;
var MAX_SOCKETS = 32;
var MAX_FREE_SOCKETS = 8;
var stats = createEmptyStats();

function createEmptyStats() {
  return {
    totalRequests: 0,
    proxyRequests: 0,
    fetchRequests: 0,
    streamRequests: 0,
    upstreamRequests: 0,
    upstreamErrors: 0,
    activeExchanges: 0,
    maxActiveExchanges: 0,
    completed: 0,
    failed: 0,
    timeouts: 0,
    aborted: 0,
    redirects: 0,
    blocked: 0
  };
}

function getStats() {
  var snapshot = {};
  Object.keys(stats).forEach(function (key) {
    snapshot[key] = stats[key];
  });
  snapshot.keepAliveHttp = Boolean(httpAgent);
  snapshot.keepAliveHttps = Boolean(httpsAgent);
  return snapshot;
}

function getKeepAliveAgent(transport, isHttps) {
  if (!transport || typeof transport.Agent !== "function") return null;
  if (isHttps) {
    if (!httpsAgent) {
      try {
        httpsAgent = new transport.Agent({
          keepAlive: true,
          keepAliveMsecs: KEEP_ALIVE_MSECS,
          maxSockets: MAX_SOCKETS,
          maxFreeSockets: MAX_FREE_SOCKETS
        });
      } catch (_) {
        httpsAgent = null;
      }
    }
    return httpsAgent;
  }
  if (!httpAgent) {
    try {
      httpAgent = new transport.Agent({
        keepAlive: true,
        keepAliveMsecs: KEEP_ALIVE_MSECS,
        maxSockets: MAX_SOCKETS,
        maxFreeSockets: MAX_FREE_SOCKETS
      });
    } catch (_) {
      httpAgent = null;
    }
  }
  return httpAgent;
}

function destroyAgents() {
  try {
    if (httpAgent && typeof httpAgent.destroy === "function") httpAgent.destroy();
  } catch (_) {}
  try {
    if (httpsAgent && typeof httpsAgent.destroy === "function") httpsAgent.destroy();
  } catch (_) {}
  httpAgent = null;
  httpsAgent = null;
}

function discardIncoming(incoming) {
  if (!incoming) return;
  try {
    if (typeof incoming.destroy === "function") incoming.destroy();
    else if (typeof incoming.resume === "function") incoming.resume();
  } catch (_) {}
}

function log(event, details) {
  try {
    var suffix = details === undefined ? "" : " " + JSON.stringify(details);
    console.log(SERVICE_TAG + " " + event + suffix);
  } catch (_) {}
}

function errorSummary(error) {
  return {
    name: error && error.name ? String(error.name) : "Error",
    message: error && error.message ? String(error.message) : String(error || "Unknown error")
  };
}

function isLegacyNode() {
  var version = (typeof process !== "undefined" && process.versions && process.versions.node) || "";
  var major = Number(String(version).split(".")[0]) || 0;
  return major > 0 && major < 6;
}

function resolveServiceDirectory(moduleRef) {
  try {
    if (typeof __dirname === "string" && __dirname) return __dirname;
  } catch (_) {}
  try {
    if (moduleRef && moduleRef.filename) {
      return require("path").dirname(moduleRef.filename);
    }
  } catch (_) {}
  return "";
}

// services/tizen -> services/plugin-ca.pem in the source tree and in the WGT.
function legacyTrustedCa() {
  if (!isLegacyNode()) return null;
  if (!caLoaded) {
    caLoaded = true;
    caList = null;
    try {
      var baseDir = resolveServiceDirectory(module);
      if (!baseDir) return caList;
      var pem = require("fs").readFileSync(
        require("path").join(baseDir, "..", "plugin-ca.pem"),
        "utf8"
      );
      caList = pem.match(PEM_CERTIFICATE_PATTERN) || null;
    } catch (_) {
      caList = null;
    }
  }
  return caList;
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range, Accept",
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Content-Type, Accept-Ranges"
  };
}

function applyCors(target) {
  var cors = corsHeaders();
  Object.keys(cors).forEach(function (name) {
    target[name] = cors[name];
  });
  return target;
}

function sendJson(response, statusCode, payload) {
  var body = JSON.stringify(payload);
  var headers = applyCors({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  try {
    if (!response.headersSent) {
      response.writeHead(statusCode, headers);
    }
    response.end(body);
  } catch (error) {
    log("sendJson failed", errorSummary(error));
    try {
      response.end();
    } catch (_) {}
  }
}

function isLoopbackAddress(value) {
  var address = String(value || "")
    .trim()
    .toLowerCase();
  if (!address) return false;
  address = address.split("%", 1)[0];
  if (address === "::1" || address === "0:0:0:0:0:0:0:1") return true;
  address = address.replace(/^::ffff:/, "");
  var parts = address.split(".");
  if (parts.length !== 4) return false;
  return (
    parts[0] === "127" &&
    parts.every(function (part) {
      return /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255;
    })
  );
}

function isLoopbackRequest(request) {
  var socket = request && (request.socket || request.connection);
  return isLoopbackAddress(socket && socket.remoteAddress);
}

function parseIPv4(address) {
  var parts = String(address || "").split(".");
  if (parts.length !== 4) return null;
  var values = [];
  for (var index = 0; index < 4; index += 1) {
    if (!/^\d{1,3}$/.test(parts[index])) return null;
    var value = Number(parts[index]);
    if (value < 0 || value > 255) return null;
    values.push(value);
  }
  return values;
}

function isBlockedIPv4(parts) {
  if (!parts) return true;
  var a = parts[0];
  var b = parts[1];
  if (a === 0) return true; // this network
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isBlockedAddress(address) {
  var net = require("net");
  var value = String(address || "")
    .trim()
    .toLowerCase()
    .split("%", 1)[0];
  if (!value) return true;
  var mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) value = mapped[1];
  if (net.isIPv4(value)) return isBlockedIPv4(parseIPv4(value));
  if (net.isIPv6(value)) {
    if (value === "::" || value === "::1" || value === "0:0:0:0:0:0:0:1") return true;
    if (/^fe[89ab][0-9a-f]:/.test(value)) return true; // link-local
    if (/^f[cd][0-9a-f]{2}:/.test(value)) return true; // unique local
    return false;
  }
  return true;
}

function proxyValidationError(message, statusCode) {
  var error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function validateTargetUrl(rawUrl, callback) {
  var url = require("url");
  var dns = require("dns");
  var net = require("net");
  var parsed;
  try {
    parsed = url.parse(String(rawUrl || ""));
  } catch (_) {
    callback(proxyValidationError("Invalid URL", 400));
    return;
  }
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    callback(proxyValidationError("Only http:// and https:// URLs are allowed", 400));
    return;
  }
  if (parsed.auth) {
    callback(proxyValidationError("URLs with embedded credentials are not allowed", 400));
    return;
  }
  var hostname = String(parsed.hostname || "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (!hostname) {
    callback(proxyValidationError("URL host is required", 400));
    return;
  }
  if (
    hostname === "localhost" ||
    hostname === "localhost.localdomain" ||
    hostname === "ip6-localhost" ||
    hostname === "ip6-loopback" ||
    hostname.slice(-10) === ".localhost" ||
    hostname.slice(-6) === ".local"
  ) {
    callback(proxyValidationError("Destination host is blocked: " + hostname, 403));
    return;
  }
  if (net.isIP(hostname)) {
    if (isBlockedAddress(hostname)) {
      callback(proxyValidationError("Destination address is blocked: " + hostname, 403));
      return;
    }
    callback(null, parsed, hostname);
    return;
  }
  dns.lookup(hostname, { family: 4 }, function (error, address) {
    if (error || !address) {
      callback(
        proxyValidationError(
          "DNS lookup failed for " + hostname + ": " + (error ? error.message : "no address"),
          502
        )
      );
      return;
    }
    if (isBlockedAddress(address)) {
      callback(
        proxyValidationError(
          "Destination resolves to a blocked address: " + hostname + " -> " + address,
          403
        )
      );
      return;
    }
    callback(null, parsed, address);
  });
}

function copyForwardableHeaders(inputHeaders) {
  var result = {};
  if (!inputHeaders || typeof inputHeaders !== "object") return result;
  Object.keys(inputHeaders).forEach(function (name) {
    var lower = String(name).toLowerCase();
    if (
      lower === "host" ||
      lower === "content-length" ||
      lower === "accept-encoding" ||
      HOP_BY_HOP_HEADERS[lower]
    ) {
      return;
    }
    var value = inputHeaders[name];
    if (value === undefined || value === null) return;
    var text = String(value);
    if (text.indexOf("\r") !== -1 || text.indexOf("\n") !== -1) return;
    result[name] = text;
  });
  return result;
}

function copyResponseHeaders(upstreamHeaders) {
  var result = {};
  Object.keys(upstreamHeaders || {}).forEach(function (name) {
    var lower = String(name).toLowerCase();
    if (HOP_BY_HOP_HEADERS[lower] || lower.indexOf("access-control-") === 0) return;
    result[name] = upstreamHeaders[name];
  });
  return applyCors(result);
}

function parseDeclaredHeaders(raw) {
  var headers = {};
  if (raw === undefined || raw === null || raw === "") return headers;
  var parsed;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch (_) {
      return null;
    }
  } else if (typeof raw === "object" && !Array.isArray(raw)) {
    parsed = raw;
  } else {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  var names = Object.keys(parsed);
  if (names.length > MAX_DECLARED_HEADERS) return null;
  for (var index = 0; index < names.length; index += 1) {
    var name = String(names[index] || "").trim();
    var value = parsed[names[index]];
    if (!name) continue;
    if (!HEADER_NAME_PATTERN.test(name)) return null;
    if (value === undefined || value === null) continue;
    var text = String(value).trim();
    if (!text) continue;
    if (text.indexOf("\r") !== -1 || text.indexOf("\n") !== -1) return null;
    headers[name] = text;
  }
  return headers;
}

function parseProxyQuery(requestUrl) {
  var url = require("url");
  var parsed;
  try {
    parsed = url.parse(String(requestUrl || "/"), true);
  } catch (_) {
    return null;
  }
  var query = parsed.query || {};
  var rawTarget = query.url;
  if (Array.isArray(rawTarget)) rawTarget = rawTarget[0];
  var target = String(rawTarget || "").trim();
  if (!target || target.length > MAX_PROXY_URL_CHARS) return null;
  var rawHeaders = query.headers;
  if (Array.isArray(rawHeaders)) return null;
  var headers = parseDeclaredHeaders(rawHeaders);
  if (!headers) return null;
  return { target: target, headers: headers };
}

function buildStreamProxyPath(targetUrl, headers) {
  var query = "url=" + encodeURIComponent(String(targetUrl || ""));
  if (headers && typeof headers === "object" && Object.keys(headers).length) {
    query += "&headers=" + encodeURIComponent(JSON.stringify(headers));
  }
  return "/stream-proxy?" + query;
}

function rewriteManifestUri(rawUri, baseUrl, headers, localOrigin) {
  var value = String(rawUri || "").trim();
  if (!value) return rawUri;
  var lower = value.toLowerCase();
  if (
    lower.indexOf("data:") === 0 ||
    lower.indexOf("skd:") === 0 ||
    lower.indexOf("blob:") === 0 ||
    lower.indexOf("file:") === 0
  ) {
    return rawUri;
  }
  var hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(value);
  if (hasScheme && lower.indexOf("http:") !== 0 && lower.indexOf("https:") !== 0) {
    return rawUri;
  }
  var url = require("url");
  var resolved;
  try {
    resolved = url.resolve(baseUrl, value);
  } catch (_) {
    return rawUri;
  }
  var parsed = url.parse(resolved);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return rawUri;
  }
  var host = String(parsed.hostname || "").toLowerCase();
  if (
    (host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1") &&
    (parsed.pathname === "/stream-proxy" || parsed.pathname === "/fetch")
  ) {
    return rawUri;
  }
  return localOrigin + buildStreamProxyPath(resolved, headers);
}

function rewriteManifest(text, baseUrl, headers, localOrigin) {
  var source = String(text || "");
  var eol = source.indexOf("\r\n") !== -1 ? "\r\n" : "\n";
  var lines = source.split(/\r?\n/);
  for (var index = 0; index < lines.length; index += 1) {
    var line = lines[index];
    if (!line) continue;
    if (line.charAt(0) === "#") {
      if (line.indexOf('URI="') !== -1) {
        lines[index] = line.replace(URI_ATTRIBUTE_PATTERN, function (_match, uri) {
          return 'URI="' + rewriteManifestUri(uri, baseUrl, headers, localOrigin) + '"';
        });
      }
    } else {
      lines[index] = rewriteManifestUri(line, baseUrl, headers, localOrigin);
    }
  }
  return lines.join(eol);
}

function shouldTreatAsManifest(parsed, status, headers, method) {
  if (method !== "GET") return false;
  if (status < 200 || status >= 300) return false;
  if (headers && headers["content-encoding"]) return false;
  var declaredLength = Number(headers && headers["content-length"]);
  if (isFinite(declaredLength) && declaredLength > MAX_MANIFEST_BODY_BYTES) return false;
  var contentType = String((headers && headers["content-type"]) || "").toLowerCase();
  if (contentType.indexOf("mpegurl") !== -1 || contentType.indexOf("m3u8") !== -1) return true;
  var pathname = String((parsed && parsed.pathname) || "").toLowerCase();
  return /\.m3u8?$/.test(pathname);
}

function resolveLocalOrigin(request) {
  var hostHeader = String((request && request.headers && request.headers.host) || "").trim();
  if (LOCAL_HOST_PATTERN.test(hostHeader)) {
    return "http://" + hostHeader;
  }
  return "http://" + HOST + ":" + PORT;
}

function createExchange(response, clientRequest, mode, localOrigin, declaredHeaders) {
  var exchange = {
    response: response,
    clientRequest: clientRequest,
    mode: mode,
    localOrigin: localOrigin,
    declaredHeaders: declaredHeaders,
    settled: false,
    finished: false,
    outcome: "",
    activeRequest: null,
    activeResponse: null,
    requestTimer: null,
    hardTimer: null
  };
  stats.proxyRequests += 1;
  if (mode === "fetch") stats.fetchRequests += 1;
  else stats.streamRequests += 1;
  stats.activeExchanges += 1;
  if (stats.activeExchanges > stats.maxActiveExchanges) {
    stats.maxActiveExchanges = stats.activeExchanges;
  }
  response.on("close", function () {
    if (exchange.finished) return;
    if (!exchange.settled) exchange.settled = true;
    abortExchange(exchange);
    clearExchangeTimers(exchange);
    if (!exchange.outcome) finishExchange(exchange, "aborted");
  });
  response.on("finish", function () {
    exchange.finished = true;
    clearExchangeTimers(exchange);
    releaseExchangeUpstream(exchange);
    if (!exchange.outcome) finishExchange(exchange, "completed");
  });
  response.on("error", function (error) {
    log("response error", errorSummary(error));
    if (!exchange.settled) exchange.settled = true;
    abortExchange(exchange);
    clearExchangeTimers(exchange);
    if (!exchange.outcome) finishExchange(exchange, "aborted");
  });
  return exchange;
}

function finishExchange(exchange, outcome) {
  if (exchange.outcome) return;
  exchange.outcome = outcome;
  if (outcome === "completed") stats.completed += 1;
  else if (outcome === "failed") stats.failed += 1;
  else if (outcome === "aborted") stats.aborted += 1;
  if (stats.activeExchanges > 0) stats.activeExchanges -= 1;
}

function clearExchangeTimers(exchange) {
  if (exchange.requestTimer) {
    clearTimeout(exchange.requestTimer);
    exchange.requestTimer = null;
  }
  if (exchange.hardTimer) {
    clearTimeout(exchange.hardTimer);
    exchange.hardTimer = null;
  }
}

function releaseExchangeUpstream(exchange) {
  var request = exchange.activeRequest;
  exchange.activeRequest = null;
  exchange.activeResponse = null;
  if (request) {
    try {
      if (typeof request.setTimeout === "function") request.setTimeout(0);
    } catch (_) {}
  }
}

function startHardTimer(exchange) {
  if (exchange.hardTimer) return;
  exchange.hardTimer = setTimeout(function () {
    exchange.hardTimer = null;
    if (exchange.settled) return;
    failExchange(exchange, 504, "Upstream timeout");
  }, UPSTREAM_TIMEOUT_MS);
}

function abortExchange(exchange) {
  var request = exchange.activeRequest;
  var incoming = exchange.activeResponse;
  exchange.activeRequest = null;
  exchange.activeResponse = null;
  if (request) {
    try {
      if (typeof request.setTimeout === "function") request.setTimeout(0);
    } catch (_) {}
    try {
      if (typeof request.abort === "function") request.abort();
      else if (typeof request.destroy === "function") request.destroy();
    } catch (_) {}
  }
  if (incoming) {
    try {
      if (typeof incoming.destroy === "function") incoming.destroy();
      else if (typeof incoming.resume === "function") incoming.resume();
    } catch (_) {}
  }
}

function failExchange(exchange, statusCode, message) {
  if (exchange.settled) return;
  exchange.settled = true;
  clearExchangeTimers(exchange);
  abortExchange(exchange);
  if (statusCode === 504) stats.timeouts += 1;
  finishExchange(exchange, "failed");
  log("upstream failed", { statusCode: statusCode, message: message });
  var response = exchange.response;
  if (!response.headersSent) {
    sendJson(response, statusCode, { error: message });
    return;
  }
  try {
    response.end();
  } catch (_) {}
}

function commitBufferedResponse(exchange, statusCode, upstreamHeaders, body, keepContentLength) {
  if (exchange.settled) return;
  exchange.settled = true;
  clearExchangeTimers(exchange);
  releaseExchangeUpstream(exchange);
  var response = exchange.response;
  var headers = copyResponseHeaders(upstreamHeaders);
  delete headers["content-encoding"];
  delete headers["etag"];
  delete headers["transfer-encoding"];
  if (keepContentLength) {
    // HEAD / 204 / 304: keep the upstream Content-Length untouched.
  } else {
    delete headers["content-length"];
    headers["Content-Length"] = Buffer.byteLength(body || "");
  }
  try {
    response.writeHead(statusCode, headers);
    response.end(body || undefined);
  } catch (error) {
    log("buffered response failed", errorSummary(error));
    try {
      response.end();
    } catch (_) {}
  }
}

function bufferBody(exchange, incoming, statusCode, method, maxBytes, onComplete) {
  var chunks = [];
  var total = 0;
  var failed = false;
  startHardTimer(exchange);
  incoming.on("data", function (chunk) {
    if (failed || exchange.settled) return;
    var buffer = Buffer.isBuffer(chunk) ? chunk : new Buffer(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      failed = true;
      abortExchange(exchange);
      failExchange(exchange, 413, "Response body too large");
      return;
    }
    chunks.push(buffer);
  });
  incoming.on("error", function (streamError) {
    if (failed || exchange.settled) return;
    failed = true;
    log("upstream stream error", errorSummary(streamError));
    failExchange(exchange, 502, "Upstream stream failed");
  });
  incoming.on("end", function () {
    if (failed || exchange.settled) return;
    onComplete(Buffer.concat(chunks), statusCode, method);
  });
}

function handleFetchResponse(exchange, incoming, statusCode, parsed, method) {
  var headers = incoming.headers || {};
  if (method === "HEAD" || statusCode === 204 || statusCode === 304) {
    incoming.resume();
    commitBufferedResponse(exchange, statusCode, headers, "", true);
    return;
  }
  var declaredLength = Number(headers["content-length"]);
  if (isFinite(declaredLength) && declaredLength > MAX_FETCH_BODY_BYTES) {
    discardIncoming(incoming);
    failExchange(exchange, 413, "Response body too large");
    return;
  }
  bufferBody(exchange, incoming, statusCode, method, MAX_FETCH_BODY_BYTES, function (body) {
    commitBufferedResponse(exchange, statusCode, headers, body, false);
  });
}

function handleManifestResponse(exchange, incoming, statusCode, parsed, method, targetUrl) {
  var headers = incoming.headers || {};
  var declaredLength = Number(headers["content-length"]);
  if (
    method !== "GET" ||
    statusCode < 200 ||
    statusCode >= 300 ||
    headers["content-encoding"] ||
    (isFinite(declaredLength) && declaredLength > MAX_MANIFEST_BODY_BYTES)
  ) {
    // Not a rewritable manifest: stream it unchanged.
    exchange.settled = true;
    clearExchangeTimers(exchange);
    try {
      exchange.response.writeHead(statusCode, copyResponseHeaders(headers));
    } catch (_) {
      exchange.settled = false;
      failExchange(exchange, 502, "Invalid upstream response headers");
      return;
    }
    incoming.on("error", function () {
      try {
        exchange.response.end();
      } catch (_) {}
    });
    incoming.pipe(exchange.response);
    return;
  }
  bufferBody(exchange, incoming, statusCode, method, MAX_MANIFEST_BODY_BYTES, function (body) {
    var manifestText = body.toString("utf8");
    var rewritten = rewriteManifest(
      manifestText,
      targetUrl,
      exchange.declaredHeaders,
      exchange.localOrigin
    );
    var responseHeaders = {};
    Object.keys(headers).forEach(function (name) {
      responseHeaders[name] = headers[name];
    });
    if (!responseHeaders["content-type"]) {
      responseHeaders["content-type"] = "application/vnd.apple.mpegurl; charset=utf-8";
    }
    responseHeaders["content-type"] =
      String(responseHeaders["content-type"]).replace(/;\s*charset=[^;]*$/i, "") +
      "; charset=utf-8";
    delete responseHeaders["content-range"];
    log("manifest rewritten", {
      host: parsed.host,
      status: statusCode,
      bytesIn: body.length,
      bytesOut: Buffer.byteLength(rewritten)
    });
    commitBufferedResponse(
      exchange,
      statusCode,
      responseHeaders,
      new Buffer(rewritten, "utf8"),
      false
    );
  });
}

function requestUpstream(targetUrl, parsed, address, method, headers, redirectsLeft, exchange) {
  if (exchange.settled) return;
  var http = require("http");
  var https = require("https");
  var url = require("url");
  var isHttps = parsed.protocol === "https:";
  var transport = isHttps ? https : http;
  var requestHeaders = copyForwardableHeaders(headers);
  requestHeaders.Host = parsed.host;
  var requestOptions = {
    hostname: address || parsed.hostname,
    port: parsed.port || (isHttps ? 443 : 80),
    path: parsed.path || "/",
    method: method,
    headers: requestHeaders
  };
  var agent = getKeepAliveAgent(transport, isHttps);
  if (agent) {
    requestOptions.agent = agent;
  }
  if (isHttps) {
    var serverName = String(parsed.hostname || "").replace(/^\[|\]$/g, "");
    if (serverName) requestOptions.servername = serverName;
    var legacyCa = legacyTrustedCa();
    if (legacyCa) requestOptions.ca = legacyCa;
  }

  var upstreamRequest;
  stats.upstreamRequests += 1;
  try {
    upstreamRequest = transport.request(requestOptions, function (incoming) {
      exchange.activeResponse = incoming;
      if (exchange.settled) {
        discardIncoming(incoming);
        return;
      }
      var statusCode = Number(incoming.statusCode || 502);
      var incomingHeaders = incoming.headers || {};
      if (statusCode >= 300 && statusCode < 400 && incomingHeaders.location) {
        if (redirectsLeft <= 0) {
          discardIncoming(incoming);
          failExchange(exchange, 502, "Too many redirects");
          return;
        }
        var nextUrl;
        try {
          nextUrl = url.resolve(targetUrl, incomingHeaders.location);
        } catch (_) {
          discardIncoming(incoming);
          failExchange(exchange, 502, "Invalid redirect location");
          return;
        }
        discardIncoming(incoming);
        releaseExchangeUpstream(exchange);
        validateTargetUrl(nextUrl, function (validationError, nextParsed, nextAddress) {
          if (exchange.settled) return;
          if (validationError) {
            var redirectStatus = validationError.statusCode === 403 ? 403 : 502;
            if (redirectStatus === 403) stats.blocked += 1;
            failExchange(exchange, redirectStatus, "Redirect blocked: " + validationError.message);
            return;
          }
          stats.redirects += 1;
          requestUpstream(
            nextUrl,
            nextParsed,
            nextAddress,
            method,
            headers,
            redirectsLeft - 1,
            exchange
          );
        });
        return;
      }

      if (exchange.mode === "fetch") {
        log("upstream response", {
          route: "/fetch",
          host: parsed.host,
          status: statusCode,
          contentLength: incomingHeaders["content-length"]
        });
        handleFetchResponse(exchange, incoming, statusCode, parsed, method);
        return;
      }

      if (shouldTreatAsManifest(parsed, statusCode, incomingHeaders, method)) {
        handleManifestResponse(exchange, incoming, statusCode, parsed, method, targetUrl);
        return;
      }

      log("upstream response", {
        route: "/stream-proxy",
        host: parsed.host,
        status: statusCode,
        contentRange: incomingHeaders["content-range"],
        contentLength: incomingHeaders["content-length"]
      });
      exchange.settled = true;
      clearExchangeTimers(exchange);
      try {
        exchange.response.writeHead(statusCode, copyResponseHeaders(incomingHeaders));
      } catch (_) {
        exchange.settled = false;
        discardIncoming(incoming);
        failExchange(exchange, 502, "Invalid upstream response headers");
        return;
      }
      incoming.on("error", function (streamError) {
        log("upstream stream error", errorSummary(streamError));
        try {
          exchange.response.end();
        } catch (_) {}
      });
      incoming.pipe(exchange.response);
    });
  } catch (requestError) {
    stats.upstreamErrors += 1;
    failExchange(
      exchange,
      502,
      "Upstream request failed: " +
        (requestError && requestError.message ? requestError.message : String(requestError))
    );
    return;
  }

  exchange.activeRequest = upstreamRequest;

  upstreamRequest.setTimeout(UPSTREAM_TIMEOUT_MS, function () {
    if (exchange.settled) return;
    log("upstream timeout", { host: parsed.host });
    failExchange(exchange, 504, "Upstream timeout");
  });

  upstreamRequest.on("error", function (error) {
    if (exchange.settled) return;
    stats.upstreamErrors += 1;
    failExchange(
      exchange,
      502,
      "Upstream request failed: " + (error && error.message ? error.message : String(error))
    );
  });

  upstreamRequest.end();
}

function handleProxyRoute(request, response, method, pathname) {
  var proxyQuery = parseProxyQuery(request.url);
  if (!proxyQuery) {
    sendJson(response, 400, { error: "Invalid proxy request" });
    return;
  }
  var localOrigin = resolveLocalOrigin(request);
  validateTargetUrl(proxyQuery.target, function (validationError, parsed, address) {
    if (validationError) {
      var validationStatus = validationError.statusCode || 403;
      if (validationStatus === 403) stats.blocked += 1;
      sendJson(response, validationStatus, { error: validationError.message });
      return;
    }
    var headers = copyForwardableHeaders(proxyQuery.headers);
    var rangeHeader = request.headers && request.headers.range;
    if (
      typeof rangeHeader === "string" &&
      rangeHeader &&
      rangeHeader.indexOf("\r") === -1 &&
      rangeHeader.indexOf("\n") === -1
    ) {
      headers.Range = rangeHeader;
    }
    var mode = pathname === "/fetch" ? "fetch" : "stream";
    log("proxy request", {
      route: pathname,
      method: method,
      host: parsed.hostname,
      headerNames: Object.keys(headers),
      range: headers.Range || null
    });
    var exchange = createExchange(response, request, mode, localOrigin, proxyQuery.headers);
    if (mode === "fetch") {
      startHardTimer(exchange);
    }
    requestUpstream(proxyQuery.target, parsed, address, method, headers, MAX_REDIRECTS, exchange);
  });
}

function handleRequest(request, response) {
  stats.totalRequests += 1;
  if (!isLoopbackRequest(request)) {
    stats.blocked += 1;
    log("rejected non-loopback client", {
      remoteAddress: request && request.socket ? request.socket.remoteAddress : null
    });
    sendJson(response, 403, { error: "Loopback clients only" });
    return;
  }
  var contentLength = Number(request.headers && request.headers["content-length"]);
  if (isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
    try {
      request.resume();
    } catch (_) {}
    sendJson(response, 413, { error: "Request body too large" });
    return;
  }

  var url = require("url");
  var method = String(request.method || "").toUpperCase();
  var parsedRequest;
  try {
    parsedRequest = url.parse(request.url || "/");
  } catch (_) {
    parsedRequest = null;
  }
  var pathname = (parsedRequest && parsedRequest.pathname) || "/";

  if (method === "OPTIONS") {
    var headers = applyCors({});
    var requestedHeaders = request.headers && request.headers["access-control-request-headers"];
    if (requestedHeaders) {
      headers["Access-Control-Allow-Headers"] = String(requestedHeaders);
    }
    response.writeHead(204, headers);
    response.end();
    return;
  }

  if (method === "GET" && pathname === "/ping") {
    sendJson(response, 200, { ok: true });
    return;
  }

  if (method === "GET" && pathname === "/stats") {
    sendJson(response, 200, { ok: true, stats: getStats() });
    return;
  }

  if (pathname === "/fetch" || pathname === "/stream-proxy") {
    if (method !== "GET" && method !== "HEAD") {
      try {
        request.resume();
      } catch (_) {}
      sendJson(response, 405, { error: "GET or HEAD required" });
      return;
    }
    handleProxyRoute(request, response, method, pathname);
    return;
  }

  sendJson(response, 404, { error: "Not found" });
}

function stopService() {
  destroyAgents();
  if (!started) return;
  started = false;
  log("onStop", { host: HOST, port: PORT });
  try {
    if (server && typeof server.close === "function") server.close();
  } catch (error) {
    log("close failed", errorSummary(error));
  }
  server = null;
}

function startService() {
  if (started) {
    log("onStart ignored", { reason: "already started" });
    return;
  }
  stats = createEmptyStats();
  destroyAgents();
  started = true;
  try {
    var http = require("http");
    server = http.createServer(handleRequest);
    server.on("error", function (error) {
      log("server error", errorSummary(error));
      started = false;
      server = null;
    });
    server.on("listening", function () {
      log("listening", { host: HOST, port: PORT, node: process.version });
    });
    log("onStart", { host: HOST, port: PORT, node: process.version });
    server.listen(PORT, HOST);
  } catch (error) {
    started = false;
    server = null;
    log("onStart failed", errorSummary(error));
  }
}

module.exports.onStart = startService;
module.exports.onExit = stopService;
module.exports.onStop = stopService;
module.exports.handleRequest = handleRequest;
module.exports.validateTargetUrl = validateTargetUrl;
module.exports.isLoopbackAddress = isLoopbackAddress;
module.exports.parseDeclaredHeaders = parseDeclaredHeaders;
module.exports.parseProxyQuery = parseProxyQuery;
module.exports.buildStreamProxyPath = buildStreamProxyPath;
module.exports.rewriteManifest = rewriteManifest;
module.exports.legacyTrustedCa = legacyTrustedCa;
module.exports.getStats = getStats;
module.exports._constants = {
  HOST: HOST,
  PORT: PORT,
  MAX_REQUEST_BODY_BYTES: MAX_REQUEST_BODY_BYTES,
  MAX_FETCH_BODY_BYTES: MAX_FETCH_BODY_BYTES,
  MAX_MANIFEST_BODY_BYTES: MAX_MANIFEST_BODY_BYTES,
  MAX_TOKEN_CHARS: MAX_PROXY_URL_CHARS,
  MAX_PROXY_URL_CHARS: MAX_PROXY_URL_CHARS,
  MAX_DECLARED_HEADERS: MAX_DECLARED_HEADERS,
  UPSTREAM_TIMEOUT_MS: UPSTREAM_TIMEOUT_MS,
  MAX_REDIRECTS: MAX_REDIRECTS,
  KEEP_ALIVE_MSECS: KEEP_ALIVE_MSECS,
  MAX_SOCKETS: MAX_SOCKETS,
  MAX_FREE_SOCKETS: MAX_FREE_SOCKETS
};
