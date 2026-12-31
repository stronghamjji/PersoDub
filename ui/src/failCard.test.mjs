// Start over on a dubbing that FAILED, run in the page itself: it opens the
// Before dubbing card with the same video, as on a stopped one
// (stoppedStartOver.test.mjs), and does not run it again as it was (owner, 2026-11-24).
//
// One page per process: app.mjs runs once, at the import below.
//
// Run with: node --test ui/src/failCard.test.mjs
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
    return json(200, { id: "j1", kind: "dub", status: "error", error: "The voice engine ran out of memory.", dub_mode: "local", language_code: "ko", logs: [] });
  }
  if (u === "/api/dub/jobs/j1/again") {
    return json(200, { download_id: "d1", title: "clip.mp4", duration_sec: 70, ranges: null });
  }
  return new Promise(() => {});   // the rest of the server has not answered yet
};
// A launch opens Home (owner, 2026-11-24), and the dub opens from there: from
// its row in Up next, the one row this stand-in browser can reach (it has no
// selector engine for the cards), the list saying it is still running.
const made = [];
const create = document.createElement.bind(document);
document.createElement = (tag) => { const el = create(tag); made.push(el); return el; };
await import("./app.mjs");
await sleep(300);
made.find((el) => el.className === "queue-row").click();
await sleep(300);
const $ = (id) => document.getElementById(id);

test("Start over on a failed dubbing opens the Before dubbing card with its video", async () => {
  assert.equal($("doneRetry").hidden, false);
  $("doneRetry").click();
  await sleep(200);
  assert.deepEqual(posted, ["/api/dub/jobs/j1/again"], "the video is held again; nothing is started");
  assert.equal($("doneRetryError").textContent, "");
  // The card is being filled with that video (the rest of this server never answers).
  assert.ok(asked.includes("/api/media/download/d1/waveform"), "the held video is the draft");
});

test.after(() => page.restore());
