/**
 * Repository/provider manager for the ES5 community runtime.
 *
 * It deliberately mirrors the upstream Nuvio contract instead of inventing a
 * new one:
 *   - a repository is a Nuvio `manifest.json` (name, version, scrapers[]);
 *   - the repository gets a local UUID when the user adds its URL;
 *   - every provider id is `${repositoryId}:${manifestScraperId}`;
 *   - provider code is `<manifest url base>/<filename>`.
 *
 * There is no built-in repository and the whole feature starts disabled.
 */
import { LocalStore } from "../storage/localStore.js";
import {
  androidJsScraperId,
  canonicalizePluginUrl,
  isVideoEasyScraper,
  normalizePluginManifest,
  pluginSupportsType,
  randomPluginUuid
} from "../player/pluginModels.js";
import { ES5_BRIDGE_TIMEOUT_MS, performEs5XhrFetch } from "./pluginRuntimeEs5Bridge.js";

export const ES5_STATE_VERSION = 1;
export const ES5_STATE_KEY_PREFIX = "pluginsEs5State:";
export const ES5_MAX_REPOSITORIES = 16;
export const ES5_MAX_PROVIDERS = 128;

function text(value) {
  return String(value == null ? "" : value).trim();
}

function clampText(value, maxLength) {
  return text(value).slice(0, maxLength);
}

export function createDefaultEs5State() {
  return {
    version: ES5_STATE_VERSION,
    enabled: false,
    repositories: []
  };
}

function normalizeTypes(value, fallback = ["movie", "tv"]) {
  if (!Array.isArray(value)) return fallback.slice();
  const types = value.map(text).filter(Boolean);
  return types.length ? types : fallback.slice();
}

function normalizeProvider(raw, repositoryId) {
  if (!raw || typeof raw !== "object") return null;
  const manifestId = text(raw.manifestId || raw.id);
  if (!manifestId) return null;
  const filename = text(raw.filename);
  const codeUrl = text(raw.codeUrl);
  if (!filename && !codeUrl) return null;
  return {
    id: text(raw.id) || androidJsScraperId(repositoryId, manifestId),
    manifestId,
    name: clampText(raw.name || manifestId, 120),
    description: clampText(raw.description, 400),
    version: clampText(raw.version, 40),
    filename,
    codeUrl,
    supportedTypes: normalizeTypes(raw.supportedTypes),
    supportedPlatforms: normalizeTypes(raw.supportedPlatforms, []),
    disabledPlatforms: normalizeTypes(raw.disabledPlatforms, []),
    enabled: raw.enabled !== false,
    manifestEnabled: raw.manifestEnabled !== false
  };
}

export function normalizeEs5State(raw) {
  const base = createDefaultEs5State();
  if (!raw || typeof raw !== "object") return base;
  const repositories = [];
  const seenIds = new Set();
  const seenUrls = new Set();
  const source = Array.isArray(raw.repositories) ? raw.repositories : [];
  source.slice(0, ES5_MAX_REPOSITORIES).forEach((entry) => {
    if (!entry || typeof entry !== "object") return;
    const url = canonicalizePluginUrl(entry.url, { manifest: true });
    if (!url || !/^https?:\/\//i.test(url)) return;
    const identity = url.toLowerCase();
    if (seenUrls.has(identity)) return;
    const id = text(entry.id) || randomPluginUuid();
    if (seenIds.has(id)) return;
    seenIds.add(id);
    seenUrls.add(identity);
    const providers = [];
    const seenProviders = new Set();
    (Array.isArray(entry.providers) ? entry.providers : [])
      .slice(0, ES5_MAX_PROVIDERS)
      .forEach((provider) => {
        const normalized = normalizeProvider(provider, id);
        if (!normalized || seenProviders.has(normalized.id)) return;
        seenProviders.add(normalized.id);
        providers.push(normalized);
      });
    repositories.push({
      id,
      url,
      name: clampText(entry.name, 120) || "Community repository",
      description: clampText(entry.description, 400),
      version: clampText(entry.version, 40),
      author: clampText(entry.author, 120),
      enabled: entry.enabled !== false,
      lastUpdated: Number(entry.lastUpdated) || 0,
      providers
    });
  });
  return {
    version: ES5_STATE_VERSION,
    enabled: raw.enabled === true,
    repositories
  };
}

export function providersFromManifest(manifest, repositoryId) {
  if (!manifest || !Array.isArray(manifest.scrapers)) return [];
  return manifest.scrapers
    .map((scraper) =>
      normalizeProvider(
        {
          id: androidJsScraperId(repositoryId, scraper.id),
          manifestId: scraper.id,
          name: scraper.name,
          description: scraper.description,
          version: scraper.version,
          filename: scraper.filename,
          codeUrl: scraper.codeUrl,
          supportedTypes: scraper.supportedTypes,
          supportedPlatforms: scraper.supportedPlatforms,
          disabledPlatforms: scraper.disabledPlatforms,
          enabled:
            scraper.enabled !== false &&
            !isVideoEasyScraper(scraper.id, scraper.name, scraper.filename),
          manifestEnabled: scraper.enabled !== false
        },
        repositoryId
      )
    )
    .filter(Boolean);
}

function memoryStorage() {
  const values = new Map();
  return {
    get(key, fallback) {
      return values.has(key) ? values.get(key) : fallback;
    },
    set(key, value) {
      values.set(key, value);
    },
    remove(key) {
      values.delete(key);
    }
  };
}

async function defaultFetchManifest(url) {
  const response = await performEs5XhrFetch(
    {
      url,
      method: "GET",
      headers: {
        Accept: "application/json",
        "Cache-Control": "no-cache"
      },
      timeoutMs: ES5_BRIDGE_TIMEOUT_MS,
      maxBodyBytes: 2 * 1024 * 1024
    },
    { XHRClass: globalThis.XMLHttpRequest }
  );
  if (!response.ok) {
    throw new Error(`Repository manifest request failed (${response.status || 0})`);
  }
  try {
    return JSON.parse(response.body || "{}");
  } catch (error) {
    throw new Error("Repository manifest is not valid JSON", { cause: error });
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createEs5RepositoryStore({
  profileId = "1",
  storage = LocalStore,
  fetchManifest = defaultFetchManifest,
  now = () => Date.now(),
  randomId = randomPluginUuid
} = {}) {
  const key = `${ES5_STATE_KEY_PREFIX}${String(profileId || "1")}`;
  const fallbackStorage = typeof storage?.get === "function" ? storage : memoryStorage();

  function read() {
    let stored = null;
    try {
      stored = fallbackStorage.get(key, null);
    } catch (_) {
      stored = null;
    }
    return normalizeEs5State(stored);
  }

  function write(state) {
    const normalized = normalizeEs5State(state);
    try {
      fallbackStorage.set(key, clone(normalized));
    } catch (_) {
      // Storage failures must not crash the settings screen or playback.
    }
    return normalized;
  }

  function findRepository(state, repositoryId) {
    return state.repositories.find((entry) => entry.id === repositoryId) || null;
  }

  async function loadManifest(url) {
    const raw = await fetchManifest(url);
    const manifest = normalizePluginManifest(raw, url);
    if (!manifest) {
      throw new Error("The URL is not a valid Nuvio provider repository");
    }
    if (!manifest.scrapers.length) {
      throw new Error("The repository does not declare any providers");
    }
    return manifest;
  }

  return {
    key,
    getState() {
      return clone(read());
    },
    setEnabled(enabled) {
      const state = read();
      state.enabled = enabled === true;
      return write(state);
    },
    async addRepository(input) {
      const rawUrl = typeof input === "string" ? input : input?.url;
      const url = canonicalizePluginUrl(rawUrl, { manifest: true });
      if (!url || !/^https?:\/\//i.test(url)) {
        throw new Error("Enter a valid http(s) repository URL");
      }
      const state = read();
      if (state.repositories.length >= ES5_MAX_REPOSITORIES) {
        throw new Error(`At most ${ES5_MAX_REPOSITORIES} repositories are supported`);
      }
      const identity = url.toLowerCase();
      if (state.repositories.some((entry) => entry.url.toLowerCase() === identity)) {
        throw new Error("That repository is already added");
      }
      const manifest = await loadManifest(url);
      const id = randomId();
      const repository = {
        id,
        url,
        name: clampText(manifest.name, 120) || "Community repository",
        description: clampText(manifest.description, 400),
        version: clampText(manifest.version, 40),
        author: clampText(manifest.author, 120),
        enabled: true,
        lastUpdated: now(),
        providers: providersFromManifest(manifest, id)
      };
      state.repositories.push(repository);
      write(state);
      return clone(repository);
    },
    async refreshRepository(repositoryId) {
      const state = read();
      const repository = findRepository(state, repositoryId);
      if (!repository) throw new Error("Repository not found");
      const manifest = await loadManifest(repository.url);
      const previous = new Map(repository.providers.map((entry) => [entry.id, entry]));
      const refreshed = providersFromManifest(manifest, repository.id).map((provider) => {
        const old = previous.get(provider.id);
        return old ? { ...provider, enabled: old.enabled } : provider;
      });
      repository.providers = refreshed;
      repository.name = clampText(manifest.name, 120) || repository.name;
      repository.description = clampText(manifest.description, 400);
      repository.version = clampText(manifest.version, 40);
      repository.author = clampText(manifest.author, 120);
      repository.lastUpdated = now();
      write(state);
      return clone(repository);
    },
    removeRepository(repositoryId) {
      const state = read();
      state.repositories = state.repositories.filter((entry) => entry.id !== repositoryId);
      return write(state);
    },
    setRepositoryEnabled(repositoryId, enabled) {
      const state = read();
      const repository = findRepository(state, repositoryId);
      if (!repository) return clone(state);
      repository.enabled = enabled === true;
      return write(state);
    },
    setProviderEnabled(providerId, enabled) {
      const state = read();
      let found = false;
      state.repositories.forEach((repository) => {
        repository.providers.forEach((provider) => {
          if (provider.id !== providerId) return;
          provider.enabled = enabled === true;
          found = true;
        });
      });
      return found ? write(state) : clone(state);
    },
    listEnabledProviders(mediaType) {
      const state = read();
      if (!state.enabled) return [];
      const providers = [];
      state.repositories.forEach((repository) => {
        if (!repository.enabled) return;
        repository.providers.forEach((provider) => {
          if (!provider.enabled) return;
          if (!pluginSupportsType(provider.supportedTypes, mediaType)) return;
          providers.push({
            ...clone(provider),
            repositoryId: repository.id,
            repositoryName: repository.name
          });
        });
      });
      return providers;
    },
    hasCompatibleProviders(mediaType) {
      return this.listEnabledProviders(mediaType).length > 0;
    },
    clear() {
      return write(createDefaultEs5State());
    }
  };
}
