/**
 * Public facade for the ES5 community provider feature.
 *
 * The whole subsystem is independent from the upstream QuickJS runtime: it
 * only activates on Tizen versions where QuickJS/WebAssembly plugins are not
 * available, it starts disabled, and it never includes a repository by
 * default. Results are merged into the normal stream pipeline, so the existing
 * `classifyStream`/`probeStreamUrl` filters stay authoritative.
 */
import { ProfileManager } from "../profile/profileManager.js";
import { TizenCapabilities } from "../../platform/tizen/tizenCapabilities.js";
import { resultToStream } from "../player/pluginManager.js";
import { ES5_MAX_REPOSITORIES, createEs5RepositoryStore } from "./pluginEs5RepositoryManager.js";
import { buildEs5CacheKey, createEs5StreamCache } from "./pluginEs5Cache.js";
import { createEs5Runtime } from "./pluginRuntimeEs5.js";

export const ES5_PLUGIN_MAX_CONCURRENT = 2;
export const ES5_PLUGIN_PROVIDER_TIMEOUT_MS = 8000;

export function isPluginEs5Supported(runtime = globalThis) {
  try {
    const capabilities = TizenCapabilities.get(runtime);
    if (!capabilities?.isTizen || capabilities.tizenPluginVersionSupported) return false;
    return typeof runtime?.Worker === "function" && typeof runtime?.XMLHttpRequest === "function";
  } catch (_) {
    return false;
  }
}

function activeProfileId() {
  try {
    return String(ProfileManager.getActiveProfileId() || "1");
  } catch (_) {
    return "1";
  }
}

export function createPluginEs5Manager({
  runtime = globalThis,
  getProfileId = activeProfileId,
  storeFactory = createEs5RepositoryStore,
  streamCache = createEs5StreamCache(),
  engine = null
} = {}) {
  const stores = new Map();
  let runtimeEngine = engine;

  function storeFor(profileId) {
    const id = String(profileId || "1");
    if (!stores.has(id)) {
      stores.set(id, storeFactory({ profileId: id }));
    }
    return stores.get(id);
  }

  function currentStore() {
    return storeFor(getProfileId());
  }

  function getEngine() {
    if (!runtimeEngine) {
      runtimeEngine = createEs5Runtime({
        mapResult: resultToStream,
        maxConcurrent: ES5_PLUGIN_MAX_CONCURRENT,
        timeoutMs: ES5_PLUGIN_PROVIDER_TIMEOUT_MS
      });
    }
    return runtimeEngine;
  }

  return {
    isSupported() {
      return isPluginEs5Supported(runtime);
    },

    isEnabled() {
      if (!isPluginEs5Supported(runtime)) return false;
      return currentStore().getState().enabled === true;
    },

    setEnabled(enabled) {
      return currentStore().setEnabled(enabled === true);
    },

    getState() {
      const state = currentStore().getState();
      return {
        ...state,
        supported: isPluginEs5Supported(runtime),
        maxRepositories: ES5_MAX_REPOSITORIES
      };
    },

    listRepositories() {
      return currentStore().getState().repositories;
    },

    async addRepository(url) {
      return currentStore().addRepository(url);
    },

    async refreshRepository(repositoryId) {
      streamCache.clear();
      return currentStore().refreshRepository(repositoryId);
    },

    removeRepository(repositoryId) {
      streamCache.clear();
      return currentStore().removeRepository(repositoryId);
    },

    setRepositoryEnabled(repositoryId, enabled) {
      streamCache.clear();
      return currentStore().setRepositoryEnabled(repositoryId, enabled);
    },

    setProviderEnabled(providerId, enabled) {
      streamCache.clear();
      return currentStore().setProviderEnabled(providerId, enabled);
    },

    hasCompatibleProviders(mediaType) {
      if (!this.isEnabled()) return false;
      return currentStore().hasCompatibleProviders(mediaType);
    },

    clearCache() {
      streamCache.clear();
      if (typeof runtimeEngine?.clearCodeCache === "function") runtimeEngine.clearCodeCache();
    },

    async getStreams({
      tmdbId = "",
      mediaType = "",
      season = null,
      episode = null,
      signal = null,
      onGroup = null,
      forceRefresh = false
    } = {}) {
      if (!this.isEnabled() || !tmdbId || !mediaType) return [];
      const profileId = String(getProfileId() || "1");
      const providers = currentStore().listEnabledProviders(mediaType);
      if (!providers.length) return [];
      const cacheKey = buildEs5CacheKey({
        profileId,
        tmdbId,
        mediaType,
        season,
        episode,
        providerIds: providers.map((provider) => provider.id)
      });
      if (!forceRefresh) {
        const cached = streamCache.get(cacheKey);
        if (cached) {
          if (typeof onGroup === "function") {
            cached.forEach((group) => {
              if (group?.streams?.length) {
                try {
                  onGroup(group);
                } catch (_) {
                  // Rendering errors stay inside the consumer.
                }
              }
            });
          }
          return cached;
        }
      }
      const groups = await getEngine().getStreams({
        providers,
        args: {
          tmdbId: String(tmdbId),
          mediaType: String(mediaType),
          season,
          episode
        },
        signal,
        onGroup
      });
      if (!signal?.aborted && groups.length) {
        streamCache.set(cacheKey, groups);
      }
      return groups;
    }
  };
}

export const PluginEs5Manager = createPluginEs5Manager();
