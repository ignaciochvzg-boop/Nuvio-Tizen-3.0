// Fase 15 (TIZEN3): the horizontal row offset is pure arithmetic, so it lives
// away from the screen methods and can be reasoned about (and tested) without a
// DOM. `settleRowScroll` re-runs it against the layout as it is right now,
// which is what a row needs after an interrupted tween or a sidebar toggle.

const ROW_SCROLL_GENERATIONS = new WeakMap();

function toFinite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

/**
 * Where a track has to sit so `itemLeft`/`itemWidth` stays inside the viewport
 * with `padding` to spare, clamped to `clamp(0, contentWidth - viewportWidth)`.
 *
 * `align: "start"` pins the item's left edge to the padding (the modern Home
 * policy, and what a row that just re-entered focus must land on). `align:
 * "end"` pins its right edge to the far padding instead, which is what the
 * legacy path needs when the item is clipped on the right.
 */
export function computeRowOffset({
  itemLeft = 0,
  itemWidth = 0,
  viewportWidth = 0,
  contentWidth = 0,
  padding = 0,
  align = "start"
} = {}) {
  const left = toFinite(itemLeft);
  const width = Math.max(0, toFinite(itemWidth));
  const viewport = Math.max(0, toFinite(viewportWidth));
  const content = Math.max(0, toFinite(contentWidth));
  const pad = Math.max(0, toFinite(padding));
  const maxScroll = Math.max(0, content - viewport);
  const desired = align === "end" ? left + width - viewport + pad : left - pad;
  return Math.max(0, Math.min(maxScroll, desired));
}

export function getRowScrollGeneration(container) {
  if (!container) {
    return 0;
  }
  return Number(ROW_SCROLL_GENERATIONS.get(container) || 0);
}

export function bumpRowScrollGeneration(container) {
  if (!container) {
    return 0;
  }
  const next = getRowScrollGeneration(container) + 1;
  ROW_SCROLL_GENERATIONS.set(container, next);
  return next;
}

// A tween captures the generation it was started for and stops when it is no
// longer current: an interrupted move must never write its old destination
// back over a value a newer settle already applied.
export function isCurrentRowScrollGeneration(container, generation) {
  return getRowScrollGeneration(container) === toFinite(generation);
}
