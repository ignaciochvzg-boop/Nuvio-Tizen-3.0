import assert from "node:assert/strict";
import test from "node:test";
import { createEs5Runtime } from "./pluginRuntimeEs5.js";

function fakeWorker(behavior) {
  const worker = {
    terminated: false,
    onmessage: null,
    onerror: null,
    postMessage(message) {
      behavior(message, worker);
    },
    terminate() {
      worker.terminated = true;
    }
  };
  return worker;
}

function provider(id, extra = {}) {
  return {
    id,
    name: id,
    codeUrl: `https://example.com/${id}.js`,
    repositoryId: "repo",
    repositoryName: "Repo",
    ...extra
  };
}

const args = { tmdbId: "550", mediaType: "movie", season: null, episode: null };

test("a failing provider never stops the remaining providers", async () => {
  const behaviors = {
    "repo:ok": (message, worker) => {
      if (message.type === "run") {
        worker.onmessage({ data: { type: "done", results: [{ name: "ok", url: "https://v/1" }] } });
      }
    },
    "repo:broken": (message) => {
      if (message.type === "run") {
        throw new Error("provider blew up");
      }
    },
    "repo:reported": (message, worker) => {
      if (message.type === "run") {
        worker.onmessage({ data: { type: "error", error: "reported failure" } });
      }
    }
  };

  const warnings = [];
  // The worker factory is called in dispatch order, so a queue maps each new
  // worker to the provider that is about to run.
  const providers = [provider("repo:ok"), provider("repo:broken"), provider("repo:reported")];
  let next = 0;
  const runtime = createEs5Runtime({
    createWorker: () => {
      const id = providers[next++].id;
      return fakeWorker((message, worker) => behaviors[id](message, worker));
    },
    fetchProviderCode: async () => "module.exports = {};",
    mapResult: (result, owner) => ({ ...result, sourceId: owner.id }),
    logger: { warn: (line) => warnings.push(line) }
  });

  const groups = await runtime.getStreams({ providers, args });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].sourceId, "repo:ok");
  assert.deepEqual(groups[0].streams, [{ name: "ok", url: "https://v/1", sourceId: "repo:ok" }]);
  assert.equal(warnings.length, 2);
  assert.ok(warnings.some((line) => line.includes("provider blew up")));
  assert.ok(warnings.some((line) => line.includes("reported failure")));
});

test("network calls from the worker go through the XHR bridge", async () => {
  const originalXhr = globalThis.XMLHttpRequest;
  class FakeXhr {
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader() {}
    getAllResponseHeaders() {
      return "Content-Type: text/html";
    }
    abort() {}
    send() {
      this.status = 200;
      this.statusText = "OK";
      this.responseText = "<html>ok</html>";
      this.onload();
    }
  }
  globalThis.XMLHttpRequest = FakeXhr;
  try {
    const runtime = createEs5Runtime({
      createWorker: () =>
        fakeWorker((message, worker) => {
          if (message.type === "run") {
            worker.onmessage({
              data: {
                type: "fetch",
                fetchId: "f1",
                url: "https://example.com/page",
                options: { method: "GET" }
              }
            });
          } else if (message.type === "fetch-result") {
            assert.equal(message.ok, true);
            assert.equal(message.body, "<html>ok</html>");
            worker.onmessage({
              data: { type: "done", results: [{ name: "bridged", url: "https://v/2" }] }
            });
          }
        }),
      fetchProviderCode: async () => "module.exports = {};",
      mapResult: (result) => result
    });
    const groups = await runtime.getStreams({ providers: [provider("repo:fetch")], args });
    assert.equal(groups.length, 1);
    assert.equal(groups[0].streams[0].name, "bridged");
  } finally {
    if (originalXhr === undefined) delete globalThis.XMLHttpRequest;
    else globalThis.XMLHttpRequest = originalXhr;
  }
});

test("a hung provider is dropped after the configured timeout", async () => {
  const runtime = createEs5Runtime({
    createWorker: () => fakeWorker(() => {}),
    fetchProviderCode: async () => "module.exports = {};",
    timeoutMs: 1000,
    logger: { warn: () => {} }
  });
  const startedAt = Date.now();
  const groups = await runtime.getStreams({ providers: [provider("repo:hang")], args });
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(groups, []);
  assert.ok(elapsed >= 900, `expected a ~1s timeout, waited ${elapsed}ms`);
});

test("an aborted request returns no groups and does not execute providers", async () => {
  let created = 0;
  const runtime = createEs5Runtime({
    createWorker: () => {
      created += 1;
      return fakeWorker(() => {});
    },
    fetchProviderCode: async () => "module.exports = {};"
  });
  const controller = new AbortController();
  controller.abort();
  const groups = await runtime.getStreams({
    providers: [provider("repo:a"), provider("repo:b")],
    args,
    signal: controller.signal
  });
  assert.deepEqual(groups, []);
  assert.equal(created, 0);
});

test("provider code is cached between runs", async () => {
  let downloads = 0;
  const runtime = createEs5Runtime({
    createWorker: () =>
      fakeWorker((message, worker) => {
        if (message.type === "run") worker.onmessage({ data: { type: "done", results: [] } });
      }),
    fetchProviderCode: async () => {
      downloads += 1;
      return "module.exports = {};";
    }
  });
  const target = provider("repo:cache");
  await runtime.getStreams({ providers: [target], args });
  await runtime.getStreams({ providers: [target], args });
  assert.equal(downloads, 1);
  runtime.clearCodeCache();
  await runtime.getStreams({ providers: [target], args });
  assert.equal(downloads, 2);
});

test("a compile-phase SyntaxError is retried once with the transpiled source", async () => {
  const calls = [];
  let created = 0;
  const runtime = createEs5Runtime({
    createWorker: () => {
      created += 1;
      const first = created === 1;
      return fakeWorker((message, worker) => {
        if (message.type !== "run") return;
        if (first) {
          worker.onmessage({
            data: {
              type: "error",
              error: "Unexpected token '>'",
              errorName: "SyntaxError",
              phase: "compile"
            }
          });
        } else {
          assert.ok(message.code.includes("var getStreams"), "the retry must run transpiled code");
          worker.onmessage({
            data: { type: "done", results: [{ name: "ok", url: "https://v/1" }] }
          });
        }
      });
    },
    fetchProviderCode: async () => "const getStreams = async () => [];",
    transpileProvider: async (code, options) => {
      calls.push({ code, options });
      return { code: "var getStreams = function () { return []; };", fromCache: false };
    },
    mapResult: (result) => result,
    logger: { info: () => {}, warn: () => {} }
  });

  const groups = await runtime.getStreams({ providers: [provider("repo:modern")], args });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.id, "repo:modern");
  assert.equal(groups.length, 1);
  assert.equal(groups[0].streams[0].name, "ok");
  assert.equal(created, 2);
});

test("a runtime error is isolated without trying to transpile", async () => {
  let transpiled = 0;
  const runtime = createEs5Runtime({
    createWorker: () =>
      fakeWorker((message, worker) => {
        if (message.type === "run") {
          worker.onmessage({
            data: {
              type: "error",
              error: "getStreams is not a function",
              errorName: "TypeError",
              phase: "runtime"
            }
          });
        }
      }),
    fetchProviderCode: async () => "module.exports = {};",
    transpileProvider: async () => {
      transpiled += 1;
      return { code: "module.exports = {};", fromCache: false };
    },
    logger: { warn: () => {} }
  });

  const groups = await runtime.getStreams({ providers: [provider("repo:runtime")], args });
  assert.deepEqual(groups, []);
  assert.equal(transpiled, 0);
});

test("a provider that fails again after transpiling stays isolated", async () => {
  let created = 0;
  const runtime = createEs5Runtime({
    createWorker: () => {
      created += 1;
      return fakeWorker((message, worker) => {
        if (message.type !== "run") return;
        worker.onmessage({
          data: {
            type: "error",
            error: "still broken",
            errorName: "SyntaxError",
            phase: created === 1 ? "compile" : "runtime"
          }
        });
      });
    },
    fetchProviderCode: async () => "const broken = ;",
    transpileProvider: async () => ({ code: "var broken = ;", fromCache: false }),
    logger: { warn: () => {} }
  });
  const groups = await runtime.getStreams({ providers: [provider("repo:still-broken")], args });
  assert.deepEqual(groups, []);
});
