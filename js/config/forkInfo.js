// Identidad del fork para el aviso de actualización. El slug es el del
// repositorio actual del dueño; si GitHub lo renombra, actualizarlo aquí (y en
// README/package.json) — GitHub redirige los nombres viejos, pero los enlaces
// directos del fork deben apuntar al repo que publica los releases del fork.
export const FORK_REPO = "ignaciochvzg-boop/Nuvio-Tizen-3.0";
export const FORK_RELEASES_API_URL =
  "https://api.github.com/repos/" + FORK_REPO + "/releases/latest";
export const FORK_RELEASES_PAGE_URL = "https://github.com/" + FORK_REPO + "/releases/latest";
export const FORK_README_UPDATE_URL = "https://github.com/" + FORK_REPO + "#actualizar";
// Ancla de la sección "Claves y servicios" del README (Fase 12): el QR de
// "Configuración necesaria" apunta aquí para que el usuario sepa dónde
// obtener las claves que aporta.
export const FORK_README_KEYS_URL = "https://github.com/" + FORK_REPO + "#claves";
