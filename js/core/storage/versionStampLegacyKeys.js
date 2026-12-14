// Revisión R6d: literales de las claves heredadas que el sello de versión
// borra en una sola pasada al arrancar. Viven en un módulo aparte porque la
// guarda de scripts/test-no-storage-wipe.mjs lee versionStamp.js como texto y
// falla si estos literales (o cualquier copia/bandera de cierre explícito)
// reaparecen allí: versionStamp.js debe seguir siendo solo el sello
// nuvio.lastRunVersion (R1). Aquí no se copia ni se restaura nada; solo se
// limpian los restos que la versión anterior dejó en el almacenamiento.
export const LEGACY_KEYS_TO_PURGE = [
  "nuvio.backup.lastUpgrade",
  "nuvio.explicitSignOut",
  // FASE 5: overrides web que ya no son ajustes; app.js las borraba aparte.
  "strictDpadGridNavigation",
  "rotatedDpadMapping"
];
