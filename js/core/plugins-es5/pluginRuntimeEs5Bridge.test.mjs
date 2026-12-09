import assert from "node:assert/strict";
import test from "node:test";
import {
  ES5_BRIDGE_TIMEOUT_MS,
  normalizeEs5FetchRequest,
  parseEs5ResponseHeaders,
  performEs5XhrFetch
} from "./pluginRuntimeEs5Bridge.js";

test("request normalization keeps method, headers, body and clamps the timeout", () => {
  const request = normalizeEs5FetchRequest({
    url: " https://example.com/api ",
    method: "post",
    headers: { Accept: "application/json", "X-Count": 3, Empty: null },
    body: { raw: true },
    timeoutMs: 999999
  });
  assert.equal(request.url, "https://example.com/api");
  assert.equal(request.method, "POST");
  assert.deepEqual(request.headers, { Accept: "application/json", "X-Count": "3" });
  assert.equal(request.body, "[object Object]");
  assert.equal(request.timeoutMs, 120000);

  assert.equal(normalizeEs5FetchRequest({}).timeoutMs, ES5_BRIDGE_TIMEOUT_MS);
  assert.equal(normalizeEs5FetchRequest({ timeoutMs: 10 }).timeoutMs, 1000);
  assert.equal(normalizeEs5FetchRequest({ body: null }).body, null);
});

test("response headers are parsed into a case-insensitive lookup shape", () => {
  assert.deepEqual(
    parseEs5ResponseHeaders("Content-Type: application/json\r\nSet-Cookie: a=1\nSet-Cookie: b=2"),
    { "content-type": "application/json", "set-cookie": "a=1, b=2" }
  );
  assert.deepEqual(parseEs5ResponseHeaders(""), {});
});

class FakeXhr {
  constructor({ status = 200, statusText = "OK", body = "", fail = "" } = {}) {
    this.status = status;
    this.statusText = statusText;
    this.responseText = body;
    this.responseURL = "";
    this.headers = "";
    this.fail = fail;
    this.sent = null;
    this.aborted = false;
    FakeXhr.last = this;
  }
  open(method, url) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name, value) {
    this.requestHeaders = { ...(this.requestHeaders || {}), [name]: value };
  }
  getAllResponseHeaders() {
    return this.headers;
  }
  abort() {
    this.aborted = true;
  }
  send(body) {
    this.sent = body;
    if (this.fail === "error") {
      this.onerror();
      return;
    }
    if (this.fail === "timeout") {
      this.ontimeout();
      return;
    }
    this.onload();
  }
}

test("the bridge performs the request and resolves with the body", async () => {
  const response = await performEs5XhrFetch(
    { url: "https://example.com/api", method: "POST", headers: { "X-Test": "1" }, body: "payload" },
    { XHRClass: FakeXhr }
  );
  const xhr = FakeXhr.last;
  assert.equal(xhr.method, "POST");
  assert.equal(xhr.url, "https://example.com/api");
  assert.deepEqual(xhr.requestHeaders, { "X-Test": "1" });
  assert.equal(xhr.sent, "payload");
  assert.equal(response.ok, true);
  assert.equal(response.status, 200);
});

test("the bridge rejects unsupported URLs and network errors", async () => {
  await assert.rejects(
    () => performEs5XhrFetch({ url: "file:///etc/passwd" }, { XHRClass: FakeXhr }),
    /http\(s\)/
  );
  await assert.rejects(
    () =>
      performEs5XhrFetch(
        { url: "https://example.com" },
        {
          XHRClass: class extends FakeXhr {
            constructor() {
              super({ fail: "error" });
            }
          }
        }
      ),
    /Network request failed/
  );
  await assert.rejects(
    () =>
      performEs5XhrFetch(
        { url: "https://example.com" },
        {
          XHRClass: class extends FakeXhr {
            constructor() {
              super({ fail: "timeout" });
            }
          }
        }
      ),
    /timed out/
  );
});
