import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import vm from "node:vm";
import { build } from "esbuild";
import JSZip from "jszip";
import * as RouteChunkDescriptors from "../js/ui/navigation/routeChunkDescriptors.js";
import {
  ROUTE_CHUNK_DEFINITIONS,
  buildImportMap,
  collectSharedModuleExportNeeds,
  createSharedModuleExposePlugin,
  createSharedModuleImportPlugin,
  getRouteChunkRegistrations,
  normalizeMetafileInputs
} from "./routeChunks.mjs";

const execFileAsync = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(rootDir, "dist");

async function buildSplitFixture() {
  const fixtureDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "nuvio-classic-chunks-")));
  const srcDir = path.join(fixtureDir, "src");
  await mkdir(srcDir, { recursive: true });
  await Promise.all([
    writeFile(
      path.join(srcDir, "state.js"),
      `export let counter = 0;
export function increment(step = 1) { counter += step; return counter; }
export const identity = { name: "shared-identity" };
export const UNUSED_SENTINEL = "UNUSED_SENTINEL_SHOULD_BE_TREESHAKEN";
globalThis.__stateEvals = (globalThis.__stateEvals || 0) + 1;
const defaultTag = () => "default-tag";
export default defaultTag;
`
    ),
    writeFile(
      path.join(srcDir, "star.js"),
      `export const starValue = 41;
export function starFn() { return "star-fn"; }
globalThis.__starEvals = (globalThis.__starEvals || 0) + 1;
`
    ),
    writeFile(
      path.join(srcDir, "reexport.js"),
      `export * from "./star.js";
export { identity as renamedIdentity } from "./state.js";
globalThis.__reexportEvals = (globalThis.__reexportEvals || 0) + 1;
`
    ),
    writeFile(
      path.join(srcDir, "cjs.js"),
      `globalThis.__cjsEvals = (globalThis.__cjsEvals || 0) + 1;
module.exports = { cjsIdentity: { name: "cjs" }, flag: true };
`
    ),
    writeFile(
      path.join(srcDir, "eager.js"),
      `import { counter, increment, identity } from "./state.js";
import cjs from "./cjs.js";
import { renamedIdentity, starValue, starFn } from "./reexport.js";
globalThis.__eager = {
  identity,
  cjs,
  initialCounter: counter,
  getCounter: () => counter,
  increment,
  renamedIdentity,
  starValue,
  starFn
};
`
    ),
    writeFile(
      path.join(srcDir, "feature.js"),
      `import defaultTag, { counter, increment, identity } from "./state.js";
import cjs, { flag } from "./cjs.js";
import { renamedIdentity, starValue, starFn } from "./reexport.js";
globalThis.__chunkScreen = {
  mount() {},
  getCounter: () => counter,
  increment,
  identity,
  defaultTag,
  cjs,
  flag,
  renamedIdentity,
  starValue,
  starFn
};
`
    )
  ]);

  const eagerEntry = path.join(srcDir, "eager.js");
  const featureEntry = path.join(srcDir, "feature.js");
  const common = {
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["chrome56"],
    minify: true,
    metafile: true,
    absWorkingDir: fixtureDir
  };
  const [eagerAnalysis, featureAnalysis] = await Promise.all([
    build({ ...common, entryPoints: [eagerEntry], outfile: "eager.js" }),
    build({ ...common, entryPoints: [featureEntry], outfile: "feature.js" })
  ]);
  const eagerInputs = normalizeMetafileInputs(eagerAnalysis.metafile);
  const featureInputs = normalizeMetafileInputs(featureAnalysis.metafile);
  const sharedModuleIds = new Set(
    [...featureInputs.keys()].filter((moduleId) => eagerInputs.has(moduleId))
  );
  assert.ok(sharedModuleIds.has("src/state.js"));
  assert.ok(sharedModuleIds.has("src/cjs.js"));
  const eagerImportMap = buildImportMap(eagerAnalysis.metafile);
  const featureImportMap = buildImportMap(featureAnalysis.metafile);
  const neededExportsByModule = await collectSharedModuleExportNeeds({
    rootDir: fixtureDir,
    sharedModuleIds,
    chunkInputs: featureInputs,
    importMap: featureImportMap
  });
  const exposedModuleIds = new Set(neededExportsByModule.keys());
  const [eagerResult, featureResult] = await Promise.all([
    build({
      ...common,
      entryPoints: [eagerEntry],
      outfile: "eager.js",
      plugins: [
        await createSharedModuleExposePlugin({
          rootDir: fixtureDir,
          exposedModuleIds,
          importMap: eagerImportMap,
          neededExportsByModule
        })
      ]
    }),
    build({
      ...common,
      entryPoints: [featureEntry],
      outfile: "feature.js",
      plugins: [
        createSharedModuleImportPlugin({
          rootDir: fixtureDir,
          sharedModuleIds,
          exposedModuleIds,
          importMap: featureImportMap
        })
      ]
    })
  ]);

  return {
    fixtureDir,
    eagerCode: eagerResult.outputFiles[0].text,
    featureCode: featureResult.outputFiles[0].text
  };
}

test("classic route chunks share one module instance with eager and keep live bindings", async () => {
  const { fixtureDir, eagerCode, featureCode } = await buildSplitFixture();
  try {
    assert.equal(
      eagerCode.includes("UNUSED_SENTINEL_SHOULD_BE_TREESHAKEN"),
      false,
      "shared modules should only expose the exports the route chunk actually imports"
    );
    assert.equal(
      (eagerCode.match(/\b__stateEvals\s*=/g) || []).length,
      1,
      "the shared state module must be bundled once in the eager script"
    );
    assert.equal(
      featureCode.includes("__stateEvals"),
      false,
      "the route chunk must not evaluate a duplicate copy of the shared state module"
    );

    const sandbox = { console };
    vm.createContext(sandbox);
    vm.runInContext(eagerCode, sandbox, { filename: "eager.js" });
    vm.runInContext(featureCode, sandbox, { filename: "feature.js" });

    assert.equal(sandbox.__stateEvals, 1);
    assert.equal(sandbox.__starEvals, 1);
    assert.equal(sandbox.__reexportEvals, 1);
    assert.equal(sandbox.__cjsEvals, 1);
    assert.equal(sandbox.__chunkScreen.identity, sandbox.__eager.identity);
    assert.equal(sandbox.__chunkScreen.renamedIdentity, sandbox.__eager.identity);
    assert.equal(sandbox.__chunkScreen.cjs, sandbox.__eager.cjs);
    assert.equal(sandbox.__chunkScreen.flag, true);
    assert.equal(sandbox.__chunkScreen.starValue, 41);
    assert.equal(sandbox.__chunkScreen.starFn(), "star-fn");
    assert.equal(sandbox.__chunkScreen.defaultTag(), "default-tag");

    assert.equal(sandbox.__chunkScreen.getCounter(), 0);
    sandbox.__chunkScreen.increment(2);
    assert.equal(sandbox.__chunkScreen.getCounter(), 2);
    assert.equal(sandbox.__eager.getCounter(), 2, "live bindings stay in sync across bundles");
    sandbox.__eager.increment(3);
    assert.equal(sandbox.__chunkScreen.getCounter(), 5);
  } finally {
    await rm(fixtureDir, { recursive: true, force: true });
  }
});

// REVISAR (sync 1.9.3): upstream splits the modern build into dist/chunks/*.js
// with routeChunks.mjs + legacyRouteChunkPlugin. The Tizen 3.0 fork keeps its
// own Chromium 47 lazy split: build.mjs emits single classic bundles plus
// app.lazy.json, and package-tizen.mjs turns them into app.chunkN.js /
// app.lazyN.js at package time. This test keeps the classic-script/lazy-route
// contract and validates the route chunk descriptors still line up with
// ROUTE_CHUNK_DEFINITIONS, without expecting dist/chunks/*.js.
test("built modern artifacts keep classic scripts and defer routes lazily", async () => {
  const [eagerSource, legacySource, loaderSource, lazyManifestSource] = await Promise.all([
    readFile(path.join(distDir, "app.bundle.js"), "utf8"),
    readFile(path.join(distDir, "app.bundle.legacy.js"), "utf8"),
    readFile(path.join(rootDir, "js/ui/navigation/routeChunkLoader.js"), "utf8"),
    readFile(path.join(distDir, "app.lazy.json"), "utf8")
  ]);
  assert.ok(eagerSource.length > 0);
  assert.ok(legacySource.length > 0);
  assert.doesNotThrow(
    () => new vm.Script(eagerSource, { filename: "dist/app.bundle.js" }),
    "the modern bundle must remain a classic script"
  );
  assert.doesNotThrow(
    () => new vm.Script(legacySource, { filename: "dist/app.bundle.legacy.js" }),
    "the legacy bundle must remain a classic script"
  );

  // routeChunkLoader.js stays a classic-script loader (used by the hybrid
  // router methods and their tests); no ES modules or dynamic import().
  assert.doesNotMatch(loaderSource, /type\s*=\s*["']module/);
  assert.doesNotMatch(loaderSource, /\bimport\s*\(/);
  assert.match(loaderSource, /createElement\("script"\)/);

  // Upstream route chunk descriptors are still exported and coherent with the
  // definitions the hybrid router consumes.
  for (const definition of ROUTE_CHUNK_DEFINITIONS) {
    for (const registration of getRouteChunkRegistrations(definition)) {
      const creatorName = `create${registration.routeName[0].toUpperCase()}${registration.routeName.slice(1)}Route`;
      const createRoute = RouteChunkDescriptors[creatorName];
      assert.equal(typeof createRoute, "function", `${creatorName} should be exported`);
      const descriptor = createRoute();
      assert.equal(descriptor.__nuvioChunkedRoute, true);
      assert.equal(descriptor.routeName, registration.routeName);
      assert.equal(descriptor.chunkSrc, definition.output);
      assert.equal(descriptor.exportName, registration.exportName);
    }
  }

  // Fork lazy split manifest: Home stays in boot; every other screen module is
  // deferred to app.lazyN.js at packaging time.
  const lazyManifest = JSON.parse(lazyManifestSource);
  assert.ok(Array.isArray(lazyManifest.modules));
  const deferred = new Set(lazyManifest.modules);
  assert.equal(deferred.has("js/ui/screens/home/homeScreen.js"), false);
  for (const screenModule of [
    "js/ui/screens/player/playerScreen.js",
    "js/ui/screens/settings/settingsScreen.js",
    "js/ui/screens/detail/metaDetailsScreen.js",
    "js/ui/screens/stream/streamScreen.js"
  ]) {
    assert.ok(deferred.has(screenModule), `${screenModule} should be a deferred lazy route`);
  }
});

// REVISAR (sync 1.9.3): the fork keeps upstream webOS/Vega/sync-wrapper route
// chunk wiring and the tizenSelfUpdate module (covered by its unit tests), but
// the Tizen 3.0 package does not require dist/chunks and does not ship the
// upstream native Tizen self-update (update.json). It keeps its own lazy split
// and update notice; assertions below reflect that fork divergence.
test("route chunk packaging and self-update wiring is present", async () => {
  const [tizenPackage, webOsPackage, vegaPackage, syncWrapper, selfUpdate, router] =
    await Promise.all([
      readFile(path.join(rootDir, "scripts/package-tizen.mjs"), "utf8"),
      readFile(path.join(rootDir, "scripts/package-webos.mjs"), "utf8"),
      readFile(path.join(rootDir, "scripts/vega-web-package.mjs"), "utf8"),
      readFile(path.join(rootDir, "scripts/sync-wrapper.mjs"), "utf8"),
      readFile(path.join(rootDir, "js/core/update/tizenSelfUpdate.js"), "utf8"),
      readFile(path.join(rootDir, "js/ui/navigation/router.js"), "utf8")
    ]);
  assert.match(tizenPackage, /copyDistFolder\("chunks"\)/);
  assert.doesNotMatch(tizenPackage, /distDir, "chunks"/);
  assert.match(tizenPackage, /splitLegacyBundle\(/);
  assert.match(tizenPackage, /app\.lazy\.json/);
  assert.match(router, /__NUVIO_LOAD_LAZY_CHUNKS__/);
  assert.match(webOsPackage, /distDir, "chunks"/);
  assert.match(webOsPackage, /cp\(distDir, appStageDir, \{ recursive: true \}\)/);
  assert.match(vegaPackage, /path\.startsWith\("chunks\/"\)/);
  assert.match(syncWrapper, /syncFolder\(targetDir, "chunks"\)/);
  assert.match(selfUpdate, /MODERN_CHUNK_PREFIX = "chunks\/"/);
  assert.match(selfUpdate, /legacyRuntime && path\.indexOf\(MODERN_CHUNK_PREFIX\) === 0/);
});

// REVISAR (sync 1.9.3): fork Tizen 3.0 WGT ships the packaged lazy split
// (app.chunkN.js/app.lazyN.js + main.js __NUVIO_LOAD_LAZY_CHUNKS__) instead of
// dist/chunks route chunks and the update.json manifest (native self-update
// not ported by the fork).
test("Tizen WGT includes the lazy route chunks and omits the update manifest", async () => {
  const tempOut = await mkdtemp(path.join(os.tmpdir(), "nuvio-wgt-chunks-"));
  try {
    await execFileAsync(
      process.execPath,
      [
        path.join(rootDir, "scripts/package-tizen.mjs"),
        "--outdir",
        tempOut,
        "--no-enginefs-service",
        "--no-plugin-service"
      ],
      { cwd: rootDir, maxBuffer: 16 * 1024 * 1024 }
    );
    const outputs = (await readdir(tempOut)).filter((name) => name.endsWith(".wgt"));
    assert.equal(outputs.length, 1);
    const zip = await JSZip.loadAsync(await readFile(path.join(tempOut, outputs[0])));
    assert.ok(zip.file("app.bundle.js"));
    assert.ok(zip.file("app.bundle.legacy.js"));
    assert.equal(zip.file("update.json"), null);
    const mainJs = await zip.file("main.js").async("string");
    assert.match(mainJs, /__NUVIO_LOAD_LAZY_CHUNKS__/);
    const lazyChunks = Object.keys(zip.files).filter((name) => /^app\.lazy\d+\.js$/.test(name));
    assert.ok(lazyChunks.length > 0, "WGT should include lazily loaded app.lazyN.js chunks");
    const bootScripts = [...mainJs.matchAll(/loadScript\("([^"]+)"\)/g)].map((match) => match[1]);
    const readZipFiles = async (names) =>
      (await Promise.all(names.map((name) => zip.file(name).async("string")))).join("\n");
    const bootCode = await readZipFiles(
      bootScripts.filter((src) => /^app(\.chunk\d+)?\.js$/.test(src))
    );
    const lazyCode = await readZipFiles(lazyChunks);
    assert.ok(bootCode.includes("B:mod:js/ui/screens/home/homeScreen.js"));
    assert.ok(!bootCode.includes("B:mod:js/ui/screens/player/playerScreen.js"));
    assert.ok(lazyCode.includes("B:mod:js/ui/screens/player/playerScreen.js"));
  } finally {
    await rm(tempOut, { recursive: true, force: true });
  }
});
