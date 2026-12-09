import assert from "node:assert/strict";
import test from "node:test";
import {
  ES5_STATE_KEY_PREFIX,
  createDefaultEs5State,
  createEs5RepositoryStore,
  normalizeEs5State
} from "./pluginEs5RepositoryManager.js";

function memoryStorage() {
  const values = new Map();
  return {
    values,
    get(key, fallback) {
      return values.has(key) ? values.get(key) : fallback;
    },
    set(key, value) {
      values.set(key, JSON.parse(JSON.stringify(value)));
    },
    remove(key) {
      values.delete(key);
    }
  };
}

const MANIFEST = {
  name: "Example repository",
  version: "1.2.0",
  description: "Fixture",
  author: "Fixture author",
  scrapers: [
    {
      id: "alpha",
      name: "Alpha",
      version: "1.0.0",
      filename: "alpha.js",
      supportedTypes: ["movie", "tv"]
    },
    {
      id: "beta",
      name: "Beta",
      version: "1.0.0",
      filename: "beta.js",
      supportedTypes: ["tv"]
    }
  ]
};

function createStore({ manifest = MANIFEST, storage = memoryStorage(), ids = ["repo-uuid"] } = {}) {
  let index = 0;
  return {
    storage,
    store: createEs5RepositoryStore({
      profileId: "1",
      storage,
      fetchManifest: async () => manifest,
      now: () => 1234,
      randomId: () => ids[Math.min(index++, ids.length - 1)]
    })
  };
}

test("the feature starts disabled and never ships a default repository", () => {
  const state = createDefaultEs5State();
  assert.equal(state.enabled, false);
  assert.deepEqual(state.repositories, []);

  const normalized = normalizeEs5State({ enabled: true });
  assert.equal(normalized.enabled, true);
  // Even an enabled state without repositories stays empty lookups.
  assert.deepEqual(normalized.repositories, []);
});

test("adding a repository follows the upstream manifest contract", async () => {
  const { store, storage } = createStore();
  const repository = await store.addRepository("https://example.com/repo");

  assert.equal(repository.id, "repo-uuid");
  assert.equal(repository.url, "https://example.com/repo/manifest.json");
  assert.equal(repository.name, "Example repository");
  assert.equal(repository.providers.length, 2);
  // Android composites the provider identity as `${repositoryId}:${scraperId}`.
  assert.deepEqual(
    repository.providers.map((provider) => provider.id),
    ["repo-uuid:alpha", "repo-uuid:beta"]
  );
  // Provider code is always resolved next to the manifest.
  assert.equal(repository.providers[0].codeUrl, "https://example.com/repo/alpha.js");

  // Everything is stored per profile, never as a global default.
  assert.ok(storage.values.has(`${ES5_STATE_KEY_PREFIX}1`));
  assert.equal(store.getState().enabled, false);
});

test("a duplicate URL and an invalid manifest are rejected", async () => {
  const { store } = createStore();
  await store.addRepository("https://example.com/repo");
  await assert.rejects(
    () => store.addRepository("https://example.com/repo/manifest.json"),
    /already added/
  );

  const broken = createStore({ manifest: { name: "Missing version", scrapers: [] } });
  await assert.rejects(
    () => broken.store.addRepository("https://example.com/other"),
    /not a valid/
  );
});

test("enabled providers are filtered by feature flag, repository, toggle and media type", async () => {
  const { store } = createStore();
  const repository = await store.addRepository("https://example.com/repo");

  // Feature off: nothing is executable even with providers.
  assert.equal(store.listEnabledProviders("movie").length, 0);

  store.setEnabled(true);
  assert.deepEqual(
    store.listEnabledProviders("movie").map((provider) => provider.manifestId),
    ["alpha"]
  );
  assert.deepEqual(
    store.listEnabledProviders("tv").map((provider) => provider.manifestId),
    ["alpha", "beta"]
  );

  store.setProviderEnabled("repo-uuid:alpha", false);
  assert.deepEqual(
    store.listEnabledProviders("tv").map((provider) => provider.manifestId),
    ["beta"]
  );

  store.setRepositoryEnabled(repository.id, false);
  assert.equal(store.listEnabledProviders("tv").length, 0);

  store.setRepositoryEnabled(repository.id, true);
  assert.equal(store.hasCompatibleProviders("tv"), true);
  store.removeRepository(repository.id);
  assert.equal(store.hasCompatibleProviders("tv"), false);
});

test("refreshing a repository keeps the user's provider toggles", async () => {
  const { store } = createStore();
  await store.addRepository("https://example.com/repo");
  store.setProviderEnabled("repo-uuid:alpha", false);

  const refreshed = await store.refreshRepository("repo-uuid");
  assert.deepEqual(
    refreshed.providers.map((provider) => [provider.id, provider.enabled]),
    [
      ["repo-uuid:alpha", false],
      ["repo-uuid:beta", true]
    ]
  );
});

test("state survives a JSON round-trip through storage", async () => {
  const { store, storage } = createStore();
  await store.addRepository("https://example.com/repo");
  store.setEnabled(true);

  // Simulate a fresh app start with the same localStorage contents.
  const reopened = createEs5RepositoryStore({ profileId: "1", storage });
  const state = reopened.getState();
  assert.equal(state.enabled, true);
  assert.equal(state.repositories.length, 1);
  assert.equal(state.repositories[0].providers[0].id, "repo-uuid:alpha");
});
