// Resume on a dubbing that failed because the voice engine died, run in the
// page itself (ui/src/app.mjs on the stand-in browser of ui/testlib/stubDom.mjs):
// one press starts the engine again and carries on, as Start dubbing does,
// instead of telling the person to quit and reopen (checklist H52; refused
// once on Windows, 2026-11-07 and 2026-11-28).
//
// One page per process: app.mjs runs once, at the import below.
//
// Run with: node --test ui/src/resumeStartsEngine.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { installStubDom } from "../testlib/stubDom.mjs";

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json" } });

const page = installStubDom(readFileSync(new URL("../../static/index.html", import.meta.url), "utf8"));
const posted = [], started = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (opts.method === "POST") posted.push(u);
  if (u === "/api/dub/jobs") return json(200, { jobs: [{ id: "j1", kind: "dub", status: "running", title: "j1" }] });
  if (u === "/api/dub/jobs/j1") {
    return json(200, { id: "j1", kind: "dub", status: "error", error: "The voice engine is not responding.", dub_mode: "local", language_code: "ko", logs: [] });
  }
  if (u === "/api/dub/jobs/j1/resume") {
    // Refused until the engine is started again.
    return started.length ? json(200, { job_id: "j1", status: "queued" })
      : json(422, { detail: "The voice engine is not running. Quit and reopen PersoDub." });
  }
  return new Promise(() => {});   // the rest of the server has not answered yet
};
// The dub opens from its row in Up next (ui/src/failCard.test.mjs has the why).
const made = [];
const create = document.createElement.bind(document);
document.createElement = (tag) => { const el = create(tag); made.push(el); return el; };
await import("./app.mjs");
await sleep(300);
made.find((el) => el.className === "queue-row").click();
await sleep(300);
const $ = (id) => document.getElementById(id);

test("one press of Resume starts a voice engine that died and carries on", async () => {
  window.persodubShell = { installPack: async (pack) => { started.push(pack); return { ok: true }; } };
  assert.equal($("doneResume").hidden, false);
  $("doneResume").click();
  await sleep(200);
  assert.deepEqual(started, ["engine"], "the engine is started again, once");
  assert.deepEqual(posted.filter((u) => u.endsWith("/resume")).length, 2, "refused, then carried on");
  assert.equal($("doneRetryError").textContent, "");
});

test.after(() => page.restore());
