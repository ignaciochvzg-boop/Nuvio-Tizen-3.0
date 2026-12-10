import { httpRequest } from "../../../core/network/httpClient.js";
import { normalizeAddonCatalogPayload, parseAddonJson } from "../addonPayloadAdapter.js";

export const CatalogApi = {
  async getCatalog(url, options = {}) {
    const text = await httpRequest(url, {
      ...options,
      includeSessionAuth: false,
      responseType: "text"
    });
    if (text === null || text === undefined || text === "") {
      return normalizeAddonCatalogPayload(null);
    }
    // BB2: normalize bare arrays and `{ data: { metas } }` wrappers.
    return normalizeAddonCatalogPayload(parseAddonJson(text, { label: `add-on catalog ${url}` }));
  }
};
