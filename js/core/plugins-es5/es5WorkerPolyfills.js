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
  if (typeof SP.replaceAll !== "function") {
    SP.replaceAll = function (search, replacement) {
      var value = String(this);
      if (search instanceof NativeRegExp) {
        var flags = String(search.flags || "");
        if (flags.indexOf("g") === -1) flags += "g";
        return value.replace(new NativeRegExp(search.source, flags), replacement);
      }
      return value.split(String(search)).join(String(replacement));
    };
  }
  if (typeof SP.at !== "function") {
    SP.at = function (index) {
      var value = String(this);
      var i = Math.trunc(Number(index) || 0);
      if (i < 0) i += value.length;
      return i >= 0 && i < value.length ? value.charAt(i) : undefined;
    };
  }
  if (typeof AP.at !== "function") {
    AP.at = function (index) {
      var i = Math.trunc(Number(index) || 0);
      if (i < 0) i += this.length;
      return i >= 0 && i < this.length ? this[i] : undefined;
    };
  }
  if (typeof SP.matchAll !== "function") {
    SP.matchAll = function (regexp) {
      var source = regexp && regexp.source !== undefined ? regexp.source : String(regexp);
      var flags = regexp && typeof regexp.flags === "string" ? regexp.flags : "";
      if (flags.indexOf("g") === -1) flags += "g";
      var regex = new NativeRegExp(source, flags);
      var text = String(this);
      var matches = [];
      var match;
      while ((match = regex.exec(text)) !== null) {
        matches.push(match);
        if (match[0] === "") regex.lastIndex += 1;
      }
      return matches;
    };
  }
  if (typeof Promise !== "undefined" && !Promise.allSettled) {
    Promise.allSettled = function (iterable) {
      return Promise.all(
        Array.prototype.map.call(iterable, function (entry) {
          return Promise.resolve(entry).then(
            function (value) { return { status: "fulfilled", value: value }; },
            function (reason) { return { status: "rejected", reason: reason }; }
          );
        })
      );
    };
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
  if (typeof root.structuredClone !== "function") {
    root.structuredClone = function (value) { return JSON.parse(JSON.stringify(value)); };
  }
  if (root.crypto && typeof root.crypto.getRandomValues === "function" && !root.crypto.randomUUID) {
    root.crypto.randomUUID = function () {
      var bytes = new Uint8Array(16);
      root.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      var hex = [];
      for (var h = 0; h < bytes.length; h += 1) {
        hex.push((bytes[h] + 0x100).toString(16).slice(1));
      }
      return (
        hex.slice(0, 4).join("") + "-" + hex.slice(4, 6).join("") + "-" +
        hex.slice(6, 8).join("") + "-" + hex.slice(8, 10).join("") + "-" +
        hex.slice(10, 16).join("")
      );
    };
  }
  if (typeof root.URLSearchParams !== "function") {
    var UrlSearchParams = function (init) {
      this._entries = [];
      if (!init) return;
      if (typeof init === "string") {
        var source = init.charAt(0) === "?" ? init.slice(1) : init;
        if (!source) return;
        var parts = source.split("&");
        for (var p = 0; p < parts.length; p += 1) {
          if (!parts[p]) continue;
          var eq = parts[p].indexOf("=");
          var key = eq === -1 ? parts[p] : parts[p].slice(0, eq);
          var val = eq === -1 ? "" : parts[p].slice(eq + 1);
          this.append(decodeURIComponent(key.replace(/\+/g, " ")), decodeURIComponent(val.replace(/\+/g, " ")));
        }
        return;
      }
      var entries = init._entries || (typeof init.length === "number" ? init : Object.keys(init).map(function (key) {
        return [key, init[key]];
      }));
      for (var e = 0; e < entries.length; e += 1) {
        this.append(entries[e][0], entries[e][1]);
      }
    };
    UrlSearchParams.prototype.append = function (key, value) {
      this._entries.push([String(key), String(value)]);
    };
    UrlSearchParams.prototype.set = function (key, value) {
      this["delete"](key);
      this.append(key, value);
    };
    UrlSearchParams.prototype["delete"] = function (key) {
      var target = String(key);
      this._entries = this._entries.filter(function (entry) { return entry[0] !== target; });
    };
    UrlSearchParams.prototype.get = function (key) {
      var target = String(key);
      for (var i = 0; i < this._entries.length; i += 1) {
        if (this._entries[i][0] === target) return this._entries[i][1];
      }
      return null;
    };
    UrlSearchParams.prototype.getAll = function (key) {
      var target = String(key);
      return this._entries
        .filter(function (entry) { return entry[0] === target; })
        .map(function (entry) { return entry[1]; });
    };
    UrlSearchParams.prototype.has = function (key) {
      return this.get(key) !== null;
    };
    UrlSearchParams.prototype.forEach = function (callback, thisArg) {
      for (var i = 0; i < this._entries.length; i += 1) {
        callback.call(thisArg, this._entries[i][1], this._entries[i][0], this);
      }
    };
    UrlSearchParams.prototype.toString = function () {
      return this._entries
        .map(function (entry) {
          return encodeURIComponent(entry[0]) + "=" + encodeURIComponent(entry[1]);
        })
        .join("&");
    };
    root.URLSearchParams = UrlSearchParams;
  }
})();`;
