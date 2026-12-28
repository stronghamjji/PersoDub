// A launch always opens the work screen on a new dubbing,
// even with a stored last job that still exists: that one opens again from its
// card on Home. One page per process.
//
// Run with: node --test ui/src/launchFirstJob.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { installStubDom } from "../testlib/stubDom.mjs";

const page = installStubDom(readFileSync(new URL("../../static/index.html", import.meta.url), "utf8"));
const kept = new Map();
globalThis.sessionStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) };
globalThis.fetch = async (url) => (String(url) === "/api/dub/jobs/j1"
  ? new Response(JSON.stringify({ id: "j1", kind: "dub", status: "error", dub_mode: "local", error: "It stopped.", logs: [] }),
    { status: 200, headers: { "Content-Type": "application/json" } })
  : new Promise(() => {}));
localStorage.setItem("persodub.layout.lastJobId", "j1");
await import("./app.mjs");
await sleep(300);

test("a stored job that exists still opens a new dubbing on the first open", () => {
  assert.equal(document.body.dataset.screen, "done");
  assert.equal(document.body.dataset.jobId, undefined);
});

test.after(() => { delete globalThis.sessionStorage; page.restore(); });
