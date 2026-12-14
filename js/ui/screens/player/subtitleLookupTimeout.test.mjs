import assert from "node:assert/strict";
import test from "node:test";

const { raceWithTimeout } = await import("./subtitleLookupTimeout.js");

test("resolves with the inner value when it settles before the limit", async () => {
  assert.equal(await raceWithTimeout(Promise.resolve("ready"), 50, "lookup"), "ready");
});

test("rejects with a clear label when the optional lookup hangs", async () => {
  const hanging = new Promise(() => {});
  await assert.rejects(
    raceWithTimeout(hanging, 5, "Subtitle lookup"),
    /Subtitle lookup timed out after 5 ms/
  );
});

test("keeps the original rejection when the inner promise fails first", async () => {
  const failure = Promise.reject(new Error("addon offline"));
  failure.catch(() => {});
  await assert.rejects(raceWithTimeout(failure, 50, "lookup"), /addon offline/);
});

test("a zero limit leaves the inner promise untouched", async () => {
  assert.equal(await raceWithTimeout(Promise.resolve(7), 0, "lookup"), 7);
});
