/**
 * Permanent ES5/legacy-runtime polyfill banner for the community provider
 * worker (classic Web Worker, no QuickJS/WebAssembly).
 *
 * Why a banner instead of a normal import: esbuild evaluates imported modules
 * in graph order, but cheerio reads some of these globals while its own module
 * body runs. The banner is injected by `scripts/build.mjs` before the bundle,
 * so every polyfill exists by the time cheerio or a provider touches it.
 *
 * Chromium 47 (Tizen 3.0) does not understand the RegExp dotAll flag ("s"):
 * `new RegExp("a.b", "s")` throws "Invalid regular expression flags" and the
 * provider ends up returning zero streams. Providers are pre-transpiled to ES5
 * but still build RegExp objects with "s" at runtime, so the wrapper rewrites
 * unescaped dots to [\s\S] and drops the flag.
 *
 * Evidence, measurements and the original POC are documented in
 * `.tizen-private/POC_QUICKJS.md` (section "ES5 sin QuickJS").
 *
 * Keep this string ES5-only and side-effect free apart from the global patches.
 */
export const ES5_WORKER_POLYFILLS = String.raw`(function () {
  // RegExp dotAll ("s") polyfill, see .tizen-private/POC_QUICKJS.md.
  var NativeRegExp = RegExp;
  function dotAllSource(source) {
    var out = "";
    var inClass = false;
    for (var i = 0; i < source.length; i += 1) {
      var ch = source.charAt(i);
      if (ch === "\\") {
        out += ch + source.charAt(i + 1);
        i += 1;
        continue;
      }
      if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      if (ch === "." && !inClass) out += "[\\s\\S]";
      else out += ch;
    }
    return out;
  }
  function RegExpPolyfill(pattern, flags) {
    var f = flags === undefined ? "" : String(flags);
    if (f.indexOf("s") !== -1) {
      f = f.replace(/s/g, "");
      pattern = pattern instanceof NativeRegExp ? pattern.source : String(pattern);
      pattern = dotAllSource(pattern);
    }
    return new NativeRegExp(pattern, f);
  }
  RegExpPolyfill.prototype = NativeRegExp.prototype;
  var polyfillRoot = typeof self !== "undefined" ? self : this;
  polyfillRoot.RegExp = RegExpPolyfill;

  // Chromium 47 lacks a handful of ES2017+/ES2019 built-ins used by esbuild
  // helpers and cheerio's dependency graph.
  var O = Object;
  if (typeof O.getOwnPropertyDescriptors !== "function") {
    O.getOwnPropertyDescriptors = function (obj) {
      var out = {};
      O.getOwnPropertyNames(obj).forEach(function (key) {
        out[key] = O.getOwnPropertyDescriptor(obj, key);
      });
      if (O.getOwnPropertySymbols) {
        O.getOwnPropertySymbols(obj).forEach(function (sym) {
          var desc = O.getOwnPropertyDescriptor(obj, sym);
          if (desc) out[sym] = desc;
        });
      }
      return out;
    };
  }
  if (typeof O.entries !== "function") {
    O.entries = function (obj) {
      return O.keys(obj).map(function (key) { return [key, obj[key]]; });
    };
  }
  if (typeof O.values !== "function") {
    O.values = function (obj) {
      return O.keys(obj).map(function (key) { return obj[key]; });
    };
  }
  if (typeof O.fromEntries !== "function") {
    O.fromEntries = function (iterable) {
      var out = {};
      for (var i = 0; i < iterable.length; i += 1) out[iterable[i][0]] = iterable[i][1];
      return out;
    };
  }
  if (typeof O.hasOwn !== "function") {
    O.hasOwn = function (obj, key) {
      return O.prototype.hasOwnProperty.call(obj, key);
    };
  }
  var AP = Array.prototype;
  if (typeof AP.flat !== "function") {
    AP.flat = function (depth) {
      var limit = depth === undefined ? 1 : depth;
      var out = [];
      (function walk(items, level) {
        for (var i = 0; i < items.length; i += 1) {
          if (Array.isArray(items[i]) && level > 0) walk(items[i], level - 1);
          else out.push(items[i]);
        }
      })(this, limit);
      return out;
    };
  }
  if (typeof AP.flatMap !== "function") {
    AP.flatMap = function (fn, thisArg) {
      return AP.map.call(this, fn, thisArg).flat();
    };
  }
  var SP = String.prototype;
  function pad(text, length, filler, atStart) {
    var value = String(text);
    var ch = filler === undefined ? " " : String(filler);
    if (value.length >= length || ch === "") return value;
    var fill = "";
    while (fill.length < length - value.length) fill += ch;
    fill = fill.slice(0, length - value.length);
    return atStart ? fill + value : value + fill;
  }
  if (typeof SP.padStart !== "function") {
    SP.padStart = function (length, filler) { return pad(this, length, filler, true); };
  }
  if (typeof SP.padEnd !== "function") {
    SP.padEnd = function (length, filler) { return pad(this, length, filler, false); };
  }
  if (typeof SP.trimStart !== "function") {
    SP.trimStart = function () { return String(this).replace(/^\s+/, ""); };
  }
  if (typeof SP.trimEnd !== "function") {
    SP.trimEnd = function () { return String(this).replace(/\s+$/, ""); };
  }
  if (typeof Promise !== "undefined" && !Promise.prototype.finally) {
    Promise.prototype.finally = function (callback) {
      var Constructor = this.constructor;
      return this.then(
        function (value) {
          return Constructor.resolve(callback()).then(function () { return value; });
        },
        function (error) {
          return Constructor.resolve(callback()).then(function () { throw error; });
        }
      );
    };
  }
  var root = typeof self !== "undefined" ? self : this;
  if (typeof root.queueMicrotask !== "function") {
    root.queueMicrotask = function (callback) { Promise.resolve().then(callback); };
  }
  if (typeof root.globalThis === "undefined") root.globalThis = root;
})();`;
