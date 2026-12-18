import { Platform } from "../index.js";
import { TizenCapabilities } from "./tizenCapabilities.js";

const LOCAL_BASE_URLS = ["http://127.0.0.1:29217", "http://localhost:29217"];
const PROBE_TIMEOUT_MS = 1800;
const SERVICE_START_CALL_TIMEOUT_MS = 3000;
const START_TIMEOUT_MS = 8000;
const TIZEN_DEFAULT_OPERATION = "http://tizen.org/appcontrol/operation/default";
const DIRECT_PLAYBACK_HEADERS = new Set(["cookie", "user-agent"]);
const HOP_BY_HOP_HEADERS = new Set(["connection", "content-length", "host", "range", "transfer-encoding"]);

let startPromise = null;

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

export function normalizePlaybackHeaderEntries(headers = {}) {
  if (!headers || typeof headers !== "object") {
    return [];
  }
  return Object.entries(headers)
    .map(([key, value]) => [String(key || "").trim(), String(value ?? "").trim()])
    .filter(([key, value]) => key && value)
    .filter(([key]) => !HOP_BY_HOP_HEADERS.has(key.toLowerCase()))
    .filter(([key, value]) => !key.includes("\r") && !key.includes("\n") && !value.includes("\r") && !value.includes("\n"));
}

export function hasUnsupportedTizenPlaybackHeaders(headers = {}) {
  return normalizePlaybackHeaderEntries(headers).some(([key]) => !DIRECT_PLAYBACK_HEADERS.has(key.toLowerCase()));
}

export function hasRestrictedTizenPlaybackHeaders(headers = {}) {
  return normalizePlaybackHeaderEntries(headers).some(([key]) => DIRECT_PLAYBACK_HEADERS.has(key.toLowerCase()));
}

// "proxy": at least one declared header AVPlay cannot send (Referer, Origin,
// Authorization, custom...) must go through the local Playback Headers service.
// "direct": only Cookie/User-Agent, which AVPlay can send natively.
export function classifyTizenPlaybackHeaders(headers = {}) {
  const entries = normalizePlaybackHeaderEntries(headers);
  if (!entries.length) return "none";
  if (entries.some(([key]) => !DIRECT_PLAYBACK_HEADERS.has(key.toLowerCase()))) {
    return "proxy";
  }
  return "direct";
}

export function isPlaybackHeadersServiceAvailableForRuntime(runtime = globalThis) {
  if (runtime?.__NUVIO_TIZEN_PLAYBACK_HEADERS_SERVICE_ENABLED__ === false) {
    return false;
  }
  if (!Platform.isTizen()) {
    return false;
  }
  const capabilities = TizenCapabilities.get();
  const major = Number(capabilities.tizenMajorVersion || 0);
  const explicitlyEnabled = runtime?.__NUVIO_TIZEN_PLAYBACK_HEADERS_SERVICE_ENABLED__ === true;
  // Tizen 3.0 is the default target; newer firmware only uses it when the
  // package script explicitly enables it.
  return major < 5 || explicitlyEnabled;
}

function buildProxyUrl(baseUrl, route, sourceUrl, headers = {}) {
  const base = parseHttpUrl(baseUrl);
  const source = parseHttpUrl(sourceUrl);
  if (!base || !source) return "";
  const target = `${source.protocol}//${source.host}${source.pathname || "/"}${source.search}`;
  const entries = normalizePlaybackHeaderEntries(headers);
  let query = `url=${encodeURIComponent(target)}`;
  if (entries.length) {
    const headerMap = {};
    entries.forEach(([key, value]) => {
      headerMap[key] = value;
    });
    query += `&headers=${encodeURIComponent(JSON.stringify(headerMap))}`;
  }
  const root = `${base.protocol}//${base.host}`.replace(/\/+$/, "");
  return `${root}${route}?${query}`;
}

export function buildPlaybackHeadersProxyUrl(baseUrl, sourceUrl, headers = {}) {
  return buildProxyUrl(baseUrl, "/stream-proxy", sourceUrl, headers);
}

export function buildPlaybackHeadersFetchUrl(baseUrl, sourceUrl, headers = {}) {
  return buildProxyUrl(baseUrl, "/fetch", sourceUrl, headers);
}

export function isPlaybackHeadersProxyUrl(value = "") {
  const parsed = parseHttpUrl(value);
  if (!parsed) return false;
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) {
    return false;
  }
  return parsed.pathname === "/stream-proxy" || parsed.pathname === "/fetch";
}

export function getTizenPlaybackHeadersStartMethods({ tizenMajorVersion = 0 } = {}) {
  // Tizen 3.0 only launched the packaged POC service through
  // tizen.application.launch(); wrt:service.startService did not exist there.
  if (tizenMajorVersion > 0 && tizenMajorVersion < 5) {
    return ["tizen-application-launch", "tizen-application-control-default", "wrt-service"];
  }
  return ["wrt-service", "tizen-application-control-default", "tizen-application-launch"];
}

function getServiceId() {
  const configured = String(globalThis.__NUVIO_TIZEN_PLAYBACK_HEADERS_SERVICE_ID__ || "").trim();
  if (configured) {
    return configured;
  }
  try {
    const appInfo = globalThis.tizen?.application?.getCurrentApplication?.()?.appInfo;
    const packageId = String(appInfo?.packageId || "").trim();
    if (packageId) {
      return `${packageId}.PlaybackHeadersService`;
    }
    const appId = String(appInfo?.id || "").trim();
    return appId ? `${appId}.PlaybackHeadersService` : "";
  } catch (_) {
    return "";
  }
}

function invokeCallbackApi(fn, args = []) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const onSuccess = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const onFailure = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    try {
      const result = fn(...args, onSuccess, onFailure);
      if (!settled && typeof result !== "undefined") {
        settled = true;
        if (result && typeof result.then === "function") {
          result.then(resolve, reject);
        } else {
          resolve(result);
        }
      }
    } catch (error) {
      reject(error);
    }
  });
}

function withTimeout(promise, timeoutMs, message, onTimeout = null) {
  let timeoutId = 0;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      try {
        onTimeout?.();
      } catch (_) {}
      reject(new Error(message));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  });
}

async function startViaTizenApplication(serviceId) {
  const application = globalThis.tizen?.application;
  if (!application || typeof application.launch !== "function") {
    throw new Error("tizen.application.launch unavailable");
  }
  return invokeCallbackApi(application.launch.bind(application), [serviceId]);
}

async function startViaApplicationControl(serviceId) {
  const application = globalThis.tizen?.application;
  const ApplicationControl = globalThis.tizen?.ApplicationControl;
  if (!application || typeof application.launchAppControl !== "function") {
    throw new Error("tizen.application.launchAppControl unavailable");
  }
  if (typeof ApplicationControl !== "function") {
    throw new Error("tizen.ApplicationControl unavailable");
  }
  const control = new ApplicationControl(TIZEN_DEFAULT_OPERATION);
  return invokeCallbackApi(application.launchAppControl.bind(application), [control, serviceId]);
}

async function startViaWrtService(serviceId) {
  const bridge = globalThis.__NUVIO_TIZEN_WRT_SERVICE__;
  const wrtService =
    (bridge && typeof bridge.startService === "function" ? bridge : bridge?.default) ||
    globalThis.wrt?.service ||
    globalThis.webapis?.wrt?.service;
  if (wrtService && typeof wrtService.startService === "function") {
    try {
      return await invokeCallbackApi(wrtService.startService.bind(wrtService), [serviceId]);
    } catch (firstError) {
      return invokeCallbackApi(wrtService.startService.bind(wrtService), [{ id: serviceId }]).catch(() => {
        throw firstError;
      });
    }
  }
  const Service = bridge?.Service || bridge?.default?.Service;
  if (typeof Service === "function") {
    const instance = new Service(serviceId);
    const startResult = typeof instance.start === "function" ? instance.start() : null;
    if (startResult && typeof startResult.then === "function") {
      return startResult;
    }
    return startResult;
  }
  throw new Error("wrt:service.startService unavailable");
}

async function requestServiceStart(serviceId) {
  const capabilities = TizenCapabilities.get();
  const starters = {
    "tizen-application-launch": () => startViaTizenApplication(serviceId),
    "tizen-application-control-default": () => startViaApplicationControl(serviceId),
    "wrt-service": () => startViaWrtService(serviceId)
  };
  const methods = getTizenPlaybackHeadersStartMethods({
    tizenMajorVersion: capabilities.tizenMajorVersion || 0
  });
  const errors = [];
  const deadline = Date.now() + START_TIMEOUT_MS;
  for (const method of methods) {
    if (Date.now() >= deadline) break;
    try {
      await withTimeout(starters[method](), SERVICE_START_CALL_TIMEOUT_MS, `${method} service start call timed out`);
    } catch (error) {
      errors.push(`${method}: ${error?.message || error}`);
      continue;
    }
    try {
      const remaining = Math.max(500, deadline - Date.now());
      const reachable = await waitForLocalBaseUrl(Math.min(4000, remaining));
      return { method, reachable };
    } catch (error) {
      errors.push(`${method}: ${error?.message || error}`);
    }
  }
  throw new Error(errors.join("; ") || "Tizen playback headers service did not start");
}

async function probeBaseUrl(baseUrl, timeoutMs = PROBE_TIMEOUT_MS) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  return withTimeout(
    (async () => {
      const response = await fetch(`${baseUrl}/ping`, {
        method: "GET",
        cache: "no-cache",
        signal: controller?.signal
      });
      if (!response.ok) {
        throw new Error(`Tizen playback headers probe failed with HTTP ${response.status}`);
      }
      let json = null;
      try {
        json = await response.json();
      } catch (_) {
        json = null;
      }
      if (!json || json.ok !== true) {
        throw new Error("Tizen playback headers probe returned an invalid payload");
      }
      return { baseUrl, info: json };
    })(),
    timeoutMs,
    `Tizen playback headers probe timed out for ${baseUrl}`,
    () => controller?.abort?.()
  );
}

async function findReachableLocalBaseUrl(timeoutMs = PROBE_TIMEOUT_MS) {
  let lastError = null;
  for (const baseUrl of LOCAL_BASE_URLS) {
    try {
      return await probeBaseUrl(baseUrl, timeoutMs);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("No local Tizen playback headers service responded");
}

async function waitForLocalBaseUrl(timeoutMs = START_TIMEOUT_MS) {
  const startedAt = Date.now();
  let lastError = null;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      return await findReachableLocalBaseUrl(1200);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  throw lastError || new Error("Timed out waiting for the local Tizen playback headers service");
}

export const TizenPlaybackHeadersService = {
  getLocalBaseUrls() {
    return [...LOCAL_BASE_URLS];
  },

  getServiceId,

  async probeBaseUrl(baseUrl, timeoutMs = PROBE_TIMEOUT_MS) {
    return probeBaseUrl(baseUrl, timeoutMs);
  },

  async findReachableLocalBaseUrl(timeoutMs = PROBE_TIMEOUT_MS) {
    return findReachableLocalBaseUrl(timeoutMs);
  },

  async ensureStarted({ purpose = "playback-headers" } = {}) {
    if (!isPlaybackHeadersServiceAvailableForRuntime()) {
      return {
        status: "unsupported",
        detail: "Tizen playback headers service is not available on this runtime"
      };
    }
    try {
      const existing = await findReachableLocalBaseUrl();
      return { status: "success", ...existing, started: false, purpose };
    } catch (_) {
      // Start lazily below.
    }
    if (!startPromise) {
      startPromise = (async () => {
        const serviceId = getServiceId();
        if (!serviceId) {
          throw new Error("Tizen playback headers service id is unavailable");
        }
        const { method, reachable } = await requestServiceStart(serviceId);
        return { ...reachable, serviceId, startMethod: method };
      })().finally(() => {
        startPromise = null;
      });
    }
    try {
      const result = await startPromise;
      return { status: "success", ...result, started: true, purpose };
    } catch (error) {
      return {
        status: "error",
        detail: error?.message || String(error || "Tizen playback headers service startup failed")
      };
    }
  }
};
