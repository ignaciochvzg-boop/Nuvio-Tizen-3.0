export const compatibilityPolicy = Object.freeze({
  tizenSupportYear: 2017,
  webOsSupportYear: 2020,
  webOsRequiredVersion: "5.0.0",
  tizenInstallMinimumVersion: "2.3",
  tizenRequiredVersion: "3.0",
  // Modern bundle target for this fork: Chromium 47 (Tizen 3.0). esbuild stops
  // at chrome56, so scripts/build.mjs lowers the rest with Babel and
  // scripts/babelLegacyPass.mjs verifies nothing newer survives.
  chromiumVersion: 47,
  // ES5 bundle target for engines below the modern threshold: webOS 3.x
  // (Chromium 38) and old Tizen. Babel must compile all the way down to this
  // level so the legacy bundle parses in ES5 engines; Chromium 47 itself gets
  // the modern bundle.
  legacyChromiumVersion: 38,
  webOsChromiumVersion: 68,
  webOsServiceNodeVersion: 8
});
