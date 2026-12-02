import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { isModernTvProfile } from "../js/platform/tvPerformancePolicy.js";
import {
  bumpRowScrollGeneration,
  computeRowOffset,
  getRowScrollGeneration,
  isCurrentRowScrollGeneration
} from "../js/ui/screens/home/homeRowScrollMath.js";

// Fase 15 (TIZEN3): "la lista principal no termina de desplazarse tras ir a la
// izquierda". The rows are driven by writing `scrollLeft`, so the failure is a
// tween that keeps a destination computed for an earlier focus move: the row is
// dragged back to the right and only a vertical move re-anchors it. These tests
// drive the real methods (02/03/15/17/31) against a synthetic track, the way
// the other Home scroll tests do.

const CARD_PITCH = 400;
const TRACK_PADDING = 100;
const TRACK_VIEWPORT = 1000;
const TRACK_CONTENT = TRACK_PADDING + 8 * CARD_PITCH;

function setup() {
  const frames = new Map();
  let nextFrame = 0;
  let now = 0;
  const getTvRuntimePerformanceProfile = () => ({
    platform: "tizen",
    isPerformanceConstrained: false
  });
  const context = vm.createContext({
    internals: {
      getTvRuntimePerformanceProfile,
      MODERN_HOME_CONSTANTS: {
        springScrollStiffness: 100,
        springScrollDampingRatio: 1,
        rowFocusInset: 32,
        trackEdgePadding: TRACK_PADDING
      },
      HOME_PERF_DEBUG: false,
      homePerfNow: () => now,
      logHomePerf: () => {},
      Router: { getCurrent: () => "home" }
    },
    // The sources are evaluated without their imports, so the real helpers are
    // handed in as globals instead of being resolved by the module loader.
    isModernTvProfile,
    getTvRuntimePerformanceProfile,
    getRowScrollGeneration,
    isCurrentRowScrollGeneration,
    bumpRowScrollGeneration,
    computeRowOffset,
    console,
    performance: { now: () => now },
    getComputedStyle: () => ({
      paddingLeft: `${TRACK_PADDING}px`,
      paddingRight: `${TRACK_PADDING}px`
    }),
    requestAnimationFrame: (fn) => {
      frames.set(++nextFrame, fn);
      return nextFrame;
    },
    cancelAnimationFrame: (id) => frames.delete(id)
  });

  const screen = {};
  for (const [file, factory] of [
    ["homeScreenMethods-02-restore-modern-focus-state.js", "createHomeScreenMethods02"],
    ["homeScreenMethods-03-is-scroll-animation-active.js", "createHomeScreenMethods03"],
    ["homeScreenMethods-15-schedule-focused-poster-flow.js", "createHomeScreenMethods15"],
    ["homeScreenMethods-17-end-modern-vertical-fast-scroll.js", "createHomeScreenMethods17"],
    ["homeScreenMethods-31-settle-row-scroll.js", "createHomeScreenMethods31"]
  ]) {
    const source = readFileSync(new URL(`../js/ui/screens/home/${file}`, import.meta.url), "utf8")
      .replace(/^import[\s\S]*?;\r?\n/gm, "")
      .replace("export function", "function");
    Object.assign(screen, vm.runInContext(`${source}\n${factory}()`, context));
  }
  screen.layoutMode = "modern";

  const classList = { add() {}, remove() {}, contains: () => false };
  const track = {
    scrollWidth: TRACK_CONTENT,
    clientWidth: TRACK_VIEWPORT,
    scrollLeft: 0,
    dataset: {},
    classList,
    matches: (selector) => selector.includes(".home-track"),
    closest(selector) {
      return selector.includes(".home-track") ? this : null;
    },
    getBoundingClientRect: () => ({ left: 0 })
  };
  const cards = Array.from({ length: 8 }, (_, index) => ({
    offsetParent: track,
    offsetLeft: TRACK_PADDING + index * CARD_PITCH,
    offsetWidth: CARD_PITCH - 48,
    isConnected: true,
    matches: () => false,
    closest(selector) {
      return selector.includes(".home-track") ? track : null;
    },
    getBoundingClientRect: () => ({ left: 0 })
  }));

  // Advances the clock and runs the frames queued before this step; frames
  // queued while running wait for the next step, and a frame cancelled in the
  // meantime is skipped, exactly like the browser would.
  function runFrame(deltaMs = 0) {
    now += deltaMs;
    const ids = [...frames.keys()];
    for (const id of ids) {
      const fn = frames.get(id);
      if (!fn) {
        continue;
      }
      frames.delete(id);
      fn(now);
    }
  }

  function drain() {
    for (let i = 0; i < 4000 && frames.size; i += 1) {
      runFrame(34);
    }
    assert.equal(frames.size, 0, "the tween must settle instead of running forever");
  }

  return { screen, track, cards, frames, runFrame, drain };
}

test("computeRowOffset clamps the aligned destination to the track", () => {
  assert.equal(
    computeRowOffset({
      itemLeft: 900,
      itemWidth: 352,
      viewportWidth: 1000,
      contentWidth: 4000,
      padding: 100
    }),
    800,
    "start alignment parks the item's left edge on the padding"
  );
  assert.equal(
    computeRowOffset({
      itemLeft: 100,
      itemWidth: 352,
      viewportWidth: 1000,
      contentWidth: 4000,
      padding: 100
    }),
    0,
    "the first item clamps to 0, which is what the menu must open on"
  );
  assert.equal(
    computeRowOffset({
      itemLeft: 3800,
      itemWidth: 352,
      viewportWidth: 1000,
      contentWidth: 4000,
      padding: 100
    }),
    3000,
    "the far end clamps to contentWidth - viewportWidth"
  );
  assert.equal(
    computeRowOffset({
      itemLeft: 2500,
      itemWidth: 352,
      viewportWidth: 1000,
      contentWidth: 4000,
      padding: 100,
      align: "end"
    }),
    1952,
    "end alignment parks the item's right edge on the far padding"
  );
  assert.equal(
    computeRowOffset({
      itemLeft: Number.NaN,
      itemWidth: -10,
      viewportWidth: 0,
      contentWidth: -5,
      padding: -1
    }),
    0,
    "degenerate input degrades to 0 instead of producing NaN"
  );
  assert.equal(
    computeRowOffset({
      itemLeft: 500,
      itemWidth: 352,
      viewportWidth: 1000,
      contentWidth: 800,
      padding: 100
    }),
    0,
    "a track that cannot scroll never reports a negative offset"
  );
});

test("control: a tween nobody corrects finishes where it was aimed", () => {
  const { screen, track, runFrame, drain } = setup();

  // The row is on its way from card 0 to card 5 (aligned 2000) and sits on
  // card 4's destination (1600) when the user reverses one card to the left.
  track.scrollLeft = 1600;
  screen.animateSpringScroll(track, "x", 2000);
  runFrame(0);
  assert.equal(screen.isScrollAnimationActive(track, "x"), true);

  // Without a corrective frame the row keeps flying to the old destination —
  // this is the "vuelve hacia la derecha y no termina de acomodarse" of Fase 15.
  drain();

  assert.equal(track.scrollLeft, 2000, "an uncorrected tween ends at its own destination");
});

test("a reversed move cancels the tween that would drag the row back to the right", () => {
  const { screen, track, cards, runFrame, drain } = setup();

  track.scrollLeft = 1600;
  screen.ensureTrackHorizontalVisibility(cards[5], "right");
  runFrame(0);
  assert.equal(
    screen.isScrollAnimationActive(track, "x"),
    true,
    "the tween toward card 5 is running"
  );

  screen.ensureTrackHorizontalVisibility(cards[4], "left");
  runFrame(0);
  drain();

  assert.equal(track.scrollLeft, 1600, "the row stays on the card that has focus");
  assert.equal(screen.isScrollAnimationActive(track, "x"), false, "no tween is left flying");
});

test("settleRowScroll re-derives the destination and drops the interrupted tween", () => {
  const { screen, track, cards, runFrame } = setup();

  track.scrollLeft = 1600;
  screen.animateSpringScroll(track, "x", 2000);
  runFrame(0);
  assert.equal(screen.isScrollAnimationActive(track, "x"), true);

  const generation = getRowScrollGeneration(track);
  assert.equal(screen.settleRowScroll(cards[4]), true);
  assert.equal(track.scrollLeft, 1600, "the row lands on the focused card's offset");
  assert.equal(getRowScrollGeneration(track), generation + 1, "the settle bumps the generation");

  runFrame(34);
  runFrame(34);
  assert.equal(
    track.scrollLeft,
    1600,
    "the interrupted tween never writes its old destination back"
  );
  assert.equal(screen.isScrollAnimationActive(track, "x"), false);
});

test("from the first card the settled offset is 0 before the menu opens", () => {
  const { screen, track, cards } = setup();

  track.scrollLeft = 820;
  assert.equal(screen.settleRowScroll(cards[0]), true);
  assert.equal(track.scrollLeft, 0, "leaving to the menu from the first item parks the row at 0");
});

test("a settle invalidates the frame queued by an earlier move", () => {
  const { screen, track, cards, runFrame, drain } = setup();

  track.scrollLeft = 400;
  screen.ensureTrackHorizontalVisibility(cards[5], "right");
  screen.settleRowScroll(cards[1]);
  runFrame(0);
  drain();

  assert.equal(
    track.scrollLeft,
    400,
    "the superseded frame must not start a tween toward the old destination"
  );
  assert.equal(screen.isScrollAnimationActive(track, "x"), false);
});

test("the post-animation settle waits for the tween and then snaps the last pixel", () => {
  const { screen, track, cards, runFrame, drain } = setup();

  track.scrollLeft = 1600;
  screen.animateSpringScroll(track, "x", 2000);
  assert.equal(screen.scheduleRowScrollSettle(cards[4]), true);

  // Sync 1.5.2: el spring de upstream escribe solo enteros, así que un frame
  // de 0 ms no mueve el scrollLeft (1600.04 redondea a 1600); con 16 ms la
  // fila avanza de verdad y la aserción sigue comprobando que el settle no ha
  // pisado el tween todavía. REVISAR en SYNC_RESOLUTION.md.
  runFrame(16);
  assert.ok(track.scrollLeft !== 1600, "the settle waits while the row is still moving");
  drain();

  assert.equal(
    track.scrollLeft,
    1600,
    "the settle re-derives the destination once the animation is done"
  );
});
