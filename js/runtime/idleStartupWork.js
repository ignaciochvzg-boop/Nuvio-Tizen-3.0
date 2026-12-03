// V4: non-critical startup work scheduled past the first Home paint. The
// engine's idle callback (requestIdleCallback) runs the task when the main
// thread has room; Chromium 56 on Tizen 3 has no such API, so the plain
// timer is the fallback - the same pairing loadStreamingLibs already uses.
// Returns a cancel function; a task that throws is reported, never thrown.

export function runAfterIdleDelay(
  work,
  {
    delayMs = 3000,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    requestIdleCallbackFn = typeof globalThis.requestIdleCallback === "function"
      ? globalThis.requestIdleCallback.bind(globalThis)
      : null,
    cancelIdleCallbackFn = typeof globalThis.cancelIdleCallback === "function"
      ? globalThis.cancelIdleCallback.bind(globalThis)
      : null
  } = {}
) {
  if (typeof work !== "function") {
    return () => {};
  }
  let done = false;
  let timerId = null;
  let idleId = null;
  const run = () => {
    if (done) {
      return;
    }
    done = true;
    try {
      work();
    } catch (error) {
      console.warn("Deferred startup task failed", error);
    }
  };
  const startIdle = () => {
    timerId = null;
    if (done) {
      return;
    }
    if (requestIdleCallbackFn) {
      idleId = requestIdleCallbackFn(run, { timeout: 2000 });
      return;
    }
    run();
  };
  timerId = setTimeoutFn(startIdle, Math.max(0, Number(delayMs) || 0));
  return () => {
    done = true;
    if (timerId != null) {
      clearTimeoutFn(timerId);
      timerId = null;
    }
    if (idleId != null && cancelIdleCallbackFn) {
      cancelIdleCallbackFn(idleId);
      idleId = null;
    }
  };
}
