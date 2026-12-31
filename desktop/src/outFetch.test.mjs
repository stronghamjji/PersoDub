// Run with: node --test desktop/src/outFetch.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { makeOutFetch } from "./outFetch.js";

const failing = (message) => async () => { throw new Error(message); };

test("the system's network answers and the plain fetch is never asked", async () => {
  const asked = [];
  const out = makeOutFetch(async (url, init) => { asked.push(["system", url, init]); return "answer"; }, async () => { asked.push(["plain"]); });
  assert.equal(await out("https://x.example/", { method: "POST" }), "answer");
  assert.deepEqual(asked, [["system", "https://x.example/", { method: "POST" }]]);
});

test("a try that cannot have reached anyone goes again by the plain fetch, with the same request", async () => {
  for (const message of ["net::ERR_NAME_NOT_RESOLVED", "net::ERR_PROXY_CONNECTION_FAILED", "net::ERR_TUNNEL_CONNECTION_FAILED",
    "net::ERR_CERT_AUTHORITY_INVALID", "net::ERR_SSL_PROTOCOL_ERROR", "net::ERR_INTERNET_DISCONNECTED", "net::ERR_CONNECTION_REFUSED",
    "net.fetch() can only be used after app is ready"]) {
    const asked = [];
    const out = makeOutFetch(failing(message), async (url, init) => { asked.push([url, init]); return "plain answer"; });
    assert.equal(await out("https://x.example/", { body: "b" }), "plain answer", message);
    assert.deepEqual(asked, [["https://x.example/", { body: "b" }]], message);
  }
});

test("a try that may have arrived is not sent a second time", async () => {
  for (const message of ["net::ERR_CONNECTION_RESET", "net::ERR_EMPTY_RESPONSE", "net::ERR_NETWORK_CHANGED", "net::ERR_TIMED_OUT",
    "The operation was aborted due to timeout"]) {
    let plain = 0;
    const out = makeOutFetch(failing(message), async () => { plain += 1; return "second"; });
    await assert.rejects(out("https://x.example/", {}), new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), message);
    assert.equal(plain, 0, message);
  }
});

test("when both fail the first error is the one thrown, and one that is no Error is thrown as it is", async () => {
  const out = makeOutFetch(failing("net::ERR_PROXY_CONNECTION_FAILED"), failing("fetch failed"));
  await assert.rejects(out("https://x.example/", {}), /ERR_PROXY_CONNECTION_FAILED/);
  await assert.rejects(makeOutFetch(async () => { throw undefined; }, async () => "never")("https://x.example/", {}), (e) => e === undefined);
});
