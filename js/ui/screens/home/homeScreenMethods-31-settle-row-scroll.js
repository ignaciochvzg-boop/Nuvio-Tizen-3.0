import { bumpRowScrollGeneration, computeRowOffset } from "./homeRowScrollMath.js";

const HOME_TRACK_SELECTOR = ".home-track, .home-grid-track";
// A spring on a long row can legitimately run for a while; past this many
// frames the tween is stuck (or aimed at a destination nothing will correct),
// so the settle takes over instead of waiting forever.
const ROW_SCROLL_SETTLE_MAX_FRAMES = 180;

export function createHomeScreenMethods31() {
  return {
    resolveHomeTrackForNode(node) {
      if (!node || typeof node.closest !== "function") {
        return null;
      }
      if (typeof node.matches === "function" && node.matches(HOME_TRACK_SELECTOR)) {
        return node;
      }
      return node.closest(HOME_TRACK_SELECTOR);
    },
    // Padding is read from the live style instead of `dataset.trackPadAlignLeft`:
    // the dataset cache survives a CSS change within a DOM generation, and a
    // settled row that is off by the padding delta looks exactly like a row
    // that "never finishes scrolling" (Fase 15).
    readHomeTrackPadding(track) {
      if (!track) {
        return 0;
      }
      const styles = globalThis.getComputedStyle ? globalThis.getComputedStyle(track) : null;
      const value = Number.parseFloat(styles?.paddingLeft || "");
      return Number.isFinite(value) && value >= 0 ? value : 0;
    },
    computeHomeTrackScrollTarget(node) {
      const track = this.resolveHomeTrackForNode(node);
      if (!track || !node) {
        return null;
      }
      let itemLeft = 0;
      if (node.offsetParent === track) {
        itemLeft = Number(node.offsetLeft || 0);
      } else if (typeof node.getBoundingClientRect === "function" && typeof track.getBoundingClientRect === "function") {
        const trackRect = track.getBoundingClientRect();
        const nodeRect = node.getBoundingClientRect();
        itemLeft = nodeRect.left - trackRect.left + Number(track.scrollLeft || 0);
      } else {
        itemLeft = Number(node.offsetLeft || 0);
      }
      return {
        container: track,
        value: computeRowOffset({
          itemLeft,
          itemWidth: Number(node.offsetWidth || 0),
          viewportWidth: Number(track.clientWidth || 0),
          contentWidth: Number(track.scrollWidth || 0),
          padding: this.readHomeTrackPadding(track)
        })
      };
    },
    settleRowScroll(node) {
      const next = this.computeHomeTrackScrollTarget(node);
      if (!next?.container) {
        return false;
      }
      const track = next.container;
      // Any tween still flying was aimed at the layout as it was; dropping it,
      // and bumping the generation so its queued frame knows to stop, is what
      // keeps an interrupted move from writing the old destination back.
      this.cancelScrollAnimation?.(track, "x");
      bumpRowScrollGeneration(track);
      const target = Math.round(Number(next.value || 0));
      if (Number(track.scrollLeft || 0) !== target) {
        track.scrollLeft = target;
      }
      return true;
    },
    // The settle the plan asks for at the end of a row's own animation: wait
    // for the tween to finish (one RAF at a time, capped), then re-derive the
    // destination from the current layout. A newer move for the same track
    // supersedes the pending settle instead of running it against a stale node.
    scheduleRowScrollSettle(node) {
      const track = this.resolveHomeTrackForNode(node);
      if (!track) {
        return false;
      }
      const anchor = node;
      const generations = this.rowScrollSettleGenerations || (this.rowScrollSettleGenerations = new WeakMap());
      const handles = this.rowScrollSettleFrames || (this.rowScrollSettleFrames = new WeakMap());
      const generation = Number(generations.get(track) || 0) + 1;
      generations.set(track, generation);
      const existing = handles.get(track);
      if (existing) {
        globalThis.cancelAnimationFrame?.(existing);
      }
      if (typeof globalThis.requestAnimationFrame !== "function") {
        this.settleRowScroll(anchor);
        return true;
      }
      let frames = 0;
      const step = () => {
        handles.delete(track);
        if (generations.get(track) !== generation) {
          return;
        }
        if (anchor && anchor.isConnected === false) {
          return;
        }
        const animating = this.isScrollAnimationActive ? this.isScrollAnimationActive(track, "x") : true;
        if (animating && frames < ROW_SCROLL_SETTLE_MAX_FRAMES) {
          frames += 1;
          handles.set(track, globalThis.requestAnimationFrame(step));
          return;
        }
        this.settleRowScroll(anchor);
      };
      handles.set(track, globalThis.requestAnimationFrame(step));
      return true;
    }
  };
}
