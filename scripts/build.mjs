import { cp, mkdir, readFile, stat, rm, writeFile, readdir } from "node:fs/promises";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { transformAsync } from "@babel/core";
import coreJsCompat from "core-js-compat";
import postcss from "postcss";
import postcssCustomProperties from "postcss-custom-properties";
import legacyCustomPropertyFallbacks from "./legacyCustomPropertyFallbacks.mjs";
import cssnano from "cssnano";
import { buildRtlCss } from "./rtlCss.mjs";
import autoprefixer from "autoprefixer";
import { readAppMetadata, syncVersionFiles } from "./appMetadata.mjs";
import { compatibilityPolicy } from "./compatibilityPolicy.mjs";
import { writeRuntimeEnvScriptFile } from "./envProperties.mjs";
import { buildI18nBundles } from "./buildI18nBundles.mjs";
import { babelLegacyPass, verifyLegacySyntax } from "./babelLegacyPass.mjs";
import { assSubtitleRuntimeSource } from "./assSubtitleRuntime.mjs";
import { buildJassubRuntime } from "./jassubRuntime.mjs";
import { scanJsWrites, scanThemeNames } from "./audit-css-vars.mjs";
import { ES5_WORKER_POLYFILLS } from "../js/core/plugins-es5/es5WorkerPolyfills.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const requireConfiguredRuntimeEnv = /^(1|true|yes|on)$/i.test(
  String(process.env.NUVIO_REQUIRE_LOCAL_PROPERTIES || "")
);
const debugBundle = /^(1|true|yes|on)$/i.test(String(process.env.NUVIO_DEBUG_BUNDLE || ""));
const legacyViewport = {
  width: 1920,
  height: 1080,
  remPx: 20
};
const rgbVariableFallbacks = {
  "--bg-color-rgb": "13 13 13",
  "--bg-elevated-rgb": "26 26 26",
  "--card-bg-rgb": "34 34 34",
  "--secondary-color-rgb": "245 245 245",
  "--focus-color-rgb": "255 255 255"
};
// Two-stage legacy transpilation for Chromium 47 (Tizen 3.0):
//   1. esbuild here at chrome56 (its known-good floor: it refuses to lower
//      const/let/destructuring below chrome51 at all), with a "use strict"
//      banner because Chromium 47 only runs let/const/class in strict mode.
//   2. a Babel @babel/preset-env pass over the emitted bundles targeting
//      chrome 47 (see below), which lowers what47 cannot parse: destructuring
//      and default parameters (49), async/await (55).
// Runtime APIs are polyfilled for 47 through core-js, which reads
// compatibilityPolicy.chromiumVersion directly.
const legacyScriptTarget = {
  target: [`chrome${Math.max(compatibilityPolicy.chromiumVersion, 56)}`],
  banner: { js: '"use strict";' }
};

function splitTopLevelSpaces(value) {
  const parts = [];
  let current = "";
  let depth = 0;

  for (const char of value) {
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth = Math.max(0, depth - 1);
    }

    if (/\s/.test(char) && depth === 0) {
      if (current.trim()) {
        parts.push(current.trim());
        current = "";
      }
      continue;
    }

    current += char;
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts;
}

function splitFunctionArgs(value) {
  const args = [];
  let current = "";
  let depth = 0;

  for (const char of value) {
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth = Math.max(0, depth - 1);
    }

    if (char === "," && depth === 0) {
      args.push(current.trim());
      current = "";
      continue;
    }

    current += char;
  }

  if (current.trim()) {
    args.push(current.trim());
  }

  return args;
}

function findBalancedMathCall(input) {
  const regex = /\b(min|max|clamp)\(/g;
  const match = regex.exec(input);
  if (!match) {
    return null;
  }
  const fn = match[1];
  const openIdx = match.index + fn.length;
  let depth = 1;
  let i = openIdx + 1;
  for (; i < input.length && depth > 0; i += 1) {
    if (input[i] === "(") depth += 1;
    else if (input[i] === ")") depth -= 1;
  }
  if (depth !== 0) {
    return null;
  }
  return {
    fn,
    start: match.index,
    end: i,
    argsText: input.slice(openIdx + 1, i - 1)
  };
}

function toLegacyLengthValue(value) {
  let result = value.trim();
  let guard = 0;

  while (guard < 64) {
    guard += 1;
    const call = findBalancedMathCall(result);
    if (!call) {
      break;
    }
    const args = splitFunctionArgs(call.argsText).map(toLegacyLengthValue);
    const computed = computeLegacyMathValue(call.fn, args);
    const replacement =
      computed ||
      (call.fn === "clamp"
        ? args[2] || args[1] || args[0]
        : chooseStaticMathFallback(call.fn, args));
    if (!replacement) {
      break;
    }
    result = `${result.slice(0, call.start)}${replacement}${result.slice(call.end)}`;
  }

  return result;
}

function parseLengthToPx(value) {
  const match = String(value || "")
    .trim()
    .match(/^(-?\d*\.?\d+)(px|vw|vh|rem)$/i);
  if (!match) {
    return null;
  }

  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (!Number.isFinite(amount)) {
    return null;
  }
  if (unit === "px") {
    return amount;
  }
  if (unit === "vw") {
    return (amount * legacyViewport.width) / 100;
  }
  if (unit === "vh") {
    return (amount * legacyViewport.height) / 100;
  }
  if (unit === "rem") {
    return amount * legacyViewport.remPx;
  }
  return null;
}

function formatPx(value) {
  const rounded = Math.round(value * 1000) / 1000;
  return `${String(rounded)
    .replace(/\.0+$/, "")
    .replace(/(\.\d*?)0+$/, "$1")}px`;
}

function computeLegacyMathValue(fn, args) {
  const values = args.map(parseLengthToPx);
  if (values.some((value) => value === null)) {
    return "";
  }

  if (fn === "min") {
    return formatPx(Math.min(...values));
  }
  if (fn === "max") {
    return formatPx(Math.max(...values));
  }
  if (fn === "clamp") {
    const min = values[0];
    const preferred = values[1] ?? min;
    const max = values[2] ?? preferred;
    return formatPx(Math.max(min, Math.min(max, preferred)));
  }
  return "";
}

function chooseStaticMathFallback(fn, args) {
  const parseable = args
    .map((value) => ({ value, px: parseLengthToPx(value) }))
    .filter((entry) => entry.px !== null);
  if (!parseable.length) {
    return args[args.length - 1] || "";
  }
  if (fn === "max") {
    return parseable.reduce((max, entry) => (entry.px > max.px ? entry : max), parseable[0]).value;
  }
  if (fn === "min") {
    return parseable.reduce((min, entry) => (entry.px < min.px ? entry : min), parseable[0]).value;
  }
  return args[2] || args[1] || args[0] || "";
}

function splitRgbChannels(channels) {
  const parts = String(channels || "")
    .trim()
    .split(/\s+/)
    .map((part) => Number(part));
  if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) {
    return null;
  }
  return parts.slice(0, 3);
}

function toLegacyColorValue(value) {
  let result = String(value || "");

  result = result.replace(
    /\brgba?\(\s*var\((--[\w-]+)\)\s*\/\s*([^)]+?)\s*\)/g,
    (match, variableName, alpha) => {
      const channels = splitRgbChannels(rgbVariableFallbacks[variableName]);
      if (!channels) {
        return match;
      }
      return `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${alpha.trim()})`;
    }
  );

  result = result.replace(
    /\brgba?\(\s*(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s*\/\s*([^)]+?)\s*\)/g,
    (_match, red, green, blue, alpha) => `rgba(${red}, ${green}, ${blue}, ${alpha.trim()})`
  );

  return result;
}

function insertInsetFallbacks(decl) {
  if (decl.prop.toLowerCase() !== "inset") {
    return;
  }

  const values = splitTopLevelSpaces(decl.value);
  if (!values.length || values.length > 4) {
    return;
  }

  const top = values[0];
  const right = values[1] || top;
  const bottom = values[2] || top;
  const left = values[3] || right;
  const fallbacks = [
    ["top", top],
    ["right", right],
    ["bottom", bottom],
    ["left", left]
  ];

  for (const [prop, value] of fallbacks) {
    decl.cloneBefore({ prop, value });
  }
}

function legacyDeclarationFallbackPlugin(seenSupportsRootBlocks = new Set()) {
  const guardedDeclarations = new WeakSet();
  const lastGuardByRule = new WeakMap();
  return {
    postcssPlugin: "nuvio-legacy-declaration-fallbacks",
    Declaration(decl) {
      if (guardedDeclarations.has(decl)) return;
      insertInsetFallbacks(decl);

      const legacyValue = toLegacyColorValue(toLegacyLengthValue(decl.value));
      if (legacyValue && legacyValue !== decl.value) {
        // Custom properties accept unsupported math as tokens. A later var()
        // substitution then invalidates the consuming property, so duplicate
        // declarations alone cannot provide a legacy fallback.
        if (decl.prop.startsWith("--") && /\b(min|max|clamp)\(/.test(decl.value)) {
          // The stylesheet is concatenated, so keep the shared :root guard once.
          if (decl.parent.selector === ":root") {
            const guardKey = `${decl.prop}|${decl.value}`;
            if (seenSupportsRootBlocks.has(guardKey)) {
              decl.value = legacyValue;
              return;
            }
            seenSupportsRootBlocks.add(guardKey);
          }
          const modernDecl = decl.clone();
          guardedDeclarations.add(modernDecl);
          const modernRule = decl.parent.clone({ nodes: [modernDecl] });
          const guard = postcss.atRule({
            name: "supports",
            params:
              "(width: min(1px, 2px)) and (width: max(1px, 2px)) and (width: clamp(1px, 2px, 3px))"
          });
          guard.append(modernRule);
          const previousGuard = lastGuardByRule.get(decl.parent);
          (previousGuard || decl.parent).after(guard);
          lastGuardByRule.set(decl.parent, guard);
          decl.value = legacyValue;
          return;
        }
        const previous = decl.prev();
        if (
          !previous ||
          previous.type !== "decl" ||
          previous.prop !== decl.prop ||
          previous.value !== legacyValue
        ) {
          decl.cloneBefore({ value: legacyValue });
        }
      }
    }
  };
}

legacyDeclarationFallbackPlugin.postcss = true;

function unsupportedSelectorFallbackPlugin() {
  return {
    postcssPlugin: "nuvio-unsupported-selector-fallbacks",
    Rule(rule) {
      if (!rule.selector || !rule.selectors?.length) {
        return;
      }

      const safeSelectors = rule.selectors.filter(
        (selector) =>
          !selector.includes(":focus-visible") &&
          !selector.includes(":has(") &&
          !selector.includes(":focus-within")
      );
      if (!safeSelectors.length || safeSelectors.length === rule.selectors.length) {
        return;
      }

      const fallback = rule.clone({ selectors: safeSelectors });
      rule.before(fallback);
    }
  };
}

unsupportedSelectorFallbackPlugin.postcss = true;

function flexGapFallbackPlugin() {
  return {
    postcssPlugin: "nuvio-flex-gap-fallback",
    Rule(rule) {
      if (
        !rule.selector ||
        (rule.parent?.type === "atrule" && /keyframes$/i.test(rule.parent.name))
      ) {
        return;
      }

      let displayFlex = false;
      let rowGap = null;
      let columnGap = null;
      let flexDirection = "row";
      let flexWrap = "nowrap";

      rule.walkDecls((decl) => {
        const prop = decl.prop.toLowerCase();
        if (prop === "display" && /\b(?:inline-)?flex\b/.test(decl.value)) {
          displayFlex = true;
          return;
        }

        if (prop === "flex-direction") {
          flexDirection = decl.value.toLowerCase();
          return;
        }

        if (prop === "flex-wrap") {
          flexWrap = decl.value.toLowerCase();
          return;
        }

        if (prop === "flex-flow") {
          const value = decl.value.toLowerCase();
          if (value.includes("column")) {
            flexDirection = "column";
          }
          // `nowrap` also contains `wrap`; check it first so row-nowrap rules
          // do not inherit the wrap fallback margins.
          if (value.includes("nowrap")) {
            flexWrap = "nowrap";
          } else if (value.includes("wrap")) {
            flexWrap = "wrap";
          }
          return;
        }

        if (prop === "gap") {
          const values = splitTopLevelSpaces(decl.value).map(toLegacyLengthValue);
          rowGap = values[0] || "0";
          columnGap = values[1] || rowGap;
          return;
        }

        if (prop === "row-gap") {
          rowGap = toLegacyLengthValue(decl.value);
          return;
        }

        if (prop === "column-gap") {
          columnGap = toLegacyLengthValue(decl.value);
        }
      });

      if (!displayFlex || (!rowGap && !columnGap)) {
        return;
      }

      rowGap ||= "0";
      columnGap ||= "0";

      const scopedSelectors = rule.selectors.map((selector) =>
        /^html(?=[.#[:\s]|$)/i.test(selector)
          ? selector.replace(/^html\b/i, "html.no-flex-gap")
          : `html.no-flex-gap ${selector}`
      );
      const isColumnDirection = flexDirection.includes("column");
      const wraps = flexWrap.includes("wrap") && !flexWrap.includes("nowrap");
      const childFallback = postcss.rule({
        selectors: scopedSelectors.map((selector) => `${selector} > * + *`)
      });

      if (isColumnDirection) {
        childFallback.append({ prop: "margin-top", value: rowGap });
      } else if (wraps) {
        childFallback.selectors = scopedSelectors.map((selector) => `${selector} > *`);
        childFallback.append({ prop: "margin-right", value: columnGap });
        childFallback.append({ prop: "margin-bottom", value: rowGap });
      } else {
        childFallback.append({ prop: "margin-left", value: columnGap });
      }

      rule.after(childFallback);
    }
  };
}

flexGapFallbackPlugin.postcss = true;

function gridFallbackPlugin() {
  return {
    postcssPlugin: "nuvio-grid-fallback",
    Rule(rule) {
      if (!rule.selector) {
        return;
      }

      let displayGrid = false;
      let rowGap = null;
      let columnGap = null;

      rule.walkDecls((decl) => {
        const prop = decl.prop.toLowerCase();
        if (prop === "display" && /\bgrid\b/.test(decl.value)) {
          displayGrid = true;
          return;
        }
        if (prop === "gap") {
          const values = splitTopLevelSpaces(decl.value).map(toLegacyLengthValue);
          rowGap = values[0] || "0";
          columnGap = values[1] || rowGap;
          return;
        }
        if (prop === "row-gap") {
          rowGap = toLegacyLengthValue(decl.value);
          return;
        }
        if (prop === "column-gap") {
          columnGap = toLegacyLengthValue(decl.value);
        }
      });

      if (!displayGrid) {
        return;
      }

      rowGap ||= "0";
      columnGap ||= "0";
      const scopedSelectors = rule.selectors.map((selector) => `html.no-css-grid ${selector}`);
      const fallback = postcss.rule({ selectors: scopedSelectors });
      fallback.append({ prop: "display", value: "flex" });
      fallback.append({ prop: "flex-wrap", value: "wrap" });
      const childFallback = postcss.rule({
        selectors: scopedSelectors.map((selector) => `${selector} > *`)
      });
      childFallback.append({ prop: "margin-right", value: columnGap });
      childFallback.append({ prop: "margin-bottom", value: rowGap });

      rule.after(childFallback);
      rule.after(fallback);
    }
  };
}

gridFallbackPlugin.postcss = true;

// Tizen 5 ships Chromium 63: CSS Grid exists, but the unprefixed `gap`
// shorthand/row-gap/column-gap only landed in Chromium 66. Keep the legacy
// grid-gap aliases so grids do not collapse their spacing there. Clone every
// gap declaration: a rule can set the gap while a base selector sets the grid.
function gridGapAliasPlugin() {
  const aliases = {
    gap: "grid-gap",
    "row-gap": "grid-row-gap",
    "column-gap": "grid-column-gap"
  };
  return {
    postcssPlugin: "nuvio-grid-gap-aliases",
    Declaration(decl) {
      const alias = aliases[decl.prop.toLowerCase()];
      if (!alias) {
        return;
      }
      const previous = decl.prev();
      if (
        previous &&
        previous.type === "decl" &&
        previous.prop.toLowerCase() === alias &&
        previous.value === decl.value
      ) {
        return;
      }
      decl.cloneBefore({ prop: alias, value: decl.value });
    }
  };
}

gridGapAliasPlugin.postcss = true;

function logicalPropertyFallbackPlugin() {
  const sides = {
    "padding-inline": ["padding-left", "padding-right"],
    "padding-block": ["padding-top", "padding-bottom"],
    "margin-inline": ["margin-left", "margin-right"],
    "margin-block": ["margin-top", "margin-bottom"],
    "inset-inline": ["left", "right"],
    "inset-block": ["top", "bottom"]
  };
  const startEndSides = {
    "padding-inline-start": "padding-left",
    "padding-inline-end": "padding-right",
    "padding-block-start": "padding-top",
    "padding-block-end": "padding-bottom",
    "margin-inline-start": "margin-left",
    "margin-inline-end": "margin-right",
    "margin-block-start": "margin-top",
    "margin-block-end": "margin-bottom",
    "inset-inline-start": "left",
    "inset-inline-end": "right",
    "inset-block-start": "top",
    "inset-block-end": "bottom"
  };

  return {
    postcssPlugin: "nuvio-logical-property-fallbacks",
    Declaration(decl) {
      const prop = decl.prop.toLowerCase();
      if (decl.value.includes("var(")) {
        return;
      }
      if (prop === "text-align" && /^(start|end)$/i.test(decl.value.trim())) {
        decl.cloneBefore({ value: decl.value.trim().toLowerCase() === "start" ? "left" : "right" });
        return;
      }
      if (startEndSides[prop]) {
        decl.cloneBefore({ prop: startEndSides[prop], value: decl.value });
        return;
      }
      const pair = sides[prop];
      if (!pair) {
        return;
      }
      const values = splitTopLevelSpaces(decl.value);
      if (!values.length || values.length > 2) {
        return;
      }
      decl.cloneBefore({ prop: pair[0], value: values[0] });
      decl.cloneBefore({ prop: pair[1], value: values[1] || values[0] });
    }
  };
}

logicalPropertyFallbackPlugin.postcss = true;

const BUNDLED_CSS_FILE = "bundle.css";

// CSS features Chromium 47 does not parse. A frozen value containing one of
// them would silently drop the declaration on the TV.
const LEGACY_UNSAFE_VALUE =
  /(?:^|[^\w-])(?:clamp|min|max|env|color-mix|light-dark|lab|lch|oklab|oklch|hwb)\(|(?:^|[\s,(])\d+\s+\d+\s+\d+(?:\s*\/)/;

// FASE 1 (CSS): every var() published by JS at runtime has to stay a var().
// Names are collected from the same scanners the audit uses so a new
// setProperty("--x") is never frozen by mistake. Theme palettes live in
// js/ui/theme/themeColors.js, not only in themeManager.js, so every JS file is
// scanned for quoted custom-property names (superset: cheaper than a theme
// that silently loses its colour).
async function collectRuntimeCssVariableNames() {
  const names = new Set();
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) {
        const text = await readFile(full, "utf8");
        for (const name of scanJsWrites(text).keys()) names.add(name);
        for (const name of scanThemeNames(text)) names.add(name);
      }
    }
  };
  await walk(path.join(rootDir, "js"));
  return names;
}

// Resolves the var() references inside one value. Returns null when a
// reference cannot be frozen (dynamic, scoped or cyclic) and has no fallback.
function resolveStaticCssValue(value, resolve) {
  const re = /var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\([^()]*\))*))?\)/g;
  let out = String(value);
  for (let pass = 0; pass < 6; pass += 1) {
    let changed = false;
    let unresolved = false;
    out = out.replace(re, (match, name, fallback) => {
      const resolved = resolve(name);
      if (resolved != null) {
        changed = true;
        return resolved;
      }
      if (fallback) {
        changed = true;
        return fallback;
      }
      unresolved = true;
      return match;
    });
    if (unresolved) return null;
    if (!changed || out.indexOf("var(") < 0) break;
  }
  return out.indexOf("var(") >= 0 ? null : out;
}

// FASE 1 (CSS): freeze the constants that only live in a top-level :root
// block. Scoped definitions (layout metrics) and runtime-published names
// (ThemeManager colours, JS setProperty writers) keep their var() so theme,
// profile and subtitle changes still work on the TV. The runtime fast pass
// only has to resolve the remaining dynamic subset.
function freezeStaticCssVariables(cssText, dynamicNames) {
  const ast = postcss.parse(cssText);
  const total = new Map();
  const rootCount = new Map();
  const rootValues = new Map();
  const scoped = new Set();

  ast.walkDecls((decl) => {
    const name = decl.prop;
    if (!name || name.slice(0, 2) !== "--") return;
    total.set(name, (total.get(name) || 0) + 1);
    let topRoot = false;
    const parent = decl.parent;
    if (parent && parent.type === "rule") {
      try {
        const selectors = parent.selectors || [parent.selector];
        const onlyRootSelectors =
          selectors.length > 0 &&
          selectors.every((selector) => /^\s*:root\s*$/.test(String(selector)));
        // @media/@supports :root blocks are still root tokens: the runtime
        // resolver applies them like the ponyfill does. Only a rule nested in
        // another selector (scoped layout metrics) is non-freezable.
        let container = parent;
        let onlyAtRules = true;
        while (container.parent && container.parent !== ast) {
          container = container.parent;
          if (container.type !== "atrule") {
            onlyAtRules = false;
            break;
          }
        }
        topRoot = onlyRootSelectors && onlyAtRules;
      } catch (ignored) {
        topRoot = false;
      }
    }
    if (topRoot) {
      rootCount.set(name, (rootCount.get(name) || 0) + 1);
      rootValues.set(name, decl.value);
    } else {
      scoped.add(name);
    }
  });

  const frozen = new Map();
  const resolveName = (name, seen) => {
    if (dynamicNames.has(name) || scoped.has(name)) return null;
    if (total.get(name) !== rootCount.get(name)) return null;
    if (frozen.has(name)) return frozen.get(name);
    if (seen.has(name)) return null;
    const raw = rootValues.get(name);
    if (!raw) return null;
    // A frozen literal is what Chromium 47 will actually render. Values that
    // use functions the TV engine does not parse (clamp/min/max/env, modern
    // space-separated rgb) must stay dynamic: the runtime resolver and the
    // per-declaration px fallbacks already handle them today.
    if (LEGACY_UNSAFE_VALUE.test(raw)) return null;
    seen.add(name);
    const value = resolveStaticCssValue(raw, (reference) => resolveName(reference, seen));
    seen.delete(name);
    if (value == null) return null;
    frozen.set(name, value);
    return value;
  };
  for (const name of rootValues.keys()) resolveName(name, new Set());

  if (frozen.size === 0) {
    return { css: cssText, frozen: 0, replaced: 0 };
  }

  let replaced = 0;
  const usage = /var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\([^()]*\))*))?\)/g;
  const css = cssText.replace(usage, (match, name) => {
    if (!frozen.has(name)) return match;
    replaced += 1;
    return frozen.get(name);
  });
  return { css, frozen: frozen.size, replaced };
}

async function buildCSS() {
  console.log("processing CSS with PostCSS (legacy support)...");
  const cssDir = path.join(rootDir, "css");
  const distCssDir = path.join(distDir, "css");
  const outPath = path.join(distCssDir, BUNDLED_CSS_FILE);
  const files = await readdir(cssDir);

  const componentFiles = files
    .filter((file) => /^components-\d+\.css$/.test(file))
    .sort((a, b) => {
      const numA = Number(a.match(/^components-(\d+)\.css$/)[1]);
      const numB = Number(b.match(/^components-(\d+)\.css$/)[1]);
      return numA - numB;
    });

  // Preserve cascade order: tokens/base first, layout, components, then
  // any future stylesheets, with themes last so overrides win.
  const orderedFiles = ["base.css", "layout.css", ...componentFiles];
  const orderedSet = new Set([...orderedFiles, "components.css", BUNDLED_CSS_FILE]);
  const extraFiles = files
    .filter(
      (file) =>
        file.endsWith(".css") &&
        !orderedSet.has(file) &&
        file !== "themes.css" &&
        file !== "tizen3-perf.css"
    )
    .sort();
  // V5a: the reduced-effects sheet goes after themes.css so its overrides win.
  const finalOrder = [...orderedFiles, ...extraFiles, "themes.css", "tizen3-perf.css"].filter(
    (file) => files.includes(file)
  );

  const remoteImports = [];
  const seenRemoteImports = new Set();
  const seenSupportsRootBlocks = new Set();
  const bodies = [];

  const remoteImportPattern =
    /@import\s+(?:url\(\s*["']?(https?:\/\/[^"')]+)["']?\s*\)|["'](https?:\/\/[^"']+)["'])\s*[^;]*;/gi;
  const localImportPattern =
    /@import\s+(?:url\(\s*["']?(\.{0,2}\/[^"')]+)["']?\s*\)|["'](\.{0,2}\/[^"']+)["'])\s*[^;]*;/gi;

  for (const file of finalOrder) {
    const raw = await readFile(path.join(cssDir, file), "utf8");

    for (const match of raw.matchAll(remoteImportPattern)) {
      const url = match[1] || match[2];
      if (url && !seenRemoteImports.has(url)) {
        seenRemoteImports.add(url);
        remoteImports.push(`@import url("${url}");`);
      }
    }

    // Strip all @imports: remote ones are hoisted above, local ones are
    // inlined by this concatenation (e.g. components.css manifest).
    const body = raw.replace(remoteImportPattern, "").replace(localImportPattern, "").trim();
    if (body) {
      bodies.push(`/* ${file} */\n${body}`);
    }
  }

  // Process the concatenated stylesheet once so custom properties declared in
  // one file resolve when another file consumes them.
  const concatenated = [...remoteImports, ...bodies].join("\n\n");
  const result = await postcss([
    // Legacy webOS 3.x (Chromium 38) has no custom properties. Keep the
    // var() declarations for modern engines and emit static fallbacks.
    postcssCustomProperties({ preserve: true }),
    // It only resolves :root values; components define most variables.
    legacyCustomPropertyFallbacks(),
    autoprefixer({
      overrideBrowserslist: [`Chrome ${compatibilityPolicy.legacyChromiumVersion}`],
      grid: "autoplace"
    }),
    legacyDeclarationFallbackPlugin(seenSupportsRootBlocks),
    logicalPropertyFallbackPlugin(),
    unsupportedSelectorFallbackPlugin(),
    flexGapFallbackPlugin(),
    gridFallbackPlugin(),
    gridGapAliasPlugin(),
    cssnano()
  ]).process(concatenated, {
    from: path.join(cssDir, "base.css"),
    to: outPath
  });

  // FASE 1: freeze the CSS constants that never change at runtime. The bundle
  // keeps every dynamic var() (theme colours, subtitle styling, layout
  // metrics) for assets/runtime/legacy-css-vars.js.
  const runtimeVarNames = await collectRuntimeCssVariableNames();
  const frozen = freezeStaticCssVariables(result.css, runtimeVarNames);
  console.log(
    `CSS static freeze: ${frozen.frozen} tokens, ${frozen.replaced} var() usages resolved; ` +
      `${runtimeVarNames.size} runtime names kept`
  );

  // Only the single bundled file is part of the build output.
  await rm(distCssDir, { recursive: true, force: true });
  await mkdir(distCssDir, { recursive: true });
  await writeFile(outPath, frozen.css);
  await writeFile(path.join(distCssDir, "bundle-rtl.css"), await buildRtlCss(frozen.css));
}

async function copyOptionalRootFile(fileName, { fallback = null, defaultContents = "" } = {}) {
  const targetPath = path.join(distDir, fileName);
  try {
    await cp(path.join(rootDir, fileName), targetPath);
    return fileName;
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }

  if (!fallback) {
    return "";
  }

  try {
    await cp(path.join(rootDir, fallback), targetPath);
    return fallback;
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }

  await writeFile(targetPath, defaultContents, "utf8");
  return "generated-default";
}

// Built-ins the legacy (Chromium 38) core-js bundle leaves native. Chromium 38
// already has all of them; core-js would swap them for JavaScript versions only
// for spec corners the app does not use, and those versions sit on the hottest
// paths. Measured on a webOS 3.9 TV, core-js vs native: Array#map 92x slower,
// Array#concat 480x, String#replace 48x, String#trim 20x, and JSON.parse 137x
// (core-js treats Chromium 38's Symbol as broken, so it never takes its native
// JSON fast path: ~2.4 s for one translation file at startup).
// scripts/test-legacy-native-builtins.mjs guards that the app source needs none
// of what these modules add.
const LEGACY_CORE_JS_EXCLUDED_MODULES = [
  // The app does not use these APIs. Their transfer probe posts an
  // unsupported ArrayBuffer through MessagePort on webOS 4.
  "es.array-buffer.transfer",
  "es.array-buffer.transfer-to-fixed-length",
  "web.structured-clone",
  // Symbol.species / Symbol.isConcatSpreadable support.
  "es.array.concat",
  "es.array.filter",
  "es.array.map",
  "es.array.slice",
  "es.array.splice",
  // Array length overflow corners (>= 2^32 - 1 elements).
  "es.array.push",
  "es.array.unshift",
  // -0 handling and the Chrome 79 reduce bug, which does not affect Chromium 38.
  "es.array.index-of",
  "es.array.last-index-of",
  "es.array.reduce",
  "es.array.reduce-right",
  // JSON.parse source text access (context.source in a reviver).
  "es.json.parse",
  // U+180E whitespace handling.
  "es.string.trim",
  // Named groups, lookbehind and the y/u flags; the constructor stays so a
  // dynamic RegExp with the dotAll flag keeps working on Chromium 38.
  "es.regexp.exec",
  "es.regexp.test",
  "es.string.replace",
  "es.string.split",
  "es.string.match",
  "es.string.search"
];

async function buildCoreJsBundle({
  chromiumVersion = compatibilityPolicy.chromiumVersion,
  fileName = "core-js.bundle.js",
  excludedModules = []
} = {}) {
  console.log(`building core-js bundle (Chromium ${chromiumVersion})...`);
  // Filter by exact name: core-js-compat treats `exclude` entries as prefixes,
  // so "es.string.replace" there would also drop es.string.replace-all.
  const requiredModules = coreJsCompat({
    modules: ["core-js/stable"],
    targets: { chrome: String(chromiumVersion) }
  }).list.filter((moduleName) => !excludedModules.includes(moduleName));
  if (requiredModules.length === 0) {
    throw new Error("Core-js compatibility query returned no required modules.");
  }
  const outfile = path.join(distDir, fileName);
  await build({
    stdin: {
      contents: requiredModules
        .map((moduleName) => `import "core-js/modules/${moduleName}.js";`)
        .join("\n"),
      resolveDir: rootDir,
      sourcefile: "core-js-entry.js"
    },
    outfile: path.join(distDir, fileName),
    bundle: true,
    format: "iife",
    minify: !debugBundle,
    target: [`chrome${chromiumVersion}`],
    legalComments: "none"
  });
  const { size } = await stat(outfile);
  console.log(
    `  core-js: ${requiredModules.length} modules for Chrome ${compatibilityPolicy.chromiumVersion}, ${size} bytes`
  );
}

async function buildAssSubtitleLibrary() {
  await build({
    stdin: {
      contents: await assSubtitleRuntimeSource(rootDir),
      resolveDir: rootDir,
      sourcefile: "ass-runtime.js"
    },
    bundle: true,
    format: "iife",
    outfile: path.join(distDir, "assets", "libs", "ass.min.js"),
    minify: !debugBundle,
    ...legacyScriptTarget,
    legalComments: "none"
  });
}

async function buildPluginRuntimeAssets() {
  console.log("building isolated JavaScript plugin runtime...");
  await mkdir(path.join(distDir, "assets", "libs"), { recursive: true });
  await mkdir(path.join(distDir, "assets", "runtime"), { recursive: true });
  const cryptoJsSource = await readFile(
    path.join(rootDir, "node_modules", "crypto-js", "crypto-js.js"),
    "utf8"
  );
  await build({
    entryPoints: [
      path.join(rootDir, "node_modules", "quickjs-emscripten", "dist", "index.global.js")
    ],
    outfile: path.join(distDir, "assets", "libs", "quickjs-emscripten.global.js"),
    bundle: false,
    ...legacyScriptTarget,
    minify: !debugBundle,
    legalComments: "none"
  });
  await build({
    entryPoints: [path.join(rootDir, "js", "core", "player", "pluginWorker.js")],
    outfile: path.join(distDir, "assets", "runtime", "plugin-worker.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    ...legacyScriptTarget,
    minify: !debugBundle,
    legalComments: "none",
    define: {
      __NUVIO_CRYPTO_JS_SOURCE__: JSON.stringify(cryptoJsSource)
    }
  });
  await cp(
    path.join(rootDir, "node_modules", "quickjs-emscripten", "LICENSE"),
    path.join(distDir, "assets", "libs", "quickjs-emscripten.LICENSE")
  );
  await cp(
    path.join(rootDir, "node_modules", "crypto-js", "LICENSE"),
    path.join(distDir, "assets", "libs", "crypto-js.LICENSE")
  );
  await buildQuickJsMvpWasm();
}

// Classic Web Worker for the Tizen 3.0 community providers (no QuickJS/WASM).
// The ES5 polyfill banner mirrors the measured POC and must run before cheerio
// evaluates; see js/core/plugins-es5/es5WorkerPolyfills.js and
// .tizen-private/POC_QUICKJS.md.
async function buildPluginEs5RuntimeAssets() {
  console.log("building ES5 community provider worker...");
  await mkdir(path.join(distDir, "assets", "runtime"), { recursive: true });
  await build({
    entryPoints: [path.join(rootDir, "js", "core", "plugins-es5", "pluginRuntimeEs5Worker.js")],
    outfile: path.join(distDir, "assets", "runtime", "plugins-es5-worker.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    ...legacyScriptTarget,
    banner: { js: `"use strict";\n${ES5_WORKER_POLYFILLS}` },
    minify: !debugBundle,
    legalComments: "none"
  });
  await cp(
    path.join(rootDir, "node_modules", "cheerio", "LICENSE"),
    path.join(distDir, "assets", "libs", "cheerio.LICENSE")
  );
  // BB1 layer 2: Babel standalone is shipped locally and only injected when a
  // provider fails to compile as ES5. Its minified distribution is already
  // parseable by Chromium 47 (checked by verifyLegacySyntax below).
  await cp(
    path.join(rootDir, "node_modules", "@babel", "standalone", "babel.min.js"),
    path.join(distDir, "assets", "runtime", "babel-standalone.js")
  );
  await cp(
    path.join(rootDir, "node_modules", "@babel", "standalone", "LICENSE"),
    path.join(distDir, "assets", "libs", "babel-standalone.LICENSE")
  );
}

// The QuickJS WASM embedded in quickjs-emscripten needs sign-ext, non-trapping
// float-to-int and bulk memory (Chrome 74/75), and passes i64 to its imports,
// which needs wasm BigInt integration (Chrome 85). Older engines (Tizen 5.0-6.0,
// webOS 5/6) get this lowered copy with f64 imports instead.
async function buildQuickJsMvpWasm() {
  const { default: binaryen } = await import("binaryen");
  const source = await readFile(
    path.join(
      rootDir,
      "node_modules",
      "@jitl",
      "quickjs-wasmfile-release-sync",
      "dist",
      "emscripten-module.wasm"
    )
  );
  await assertSameAsEmbeddedQuickJsWasm(source);
  const module = binaryen.readBinary(source);
  const F = binaryen.Features;
  module.setFeatures(
    F.MVP | F.MutableGlobals | F.SignExt | F.NontrappingFPToInt | F.BulkMemory | F.BulkMemoryOpt
  );
  module.runPasses([
    "signext-lowering",
    "llvm-nontrapping-fptoint-lowering",
    "llvm-memory-copy-fill-lowering"
  ]);
  passI64ImportsAsF64(binaryen, module);
  module.setFeatures(F.MVP);
  if (!module.validate()) throw new Error("QuickJS MVP WASM lowering failed validation");
  const output = module.emitBinary();
  module.dispose();
  await writeFile(path.join(distDir, "assets", "libs", "quickjs-mvp.wasm"), output);
}

// Engines before wasm BigInt integration (Chrome 85) throw when an import takes
// an i64. The glue reads those arguments (localtime's time_t, fd_seek's offset)
// with Number(), so each import gets an f64 instead behind a converting stub.
function passI64ImportsAsF64(binaryen, module) {
  const imports = [];
  for (let i = 0; i < module.getNumFunctions(); i++) {
    const info = binaryen.getFunctionInfo(module.getFunctionByIndex(i));
    if (info.module && binaryen.expandType(info.params).includes(binaryen.i64)) imports.push(info);
  }
  for (const info of imports) {
    if (info.results === binaryen.i64) throw new Error(`QuickJS import ${info.base} returns i64`);
    const params = binaryen.expandType(info.params);
    const target = `${info.name}$f64`;
    module.addFunctionImport(
      target,
      info.module,
      info.base,
      binaryen.createType(params.map((type) => (type === binaryen.i64 ? binaryen.f64 : type))),
      info.results
    );
    module.removeFunction(info.name);
    const args = params.map((type, index) =>
      type === binaryen.i64
        ? module.f64.convert_s.i64(module.local.get(index, type))
        : module.local.get(index, type)
    );
    module.addFunction(
      info.name,
      info.params,
      info.results,
      [],
      module.call(target, args, info.results)
    );
  }
}

// The worker hands the lowered file to the embedded glue as wasmModule, so its
// imports must match: fail the build if the two packages ever drift apart.
async function assertSameAsEmbeddedQuickJsWasm(expected) {
  const { execFileSync } = await import("node:child_process");
  // A CommonJS child runs the browser bundle as-is and reports the bytes it
  // instantiates, without touching this build's globals.
  const script = `
    const fs = require("fs");
    globalThis.self = globalThis;
    const instantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = (b, ...r) => {
      if (ArrayBuffer.isView(b)) process.stdout.write(Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("base64"));
      return instantiate.call(WebAssembly, b, ...r);
    };
    require("vm").runInThisContext(fs.readFileSync(process.argv[1], "utf8"));
    QJS.newQuickJSWASMModule(QJS.RELEASE_SYNC);
  `;
  const embedded = Buffer.from(
    execFileSync(
      process.execPath,
      [
        "-e",
        script,
        path.join(rootDir, "node_modules", "quickjs-emscripten", "dist", "index.global.js")
      ],
      {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024
      }
    ),
    "base64"
  );
  if (!embedded.equals(expected)) {
    throw new Error(
      "quickjs-emscripten embedded WASM differs from @jitl/quickjs-wasmfile-release-sync"
    );
  }
}

// Browser polyfills for Chromium 47 (Tizen 3.0) shipped from node_modules,
// mirroring how hls.js/dash.js are copied. All of them self-detect native
// support and no-op on modern browsers.
async function copyLegacyPolyfills() {
  console.log("copying legacy polyfills...");
  const libsDir = path.join(distDir, "assets", "libs");
  const nodeModules = path.join(rootDir, "node_modules");
  const polyfills = [
    ["css-vars-ponyfill/dist/css-vars-ponyfill.min.js", "css-vars-ponyfill.min.js"],
    ["abortcontroller-polyfill/dist/umd-polyfill.js", "abortcontroller-polyfill.js"],
    ["intersection-observer/intersection-observer.js", "intersection-observer.js"],
    ["resize-observer-polyfill/dist/ResizeObserver.global.js", "resize-observer-polyfill.js"],
    ["url-search-params-polyfill/index.js", "url-search-params-polyfill.js"]
  ];
  await Promise.all(
    polyfills.map(([source, target]) =>
      cp(path.join(nodeModules, source), path.join(libsDir, target))
    )
  );

  // url-search-params-polyfill locks the global as non-writable/non-configurable
  // (`Object.defineProperty(self, 'URLSearchParams', { value })`). On Chromium 47
  // the legacy core-js bundle then exports its own URLSearchParams through
  // core-js/internals/define-global-property.js:11, whose strict-mode fallback
  // assignment throws `Cannot assign to read only property 'URLSearchParams'`
  // and leaves the app stuck on the boot overlay. Keep the polyfill's
  // descriptor replaceable so core-js can install its implementation.
  const urlSearchParamsAsset = path.join(libsDir, "url-search-params-polyfill.js");
  const urlSearchParamsSource = await readFile(urlSearchParamsAsset, "utf8");
  const urlSearchParamsLocked = `Object.defineProperty(self, 'URLSearchParams', {
        value: propValue
    });`;
  const urlSearchParamsUnlocked = `Object.defineProperty(self, 'URLSearchParams', {
        value: propValue,
        configurable: true,
        writable: true
    });`;
  if (!urlSearchParamsSource.includes(urlSearchParamsLocked)) {
    throw new Error(
      "url-search-params-polyfill source changed: expected the locked URLSearchParams defineProperty block."
    );
  }
  await writeFile(
    urlSearchParamsAsset,
    urlSearchParamsSource.replace(urlSearchParamsLocked, urlSearchParamsUnlocked),
    "utf8"
  );
}

async function buildSubtitleAutoSyncWorker() {
  console.log("building subtitle AutoSync worker...");
  await mkdir(path.join(distDir, "assets", "runtime"), { recursive: true });
  await build({
    entryPoints: [path.join(rootDir, "js", "core", "player", "subtitleAutoSyncWorker.js")],
    outfile: path.join(distDir, "assets", "runtime", "subtitle-autosync-worker.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    // Same two-stage legacy target as every other bundle: chrome47 makes
    // esbuild refuse to emit `const`, and Chromium 47 only runs const/let in
    // strict mode (the banner supplies it).
    ...legacyScriptTarget,
    minify: !debugBundle,
    legalComments: "none"
  });
}

async function readForkRevision() {
  try {
    const raw = JSON.parse(await readFile(path.join(rootDir, "fork.json"), "utf8"));
    const revision = Number(raw?.revision);
    return Number.isFinite(revision) && revision > 0 ? Math.trunc(revision) : 0;
  } catch (_) {
    // Sin fork.json o inválido: revisión 0 (sin sufijo -t en el aviso).
    return 0;
  }
}

async function buildBundle() {
  const { version } = await readAppMetadata();
  const forkRevision = await readForkRevision();

  // Chrome 47 boot markers (see scripts/splitLegacyBundle.mjs): every module
  // body starts with a title marker gated behind window.__NUVIO_BOOT_TRACE__
  // (set by the Tizen index.html). The splitter uses the marker strings as
  // module boundaries; at runtime they cost one property check per module
  // unless tracing is on, in which case document.title becomes a boot
  // progress meter readable over HTTP through the Web Inspector /json
  // listing even while the renderer's main thread is busy.
  const bootMarkerPlugin = {
    name: "nuvio-boot-markers",
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /\.js$/ }, async (args) => {
        const contents = await readFile(args.path, "utf8");
        const relative = path.relative(rootDir, args.path).split(path.sep).join("/");
        const marker = `;if(window.__NUVIO_BOOT_TRACE__){try{document.title=${JSON.stringify(`B:mod:${relative}`)};}catch(_){}}\n`;
        if (contents.startsWith("#!")) {
          const newline = contents.indexOf("\n");
          const cut = newline === -1 ? contents.length : newline + 1;
          return { contents: contents.slice(0, cut) + marker + contents.slice(cut), loader: "js" };
        }
        return { contents: marker + contents, loader: "js" };
      });
    }
  };

  console.log("starting bundle build...");
  const result = await build({
    entryPoints: [path.join(rootDir, "js/app.js")],
    outfile: path.join(distDir, "app.bundle.js"),
    bundle: true,
    minify: !debugBundle,
    format: "iife",
    sourcemap: debugBundle,
    ...legacyScriptTarget,
    banner: {
      js: '"use strict";\ntry{document.title="B:appbundle-exec-begin";}catch(_){}\ntry{globalThis.__NUVIO_BUNDLE_START__=performance.now();}catch(_){}'
    },
    footer: { js: 'try{document.title="B:appbundle-exec-done";}catch(_){}' },
    plugins: [bootMarkerPlugin],
    metafile: true,
    define: {
      "process.env.NODE_ENV": '"production"',
      __NUVIO_APP_VERSION__: JSON.stringify(version),
      __NUVIO_FORK_REVISION__: JSON.stringify(forkRevision)
    }
  });
  if (
    Object.keys(result.metafile.inputs).some((input) => input.includes("node_modules/core-js/"))
  ) {
    throw new Error("Application bundle must not contain core-js modules.");
  }
  const lazy = computeDeferredRouteModules(
    result.metafile,
    await readFile(path.join(distDir, "app.bundle.js"), "utf8")
  );
  await writeFile(
    path.join(distDir, LAZY_MANIFEST_FILE),
    JSON.stringify({ modules: [...lazy.modules].sort() }),
    "utf8"
  );
  console.log(
    `lazy route split: ${lazy.modules.size} modules, ${lazy.bytes} bytes deferred ` +
      `(${lazy.percent.toFixed(1)}% of the bundle)`
  );
  console.log("bundle build complete");
}

// FASE 2: route-level lazy split for Chromium 47.
//
// Chromium 47 has no ES modules and esbuild only code-splits with format
// "esm", so the app is one IIFE that scripts/splitLegacyBundle.mjs turns into
// ordered classic scripts at package time. This function decides which modules
// move to the lazy chunks:
//
//   Everything reachable from js/app.js is boot. The only edges not followed
//   are router.js -> screen modules, so a screen (and every module reachable
//   only through screens) becomes lazy. Home is pinned and keeps its subtree.
//
// The reachability rule is what makes the split safe: a boot module never
// references a lazy binding. The one exception is router.js, whose screen map
// uses getters that return a placeholder until the lazy chunks have run.
const ROUTER_MODULE_PATH = "js/ui/navigation/router.js";
const APP_ENTRY_PATH = "js/app.js";
const LAZY_MANIFEST_FILE = "app.lazy.json";
// Home must stay in the boot scripts: it is the first route mounted after
// start-up, so deferring it would only move the same bytes behind an async
// load. Pinning it also keeps every dependency that Home owns in boot.
const BOOT_PINNED_MODULES = new Set(["js/ui/screens/home/homeScreen.js"]);

function isScreenModule(file) {
  return file.startsWith("js/ui/screens/") || file === "js/core/profile/profileSelectionScreen.js";
}

export function computeDeferredRouteModules(metafile, bundleText = "") {
  const graph = metafile.inputs || {};
  const output = Object.values(metafile.outputs || {})[0] || { inputs: {} };
  const bytesOf = (file) => output.inputs?.[file]?.bytesInOutput || 0;

  const edges = new Map();
  for (const [file, info] of Object.entries(graph)) {
    edges.set(
      file,
      (info.imports || []).filter((imported) => !imported.external).map((imported) => imported.path)
    );
  }

  // esbuild wraps a dynamically imported module in __esm(() => { ... }) and
  // hoists its exported function declarations just BEFORE the module marker.
  // The splitter attributes those hoisted statements to the previous module,
  // so a dynamic target must stay in boot together with that previous module:
  // otherwise its init could reference lazy bindings at boot. Dynamic targets
  // are few and small (libbitsub is ~17 KB), so pinning them is cheap.
  const dynamicTargets = new Set();
  for (const info of Object.values(graph)) {
    for (const imported of info.imports || []) {
      if (imported.external || imported.kind !== "dynamic-import") continue;
      if (graph[imported.path]) dynamicTargets.add(imported.path);
    }
  }
  const pinned = new Set([...BOOT_PINNED_MODULES, ...dynamicTargets]);
  if (bundleText) {
    const order = [...bundleText.matchAll(/B:mod:([^"\\]+)/g)].map((match) => match[1]);
    for (let index = 1; index < order.length; index += 1) {
      if (dynamicTargets.has(order[index])) pinned.add(order[index - 1]);
    }
  }

  const routerScreenEdges = new Set(
    (edges.get(ROUTER_MODULE_PATH) || []).filter(
      (file) => isScreenModule(file) && !pinned.has(file)
    )
  );

  // Boot = reachable from the entry (plus pinned modules) without crossing
  // router's screen imports. Cycles inside a screen group are handled because
  // the whole group is cut at the router boundary.
  const boot = new Set();
  const stack = [APP_ENTRY_PATH, ...pinned];
  while (stack.length > 0) {
    const file = stack.pop();
    if (boot.has(file) || !graph[file]) continue;
    boot.add(file);
    for (const next of edges.get(file) || []) {
      if (file === ROUTER_MODULE_PATH && routerScreenEdges.has(next)) continue;
      stack.push(next);
    }
  }

  const modules = new Set();
  let bytes = 0;
  let total = 0;
  for (const file of Object.keys(graph)) {
    const size = bytesOf(file);
    total += size;
    if (!boot.has(file)) {
      modules.add(file);
      bytes += size;
    }
  }
  return { modules, bytes, percent: total ? (bytes / total) * 100 : 0 };
}

function legacyBabelPlugin() {
  const babelOptions = {
    babelrc: false,
    configFile: false,
    sourceType: "unambiguous",
    presets: [
      [
        "@babel/preset-env",
        {
          targets: { chrome: String(compatibilityPolicy.legacyChromiumVersion) },
          // The legacy bundle is emitted with esbuild target: ["es5"] and
          // test-legacy-bundles parses it as ES5. Chromium 47 supports syntax
          // (rest/spread, shorthand methods, ...) that esbuild cannot lower to
          // ES5, so Babel must force all transforms even though the policy
          // target is 47.
          forceAllTransforms: true,
          modules: false,
          useBuiltIns: false
        }
      ]
    ],
    plugins: [
      "@babel/plugin-transform-runtime",
      "@babel/plugin-transform-optional-chaining",
      "@babel/plugin-transform-nullish-coalescing-operator"
    ]
  };

  return {
    name: "nuvio-legacy-babel",
    setup(build) {
      build.onLoad({ filter: /\.js$/ }, async (args) => {
        const source = await readFile(args.path, "utf8");
        const result = await transformAsync(source, {
          ...babelOptions,
          filename: args.path
        });
        return { contents: result.code, loader: "js" };
      });
    }
  };
}

async function buildLegacyBundle() {
  const { version } = await readAppMetadata();
  // La TV Tizen 3.0 ejecuta este bundle (boot-guard la clasifica como legacy),
  // así que también necesita la revisión del fork inline: sin este define el
  // aviso de Ajustes y nuvio.lastRunVersion pierden el sufijo -t<revisión>.
  const forkRevision = await readForkRevision();
  const guardSource = await readFile(path.join(rootDir, "boot-guard.js"), "utf8");
  if (
    !guardSource.includes(
      `var MODERN_BUNDLE_MIN_CHROMIUM = ${compatibilityPolicy.chromiumVersion};`
    )
  ) {
    throw new Error(
      "boot-guard.js bundle threshold must match compatibilityPolicy.chromiumVersion."
    );
  }

  console.log("starting legacy ES5 bundle build...");
  await build({
    entryPoints: [path.join(rootDir, "js/app.legacy.js")],
    outfile: path.join(distDir, "app.bundle.legacy.js"),
    bundle: true,
    minify: !debugBundle,
    format: "iife",
    sourcemap: debugBundle,
    target: ["es5"],
    supported: {
      arrow: false,
      "const-and-let": false,
      "template-literal": false,
      "object-extensions": false
    },
    plugins: [legacyBabelPlugin()],
    define: {
      "process.env.NODE_ENV": '"production"',
      __NUVIO_APP_VERSION__: JSON.stringify(version),
      __NUVIO_FORK_REVISION__: JSON.stringify(forkRevision)
    },
    legalComments: "none"
  });
  console.log("legacy bundle build complete");
}
async function runBuild() {
  try {
    console.log("cleaning dist directory...");
    await rm(distDir, { recursive: true, force: true });
    await mkdir(distDir, { recursive: true });

    console.log("building version files...");
    await syncVersionFiles();
    await buildCSS();

    console.log("copying static assets...");
    const copiedAppInfoSource = await copyOptionalRootFile("appinfo.json");
    await Promise.all([
      cp(path.join(rootDir, "assets"), path.join(distDir, "assets"), { recursive: true }),
      cp(path.join(rootDir, "res"), path.join(distDir, "res"), { recursive: true }),
      cp(path.join(rootDir, "boot-guard.js"), path.join(distDir, "boot-guard.js")),
      cp(path.join(rootDir, "user-keys.js"), path.join(distDir, "user-keys.js")),
      cp(path.join(rootDir, "docs", "youtube-proxy.html"), path.join(distDir, "youtube-proxy.html"))
    ]);
    await buildI18nBundles({ rootDir, distDir });
    await buildCoreJsBundle();
    await buildCoreJsBundle({
      chromiumVersion: compatibilityPolicy.legacyChromiumVersion,
      fileName: "core-js.legacy.bundle.js",
      excludedModules: LEGACY_CORE_JS_EXCLUDED_MODULES
    });
    await Promise.all([
      cp(
        path.join(rootDir, "node_modules", "hls.js", "dist", "hls.min.js"),
        path.join(distDir, "assets", "libs", "hls.min.js")
      ),
      cp(
        path.join(rootDir, "node_modules", "hls.js", "LICENSE"),
        path.join(distDir, "assets", "libs", "hls.js.LICENSE")
      ),
      cp(
        path.join(rootDir, "node_modules", "dashjs", "dist", "legacy", "umd", "dash.all.min.js"),
        path.join(distDir, "assets", "libs", "dash.all.min.js")
      ),
      cp(
        path.join(rootDir, "node_modules", "dashjs", "LICENSE.md"),
        path.join(distDir, "assets", "libs", "dashjs.LICENSE.md")
      ),
      cp(
        path.join(rootDir, "node_modules", "assjs", "LICENSE"),
        path.join(distDir, "assets", "libs", "assjs.LICENSE")
      )
    ]);
    await buildAssSubtitleLibrary();
    await buildJassubRuntime({
      rootDir,
      outputDir: path.join(distDir, "assets", "libs", "jassub"),
      minify: !debugBundle
    });
    await buildPluginRuntimeAssets();
    await buildPluginEs5RuntimeAssets();
    await buildSubtitleAutoSyncWorker();
    await cp(
      path.join(rootDir, "node_modules", "libbitsub", "pkg", "libbitsub_bg.wasm"),
      path.join(distDir, "assets", "libs", "libbitsub_bg.wasm")
    );
    await cp(
      path.join(rootDir, "node_modules", "libbitsub", "LICENSE"),
      path.join(distDir, "assets", "libs", "libbitsub.LICENSE")
    );
    await copyLegacyPolyfills();

    if (!copiedAppInfoSource) {
      console.warn("WARNING: skipping appinfo.json because it is not present in the repo root.");
    }

    // js bundle processing (final step to ensure all transformations are applied correctly and we end up with a single, minified bundle file)
    await buildBundle();
    await buildLegacyBundle();

    // Chrome 47 (Tizen 3.0) stage: esbuild stops at chrome56, so lower the
    // remaining syntax with Babel and verify nothing modern survives.
    await babelLegacyPass({ distDir });
    await verifyLegacySyntax({ distDir });

    const sourceIndex = await readFile(path.join(rootDir, "index.html"), "utf8");
    // The build ships a single concatenated stylesheet. Rewrite any legacy
    // per-file css/<name>.css references to the bundled output so dist
    // always points at the one file, even if the source still lists several.
    let injectedBundledCss = false;
    const bundledIndex = sourceIndex.replace(
      /[ \t]*<link\s+rel="stylesheet"\s+href="css\/[^"]*"(?:\s*\/?)>[ \t]*\r?\n?/gi,
      () => {
        if (!injectedBundledCss) {
          injectedBundledCss = true;
          return `    <link rel="stylesheet" href="css/${BUNDLED_CSS_FILE}" />\n`;
        }
        return "";
      }
    );
    await writeFile(path.join(distDir, "index.html"), bundledIndex);

    console.log("configuring runtime env from local.properties...");
    const envResult = await writeRuntimeEnvScriptFile(path.join(distDir, "nuvio.env.js"), {
      rootDir
    });
    const envSourceBaseName = path.basename(envResult.sourcePath || "");
    const usingFallbackEnv =
      !envResult.sourcePath || envSourceBaseName === "local.example.properties";
    if (requireConfiguredRuntimeEnv && usingFallbackEnv) {
      throw new Error(
        "Configured runtime env is required for this build. Provide local.properties."
      );
    }
    if (!envResult.sourcePath) {
      console.warn("WARNING: generated default runtime env (unconfigured).");
    } else if (envSourceBaseName === "local.example.properties") {
      console.warn("WARNING: using local.example.properties as fallback.");
    }

    console.log(`\nbuild finished successfully in: ${distDir}`);
  } catch (error) {
    console.error("\nbuild failed:");
    console.error(error);
    process.exit(1);
  }
}

// Resolve the entry path so a build started through a symlinked checkout still runs.
const isMainModule =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;

export { findBalancedMathCall, toLegacyLengthValue };

if (isMainModule) {
  runBuild();
}
