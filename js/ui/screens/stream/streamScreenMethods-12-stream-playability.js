/* eslint-disable no-unused-vars */
import * as internals from "./streamScreen.js";
import { createProbeQueue, normalizeStreamPlayabilityMode } from "../../../core/streams/streamPlayability.js";

// "Hide unplayable sources" (Fase 18): the offline rules run inside
// flattenStreams, and in FULL mode each visible http(s) link gets a two-byte
// Range probe. Dead links leave the list with focus preserved; the entries
// discarded by either step accumulate in hiddenUnplayableStreams so the footer
// can offer "N hidden sources — Show" when a rule turns out to be a false
// positive.
export function createStreamScreenMethods12() {
  const { PlayerSettingsStore, streamMergeKey, mergeStreamItems, sortStreamsByAddonOrder, t, escapeHtml } = internals;

  return {
    getStreamPlayabilityMode() {
      if (this.showUnplayableStreams) {
        return "DISABLED";
      }
      try {
        return normalizeStreamPlayabilityMode(PlayerSettingsStore.get().hideUnplayableStreamsMode);
      } catch (_) {
        return "FULL";
      }
    },
    getStreamPlayabilityState() {
      return { mode: this.getStreamPlayabilityMode(), hidden: [] };
    },
    rememberHiddenStreams(collected = []) {
      if (!Array.isArray(collected) || !collected.length) {
        return;
      }
      this.hiddenUnplayableStreams = mergeStreamItems(this.hiddenUnplayableStreams || [], collected);
    },
    getHiddenUnplayableCount() {
      if (this.getStreamPlayabilityMode() === "DISABLED") {
        return 0;
      }
      return (this.hiddenUnplayableStreams || []).length;
    },
    // Queue probes in the order the user actually sees. The queue caches by
    // url (10 min TTL) and caps concurrency at 3, so re-kicking after a chunk
    // or a filter change only schedules links that are still unverified.
    kickStreamPlayabilityProbes() {
      try {
        if (this.getStreamPlayabilityMode() !== "FULL") {
          return;
        }
        if (!this.streamProbeQueue) {
          this.streamProbeQueue = createProbeQueue();
        }
        const queue = this.streamProbeQueue;
        const token = this.loadToken;
        const visible = this.getFilteredStreams();
        visible.forEach((stream) => {
          const url = String((stream && stream.url) || "");
          if (!/^https?:\/\//i.test(url)) {
            return;
          }
          queue
            .check(url)
            .then((result) => {
              if (result && result.verdict === "dead") {
                this.hideDeadStream(stream, token);
              }
            })
            .catch(() => {
              // An inconclusive probe must never break list rendering.
            });
        });
      } catch (error) {
        console.warn("Stream probe scheduling failed", error);
      }
    },
    hideDeadStream(stream, token) {
      if (!stream || token !== this.loadToken || this.showUnplayableStreams) {
        return;
      }
      const key = streamMergeKey(stream);
      const index = (this.streams || []).findIndex((entry) => entry === stream || (key && streamMergeKey(entry) === key));
      if (index < 0) {
        return;
      }
      const removed = this.streams[index];
      this.streams = this.streams.slice(0, index).concat(this.streams.slice(index + 1));
      this.hiddenUnplayableStreams = mergeStreamItems(this.hiddenUnplayableStreams || [], [removed]);
      // The memoised filtered list is keyed on the streams array reference.
      this._filteredStreamsCache = null;
      this.requestRender();
    },
    // Footer action: bring every hidden entry back (rules + probes stop
    // hiding for the rest of this list load, so nothing reappears mid-view).
    showHiddenStreams() {
      const hidden = this.hiddenUnplayableStreams || [];
      if (!hidden.length) {
        return;
      }
      this.showUnplayableStreams = true;
      this.streams = sortStreamsByAddonOrder(mergeStreamItems(this.streams || [], hidden), this.sourceChips);
      this.hiddenUnplayableStreams = [];
      this._filteredStreamsCache = null;
      this.requestRender();
    },
    renderHiddenStreamsFooter(hiddenCount, streamRowCount) {
      const label = t("streams_hidden_show", [String(hiddenCount)], `${hiddenCount} hidden sources — Show`);
      return `
            <div class="stream-route-card-row stream-route-hidden-footer" data-stream-hidden-footer data-stream-row="${streamRowCount}">
              <button class="stream-route-retry focusable" data-card-action="play" data-action="showHiddenStreams" data-stream-row="${streamRowCount}">${escapeHtml(label)}</button>
            </div>`;
    }
  };
}
