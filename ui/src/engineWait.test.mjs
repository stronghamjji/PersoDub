// A start pressed while the app's own engines are still coming up waits for
// them and goes on, rather than being refused (owner, 2026-11-26: the window
// opens before the engines, and "press again in a minute" is not an answer).
import { test } from "node:test";
import assert from "node:assert/strict";
import { waitWhileStarting } from "./engineWait.mjs";

const engines = (...states) => {
  let i = 0;
  return async () => {
    const [voice, translation] = states[Math.min(i++, states.length - 1)];
    return { local_engines: { voice: { state: voice }, translation: { state: translation } } };
  };
};
const noSleep = async () => {};

test("nothing starting: no wait, the refusal stands", async () => {
  let waited = 0;
  const r = await waitWhileStarting({ fetchEngines: engines(["running", "not_installed"]), sleep: noSleep, onWait: () => waited++ });
  assert.deepEqual([r.waited, waited], [false, 0]);
});

test("an engine still starting is waited for, told once, and the start goes on when it is up", async () => {
  let told = 0;
  const r = await waitWhileStarting({
    fetchEngines: engines(["starting", "running"], ["starting", "starting"], ["running", "running"]),
    sleep: noSleep, onWait: () => told++,
  });
  assert.deepEqual([r.waited, r.up, told], [true, true, 1]);
});

test("an engine that fails while waited for ends the wait, so the refusal can say why", async () => {
  const r = await waitWhileStarting({ fetchEngines: engines(["starting", "running"], ["failed", "running"]), sleep: noSleep });
  assert.deepEqual([r.waited, r.up], [true, false]);
});

test("a wait past its limit gives up rather than spinning for ever", async () => {
  let now = 0;
  const r = await waitWhileStarting({ fetchEngines: engines(["starting", "running"]), sleep: async (ms) => { now += ms; },
                                      clock: () => now, limitMs: 10000 });
  assert.deepEqual([r.waited, r.up], [true, false]);
  assert.ok(now >= 10000 && now < 12000, String(now));
});

test("a list that cannot be read counts as nothing starting", async () => {
  const r = await waitWhileStarting({ fetchEngines: async () => { throw new TypeError("fetch failed"); }, sleep: noSleep });
  assert.equal(r.waited, false);
});
