import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { isModernTvProfile } from "../js/platform/tvPerformancePolicy.js";
import {
  getRowScrollGeneration,
  isCurrentRowScrollGeneration
} from "../js/ui/screens/home/homeRowScrollMath.js";

function setup({ platform = "browser", constrained = false, legacyTizen = false } = {}) {
  const frames = new Map();
  let nextFrame = 0;
  const getTvRuntimePerformanceProfile = () => ({
    platform,
    isPerformanceConstrained: constrained
  });
  const getRuntimeProfile = () => ({
    platform,
    isTvRuntime: true,
    isPerformanceConstrained: constrained
  });
  let now = 0;
  const context = vm.createContext({
    internals: {
      getTvRuntimePerformanceProfile,
      MODERN_HOME_CONSTANTS: {
        springScrollStiffness: 100,
        springScrollDampingRatio: 1,
        constrainedScrollDurationMs: 90
      }
    },
    // File 02/17 import these at module scope; the source is evaluated without
    // its imports, so the real helpers are handed in as globals instead.
    isModernTvProfile,
    getTvRuntimePerformanceProfile: getRuntimeProfile,
    getRowScrollGeneration,
    isCurrentRowScrollGeneration,
    document: {
      body: { classList: { contains: (name) => name === "legacy-tizen" && legacyTizen } }
    },
    performance: { now: () => now },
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
    ["homeScreenMethods-17-end-modern-vertical-fast-scroll.js", "createHomeScreenMethods17"]
  ]) {
    const source = readFileSync(new URL(`../js/ui/screens/home/${file}`, import.meta.url), "utf8")
      .replace(/^import[\s\S]*?;\r?\n/gm, "")
      .replace("export function", "function");
    Object.assign(screen, vm.runInContext(`${source}\n${factory}()`, context));
  }
  const stepFrame = (deltaMs = 16) => {
    now += deltaMs;
    const batch = Array.from(frames.entries());
    frames.clear();
    batch.forEach(([, fn]) => fn(now));
  };
  return { screen, frames, context, stepFrame };
}

for (const options of [
  { constrained: true },
  { platform: "tizen", constrained: true, legacyTizen: true }
]) {
  test(`Home immediate policy cancels both cameras and clamps both axes: ${JSON.stringify(options)}`, () => {
    const { screen, frames, context } = setup(options);
    const container = {
      scrollWidth: 500,
      clientWidth: 100,
      scrollHeight: 800,
      clientHeight: 200,
      scrollLeft: 20,
      scrollTop: 30
    };
    for (const method of ["animateScroll", "animateSpringScroll"]) {
      for (const [axis, property, target, expected] of [
        ["x", "scrollLeft", 999, 400],
        ["y", "scrollTop", -25, 0]
      ]) {
        const tween = context.requestAnimationFrame(() => {});
        const spring = context.requestAnimationFrame(() => {});
        const otherAxis = context.requestAnimationFrame(() => {});
        const otherKey = axis === "x" ? "y" : "x";
        screen.scrollAnimations = new WeakMap([
          [container, { [axis]: tween, [otherKey]: otherAxis }]
        ]);
        screen.springScrollAnimations = new WeakMap([[container, { [axis]: { raf: spring } }]]);
        screen[method](container, axis, target);
        assert.equal(container[property], expected);
        assert.equal(frames.has(tween), false);
        assert.equal(frames.has(spring), false);
        assert.equal(frames.has(otherAxis), true);
        frames.clear();
      }
    }
    screen.animateScroll(container, "x", 127.6, 200, { mode: "spring" });
    assert.equal(container.scrollLeft, 128);
    assert.equal(frames.size, 0);
    screen.layoutMode = "modern";
    screen.container = { querySelector: () => container };
    assert.equal(screen.startModernVerticalFastScroll(1), false);
    assert.equal(frames.size, 0);
  });

  test(`Home constrained modern and classic visibility paths snap immediately (fork policy; REVISAR): ${JSON.stringify(options)}`, () => {
    // REVISAR: upstream 1.9.3 expects a bounded tween on constrained TVs
    // (#2089/#2271); el fork conserva la política inmediata en ambos ejes, así
    // que el test upstream se adapta para comprobar el snap sin frames.
    const { screen, frames, stepFrame } = setup(options);
    const classList = { add() {}, remove() {}, contains: () => false };
    const viewport = {
      isConnected: true,
      classList,
      scrollWidth: 500,
      clientWidth: 100,
      scrollHeight: 800,
      clientHeight: 200,
      scrollLeft: 0,
      scrollTop: 0
    };
    const track = {
      isConnected: true,
      classList,
      scrollWidth: 500,
      clientWidth: 100,
      scrollHeight: 800,
      clientHeight: 200,
      scrollLeft: 0,
      scrollTop: 0
    };
    screen.layoutMode = "modern";
    const target = { isConnected: true };
    screen.getModernMainAlignedScrollTarget = () => ({ container: viewport, value: 120 });
    screen.ensureMainVerticalVisibility(target, "down");
    stepFrame(16);
    assert.equal(viewport.scrollTop, 120, "modern vertical snap is immediate");
    assert.equal(frames.size, 0, "modern vertical snap schedules no tween");

    screen.getModernTrackAlignedScrollTarget = () => ({ container: track, value: 240 });
    screen.ensureTrackHorizontalVisibility(target, "right", 0);
    stepFrame(16);
    assert.equal(track.scrollLeft, 240, "modern horizontal snap is immediate");
    assert.equal(frames.size, 0, "modern horizontal snap schedules no tween");

    screen.layoutMode = "classic";
    screen.getTrackViewportMetrics = () => ({
      visibleLeft: 0,
      visibleRight: 100,
      leftPadding: 0,
      safeRightPadding: 0
    });
    const classicTarget = {
      isConnected: true,
      offsetLeft: 300,
      offsetWidth: 50,
      closest: (selector) => (selector === ".home-track, .home-grid-track" ? track : null)
    };
    track.scrollLeft = 0;
    screen.ensureTrackHorizontalVisibility(classicTarget, "right", 0);
    assert.equal(track.scrollLeft, 250, "classic horizontal snap is immediate");
    assert.equal(frames.size, 0, "classic horizontal snap schedules no tween");
    stepFrame(16);
    assert.equal(track.scrollLeft, 250);
  });
}

for (const options of [
  { platform: "webos" },
  { platform: "tizen" },
  // Every Samsung set carries legacy-tizen as a layout fallback; only the
  // constrained runtime profile may snap the camera.
  { platform: "tizen", legacyTizen: true },
  { platform: "browser" }
]) {
  test(`Home retains animated scrolling and held navigation on normal ${JSON.stringify(options)}`, () => {
    const { screen, frames, stepFrame } = setup(options);
    const container = {
      classList: { add() {}, remove() {}, contains: () => false },
      scrollWidth: 500,
      clientWidth: 100,
      scrollHeight: 800,
      clientHeight: 200,
      scrollLeft: 0,
      scrollTop: 0
    };
    assert.equal(Boolean(screen.shouldUseImmediateFocusScroll()), false);
    for (const method of ["animateScroll", "animateSpringScroll"]) {
      screen[method](container, "x", 200);
      assert.equal(container.scrollLeft, 0);
      assert.equal(frames.size, 1);
      screen.cancelScrollAnimation(container, "x");
      assert.equal(frames.size, 0);
    }
    screen.layoutMode = "modern";
    screen.getModernTrackAlignedScrollTarget = () => ({ container, value: 200 });
    screen.ensureTrackHorizontalVisibility({ isConnected: true }, "right", 0);
    stepFrame(16);
    assert.ok(
      container.scrollLeft > 0 && container.scrollLeft < 200,
      "modern horizontal focus move must start sliding in the frame that paints the new focus"
    );
    for (let frame = 0; frame < 40; frame += 1) {
      stepFrame(16);
    }
    assert.equal(container.scrollLeft, 200);
    assert.equal(frames.size, 0);
    Object.assign(screen, {
      layoutMode: "modern",
      container: { querySelector: () => container },
      cancelModernCameraFollow() {},
      endModernVerticalFastScroll() {},
      armModernVerticalFastScrollEndTimer() {}
    });
    assert.equal(screen.startModernVerticalFastScroll(1), true);
    assert.equal(frames.size, 1);
    assert.equal(screen.modernVerticalFastScrollState.direction, 1);
  });
}
