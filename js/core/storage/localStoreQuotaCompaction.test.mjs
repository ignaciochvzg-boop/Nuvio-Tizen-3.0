import assert from "node:assert/strict";
import test from "node:test";

const QUOTA = 120;
const entries = new Map();

function rawLength(key, value) {
  let total = String(key).length + String(value).length;
  for (const [existingKey, existingValue] of entries) {
    if (existingKey !== key) total += existingKey.length + existingValue.length;
  }
  return total;
}

globalThis.localStorage = {
  get length() {
    return entries.size;
  },
  key(index) {
    return [...entries.keys()][index] ?? null;
  },
  getItem(key) {
    return entries.has(key) ? entries.get(key) : null;
  },
  setItem(key, value) {
    if (rawLength(key, value) > QUOTA) {
      const error = new Error("The quota has been exceeded.");
      error.name = "QuotaExceededError";
      throw error;
    }
    entries.set(String(key), String(value));
  },
  removeItem(key) {
    entries.delete(key);
  }
};

const { LocalStore } = await import("./localStore.js");
const { compactLocalStorage, isStorageQuotaError } = await import("./localStorageCompaction.js");

test("isStorageQuotaError recognizes the names Chromium and legacy engines use", () => {
  assert.equal(isStorageQuotaError({ name: "QuotaExceededError" }), true);
  assert.equal(isStorageQuotaError({ name: "NS_ERROR_DOM_QUOTA_REACHED" }), true);
  assert.equal(isStorageQuotaError(new Error("Storage quota exceeded")), true);
  assert.equal(isStorageQuotaError(new Error("SyntaxError")), false);
  assert.equal(isStorageQuotaError(null), false);
});

test("compaction removes rebuildable caches and keeps user data", () => {
  entries.clear();
  entries.set("access_token", "token-value");
  entries.set("profiles", '[{"id":"1"}]');
  entries.set("watchProgressItems", '{"1":[]}');
  entries.set("homeImageCache.v1", "x".repeat(40));
  entries.set("traktCachedStats:42", "y".repeat(40));

  const freed = compactLocalStorage();

  assert.ok(freed >= 80, `expected both caches to free bytes, got ${freed}`);
  assert.equal(entries.has("homeImageCache.v1"), false);
  assert.equal(entries.has("traktCachedStats:42"), false);
  assert.equal(entries.get("access_token"), "token-value");
  assert.equal(entries.get("profiles"), '[{"id":"1"}]');
  assert.equal(entries.get("watchProgressItems"), '{"1":[]}');
});

test("a quota failure frees caches and retries the user write once", () => {
  entries.clear();
  entries.set("profiles", "p".repeat(30));
  entries.set("homeImageCache.v1", "c".repeat(60));

  LocalStore.set("savedLibrary", { items: ["a".repeat(40)] });

  assert.equal(entries.has("homeImageCache.v1"), false, "the rebuildable cache is gone");
  assert.equal(entries.get("profiles"), "p".repeat(30), "user data is untouched");
  assert.deepEqual(LocalStore.get("savedLibrary"), { items: ["a".repeat(40)] });
});

test("a quota failure without compactable caches keeps the error and does not throw", () => {
  entries.clear();
  entries.set("profiles", "p".repeat(60));
  entries.set("savedLibrary", "s".repeat(40));

  const originalError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args);
  try {
    assert.doesNotThrow(() => LocalStore.set("savedLibrary", { items: ["b".repeat(60)] }));
  } finally {
    console.error = originalError;
  }
  assert.equal(logged.length, 1, "the failure is reported once");
  assert.equal(entries.get("savedLibrary"), "s".repeat(40), "the previous value stays");
});
