import test from "node:test";
import assert from "node:assert/strict";
import {
  TMDB_QUALITY_BOOST_SIZES,
  isTmdbImageQualityBoostEnabled,
  resizeTmdbImageUrl,
  applyHeroBackdropQuality,
  normalizeDetailBackdropUrl,
  resolveDetailBackdropUrl,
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

test("hero backdrop requests w780 on first paint and after enrichment (no two-step)", () => {
  const sources = [
    "https://image.tmdb.org/t/p/w300/light.jpg",
    "https://cdn.example.com/fallback.jpg"
  ];
  const expected = [
    "https://image.tmdb.org/t/p/w780/light.jpg",
    "https://cdn.example.com/fallback.jpg"
  ];
  // First paint: the final w780 URL, never the light w300 copy.
  assert.deepEqual(applyHeroBackdropQuality(sources, { heroMetaEnriching: false }, ON), expected);
  // The enrich commit resolves the same URL: the swap is a no-op.
  const enriched = applyHeroBackdropQuality(sources, { heroMetaEnriched: true }, ON);
  assert.deepEqual(enriched, expected);
  assert.deepEqual(enriched, applyHeroBackdropQuality(sources, { heroMetaEnriching: false }, ON));
  // Boost off (FAST mode or normal device): unchanged, upstream sizes.
  assert.deepEqual(
    applyHeroBackdropQuality(sources, { heroMetaEnriched: true }, OFF_FAST),
    sources
  );
  assert.deepEqual(
    applyHeroBackdropQuality(sources, { heroMetaEnriched: true }, OFF_NOT_CONSTRAINED),
    sources
  );
  assert.deepEqual(applyHeroBackdropQuality(sources, null, ON), expected);
});

test("detail backdrop resolves to the final w780 URL on the first request", () => {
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

test("resolveDetailBackdropUrl asks for one final-size URL, including a poster-only fallback", () => {
  const metaWithBackdrop = { background: "https://image.tmdb.org/t/p/w300/bd.jpg" };
  assert.equal(
    resolveDetailBackdropUrl(metaWithBackdrop, ON),
    "https://image.tmdb.org/t/p/w780/bd.jpg"
  );
  // Idempotent: the metadata refresh after load resolves the same URL again.
  assert.equal(
    resolveDetailBackdropUrl(metaWithBackdrop, ON),
    resolveDetailBackdropUrl(metaWithBackdrop, ON)
  );

  // Poster-only meta: with the boost on it is requested at w780 straight away,
  // so the detail never paints a smaller copy and then swaps.
  const posterOnly = { poster: "https://image.tmdb.org/t/p/w185/po.jpg" };
  assert.equal(resolveDetailBackdropUrl(posterOnly, ON), "https://image.tmdb.org/t/p/w780/po.jpg");
  // Without the boost the upstream fallback keeps the bare poster untouched.
  assert.equal(
    resolveDetailBackdropUrl(posterOnly, OFF_FAST),
    "https://image.tmdb.org/t/p/w185/po.jpg"
  );
  assert.equal(resolveDetailBackdropUrl({}, ON), "");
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
