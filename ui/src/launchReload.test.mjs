// The page starting itself again (the language picked in Home's header, or
// saved in Settings): ui/src/app.mjs on the stand-in browser of
// ui/testlib/stubDom.mjs. It was on Home, which sessionStorage says, so it
// comes back to Home, not to the new dubbing a launch opens; and a language
// picked there afterwards notes Home again before the page starts over.
//
// One page per process: app.mjs runs once, at the import below.
//
// Run with: node --test ui/src/launchReload.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { installStubDom } from "../testlib/stubDom.mjs";

const page = installStubDom(readFileSync(new URL("../../static/index.html", import.meta.url), "utf8"));
const kept = new Map([["persodub.session.comeBack", "home:home"]]);
globalThis.sessionStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) };
let reloads = 0;
globalThis.location = { reload: () => { reloads += 1; } };
// The setting saves; the rest of the server has not answered yet.
globalThis.fetch = async (url, opts = {}) => (String(url) === "/api/settings" && opts.method === "POST"
  ? new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })
  : new Promise(() => {}));
await import("./app.mjs");
await sleep(300);
const $ = (id) => document.getElementById(id);

test("the page that started itself again on Home comes back to Home", () => {
  assert.equal(document.body.dataset.screen, "home");
  assert.equal(document.body.dataset.jobId, undefined);
});

test("where it was is read once: the next start is a launch again", () => {
  assert.equal(kept.get("persodub.session.comeBack"), "");
});

test("a language picked on Home notes Home, then the page starts again", async () => {
  // The menu's own listener reads the item pressed; the stand-in browser has no bubbling, so it is handed one.
  const press = new Event("click");
  Object.defineProperty(press, "target", { value: { closest: () => ({ dataset: { lang: "ko" } }) }, configurable: true });
  $("homeLangMenu").dispatchEvent(press);
  await sleep(50);
  assert.equal(reloads, 1);
  assert.equal(kept.get("persodub.session.comeBack"), "home:home");
});

test.after(() => { delete globalThis.sessionStorage; delete globalThis.location; page.restore(); });
