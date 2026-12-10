/**
 * Add-on payload adapter (BB2, Tizen 3.0 / Chromium 47).
 *
 * Public Stremio add-ons are not a single implementation: some answer with a
 * bare array, wrap the payload in `{ data: ... }`, prefix JSON with an XSSI
 * guard or an HTML error page, keep trailing commas or return a manifest whose
 * `types`/`catalogs`/`resources` fields are not arrays. Chromium 47's JSON and
 * object handling is strict, so every one of those shapes used to fail the
 * whole source list instead of only the offending add-on.
 *
 * This module:
 *   - reads JSON leniently (BOM, XSSI prefix, HTML/text prefix and trailing
 *     commas) with an explicit size cap;
 *   - normalizes the four add-on payloads the app consumes (manifest, streams,
 *     meta, catalog) to the shape the rest of the code expects;
 *   - caches the parsed payload by text so a retry or a second consumer does
 *     not parse the same body twice.
 *
 * Every function is pure and injectable, and it never throws for a payload it
 * can normalize. Malformed input returns an empty normalized shape, which keeps
 * the failure isolated to the add-on that produced it.
 */

export const ADDON_PAYLOAD_MAX_CHARS = 8 * 1024 * 1024;
export const ADDON_PAYLOAD_CACHE_MAX_ENTRIES = 16;
export const ADDON_PAYLOAD_CACHE_MAX_CHARS = 512 * 1024;
export const ADDON_PAYLOAD_CACHE_TOTAL_CHARS = 4 * 1024 * 1024;

const parsedPayloadCache = new Map();
let parsedPayloadCacheChars = 0;

function rememberPayload(text, value) {
  if (typeof text !== "string" || text.length > ADDON_PAYLOAD_CACHE_MAX_CHARS) return value;
  if (parsedPayloadCache.has(text)) {
    parsedPayloadCacheChars -= text.length;
    parsedPayloadCache.delete(text);
  }
  parsedPayloadCache.set(text, value);
  parsedPayloadCacheChars += text.length;
  while (
    parsedPayloadCache.size > ADDON_PAYLOAD_CACHE_MAX_ENTRIES ||
    parsedPayloadCacheChars > ADDON_PAYLOAD_CACHE_TOTAL_CHARS
  ) {
    const oldest = parsedPayloadCache.keys().next().value;
    if (oldest === undefined) break;
    parsedPayloadCache.delete(oldest);
    parsedPayloadCacheChars -= oldest.length;
  }
  return value;
}

export function clearAddonPayloadCache() {
  parsedPayloadCache.clear();
  parsedPayloadCacheChars = 0;
}

function stripJsonNoise(text) {
  let value = String(text || "")
    .replace(/^\uFEFF/, "")
    .trim();
  // XSSI-style guard used by some proxies: ")]}',"
  value = value.replace(/^\)\]\}'?[,;]?\s*/, "");
  // Some add-ons send an HTML notice before the JSON body or after it.
  if (value && value.charAt(0) !== "{" && value.charAt(0) !== "[" && value.charAt(0) !== '"') {
    const objectStart = value.indexOf("{");
    const arrayStart = value.indexOf("[");
    const first =
      objectStart === -1
        ? arrayStart
        : arrayStart === -1
          ? objectStart
          : Math.min(objectStart, arrayStart);
    if (first > 0) value = value.slice(first);
  }
  const lastObject = value.lastIndexOf("}");
  const lastArray = value.lastIndexOf("]");
  const last = Math.max(lastObject, lastArray);
  if (last !== -1 && last < value.length - 1) {
    // Keep the tail when it is a valid JSON scalar (numbers/strings); Json
    // payloads never need trailing prose, so cut it.
    value = value.slice(0, last + 1);
  }
  return value.trim();
}

function removeTrailingCommas(text) {
  return text.replace(/,\s*([}\]])/g, "$1");
}

/**
 * Parses an add-on JSON body. Accepts already-parsed values, strings and null.
 * Throws only when the text cannot be recovered into JSON, with a short excerpt
 * instead of the whole payload.
 */
export function parseAddonJson(
  payload,
  { label = "add-on response", maxChars = ADDON_PAYLOAD_MAX_CHARS } = {}
) {
  if (payload === null || payload === undefined) return null;
  if (typeof payload !== "string") return payload;
  const text = payload;
  if (text.length > maxChars) {
    throw new Error(`${label} is too large (${text.length} bytes)`);
  }
  const cached = parsedPayloadCache.get(text);
  if (cached !== undefined) return cached;

  const candidates = [];
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  candidates.push(trimmed);
  const stripped = stripJsonNoise(trimmed);
  if (stripped !== trimmed) candidates.push(stripped);
  candidates.push(removeTrailingCommas(stripped));
  // The prefix scan can stop at a bracket that belongs to the HTML notice.
  // Try both possible JSON roots before giving up.
  [stripped.indexOf("{"), stripped.indexOf("[")].forEach((start) => {
    if (start > 0) candidates.push(removeTrailingCommas(stripped.slice(start)));
  });

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return rememberPayload(text, JSON.parse(candidate));
    } catch (_) {
      // Try the next normalization.
    }
  }
  const excerpt = trimmed.slice(0, 120).replace(/\s+/g, " ");
  throw new Error(`${label} returned invalid JSON: ${excerpt}`);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined) return [];
  return [value];
}

function toStringList(value) {
  return asArray(value)
    .map((entry) => String(entry === null || entry === undefined ? "" : entry).trim())
    .filter(Boolean);
}

function wrapPayload(payload, key, label) {
  const parsed = parseAddonJson(payload, { label });
  if (Array.isArray(parsed)) return { [key]: parsed };
  if (!isPlainObject(parsed)) return { [key]: [] };
  if (Array.isArray(parsed[key])) return parsed;
  if (isPlainObject(parsed.data) && Array.isArray(parsed.data[key])) {
    return { ...parsed, [key]: parsed.data[key] };
  }
  return { ...parsed, [key]: [] };
}

/** `{ streams: [...] }`, a bare array or `{ data: { streams: [...] } }`. */
export function normalizeAddonStreamsPayload(payload) {
  const normalized = wrapPayload(payload, "streams", "add-on streams");
  return {
    ...normalized,
    streams: normalized.streams.filter((stream) => isPlainObject(stream))
  };
}

/** `{ metas: [...] }`, a bare array or `{ data: { metas: [...] } }`. */
export function normalizeAddonCatalogPayload(payload) {
  const normalized = wrapPayload(payload, "metas", "add-on catalog");
  return {
    ...normalized,
    metas: normalized.metas.filter((meta) => isPlainObject(meta))
  };
}

/** `{ meta: {...} }` or a bare meta object. */
export function normalizeAddonMetaPayload(payload) {
  const parsed = parseAddonJson(payload, { label: "add-on meta" });
  if (isPlainObject(parsed?.meta)) return { ...parsed, meta: parsed.meta };
  if (isPlainObject(parsed) && (parsed.id || parsed.type || parsed.name)) {
    return { meta: parsed };
  }
  return { meta: null };
}

/** `{ subtitles: [...] }` or a bare array. */
export function normalizeAddonSubtitlesPayload(payload) {
  const normalized = wrapPayload(payload, "subtitles", "add-on subtitles");
  return {
    ...normalized,
    subtitles: normalized.subtitles.filter((subtitle) => isPlainObject(subtitle))
  };
}

/**
 * Manifests are consumed by addonRepository.mapManifest, which expects arrays
 * on `types`, `catalogs`, `resources` and `idPrefixes`. Coercing here keeps a
 * manifest with a scalar field usable instead of failing the add-on.
 */
export function normalizeAddonManifestPayload(payload) {
  let parsed = parseAddonJson(payload, { label: "add-on manifest" });
  if (isPlainObject(parsed?.manifest)) parsed = parsed.manifest;
  if (!isPlainObject(parsed)) return null;
  const catalogs = asArray(parsed.catalogs).filter((catalog) => isPlainObject(catalog));
  const resources = asArray(parsed.resources).filter(
    (resource) => typeof resource === "string" || isPlainObject(resource)
  );
  return {
    ...parsed,
    id: String(parsed.id ?? "").trim(),
    name: String(parsed.name ?? "").trim(),
    version: String(parsed.version ?? "").trim(),
    types: toStringList(parsed.types),
    idPrefixes: toStringList(parsed.idPrefixes),
    catalogs: catalogs
      .map((catalog) => ({
        ...catalog,
        id: String(catalog.id ?? "").trim(),
        name: String(catalog.name ?? "").trim(),
        type: String(catalog.type ?? "").trim()
      }))
      .filter((catalog) => catalog.id || catalog.name || catalog.type),
    resources
  };
}
