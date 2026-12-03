// V2: calidad de imagen selectiva (héroe y ficha) para dispositivos con
// rendimiento restringido en modo Equilibrada. Con Optimizaciones activas
// (default) el fondo del héroe y de la ficha sube a w780, el logo de título
// a w300 y el póster grande de la ficha a w342; tarjetas, miniaturas y el
// resto de logos siguen con los tamaños del fork (w185/w154) y los
// dispositivos normales conservan los tamaños upstream que pinnean los
// tests de paridad.
//
// El héroe pinta primero la imagen ligera de la lista (catálogo, capada a
// w300) y solo cambia a w780 cuando se cumple el dwell de enriquecimiento
// (300 ms en perfiles restringidos, tvPerformancePolicy.getHeroEnrichDwellMs):
// el upgrade vive en applyHeroBackdropQuality, que exige el flag
// heroMetaEnriched que el commit de enriquecimiento pone
// (homeScreenMethods-11-enrich-current-hero-async.js).
import { getTvRuntimePerformanceProfile } from "../../platform/tvRuntimePerformance.js";
import { PerformanceSettingsStore } from "../../data/local/performanceSettingsStore.js";
import { normalizeTmdbBackdropUrl } from "./tmdbImageUrl.js";

export const TMDB_QUALITY_BOOST_SIZES = Object.freeze({
  backdrop: "w780",
  logo: "w300",
  poster: "w342"
});

// Pure: el boost solo aplica con perfil restringido + Optimizaciones activas
// + modo Equilibrada. Inyectable para tests; sin argumentos lee perfil y
// store reales, y el perfil no restringido cortocircuito antes del store
// (los tests de paridad nunca tocan el store).
export function isTmdbImageQualityBoostEnabled({ constrained, settings } = {}) {
  const isConstrained =
    constrained ?? Boolean(getTvRuntimePerformanceProfile()?.isPerformanceConstrained);
  if (!isConstrained) {
    return false;
  }
  const effective = settings ?? PerformanceSettingsStore.get();
  return effective?.optimizationsEnabled === true && effective?.imageQuality === "BALANCED";
}

// Pure: reescribe el segmento de tamaño de una URL de imagen TMDB. Las URLs
// que no son de image.tmdb.org pasan intactas.
export function resizeTmdbImageUrl(value, size) {
  const normalized = String(value || "").trim();
  if (!normalized || !/^(?:https?:)?\/\/image\.tmdb\.org\//i.test(normalized)) {
    return normalized;
  }
  return normalized.replace(/\/t\/p\/[^/?#]+\//i, `/t/p/${size}/`);
}

// Pure: tras el enriquecimiento del héroe (post-dwell) sube todos los
// candidatos de fondo a w780. Sin flag heroMetaEnriched devuelve la lista
// intacta: el primer pintado sigue siendo la imagen ligera del catálogo.
export function applyHeroBackdropQuality(sources, item, deps) {
  if (!item?.heroMetaEnriched || !isTmdbImageQualityBoostEnabled(deps)) {
    return sources;
  }
  return sources.map((source) => resizeTmdbImageUrl(source, TMDB_QUALITY_BOOST_SIZES.backdrop));
}

// Ficha: con boost el fondo sube a w780 sin pasar por el cap w300; sin
// boost, el cap upstream exacto de siempre (test sagrado w300 intacto).
export function normalizeDetailBackdropUrl(value, deps) {
  if (isTmdbImageQualityBoostEnabled(deps)) {
    return resizeTmdbImageUrl(value, TMDB_QUALITY_BOOST_SIZES.backdrop);
  }
  return normalizeTmdbBackdropUrl(value);
}

// Enrichment de la obra principal: logo de título w154 → w300 (resto de
// logos, entityLogo incluido, sigue en w154). null/"" pasan intactos.
export function boostTmdbLogoForQuality(value, deps) {
  if (value == null || value === "" || !isTmdbImageQualityBoostEnabled(deps)) {
    return value;
  }
  return resizeTmdbImageUrl(value, TMDB_QUALITY_BOOST_SIZES.logo);
}

// Enrichment de la obra principal: póster grande de ficha w185 → w342
// (las tarjetas siguen leyendo w185 a través de sus propios normalizadores).
export function boostTmdbPosterForQuality(value, deps) {
  if (value == null || value === "" || !isTmdbImageQualityBoostEnabled(deps)) {
    return value;
  }
  return resizeTmdbImageUrl(value, TMDB_QUALITY_BOOST_SIZES.poster);
}
