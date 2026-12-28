// Run with: node --test desktop/src/willQuit.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { willQuit } from "./willQuit.js";

// Electron's quit as it runs it (browser.cc Quit / NotifyAndShutdown): a quit
// made while will-quit is still being handed out, its promise callbacks
// included, is dropped; a will-quit not prevented shuts the app down.
function electron(sendLast) {
  let quitting = false;
  let sent = false;
  const s = { stops: 0, down: false };
  s.quit = () => {
    if (quitting || s.down) return;
    quitting = true;
    const e = { prevented: false, preventDefault() { this.prevented = true; } };
    willQuit(e, { lastSent: () => sent, sendLast: () => { sent = true; return sendLast(); },
                  quit: s.quit, stop: () => s.stops++ });
    setImmediate(() => { quitting = false; if (!e.prevented) s.down = true; });
  };
  return s;
}

// H12 (2026-11-29): with nothing to send, Cmd+Q left the app and its engines up.
test("the engines are stopped once at the quit, whether the last batch is sent or not", async () => {
  for (const [what, sendLast] of [
    ["nothing to send (recording off, a development run)", async () => {}],
    ["a batch on its way", () => wait(30)],
  ]) {
    const app = electron(sendLast);
    app.quit();
    await wait(80);
    assert.equal(app.stops, 1, what);
    assert.equal(app.down, true, what);
  }
});
