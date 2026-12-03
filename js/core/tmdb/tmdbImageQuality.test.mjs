import test from "node:test";
import assert from "node:assert/strict";
import {
  TMDB_QUALITY_BOOST_SIZES,
  isTmdbImageQualityBoostEnabled,
  resizeTmdbImageUrl,
  applyHeroBackdropQuality,
  normalizeDetailBackdropUrl,
  boostTmdbLogoForQuality,
  boostTmdbPosterForQuality
} from "./tmdbImageQuality.js";

const ON = {
  constrained: true,
  settings: { optimizationsEnabled: true, imageQuality: "BALANCED" }
};
const OFF_NOT_CONSTRAINED = {
  constrained: false,
  settings: { optimizationsEnabled: true, imageQuality: "BALANCED" }
};
const OFF_NO_OPTIMIZATIONS = {
  constrained: true,
  settings: { optimizationsEnabled: false, imageQuality: "BALANCED" }
};
const OFF_FAST = {
  constrained: true,
  settings: { optimizationsEnabled: true, imageQuality: "FAST" }
};

test("V2 boost sizes are the documented w780/w300/w342 selection", () => {
  assert.deepEqual(TMDB_QUALITY_BOOST_SIZES, { backdrop: "w780", logo: "w300", poster: "w342" });
});

test("boost requires constrained profile + optimizations on + BALANCED mode", () => {
  assert.equal(isTmdbImageQualityBoostEnabled(ON), true);
  assert.equal(isTmdbImageQualityBoostEnabled(OFF_NOT_CONSTRAINED), false);
  assert.equal(isTmdbImageQualityBoostEnabled(OFF_NO_OPTIMIZATIONS), false);
  assert.equal(isTmdbImageQualityBoostEnabled(OFF_FAST), false);
  // Non-constrained short-circuits before reading any settings.
  assert.equal(isTmdbImageQualityBoostEnabled({ constrained: false }), false);
});

test("resizeTmdbImageUrl rewrites only image.tmdb.org size segments", () => {
  assert.equal(
    resizeTmdbImageUrl("https://image.tmdb.org/t/p/w300/bd.jpg", "w780"),
    "https://image.tmdb.org/t/p/w780/bd.jpg"
  );
  assert.equal(
    resizeTmdbImageUrl("https://image.tmdb.org/t/p/original/bd.jpg", "w780"),
    "https://image.tmdb.org/t/p/w780/bd.jpg"
  );
  assert.equal(
    resizeTmdbImageUrl("https://image.tmdb.org/t/p/w1280/bd.jpg", "w780"),
    "https://image.tmdb.org/t/p/w780/bd.jpg"
  );
  assert.equal(
    resizeTmdbImageUrl("//image.tmdb.org/t/p/w500/logo.png", "w300"),
    "//image.tmdb.org/t/p/w300/logo.png"
  );
  assert.equal(
    resizeTmdbImageUrl("https://cdn.example.com/art.jpg", "w780"),
    "https://cdn.example.com/art.jpg"
  );
  assert.equal(resizeTmdbImageUrl("", "w780"), "");
  assert.equal(resizeTmdbImageUrl(null, "w780"), "");
});

test("hero backdrop stays light until the enrich commit carries heroMetaEnriched", () => {
  const sources = [
    "https://image.tmdb.org/t/p/w300/light.jpg",
    "https://cdn.example.com/fallback.jpg"
  ];
  // First paint (no enrich flag): even with the boost on, the light list wins.
  assert.deepEqual(applyHeroBackdropQuality(sources, { heroMetaEnriching: false }, ON), sources);
  // Post-dwell enrich commit: TMDB candidates upgrade to w780, others stay.
  const enriched = applyHeroBackdropQuality(sources, { heroMetaEnriched: true }, ON);
  assert.deepEqual(enriched, [
    "https://image.tmdb.org/t/p/w780/light.jpg",
    "https://cdn.example.com/fallback.jpg"
  ]);
  // Enriched but boost off (FAST mode or normal device): unchanged.
  assert.deepEqual(
    applyHeroBackdropQuality(sources, { heroMetaEnriched: true }, OFF_FAST),
    sources
  );
  assert.deepEqual(
    applyHeroBackdropQuality(sources, { heroMetaEnriched: true }, OFF_NOT_CONSTRAINED),
    sources
  );
  assert.deepEqual(applyHeroBackdropQuality(sources, null, ON), sources);
});

test("detail backdrop: w780 with boost, upstream w300 cap without it", () => {
  const original = "https://image.tmdb.org/t/p/original/bd.jpg";
  const alreadyCapped = "https://image.tmdb.org/t/p/w300/bd.jpg";
  assert.equal(normalizeDetailBackdropUrl(original, ON), "https://image.tmdb.org/t/p/w780/bd.jpg");
  assert.equal(
    normalizeDetailBackdropUrl(alreadyCapped, ON),
    "https://image.tmdb.org/t/p/w780/bd.jpg"
  );
  assert.equal(
    normalizeDetailBackdropUrl(original, OFF_FAST),
    "https://image.tmdb.org/t/p/w300/bd.jpg"
  );
  assert.equal(
    normalizeDetailBackdropUrl(alreadyCapped, OFF_NOT_CONSTRAINED),
    "https://image.tmdb.org/t/p/w300/bd.jpg"
  );
  // Non-TMDB URLs pass through in both modes, like the upstream normalizer.
  assert.equal(
    normalizeDetailBackdropUrl("https://cdn.example.com/bg.jpg", ON),
    "https://cdn.example.com/bg.jpg"
  );
  assert.equal(
    normalizeDetailBackdropUrl("https://cdn.example.com/bg.jpg", OFF_FAST),
    "https://cdn.example.com/bg.jpg"
  );
});

test("enrichment logo and poster boost only with the quality gate on", () => {
  const logo = "https://image.tmdb.org/t/p/w154/logo.png";
  const poster = "https://image.tmdb.org/t/p/w185/poster.jpg";
  assert.equal(boostTmdbLogoForQuality(logo, ON), "https://image.tmdb.org/t/p/w300/logo.png");
  assert.equal(boostTmdbPosterForQuality(poster, ON), "https://image.tmdb.org/t/p/w342/poster.jpg");
  assert.equal(boostTmdbLogoForQuality(logo, OFF_FAST), logo);
  assert.equal(boostTmdbPosterForQuality(poster, OFF_NOT_CONSTRAINED), poster);
  // Missing artwork keeps its original value (toImageUrl returns null).
  assert.equal(boostTmdbLogoForQuality(null, ON), null);
  assert.equal(boostTmdbPosterForQuality(undefined, ON), undefined);
  assert.equal(boostTmdbPosterForQuality("", ON), "");
});
