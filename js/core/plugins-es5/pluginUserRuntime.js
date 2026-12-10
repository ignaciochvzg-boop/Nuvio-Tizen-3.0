/**
 * Native execution layer for the plugins the user already added to their own
 * account (Ajustes > Plugins).
 *
 * Nothing here changes how a repository or scraper is added: it reads the same
 * PluginStore state through PluginManager. It only covers the execution gap on
 * Tizen 3.0, where the QuickJS/WASM runtime cannot start (no WebAssembly, no
 * packaged plugin service) but a classic Web Worker runs ES5 natively.
 *
 * Layers (BB1):
 *   1. Every scraper code is fetched and executed as-is in the ES5 worker.
 *   2. If the worker reports a compile-phase SyntaxError, the transpiler lowers
 *      that provider to Chrome 47 and caches it by id + manifest version.
 *   3. If the platform can actually run QuickJS, the existing runtime remains
 *      the authority: this module stays disabled to avoid double execution.
 *
 * Failure isolation, per-session cache, 8 s timeout and result mapping are the
 * same ones used by the community provider feature.
 */
import { ProfileManager } from "../profile/profileManager.js";
import { getPluginCapabilitySnapshot } from "../player/pluginPolicy.js";
import { isExecutableScraper, pluginSupportsType } from "../player/pluginModels.js";
import { resultToStream } from "../player/pluginManager.js";
import { PluginCodeStore } from "../../data/local/pluginCodeStore.js";
import { PluginStore, getEffectivePluginProfileId } from "../../data/local/pluginStore.js";
import { buildEs5CacheKey, createEs5StreamCache } from "./pluginEs5Cache.js";
import { createEs5Runtime, fetchProviderCodeViaBridge } from "./pluginRuntimeEs5.js";

export const NATIVE_PLUGIN_PROVIDER_TIMEOUT_MS = 8000;
export const NATIVE_PLUGIN_MAX_CONCURRENT = 2;
export const NATIVE_PLUGIN_MAX_RESULTS = 300;

export function isNativePluginExecutionSupported(runtime = globalThis) {
  return typeof runtime?.Worker === "function" && typeof runtime?.XMLHttpRequest === "function";
}

/**
 * Layer 3 is only reachable when the platform can run the QuickJS runtime.
 * On Tizen 3.0 that is impossible (no WebAssembly), so `candidate` is false and
 * the native layer is the last one standing. When QuickJS *can* run, its path
 * already handles the scrapers and this module deliberately stays off.
 */
export function shouldExecuteNativePlugins(runtime = globalThis) {
  if (!isNativePluginExecutionSupported(runtime)) return false;
  try {
    return !getPluginCapabilitySnapshot().candidate;
  } catch (_) {
    return false;
  }
}

function activeProfileId() {
  try {
    return String(getEffectivePluginProfileId(ProfileManager.getActiveProfileId()) || "1");
  } catch (_) {
    return "1";
  }
}

function safeStoreState(profileId) {
  try {
    return PluginStore.get(profileId) || null;
  } catch (_) {
    return null;
  }
}

/**
 * Builds the provider rows the worker needs from the user's plugin state. It
 * uses the same eligibility rules as PluginManager (executable Nuvio JS repo,
 * enabled scraper, supported media type, code available).
 */
export function userProvidersForMediaType(state, mediaType) {
  if (!state || state.settings?.pluginsEnabled === false) return [];
  const repositories = Array.isArray(state.repositories) ? state.repositories : [];
  const scrapers = Array.isArray(state.scrapers) ? state.scrapers : [];
  const repositoryById = new Map(repositories.map((entry) => [entry.id, entry]));
  return scrapers
    .filter((scraper) => {
      const repository = repositoryById.get(scraper?.repositoryId);
      if (!repository || !isExecutableScraper(scraper, repository)) return false;
      if (scraper.codeAvailable === false) return false;
      if (!scraper.codeUrl) return false;
      return pluginSupportsType(scraper.supportedTypes, mediaType);
    })
    .map((scraper) => {
      const repository = repositoryById.get(scraper.repositoryId);
      return {
        id: scraper.id,
        manifestId: scraper.manifestId || scraper.id,
        name: scraper.name,
        version: String(scraper.version || "1"),
        filename: scraper.filename || "",
        codeUrl: scraper.codeUrl,
        supportedTypes: scraper.supportedTypes,
        repositoryId: repository.id,
        repositoryName: repository.name,
        settings: state.settings?.scraperSettings?.[scraper.id] || {}
      };
    });
}

export function createNativePluginRuntime({
  runtime = globalThis,
  getProfileId = activeProfileId,
  readState = safeStoreState,
  codeStore = PluginCodeStore,
  streamCache = createEs5StreamCache(),
  engine = null,
  timeoutMs = NATIVE_PLUGIN_PROVIDER_TIMEOUT_MS,
  maxConcurrent = NATIVE_PLUGIN_MAX_CONCURRENT
} = {}) {
  let runtimeEngine = engine;

  async function fetchProviderCode(provider) {
    const profileId = String(getProfileId() || "1");
    try {
      const cached = await codeStore.get(provider.id, profileId);
      if (
        cached?.code &&
        String(cached.code).trim() &&
        (!provider.version ||
          !cached.version ||
          String(cached.version) === String(provider.version))
      ) {
        return cached.code;
      }
    } catch (_) {
      // IndexedDB failures must not block the native fetch below.
    }
    const code = await fetchProviderCodeViaBridge(provider);
    try {
      codeStore.save(
        provider.id,
        code,
        { url: provider.codeUrl, version: provider.version },
        {
          profile: profileId
        }
      );
    } catch (_) {
      // Persisting the code is an optimization.
    }
    return code;
  }

  function getEngine() {
    if (!runtimeEngine) {
      runtimeEngine = createEs5Runtime({
        fetchProviderCode,
        mapResult: (result, provider) =>
          resultToStream(result, {
            id: provider.id,
            name: provider.name,
            repositoryId: provider.repositoryId
          }),
        maxConcurrent,
        timeoutMs,
        logger: typeof console !== "undefined" ? console : null
      });
    }
    return runtimeEngine;
  }

  function currentProviders(mediaType) {
    const profileId = String(getProfileId() || "1");
    return userProvidersForMediaType(readState(profileId), mediaType);
  }

  function hasCompatibleProviders(mediaType = "") {
    if (!shouldExecuteNativePlugins(runtime)) return false;
    return currentProviders(mediaType).length > 0;
  }

  return {
    isSupported() {
      return isNativePluginExecutionSupported(runtime);
    },

    isActive() {
      return shouldExecuteNativePlugins(runtime);
    },

    hasCompatibleProviders,

    async getStreams({
      tmdbId = "",
      mediaType = "",
      season = null,
      episode = null,
      signal = null,
      onGroup = null,
      forceRefresh = false
    } = {}) {
      if (!tmdbId || !mediaType) return [];
      if (!shouldExecuteNativePlugins(runtime)) return [];
      const state = readState(String(getProfileId() || "1"));
      const providers = userProvidersForMediaType(state, mediaType);
      if (!providers.length) return [];
      const groupByRepository = state?.settings?.groupStreamsByRepository === true;
      const cacheKey = buildEs5CacheKey({
        profileId: String(getProfileId() || "1"),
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
              if (!group?.streams?.length) return;
              try {
                onGroup(group);
              } catch (_) {
                // A render error must not stop the request.
              }
            });
          }
          return cached;
        }
      }
      const rawGroups = await getEngine().getStreams({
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
      if (signal?.aborted) return [];
      const groups = [];
      let emitted = 0;
      rawGroups.forEach((group) => {
        if (!group || emitted >= NATIVE_PLUGIN_MAX_RESULTS) return;
        const provider = providers.find((entry) => entry.id === group.sourceId);
        const streams = (Array.isArray(group.streams) ? group.streams : []).slice(
          0,
          Math.max(0, NATIVE_PLUGIN_MAX_RESULTS - emitted)
        );
        if (!streams.length) return;
        emitted += streams.length;
        groups.push({
          sourceId: groupByRepository ? group.repositoryId : group.sourceId,
          sourceName: groupByRepository ? group.repositoryName : group.sourceName,
          sourceLogo: null,
          repositoryId: group.repositoryId,
          repositoryName: group.repositoryName,
          streams,
          providerId: provider?.id || group.sourceId
        });
      });
      if (groups.length) streamCache.set(cacheKey, groups);
      return groups;
    },

    clearCache() {
      streamCache.clear();
      if (typeof runtimeEngine?.clearCodeCache === "function") runtimeEngine.clearCodeCache();
    }
  };
}

export const PluginNativeRuntime = createNativePluginRuntime();
