#!/usr/bin/env node
// V5b: CSS custom-property audit for the Tizen build.
//
// The V5b goal is to resolve every var(--x) at build time and drop the
// runtime css-vars-ponyfill, which Chromium 47 (Tizen 3.0) needs. This script
// is the inventory that decides if that is possible: how many var() usages
// exist, how many names are declared in CSS, and - the important part - how
// many are published at runtime by JS or by the ThemeManager and therefore
// cannot be frozen into a stylesheet.
//
// Usage: node scripts/audit-css-vars.mjs [--json]
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Group 2 captures the comma of an optional fallback: var(--x, 12px).
const VAR_USAGE = /var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g;
const VAR_DEFINITION = /^\s*(--[A-Za-z0-9_-]+)\s*:/gm;
const JS_LITERAL_WRITE = /setProperty\(\s*["'](--[A-Za-z0-9_-]+)["']/g;
const QUOTED_VAR = /["'](--[A-Za-z0-9_-]+)["']/g;

function bump(map, name, amount = 1) {
  map.set(name, (map.get(name) || 0) + amount);
}

export function scanCssText(text) {
  const usages = new Map();
  const definitions = new Map();
  for (const match of text.matchAll(VAR_USAGE)) {
    const name = match[1];
    const entry = usages.get(name) || { count: 0, withFallback: 0 };
    entry.count += 1;
    if (match[2]) entry.withFallback += 1;
    usages.set(name, entry);
  }
  for (const match of text.matchAll(VAR_DEFINITION)) bump(definitions, match[1]);
  return { usages, definitions };
}

// Literal `style.setProperty("--x", value)` writes. Keys built from
// variables are handled separately by scanThemeNames (ThemeManager loops over
// its colour map).
export function scanJsWrites(text) {
  const writes = new Map();
  for (const match of text.matchAll(JS_LITERAL_WRITE)) bump(writes, match[1]);
  return writes;
}

// Every quoted "--name" in the theme manager: those properties are set on
// <html> at runtime (ThemeManager.apply writes the whole colour map).
export function scanThemeNames(text) {
  const names = new Set();
  for (const match of text.matchAll(QUOTED_VAR)) names.add(match[1]);
  return names;
}

export function classify({ usages, definitions, writes, themeNames }) {
  const dynamic = new Set([...writes.keys(), ...themeNames]);
  const used = new Set(usages.keys());
  const dynamicUsed = [...used].filter((name) => dynamic.has(name)).sort();
  const staticUsed = [...used].filter((name) => !dynamic.has(name)).sort();
  const staticUndefined = staticUsed.filter((name) => !definitions.has(name));
  const undefinedWithFallback = staticUndefined.filter((name) => {
    const entry = usages.get(name);
    return entry && entry.withFallback === entry.count;
  });
  const undefinedBare = staticUndefined.filter((name) => !undefinedWithFallback.includes(name));
  return {
    used,
    dynamic,
    dynamicUsed,
    staticUsed,
    staticUndefined,
    undefinedWithFallback,
    undefinedBare
  };
}

async function readSources() {
  const cssDir = path.join(rootDir, "css");
  const cssFiles = (await readdir(cssDir)).filter((name) => name.endsWith(".css")).sort();
  const cssSources = [];
  for (const file of cssFiles) {
    cssSources.push({ file: `css/${file}`, text: await readFile(path.join(cssDir, file), "utf8") });
  }

  const jsDir = path.join(rootDir, "js");
  const jsFiles = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) jsFiles.push(full);
    }
  };
  await walk(jsDir);
  const jsSources = [];
  for (const full of jsFiles) {
    jsSources.push({
      file: path.relative(rootDir, full).replace(/\\/g, "/"),
      text: await readFile(full, "utf8")
    });
  }
  return { cssSources, jsSources };
}

export function auditSources({ cssSources, jsSources }) {
  const usages = new Map();
  const definitions = new Map();
  const writes = new Map();
  const themeNames = new Set();
  for (const source of cssSources) {
    const scanned = scanCssText(source.text);
    for (const [name, entry] of scanned.usages) {
      const combined = usages.get(name) || { count: 0, withFallback: 0 };
      combined.count += entry.count;
      combined.withFallback += entry.withFallback;
      usages.set(name, combined);
    }
    for (const [name, count] of scanned.definitions) bump(definitions, name, count);
  }
  for (const source of jsSources) {
    for (const [name, count] of scanJsWrites(source.text)) bump(writes, name, count);
    if (source.file.indexOf("js/ui/theme/") === 0) {
      for (const name of scanThemeNames(source.text)) themeNames.add(name);
    }
  }
  const classified = classify({ usages, definitions, writes, themeNames });
  const totals = {
    cssFiles: cssSources.length,
    jsFiles: jsSources.length,
    usages: [...usages.values()].reduce((sum, entry) => sum + entry.count, 0),
    namesUsed: usages.size,
    namesDeclared: definitions.size,
    jsWrites: [...writes.values()].reduce((sum, value) => sum + value, 0),
    jsWriteNames: writes.size,
    themeNames: themeNames.size
  };
  return { totals, usages, definitions, writes, themeNames, ...classified };
}

export async function runAudit() {
  const { cssSources, jsSources } = await readSources();
  return auditSources({ cssSources, jsSources });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const report = await runAudit();
  if (process.argv.includes("--json")) {
    console.log(
      JSON.stringify(
        {
          totals: report.totals,
          dynamicUsed: report.dynamicUsed,
          undefinedWithFallback: report.undefinedWithFallback,
          undefinedBare: report.undefinedBare,
          jsWriteNames: [...report.writes.keys()].sort()
        },
        null,
        2
      )
    );
  } else {
    console.log("CSS custom properties audit (V5b)");
    console.log(
      `  ${report.totals.cssFiles} CSS files, ${report.totals.usages} var() usages, ` +
        `${report.totals.namesUsed} distinct names`
    );
    console.log(`  declared in CSS: ${report.totals.namesDeclared} names`);
    console.log(
      `  published at runtime: ${report.totals.jsWriteNames} by JS setProperty ` +
        `(${report.totals.jsWrites} calls) + ${report.totals.themeNames} by ThemeManager`
    );
    console.log(
      `  dynamic names referenced by CSS: ${report.dynamicUsed.length} -> ` +
        "resolved at runtime by legacy-css-vars.js"
    );
    console.log(`  runtime-published names: ${report.dynamicUsed.join(", ")}`);
    if (report.undefinedWithFallback.length) {
      console.log(
        `  used with a fallback but never declared: ${report.undefinedWithFallback.join(", ")}`
      );
    }
    if (report.undefinedBare.length) {
      console.log(
        `  used without a fallback and never declared: ${report.undefinedBare.join(", ")}`
      );
    }
    console.log(
      "  verdict: FASE 1 hybrid (static :root tokens frozen at build; dynamic names at runtime; " +
        "ponyfill lazy fallback)"
    );
  }
}
