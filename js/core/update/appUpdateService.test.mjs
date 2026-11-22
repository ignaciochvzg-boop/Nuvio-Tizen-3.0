import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReleaseTag, isRemoteReleaseNewer, getLatestAppUpdate } from "./appUpdateService.js";
import { FORK_RELEASES_API_URL } from "../../config/forkInfo.js";

test("parseReleaseTag entiende los tags del fork", () => {
  assert.deepEqual(parseReleaseTag("v1.4.4-t2"), { parts: [1, 4, 4], revision: 2 });
  assert.deepEqual(parseReleaseTag("1.4.5"), { parts: [1, 4, 5], revision: 0 });
  assert.deepEqual(parseReleaseTag("V1.4.4"), { parts: [1, 4, 4], revision: 0 });
  assert.equal(parseReleaseTag("foo"), null);
  assert.equal(parseReleaseTag(""), null);
  assert.equal(parseReleaseTag(null), null);
});

test("isRemoteReleaseNewer compara versión base y revisión del fork", () => {
  // v1.4.4-t2 > 1.4.4 con revisión local 1
  assert.equal(isRemoteReleaseNewer("v1.4.4-t2", "1.4.4", 1), true);
  // v1.4.5 > 1.4.4-t9 (la versión pesa más que la revisión)
  assert.equal(isRemoteReleaseNewer("v1.4.5", "1.4.4-t9", 9), true);
  // tags desconocidos nunca disparan aviso
  assert.equal(isRemoteReleaseNewer("foo", "1.4.4", 0), false);
  // la misma versión + misma revisión no es más nueva
  assert.equal(isRemoteReleaseNewer("v1.4.4-t1", "1.4.4", 1), false);
  // una versión anterior no avisa
  assert.equal(isRemoteReleaseNewer("v1.4.3", "1.4.4", 0), false);
  // revisión 0 del remoto frente a 0 local: igualdad
  assert.equal(isRemoteReleaseNewer("1.4.4", "1.4.4", 0), false);
});

test("getLatestAppUpdate consulta el release del fork, no el del upstream", async () => {
  let requestedUrl = null;
  const fetchImpl = async (url) => {
    requestedUrl = url;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: "v9.9.9",
        name: "v9.9.9",
        body: "notas",
        html_url: "https://example.invalid/release"
      })
    };
  };
  const update = await getLatestAppUpdate({ currentVersion: "1.4.4", fetchImpl });
  assert.equal(requestedUrl, FORK_RELEASES_API_URL);
  assert.equal(update?.tag, "v9.9.9");
});

test("getLatestAppUpdate ignora tags no reconocidos (p. ej. del upstream)", async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ tag_name: "cmp-rewrite", name: "cmp-rewrite", body: "" })
  });
  const update = await getLatestAppUpdate({ currentVersion: "1.4.4", fetchImpl });
  assert.equal(update, null);
});

test("getLatestAppUpdate devuelve null si el remoto no es más nuevo", async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ tag_name: "v1.4.4-t1", name: "v1.4.4-t1", body: "" })
  });
  const update = await getLatestAppUpdate({
    currentVersion: "1.4.4",
    localRevision: 1,
    fetchImpl
  });
  assert.equal(update, null);

  const olderFetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ tag_name: "v1.4.3", name: "v1.4.3", body: "" })
  });
  const older = await getLatestAppUpdate({ currentVersion: "1.4.4", fetchImpl: olderFetchImpl });
  assert.equal(older, null);
});
