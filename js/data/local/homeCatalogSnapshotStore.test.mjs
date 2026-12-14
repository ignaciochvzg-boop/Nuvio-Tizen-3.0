import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildHomeCatalogSnapshotKey,
  compactHomeCatalogRows,
  HomeCatalogSnapshotStore,
  isHomeCatalogSnapshotFresh,
  isHomeCatalogSnapshotReusable
} from "./homeCatalogSnapshotStore.js";

const descriptors = [
  {
    addonBaseUrl: "https://a.example/",
    addonId: "a",
    type: "movie",
    catalogId: "top"
  },
  {
    addonBaseUrl: "https://b.example/",
    addonId: "b",
    type: "series",
    catalogId: "new"
  }
];

test("snapshot key is stable for the same profile, addons and Home order", () => {
  const prefs = { order: ["a:movie:top"], disabled: [], customTitles: {} };
  const first = buildHomeCatalogSnapshotKey({
    profileId: "2",
    addonDescriptors: descriptors,
    homeCatalogPrefs: prefs
  });
  const second = buildHomeCatalogSnapshotKey({
    profileId: "2",
    addonDescriptors: [...descriptors].reverse(),
    homeCatalogPrefs: { ...prefs, order: [...prefs.order] }
  });
  assert.equal(first, second);
  assert.match(first, /^2:/);
});

test("snapshot key changes when the profile or addons change", () => {
  const prefs = { order: ["a:movie:top"], disabled: [], customTitles: {} };
  const base = buildHomeCatalogSnapshotKey({
    profileId: "2",
    addonDescriptors: descriptors,
    homeCatalogPrefs: prefs
  });
  assert.notEqual(
    base,
    buildHomeCatalogSnapshotKey({
      profileId: "3",
      addonDescriptors: descriptors,
      homeCatalogPrefs: prefs
    })
  );
  assert.notEqual(
    base,
    buildHomeCatalogSnapshotKey({
      profileId: "2",
      addonDescriptors: descriptors.slice(0, 1),
      homeCatalogPrefs: prefs
    })
  );
});

test("row order and visibility keep the cached rows, titles do not", () => {
  const prefs = { order: ["a:movie:top"], disabled: [], customTitles: {} };
  const base = buildHomeCatalogSnapshotKey({
    profileId: "2",
    addonDescriptors: descriptors,
    homeCatalogPrefs: prefs
  });
  assert.equal(
    base,
    buildHomeCatalogSnapshotKey({
      profileId: "2",
      addonDescriptors: descriptors,
      homeCatalogPrefs: {
        order: ["b:series:new", "a:movie:top"],
        disabled: ["a:movie:top"],
        customTitles: {}
      }
    }),
    "order and visibility are applied at paint time"
  );
  assert.notEqual(
    base,
    buildHomeCatalogSnapshotKey({
      profileId: "2",
      addonDescriptors: descriptors,
      homeCatalogPrefs: {
        ...prefs,
        customTitles: { "a:movie:top": "My row" }
      }
    }),
    "the stored row name carries the custom title"
  );
});

function row(key, itemCount = 2) {
  return {
    addonId: "a",
    addonName: "A",
    addonBaseUrl: "https://a.example/",
    catalogId: "top",
    catalogName: "Top",
    apiType: "movie",
    type: "series",
    skipStep: 20,
    homeCatalogKey: key,
    homeCatalogDisableKey: key,
    loadingItems: [{ id: "loading" }],
    result: {
      status: "success",
      data: {
        items: Array.from({ length: itemCount }, (_, index) => ({
          id: `tt${index}`,
          name: `Title ${index}`,
          poster: `https://image.tmdb.org/t/p/w500/${index}.jpg`
        }))
      }
    }
  };
}

test("only successful catalog rows are written, with bounded items and no loading rows", () => {
  const collection = { rowKind: "collection", homeCatalogKey: "collection:1" };
  const failed = { ...row("failed"), result: { status: "error" } };
  const compact = compactHomeCatalogRows([
    collection,
    failed,
    row("a:movie:top", 200),
    { ...row("empty"), result: { status: "success", data: { items: [] } } }
  ]);
  assert.equal(compact.length, 1);
  assert.equal(compact[0].homeCatalogKey, "a:movie:top");
  assert.equal(compact[0].loadingItems, null);
  assert.equal(compact[0].type, "series", "the row type drives its title suffix and cache key");
  assert.equal(compact[0].skipStep, 20);
  assert.equal(compact[0].result.data.items.length, 60);
  assert.equal(compact[0].result.data.items[0].poster, "https://image.tmdb.org/t/p/w500/0.jpg");
});

test("snapshot freshness rejects another version, missing rows and expired records", () => {
  const now = 1_000_000_000;
  const fresh = { version: 3, savedAt: now - 1000, rows: [row("a")] };
  assert.equal(isHomeCatalogSnapshotFresh(fresh, now), true);
  assert.equal(isHomeCatalogSnapshotFresh({ ...fresh, version: 1 }, now), false);
  assert.equal(isHomeCatalogSnapshotFresh({ ...fresh, rows: null }, now), false);
  assert.equal(
    isHomeCatalogSnapshotFresh({ ...fresh, savedAt: now - 13 * 60 * 60 * 1000 }, now),
    false
  );
});

test("snapshot reusability keeps expired records within the SWR cap", () => {
  const now = 1_000_000_000;
  const fresh = { version: 3, savedAt: now - 1000, rows: [row("a")] };
  assert.equal(isHomeCatalogSnapshotReusable(fresh, now), true);
  assert.equal(
    isHomeCatalogSnapshotReusable({ ...fresh, savedAt: now - 13 * 60 * 60 * 1000 }, now),
    true,
    "past the TTL the snapshot is stale but still paintable"
  );
  assert.equal(
    isHomeCatalogSnapshotReusable({ ...fresh, savedAt: now - 8 * 24 * 60 * 60 * 1000 }, now),
    false,
    "past the hard cap the snapshot is dropped"
  );
  assert.equal(isHomeCatalogSnapshotReusable({ ...fresh, version: 2 }, now), false);
  assert.equal(isHomeCatalogSnapshotReusable({ ...fresh, rows: null }, now), false);
});

function installFakeIndexedDb() {
  const records = new Map();
  const request = (run) => {
    const result = {};
    queueMicrotask(() => {
      result.result = run();
      result.onsuccess?.();
    });
    return result;
  };
  const store = {
    put: (record) => {
      records.set(record.key, record);
      return {};
    },
    get: (key) => request(() => records.get(key)),
    delete: (key) => {
      records.delete(key);
      return {};
    },
    clear: () => {
      records.clear();
      return {};
    },
    getAll: () => request(() => [...records.values()]),
    getAllKeys: () => request(() => [...records.keys()])
  };
  const database = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => {},
    transaction: () => {
      const transaction = { objectStore: () => store };
      queueMicrotask(() => transaction.oncomplete?.());
      return transaction;
    }
  };
  globalThis.indexedDB = {
    open: () => {
      const result = {};
      queueMicrotask(() => {
        result.result = database;
        result.onupgradeneeded?.();
        result.onsuccess?.();
      });
      return result;
    }
  };
  return records;
}

test("snapshot store round-trips, expires and clears by profile", async () => {
  const records = installFakeIndexedDb();
  try {
    const key = buildHomeCatalogSnapshotKey({
      profileId: "2",
      addonDescriptors: descriptors,
      homeCatalogPrefs: { order: [], disabled: [], customTitles: {} }
    });
    await HomeCatalogSnapshotStore.clearAll();
    assert.equal(await HomeCatalogSnapshotStore.read({ key }), null);

    assert.equal(await HomeCatalogSnapshotStore.write({ key, rows: [row("a:movie:top")] }), true);
    const stored = await HomeCatalogSnapshotStore.read({ key });
    assert.equal(stored.length, 1);
    assert.equal(stored[0].result.data.items.length, 2);

    const record = records.get(key);
    record.savedAt = Date.now() - 13 * 60 * 60 * 1000;
    records.set(key, record);
    const stale = await HomeCatalogSnapshotStore.read({ key });
    assert.equal(stale.length, 1, "SWR paints the stale snapshot while Home revalidates");
    assert.equal(records.has(key), true, "a stale record inside the cap is kept");

    record.savedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
    records.set(key, record);
    assert.equal(await HomeCatalogSnapshotStore.read({ key }), null);
    assert.equal(records.has(key), false, "past the hard cap the record is deleted");

    await HomeCatalogSnapshotStore.write({ key, rows: [row("a:movie:top")] });
    const oldSchema = records.get(key);
    oldSchema.version = 2;
    records.set(key, oldSchema);
    assert.equal(await HomeCatalogSnapshotStore.read({ key }), null);
    assert.equal(
      records.has(key),
      true,
      "a record from an older schema is preserved for a future migration"
    );

    assert.equal(await HomeCatalogSnapshotStore.clearProfile("2"), true);
    assert.equal(await HomeCatalogSnapshotStore.read({ key }), null);
    assert.equal(records.has(key), false);
  } finally {
    delete globalThis.indexedDB;
  }
});

test("V3 snapshot budget: maxItemsPerRow caps every row and keeps the payload under 150 KB", async () => {
  // The store memoizes its database promise at module level, so this reuses
  // the fake IndexedDB installed by the round-trip test above; re-installing
  // keeps the global present if the suite is ever reordered.
  installFakeIndexedDb();
  try {
    const key = buildHomeCatalogSnapshotKey({
      profileId: "2",
      addonDescriptors: descriptors,
      homeCatalogPrefs: { order: [], disabled: [], customTitles: {} }
    });
    await HomeCatalogSnapshotStore.clearAll();
    const rows = Array.from({ length: 40 }, (_, index) => row(`a:movie:top${index}`, 60));
    assert.equal(await HomeCatalogSnapshotStore.write({ key, rows, maxItemsPerRow: 12 }), true);

    const stored = await HomeCatalogSnapshotStore.read({ key });
    assert.equal(stored.length, 40, "the store still bounds the row count");
    for (const entry of stored) {
      assert.equal(entry.result.data.items.length, 12);
    }
    assert.ok(
      JSON.stringify(stored).length <= 150 * 1024,
      `one profile's snapshot must stay under 150 KB, got ${JSON.stringify(stored).length}`
    );

    // Without the budget the legacy 60-item slice is unchanged.
    await HomeCatalogSnapshotStore.write({ key, rows: [row("a:movie:top", 60)] });
    const legacy = await HomeCatalogSnapshotStore.read({ key });
    assert.equal(legacy[0].result.data.items.length, 60);
  } finally {
    delete globalThis.indexedDB;
  }
});

test("per-profile cap keeps only the two newest snapshots of each profile", async () => {
  installFakeIndexedDb();
  try {
    await HomeCatalogSnapshotStore.clearAll();
    const write = async (key) => {
      assert.equal(await HomeCatalogSnapshotStore.write({ key, rows: [row("a")] }), true);
      // Distinct savedAt values so the trim order is deterministic.
      await new Promise((resolve) => setTimeout(resolve, 3));
    };

    await write("2:oldest");
    await write("2:middle");
    await write("2:newest");
    await write("3:only");

    assert.equal(
      await HomeCatalogSnapshotStore.read({ key: "2:oldest" }),
      null,
      "the oldest snapshot of the profile is dropped"
    );
    assert.notEqual(await HomeCatalogSnapshotStore.read({ key: "2:middle" }), null);
    assert.notEqual(await HomeCatalogSnapshotStore.read({ key: "2:newest" }), null);
    assert.notEqual(
      await HomeCatalogSnapshotStore.read({ key: "3:only" }),
      null,
      "another profile keeps its own budget"
    );
  } finally {
    delete globalThis.indexedDB;
  }
});
