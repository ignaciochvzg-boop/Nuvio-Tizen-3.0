import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearAddonPayloadCache,
  normalizeAddonCatalogPayload,
  normalizeAddonManifestPayload,
  normalizeAddonMetaPayload,
  normalizeAddonStreamsPayload,
  normalizeAddonSubtitlesPayload,
  parseAddonJson
} from "./addonPayloadAdapter.js";

const STREAMS_BODY = '{"streams":[{"url":"https://v/1"}]}';

test("JSON payloads with BOM, XSSI guards and trailing commas are recovered", () => {
  clearAddonPayloadCache();
  assert.deepEqual(parseAddonJson(`\uFEFF{"a":1}`), { a: 1 });
  assert.deepEqual(parseAddonJson(`)]}',\n{"a":1}`), { a: 1 });
  assert.deepEqual(parseAddonJson('{"a":1,}'), { a: 1 });
});

test("an HTML notice before the JSON body is ignored", () => {
  const body = '<html><body>rate limited</body></html>{"streams":[{"url":"https://v/1"}]}';
  const payload = parseAddonJson(body);
  assert.equal(payload.streams.length, 1);
});

test("a bracketed notice before the JSON body does not win the prefix scan", () => {
  const payload = parseAddonJson('[cached] {"streams":[{"url":"https://v/1"}]}');
  assert.equal(payload.streams.length, 1);
});

test("invalid JSON reports the label and a short excerpt", () => {
  assert.throws(
    () => parseAddonJson("<html>" + "x".repeat(500), { label: "add-on streams test" }),
    /add-on streams test returned invalid JSON: <html>/
  );
});

test("an oversized payload is rejected before parsing", () => {
  assert.throws(() => parseAddonJson("{}", { label: "add-on test", maxChars: 1 }), /too large/);
});

test("a parsed payload is served from the adapter cache", () => {
  clearAddonPayloadCache();
  const first = parseAddonJson(STREAMS_BODY);
  const second = parseAddonJson(STREAMS_BODY);
  assert.equal(first, second);
});

test("the adapter cache is bounded and drops the oldest body", () => {
  clearAddonPayloadCache();
  const bodies = Array.from({ length: 18 }, (_, index) => `{"index":${index}}`);
  const firstParsed = parseAddonJson(bodies[0]);
  bodies.slice(1).forEach((body) => parseAddonJson(body));
  assert.notEqual(parseAddonJson(bodies[0]), firstParsed);
  assert.equal(parseAddonJson(bodies[17]), parseAddonJson(bodies[17]));
});

test("streams accept an object, a bare array and a data wrapper", () => {
  assert.deepEqual(normalizeAddonStreamsPayload({ streams: [{ url: "a" }] }).streams, [
    { url: "a" }
  ]);
  assert.deepEqual(normalizeAddonStreamsPayload([{ url: "b" }]).streams, [{ url: "b" }]);
  assert.deepEqual(normalizeAddonStreamsPayload({ data: { streams: [{ url: "c" }] } }).streams, [
    { url: "c" }
  ]);
  assert.throws(() => normalizeAddonStreamsPayload("nope"), /invalid JSON/);
  assert.deepEqual(normalizeAddonStreamsPayload({ streams: [null, "x", { url: "d" }] }).streams, [
    { url: "d" }
  ]);
});

test("meta accepts a wrapper and a bare object", () => {
  assert.deepEqual(normalizeAddonMetaPayload({ meta: { id: "tt1" } }).meta, { id: "tt1" });
  assert.deepEqual(normalizeAddonMetaPayload({ id: "tt2", name: "Title" }).meta, {
    id: "tt2",
    name: "Title"
  });
  assert.equal(normalizeAddonMetaPayload({ irrelevant: true }).meta, null);
  assert.equal(normalizeAddonMetaPayload(null).meta, null);
});

test("catalogs accept a wrapper, a bare array and a data wrapper", () => {
  assert.deepEqual(normalizeAddonCatalogPayload({ metas: [{ id: "a" }] }).metas, [{ id: "a" }]);
  assert.deepEqual(normalizeAddonCatalogPayload([{ id: "b" }]).metas, [{ id: "b" }]);
  assert.deepEqual(normalizeAddonCatalogPayload({ data: { metas: [{ id: "c" }] } }).metas, [
    { id: "c" }
  ]);
  assert.throws(() => normalizeAddonCatalogPayload("bad"), /invalid JSON/);
});

test("subtitles accept a wrapper and a bare array", () => {
  assert.deepEqual(normalizeAddonSubtitlesPayload({ subtitles: [{ id: "s" }] }).subtitles, [
    { id: "s" }
  ]);
  assert.deepEqual(normalizeAddonSubtitlesPayload([{ id: "t" }]).subtitles, [{ id: "t" }]);
});

test("manifests coerce scalar fields into the shape mapManifest expects", () => {
  const manifest = normalizeAddonManifestPayload({
    id: "com.example",
    name: "Example",
    version: 3,
    types: "movie",
    resources: "stream",
    catalogs: { ignored: true },
    idPrefixes: "tt"
  });
  assert.deepEqual(manifest.types, ["movie"]);
  assert.deepEqual(manifest.resources, ["stream"]);
  assert.deepEqual(manifest.catalogs, []);
  assert.deepEqual(manifest.idPrefixes, ["tt"]);
  assert.equal(manifest.version, "3");
});

test("a manifest wrapped in a manifest key is unwrapped", () => {
  assert.equal(normalizeAddonManifestPayload({ manifest: { id: "x", name: "X" } }).id, "x");
  assert.equal(normalizeAddonManifestPayload(null), null);
  assert.throws(() => normalizeAddonManifestPayload("not json"), /invalid JSON/);
});
