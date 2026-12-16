import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";
import postcss from "postcss";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("dist ships a modern and an ES5 application bundle", async () => {
  const [modern, legacy] = await Promise.all([
    readFile(path.join(rootDir, "dist", "app.bundle.js"), "utf8"),
    readFile(path.join(rootDir, "dist", "app.bundle.legacy.js"), "utf8")
  ]);

  assert.ok(modern.length > 0);
  assert.ok(legacy.length > 0);
  // Chromium 38/47 miss DOM APIs that the legacy entry shims (fetch polyfill +
  // matches/closest). The fork's ES5 plugin bridge also ships the string
  // "Network request failed" in the modern bundle, so use the shim-only
  // webkitMatchesSelector marker to prove the split.
  assert.match(legacy, /Network request failed/);
  assert.match(legacy, /webkitMatchesSelector/);
  assert.doesNotMatch(modern, /webkitMatchesSelector/);
  // esbuild refuses to lower const/class/async to ES5; a successful transform
  // proves the legacy output contains no syntax the old engines cannot parse.
  await transform(legacy, { loader: "js", target: "es5" });

  const [modernCoreJs, legacyCoreJs] = await Promise.all([
    readFile(path.join(rootDir, "dist", "core-js.bundle.js"), "utf8"),
    readFile(path.join(rootDir, "dist", "core-js.legacy.bundle.js"), "utf8")
  ]);
  assert.ok(modernCoreJs.length > 0);
  assert.ok(legacyCoreJs.length > 0);
  // core-js treats Chromium 38's Symbol as broken, so its es.json.parse runs a
  // JavaScript parser on every call (~2.4 s for one translation file on a
  // webOS 3 TV, against ~20 ms native). The legacy bundle keeps native JSON.parse.
  assert.doesNotMatch(legacyCoreJs, /Unterminated object at: /);
});

test("dist index asks the boot guard for the matching bundles", async () => {
  const index = await readFile(path.join(rootDir, "dist", "index.html"), "utf8");
  assert.match(index, /writeCoreJsScript\(/);
  assert.match(index, /writeAppBundleScript\(/);
  assert.doesNotMatch(index, /src="app\.bundle\.js/);
  assert.doesNotMatch(index, /src="core-js\.bundle\.js/);
});

test("the legacy URLSearchParams polyfill stays replaceable for the core-js bundle", async () => {
  // Chromium 47 has no native URLSearchParams, so the synchronous polyfill runs
  // first and the deferred core-js bundle later installs its own implementation.
  // If the polyfill locks the global as non-writable/non-configurable,
  // core-js/internals/define-global-property.js:11 throws on boot.
  const vm = await import("node:vm");
  const [polyfill, coreJs] = await Promise.all([
    readFile(path.join(rootDir, "dist", "assets", "libs", "url-search-params-polyfill.js"), "utf8"),
    readFile(path.join(rootDir, "dist", "core-js.legacy.bundle.js"), "utf8")
  ]);
  const context = vm.createContext({
    DOMException: globalThis.DOMException || class DOMException extends Error {}
  });
  vm.runInContext("delete globalThis.URL; delete globalThis.URLSearchParams;", context);
  vm.runInContext(polyfill, context, { filename: "url-search-params-polyfill.js" });
  const descriptor = vm.runInContext(
    `(function () {
      var d = Object.getOwnPropertyDescriptor(globalThis, "URLSearchParams");
      return [d.writable, d.configurable];
    })()`,
    context
  );
  // vm-wrapped arrays have a different prototype, so compare the booleans.
  assert.deepEqual(Array.from(descriptor), [true, true]);
  assert.doesNotThrow(() =>
    vm.runInContext(coreJs, context, { filename: "core-js.legacy.bundle.js" })
  );
  assert.equal(
    vm.runInContext(`new URLSearchParams("a=1&a=2&b=3").toString()`, context),
    "a=1&a=2&b=3"
  );
  assert.equal(vm.runInContext(`typeof URLSearchParams.prototype.delete`, context), "function");
});

test("legacy CSS emits static custom-property fallbacks and a grid fallback", async () => {
  const css = await readFile(path.join(rootDir, "dist", "css", "bundle.css"), "utf8");
  const root = postcss.parse(css, { from: "dist/css/bundle.css" });

  let hasCustomPropertyFallback = false;
  root.walkDecls((decl) => {
    if (hasCustomPropertyFallback || !decl.value.includes("var(--bg-color)")) {
      return;
    }
    const previous = decl.prev();
    hasCustomPropertyFallback =
      previous?.type === "decl" && previous.prop === decl.prop && !previous.value.includes("var(");
  });
  assert.equal(hasCustomPropertyFallback, true);
  assert.match(css, /padding-left:96px;padding-right:48px;padding-inline:96px 48px/);
  assert.match(css, /html\.no-css-grid[^{]*\{[^}]*display:\s*flex/);
});
