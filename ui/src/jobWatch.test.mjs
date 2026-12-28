// Run with: node --test ui/src/jobWatch.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createJobWatch, createListWatch, countEnded, sayOutsideStarts, voiceEnded } from "./jobWatch.mjs";

test("a job that was running and is now done or failed is told once; the first look only learns the list", () => {
  const ended = [];
  const see = createJobWatch((job) => ended.push([job.id, job.status]));
  see([{ id: "a", status: "running" }, { id: "b", status: "done" }, { id: "c", status: "queued" }]);
  assert.deepEqual(ended, [], "a job already done when the app opened is old news");
  see([{ id: "a", status: "done" }, { id: "b", status: "done" }, { id: "c", status: "running" }]);
  see([{ id: "a", status: "done" }, { id: "c", status: "error" }]);
  see([{ id: "a", status: "done" }, { id: "c", status: "error" }]);
  assert.deepEqual(ended, [["a", "done"], ["c", "error"]]);
});

test("a stop the person pressed is not news, and a job carried on and finished again is", () => {
  const ended = [];
  const see = createJobWatch((job) => ended.push([job.id, job.status]));
  see([{ id: "a", status: "running" }]);
  see([{ id: "a", status: "cancelled" }]);
  see([{ id: "a", status: "running" }]);
  see([{ id: "a", status: "done" }]);
  assert.deepEqual(ended, [["a", "done"]]);
});

test("with the endings given, a live job that goes to on_perso or cancelled is news; by default it is not", () => {
  const plain = [];
  const seePlain = createJobWatch((job) => plain.push(job.id));
  const wide = [];
  const seeWide = createJobWatch((job) => wide.push([job.id, job.status]), ["done", "error", "on_perso", "cancelled"]);
  for (const see of [seePlain, seeWide]) {
    see([{ id: "a", status: "running" }, { id: "b", status: "queued" }]);
    see([{ id: "a", status: "on_perso" }, { id: "b", status: "cancelled" }]);
  }
  assert.deepEqual(plain, []);
  assert.deepEqual(wide, [["a", "on_perso"], ["b", "cancelled"]]);
});

test("fresh endings: a job first seen already failed is news only when its ending is named fresh", () => {
  const plain = [];
  const seePlain = createJobWatch((job) => plain.push(job.id));
  seePlain([{ id: "x", status: "running" }]);
  seePlain([{ id: "x", status: "running" }, { id: "a", status: "error" }]);
  assert.deepEqual(plain, [], "default: not news");

  const ended = [];
  const see = createJobWatch((job) => ended.push([job.id, job.status]), ["done", "error", "on_perso", "cancelled"], ["error"]);
  see([{ id: "x", status: "running" }]);
  see([{ id: "x", status: "running" }, { id: "a", status: "error" }]);
  see([{ id: "x", status: "running" }, { id: "a", status: "error" }]);
  assert.deepEqual(ended, [["a", "error"]], "once, and not again at the next look");
  see([{ id: "x", status: "running" }, { id: "b", status: "done" }, { id: "c", status: "on_perso" }, { id: "d", status: "cancelled" }]);
  assert.deepEqual(ended, [["a", "error"]], "a job that first appears done, on_perso or cancelled may be a brought-in record");
});

test("fresh endings: nothing is news on the first look, and a live job that fails is told once, not twice", () => {
  const ended = [];
  const see = createJobWatch((job) => ended.push([job.id, job.status]), ["done", "error"], ["error"]);
  see([{ id: "a", status: "error" }, { id: "b", status: "running" }]);
  assert.deepEqual(ended, []);
  see([{ id: "a", status: "error" }, { id: "b", status: "error" }]);
  assert.deepEqual(ended, [["b", "error"]]);
});

// countEnded: what the shell is told about a job that ended while no screen drew it.
function rig({ once = new Set(), detail = { logs: ["name.mp4", "1", "2", "3", "4", "5", "6", "7"] }, fail = null } = {}) {
  const calls = { dub: [], erase: [], reads: [] };
  const shell = {
    countDub: (...a) => calls.dub.push(a),
    countErase: (...a) => calls.erase.push(a),
  };
  const fetch = async (url) => {
    calls.reads.push(url);
    if (fail === "throw") throw new Error("down");
    if (fail === "notok") return { ok: false, json: async () => ({}) };
    return { ok: true, json: async () => detail };
  };
  const countedOnce = (id, status) => { const k = `${id}:${status}`; const had = once.has(k); once.add(k); return had; };
  const records = [];
  calls.records = records;
  return { calls, deps: { shell, fetch, countedOnce, record: (n, p) => records.push([n, p]) } };
}

test("countEnded dub: counted once, with the last six lines after the first, read from the job's own page", async () => {
  const { calls, deps } = rig();
  await countEnded({ id: "j1", status: "error", error: "x" }, deps);
  assert.deepEqual(calls.reads, ["/api/dub/jobs/j1"]);
  assert.deepEqual(calls.dub, [["error", "2\n3\n4\n5\n6\n7", "j1"]]);
  await countEnded({ id: "j1", status: "error", error: "x" }, deps);
  assert.equal(calls.dub.length, 1, "the same job and ending is counted once");
  assert.equal(calls.reads.length, 1, "and not even read again");
});

test("countEnded dub: a read that fails still counts, with the job's error as the detail, and never throws", async () => {
  for (const fail of ["throw", "notok"]) {
    const { calls, deps } = rig({ fail });
    await countEnded({ id: "j2", status: "error", error: "boom" }, deps);
    assert.deepEqual(calls.dub, [["error", "boom", "j2"]]);
    const again = rig({ fail });
    await countEnded({ id: "j3", status: "error" }, again.deps);
    assert.deepEqual(again.calls.dub, [["error", "", "j3"]]);
  }
});

test("countEnded erase: done and error are counted, cancelled is not", async () => {
  const { calls, deps } = rig();
  await countEnded({ id: "e1", kind: "erase", status: "done" }, deps);
  await countEnded({ id: "e2", kind: "erase", status: "error", error: "bad" }, deps);
  await countEnded({ id: "e3", kind: "erase", status: "cancelled" }, deps);
  assert.deepEqual(calls.erase, [["done", "", "e1"], ["error", "bad", "e2"]]);
  assert.deepEqual(calls.reads, []);
});

test("countEnded: another kind, or no shell, counts nothing and reads nothing", async () => {
  const { calls, deps } = rig();
  await countEnded({ id: "c1", kind: "captions", status: "done" }, deps);
  await countEnded({ id: "d1", status: "done" }, { ...deps, shell: undefined });
  assert.deepEqual(calls.dub, []);
  assert.deepEqual(calls.erase, []);
  assert.deepEqual(calls.reads, []);
});

test("the list watch speaks when a job comes, goes or changes status, not on the first look or the same list again", () => {
  let n = 0;
  const see = createListWatch(() => { n += 1; });
  const a = { id: "a", status: "running" };
  see([a]);
  see([{ ...a, progress: 40 }]);
  assert.equal(n, 0, "the first look and a mere progress change are quiet");
  see([a, { id: "b", status: "queued" }]);
  see([a, { id: "b", status: "running" }]);
  see([{ id: "b", status: "running" }]);
  assert.equal(n, 3, "a new job, a status change and a job gone");
});

test("countEnded erase a Claude started: the shell is told which Claude as a 4th argument and tool_finished says it; cancelled records only", async () => {
  const { calls, deps } = rig();
  await countEnded({ id: "e1", kind: "erase", status: "done", client: "claude_code" }, deps);
  await countEnded({ id: "e2", kind: "erase", status: "error", error: "bad", client: "other" }, deps);
  await countEnded({ id: "e3", kind: "erase", status: "cancelled", client: "claude_desktop" }, deps);
  await countEnded({ id: "e1", kind: "erase", status: "done", client: "claude_code" }, deps);
  assert.deepEqual(calls.erase, [["done", "", "e1", "claude_code"], ["error", "bad", "e2", "other"]]);
  assert.deepEqual(calls.records, [
    ["tool_finished", { tool: "erase", outcome: "done", client: "claude_code" }],
    ["tool_finished", { tool: "erase", outcome: "failed", client: "other" }],
    ["tool_finished", { tool: "erase", outcome: "cancelled", client: "claude_desktop" }],
  ]);
});

test("countEnded erase started in the app: counted as before and no tool_finished from here (the erase screen records its own)", async () => {
  const { calls, deps } = rig();
  await countEnded({ id: "e1", kind: "erase", status: "done" }, deps);
  assert.deepEqual(calls.erase, [["done", "", "e1"]]);
  assert.deepEqual(calls.records, []);
});

// sayOutsideStarts: a job a user's own Claude started says so once, when it first shows in the list.
function startRig() {
  const once = new Set();
  const records = [];
  const clock = { at: Date.parse("2026-12-07T12:00:00") };
  const deps = () => ({
    record: (n, p) => records.push([n, p]),
    startedFromJob: (j) => ({ mode: j.dub_mode, lang: j.language_code }),
    countedOnce: (id, st) => { const k = `${id}:${st}`; const had = once.has(k); once.add(k); return had; },
    now: () => clock.at,
    said: new Set(),   // a new look through deps() is a reload: this page's own memory starts empty
  });
  return { records, deps };
}
const FRESH = "2026-12-07T11:59:00";

test("sayOutsideStarts: a dub with client, made now, is said once with its facts and which Claude; again or after a reload, no", () => {
  const { records, deps } = startRig();
  const job = { id: "d1", status: "failed_in_a_tick", dub_mode: "local", language_code: "ko", created: FRESH, client: "claude_code" };
  sayOutsideStarts([job], deps());
  sayOutsideStarts([job], deps());   // a new look, and a new look with the same store: the page was reloaded
  assert.deepEqual(records, [["dub_started", { mode: "local", lang: "ko", client: "claude_code" }]]);
});

test("sayOutsideStarts: an erase with client says tool_started from outside", () => {
  const { records, deps } = startRig();
  sayOutsideStarts([{ id: "e1", kind: "erase", status: "queued", created: FRESH, client: "claude_desktop" }], deps());
  assert.deepEqual(records, [["tool_started", { tool: "erase", from: "outside", client: "claude_desktop" }]]);
});

test("a voice a user's own Claude made says its start and its end, each once with which Claude", async () => {
  const { records, deps } = startRig();
  sayOutsideStarts([{ id: "v1", kind: "voice", status: "queued", created: FRESH, client: "claude_desktop" }], deps());
  const r = rig();
  await countEnded({ id: "v1", kind: "voice", status: "done", client: "claude_desktop" }, r.deps);
  await countEnded({ id: "v1", kind: "voice", status: "done", client: "claude_desktop" }, r.deps);
  // One made in the app is told too (the screen and this watch share the once-guard), with what the list knows of it.
  await countEnded({ id: "v2", kind: "voice", status: "done", voice_model: "perso", language_code: "fil" }, r.deps);
  assert.deepEqual([...records, ...r.calls.records], [["tool_started", { tool: "voice", from: "outside", client: "claude_desktop" }],
    ["tool_finished", { tool: "voice", outcome: "done", client: "claude_desktop" }],
    ["tool_finished", { tool: "voice", outcome: "done", mode: "perso", voice: "perso", target_lang: "fil" }]]);
  assert.deepEqual(r.calls.dub, []);
});

test("sayOutsideStarts: no client, or made 25 hours ago, or another kind says nothing", () => {
  const { records, deps } = startRig();
  sayOutsideStarts([
    { id: "a", created: FRESH },
    { id: "b", created: "2026-12-06T11:00:00", client: "other" },
    { id: "c", kind: "captions", created: FRESH, client: "other" },
  ], deps());
  assert.deepEqual(records, []);
  sayOutsideStarts([{ id: "b", created: "2026-12-07T11:00:00", client: "other" }], deps());
  assert.equal(records.length, 1, "the 25-hour job was not marked, so nothing hid it");
});

test("sayOutsideStarts: a store that cannot remember (its write fails) still says a job once however often the list is seen", () => {
  const { records, deps } = startRig();
  const forgetful = { ...deps(), countedOnce: () => false };
  const job = { id: "d1", dub_mode: "local", language_code: "ko", created: FRESH, client: "claude_code" };
  const erase = { id: "e1", kind: "erase", created: FRESH, client: "claude_code" };
  for (let i = 0; i < 3; i++) sayOutsideStarts([job, erase], forgetful);
  assert.deepEqual(records.map(([n]) => n), ["dub_started", "tool_started"]);
});

test("voiceEnded: a failure asks the shell for its one word and says it once; a stop and a finish need no word; a shell that is not there says unknown", async () => {
  const { calls, deps } = rig();
  const told = [];
  const shell = { countVoice: async (...a) => { told.push(a); return "perso-credits"; } };
  const failed = { id: "v3", kind: "voice", status: "error", error: "Perso credits are used up.", voice_model: "perso", language_code: "ko", client: "other" };
  await countEnded(failed, { ...deps, shell });
  await countEnded(failed, { ...deps, shell });
  await countEnded({ id: "v4", kind: "voice", status: "cancelled" }, { ...deps, shell });
  await countEnded({ id: "v5", kind: "voice", status: "error" }, { ...deps, shell: { countVoice: async () => { throw new Error("gone"); } } });
  assert.deepEqual(told, [["Perso credits are used up.", "v3", "other"]]);
  assert.deepEqual(calls.records, [
    ["tool_finished", { tool: "voice", outcome: "failed", reason: "perso-credits", mode: "perso", voice: "perso", target_lang: "ko", client: "other" }],
    ["tool_finished", { tool: "voice", outcome: "cancelled" }],
    ["tool_finished", { tool: "voice", outcome: "failed", reason: "unknown" }],
  ]);
});

test("voiceEnded: the credits Perso quoted go on a finish and not on a failure, and the lines of a record that has them", async () => {
  const records = [];
  const deps = { shell: {}, countedOnce: () => false, record: (n, p) => records.push(p) };
  await voiceEnded({ id: "v6", status: "done", voice_model: "perso", language_code: "ko-KR", lines: [{}, {}, {}] }, { ...deps, credits: 12.4 });
  await voiceEnded({ id: "v7", status: "error", voice_model: "perso" }, { ...deps, credits: 12 });
  assert.deepEqual(records, [
    { tool: "voice", outcome: "done", mode: "perso", voice: "perso", target_lang: "ko", lines: 3, credits: 12 },
    { tool: "voice", outcome: "failed", reason: "unknown", mode: "perso", voice: "perso" },
  ]);
});
