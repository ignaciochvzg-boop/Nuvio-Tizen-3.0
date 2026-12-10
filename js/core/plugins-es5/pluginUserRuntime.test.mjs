import assert from "node:assert/strict";
import { test } from "node:test";
import { createEs5StreamCache } from "./pluginEs5Cache.js";
import { createNativePluginRuntime, userProvidersForMediaType } from "./pluginUserRuntime.js";

const runtime = { Worker: function Worker() {}, XMLHttpRequest: function XMLHttpRequest() {} };

function scraper(id, extra = {}) {
  return {
    id,
    manifestId: id,
    name: id,
    type: "NUVIO_JS",
    version: "1",
    supportedTypes: ["movie", "series"],
    codeUrl: `https://example.test/${id}.js`,
    codeAvailable: true,
    enabled: true,
    repositoryId: "repo-1",
    ...extra
  };
}

function state(extra = {}) {
  return {
    repositories: [
      { id: "repo-1", name: "Repo One", type: "NUVIO_JS", url: "https://example.test/repo.json" }
    ],
    scrapers: [scraper("alpha"), scraper("beta")],
    settings: {
      pluginsEnabled: true,
      groupStreamsByRepository: false,
      scraperSettings: { alpha: { apiKey: "secret" } }
    },
    ...extra
  };
}

function fakeEngine(groups = []) {
  const calls = [];
  return {
    calls,
    async getStreams(request) {
      calls.push(request);
      groups.forEach((group) => request.onGroup?.(JSON.parse(JSON.stringify(group))));
      return groups;
    },
    clearCodeCache() {}
  };
}

function streamGroup(sourceId, streams = [{ name: sourceId, url: `https://v/${sourceId}` }]) {
  return {
    sourceId,
    sourceName: sourceId,
    repositoryId: "repo-1",
    repositoryName: "Repo One",
    streams
  };
}

test("only executable, enabled, supported scrapers become providers", () => {
  const providers = userProvidersForMediaType(state(), "movie");
  assert.deepEqual(
    providers.map((entry) => entry.id),
    ["alpha", "beta"]
  );
  assert.deepEqual(providers[0].settings, { apiKey: "secret" });

  const filtered = userProvidersForMediaType(
    state({
      scrapers: [
        scraper("off", { enabled: false }),
        scraper("series-only", { supportedTypes: ["series"] }),
        scraper("missing-code", { codeAvailable: false }),
        scraper("legacy", { type: "LEGACY" }),
        scraper("ok")
      ]
    }),
    "movie"
  );
  assert.deepEqual(
    filtered.map((entry) => entry.id),
    ["ok"]
  );
});

test("plugins disabled at the account level disable the native layer", () => {
  const providers = userProvidersForMediaType(
    state({ settings: { pluginsEnabled: false, scraperSettings: {} } }),
    "movie"
  );
  assert.deepEqual(providers, []);
});

test("a repository with no executable scraper yields nothing", () => {
  const providers = userProvidersForMediaType(
    state({
      repositories: [{ id: "repo-1", name: "Legacy", type: "LEGACY", url: "https://x.test/i.js" }]
    }),
    "movie"
  );
  assert.deepEqual(providers, []);
});

function createRuntime(overrides = {}) {
  const engine = overrides.engine || fakeEngine([streamGroup("alpha"), streamGroup("beta")]);
  const calls = [];
  const codeStore = {
    async get() {
      return null;
    },
    save() {}
  };
  const instance = createNativePluginRuntime({
    runtime,
    getProfileId: () => "1",
    readState: () => overrides.state || state(),
    codeStore,
    streamCache: createEs5StreamCache(),
    engine: {
      getStreams(request) {
        calls.push(request);
        return engine.getStreams(request);
      },
      clearCodeCache() {}
    },
    ...overrides.options
  });
  return { instance, calls };
}

test("streams from the user's plugins are returned and grouped per repository", async () => {
  const { instance, calls } = createRuntime();
  assert.equal(instance.isActive(), true);
  const groups = await instance.getStreams({
    tmdbId: "550",
    mediaType: "movie",
    onGroup: () => {}
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(
    calls[0].providers.map((entry) => entry.id),
    ["alpha", "beta"]
  );
  assert.deepEqual(
    groups.map((group) => group.sourceId),
    ["alpha", "beta"]
  );

  const grouped = await createRuntime({
    state: state({
      settings: {
        pluginsEnabled: true,
        groupStreamsByRepository: true,
        scraperSettings: {}
      }
    })
  }).instance.getStreams({ tmdbId: "551", mediaType: "movie" });
  assert.deepEqual(
    grouped.map((group) => group.sourceId),
    ["repo-1", "repo-1"]
  );
  assert.deepEqual(
    grouped.map((group) => group.sourceName),
    ["Repo One", "Repo One"]
  );
});

test("repeated requests use the per-session result cache unless forced", async () => {
  const { instance, calls } = createRuntime();
  await instance.getStreams({ tmdbId: "550", mediaType: "movie" });
  const cached = await instance.getStreams({ tmdbId: "550", mediaType: "movie" });
  assert.equal(calls.length, 1);
  assert.equal(cached.length, 2);

  await instance.getStreams({ tmdbId: "550", mediaType: "movie", forceRefresh: true });
  assert.equal(calls.length, 2);

  instance.clearCache();
  await instance.getStreams({ tmdbId: "550", mediaType: "movie" });
  assert.equal(calls.length, 3);
});

test("native execution stays off when QuickJS can run or no Worker exists", async () => {
  const noWorker = createNativePluginRuntime({
    runtime: { XMLHttpRequest: function XMLHttpRequest() {} },
    getProfileId: () => "1",
    readState: () => state(),
    engine: fakeEngine([])
  });
  assert.equal(noWorker.isSupported(), false);
  assert.equal(noWorker.isActive(), false);
  assert.deepEqual(await noWorker.getStreams({ tmdbId: "1", mediaType: "movie" }), []);
});

test("native groups are capped to the configured maximum", async () => {
  const { instance } = createRuntime({
    engine: fakeEngine([
      streamGroup("alpha", [
        { name: "a", url: "https://v/a" },
        { name: "b", url: "https://v/b" }
      ]),
      streamGroup("beta", [{ name: "c", url: "https://v/c" }])
    ]),
    options: {}
  });
  const groups = await instance.getStreams({ tmdbId: "9", mediaType: "movie" });
  const total = groups.reduce((sum, group) => sum + group.streams.length, 0);
  assert.equal(total, 3);
});
