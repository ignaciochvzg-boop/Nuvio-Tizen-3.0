import { createPlaybackProxyRedirectTrace } from "../playbackProxyRedirectTrace.js";
import { normalizeHttpHeaderEntries } from "../../core/player/httpHeaderValidation.js";
import { TizenEngineFsService } from "./tizenEngineFsService.js";
import {
  TizenPlaybackHeadersService,
  buildPlaybackHeadersProxyUrl,
  classifyTizenPlaybackHeaders,
  hasUnsupportedTizenPlaybackHeaders,
  isPlaybackHeadersProxyUrl,
  isPlaybackHeadersServiceAvailableForRuntime,
  normalizePlaybackHeaderEntries
} from "./tizenPlaybackHeadersService.js";

const NATIVE_AVPLAY_REQUEST_HEADERS = new Set(["cookie", "user-agent"]);
const HLS_BROWSER_RESTRICTED_HEADERS = new Set(["cookie", "user-agent"]);
const BROWSER_HLS_ENGINES = new Set(["hls.js", "native-hls"]);
export const TIZEN_PLAYBACK_PROXY_UNAVAILABLE_MESSAGE = "Tizen playback proxy unavailable; declared request headers cannot be forwarded";
const HOP_BY_HOP_HEADERS = new Set(["connection", "content-length", "host", "range", "transfer-encoding"]);

function normalizeHeaderEntries(headers = {}) {
  return normalizeHttpHeaderEntries(headers, HOP_BY_HOP_HEADERS);
}

function parseHttpUrl(value = "") {
  try {
    const parsed = new URL(String(value || "").trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed;
  } catch (_) {
    return null;
  }
}

function isLocalProxyUrl(value = "") {
  if (isPlaybackHeadersProxyUrl(value)) {
    return true;
  }
  const parsed = parseHttpUrl(value);
  if (!parsed || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) {
    return false;
  }
  return parsed.pathname.startsWith("/proxy/");
}

export function hasTizenUnsupportedPlaybackHeaders(headers = {}) {
  return hasUnsupportedTizenPlaybackHeaders(headers);
}

export function buildTizenPlaybackProxyUrl(baseUrl, sourceUrl, headers = {}, traceId = null) {
  const base = parseHttpUrl(baseUrl);
  const source = parseHttpUrl(sourceUrl);
  const entries = normalizePlaybackHeaderEntries(headers);
  if (!base || !source) {
    return "";
  }

  const options = new URLSearchParams();
  options.set("d", `${source.protocol}//${source.host}`);
  if (/^[0-9a-f]{32}$/.test(traceId || "")) options.set("nuvioTrace", traceId);
  entries.forEach(([key, value]) => {
    // The router decodes its path parameter before parsing the query options.
    // Protect reserved characters inside the value through both decoding steps.
    options.append("h", `${key}:${encodeURIComponent(value)}`);
  });

  const root = `${base.protocol}//${base.host}`.replace(/\/+$/, "");
  return `${root}/proxy/${options.toString()}${source.pathname || "/"}${source.search}`;
}

export const TizenPlaybackProxy = {
  getUnavailableMessage() {
    return TIZEN_PLAYBACK_PROXY_UNAVAILABLE_MESSAGE;
  },

  getPlaybackHeadersMode(headers = {}) {
    if (!isPlaybackHeadersServiceAvailableForRuntime()) {
      return "none";
    }
    return classifyTizenPlaybackHeaders(headers);
  },

  shouldUsePlaybackHeadersService(headers = {}) {
    return isPlaybackHeadersServiceAvailableForRuntime() && hasUnsupportedTizenPlaybackHeaders(headers);
  },

  requiresProxy(sourceUrl = "", headers = {}, { playbackEngine = "", resolveRedirects = true } = {}) {
    const engine = String(playbackEngine || "")
      .trim()
      .toLowerCase();
    // AVPlay can set Cookie and User-Agent itself. Browser HLS paths cannot,
    // so keep those declared source headers on the EngineFS request instead.
    const browserHlsNeedsRestrictedHeaders =
      BROWSER_HLS_ENGINES.has(engine) &&
      normalizePlaybackHeaderEntries(headers).some(([key]) => HLS_BROWSER_RESTRICTED_HEADERS.has(key.toLowerCase()));
    return Boolean(
      parseHttpUrl(sourceUrl) &&
      !isLocalProxyUrl(sourceUrl) &&
      ((resolveRedirects && /(^|[.-])aiostreams([.-]|$)/i.test(parseHttpUrl(sourceUrl).hostname)) ||
        hasTizenUnsupportedPlaybackHeaders(headers) ||
        browserHlsNeedsRestrictedHeaders)
    );
  },

  async resolve(sourceUrl = "", headers = {}, options = {}) {
    const originalUrl = String(sourceUrl || "").trim();
    // forceProxy: AVPlay could not start the source directly (e.g. a server
    // that sends lowercase Content-Range); the proxy rewrites the headers.
    const forced = options?.forceProxy === true && Boolean(parseHttpUrl(originalUrl)) && !isLocalProxyUrl(originalUrl);
    if (!forced && !this.requiresProxy(originalUrl, headers, options)) {
      return { status: "not-required", url: originalUrl, proxied: false };
    }

    const usesPlaybackHeadersService = isPlaybackHeadersServiceAvailableForRuntime();
    let service;
    try {
      service = usesPlaybackHeadersService
        ? await TizenPlaybackHeadersService.ensureStarted({ purpose: "playback-proxy" })
        : await TizenEngineFsService.ensureStarted({ purpose: "playback-proxy" });
    } catch (error) {
      return {
        status: "unavailable",
        url: originalUrl,
        proxied: false,
        detail: error?.message || String(error || "Tizen playback proxy service unavailable")
      };
    }
    const baseUrl = String(service?.baseUrl || "").trim();
    if (service?.status !== "success" || !baseUrl) {
      return {
        status: "unavailable",
        url: originalUrl,
        proxied: false,
        detail: service?.detail || "Tizen playback proxy service unavailable"
      };
    }

    let proxyUrl = "";
    let redirectTrace = null;
    if (usesPlaybackHeadersService) {
      proxyUrl = buildPlaybackHeadersProxyUrl(baseUrl, originalUrl, headers);
    } else {
      redirectTrace = createPlaybackProxyRedirectTrace(baseUrl);
      proxyUrl = buildTizenPlaybackProxyUrl(baseUrl, originalUrl, headers, redirectTrace?.id);
    }
    if (!proxyUrl) {
      return {
        status: "unavailable",
        url: originalUrl,
        proxied: false,
        detail: "Tizen playback proxy URL could not be built"
      };
    }

    return {
      status: "success",
      url: proxyUrl,
      proxied: true,
      redirectReportUrl: redirectTrace?.reportUrl || null,
      baseUrl,
      headerNames: normalizePlaybackHeaderEntries(headers).map(([key]) => key)
    };
  }
};
