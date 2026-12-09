import assert from "node:assert/strict";
import test from "node:test";
import { buildEs5CacheKey, createEs5StreamCache } from "./pluginEs5Cache.js";

test("cache key includes profile, media identity and the enabled provider set", () => {
  const base = {
    profileId: "1",
    tmdbId: 550,
    mediaType: "movie",
    season: null,
    episode: null,
    providerIds: ["repo:b", "repo:a"]
  };
  const key = buildEs5CacheKey(base);
  assert.equal(key, "1|550|movie|||repo:a,repo:b");
  // The provider order does not matter, because the manager sorts the set.
  assert.equal(key, buildEs5CacheKey({ ...base, providerIds: ["repo:b", "repo:a"] }));
  // A different profile, media or provider set must miss the cache.
  assert.notEqual(key, buildEs5CacheKey({ ...base, profileId: "2" }));
  assert.notEqual(key, buildEs5CacheKey({ ...base, episode: 1 }));
  assert.notEqual(key, buildEs5CacheKey({ ...base, providerIds: ["repo:a"] }));
});

test("cache returns a defensive copy and honours the TTL", () => {
  let now = 1000;
  const cache = createEs5StreamCache({ ttlMs: 500, now: () => now, maxEntries: 4 });
  const value = [{ sourceId: "repo:a", streams: [{ url: "https://x" }] }];
  cache.set("k", value);

  // Mutating the caller's copy cannot poison the cached entry.
  value[0].streams[0].url = "https://mutated";
  assert.equal(cache.get("k")[0].streams[0].url, "https://x");

  now = 1499;
  assert.ok(cache.get("k"));
  now = 1500;
  assert.equal(cache.get("k"), null);
  assert.equal(cache.size, 0);
});

test("cache evicts the oldest entry when it reaches the limit", () => {
  const cache = createEs5StreamCache({ ttlMs: 10000, now: () => 0, maxEntries: 2 });
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  assert.equal(cache.size, 2);
  assert.equal(cache.get("a"), null);
  assert.equal(cache.get("b"), 2);
  assert.equal(cache.get("c"), 3);
});

test("a zero TTL disables the cache instead of storing forever", () => {
  const cache = createEs5StreamCache({ ttlMs: 0, now: () => 0 });
  cache.set("k", { ok: true });
  assert.equal(cache.get("k"), null);
  assert.equal(cache.size, 0);
});
