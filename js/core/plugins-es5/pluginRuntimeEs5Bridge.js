/**
 * XHR bridge used by the ES5 community provider worker.
 *
 * The worker cannot rely on `fetch` (Chromium 47 has no Fetch API) and, more
 * importantly, every request must stay on the page thread so abort/timeout and
 * CSP-free access to the TV network stack are handled in one place. The worker
 * sends { url, options } and this module performs the request.
 */

export const ES5_BRIDGE_TIMEOUT_MS = 15000;
export const ES5_BRIDGE_MAX_BODY_BYTES = 5 * 1024 * 1024;

function normalizedHeaderName(name) {
  return String(name || "")
    .trim()
    .toLowerCase();
}

export function normalizeEs5FetchRequest(payload = {}) {
  const source = typeof payload === "string" ? { url: payload } : payload || {};
  const url = String(source.url || "").trim();
  const method = String(source.method || "GET")
    .trim()
    .toUpperCase();
  const headers = {};
  const rawHeaders = source.headers && typeof source.headers === "object" ? source.headers : {};
  Object.keys(rawHeaders).forEach((name) => {
    const headerName = String(name || "").trim();
    if (!headerName) return;
    const value = rawHeaders[name];
    if (value == null) return;
    headers[headerName] = Array.isArray(value) ? value.map(String).join(", ") : String(value);
  });
  const body = source.body == null ? null : String(source.body);
  const timeoutMs = Math.max(
    1000,
    Math.min(120000, Number(source.timeoutMs) || ES5_BRIDGE_TIMEOUT_MS)
  );
  const maxBodyBytes = Math.max(
    1024,
    Math.min(ES5_BRIDGE_MAX_BODY_BYTES, Number(source.maxBodyBytes) || ES5_BRIDGE_MAX_BODY_BYTES)
  );
  return { url, method, headers, body, timeoutMs, maxBodyBytes };
}

export function parseEs5ResponseHeaders(rawHeaders = "") {
  const headers = {};
  String(rawHeaders || "")
    .split(/\r?\n/)
    .forEach((line) => {
      const separator = line.indexOf(":");
      if (separator <= 0) return;
      const name = normalizedHeaderName(line.slice(0, separator));
      const value = line.slice(separator + 1).trim();
      if (!name) return;
      headers[name] = headers[name] ? `${headers[name]}, ${value}` : value;
    });
  return headers;
}

/**
 * Performs one XHR request. Injected `XHRClass` keeps the bridge unit-testable
 * without a DOM.
 */
export function performEs5XhrFetch(payload = {}, { XHRClass = globalThis.XMLHttpRequest } = {}) {
  const request = normalizeEs5FetchRequest(payload);
  return new Promise((resolve, reject) => {
    if (!request.url || !/^https?:\/\//i.test(request.url)) {
      reject(new Error("Only http(s) URLs are allowed"));
      return;
    }
    if (typeof XHRClass !== "function") {
      reject(new Error("XMLHttpRequest is unavailable"));
      return;
    }
    let xhr;
    try {
      xhr = new XHRClass();
      xhr.open(request.method, request.url, true);
      // Chromium 47 sends text by default; keep the explicit type for clarity.
      try {
        xhr.responseType = "text";
      } catch (_) {
        // Older engines may reject the assignment; the default is text anyway.
      }
      xhr.timeout = request.timeoutMs;
      Object.keys(request.headers).forEach((name) => {
        try {
          xhr.setRequestHeader(name, request.headers[name]);
        } catch (_) {
          // Ignore headers the browser refuses (forbidden names) like a fetch()
          // implementation would.
        }
      });
      xhr.onload = () => {
        const status = Number(xhr.status) || 0;
        const body =
          typeof xhr.responseText === "string"
            ? xhr.responseText
            : typeof xhr.response === "string"
              ? xhr.response
              : "";
        if (body.length > request.maxBodyBytes) {
          reject(new Error(`Provider response exceeded ${request.maxBodyBytes} bytes`));
          return;
        }
        resolve({
          ok: status >= 200 && status < 300,
          status,
          statusText: String(xhr.statusText || ""),
          url: String(xhr.responseURL || request.url),
          headers: parseEs5ResponseHeaders(
            typeof xhr.getAllResponseHeaders === "function" ? xhr.getAllResponseHeaders() : ""
          ),
          body
        });
      };
      xhr.onerror = () => reject(new Error("Network request failed"));
      xhr.ontimeout = () => reject(new Error("Network request timed out"));
      xhr.onabort = () => reject(new Error("Network request aborted"));
      xhr.send(request.body);
    } catch (error) {
      try {
        xhr && xhr.abort && xhr.abort();
      } catch (_) {
        // Best effort cleanup.
      }
      reject(error);
    }
  });
}
