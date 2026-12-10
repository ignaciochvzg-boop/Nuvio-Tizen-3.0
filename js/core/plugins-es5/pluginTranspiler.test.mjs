import assert from "node:assert/strict";
import { test } from "node:test";
import Babel from "@babel/standalone";
import {
  ProviderTranspiler,
  TRANSPILE_CACHE_MAX_ENTRIES,
  clearProviderTranspileCache,
  createProviderTranspiler,
  ensureBabelHostPolyfills,
  isProviderCompileError,
  providerCodeHash
} from "./pluginTranspiler.js";

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get length() {
      return values.size;
    },
    key(index) {
      return [...values.keys()][index] ?? null;
    },
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
    removeItem(key) {
      values.delete(key);
    }
  };
}

const MODERN_PROVIDER = `
const API = "https://example.test/api";
async function fetchJson(url) {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  return response.json();
}
const getStreams = async (tmdbId, mediaType, season, episode) => {
  const suffix = mediaType === "series" ? \`/tv/\${tmdbId}/\${season}/\${episode}\` : \`/movie/\${tmdbId}\`;
  const data = await fetchJson(API + suffix);
  return (data.results ?? []).map(({ title, url, quality }) => ({
    name: title,
    url,
    quality: quality || "HD"
  }));
};
module.exports = { getStreams };
`;

test("providerCodeHash is stable and changes with the source", () => {
  assert.equal(providerCodeHash("abc"), providerCodeHash("abc"));
  assert.notEqual(providerCodeHash("abc"), providerCodeHash("abd"));
});

test("only compile-phase failures are considered transpilable", () => {
  const compile = new Error("Unexpected token '>'");
  compile.name = "SyntaxError";
  compile.phase = "compile";
  assert.equal(isProviderCompileError(compile), true);

  const runtime = new Error("response.json is not a function");
  runtime.name = "TypeError";
  runtime.phase = "runtime";
  assert.equal(isProviderCompileError(runtime), false);
  assert.equal(isProviderCompileError(null), false);
});

test("modern syntax is lowered to something Chromium 47 can parse", async () => {
  const transpiler = createProviderTranspiler({
    storage: fakeStorage(),
    loadBabel: () => Babel,
    logger: null
  });
  const result = await transpiler.transpile(MODERN_PROVIDER, { id: "modern", version: "1" });
  assert.equal(result.fromCache, false);
  assert.ok(result.code.length > 0);
  assert.ok(!result.code.includes("=>"), "arrow functions must be gone");
  assert.ok(!result.code.includes("`"), "template literals must be gone");
  assert.ok(!/\b(const|let)\s/.test(result.code), "block scoping must be gone");
  assert.ok(!/\bclass\s/.test(result.code), "classes must be gone");
  assert.doesNotThrow(() => new Function("require", "module", "exports", result.code));
});

test("the transpiled copy is cached by provider id, version and source hash", async () => {
  const storage = fakeStorage();
  const transpiler = createProviderTranspiler({ storage, loadBabel: () => Babel, logger: null });
  await transpiler.transpile(MODERN_PROVIDER, { id: "cached", version: "2" });
  const keys = [];
  for (let index = 0; index < storage.length; index += 1) keys.push(storage.key(index));
  assert.equal(keys.length, 1);
  assert.match(keys[0], /^nuvio\.es5\.transpiled\.v1:cached:2:/);

  const second = await transpiler.transpile(MODERN_PROVIDER, { id: "cached", version: "2" });
  assert.equal(second.fromCache, true);

  const otherVersion = await transpiler.transpile(MODERN_PROVIDER, { id: "cached", version: "3" });
  assert.equal(otherVersion.fromCache, false);
});

test("a changed source at the same version misses the cached entry", async () => {
  const storage = fakeStorage();
  const transpiler = createProviderTranspiler({ storage, loadBabel: () => Babel, logger: null });
  await transpiler.transpile("module.exports = { getStreams() { return []; } };", {
    id: "same",
    version: "1"
  });
  const second = await transpiler.transpile(
    "module.exports = { getStreams() { return [{ url: 'https://v/1' }]; } };",
    { id: "same", version: "1" }
  );
  assert.equal(second.fromCache, false);
});

test("the cache never keeps more than the configured number of entries", async () => {
  const storage = fakeStorage();
  const transpiler = createProviderTranspiler({
    storage,
    loadBabel: () => Babel,
    maxEntries: 2,
    maxBytes: 10 * 1024 * 1024,
    logger: null
  });
  for (let index = 0; index < 3; index += 1) {
    await transpiler.transpile(`module.exports = { getStreams() { return [${index}]; } };`, {
      id: `provider-${index}`,
      version: "1"
    });
  }
  assert.ok(storage.length <= 2, `expected <= 2 entries, got ${storage.length}`);
});

test("clearing the cache removes every persisted transpiled provider", async () => {
  const storage = fakeStorage({
    "nuvio.es5.transpiled.v1:a:1:deadbeef": JSON.stringify({ code: "x" }),
    unrelated: "keep"
  });
  assert.equal(clearProviderTranspileCache(storage), 1);
  assert.equal(storage.getItem("unrelated"), "keep");
});

test("a source larger than the limit is rejected without transpiling", async () => {
  const transpiler = createProviderTranspiler({
    storage: fakeStorage(),
    loadBabel: () => Babel,
    maxSourceBytes: 16,
    logger: null
  });
  await assert.rejects(
    () => transpiler.transpile("module.exports = { getStreams() { return []; } };", { id: "big" }),
    /too large/
  );
});

test("the default transpiler exports the shared cache constants", () => {
  assert.equal(typeof ProviderTranspiler.transpile, "function");
  assert.ok(TRANSPILE_CACHE_MAX_ENTRIES > 0);
});

test("host polyfills cover the runtime APIs Babel standalone needs", () => {
  const isolatedRoot = {
    String: function String() {},
    Array: function Array() {},
    Object: function Object() {},
    RegExp
  };
  isolatedRoot.String.prototype = {};
  isolatedRoot.Array.prototype = { slice: Array.prototype.slice };
  ensureBabelHostPolyfills(isolatedRoot);
  assert.equal(typeof isolatedRoot.Object.hasOwn, "function");
  assert.equal(isolatedRoot.Object.hasOwn({ a: 1 }, "a"), true);
  assert.equal(typeof isolatedRoot.String.prototype.replaceAll, "function");
  assert.equal(typeof isolatedRoot.Array.prototype.flatMap, "function");
  // Idempotent: a second call keeps the existing functions.
  const hasOwn = isolatedRoot.Object.hasOwn;
  ensureBabelHostPolyfills(isolatedRoot);
  assert.equal(isolatedRoot.Object.hasOwn, hasOwn);
});
