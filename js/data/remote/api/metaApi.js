import { httpRequest } from "../../../core/network/httpClient.js";
import { normalizeAddonMetaPayload, parseAddonJson } from "../addonPayloadAdapter.js";

export const MetaApi = {
  async getMeta(url, options = {}) {
    const text = await httpRequest(url, {
      ...options,
      includeSessionAuth: false,
      responseType: "text"
    });
    if (text === null || text === undefined || text === "") {
      return normalizeAddonMetaPayload(null);
    }
    // BB2: accept both `{ meta }` and a bare meta object.
    return normalizeAddonMetaPayload(parseAddonJson(text, { label: `add-on meta ${url}` }));
  }
};
