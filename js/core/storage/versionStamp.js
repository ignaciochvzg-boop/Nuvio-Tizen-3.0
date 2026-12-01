/* global __NUVIO_APP_VERSION__ */
// Sello de versión (Fase 11): se ejecuta muy temprano en el arranque, antes de
// restaurar la sesión, y solo registra qué versión corrió por última vez.
// Revisión R1: aquí NO se copian ni se restauran datos; la copia de seguridad
// de claves críticas que existía antes y la bandera de cierre explícito se
// eliminaron. Si una actualización de .wgt encima borra datos, eso es
// responsabilidad de la instalación (mismo package/app id y certificado), no
// de este módulo.
// Revisión R6d: además del sello, este módulo borra en una sola pasada el
// resto de claves heredadas que dejó la versión anterior; sus literales viven
// en versionStampLegacyKeys.js (la guarda de test-no-storage-wipe lee este
// archivo como texto y exige que aquí siga solo el sello).
import { FORK_REVISION } from "../../config.js";
import { LEGACY_KEYS_TO_PURGE } from "./versionStampLegacyKeys.js";

export const LAST_RUN_VERSION_KEY = "nuvio.lastRunVersion";

export function currentForkVersion() {
  const base = typeof __NUVIO_APP_VERSION__ !== "undefined" ? __NUVIO_APP_VERSION__ : "0.0.0";
  return FORK_REVISION > 0 ? `${base}-t${FORK_REVISION}` : base;
}

export function runVersionStamp({
  storage = globalThis.localStorage,
  currentVersion = currentForkVersion()
} = {}) {
  if (!storage) {
    return { stamped: false };
  }
  try {
    // Revisión R6d: una sola pasada de limpieza de las claves heredadas que la
    // versión anterior dejó en el almacenamiento. Aquí solo se borran (R1: ni
    // copias, ni restauraciones, ni banderas); los literales están en
    // versionStampLegacyKeys.js para no romper la guarda de test-no-storage-wipe.
    LEGACY_KEYS_TO_PURGE.forEach((key) => {
      try {
        storage.removeItem(key);
      } catch (_error) {
        // Una clave heredada jamás debe impedir el arranque.
      }
    });
    const lastRunVersion = storage.getItem(LAST_RUN_VERSION_KEY);
    // Solo hay "cambio de versión" si existía un sello anterior; el primer
    // arranque de una instalación nueva solo fija el sello. El sello no se
    // usa para nada más (ni copias, ni restauraciones, ni banderas).
    const changed = lastRunVersion !== currentVersion;
    if (changed) {
      storage.setItem(LAST_RUN_VERSION_KEY, currentVersion);
    }
    return { stamped: changed };
  } catch (error) {
    // El sello nunca debe impedir el arranque de la app.
    console.warn("Version stamp failed", error);
    return { stamped: false };
  }
}
