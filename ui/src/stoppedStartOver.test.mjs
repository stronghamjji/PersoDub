// Start over on a dubbing the person stopped, run in the page itself
// (ui/src/app.mjs on the stand-in browser of ui/testlib/stubDom.mjs): it
// opens the Before dubbing card with the same video, where the model can be
// changed, and does not run the same dubbing again (owner, 2026-11-19).
//
// One page per process: app.mjs runs once, at the import below.
//
// Run with: node --test ui/src/stoppedStartOver.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { installStubDom } from "../testlib/stubDom.mjs";

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json" } });

const page = installStubDom(readFileSync(new URL("../../static/index.html", import.meta.url), "utf8"));
const posted = [], asked = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  (opts.method === "POST" ? posted : asked).push(u);
  if (u === "/api/dub/jobs") return json(200, { jobs: [{ id: "j1", kind: "dub", status: "running", title: "j1" }] });
  if (u === "/api/dub/jobs/j1") {
    return json(200, { id: "j1", kind: "dub", status: "cancelled", dub_mode: "local", language_code: "ko", logs: [] });
  }
  if (u === "/api/dub/jobs/j1/again") {
    return json(200, { download_id: "d1", title: "clip.mp4", duration_sec: 70, ranges: null });
  }
  return new Promise(() => {});   // the rest of the server has not answered yet
};
// The page opens on the dub it was left on: this one.
localStorage.setItem("persodub.layout.lastJobId", "j1");
// A launch opens Home (owner, 2026-11-24), and the dub opens from there, by
// its row in Up next (ui/src/failCard.test.mjs has the why).
const made = [];
const create = document.createElement.bind(document);
document.createElement = (tag) => { const el = create(tag); made.push(el); return el; };
await import("./app.mjs");
await sleep(300);
made.find((el) => el.className === "queue-row").click();
await sleep(300);
const $ = (id) => document.getElementById(id);

test("Start over on a stopped dubbing opens the Before dubbing card with its video", async () => {
  assert.equal($("doneFailWhy").textContent, "This dubbing was stopped.");
  assert.equal($("doneRetry").hidden, false);
  $("doneRetry").click();
  await sleep(200);
  assert.deepEqual(posted, ["/api/dub/jobs/j1/again"], "the video is held again; nothing is started");
  assert.equal($("doneRetryError").textContent, "");
  // The card is being filled with that video (the rest of this server never answers).
  assert.ok(asked.includes("/api/media/download/d1/waveform"), "the held video is the draft");
});

test.after(() => page.restore());
