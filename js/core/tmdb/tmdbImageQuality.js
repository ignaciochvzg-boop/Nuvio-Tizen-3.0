// V2: calidad de imagen selectiva (héroe y ficha) para dispositivos con
// rendimiento restringido en modo Equilibrada. Con Optimizaciones activas
// (default) el fondo del héroe y de la ficha sube a w780, el logo de título
// a w300 y el póster grande de la ficha a w342; tarjetas, miniaturas y el
// resto de logos siguen con los tamaños del fork (w185/w154) y los
// dispositivos normales conservan los tamaños upstream que pinnean los
// tests de paridad.
//
// CC1-CC2: el héroe y la ficha piden el w780 final desde el primer momento.
// Antes V2 pintaba la imagen ligera del catálogo (capada a w300) y la cambiaba
// a w780 tras el dwell de enriquecimiento (heroMetaEnriched), lo que producía
// un salto de calidad visible. Ahora applyHeroBackdropQuality sube la lista en
// el primer pintado y el commit de enriquecimiento
// (homeScreenMethods-11-enrich-current-hero-async.js) solo refresca metadatos:
// vuelve a resolver la misma URL, así que el swap es un no-op.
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

// CC2: con el boost activo el héroe pide directamente el fondo final (w780);
// no hay paso intermedio de imagen ligera. El flag heroMetaEnriched ya solo
// indica que los metadatos se enriquecieron, no cambia la URL de la imagen.
export function applyHeroBackdropQuality(sources, item, deps) {
  if (!isTmdbImageQualityBoostEnabled(deps)) {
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

// CC2: la ficha resuelve su fondo con una sola petición, ya en w780 con el
// boost activo. Antes el candidato final (póster suelto) se devolvía intacto y
// podía pintarse una copia ligera antes de que llegara el fondo definitivo.
// Sin boost se conserva la excepción upstream para ese último candidato.
export function resolveDetailBackdropUrl(meta = {}, deps) {
  const candidates = [
    meta?.background,
    meta?.backdrop,
    meta?.backdropUrl,
    meta?.landscapePoster,
    meta?.poster
  ];
  for (const [index, candidate] of candidates.entries()) {
    const value = String(candidate || "").trim();
    if (!value) {
      continue;
    }
    if (index === candidates.length - 1 && !isTmdbImageQualityBoostEnabled(deps)) {
      return value;
    }
    return normalizeDetailBackdropUrl(value, deps);
  }
  return "";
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
