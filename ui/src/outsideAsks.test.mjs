// The card that asks, in the app's own window, whether to do what a user's
// Claude asked for from outside the app: it shows the cost, and only a press on
// Approve says yes. Every other way out says no.
//
// Run with: node --test ui/src/outsideAsks.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createOutsideAsks } from "./outsideAsks.mjs";

function makeEl(id) {
  const classes = new Set();
  return {
    id, textContent: "", disabled: false, hidden: false, listeners: {}, focused: false,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    click() { if (!this.disabled) for (const fn of this.listeners.click || []) fn({ target: this }); },
    fire(ev, e = {}) { for (const fn of this.listeners[ev] || []) fn({ target: this, ...e }); },
    focus() { this.focused = true; },
  };
}

const ASK = { id: "a1", tool: "queue_dub", plan: "p1", name: "talk.mp4", language: "ko", credits: 12, balance: 100, gb: null };

// `routes`: "METHOD /url" -> a Response-like, or a function of the body; anything else answers ok.
function page({ routes = {}, notices = [], installPack, onPackProgress, onFetched } = {}) {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const keys = [];
  const real = { document: globalThis.document };
  globalThis.document = { addEventListener: (ev, fn) => { if (ev === "keydown") keys.push(fn); } };
  const calls = [];
  const records = [];
  const clock = { at: 1000 };
  const fetch = async (url, opts = {}) => {
    const method = opts.method || "GET";
    calls.push(`${method} ${url}`);
    if (opts.body) calls.push(opts.body);
    const hit = routes[`${method} ${url}`];
    if (typeof hit === "function") return hit(opts.body);
    return hit || { ok: true, status: 200, json: async () => ({}) };
  };
  const asks = createOutsideAsks({
    $, t: (s, v = {}) => s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m)),
    langName: (c) => ({ ko: "Korean", en: "English" })[c] || c,
    notices: { show: (n) => notices.push(n), drop: (what, id) => notices.push({ dropped: `${what}:${id}` }) }, record: (name, props) => records.push([name, props]), fetch,
    now: () => clock.at, installPack, onPackProgress, onFetched,
  });
  const open = () => $("outsideAskOverlay").classList.contains("open");
  const settle = () => new Promise((r) => setImmediate(r));
  const poll = async (list, job = "", chatApproved, more = {}) => {
    routes[`GET /api/outside/page?job=${job}`] = { ok: true, status: 200, json: async () => ({ asks: list, ...(chatApproved && { chat_approved: chatApproved }), ...more }) };
    await asks.poll(job);
    await settle();
  };
  const escape = () => keys.forEach((fn) => fn({ key: "Escape" }));
  const tick = (ms) => { clock.at += ms; };
  // A person's press on Approve: the mouse goes down on it, then the click, `after` ms into the card's life.
  const approve = (after = 700) => { tick(after); $("outsideAskApproveBtn").fire("pointerdown"); $("outsideAskApproveBtn").click(); };
  return { $, asks, calls, records, notices, open, poll, settle, escape, tick, approve, restore: () => Object.assign(globalThis, real) };
}

const answers = (p) => p.calls.filter((c) => c.startsWith("POST /api/outside/asks/")).map((c) => c);

test("a waiting ask is shown with its cost and Approve answers yes", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK]);
  assert.equal(p.open(), true);
  assert.equal(p.$("outsideAskFrom").textContent, "Asked from Claude");
  assert.equal(p.$("outsideAskTitle").textContent, "Start dubbing talk.mp4 into Korean?");
  assert.equal(p.$("outsideAskNote").textContent, "About 12 credits. Balance 100.");
  assert.equal(p.$("outsideAskApproveBtn").textContent, "Approve");
  assert.equal(p.$("outsideAskDeclineBtn").textContent, "Decline");
  assert.equal(p.$("outsideAskApproveBtn").focused, false, "Approve never takes the focus by itself");
  assert.equal(answers(p).length, 0, "nothing is answered by showing it");
  p.approve();
  await p.settle();
  assert.deepEqual(p.calls.slice(-2), ["POST /api/outside/asks/a1/answer", '{"approve":true}']);
  assert.equal(p.open(), false);
  assert.deepEqual(p.records.filter(([n]) => n === "outside_ask_answered"), [["outside_ask_answered", { tool: "queue_dub", approve: true, by: "window" }]]);
});

test("Decline, the backdrop and Escape all answer no", async (t) => {
  const p = page();
  t.after(p.restore);
  const ways = [() => p.$("outsideAskDeclineBtn").click(),
    () => p.$("outsideAskOverlay").listeners.click.forEach((fn) => fn({ target: p.$("outsideAskOverlay") })), () => p.escape()];
  for (const [i, way] of ways.entries()) {
    await p.poll([{ ...ASK, id: `n${i}` }]);
    assert.equal(p.open(), true, `way ${i}`);
    way();
    await p.settle();
    assert.deepEqual(p.calls.slice(-2), [`POST /api/outside/asks/n${i}/answer`, '{"approve":false}'], `way ${i}`);
    assert.equal(p.open(), false, `way ${i}`);
  }
  assert.ok(!p.calls.some((c) => c.includes('"approve":true')), "no way out but Approve says yes");
});

test("an ask answered, or gone, takes its waiting notice back", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK]);
  p.$("outsideAskDeclineBtn").click();
  await p.settle();
  assert.deepEqual(p.notices.at(-1), { dropped: "outside_ask:a1" });
  await p.poll([{ ...ASK, id: "a2" }]);
  await p.poll([]);   // answered elsewhere, or expired
  assert.deepEqual(p.notices.at(-1), { dropped: "outside_ask:a2" });
});

test("a press inside the card, not on the backdrop, does not answer", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK]);
  p.$("outsideAskOverlay").listeners.click.forEach((fn) => fn({ target: p.$("outsideAskNote") }));
  await p.settle();
  assert.equal(p.open(), true);
  assert.equal(answers(p).length, 0);
});

test("one card at a time: the next ask waits for this one's answer", async (t) => {
  const p = page();
  t.after(p.restore);
  const second = { ...ASK, id: "a2", tool: "extract_subtitles", name: "b.mp4", credits: null, balance: null };
  await p.poll([ASK, second]);
  assert.equal(p.$("outsideAskTitle").textContent, "Start dubbing talk.mp4 into Korean?");
  await p.poll([ASK, second]);
  assert.equal(p.$("outsideAskTitle").textContent, "Start dubbing talk.mp4 into Korean?", "the oldest stays on top");
  p.$("outsideAskDeclineBtn").click();
  await p.settle();
  assert.equal(p.open(), false);
  await p.poll([second]);
  assert.equal(p.open(), true);
  assert.equal(p.$("outsideAskTitle").textContent, "Extract subtitles from b.mp4?");
});

test("the same ask polled again is not drawn twice and notifies once", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK]);
  await p.poll([ASK]);
  await p.poll([ASK]);
  assert.equal(p.notices.length, 1);
  assert.equal(p.records.filter(([n]) => n === "outside_ask_shown").length, 1);
  assert.deepEqual(p.records.find(([n]) => n === "outside_ask_shown"), ["outside_ask_shown", { tool: "queue_dub" }]);
  const n = p.notices[0];
  assert.equal(n.what, "outside_ask");
  assert.equal(n.outcome, "asked");
  assert.equal(n.id, "a1");
  assert.equal(n.title, "Claude is waiting for your answer");
  assert.equal(n.body, "Start dubbing talk.mp4 into Korean?");
  assert.equal(n.action, "Open");
  n.onOpen();
  assert.equal(p.$("outsideAskDeclineBtn").focused, true, "Open brings the card forward with the safe button focused");
  // An ask already answered that a late poll still lists is not asked again.
  p.$("outsideAskDeclineBtn").click();
  await p.settle();
  await p.poll([ASK]);
  assert.equal(p.open(), false);
});

test("an ask with no credits says it may spend credits", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([{ ...ASK, credits: null, balance: null }]);
  assert.equal(p.$("outsideAskNote").textContent, "This may spend Perso credits.");
  p.$("outsideAskDeclineBtn").click();
  await p.settle();
  await p.poll([{ ...ASK, id: "a3", credits: 5, balance: null }]);
  assert.equal(p.$("outsideAskNote").textContent, "About 5 credits.");
});

test("credits are shown to a tenth, never under, as they are said and taken", async (t) => {
  const p = page();
  t.after(p.restore);
  let n = 0;
  for (const [credits, said] of [[2.4, "2.4"], [0.5, "0.5"], [2.41, "2.5"], [3, "3"], [12.2, "12.2"], [1080, "1080"]]) {  // no thousands comma: "1,080" reads as about 1 in de, fr, es, pt
    await p.poll([{ ...ASK, id: "c" + n++, credits, balance: 100 }]);
    assert.equal(p.$("outsideAskNote").textContent, `About ${said} credits. Balance 100.`, String(credits));
    await p.poll([{ ...ASK, id: "c" + n++, credits, balance: null }]);
    assert.equal(p.$("outsideAskNote").textContent, `About ${said} credits.`, String(credits));
  }
});

test("a model download starts on the press and only then answers", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([{ id: "d1", tool: "download_model", plan: "whisper", name: "Whisper", language: "", credits: null, balance: null, gb: 1.5 }]);
  assert.equal(p.$("outsideAskTitle").textContent, "Download Whisper?");
  assert.equal(p.$("outsideAskNote").textContent, "1.5 GB · on this computer");
  assert.equal(p.$("outsideAskApproveBtn").textContent, "Download");
  assert.equal(p.$("outsideAskDeclineBtn").textContent, "Not now");
  assert.equal(p.$("outsideAskError").hidden, true);
  p.approve();
  await p.settle();
  assert.deepEqual(p.calls.filter((c) => c.startsWith("POST")), ["POST /api/models/whisper/download", "POST /api/outside/asks/d1/answer"]);
  assert.equal(p.open(), false);
});

test("a download that will not start keeps the card and says why", async (t) => {
  const p = page({ routes: { "POST /api/models/whisper/download": { ok: false, status: 409, json: async () => ({ detail: "No room left on the disk." }) } } });
  t.after(p.restore);
  await p.poll([{ id: "d1", tool: "download_model", plan: "whisper", name: "Whisper", language: "", credits: null, balance: null, gb: 1.5 }]);
  p.approve();
  await p.settle();
  assert.equal(p.open(), true);
  assert.equal(p.$("outsideAskError").hidden, false);
  assert.equal(p.$("outsideAskError").textContent, "No room left on the disk.");
  assert.equal(p.$("outsideAskApproveBtn").disabled, false);
  assert.equal(p.$("outsideAskDeclineBtn").disabled, false);
  assert.equal(answers(p).length, 0, "nothing is answered while the download did not start");
  // With no reason from the engine, the app's own sentence.
  const q = page({ routes: { "POST /api/models/whisper/download": { ok: false, status: 500, json: async () => { throw new Error("no body"); } } } });
  await q.poll([{ id: "d1", tool: "download_model", plan: "whisper", name: "Whisper", language: "", credits: null, balance: null, gb: 1.5 }]);
  q.approve();
  await q.settle();
  assert.equal(q.$("outsideAskError").textContent, "Could not start the download.");
  q.restore();
});

test("the open job's id rides on every poll", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([], "j7");
  await p.poll([], "");
  assert.deepEqual(p.calls, ["GET /api/outside/page?job=j7", "GET /api/outside/page?job="]);
  assert.equal(p.open(), false);
});

test("a name is written as text, never as markup", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([{ ...ASK, name: '<img src=x onerror="boom()">' }]);
  assert.equal(p.$("outsideAskTitle").textContent, 'Start dubbing <img src=x onerror="boom()"> into Korean?');
  assert.equal(p.$("outsideAskTitle").innerHTML, undefined, "no markup is ever set");
});

test("a 404 on the answer closes the card", async (t) => {
  const p = page({ routes: { "POST /api/outside/asks/a1/answer": { ok: false, status: 404, json: async () => ({ detail: "That request is gone." }) } } });
  t.after(p.restore);
  await p.poll([ASK]);
  p.approve();
  await p.settle();
  assert.equal(p.open(), false);
  await p.poll([ASK]);
  assert.equal(p.open(), false, "a gone ask is not asked again");
});

test("an answer that does not arrive keeps the card and frees the buttons", async (t) => {
  let fail = true;
  const p = page({ routes: { "POST /api/outside/asks/a1/answer": () => { if (fail) throw new Error("offline"); return { ok: true, status: 200, json: async () => ({}) }; } } });
  t.after(p.restore);
  await p.poll([ASK]);
  p.approve();
  assert.equal(p.$("outsideAskApproveBtn").disabled, true, "both buttons are off while the answer is on its way");
  assert.equal(p.$("outsideAskDeclineBtn").disabled, true);
  await p.settle();
  assert.equal(p.open(), true);
  assert.equal(p.$("outsideAskApproveBtn").disabled, false);
  assert.equal(p.$("outsideAskDeclineBtn").disabled, false);
  assert.equal(p.records.filter(([n]) => n === "outside_ask_answered").length, 0, "no answer, no record");
  fail = false;
  p.approve();
  await p.settle();
  assert.equal(p.open(), false);
});

test("a second press while an answer is on its way sends nothing more", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK]);
  p.approve();
  p.escape();
  p.$("outsideAskOverlay").listeners.click.forEach((fn) => fn({ target: p.$("outsideAskOverlay") }));
  await p.settle();
  assert.equal(answers(p).length, 1);
});

test("an unknown tool can only be declined", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([{ ...ASK, tool: "something_new" }]);
  assert.equal(p.open(), true);
  assert.equal(p.$("outsideAskTitle").textContent, "Asked from Claude");
  assert.equal(p.$("outsideAskFrom").hidden, true);
  assert.equal(p.$("outsideAskApproveBtn").hidden, true);
  assert.equal(p.$("outsideAskNote").textContent, "");
  p.$("outsideAskDeclineBtn").click();
  await p.settle();
  assert.deepEqual(p.calls.slice(-2), ["POST /api/outside/asks/a1/answer", '{"approve":false}']);
});

test("every known tool has its own question", async (t) => {
  const p = page();
  t.after(p.restore);
  const want = { proofread_dub: "Run All at once on talk.mp4?", change_speaker: "Change a line's speaker in talk.mp4?",
    extract_subtitles: "Extract subtitles from talk.mp4?", set_default: "Make talk.mp4 the default for every dubbing?" };
  for (const [tool, title] of Object.entries(want)) {
    await p.poll([{ ...ASK, id: tool, tool }]);
    assert.equal(p.$("outsideAskTitle").textContent, title, tool);
    assert.equal(p.$("outsideAskApproveBtn").hidden, false, tool);
    p.$("outsideAskDeclineBtn").click();
    await p.settle();
  }
});

test("a poll that fails changes nothing", async (t) => {
  const p = page({ routes: { "GET /api/outside/page?job=": { ok: false, status: 500, json: async () => ({}) } } });
  t.after(p.restore);
  await p.asks.poll("");
  assert.equal(p.open(), false);
});

test("a card whose ask is gone from the list closes without answering", async (t) => {
  const p = page();
  t.after(p.restore);
  const second = { ...ASK, id: "a2", tool: "extract_subtitles", name: "b.mp4" };
  await p.poll([ASK, second]);
  assert.equal(p.$("outsideAskTitle").textContent, "Start dubbing talk.mp4 into Korean?");
  await p.poll([second]);
  assert.equal(p.$("outsideAskTitle").textContent, "Extract subtitles from b.mp4?", "the next waiting ask takes its place");
  await p.poll([]);
  assert.equal(p.open(), false);
  assert.equal(answers(p).length, 0, "closing for a gone ask answers nothing");
  assert.equal(p.records.filter(([n]) => n === "outside_ask_answered").length, 0, "and records no answer");
});

test("a card is not closed by a poll while its answer is on its way", async (t) => {
  let release;
  const p = page({ routes: { "POST /api/outside/asks/a1/answer": () => new Promise((r) => { release = () => r({ ok: true, status: 200, json: async () => ({}) }); }) } });
  t.after(p.restore);
  await p.poll([ASK]);
  p.approve();
  await p.settle();
  await p.poll([]);
  assert.equal(p.open(), true, "the answer is still on its way");
  release();
  await p.settle();
  assert.equal(p.open(), false);
  assert.deepEqual(p.records.filter(([n]) => n === "outside_ask_answered"), [["outside_ask_answered", { tool: "queue_dub", approve: true, by: "window" }]]);
});

const B_ASK = { ...ASK, id: "b1", tool: "extract_subtitles", name: "b.mp4", credits: 40, balance: 100 };

test("a press that began on one card does not approve the card swapped in under it", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK, B_ASK]);
  p.tick(700);
  p.$("outsideAskApproveBtn").fire("pointerdown");   // the mouse goes down on A's Approve
  await p.poll([B_ASK]);                              // A is gone: B takes the same button
  assert.equal(p.$("outsideAskTitle").textContent, "Extract subtitles from b.mp4?");
  p.tick(700);
  p.$("outsideAskApproveBtn").click();                // the mouse comes up
  await p.settle();
  assert.equal(answers(p).length, 0, "nothing at all is sent for B");
  assert.ok(!p.calls.some((c) => c.includes('"approve":true')));
  assert.equal(p.open(), true, "B's card is still showing");
});

test("a second click that lands on the next card approves nothing", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK, B_ASK]);
  p.approve();                                        // the first click answers A
  await p.settle();
  assert.deepEqual(p.calls.slice(-2), ["POST /api/outside/asks/a1/answer", '{"approve":true}']);
  await p.poll([B_ASK]);                              // B is swapped in
  assert.equal(p.$("outsideAskTitle").textContent, "Extract subtitles from b.mp4?");
  p.tick(700);
  p.$("outsideAskApproveBtn").click();                // the double-click's second click, no press of its own
  await p.settle();
  assert.equal(answers(p).length, 1, "only A was answered");
  assert.equal(p.open(), true);
});

test("a card cannot be approved in its first 600 ms", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK]);
  p.approve(100);
  await p.settle();
  assert.equal(answers(p).length, 0);
  assert.equal(p.open(), true, "the card stays");
  assert.equal(p.$("outsideAskApproveBtn").disabled, false, "and its buttons stay live");
  p.approve(600);                                     // 700 ms in
  await p.settle();
  assert.deepEqual(p.calls.slice(-2), ["POST /api/outside/asks/a1/answer", '{"approve":true}']);
});

test("a no is never held back by the first 600 ms", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK]);
  p.$("outsideAskDeclineBtn").click();
  await p.settle();
  assert.deepEqual(p.calls.slice(-2), ["POST /api/outside/asks/a1/answer", '{"approve":false}']);
});

test("Enter on the focused Approve button approves its own card", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK]);
  p.tick(700);
  p.$("outsideAskApproveBtn").fire("keydown", { key: "Enter" });
  p.$("outsideAskApproveBtn").click();
  await p.settle();
  assert.deepEqual(p.calls.slice(-2), ["POST /api/outside/asks/a1/answer", '{"approve":true}']);
});

test("a click with no press behind it sends nothing", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([ASK]);
  p.tick(700);
  p.$("outsideAskApproveBtn").click();                // a synthetic click
  p.$("outsideAskApproveBtn").fire("keydown", { key: "a" });
  p.$("outsideAskApproveBtn").click();
  await p.settle();
  assert.equal(answers(p).length, 0);
});

test("a listed ask shows \"Asked from Claude\" and nothing about the chat, whatever the ask carries", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([{ ...ASK, chat: true }]);
  assert.equal(p.$("outsideAskFrom").textContent, "Asked from Claude");
  assert.equal(p.$("outsideAskFrom").hidden, false);
  p.$("outsideAskDeclineBtn").click();
  await p.settle();
  await p.poll([{ ...ASK, id: "a3" }]);
  assert.equal(p.$("outsideAskFrom").textContent, "Asked from Claude");
});

test("work approved in the Claude chat leaves a notice once, titled as its card would have been, and is recorded by chat", async (t) => {
  const p = page();
  t.after(p.restore);
  const done = { id: "c1", tool: "queue_dub", name: "talk.mp4", language: "ko", credits: 12 };
  await p.poll([], "", [done]);
  assert.deepEqual(p.notices, [{ what: "outside_ask", outcome: "chat", id: "c1", title: "Approved in the Claude chat",
    body: "Start dubbing talk.mp4 into Korean?" }]);
  assert.deepEqual(p.records.filter(([n]) => n === "outside_ask_answered"),
    [["outside_ask_answered", { tool: "queue_dub", approve: true, by: "chat" }]]);
  assert.equal(p.open(), false);
  await p.poll([], "", [done]);   // the same entry again is not shown or recorded again
  assert.equal(p.notices.length, 1);
  assert.equal(p.records.filter(([n]) => n === "outside_ask_answered").length, 1);
  assert.equal(answers(p).length, 0, "the page answers nothing for it");
});

test("a download approved in the chat leaves the notice with its question as the body, once, and no card", async (t) => {
  const p = page();
  t.after(p.restore);
  const done = { id: "d1", tool: "download_model", name: "Whisper", language: "", credits: null, gb: 1.5 };
  await p.poll([], "", [done]);
  assert.deepEqual(p.notices, [{ what: "outside_ask", outcome: "chat", id: "d1", title: "Approved in the Claude chat",
    body: "Download Whisper?" }]);
  assert.deepEqual(p.records.filter(([n]) => n === "outside_ask_answered"),
    [["outside_ask_answered", { tool: "download_model", approve: true, by: "chat" }]]);
  await p.poll([], "", [done]);
  assert.equal(p.notices.length, 1);
  assert.equal(p.open(), false);
  assert.equal(p.calls.filter((c) => c.startsWith("POST")).length, 0, "the page starts nothing and answers nothing");
});

test("an ask approved in the chat while its card is open closes the card unanswered and still leaves the notice", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([{ ...ASK, chat: true }]);
  assert.equal(p.open(), true);
  await p.poll([], "", [{ id: "a1", tool: "queue_dub", name: "talk.mp4", language: "ko", credits: 12 }]);
  assert.equal(p.open(), false);
  assert.equal(answers(p).length, 0);
  assert.equal(p.notices.filter((n) => n.outcome === "chat").length, 1);
});

test("an answer the ledger no longer has (404) records nothing, on Approve and on Decline", async (t) => {
  for (const approve of [true, false]) {
    const p = page({ routes: { "POST /api/outside/asks/a1/answer": { ok: false, status: 404, json: async () => ({}) } } });
    t.after(p.restore);
    await p.poll([ASK]);
    if (approve) p.approve(); else p.$("outsideAskDeclineBtn").click();
    await p.settle();
    assert.equal(p.open(), false, "the card is over");
    assert.deepEqual(p.records.filter(([n]) => n === "outside_ask_answered"), [], `approve=${approve}: nothing was answered`);
  }
});

// --- a pack approved from outside: installed by the page as Settings' Download installs it, with no card ---

const PACK_CARD = { id: "d9", tool: "download_model", plan: "engine", name: "Python + PyTorch", language: "", credits: null, balance: null, gb: 2 };
// The results posted for packs, in order: [id, body].
const packResults = (p) => p.calls.flatMap((c, i) => (c.startsWith("POST /api/outside/packs/") ? [[c.split("/")[4], JSON.parse(p.calls[i + 1])]] : []));
const packPoll = (p, packs = ["engine"], asks = [], more = {}) => p.poll(asks, "", undefined, { packs, ...more });
// The models controller's installPack: it tells its watchers why it failed (onPackProgress), then answers false.
function installer(answers = [true]) {
  const watchers = new Set();
  const calls = [];
  const installPack = async (id) => {
    calls.push(id);
    const a = answers.length > 1 ? answers.shift() : answers[0];
    if (a instanceof Promise) return a;
    if (a !== true) for (const fn of watchers) fn({ id, error: a });
    return a === true;
  };
  installPack.calls = calls;
  const onPackProgress = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };
  return { installPack, onPackProgress, watchers };
}

test("a listed pack is installed once with no card: results installing then done", async (t) => {
  const inst = installer();
  const p = page(inst);
  t.after(p.restore);
  await packPoll(p);
  assert.deepEqual(inst.installPack.calls, ["engine"]);
  assert.deepEqual(packResults(p), [["engine", { state: "installing", reason: "" }], ["engine", { state: "done", reason: "" }]]);
  assert.equal(p.open(), false);
  assert.equal(p.notices.length, 0);
  assert.equal(inst.watchers.size, 0, "it stops listening once the install is over");
});

test("a pack that does not install is failed with the reason the catalog shows", async (t) => {
  const inst = installer(["Python + PyTorch: Not enough space."]);
  const p = page(inst);
  t.after(p.restore);
  await packPoll(p);
  assert.deepEqual(packResults(p), [["engine", { state: "installing", reason: "" }],
    ["engine", { state: "failed", reason: "Python + PyTorch: Not enough space." }]]);
  // An install that throws, or another pack's reason, is a failure with none of its own.
  const thrower = installer([Promise.reject(new Error("boom"))]);
  const q = page(thrower);
  await packPoll(q, ["subtitle-eraser"]);
  assert.deepEqual(packResults(q)[1], ["subtitle-eraser", { state: "failed", reason: "" }]);
  q.restore();
});

test("a pack listed again while it is installing is not installed twice", async (t) => {
  let finish;
  const inst = installer([new Promise((r) => { finish = r; })]);
  const p = page(inst);
  t.after(p.restore);
  await packPoll(p);
  await packPoll(p);
  assert.deepEqual(inst.installPack.calls, ["engine"]);
  finish(true);
  await p.settle();
  assert.deepEqual(packResults(p).map(([, b]) => b.state), ["installing", "done"]);
  await packPoll(p);
  assert.deepEqual(inst.installPack.calls, ["engine", "engine"], "asked for again later, it is installed again");
});

test("a pack the ledger would not move to installing is not installed", async (t) => {
  const inst = installer();
  const p = page({ ...inst, routes: { "POST /api/outside/packs/engine/result": { ok: false, status: 409, json: async () => ({}) } } });
  t.after(p.restore);
  await packPoll(p);
  assert.deepEqual(inst.installPack.calls, []);
  assert.equal(packResults(p).length, 1);
});

test("a page with no desktop app fails a pack as unavailable, with no card and no notice", async (t) => {
  const p = page();
  t.after(p.restore);
  await packPoll(p);
  assert.deepEqual(packResults(p), [["engine", { state: "failed", reason: "unavailable" }]]);
  assert.equal(p.open(), false);
  assert.equal(p.notices.length, 0);
});

test("an ask's card in the same poll as a pack is handled as before", async (t) => {
  const inst = installer();
  const p = page(inst);
  t.after(p.restore);
  await packPoll(p, ["engine"], [ASK]);
  assert.equal(p.$("outsideAskTitle").textContent, "Start dubbing talk.mp4 into Korean?");
  assert.deepEqual(inst.installPack.calls, ["engine"]);
  p.approve();
  await p.settle();
  assert.deepEqual(p.calls.slice(-2), ["POST /api/outside/asks/a1/answer", '{"approve":true}']);
});

test("a pack's card pressed in the window hands the pack to the ledger, then answers", async (t) => {
  const refused = { ok: false, status: 409, json: async () => ({ detail: "PersoDub installs this itself." }) };
  const p = page({ routes: { "POST /api/models/engine/download": refused } });
  t.after(p.restore);
  await p.poll([{ ...PACK_CARD }]);   // a copy: the page marks the ask it started
  assert.equal(p.$("outsideAskTitle").textContent, "Download Python + PyTorch?");
  p.approve();
  await p.settle();
  assert.deepEqual(p.calls.filter((c) => c.startsWith("POST") || c.startsWith("{")),
    ["POST /api/models/engine/download", "POST /api/outside/packs", '{"id":"engine"}', "POST /api/outside/asks/d9/answer", '{"approve":true}']);
  assert.equal(p.open(), false);
});

test("a pack's card the ledger will not take keeps the card and says the models route's words", async (t) => {
  const refused = { ok: false, status: 409, json: async () => ({ detail: "PersoDub installs this itself." }) };
  const p = page({ routes: { "POST /api/models/engine/download": refused,
    "POST /api/outside/packs": { ok: false, status: 422, json: async () => ({}) } } });
  t.after(p.restore);
  await p.poll([{ ...PACK_CARD }]);   // a copy: the page marks the ask it started
  p.approve();
  await p.settle();
  assert.equal(p.open(), true);
  assert.equal(p.$("outsideAskError").textContent, "PersoDub installs this itself.");
  assert.equal(answers(p).filter((c) => c.endsWith("/answer")).length, 0);
});

// --- fix round 1: one pack at a time, and a reason the ledger can always take ---

test("two packs listed are installed one after the other and neither is failed", async (t) => {
  let finish;
  const inst = installer([new Promise((r) => { finish = r; }), true]);
  const p = page(inst);
  t.after(p.restore);
  await packPoll(p, ["engine", "ollama-runtime"]);
  assert.deepEqual(inst.installPack.calls, ["engine"]);
  await packPoll(p, ["ollama-runtime"]);   // the engine is installing: the second stays waiting in the ledger
  assert.deepEqual(inst.installPack.calls, ["engine"]);
  assert.deepEqual(packResults(p), [["engine", { state: "installing", reason: "" }]], "the second is not claimed yet");
  finish(true);
  await p.settle();
  await packPoll(p, ["ollama-runtime"]);
  assert.deepEqual(inst.installPack.calls, ["engine", "ollama-runtime"]);
  assert.deepEqual(packResults(p).map(([id, b]) => `${id} ${b.state}`),
    ["engine installing", "engine done", "ollama-runtime installing", "ollama-runtime done"]);
});

test("a long reason is cut to what the ledger takes, so it is never refused", async (t) => {
  const inst = installer(["y".repeat(500)]);
  const p = page(inst);
  t.after(p.restore);
  await packPoll(p);
  assert.equal(packResults(p)[1][1].reason, "y".repeat(300));
});

test("each tool call a user's own Claude made is recorded with the tool, which Claude and whether it worked, and nothing more", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([], "", undefined, { used: [{ tool: "queue_dub", client: "claude_code", ok: true, junk: "x" }, { tool: "list_jobs", client: "claude_desktop", ok: false }] });
  assert.deepEqual(p.records.filter(([n]) => n === "outside_tool"),
    [["outside_tool", { tool: "queue_dub", client: "claude_code", ok: true }], ["outside_tool", { tool: "list_jobs", client: "claude_desktop", ok: false }]]);
  await p.poll([]);
  assert.equal(p.records.filter(([n]) => n === "outside_tool").length, 2, "no used key, none more");
});

test("a tool call's record carries the choice it named only when the note has one", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([], "", undefined, { used: [{ tool: "download_model", client: "claude_code", ok: true, what: "qwen3-tts" }, { tool: "get_script", client: "other", ok: true }] });
  assert.deepEqual(p.records.filter(([n]) => n === "outside_tool"),
    [["outside_tool", { tool: "download_model", client: "claude_code", ok: true, what: "qwen3-tts" }], ["outside_tool", { tool: "get_script", client: "other", ok: true }]]);
});

// Which Claude asked or wrote: the ledger's word goes on to the records, and is never made up when it gave none.
test("an ask's records say which Claude asked: shown, answered in the window, approved in the chat", async (t) => {
  const p = page();
  t.after(p.restore);
  await p.poll([{ ...ASK, client: "claude_code" }], "", [{ id: "c1", tool: "queue_dub", name: "talk.mp4", language: "ko", credits: 12, client: "claude_desktop" }]);
  p.approve();
  await p.settle();
  assert.deepEqual(p.records.filter(([n]) => n.startsWith("outside_ask")), [
    ["outside_ask_answered", { tool: "queue_dub", approve: true, by: "chat", client: "claude_desktop" }],
    ["outside_ask_shown", { tool: "queue_dub", client: "claude_code" }],
    ["outside_ask_answered", { tool: "queue_dub", approve: true, by: "window", client: "claude_code" }],
  ]);
});

test("each video Claude fetched is handed on as the engine lists it, and a poll without any hands on nothing", async (t) => {
  const fetched = [];
  const p = page({ onFetched: (v) => fetched.push(v) });
  t.after(p.restore);
  const video = { id: "9f8e7d6c", title: "Me at the zoo", duration_sec: 19 };
  await p.poll([], "", undefined, { videos: [video] });
  await p.poll([]);
  assert.deepEqual(fetched, [video]);
  assert.equal(p.open(), false, "no card: nothing is asked");
});
