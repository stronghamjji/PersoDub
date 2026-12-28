// The page starting itself again with a job open (sessionStorage names it):
// the job is on screen again, not the new dubbing a launch opens. One page
// per process.
//
// Run with: node --test ui/src/launchReloadJob.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { installStubDom } from "../testlib/stubDom.mjs";

const page = installStubDom(readFileSync(new URL("../../static/index.html", import.meta.url), "utf8"));
const kept = new Map([["persodub.session.comeBack", "j1"]]);
globalThis.sessionStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) };
globalThis.fetch = async (url) => (String(url) === "/api/dub/jobs/j1"
  ? new Response(JSON.stringify({ id: "j1", kind: "dub", status: "error", dub_mode: "local", error: "It stopped.", logs: [] }),
    { status: 200, headers: { "Content-Type": "application/json" } })
  : new Promise(() => {}));
await import("./app.mjs");
await sleep(300);

test("the job that was open is on screen again", () => {
  assert.equal(document.body.dataset.jobId, "j1");
  assert.notEqual(document.body.dataset.screen, "home");
});

test("where it was is read once: the next start is a launch again", () => {
  assert.equal(kept.get("persodub.session.comeBack"), "");
});

test.after(() => { delete globalThis.sessionStorage; page.restore(); });
