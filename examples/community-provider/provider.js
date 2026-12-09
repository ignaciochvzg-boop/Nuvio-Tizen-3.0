/*
 * Proveedor de ejemplo para Nuvio Tizen 3.0 (motor ES5, sin QuickJS).
 *
 * Contrato: module.exports.getStreams(tmdbId, mediaType, season, episode)
 * - mediaType es "movie" o "series" (en series, season/episode son numeros).
 * - Devuelve un array de objetos con al menos `url`.
 *   Campos opcionales: name, title, quality, headers, subtitles.
 *
 * Debe ser JavaScript ES5 puro (sin async/await, flechas, `?.`, `??`,
 * template strings, spread ni clases): Chrome 47 no puede analizarlos.
 * El codigo se descarga tal cual; no hay transpilacion en la TV.
 *
 * Este ejemplo no scrapea ninguna web: devuelve una fuente de demostracion
 * (Big Buck Bunny) para comprobar manifiesto, worker y pipeline.
 */
function getStreams(tmdbId, mediaType, season, episode) {
  var label = mediaType === "series" ? "Demo S" + season + "E" + episode : "Demo pelicula";

  return [
    {
      name: "Ejemplo - 1080p",
      title: label + " (TMDB " + tmdbId + ")",
      quality: "1080p",
      url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4"
    }
  ];
}

module.exports = { getStreams: getStreams };
