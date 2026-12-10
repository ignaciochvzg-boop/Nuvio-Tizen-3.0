/**
 * ES5 community provider runtime (lazy, isolated, no QuickJS).
 *
 * One classic Web Worker runs one provider and is terminated afterwards, so a
 * provider that throws, hangs or leaks memory cannot stop the remaining
 * providers. The default budget is ~6 s per provider (configurable through the
 * manager) and every worker is only created when a source request arrives.
 */
import { performEs5XhrFetch, ES5_BRIDGE_TIMEOUT_MS } from "./pluginRuntimeEs5Bridge.js";
import { jsPluginMediaType } from "../player/pluginModels.js";
import { ProviderTranspiler, isProviderCompileError } from "./pluginTranspiler.js";

export const ES5_PROVIDER_TIMEOUT_MS = 8000;
export const ES5_PROVIDER_MAX_CONCURRENT = 2;
export const ES5_PROVIDER_MAX_RESULTS = 150;
export const ES5_CODE_CACHE_TTL_MS = 30 * 60 * 1000;
export const ES5_CODE_MAX_BYTES = 5 * 1024 * 1024;

function workerUrl() {
  if (globalThis.__NUVIO_ES5_PLUGIN_WORKER_URL__) {
    return String(globalThis.__NUVIO_ES5_PLUGIN_WORKER_URL__);
  }
  try {
    return new URL(
      "assets/runtime/plugins-es5-worker.js",
      document.baseURI || location.href
    ).toString();
  } catch (_) {
    return "assets/runtime/plugins-es5-worker.js";
  }
}

function defaultWorkerFactory() {
  return new Worker(workerUrl());
}

export async function fetchProviderCodeViaBridge(provider) {
  const url = String(provider?.codeUrl || "").trim();
  if (!url) throw new Error("Provider code URL is missing");
  const response = await performEs5XhrFetch(
    {
      url,
      method: "GET",
      headers: {
        Accept: "application/javascript, text/javascript, */*",
        "Cache-Control": "no-cache"
      },
      timeoutMs: ES5_BRIDGE_TIMEOUT_MS,
      maxBodyBytes: ES5_CODE_MAX_BYTES
    },
    { XHRClass: globalThis.XMLHttpRequest }
  );
  if (!response.ok) {
    throw new Error(`Provider code request failed (${response.status || 0})`);
  }
  return response.body;
}

function abortError() {
  const error = new Error("Provider execution aborted");
  error.name = "AbortError";
  return error;
}

function cloneGroup(group) {
  try {
    return JSON.parse(JSON.stringify(group));
  } catch (_) {
    return group;
  }
}

export function createEs5Runtime({
  createWorker = defaultWorkerFactory,
  fetchProviderCode = fetchProviderCodeViaBridge,
  mapResult = (result) => result,
  transpileProvider = (code, options) => ProviderTranspiler.transpile(code, options),
  timeoutMs = ES5_PROVIDER_TIMEOUT_MS,
  maxConcurrent = ES5_PROVIDER_MAX_CONCURRENT,
  codeCacheTtlMs = ES5_CODE_CACHE_TTL_MS,
  now = () => Date.now(),
  logger = typeof console !== "undefined" ? console : null
} = {}) {
  const codeCache = new Map();
  const configuredTimeout = Math.max(1000, Number(timeoutMs) || ES5_PROVIDER_TIMEOUT_MS);
  const concurrency = Math.max(1, Math.min(8, Number(maxConcurrent) || 1));

  function readCachedCode(provider) {
    const url = String(provider?.codeUrl || "");
    const entry = codeCache.get(url);
    if (!entry) return "";
    if (now() - entry.createdAt >= codeCacheTtlMs) {
      codeCache.delete(url);
      return "";
    }
    return entry.code;
  }

  function writeCachedCode(provider, code) {
    const url = String(provider?.codeUrl || "");
    if (!url) return;
    if (codeCache.size >= 32) {
      const firstKey = codeCache.keys().next().value;
      if (firstKey !== undefined) codeCache.delete(firstKey);
    }
    codeCache.set(url, { code, createdAt: now() });
  }

  async function providerCode(provider) {
    const cached = readCachedCode(provider);
    if (cached) return cached;
    const code = await fetchProviderCode(provider);
    if (!code || !String(code).trim()) throw new Error("Provider code is empty");
    if (String(code).length > ES5_CODE_MAX_BYTES) throw new Error("Provider code is too large");
    writeCachedCode(provider, code);
    return code;
  }

  function performWorkerFetch(message) {
    const request = {
      url: message?.url,
      method: message?.options?.method || "GET",
      headers: message?.options?.headers || {},
      body: message?.options?.body == null ? null : message.options.body,
      timeoutMs: ES5_BRIDGE_TIMEOUT_MS,
      maxBodyBytes: ES5_CODE_MAX_BYTES
    };
    return performEs5XhrFetch(request, { XHRClass: globalThis.XMLHttpRequest })
      .then((response) => ({
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        url: response.url,
        headers: response.headers,
        body: response.body
      }))
      .catch((error) => ({
        error: String(error?.message || error || "Network request failed")
      }));
  }

  function runProviderInWorker({ code, provider, args, settings, signal }) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      let worker;
      try {
        worker = createWorker();
      } catch (error) {
        reject(error);
        return;
      }
      let settled = false;
      let timer = 0;

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        timer = 0;
        signal?.removeEventListener?.("abort", onAbort);
        try {
          worker.terminate();
        } catch (_) {
          // Already gone.
        }
      };
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      };
      const onAbort = () => finish(reject, abortError());

      signal?.addEventListener?.("abort", onAbort, { once: true });
      timer = setTimeout(() => {
        finish(reject, new Error(`Provider timed out after ${configuredTimeout} ms`));
      }, configuredTimeout);

      worker.onmessage = (event) => {
        const message = (event && event.data) || {};
        if (message.type === "fetch") {
          performWorkerFetch(message).then((result) => {
            if (settled) return;
            try {
              worker.postMessage({ type: "fetch-result", fetchId: message.fetchId, ...result });
            } catch (_) {
              // Worker already terminated.
            }
          });
          return;
        }
        if (message.type === "done") {
          finish(resolve, Array.isArray(message.results) ? message.results : []);
          return;
        }
        if (message.type === "error") {
          const error = new Error(String(message.error || "Provider execution failed"));
          error.name = String(message.errorName || "Error");
          error.phase = String(message.phase || "runtime");
          finish(reject, error);
        }
      };
      worker.onerror = (event) => {
        const detail = event && (event.message || event.error?.message);
        finish(reject, new Error(String(detail || "Provider worker failed")));
      };

      try {
        worker.postMessage({
          type: "run",
          requestId: `${provider.id}:${args.tmdbId}:${args.mediaType}:${args.season ?? ""}:${args.episode ?? ""}`,
          code,
          providerName: provider.name,
          args,
          settings: settings && typeof settings === "object" ? settings : {}
        });
      } catch (error) {
        finish(reject, error);
      }
    });
  }

  async function executeProvider(provider, { args, signal }) {
    try {
      if (signal?.aborted) return null;
      const code = await providerCode(provider);
      if (signal?.aborted) return null;
      // Mirror PluginManager: an episode request reaches a "series" scraper as
      // "series", the type its getStreams() expects, instead of TMDB "tv".
      const providerArgs = {
        ...args,
        mediaType: jsPluginMediaType(
          args.mediaType,
          provider.supportedTypes,
          args.season,
          args.episode
        )
      };
      let rawResults;
      try {
        rawResults = await runProviderInWorker({
          code,
          provider,
          args: providerArgs,
          settings: provider.settings || {},
          signal
        });
      } catch (error) {
        // Layer 2 (BB1): the worker reports compile-phase SyntaxErrors with a
        // marker. Only those can be fixed by lowering the source to ES5; the
        // transpiled copy is cached by provider id + manifest version.
        if (!isProviderCompileError(error) || typeof transpileProvider !== "function") {
          throw error;
        }
        const transpiled = await transpileProvider(code, {
          id: provider.id,
          version: provider.version || "1",
          logger
        });
        if (!transpiled?.code || signal?.aborted) throw error;
        try {
          logger?.info?.(
            `[es5] provider ${provider?.name || provider?.id || "unknown"} ran from ${
              transpiled.fromCache ? "transpiled cache" : "on-device transpile"
            }`
          );
        } catch (_) {
          // Logging must not break the retry.
        }
        rawResults = await runProviderInWorker({
          code: transpiled.code,
          provider,
          args: providerArgs,
          settings: provider.settings || {},
          signal
        });
      }
      if (signal?.aborted) return null;
      const streams = [];
      (Array.isArray(rawResults) ? rawResults : [])
        .slice(0, ES5_PROVIDER_MAX_RESULTS)
        .forEach((result) => {
          const mapped = mapResult(result, provider);
          if (mapped) streams.push(mapped);
        });
      return {
        sourceId: provider.id,
        sourceName: provider.name,
        repositoryId: provider.repositoryId,
        repositoryName: provider.repositoryName,
        streams
      };
    } catch (error) {
      if (error?.name !== "AbortError") {
        try {
          logger?.warn?.(
            `[es5] provider ${provider?.name || provider?.id || "unknown"} failed: ${String(
              error?.message || error
            )}`
          );
        } catch (_) {
          // Logging must not break isolation.
        }
      }
      return null;
    }
  }

  return {
    async getStreams({ providers = [], args = {}, signal = null, onGroup = null } = {}) {
      const groups = new Array(providers.length).fill(null);
      let nextIndex = 0;
      const runners = [];
      const runnerCount = Math.min(concurrency, providers.length);
      for (let slot = 0; slot < runnerCount; slot += 1) {
        runners.push(
          (async () => {
            while (!signal?.aborted) {
              const index = nextIndex;
              nextIndex += 1;
              if (index >= providers.length) return;
              const group = await executeProvider(providers[index], { args, signal });
              groups[index] = group;
              if (group && group.streams.length && typeof onGroup === "function") {
                try {
                  onGroup(cloneGroup(group));
                } catch (_) {
                  // A render error must not stop the remaining providers.
                }
              }
            }
          })()
        );
      }
      await Promise.all(runners);
      if (signal?.aborted) return [];
      return groups.filter(Boolean);
    },
    clearCodeCache() {
      codeCache.clear();
    }
  };
}
