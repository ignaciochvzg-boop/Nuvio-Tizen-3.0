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

  await t.test("sin servicios Tizen", () => {
    assert.equal(entries.filter((name) => name.startsWith("services/")).length, 0);
    assert.ok(!configXml.includes("tizen:service"));
    assert.ok(!configXml.includes("feature/web.service"));
    assert.ok(!configXml.includes("privilege/application.launch"));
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
      "assets/libs/hls.min.js"
    ]) {
      assert.ok(entries.includes(required), `Falta ${required}`);
    }
  });
});
