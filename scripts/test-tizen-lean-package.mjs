import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("paquete Tizen 3.0 lean", async (t) => {
  assert.ok(
    existsSync(path.join(rootDir, "dist", "app.bundle.js")),
    "Ejecuta `npm run build` antes de esta prueba"
  );

  const outDir = mkdtempSync(path.join(tmpdir(), "nuvio-tizen-lean-"));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));

  execFileSync(
    process.execPath,
    [path.join(rootDir, "scripts", "package-tizen.mjs"), "--outdir", outDir],
    {
      cwd: rootDir,
      stdio: "pipe"
    }
  );

  const wgtName = readdirSync(outDir).find((name) => name.endsWith(".wgt"));
  assert.ok(wgtName, "No se generó el .wgt");

  const zip = await JSZip.loadAsync(readFileSync(path.join(outDir, wgtName)));
  const entries = Object.keys(zip.files);
  const configXml = await zip.file("config.xml").async("string");

  await t.test("servicio local de cabeceras empaquetado en Tizen 3.0", async () => {
    const servicePath = "services/tizen/playback-headers-service.js";
    assert.ok(entries.includes(servicePath), "Falta el servicio local de cabeceras");
    assert.ok(entries.includes("services/plugin-ca.pem"), "Falta el bundle CA del servicio");
    assert.ok(
      configXml.includes('<feature name="http://tizen.org/feature/web.service"/>'),
      "config.xml debe declarar web.service"
    );
    assert.ok(
      configXml.includes("http://tizen.org/privilege/application.launch"),
      "config.xml debe declarar application.launch"
    );
    assert.match(
      configXml,
      /<tizen:service id="NuvioTV001\.PlaybackHeadersService" type="ui" auto-restart="false" on-boot="false">[\s\S]*?<tizen:content src="services\/tizen\/playback-headers-service\.js"\/>/
    );
    const mainJs = await zip.file("main.js").async("string");
    assert.match(mainJs, /__NUVIO_TIZEN_PLAYBACK_HEADERS_SERVICE_ENABLED__\s*=\s*true\b/);
    assert.ok(mainJs.includes('"NuvioTV001.PlaybackHeadersService"'));
    const indexHtml = await zip.file("index.html").async("string");
    assert.match(indexHtml, /import \* as service from "wrt:service"/);
    const serviceSource = await zip.file(servicePath).async("string");
    assert.ok(serviceSource.includes("var PORT = 29217;"));
    assert.ok(serviceSource.includes('var HOST = "127.0.0.1";'));
    assert.ok(!/rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED/.test(serviceSource));
    assert.ok(!configXml.includes(".EngineFsService"));
    assert.ok(!configXml.includes(".PluginService"));
    assert.ok(!entries.includes("services/tizen/enginefs-service.js"));
    assert.ok(!entries.includes("services/tizen/plugin-service.js"));
    assert.ok(!entries.includes("services/plugin-http.cjs"));
  });

  await t.test("sin WASM ni QuickJS ni plugin-worker", () => {
    assert.equal(entries.filter((name) => name.endsWith(".wasm")).length, 0);
    assert.ok(!entries.some((name) => name.includes("quickjs")));
    assert.ok(!entries.includes("assets/runtime/plugin-worker.js"));
  });

  await t.test("identidad del fork", () => {
    assert.match(configXml, /package="NuvioTV001"/);
    assert.ok(!configXml.includes(">Nuvio</author>"));
  });

  await t.test("revisión del fork inline en el bundle legacy", async () => {
    // Tizen 3.0 (Chromium 47) ejecuta app.bundle.legacy.js: si buildLegacyBundle
    // no define __NUVIO_FORK_REVISION__, FORK_REVISION queda en 0 y Ajustes y
    // nuvio.lastRunVersion pierden el sufijo -t<revisión> (sync 1.5.9).
    assert.ok(entries.includes("app.bundle.legacy.js"), "Falta app.bundle.legacy.js");
    const legacy = await zip.file("app.bundle.legacy.js").async("string");
    assert.ok(
      !legacy.includes("__NUVIO_FORK_REVISION__"),
      "app.bundle.legacy.js debe llevar inline la revisión de fork.json"
    );
  });

  await t.test("versión de paquete X.Y.Z.R", () => {
    const { version } = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
    const fork = JSON.parse(readFileSync(path.join(rootDir, "fork.json"), "utf8"));
    const revision = Number(fork?.revision) > 0 ? Math.trunc(Number(fork.revision)) : 0;
    const [major, minor, patch] = String(version).split(".").map(Number);
    const expected = `${major}.${minor}.${patch}.${revision}`;
    const match = configXml.match(/<widget\b[^>]*\bversion="([^"]+)"/);
    assert.ok(match, "config.xml no declara la versión del widget");
    assert.equal(match[1], expected);
    assert.equal(wgtName, `NuvioTV001_${expected}.wgt`);
  });

  await t.test("traducciones intactas", () => {
    const distLocales = readdirSync(path.join(rootDir, "dist", "res", "i18n")).filter((n) =>
      n.endsWith(".json")
    );
    const packedLocales = entries.filter((n) => /^res\/i18n\/.+\.json$/.test(n));
    assert.equal(packedLocales.length, distLocales.length);
    assert.ok(entries.includes("res/i18n/en.json"));
  });

  await t.test("scripts críticos presentes", () => {
    for (const required of [
      "index.html",
      "main.js",
      "boot-guard.js",
      "user-keys.js",
      "core-js.bundle.js",
      "nuvio.env.js",
      "assets/libs/hls.min.js",
      "assets/libs/qrcode-generator.js"
    ]) {
      assert.ok(entries.includes(required), `Falta ${required}`);
    }
  });

  await t.test("FASE 2: qrcode y librerías de stream fuera del arranque", async () => {
    const mainJs = await zip.file("main.js").async("string");
    const bootScripts = [...mainJs.matchAll(/loadScript\("([^"]+)"\)/g)].map((m) => m[1]);
    assert.ok(
      !bootScripts.some((src) => src.includes("qrcode-generator")),
      "qrcode-generator.js no debe cargarse en el arranque (se pide al abrir el login)"
    );
    for (const lazy of ["hls.min.js", "dash.all.min.js", "ass.min.js"]) {
      assert.ok(
        !bootScripts.some((src) => src.includes(lazy)),
        `${lazy} debe cargarse solo cuando el stream lo pida`
      );
    }
    assert.ok(
      !entries.includes("assets/runtime/plugin-worker.js"),
      "plugin-worker solo se empaqueta para Tizen 5+"
    );
    assert.ok(
      entries.includes("assets/runtime/plugins-es5-worker.js"),
      "el worker ES5 se empaqueta, pero se instancia bajo demanda"
    );

    // FASE 2: route-level lazy split. Home stays in the boot scripts; every
    // other screen ships in app.lazyN.js and the Router fetches it on demand.
    assert.ok(
      !bootScripts.some((src) => /^app\.lazy\d+\.js$/.test(src)),
      "main.js no debe cargar app.lazyN.js en el arranque"
    );
    assert.ok(
      mainJs.includes("__NUVIO_LOAD_LAZY_CHUNKS__"),
      "main.js debe exponer el cargador de chunks perezosos"
    );
    assert.ok(!entries.includes("app.lazy.json"), "el manifiesto es solo de build");

    const lazyChunks = entries.filter((name) => /^app\.lazy\d+\.js$/.test(name));
    assert.ok(lazyChunks.length > 0, "Debe existir al menos un chunk perezoso");

    const readChunks = async (names) =>
      (await Promise.all(names.map((name) => zip.file(name).async("string")))).join("\n");
    const bootChunks = bootScripts.filter((src) => /^app(\.chunk\d+)?\.js$/.test(src));
    const bootCode = await readChunks(bootChunks);
    const lazyCode = await readChunks(lazyChunks);

    assert.ok(
      bootCode.includes("B:mod:js/ui/screens/home/homeScreen.js"),
      "HomeScreen debe seguir en los scripts de arranque"
    );
    assert.ok(
      !bootCode.includes("B:mod:js/ui/screens/player/playerScreen.js"),
      "PlayerScreen no debe ir en el arranque"
    );
    assert.ok(
      lazyCode.includes("B:mod:js/ui/screens/player/playerScreen.js"),
      "PlayerScreen debe viajar en un chunk perezoso"
    );
  });
});
