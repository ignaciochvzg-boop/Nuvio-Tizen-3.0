import { httpRequest } from "../../../core/network/httpClient.js";
import { normalizeAddonSubtitlesPayload, parseAddonJson } from "../addonPayloadAdapter.js";

export const SubtitleApi = {
  async getSubtitles(url, options = {}) {
    const text = await httpRequest(url, {
      ...options,
      includeSessionAuth: false,
      responseType: "text"
    });
    if (text === null || text === undefined || text === "") {
      return normalizeAddonSubtitlesPayload(null);
    }
    // BB2: accept `{ subtitles }`, bare arrays and HTML-wrapped bodies.
    return normalizeAddonSubtitlesPayload(
      parseAddonJson(text, { label: `add-on subtitles ${url}` })
    );
  }
};
