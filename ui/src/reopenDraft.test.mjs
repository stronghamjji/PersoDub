// The top bar's way back on Home after a DRAFT was left (checklist B86,
// 2026-12-20), run in the page itself: ui/src/app.mjs on the stand-in browser
// of ui/testlib/stubDom.mjs. It named only a job: a draft opened and left for
// Home left the arrow on the job before it, or put away.
//
// One page per process: app.mjs runs once, at the import below.
//
// Run with: node --test ui/src/reopenDraft.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { installStubDom } from "../testlib/stubDom.mjs";
import { getDraft } from "./draft.mjs";

const page = installStubDom(readFileSync(new URL("../../static/index.html", import.meta.url), "utf8"));
const LINK = "https://example.com/street";
const answer = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const asked = [];
// The server, as far as a link brought in from Home goes: fetched, and held again when its draft is reopened.
globalThis.fetch = async (url, init = {}) => {
  const what = `${init.method || "GET"} ${url}`;
  asked.push(what);
  if (what === "POST /api/source/probe") return answer({ title: "street.mp4", duration_sec: 24 });
  if (what === "POST /api/downloads") return answer({ id: "abcdef12" });
  if (what === "GET /api/downloads/abcdef12") return answer({ id: "abcdef12", status: "ready", title: "street.mp4", duration_sec: 24 });
  if (what === "POST /api/downloads/abcdef12/hold") return answer({ id: "abcdef12" });
  return new Promise(() => {});   // the rest has not answered
};
await import("./app.mjs");
await sleep(300);
const $ = (id) => document.getElementById(id);
const until = async (ok, ms = 4000) => { for (let i = 0; i < ms / 50 && !ok(); i += 1) await sleep(50); return ok(); };

// A link pasted on Home, beside its fields (ui/src/app.mjs): a video put in there, which goes on at once.
const pasteOnHome = (text) => {
  const e = new Event("paste");
  e.clipboardData = { getData: () => text };
  Object.defineProperty(e, "target", { value: {}, configurable: true });
  document.dispatchEvent(e);
};

test("the empty project a launch opens on is nothing to go back to", () => {
  assert.equal(document.body.dataset.screen, "done");
  $("topbarBackHome").click();
  assert.equal(document.body.dataset.screen, "home");
  assert.equal($("topbarForward").hidden, true);
});

test("a draft left for Home is what the way back names, and a press opens that draft again", async () => {
  pasteOnHome(LINK);
  assert.ok(await until(() => getDraft() && getDraft().downloadId === "abcdef12"), "the video came in as a draft");
  assert.equal(document.body.dataset.screen, "done");

  $("topbarBackHome").click();
  assert.equal(document.body.dataset.screen, "home");
  assert.equal($("topbarForward").hidden, false);
  assert.equal($("topbarForwardName").textContent, "street.mp4");
  assert.equal($("topbarForward").title, "Reopen street.mp4");

  asked.length = 0;
  $("topbarForward").click();
  assert.ok(await until(() => document.body.dataset.screen === "done"), "the draft's screen again");
  assert.ok(asked.includes("POST /api/downloads/abcdef12/hold"), "its video held again, as its Home card does");
  assert.equal(getDraft().downloadId, "abcdef12");
  assert.equal($("topbarTitle").textContent, "street");
  assert.equal($("topbarForward").hidden, true, "inside it the back arrow is the way out");
});

test("a draft that is deleted takes the way back to it along", () => {
  $("topbarBackHome").click();
  assert.equal($("topbarForward").hidden, false);
  assert.equal($("topbarForwardName").textContent, "street.mp4");
  $("topbarForward").click();
  // Its Video card's Remove, answered yes (ui/src/confirmDialogs.mjs).
  $("draftRemoveBtn").click();
  $("deleteConfirmBtn").click();
  assert.deepEqual(JSON.parse(localStorage.getItem("persodub.drafts") || "[]"), []);
  $("topbarBackHome").click();
  assert.equal(document.body.dataset.screen, "home");
  assert.equal($("topbarForward").hidden, true);
});

test.after(() => { page.restore(); });
