/**
 * Per-session result cache for community providers. The cache key includes the
 * profile, media identity and the exact list of enabled providers, so enabling
 * or disabling a provider never returns stale groups from a different set.
 */

export const ES5_STREAM_CACHE_TTL_MS = 10 * 60 * 1000;

function cachePart(value) {
  return value == null || value === "" ? "" : String(value);
}

// Provider groups are plain JSON data. Storing (and returning) copies keeps a
// UI-side mutation from changing what a later request receives.
function cloneValue(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (_) {
    return value;
  }
}

export function buildEs5CacheKey({
  profileId = "1",
  tmdbId = "",
  mediaType = "",
  season = null,
  episode = null,
  providerIds = []
} = {}) {
  const providers = (Array.isArray(providerIds) ? providerIds : [])
    .map(cachePart)
    .filter(Boolean)
    .sort();
  return [
    cachePart(profileId) || "1",
    cachePart(tmdbId),
    cachePart(mediaType).toLowerCase(),
    cachePart(season),
    cachePart(episode),
    providers.join(",")
  ].join("|");
}

export function createEs5StreamCache({
  ttlMs = ES5_STREAM_CACHE_TTL_MS,
  now = () => Date.now(),
  maxEntries = 24
} = {}) {
  const entries = new Map();
  const configuredTtl = Math.max(0, Number(ttlMs) || 0);
  const limit = Math.max(1, Number(maxEntries) || 1);

  function prune() {
    const current = now();
    entries.forEach((entry, key) => {
      if (!entry || current - entry.createdAt >= configuredTtl) entries.delete(key);
    });
  }

  return {
    get(key) {
      if (!key || configuredTtl <= 0) return null;
      const entry = entries.get(key);
      if (!entry) return null;
      if (now() - entry.createdAt >= configuredTtl) {
        entries.delete(key);
        return null;
      }
      // Callers receive a copy so UI-side mutations cannot poison the cache.
      return cloneValue(entry.value);
    },
    set(key, value) {
      if (!key || configuredTtl <= 0) return;
      prune();
      if (entries.size >= limit) {
        const firstKey = entries.keys().next().value;
        if (firstKey !== undefined) entries.delete(firstKey);
      }
      entries.set(key, { value: cloneValue(value), createdAt: now() });
    },
    clear() {
      entries.clear();
    },
    get size() {
      prune();
      return entries.size;
    }
  };
}
