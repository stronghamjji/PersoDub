// The two Connect buttons in Settings that tell a user's own Claude Code and
// Claude desktop app where this app's tool server is.
//
// Run with: node --test ui/src/outsideConnect.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { initOutsideConnect } from "./outsideConnect.mjs";

function makeEl(id) {
  const classes = new Set();
  return {
    id, textContent: "", disabled: false, hidden: false, focused: false, listeners: {},
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    async click() { if (!this.disabled) for (const fn of this.listeners.click || []) await fn({ target: this }); },
    focus() { this.focused = true; },
    changes: 0, dispatchEvent(e) { if (e.type === "change") this.changes++; return true; },
  };
}

const NOT = { installed: false, connected: false };
const status = (code, desktop, system = "mac") => ({ claude_code: code, claude_desktop: desktop, system });
const reply = (body, ok = true, statusCode = 200) => ({ ok, status: statusCode, json: async () => body, text: async () => JSON.stringify(body) });

// `routes`: "METHOD /url" -> a Response-like, or a function of the body.
function page(routes = {}, writeText = async () => {}) {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const calls = [], records = [];
  const fetch = async (url, opts = {}) => {
    const method = opts.method || "GET";
    calls.push(opts.body ? `${method} ${url} ${opts.body}` : `${method} ${url}`);
    const hit = routes[`${method} ${url}`];
    if (hit === undefined) throw new Error("no such route in this test");
    return typeof hit === "function" ? hit(opts.body) : hit;
  };
  const c = initOutsideConnect({ $, t: (s, v = {}) => s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)),
    fetch, writeText, record: (name, props) => records.push([name, props]) });
  return { $, c, calls, records, touched: () => [...els.keys()] };
}

const GET = "GET /api/outside/connect";
const POST = "POST /api/outside/connect";

test("a Claude that is not installed has its button off and says so", async () => {
  const p = page({ [GET]: reply(status(NOT, { installed: true, connected: false })) });
  await p.c.refresh();
  assert.equal(p.$("outsideConnectCodeBtn").disabled, true);
  assert.equal(p.$("outsideConnectCodeState").textContent, "Not installed on this computer");
  assert.equal(p.$("outsideConnectDesktopBtn").disabled, false);
  assert.equal(p.$("outsideConnectDesktopState").textContent, "");
});

test("a Claude that is connected says Connected and its button stays pressable", async () => {
  const p = page({ [GET]: reply(status({ installed: true, connected: true }, { installed: true, connected: false })) });
  await p.c.refresh();
  assert.equal(p.$("outsideConnectCodeState").textContent, "Connected");
  assert.equal(p.$("outsideConnectCodeBtn").disabled, false);
});

test("pressing a button posts its client, and Claude Code is told it works from the next session", async () => {
  const p = page({ [GET]: reply(status({ installed: true, connected: false }, NOT)), [POST]: reply({ connected: true }) });
  await p.c.refresh();
  await p.$("outsideConnectCodeBtn").click();
  assert.deepEqual(p.calls.filter((c) => c.startsWith("POST")), ['POST /api/outside/connect {"client":"claude_code"}']);
  assert.equal(p.$("outsideConnectCodeNote").textContent, "Connected. It works from the next Claude Code session you start.");
  assert.equal(p.$("outsideConnectCodeState").textContent, "Connected");
  assert.equal(p.$("outsideConnectCodeBtn").disabled, false);
  assert.deepEqual(p.records, [["outside_connect", { client: "claude_code", outcome: "ok" }]]);
});

test("the desktop app is told to quit and open Claude again, in the words of this computer's system", async () => {
  for (const [system, said] of [["mac", "Connected. Quit Claude completely (⌘Q) and open it again."],
    ["windows", "Connected. Right-click the Claude icon next to the clock, choose Quit, then open Claude again."]]) {
    const p = page({ [GET]: reply(status(NOT, { installed: true, connected: false }, system)), [POST]: reply({ connected: true }) });
    await p.c.refresh();
    await p.$("outsideConnectDesktopBtn").click();
    assert.deepEqual(p.calls.filter((c) => c.startsWith("POST")), ['POST /api/outside/connect {"client":"claude_desktop"}']);
    assert.equal(p.$("outsideConnectDesktopNote").textContent, said);
  }
});

test("the button is off while a connect is on its way", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const p = page({ [GET]: reply(status({ installed: true, connected: false }, NOT)), [POST]: () => gate.then(() => reply({ connected: true })) });
  await p.c.refresh();
  const pressing = p.$("outsideConnectCodeBtn").click();
  await new Promise((r) => setImmediate(r));
  assert.equal(p.$("outsideConnectCodeBtn").disabled, true);
  await p.$("outsideConnectCodeBtn").click();
  assert.equal(p.calls.filter((c) => c.startsWith("POST")).length, 1, "a second press while waiting goes nowhere");
  release();
  await pressing;
  assert.equal(p.$("outsideConnectCodeBtn").disabled, false);
});

test("a refusal says why, turns the button back on and is recorded as failed", async () => {
  const p = page({ [GET]: reply(status(NOT, { installed: true, connected: false })),
    [POST]: reply({ detail: "Claude's settings file could not be read, so nothing was changed." }, false, 500) });
  await p.c.refresh();
  await p.$("outsideConnectDesktopBtn").click();
  assert.equal(p.$("outsideConnectDesktopNote").textContent,
    "Could not connect: Claude's settings file could not be read, so nothing was changed.");
  assert.equal(p.$("outsideConnectDesktopNote").classList.contains("danger"), true);
  assert.equal(p.$("outsideConnectDesktopBtn").disabled, false);
  assert.deepEqual(p.records, [["outside_connect", { client: "claude_desktop", outcome: "failed" }]]);
});

test("a Claude that turned out not to be installed is recorded as not installed", async () => {
  const p = page({ [GET]: reply(status({ installed: true, connected: false }, NOT)),
    [POST]: reply({ detail: "Not installed on this computer" }, false, 503) });
  await p.c.refresh();
  await p.$("outsideConnectCodeBtn").click();
  assert.deepEqual(p.records, [["outside_connect", { client: "claude_code", outcome: "not_installed" }]]);
  assert.equal(p.$("outsideConnectCodeBtn").disabled, true, "it stays off: there is nothing to connect");
  assert.equal(p.$("outsideConnectCodeState").textContent, "Not installed on this computer");
});

test("an answer that never came back is a failure shown in plain words and recorded", async () => {
  const p = page({ [GET]: reply(status({ installed: true, connected: false }, NOT)) });
  await p.c.refresh();
  p.calls.length = 0;
  await p.$("outsideConnectCodeBtn").click();   // the test's fetch throws for the POST
  assert.match(p.$("outsideConnectCodeNote").textContent, /^Could not connect: /);
  assert.equal(p.$("outsideConnectCodeBtn").disabled, false);
  assert.deepEqual(p.records, [["outside_connect", { client: "claude_code", outcome: "failed" }]]);
});

test("a status that cannot be read leaves the rows as they were", async () => {
  const p = page({ [GET]: reply({}, false, 500) });
  await p.c.refresh();
  assert.equal(p.$("outsideConnectCodeState").textContent, "");
  assert.equal(p.$("outsideConnectCodeBtn").disabled, false);
});

// Pressing Connect is the allow (owner, 2026-12-06): nothing is asked after it and nothing is saved by the page.
test("a successful connect opens no card and saves nothing, and the connected note is shown as before", async () => {
  const p = page({ [GET]: reply(status({ installed: true, connected: false }, NOT)), [POST]: reply({ connected: true }) });
  await p.c.refresh();
  await p.$("outsideConnectCodeBtn").click();
  assert.equal(p.$("outsideConnectCodeNote").textContent, "Connected. It works from the next Claude Code session you start.");
  assert.equal(p.$("outsideConnectCodeState").textContent, "Connected");
  assert.deepEqual(p.calls, ["GET /api/outside/connect", 'POST /api/outside/connect {"client":"claude_code"}']);
  assert.deepEqual(p.records, [["outside_connect", { client: "claude_code", outcome: "ok" }]]);
  assert.deepEqual(p.touched().filter((id) => /Allow|ChatToggle/.test(id)), [], "the page never reaches for a card or the switch");
});

// The one line a user can paste into a terminal instead of pressing Connect (owner, 2026-12-07).
const CMD = "claude mcp add persodub ~/.persodub/mcp";
const withCommand = (command) => ({ ...status({ installed: true, connected: false }, NOT), ...(command === undefined ? {} : { command }) });

test("a status with a command shows the block, with the command as the code's exact text", async () => {
  const p = page({ [GET]: reply(withCommand(CMD)) });
  p.$("outsideConnectCodeCmdBlock").hidden = true;
  await p.c.refresh();
  assert.equal(p.$("outsideConnectCodeCmdBlock").hidden, false);
  assert.equal(p.$("outsideConnectCodeCmd").textContent, CMD);
});

test("a status with no command, a null one or an empty one keeps the block hidden", async () => {
  for (const command of [undefined, null, ""]) {
    const p = page({ [GET]: reply(withCommand(command)) });
    p.$("outsideConnectCodeCmdBlock").hidden = true;
    await p.c.refresh();
    assert.equal(p.$("outsideConnectCodeCmdBlock").hidden, true, `command ${JSON.stringify(command)}`);
  }
});

test("a command that goes away on the next read hides the block again", async () => {
  let body = withCommand(CMD);
  const p = page({ [GET]: () => reply(body) });
  await p.c.refresh();
  body = withCommand(null);
  await p.c.refresh();
  assert.equal(p.$("outsideConnectCodeCmdBlock").hidden, true);
  assert.equal(p.$("outsideConnectCodeCmd").textContent, "");
});

test("Copy puts exactly the command on the clipboard once and says Copied; it is not a Connect and not recorded by the page", async () => {
  const written = [];
  const p = page({ [GET]: reply(withCommand(CMD)) }, async (s) => { written.push(s); });
  await p.c.refresh();
  await p.$("outsideConnectCodeCopyBtn").click();
  assert.deepEqual(written, [CMD]);
  assert.equal(p.$("outsideConnectCodeCopyNote").textContent, "Copied");
  assert.equal(p.$("outsideConnectCodeCopyNote").classList.contains("danger"), false);
  assert.deepEqual(p.calls, ["GET /api/outside/connect"], "no connect is posted");
  assert.deepEqual(p.records, [], "the click listener records the press by its data-press name, not this module");
});

test("a clipboard that refuses says so in plain words and throws nothing, and the next try can say Copied", async () => {
  let fail = true;
  const p = page({ [GET]: reply(withCommand(CMD)) }, async () => { if (fail) throw new Error("denied"); });
  await p.c.refresh();
  await p.$("outsideConnectCodeCopyBtn").click();
  assert.equal(p.$("outsideConnectCodeCopyNote").textContent, "Could not copy. Select the line and copy it yourself.");
  assert.equal(p.$("outsideConnectCodeCopyNote").classList.contains("danger"), true);
  fail = false;
  await p.$("outsideConnectCodeCopyBtn").click();
  assert.equal(p.$("outsideConnectCodeCopyNote").textContent, "Copied");
  assert.equal(p.$("outsideConnectCodeCopyNote").classList.contains("danger"), false);
});

test("the command is never passed through t()", async () => {
  const asked = [];
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const c = initOutsideConnect({ $, t: (s) => { asked.push(s); return s; }, record() {}, writeText: async () => {},
    fetch: async () => reply(withCommand(CMD)) });
  await c.refresh();
  await $("outsideConnectCodeCopyBtn").click();
  assert.deepEqual(asked.filter((s) => s.includes("claude mcp")), []);
});
