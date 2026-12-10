import { httpRequest } from "../../../core/network/httpClient.js";
import { withNuvioUserAgentFallback } from "../../../core/network/nuvioClientHeaders.js";
import { normalizeAddonStreamsPayload, parseAddonJson } from "../addonPayloadAdapter.js";

export const StreamApi = {
  async getStreams(url, options = {}) {
    const text = await withNuvioUserAgentFallback(url, options.headers, (headers) =>
      httpRequest(url, {
        ...options,
        headers,
        includeSessionAuth: false,
        responseType: "text"
      })
    );
    if (text === null || text === undefined || text === "") {
      return normalizeAddonStreamsPayload(null);
    }
    // BB2: some add-ons answer with a bare array or an HTML-wrapped body.
    return normalizeAddonStreamsPayload(parseAddonJson(text, { label: `add-on streams ${url}` }));
  }
};
