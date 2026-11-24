// Fase 12: claves que aporta el usuario. Script clásico ES5 (Chromium 47),
// se carga en index.html justo después de nuvio.env.js y antes de los
// bundles: sobrescribe __NUVIO_ENV__ con lo guardado en localStorage, de modo
// que la clave del usuario (no vacía) gana sobre la de compilación y los
// llamadores no cambian. Guardado en "nuvio.userKeys.v1" por
// js/data/local/userKeysStore.js (Ajustes → Claves y servicios); sobrevive a
// las actualizaciones y entra en la copia de la Fase 11.
(function () {
  try {
    var raw = window.localStorage.getItem("nuvio.userKeys.v1");
    if (!raw) {
      return;
    }
    var saved = JSON.parse(raw);
    var env = (window.__NUVIO_ENV__ = window.__NUVIO_ENV__ || {});
    var allowed = [
      "TMDB_API_KEY",
      "TRAKT_CLIENT_ID",
      "TRAKT_CLIENT_SECRET",
      "SIMKL_CLIENT_ID",
      "PREMIUMIZE_CLIENT_ID",
      "NUVIO_SUPABASE_URL",
      "NUVIO_SUPABASE_ANON_KEY"
    ];
    for (var i = 0; i < allowed.length; i += 1) {
      var key = allowed[i];
      var value = saved && saved[key];
      if (typeof value === "string" && value.replace(/\s+/g, "")) {
        env[key] = value.replace(/^\s+|\s+$/g, "");
      }
    }
  } catch (error) {
    // Arrancar con las claves de compilación.
  }
})();
