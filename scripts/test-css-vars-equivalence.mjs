#!/usr/bin/env node
// V5b: can the Tizen build resolve every var(--x) at build time and drop the
// runtime css-vars-ponyfill?
//
// The attempt has two halves:
//   1. Static resolution: every var() must resolve to the same value the
//      ponyfill computes today. The resolver below does that for the tokens
//      declared in CSS (including alias chains and fallbacks) - it proves the
//      mechanical part is possible.
//   2. Equivalence: the resulting stylesheet must render the same as the
//      runtime ponyfill. That fails while (a) the ThemeManager writes colour
//      variables on <html> at runtime (theme switching), (b) JS publishes
//      variables per element (subtitle styling, poster sizes, marquees,
//      rating fill, ambient gradients...), and (c) some CSS references
//      variables that are never declared in CSS (set by markup/JS or
//      optional hooks with a fallback).
//
// Measured truth: static resolution covers the static subset but not the
// runtime-published variables, so V5b is NOT applied and css-vars-ponyfill +
// legacy-css-vars.js stay in the boot (see .tizen-private/BLOQUEOS.md, V5b).
// This test keeps the evidence reproducible and guards the decision: if a
// future change resolves the runtime variables (and updates this test plus
// the boot scripts consciously), the assertions will need updating.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { auditSources } from "./audit-css-vars.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function splitTopLevelComma(text) {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) return index;
  }
  return -1;
}

// Resolves var(--x) / var(--x, fallback) recursively; unresolved references
// stay as `var(--name)` markers so callers can count them.
export function substituteVars(value, tokens, seen = new Set()) {
  let output = "";
  let index = 0;
  while (index < value.length) {
    const start = value.indexOf("var(", index);
    if (start === -1) {
      output += value.slice(index);
      break;
    }
    output += value.slice(index, start);
    let depth = 0;
    let end = -1;
    for (let cursor = start + 3; cursor < value.length; cursor += 1) {
      const char = value[cursor];
      if (char === "(") depth += 1;
      else if (char === ")") {
        depth -= 1;
        if (depth === 0) {
          end = cursor;
          break;
        }
      }
    }
    if (end === -1) {
      output += value.slice(start);
      break;
    }
    const inner = value.slice(start + 4, end);
    const comma = splitTopLevelComma(inner);
    const name = (comma === -1 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma === -1 ? "" : inner.slice(comma + 1).trim();
    if (tokens.has(name) && !seen.has(name)) {
      seen.add(name);
      output += substituteVars(String(tokens.get(name)), tokens, seen);
      seen.delete(name);
    } else if (!tokens.has(name) && fallback) {
      output += substituteVars(fallback, tokens, seen);
    } else {
      output += `var(${name})`;
    }
    index = end + 1;
  }
  return output;
}

export function buildTokenValues(cssSources) {
  const tokens = new Map();
  for (const source of cssSources) {
    for (const match of source.text.matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;{}]+);/g)) {
      tokens.set(match[1], match[2].trim());
    }
  }
  return tokens;
}

function countUsages(report, names) {
  return names.reduce((sum, name) => sum + (report.usages.get(name)?.count || 0), 0);
}

const cssDir = path.join(rootDir, "css");
const cssFiles = (await readdir(cssDir)).filter((name) => name.endsWith(".css")).sort();
const cssSources = [];
for (const file of cssFiles) {
  cssSources.push({ file: `css/${file}`, text: await readFile(path.join(cssDir, file), "utf8") });
}
const jsSources = [];
const walk = async (dir) => {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full);
    else if (entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) {
      jsSources.push({
        file: path.relative(rootDir, full).replace(/\\/g, "/"),
        text: await readFile(full, "utf8")
      });
    }
  }
};
await walk(path.join(rootDir, "js"));

const report = auditSources({ cssSources, jsSources });
const tokens = buildTokenValues(cssSources);

// --- 1. the mechanical half: static resolution works for CSS tokens --------
assert.ok(tokens.size >= 150, `expected the CSS token set, got ${tokens.size}`);
assert.equal(substituteVars("var(--bg-color)", tokens), "#0d0d0d", "plain token");
assert.equal(substituteVars("var(--focus-color, #fff)", tokens), "#ffffff", "token with fallback");
assert.equal(substituteVars("var(--never-declared, 12px)", tokens), "12px", "fallback path");
assert.equal(
  substituteVars("var(--bg-color-rgb-legacy)", tokens),
  "13, 13, 13",
  "channel token used by rgba(var(--x-legacy), a)"
);

const dynamicUsages = countUsages(report, report.dynamicUsed);
const bareUndefinedUsages = countUsages(report, report.undefinedBare);
const resolvableUsages = report.totals.usages - dynamicUsages - bareUndefinedUsages;

// --- 2. the equivalence half: why the runtime ponyfill must stay -----------
const blockers = [];
if (report.dynamicUsed.length) {
  blockers.push(
    `${report.dynamicUsed.length} variables referenced by CSS (${dynamicUsages} usages) are ` +
      "published at runtime: ThemeManager colour map + JS setProperty writers"
  );
}
if (report.undefinedBare.length) {
  blockers.push(
    `${report.undefinedBare.length} variables are used without a fallback and are not declared ` +
      `in CSS (${bareUndefinedUsages} usages): ${report.undefinedBare.join(", ")}`
  );
}

console.log("V5b static CSS-variable resolution attempt");
console.log(
  `  ${report.totals.usages} var() usages over ${report.totals.namesUsed} names; ` +
    `${report.totals.namesDeclared} declared in CSS`
);
console.log(
  `  resolvable statically: ${resolvableUsages} usages ` +
    `(${((resolvableUsages / report.totals.usages) * 100).toFixed(1)}%)`
);
console.log(
  `  runtime writers: ${report.totals.jsWriteNames} JS setProperty names ` +
    `(${report.totals.jsWrites} calls) + ${report.totals.themeNames} ThemeManager names`
);
for (const blocker of blockers) console.log(`  blocker: ${blocker}`);
assert.ok(blockers.length >= 2, "the measurement must keep finding runtime-published variables");
assert.equal(blockers.length > 0, true, "static resolution is NOT equivalent; V5b stays unapplied");

// --- 3. the decision guard: the ponyfill must still be wired --------------
const index = await readFile(path.join(rootDir, "index.html"), "utf8");
assert.match(index, /assets\/libs\/css-vars-ponyfill\.min\.js/, "css-vars-ponyfill stays in boot");
assert.match(index, /assets\/runtime\/legacy-css-vars\.js/, "legacy-css-vars.js stays after it");

console.log("  verdict: NOT equivalent -> css-vars-ponyfill kept (BLOQUEOS.md, V5b)");
