import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { ES5_WORKER_POLYFILLS } from "./es5WorkerPolyfills.js";

function legacyContext() {
  const context = vm.createContext({});
  vm.runInContext("var self = this;", context);
  vm.runInContext(ES5_WORKER_POLYFILLS, context);
  return context;
}

test("the polyfill rewrites the dotAll flag that Chromium 47 rejects", () => {
  const context = legacyContext();
  // Native RegExp construction with "s" would throw on Tizen 3.0.
  assert.equal(vm.runInContext("new RegExp('a.b', 's').test('a\\nb')", context), true);
  assert.equal(vm.runInContext("new RegExp('a.b', 's').test('axb')", context), true);
  assert.equal(vm.runInContext("new RegExp('a.b', 's').source", context), "a[\\s\\S]b");
  // The flag is removed from the final object, and other flags survive.
  assert.equal(vm.runInContext("new RegExp('a.b', 'is').flags", context), "i");
  assert.equal(vm.runInContext("new RegExp('a.b', 'is').test('A\\nB')", context), true);
});

test("the polyfill does not touch escaped dots or character classes", () => {
  const context = legacyContext();
  assert.equal(vm.runInContext("new RegExp('a\\\\.b', 's').test('a.b')", context), true);
  assert.equal(vm.runInContext("new RegExp('a\\\\.b', 's').test('axb')", context), false);
  assert.equal(vm.runInContext("new RegExp('[.]', 's').test('.')", context), true);
  assert.equal(vm.runInContext("new RegExp('[.]', 's').test('x')", context), false);
});

test("plain, non-dotAll regular expressions keep native behaviour", () => {
  const context = legacyContext();
  assert.equal(vm.runInContext("new RegExp('a.b').test('a\\nb')", context), false);
  assert.equal(vm.runInContext("new RegExp('a.b').test('axb')", context), true);
});

test("the ES2017+ built-ins used by the legacy bundle exist", () => {
  const context = legacyContext();
  assert.equal(vm.runInContext("typeof Object.getOwnPropertyDescriptors", context), "function");
  assert.equal(vm.runInContext("typeof Object.entries", context), "function");
  assert.equal(vm.runInContext("typeof Object.fromEntries", context), "function");
  assert.equal(vm.runInContext("typeof Object.hasOwn", context), "function");
  assert.equal(vm.runInContext("[1, [2, [3]]].flat(2).join(',')", context), "1,2,3");
  assert.equal(vm.runInContext("String(5).padStart(3, '0')", context), "005");
  assert.equal(
    vm.runInContext("'  x  '.trimStart() + '|' + '  x  '.trimEnd()", context),
    "x  |  x"
  );
});

test("URLSearchParams and string helpers are available to providers", () => {
  const context = legacyContext();
  assert.equal(
    vm.runInContext("new URLSearchParams('a=1&b=two+words').get('b')", context),
    "two words"
  );
  assert.equal(vm.runInContext("new URLSearchParams({ a: 1 }).toString()", context), "a=1");
  assert.equal(vm.runInContext("'a1b2'.replaceAll(/[0-9]/g, '#')", context), "a#b#");
  assert.equal(vm.runInContext("'abc'.at(-1)", context), "c");
  assert.equal(vm.runInContext("JSON.stringify([...'a1'.matchAll(/\\d/g)].length)", context), "1");
  return Promise.resolve(
    vm.runInContext(
      "Promise.allSettled([Promise.resolve(1), Promise.reject(new Error('x'))]).then(r => r.length)",
      context
    )
  ).then((length) => assert.equal(length, 2));
});
