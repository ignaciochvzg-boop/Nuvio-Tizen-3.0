import { httpRequest } from "../../../core/network/httpClient.js";
import { withNuvioUserAgentFallback } from "../../../core/network/nuvioClientHeaders.js";
import {
  normalizeAddonManifestPayload,
  normalizeAddonMetaPayload,
  normalizeAddonStreamsPayload,
  normalizeAddonSubtitlesPayload,
  parseAddonJson
} from "../addonPayloadAdapter.js";

async function requestText(url, options = {}) {
  // Read the body as text and parse it through the lenient adapter (BB2):
  // Chromium 47's JSON.parse rejects BOM/HTML/trailing-comma variants that some
  // public add-ons still send, and one bad add-on used to cancel the others.
  const text = await withNuvioUserAgentFallback(url, options.headers, (headers) =>
    httpRequest(url, {
      ...options,
      headers,
      includeSessionAuth: false,
      responseType: "text"
    })
  );
  if (text === null || text === undefined || text === "") return null;
  return parseAddonJson(text, { label: `add-on ${url}` });
}

export const AddonApi = {
  async getManifest(url, options = {}) {
    const payload = await requestText(url, options);
    const manifest = normalizeAddonManifestPayload(payload);
    if (!manifest) throw new Error(`Add-on manifest at ${url} is not an object`);
    return manifest;
  },

  async getMeta(url, options = {}) {
    const payload = await requestText(url, options);
    return normalizeAddonMetaPayload(payload);
  },

  async getStreams(url, options = {}) {
    const payload = await requestText(url, options);
    return normalizeAddonStreamsPayload(payload);
  },

  async getSubtitles(url, options = {}) {
    const payload = await requestText(url, options);
    return normalizeAddonSubtitlesPayload(payload);
  }
};
