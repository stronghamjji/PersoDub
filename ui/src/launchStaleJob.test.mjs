// A launch whose stored last job is gone (deleted, or the server no longer
// has it), run in the page itself: ui/src/app.mjs on the stand-in browser of
// ui/testlib/stubDom.mjs. The page opens on a new dubbing, not Home, and
// Home is still one press of the Home button away.
//
// One page per process: app.mjs runs once, at the import below.
//
// Run with: node --test ui/src/launchStaleJob.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { installStubDom } from "../testlib/stubDom.mjs";

const page = installStubDom(readFileSync(new URL("../../static/index.html", import.meta.url), "utf8"));
// sessionStorage that throws (blocked): the page counts it as a first open.
globalThis.sessionStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
const asked = [];
globalThis.fetch = async (url) => {
  asked.push(String(url));
  if (String(url) === "/api/dub/jobs/gone") return new Response("{}", { status: 404 });
  return new Promise(() => {});   // the rest of the server has not answered yet
};
localStorage.setItem("persodub.layout.lastJobId", "gone");
await import("./app.mjs");
await sleep(300);
const $ = (id) => document.getElementById(id);

// A launch always opens a new dubbing: the stored job is not looked for.
test("a stored last job that no longer exists opens a new dubbing, without asking for it", () => {
  assert.ok(!asked.includes("/api/dub/jobs/gone"), "the stored job is not looked for");
  assert.equal(document.body.dataset.screen, "done");
  assert.equal(document.body.dataset.jobId, undefined, "no job is open");
});

test("pressing Home afterwards shows Home", async () => {
  $("homeBtn").click();
  await sleep(50);
  assert.equal(document.body.dataset.screen, "home");
});

test.after(() => { delete globalThis.sessionStorage; page.restore(); });
