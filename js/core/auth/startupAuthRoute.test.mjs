import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readMissingBackendConfig,
  resolveStartupAuthRoute,
  BACKEND_CONFIG_KEYS
} from "./startupAuthRoute.js";

test("sin sesión + sin backend → pantalla QR en estado configuración", () => {
  const missing = readMissingBackendConfig({});
  assert.deepEqual(missing, [...BACKEND_CONFIG_KEYS]);

  const route = resolveStartupAuthRoute({ authenticated: false, missingBackendConfig: missing });
  assert.equal(route.showAuthQr, true);
  assert.equal(route.route, "authQrSignIn");
  assert.equal(route.configNeeded, true);
});

test("sin sesión + con backend → QR de login (sin estado de configuración)", () => {
  const missing = readMissingBackendConfig({
    NUVIO_SUPABASE_URL: "https://example.supabase.co",
    NUVIO_SUPABASE_ANON_KEY: "anon-demo"
  });
  assert.deepEqual(missing, []);

  const route = resolveStartupAuthRoute({ authenticated: false, missingBackendConfig: missing });
  assert.equal(route.showAuthQr, true);
  assert.equal(route.route, "authQrSignIn");
  assert.equal(route.configNeeded, false);
});

test("con sesión → home (nunca QR)", () => {
  const route = resolveStartupAuthRoute({
    authenticated: true,
    bypassQr: false,
    missingBackendConfig: [...BACKEND_CONFIG_KEYS]
  });
  assert.equal(route.route, "home");
  assert.equal(route.showAuthQr, false);
  assert.equal(route.configNeeded, false);
});

test("atajo de invitado: se respeta con backend completo", () => {
  const route = resolveStartupAuthRoute({
    authenticated: false,
    bypassQr: true,
    missingBackendConfig: []
  });
  assert.equal(route.showAuthQr, false);
  assert.equal(route.route, "bypass");
  assert.equal(route.configNeeded, false);
});

test("atajo de invitado: NUNCA omite el QR cuando faltan claves", () => {
  const route = resolveStartupAuthRoute({
    authenticated: false,
    bypassQr: true,
    missingBackendConfig: ["NUVIO_SUPABASE_ANON_KEY"]
  });
  assert.equal(route.showAuthQr, true);
  assert.equal(route.route, "authQrSignIn");
  assert.equal(route.configNeeded, true);
});

test("readMissingBackendConfig detecta valores vacíos o en blanco", () => {
  assert.deepEqual(
    readMissingBackendConfig({ NUVIO_SUPABASE_URL: "  ", NUVIO_SUPABASE_ANON_KEY: "k" }),
    ["NUVIO_SUPABASE_URL"]
  );
  assert.deepEqual(readMissingBackendConfig(undefined), [...BACKEND_CONFIG_KEYS]);
});
