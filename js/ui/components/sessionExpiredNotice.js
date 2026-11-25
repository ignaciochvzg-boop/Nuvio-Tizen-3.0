import { I18n } from "../../i18n/index.js";
import { AuthManager } from "../../core/auth/authManager.js";
import { AuthState } from "../../core/auth/authState.js";
import { QrLoginService } from "../../core/auth/qrLoginService.js";
import { QrCodeGenerator } from "../../core/qr/qrCodeGenerator.js";

// Fase 13: aviso NO bloqueante cuando la sesión caduca a mitad de sesión.
// No cambia de pantalla, no detiene el reproductor ni borra datos: muestra un
// banner con QR ("Sesión caducada - escanea para continuar") que se cierra
// solo cuando la sesión vuelve (misma u otra cuenta) o al pulsar Cerrar.
// El foco no se roba: la app sigue siendo usable mientras se escanea.
let activeNotice = null;

function t(key, params, fallback) {
  return I18n.t(key, params, { fallback });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

export function showSessionExpiredNoticeIfNeeded(documentRef = globalThis.document) {
  if (!documentRef?.body) {
    return null;
  }
  if (AuthManager.getAuthState() !== AuthState.SESSION_EXPIRED) {
    return null;
  }
  if (activeNotice) {
    return activeNotice;
  }

  const root = documentRef.createElement("div");
  root.className = "session-expired-notice";
  root.setAttribute("role", "status");
  root.setAttribute("aria-live", "polite");
  root.innerHTML = `
    <div class="session-expired-notice-body">
      <div class="session-expired-notice-title">${escapeHtml(
        t("session_expired_title", {}, "Session expired")
      )}</div>
      <div class="session-expired-notice-subtitle">${escapeHtml(
        t("session_expired_subtitle", {}, "Scan to continue")
      )}</div>
      <div class="session-expired-notice-status" data-session-expired-status></div>
      <div class="session-expired-notice-actions">
        <button type="button" class="session-expired-notice-retry focusable" data-session-expired-retry hidden>
          ${escapeHtml(t("session_expired_retry", {}, "Retry"))}
        </button>
        <button type="button" class="session-expired-notice-close focusable" data-session-expired-close>
          ${escapeHtml(t("session_expired_close", {}, "Close"))}
        </button>
      </div>
    </div>
    <canvas class="session-expired-notice-qr" width="132" height="132"
            aria-label="${escapeHtml(t("auth.qr.qrImageAlt", {}, "QR code"))}"></canvas>
  `;
  documentRef.body.appendChild(root);

  const notice = {
    root,
    closed: false,
    pollTimer: null,
    unsubscribe: null,
    qrResult: null,
    close() {
      if (notice.closed) {
        return;
      }
      notice.closed = true;
      if (notice.pollTimer !== null) {
        clearTimeout(notice.pollTimer);
        notice.pollTimer = null;
      }
      try {
        notice.unsubscribe?.();
      } catch (_) {
        // Unsubscribe is best effort.
      }
      try {
        root.parentNode?.removeChild(root);
      } catch (_) {
        // Removal is best effort.
      }
      if (activeNotice === notice) {
        activeNotice = null;
      }
    }
  };

  const statusNode = () => root.querySelector("[data-session-expired-status]");
  const retryButton = () => root.querySelector("[data-session-expired-retry]");
  const setStatus = (message) => {
    const node = statusNode();
    if (node) {
      node.textContent = String(message || "");
    }
  };
  const showRetry = (visible) => {
    const button = retryButton();
    if (button) {
      button.hidden = !visible;
    }
  };

  const startQr = async () => {
    showRetry(false);
    setStatus(t("auth.qr.waitingApproval", {}, "Waiting for approval on your phone..."));
    const result = await QrLoginService.start();
    if (notice.closed) {
      return;
    }
    if (!result || !result.loginUrl) {
      console.warn("Session expired notice: QR start failed", QrLoginService.getLastError());
      setStatus(t("session_expired_qr_error", {}, "Could not load the QR code."));
      showRetry(true);
      return;
    }
    notice.qrResult = result;
    const canvas = root.querySelector(".session-expired-notice-qr");
    try {
      QrCodeGenerator.generate(canvas, result.loginUrl, 132);
    } catch (error) {
      console.warn("Session expired notice: QR render failed", error);
      setStatus(t("session_expired_qr_error", {}, "Could not load the QR code."));
      showRetry(true);
      return;
    }
    schedulePoll(result);
  };

  const schedulePoll = (result) => {
    const delayMs = Math.max(2, Number(result.pollIntervalSeconds) || 3) * 1000;
    notice.pollTimer = setTimeout(() => {
      void pollOnce(result);
    }, delayMs);
  };

  const pollOnce = async (result) => {
    notice.pollTimer = null;
    if (notice.closed) {
      return;
    }
    const pollResult = await QrLoginService.poll(result.code, result.deviceNonce);
    if (notice.closed) {
      return;
    }
    const status = typeof pollResult === "string" ? pollResult : pollResult?.status || null;
    if (status === "approved") {
      setStatus(t("auth.qr.approved", {}, "Approved"));
      const exchange = await QrLoginService.exchange(result.code, result.deviceNonce);
      if (notice.closed) {
        return;
      }
      if (exchange) {
        // exchange ya emitió AUTHENTICATED: el suscriptor cierra el aviso.
        notice.close();
      } else {
        console.warn("Session expired notice: exchange failed", QrLoginService.getLastError());
        setStatus(t("session_expired_qr_error", {}, "Could not load the QR code."));
        showRetry(true);
      }
      return;
    }
    if (status === "pending") {
      setStatus(t("auth.qr.waitingApproval", {}, "Waiting for approval on your phone..."));
      schedulePoll(result);
      return;
    }
    if (["expired", "used", "cancelled"].includes(status)) {
      setStatus(t("auth.qr.expired", {}, "QR code expired"));
      showRetry(true);
      return;
    }
    console.warn("Session expired notice: poll failed", QrLoginService.getLastError());
    setStatus(t("session_expired_qr_error", {}, "Could not load the QR code."));
    showRetry(true);
  };

  root.querySelector("[data-session-expired-close]")?.addEventListener("click", () => {
    notice.close();
  });
  retryButton()?.addEventListener("click", () => {
    void startQr();
  });

  // Cerrar solo cuando la sesión deja de estar caducada (reautenticación o
  // cierre de sesión explícito); el estado inicial SESSION_EXPIRED no cierra.
  notice.unsubscribe = AuthManager.subscribe((state) => {
    if (state !== AuthState.SESSION_EXPIRED) {
      notice.close();
    }
  });

  activeNotice = notice;
  void startQr();
  return notice;
}

export function hideSessionExpiredNotice() {
  activeNotice?.close();
}
