// Fase 11 (Tizen 3.0): el almacenamiento se conserva al instalar encima solo
// si coinciden package id, app id y certificado. Nada debe limpiar
// localStorage/sessionStorage en el arranque ni en rutas automáticas (refresh
// fallido, expiración); el único borrado masivo permitido es el de cierre de
// sesión explícito del usuario.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jsDir = path.join(rootDir, "js");

const FORBIDDEN_PATTERNS = ["localStorage.clear(", "sessionStorage.clear(", "LocalStore.clear("];

// Lista blanca revisada en la Fase 11:
// - js/core/storage/*: define LocalStore.clear (sin llamadores en js/).
// - accountLocalDataReset: se ejecuta solo desde cierre de sesión explícito
//   o cambio de cuenta confirmado (authManager._teardownAccountSession con
//   shouldClearAccountData; los caminos keepAccountData no lo alcanzan).
const WHITELIST_DIR_PREFIXES = ["js/core/storage/"];
const WHITELIST_FILE_BASENAMES = new Set(["accountLocalDataReset.js"]);
// Prueba de upstream (webOS self-update) que limpia un localStorage simulado
// en memoria (createMemoryStorage), nunca el almacenamiento real de la TV.
const WHITELIST_EXACT_FILES = new Set(["js/core/update/webosSelfUpdate.test.mjs"]);

async function collectJsFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectJsFiles(fullPath)));
    } else if (/\.(js|mjs)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function isWhitelisted(relativePath) {
  const normalized = relativePath.split(path.sep).join("/");
  if (WHITELIST_DIR_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return true;
  }
  if (WHITELIST_EXACT_FILES.has(normalized)) {
    return true;
  }
  return WHITELIST_FILE_BASENAMES.has(path.basename(normalized));
}

const files = await collectJsFiles(jsDir);
const violations = [];
let definedClearCount = 0;

for (const file of files) {
  const relativePath = path.relative(rootDir, file);
  const source = await readFile(file, "utf8");
  const lines = source.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (!line.includes(pattern)) {
        continue;
      }
      if (pattern === "localStorage.clear(") {
        definedClearCount += 1;
      }
      if (isWhitelisted(relativePath)) {
        continue;
      }
      violations.push(`${relativePath}:${index + 1}: ${line.trim()}`);
    }
  });
}

// El contrato de LocalStore.clear debe seguir existiendo en su módulo; si un
// refactor lo mueve, actualizar la lista blanca aquí (no ignorar en silencio).
assert.ok(
  definedClearCount > 0,
  "localStorage.clear( desapareció de js/: revisar el contrato de LocalStore.clear y esta prueba"
);

assert.deepEqual(
  violations,
  [],
  `Borrado de almacenamiento fuera de la lista blanca:\n${violations.join("\n")}`
);

// Revisión R1 (Fase 11): el sello de versión solo escribe nuvio.lastRunVersion.
// Si versionStamp.js vuelve a copiar/restaurar claves críticas (nuvio.backup.*)
// o a marcar el cierre explícito (nuvio.explicitSignOut), falla aquí.
const versionStampSource = await readFile(path.join(jsDir, "core/storage/versionStamp.js"), "utf8");
const versionStampForbidden = [
  "nuvio.backup.lastUpgrade",
  "nuvio.explicitSignOut",
  "writeBackup",
  "maybeRestoreBackup",
  "CRITICAL_BACKUP_KEYS",
  "markExplicitSignOut",
  "clearExplicitSignOut"
].filter((fragment) => versionStampSource.includes(fragment));
assert.deepEqual(
  versionStampForbidden,
  [],
  `versionStamp.js debe conservar solo el sello nuvio.lastRunVersion (R1); sobra: ${versionStampForbidden.join(", ")}`
);
assert.ok(
  versionStampSource.includes('"nuvio.lastRunVersion"'),
  "el sello nuvio.lastRunVersion desapareció de versionStamp.js"
);

console.log(
  `no-storage-wipe OK (${files.length} archivos revisados, ${FORBIDDEN_PATTERNS.length} patrones, solo js/core/storage/* y accountLocalDataReset)`
);
