export const AuthState = {
  LOADING: "loading",
  SIGNED_OUT: "signedOut",
  AUTHENTICATED: "authenticated",
  // Fase 13: el refresh devolvió un fallo realmente inválido (invalid_grant)
  // a mitad de sesión. No es un cierre de sesión: no se borran datos locales,
  // no se detiene el reproductor y no se cambia de pantalla; solo se muestra
  // un aviso no bloqueante con QR para volver a autenticarse.
  SESSION_EXPIRED: "sessionExpired"
};
