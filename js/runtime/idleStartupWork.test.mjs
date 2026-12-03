import assert from "node:assert/strict";
import test from "node:test";

import { runAfterIdleDelay } from "./idleStartupWork.js";

// V4: the deferral primitive behind "first Home paint + ~3 s". The timers
// are injected so the suite drives the cadence without waiting on real
// clocks, the way the Home resilience tests do.

function fakeTimers() {
  const scheduled = [];
  const cancelled = [];
  return {
    scheduled,
    cancelled,
    setTimeoutFn(fn, ms) {
      scheduled.push({ fn, ms });
      return scheduled.length;
    },
    clearTimeoutFn(id) {
      cancelled.push(id);
    }
  };
}

test("without requestIdleCallback the task runs when the delay timer fires", () => {
  const timers = fakeTimers();
  let ran = 0;
  runAfterIdleDelay(() => (ran += 1), {
    delayMs: 1234,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    requestIdleCallbackFn: null
  });
  assert.equal(ran, 0, "nothing runs before the delay elapses");
  assert.equal(timers.scheduled.length, 1);
  assert.equal(timers.scheduled[0].ms, 1234);
  timers.scheduled[0].fn();
  assert.equal(ran, 1);
});

test("with requestIdleCallback the task waits for the idle callback", () => {
  const timers = fakeTimers();
  const idleCalls = [];
  let ran = 0;
  runAfterIdleDelay(() => (ran += 1), {
    delayMs: 10,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    requestIdleCallbackFn(fn, options) {
      idleCalls.push({ fn, options });
      return 7;
    }
  });
  timers.scheduled[0].fn();
  assert.equal(ran, 0, "the delay firing only hands the task to the idle callback");
  assert.equal(idleCalls.length, 1);
  assert.deepEqual(idleCalls[0].options, { timeout: 2000 });
  idleCalls[0].fn();
  assert.equal(ran, 1);
});

test("cancelling before the delay fires keeps the task from running", () => {
  const timers = fakeTimers();
  let ran = 0;
  const cancel = runAfterIdleDelay(() => (ran += 1), {
    delayMs: 50,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    requestIdleCallbackFn: null
  });
  cancel();
  assert.deepEqual(timers.cancelled, [1], "the pending timer is cleared");
  timers.scheduled[0].fn();
  assert.equal(ran, 0, "a cancelled task never runs");
});

test("cancelling after the delay but before the idle callback still drops the task", () => {
  const timers = fakeTimers();
  const cancelledIdle = [];
  let ran = 0;
  const cancel = runAfterIdleDelay(() => (ran += 1), {
    delayMs: 10,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    requestIdleCallbackFn(fn) {
      return fn;
    },
    cancelIdleCallbackFn(id) {
      cancelledIdle.push(id);
    }
  });
  timers.scheduled[0].fn();
  cancel();
  assert.equal(cancelledIdle.length, 1, "the scheduled idle callback is released");
  assert.equal(ran, 0);
});

test("a non-function task schedules nothing", () => {
  const timers = fakeTimers();
  const cancel = runAfterIdleDelay(null, {
    delayMs: 10,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn
  });
  assert.equal(timers.scheduled.length, 0);
  assert.equal(typeof cancel, "function");
  cancel();
});

test("a throwing task is reported instead of propagated", () => {
  const timers = fakeTimers();
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    runAfterIdleDelay(
      () => {
        throw new Error("boom");
      },
      {
        delayMs: 1,
        setTimeoutFn: timers.setTimeoutFn,
        clearTimeoutFn: timers.clearTimeoutFn,
        requestIdleCallbackFn: null
      }
    );
    assert.doesNotThrow(() => timers.scheduled[0].fn());
    assert.ok(warnings.some((line) => line.includes("boom")));
  } finally {
    console.warn = originalWarn;
  }
});
