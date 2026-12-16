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
  // Lowest supported Chromium floor (Tizen 3.0). The legacy bundle is still
  // emitted as ES5 for engines below the modern threshold, but the compatibility
  // policy target stays aligned with the fork's Chromium 47 floor.
  legacyChromiumVersion: 47,
  webOsChromiumVersion: 68,
  webOsServiceNodeVersion: 8
});
