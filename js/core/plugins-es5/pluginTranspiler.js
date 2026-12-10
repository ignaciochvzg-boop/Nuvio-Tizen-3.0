/**
 * On-device ES5 transpiler for user plugin scrapers (BB1 layer 2).
 *
 * Chromium 47 (Tizen 3.0) can run ES5 but cannot parse modern JavaScript, and
 * there is no transpiler in the TV. Babel standalone is shipped as a local
 * asset and only loaded the first time a provider fails to compile, so the
 * normal path (already-ES5 providers) never pays for it.
 *
 * The transpiled source is cached in localStorage by provider id + manifest
 * version + a hash of the source. The next source request runs the cached ES5
 * directly, even after an app restart.
 *
 * Every API here is injectable so the cycle can be unit-tested in Node without
 * a DOM (see pluginTranspiler.test.mjs).
 */
export const TRANSPILE_CACHE_PREFIX = "nuvio.es5.transpiled.v1:";
export const TRANSPILE_CACHE_MAX_ENTRIES = 24;
export const TRANSPILE_CACHE_MAX_BYTES = 1.5 * 1024 * 1024;
export const TRANSPILE_MAX_SOURCE_BYTES = 2 * 1024 * 1024;
export const BABEL_ASSET_PATH = "assets/runtime/babel-standalone.js";
export const BABEL_LOAD_TIMEOUT_MS = 30000;

// Provider code runs inside a sloppy `new Function(...)` body in the worker.
// Chromium 47 only accepts let/const/class in strict mode and pays for arrow
// functions/classes it neither needs nor polyfills, so targeting IE11 makes
// preset-env emit plain ES5 syntax (var/function) that runs the same in the
// worker, in a classic script and inside new Function. Generators stay native
// (Chrome 39), so transform-regenerator remains excluded as in
// scripts/babelLegacyPass.mjs: its emitter is bigger and slower.
export const BABEL_TRANSFORM_OPTIONS = {
  sourceType: "script",
  comments: false,
  compact: false,
  presets: [
    [
      "env",
      {
        targets: { ie: "11" },
        modules: false,
        exclude: ["transform-regenerator"]
      }
    ]
  ]
};

/** FNV-1a 32-bit, enough to invalidate a cache entry when the source changes. */
export function providerCodeHash(code) {
  const text = String(code || "");
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul ? Math.imul(hash, 0x01000193) : (hash * 0x01000193) | 0;
  }
  return (hash >>> 0).toString(16);
}

/**
 * A compile-phase SyntaxError comes from `new Function(source)` in the worker.
 * The runtime marks it with `phase = "compile"` and preserves the name; only
 * that error is worth transpiling (a runtime SyntaxError, e.g. an unsupported
 * RegExp flag, is handled by the worker polyfills instead).
 */
export function isProviderCompileError(error) {
  if (!error) return false;
  if (error.phase === "compile") return true;
  if (error.name === "SyntaxError") return true;
  return /Unexpected (token|token ')|Invalid or unexpected token|SyntaxError/i.test(
    String(error.message || "")
  );
}

function cacheKeyFor({ id, version, hash }) {
  return `${TRANSPILE_CACHE_PREFIX}${String(id || "provider")}:${String(version || "1")}:${hash}`;
}

function defaultStorage() {
  try {
    return globalThis.localStorage || null;
  } catch (_) {
    return null;
  }
}

/**
 * Babel standalone is distributed as ES5 syntax, but it still uses a few
 * runtime APIs that Chromium 47 lacks. They have to exist before the asset is
 * evaluated (Object.hasOwn is called while Babel registers its builders).
 */
export function ensureBabelHostPolyfills(root = globalThis) {
  if (!root) return;
  const StringProto = root.String?.prototype;
  const ArrayProto = root.Array?.prototype;
  const ObjectCtor = root.Object;
  if (ObjectCtor && typeof ObjectCtor.hasOwn !== "function") {
    ObjectCtor.hasOwn = function (target, key) {
      if (target === null || target === undefined) {
        throw new TypeError("Cannot convert undefined or null to object");
      }
      return ObjectCtor.prototype.hasOwnProperty.call(target, key);
    };
  }
  if (ObjectCtor && typeof ObjectCtor.entries !== "function") {
    ObjectCtor.entries = function (target) {
      const source = ObjectCtor(target);
      return ObjectCtor.keys(source).map((key) => [key, source[key]]);
    };
  }
  if (ObjectCtor && typeof ObjectCtor.fromEntries !== "function") {
    ObjectCtor.fromEntries = function (iterable) {
      const result = {};
      const entries = ArrayProto ? ArrayProto.slice.call(iterable) : [];
      entries.forEach((entry) => {
        result[String(entry[0])] = entry[1];
      });
      return result;
    };
  }
  if (StringProto && typeof StringProto.replaceAll !== "function") {
    StringProto.replaceAll = function (search, replacement) {
      const value = String(this);
      if (search instanceof root.RegExp) {
        let flags = String(search.flags || "");
        if (flags.indexOf("g") === -1) flags += "g";
        return value.replace(new root.RegExp(search.source, flags), replacement);
      }
      return value.split(String(search)).join(String(replacement));
    };
  }
  if (StringProto && typeof StringProto.padStart !== "function") {
    StringProto.padStart = function (targetLength, padString) {
      const value = String(this);
      const length = Math.trunc(Number(targetLength) || 0);
      if (length <= value.length) return value;
      let pad = padString === undefined ? " " : String(padString);
      if (!pad) return value;
      let filler = "";
      while (filler.length < length - value.length) filler += pad;
      return filler.slice(0, length - value.length) + value;
    };
  }
  if (ArrayProto && typeof ArrayProto.flatMap !== "function") {
    ArrayProto.flatMap = function (callback, thisArg) {
      const output = [];
      for (let index = 0; index < this.length; index += 1) {
        const mapped = callback.call(thisArg, this[index], index, this);
        if (Array.isArray(mapped)) output.push(...mapped);
        else output.push(mapped);
      }
      return output;
    };
  }
}

function scriptBaseUrl() {
  try {
    return new URL(
      BABEL_ASSET_PATH,
      globalThis.document?.baseURI || globalThis.location?.href
    ).toString();
  } catch (_) {
    return BABEL_ASSET_PATH;
  }
}

function loadBabelWithScriptTag(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const document = globalThis.document;
    if (!document) {
      reject(new Error("Babel asset cannot be injected without a document"));
      return;
    }
    let settled = false;
    let timer = 0;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    const script = document.createElement("script");
    script.src = url;
    script.async = true;
    script.onload = () => finish(resolve, null);
    script.onerror = () => finish(reject, new Error(`Babel asset failed to load (${url})`));
    timer = setTimeout(
      () => finish(reject, new Error("Babel asset load timed out")),
      Math.max(1000, Number(timeoutMs) || BABEL_LOAD_TIMEOUT_MS)
    );
    (document.head || document.documentElement || document.body).appendChild(script);
  });
}

async function defaultLoadBabel() {
  if (typeof globalThis.Babel?.transform === "function") return globalThis.Babel;
  ensureBabelHostPolyfills(globalThis);
  await loadBabelWithScriptTag(scriptBaseUrl(), BABEL_LOAD_TIMEOUT_MS);
  if (typeof globalThis.Babel?.transform !== "function") {
    throw new Error("Babel asset did not expose Babel.transform");
  }
  return globalThis.Babel;
}

function readCacheEntry(storage, key) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.code !== "string") return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function listCacheKeys(storage) {
  if (!storage) return [];
  const keys = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (typeof key === "string" && key.indexOf(TRANSPILE_CACHE_PREFIX) === 0) {
        keys.push(key);
      }
    }
  } catch (_) {
    return [];
  }
  return keys;
}

export function clearProviderTranspileCache(storage = defaultStorage()) {
  const removed = listCacheKeys(storage);
  removed.forEach((key) => {
    try {
      storage.removeItem(key);
    } catch (_) {
      // Ignore storage failures.
    }
  });
  return removed.length;
}

export function createProviderTranspiler({
  storage = defaultStorage(),
  loadBabel = defaultLoadBabel,
  maxEntries = TRANSPILE_CACHE_MAX_ENTRIES,
  maxBytes = TRANSPILE_CACHE_MAX_BYTES,
  maxSourceBytes = TRANSPILE_MAX_SOURCE_BYTES,
  logger = typeof console !== "undefined" ? console : null
} = {}) {
  const memoryCache = new Map();
  let babelPromise = null;

  function getBabel() {
    if (!babelPromise) {
      babelPromise = Promise.resolve()
        .then(() => loadBabel())
        .catch((error) => {
          // Allow a later retry (e.g. the asset was still being written).
          babelPromise = null;
          throw error;
        });
    }
    return babelPromise;
  }

  function evict() {
    if (!storage) return;
    const keys = listCacheKeys(storage);
    if (!keys.length) return;
    const entries = keys
      .map((key) => {
        const entry = readCacheEntry(storage, key);
        return entry
          ? { key, savedAt: Number(entry.savedAt) || 0, size: String(entry.code).length }
          : null;
      })
      .filter(Boolean)
      .sort((left, right) => left.savedAt - right.savedAt);
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    let count = entries.length;
    for (const entry of entries) {
      if (count <= maxEntries && total <= maxBytes) break;
      try {
        storage.removeItem(entry.key);
      } catch (_) {
        // Ignore storage failures.
      }
      count -= 1;
      total -= entry.size;
    }
  }

  function readCached({ id, version, hash }) {
    const key = cacheKeyFor({ id, version, hash });
    const memory = memoryCache.get(key);
    if (memory) return memory;
    const stored = readCacheEntry(storage, key);
    if (!stored) return null;
    memoryCache.set(key, stored.code);
    return stored.code;
  }

  function writeCached({ id, version, hash }, code, fromCache = false) {
    const key = cacheKeyFor({ id, version, hash });
    memoryCache.set(key, code);
    if (!storage || fromCache) return;
    if (String(code).length > maxBytes) return;
    try {
      storage.setItem(key, JSON.stringify({ v: 1, code, savedAt: Date.now() }));
      evict();
    } catch (_) {
      // Quota exceeded: the in-memory copy still helps this session.
      try {
        evict();
        storage.setItem(key, JSON.stringify({ v: 1, code, savedAt: Date.now() }));
      } catch (__) {
        // Give up on persistence for this entry.
      }
    }
  }

  return {
    /**
     * Returns ES5 code for a provider. Resolves from cache when possible and
     * transpiles otherwise. Never mutates the original source.
     */
    async transpile(code, { id = "provider", version = "1", logger: log = logger } = {}) {
      const source = String(code || "");
      if (!source.trim()) throw new Error("Provider code is empty");
      if (source.length > maxSourceBytes) {
        throw new Error(`Provider code is too large to transpile (${source.length} bytes)`);
      }
      const hash = providerCodeHash(source);
      const cached = readCached({ id, version, hash });
      if (cached) {
        return { code: cached, fromCache: true, hash };
      }
      const startedAt = Date.now();
      const Babel = await getBabel();
      if (typeof Babel?.transform !== "function") {
        throw new Error("Babel is unavailable");
      }
      let result;
      try {
        result = Babel.transform(source, BABEL_TRANSFORM_OPTIONS);
      } catch (scriptError) {
        // Some providers are bundled as modules; retry with "unambiguous".
        try {
          result = Babel.transform(source, {
            ...BABEL_TRANSFORM_OPTIONS,
            sourceType: "unambiguous"
          });
        } catch (_) {
          throw scriptError;
        }
      }
      const output = String(result?.code || "");
      if (!output.trim()) throw new Error("Babel returned empty output");
      writeCached({ id, version, hash }, output);
      try {
        log?.info?.(
          `[es5] transpiled ${id}@${version} in ${Date.now() - startedAt} ms (${source.length} -> ${output.length} bytes)`
        );
      } catch (_) {
        // Logging must not break the provider.
      }
      return { code: output, fromCache: false, hash };
    },

    /** Exposed for diagnostics and tests. */
    isCached(code, { id = "provider", version = "1" } = {}) {
      return Boolean(readCached({ id, version, hash: providerCodeHash(code) }));
    },

    clear() {
      memoryCache.clear();
      clearProviderTranspileCache(storage);
    }
  };
}

/**
 * The worker injects its ES5 polyfill banner before any provider runs, so the
 * transpiler only has to lower syntax and never duplicates the banner into the
 * cached source (see es5WorkerPolyfills.js).
 */
export const ProviderTranspiler = createProviderTranspiler();
