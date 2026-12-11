import test from "node:test";
import assert from "node:assert/strict";
import { buildHeroBackdropSources } from "./homeImageHelpers.js";

const ON = {
  constrained: true,
  settings: { optimizationsEnabled: true, imageQuality: "BALANCED" }
};
const OFF_FAST = {
  constrained: true,
  settings: { optimizationsEnabled: true, imageQuality: "FAST" }
};

test("hero backdrop asks for exactly one final w780 URL on the first paint", () => {
  const item = {
    id: "tt-cc4",
    name: "Single request",
    background: "https://image.tmdb.org/t/p/w300/same.jpg",
    backdrop: "https://image.tmdb.org/t/p/w300/same.jpg",
    landscapePoster: "https://image.tmdb.org/t/p/w300/same.jpg"
  };
  const firstPaint = buildHeroBackdropSources({ ...item, heroMetaEnriching: false }, ON);

  // The catalog copies collapse into one URL before the boost, and that URL is
  // already the final w780 size: there is no second request for this title.
  assert.deepEqual(firstPaint, ["https://image.tmdb.org/t/p/w780/same.jpg"]);
  assert.equal(new Set(firstPaint).size, firstPaint.length);
  assert.equal(
    firstPaint.some((url) => url.includes("/w300/") || url.includes("/w185/")),
    false
  );
});

test("the enrichment commit resolves the same URL, so the backdrop never changes", () => {
  const item = {
    background: "https://image.tmdb.org/t/p/w300/same.jpg"
  };
  const before = buildHeroBackdropSources({ ...item, heroMetaEnriching: false }, ON);
  const after = buildHeroBackdropSources({ ...item, heroMetaEnriched: true }, ON);
  assert.deepEqual(before, after);
  assert.deepEqual(after, ["https://image.tmdb.org/t/p/w780/same.jpg"]);
});

test("without the quality boost the hero keeps the upstream light sizes", () => {
  const item = { background: "https://image.tmdb.org/t/p/w780/same.jpg" };
  assert.deepEqual(buildHeroBackdropSources(item, OFF_FAST), [
    "https://image.tmdb.org/t/p/w300/same.jpg"
  ]);
});

test("row cards keep their own normalizers: the hero helper does not touch them", () => {
  // buildHeroBackdropSources is only used by the hero display model; the
  // non-TMDB artwork stays as-is and no card URL is rewritten here.
  const item = { poster: "https://cdn.example.com/card.jpg" };
  assert.deepEqual(buildHeroBackdropSources(item, ON), ["https://cdn.example.com/card.jpg"]);
});
