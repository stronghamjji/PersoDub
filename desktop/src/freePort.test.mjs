import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { BAD_PORTS, getFreePort } from "./freePort.js";

test("returned port is bindable", async () => {
  const port = await getFreePort();
  assert.ok(Number.isInteger(port) && port > 0);
  await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(port, "127.0.0.1", () => srv.close(resolve));
    srv.on("error", reject);
  });
});

// The backend's port used to be a fresh free one every launch, which made
// every launch a new browser origin: localStorage (the "Updated to" notice's
// seen-version, timeline state, pane sizes) came up empty each time. The
// shell now asks for last launch's port first and only falls back to a
// free one when something else holds it.
import { getPreferredPort } from "./freePort.js";

test("a free preferred port is returned as is", async () => {
  const preferred = await getFreePort();
  assert.equal(await getPreferredPort(preferred), preferred);
});

test("a busy preferred port yields a different, bindable port", async () => {
  const busy = await getFreePort();
  const holder = createServer();
  await new Promise((resolve) => holder.listen(busy, "127.0.0.1", resolve));
  try {
    const port = await getPreferredPort(busy);
    assert.notEqual(port, busy);
    await new Promise((resolve, reject) => {
      const srv = createServer();
      srv.listen(port, "127.0.0.1", () => srv.close(resolve));
      srv.on("error", reject);
    });
  } finally {
    await new Promise((resolve) => holder.close(resolve));
  }
});

test("no or nonsense preference just means a free port", async () => {
  for (const bad of [undefined, null, 0, -1, 80, "abc", 70000]) {
    const port = await getPreferredPort(bad);
    assert.ok(Number.isInteger(port) && port > 1024, `got ${port} for ${bad}`);
  }
});

test("a port a browser refuses is never the answer, given by the system or kept from the last launch", async () => {
  // A Windows PC whose dynamic range starts at 1024 gave 2049 and 6668 (2026-12-12): fetch says "bad port".
  const gave = { address: () => ({ port: 6000 }), listen: (_p, _h, done) => done(), close: (done) => done(), on() {} };
  const port = await getFreePort(() => gave);
  assert.equal(BAD_PORTS.has(port), false);
  assert.equal(BAD_PORTS.has(await getPreferredPort(6000)), false);
});
