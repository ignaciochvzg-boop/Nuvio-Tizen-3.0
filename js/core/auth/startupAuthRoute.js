// Fase 12 (Tizen 3.0): política de arranque de autenticación. Centraliza aquí
// las dos decisiones que antes vivían solo en app.js para poder probarlas:
// - ¿faltan claves del backend de inicio de sesión (Supabase)?
// - ¿se muestra la pantalla QR o se puede usar el atajo de invitado?
// Regla del plan: sin sesión siempre se llega a authQrSignIn; cuando faltan
// claves ningún atajo puede omitir la pantalla de configuración.
export const BACKEND_CONFIG_KEYS = ["NUVIO_SUPABASE_URL", "NUVIO_SUPABASE_ANON_KEY"];

export function readMissingBackendConfig(env = globalThis.__NUVIO_ENV__) {
  const missing = [];
  for (const key of BACKEND_CONFIG_KEYS) {
    if (!String(env?.[key] || "").trim()) {
      missing.push(key);
    }
  }
  return missing;
}

export function resolveStartupAuthRoute({
  authenticated = false,
  bypassQr = false,
  missingBackendConfig = []
} = {}) {
  const missing = Array.isArray(missingBackendConfig) ? missingBackendConfig : [];
  if (authenticated) {
    return { route: "home", showAuthQr: false, configNeeded: false };
  }
  const configNeeded = missing.length > 0;
  // "bypass" = atajo de invitado (skipAuthQrGate): solo se respeta cuando el
  // backend está completo; con claves faltantes el QR/config gana siempre.
  const showAuthQr = configNeeded || !bypassQr;
  return { route: showAuthQr ? "authQrSignIn" : "bypass", showAuthQr, configNeeded };
}
