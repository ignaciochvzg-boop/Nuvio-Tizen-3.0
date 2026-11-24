// Fase 12: validación opcional de la clave TMDB desde Ajustes → Claves y
// servicios. Usa el endpoint oficial de configuración; la clave viaja solo
// en la URL de la petición y NUNCA se registra en logs ni en el resultado
// (solo se devuelve ok/reason con códigos, nunca el valor).
const TMDB_CONFIGURATION_URL = "https://api.themoviedb.org/3/configuration";

export async function validateTmdbApiKey(apiKey, fetchImpl = globalThis.fetch) {
  const key = String(apiKey || "").trim();
  if (!key) {
    return { ok: false, reason: "missing" };
  }
  if (typeof fetchImpl !== "function") {
    return { ok: false, reason: "unsupported" };
  }
  try {
    const response = await fetchImpl(
      `${TMDB_CONFIGURATION_URL}?api_key=${encodeURIComponent(key)}`
    );
    if (response?.ok) {
      return { ok: true, reason: "" };
    }
    return { ok: false, reason: `http_${Number(response?.status) || 0}` };
  } catch (_) {
    return { ok: false, reason: "network" };
  }
}
