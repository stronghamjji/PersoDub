// Run with: node --test desktop/src/usageIpc.test.mjs
// The count and the report are recorded, not sent; the backend's job records
// come from a local stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dubFinishedProps, isJobId, launchSpecs, registerUsageIpc } from "./usageIpc.js";

// Serves GET /api/dub/jobs/<id> out of `jobs`, the way the backend does.
async function backend(jobs) {
  const srv = createServer((req, res) => {
    const job = jobs[req.url.split("/").pop()];
    if (!job) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(job));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}

function setup({ engines = null, lastRunClosedByUser = false } = {}) {
  const on = {};
  const counted = [];
  const reported = [];
  const logged = [];
  const steps = [];
  registerUsageIpc({
    ipcMain: { on: (channel, fn) => { on[channel] = fn; }, handle: (channel, fn) => { on[channel] = fn; } },
    ctx: { engines, bootedKitDir: "/kit" },
    countUsage: (...args) => counted.push(args),
    sendReport: (opts) => reported.push(opts),
    shellLog: (line) => logged.push(line),
    lastRunClosedByUser,
    track: (name, props) => steps.push([name, props]),
  });
  return { on, counted, reported, logged, steps };
}

test("a job id is held to the shape the backend gives one before it goes near a URL", () => {
  assert.equal(isJobId("abc123"), true);
  assert.equal(isJobId("0123456789abcdef0123456789abcdef"), true);
  for (const bad of ["abc12", "ABC123", "../../etc", "abc123?x=1", "", undefined, null]) {
    assert.equal(isJobId(bad), false, String(bad));
  }
});

test("a failed dub is counted and reported once, however often the page draws it", async () => {
  const s = setup();
  const msg = { status: "error", detail: "ENOSPC: no space left on device", job: "abc123" };
  await s.on["shell:count-dub"]({}, msg);
  await s.on["shell:count-dub"]({}, msg);
  assert.deepEqual(s.counted, [["dub_failure", "/kit", "disk-full", undefined, {}]]);
  assert.deepEqual(s.reported,
    [{ kind: "dub", kitDir: "/kit", code: "disk-full", message: "ENOSPC: no space left on device", jobId: "abc123" }]);
});

test("a cancel is neither counted nor reported; a success is counted with the job's own facts and sends its record once", async () => {
  const be = await backend({ fedcba: { stt_engine: "whisper", separation: "demucs", dub_mode: "perso", perso_credits: 3, duration: 12.4,
                                       started_hour: 9, elapsed_seconds: 80, stage_seconds: { transcribe: 20 } } });
  try {
    const s = setup({ engines: { url: be.url } });
    await s.on["shell:count-dub"]({}, { status: "cancelled", job: "0a0a0a" });
    await s.on["shell:count-dub"]({}, { status: "done", job: "fedcba" });
    await s.on["shell:count-dub"]({}, { status: "done", job: "fedcba" });   // drawn again
    const timing = { started_hour: 9, elapsed_seconds: 80, stage_seconds: { transcribe: 20 } };
    assert.deepEqual(s.counted, [["dub_success", "/kit", undefined, undefined,
      { engines: { stt_engine: "whisper", separation: "demucs", dub_mode: "perso" }, credits: 3, seconds: 12, timing,
        languages: { source: undefined, target: undefined } }]]);
    assert.deepEqual(s.reported, [{ kind: "dub", kitDir: "/kit", code: "ok", jobId: "fedcba", timing }]);
  } finally {
    be.close();
  }
});

test("a dubbing done on Perso is a success: counted, its record sent, and its own outcome in the step", async () => {
  // A free-plan workspace's Perso dubbing: made and paid for, the file left
  // on Perso's site.
  const be = await backend({ fedcba: { kind: "dub", dub_mode: "perso", perso_credits: 3, duration: 12.4, elapsed_seconds: 80 } });
  try {
    const s = setup({ engines: { url: be.url } });
    await s.on["shell:count-dub"]({}, { status: "on_perso", job: "fedcba" });
    assert.deepEqual(s.counted.map((c) => c[0]), ["dub_success"]);
    assert.deepEqual(s.reported.map((r) => [r.code, r.jobId]), [["ok", "fedcba"]]);
    assert.deepEqual(s.steps, [["dub_finished", { outcome: "on_perso", mode: "perso", minutes: 0, video_seconds: 12, seconds: 80, credits: 3 }]]);
  } finally {
    be.close();
  }
});

test("a dub the app stopped under is counted as interrupted, and reported only when the app did not quit normally", async () => {
  const be = await backend({ abc123: { error: "interrupted" }, "bundle?job=abc123": { job: { stage: "separate" } } });
  try {
    const closed = setup({ engines: { url: be.url }, lastRunClosedByUser: true });
    await closed.on["shell:count-dub"]({}, { status: "error", detail: "", job: "abc123" });
    assert.equal(closed.counted[0][2], "interrupted");
    // Where it had got to, read off the job's file: its record never got a stage.
    assert.equal(closed.steps[0][1].stage, "separate");
    assert.deepEqual(closed.reported, []);
    assert.deepEqual(closed.logged, ["[persodub-report] not sent (interrupted): the app was closed normally"]);

    const crashed = setup({ engines: { url: be.url }, lastRunClosedByUser: false });
    await crashed.on["shell:count-dub"]({}, { status: "error", detail: "", job: "abc123" });
    assert.deepEqual(crashed.reported, [{ kind: "dub", kitDir: "/kit", code: "interrupted",
      message: "The app stopped without a normal quit while this job was still running.", jobId: "abc123" }]);
  } finally {
    be.close();
  }
});

test("an erase is counted, and a failed one reported without a job id that is not one", () => {
  const s = setup();
  s.on["shell:count-erase"]({}, { status: "error", detail: "exit 1", job: "../../etc" });
  s.on["shell:count-erase"]({}, { status: "done" });
  s.on["shell:count-erase"]({}, { status: "cancelled" });
  assert.deepEqual(s.counted, [["erase_failure", "/kit", "engine-crash"], ["erase_success", "/kit", undefined]]);
  assert.deepEqual(s.reported, [{ kind: "erase", kitDir: "/kit", code: "engine-crash", message: "exit 1", jobId: undefined }],
    "a finished erase the page could not name sends no record");
});

test("a burn is counted, with a failure's one word, and neither reported nor recorded", () => {
  const s = setup();
  s.on["shell:count-burn"]({}, { status: "error", detail: "exit 1" });
  s.on["shell:count-burn"]({}, { status: "done", detail: "" });
  s.on["shell:count-burn"]({}, { status: "cancelled" });
  assert.deepEqual(s.counted, [["burn_failure", "/kit", "engine-crash"], ["burn_success", "/kit"]]);
  assert.deepEqual(s.reported, []);
});

// "이어서 하기" carries on the same job after it failed or was stopped: its
// new end is a new record, while the page drawing the same end again is not
// (owner, 2026-11-27: every use leaves a record).
test("a dubbing that failed and was carried on to the end is counted both times, a repeat of either once", async () => {
  const be = await backend({ c0ffee: { kind: "dub", dub_mode: "local", duration: 20 } });
  try {
    const s = setup({ engines: { url: be.url } });
    await s.on["shell:count-dub"]({}, { status: "error", detail: "exit 1", job: "c0ffee" });
    await s.on["shell:count-dub"]({}, { status: "done", job: "c0ffee" });
    await s.on["shell:count-dub"]({}, { status: "done", job: "c0ffee" });
    assert.deepEqual(s.counted.map((c) => c[0]), ["dub_failure", "dub_success"]);
    assert.deepEqual(s.steps.map((st) => st[1].outcome), ["failed", "done"]);
  } finally {
    be.close();
  }
});

// An erase is timed as a whole only: its record carries what the job's own
// record says.
test("a finished erase sends its record with the job's timing", async () => {
  const be = await backend({ e1e1e1: { kind: "erase", elapsed_seconds: 41 } });
  try {
    const s = setup({ engines: { url: be.url } });
    await s.on["shell:count-erase"]({}, { status: "done", job: "e1e1e1" });
    assert.deepEqual(s.counted, [["erase_success", "/kit", undefined]]);
    const timing = (elapsed) => ({ started_hour: undefined, elapsed_seconds: elapsed, stage_seconds: undefined });
    assert.deepEqual(s.reported, [
      { kind: "erase", kitDir: "/kit", code: "ok", jobId: "e1e1e1", timing: timing(41) },
    ]);
  } finally {
    be.close();
  }
});

// The dub_finished step (events.js track): once a job, done, failed or
// cancelled, with the job's own facts and never its title, file or error text.
test("a dub's end is the dub_finished step, once a job, with the job's own facts and the failure's one word", async () => {
  const be = await backend({
    fedcba: { kind: "dub", dub_mode: "perso", duration: 170.4, elapsed_seconds: 412, title: "My wedding", stage_seconds: { upload: 9, "perso-dubbing": 300 } },
    abc123: { dub_mode: "local", duration: 20, elapsed_seconds: 95, error: "Out of memory in /Users/me/x.mp4",
              stage_seconds: { separate: 12, transcribe: 30, synthesize: 50 } },
    a0a0a0: { kind: "separate" },
  });
  try {
    const s = setup({ engines: { url: be.url } });
    await s.on["shell:count-dub"]({}, { status: "done", job: "fedcba" });
    await s.on["shell:count-dub"]({}, { status: "done", job: "fedcba" });
    await s.on["shell:count-dub"]({}, { status: "error", detail: "RuntimeError: CUDA out of memory", job: "abc123" });
    await s.on["shell:count-dub"]({}, { status: "cancelled", job: "0b0b0b" });
    await s.on["shell:count-dub"]({}, { status: "done", job: "a0a0a0" });
    assert.deepEqual(s.steps, [
      ["dub_finished", { outcome: "done", mode: "perso", minutes: 3, video_seconds: 170, seconds: 412 }],
      ["dub_finished", { outcome: "failed", stage: "synthesize", reason: "out-of-memory", mode: "local", minutes: 0, video_seconds: 20, seconds: 95 }],
      ["dub_finished", { outcome: "cancelled" }],
    ]);
    assert.equal(s.counted.length, 3, "the cancel is still not counted");
  } finally {
    be.close();
  }
});

test("dub_finished says what kind of video it was, and never its name, the project's, its link or the job's id", () => {
  const job = { id: "ab12cd34", dub_mode: "local", language_code: "en-US", source_lang: "ko", project: "Q3 회의 녹화",
    title: "3분기 회의", source_url: "https://youtu.be/abc", file_ext: "mov", video_width: 1920, video_height: 1080,
    video_mb: 52, speakers_found: 3 };
  const p = dubFinishedProps("done", undefined, job);
  assert.deepEqual([p.target_lang, p.source_lang, p.file_ext], ["en", "ko", "mov"]);
  assert.deepEqual([p.video_width, p.video_height, p.video_mb, p.speakers_found], [1920, 1080, 52, 3]);
  for (const kept of ["job", "video_name", "project_name", "link"]) assert.equal(kept in p, false, kept);
  assert.ok(!/회의|youtu|ab12cd34/.test(JSON.stringify(p)), "nothing a person named or typed");
  const three = dubFinishedProps("done", undefined, { language_code: "fil", source_lang: "yue-Hant" });
  assert.deepEqual([three.target_lang, three.source_lang], ["fil", "yue"], "a three-letter language is not cut to two");
  const plain = dubFinishedProps("done", undefined, { file_ext: "my clip.mp4", speakers_found: -1 });
  assert.deepEqual(["file_ext" in plain, "speakers_found" in plain], [false, false], "a type is a type, and a count is a count");
});

test("a job record the shell could not read still gives the outcome and the reason", () => {
  assert.deepEqual(dubFinishedProps("error", "interrupted", null), { outcome: "failed", reason: "interrupted" });
  assert.deepEqual(dubFinishedProps("done", undefined, {}), { outcome: "done", mode: "local" });
});

test("dub_finished names the models the dubbing ran on (owner, 2026-11-27: free models leave a record too)", () => {
  const job = { dub_mode: "local", stt_engine: "whisper", translator: "hunyuan", tts: "qwen3", separation: "demucs", quality: 1 };
  assert.deepEqual(dubFinishedProps("done", undefined, job),
    { outcome: "done", mode: "local", stt: "whisper", translator: "hunyuan", voice: "qwen3", separation: "demucs", quality: 1 });
  // A name the shell does not know the shape of goes as one short word, never as text.
  assert.equal(dubFinishedProps("done", undefined, { tts: "My Voice/../x" }).voice, "my_voice____x");
  assert.equal(dubFinishedProps("done", undefined, { dub_mode: "perso", tts: "moss", perso_model: "LINNET_4_LITE" }).voice, "linnet_4_lite",
    "a Perso dubbing names Perso's model");
});

// The NVIDIA card is read off nvidia-smi's own line (diagnostics.js gpu); a Mac, and a PC without one, name no card.
test("a launch's specs name the Windows PC's NVIDIA card and its memory, and no card anywhere else", async () => {
  const kitDir = mkdtempSync(join(tmpdir(), "odspecs-"));
  const card = (nvidia) => async () => ({ gpu: { nvidia } });
  const win = await launchSpecs(kitDir, { win: true, probes: card("NVIDIA GeForce RTX 3080, 551.86, 10240 MiB") });
  assert.equal(win.gpu_name, "NVIDIA GeForce RTX 3080");
  assert.equal(win.gpu_vram_gb, 10);
  assert.ok(win.cpu && win.cores > 0 && win.ram_gb > 0 && ["arm64", "x64"].includes(win.arch), JSON.stringify(win));
  const none = await launchSpecs(kitDir, { win: true, probes: card(null) });
  assert.equal(none.gpu_name, "");
  assert.ok(Number.isNaN(none.gpu_vram_gb));   // analytics.js leaves both out
  let asked = 0;
  await launchSpecs(kitDir, { win: false, probes: async () => { asked++; return {}; } });
  assert.equal(asked, 0, "a Mac is not asked for a card");
  assert.deepEqual(await launchSpecs(kitDir, { win: true, probes: async () => { throw new Error("no"); } }), {}, "never rejects");
});

// Which Claude started a job (the job's own record carries it, app/jobs.py), told apart in every record the job leaves.
test("dub_finished and the count and the records carry which Claude started the job, only one of the three words", async () => {
  assert.equal(dubFinishedProps("done", undefined, { client: "claude_desktop" }).client, "claude_desktop");
  assert.equal(dubFinishedProps("done", undefined, { client: "claude_desktop_code" }).client, "claude_desktop_code");
  assert.equal("client" in dubFinishedProps("done", undefined, { client: "claude_desktop_codex" }), false);
  for (const odd of ["x", undefined, 5]) assert.equal("client" in dubFinishedProps("done", undefined, { client: odd }), false);
  assert.equal("client" in dubFinishedProps("done", undefined, {}), false);
  const be = await backend({ fedcba: { kind: "dub", dub_mode: "local", client: "claude_code" }, abc123: { kind: "dub", error: "x", client: "other" } });
  try {
    const s = setup({ engines: { url: be.url } });
    await s.on["shell:count-dub"]({}, { status: "done", job: "fedcba" });
    await s.on["shell:count-dub"]({}, { status: "error", detail: "boom", job: "abc123" });
    assert.deepEqual(s.counted.map((c) => c[4].client), ["claude_code", "other"]);
    assert.deepEqual(s.reported.map((r) => [r.code, r.client]), [["ok", "claude_code"], ["unknown", "other"]]);
    assert.deepEqual(s.steps.map((st) => st[1].client), ["claude_code", "other"]);
  } finally {
    be.close();
  }
});

test("an erase the page says a Claude started carries it into the count, the record and the failure report, only as one of the three words", async () => {
  const be = await backend({ e1e1e1: { kind: "erase", elapsed_seconds: 41, client: "other" } });
  try {
    const s = setup({ engines: { url: be.url } });
    await s.on["shell:count-erase"]({}, { status: "done", job: "e1e1e1", client: "other" });
    s.on["shell:count-erase"]({}, { status: "error", detail: "boom", job: "abc123", client: "claude_code" });
    s.on["shell:count-erase"]({}, { status: "error", detail: "boom", job: "abc124", client: "x" });
    s.on["shell:count-erase"]({}, { status: "error", detail: "boom", job: "abc125", client: "claude_desktop_code" });
    s.on["shell:count-erase"]({}, { status: "error", detail: "boom", job: "abc126", client: "claude_desktop_codex" });
    assert.deepEqual(s.counted.map((c) => c.slice(0, 1).concat(c[4] || {})),
      [["erase_success", { client: "other" }], ["erase_failure", { client: "claude_code" }], ["erase_failure", {}],
        ["erase_failure", { client: "claude_desktop_code" }], ["erase_failure", {}]]);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(s.reported.map((r) => [r.code, r.client]), [["ok", "other"], ["unknown", "claude_code"], ["unknown", undefined], ["unknown", "claude_desktop_code"], ["unknown", undefined]]);
  } finally {
    be.close();
  }
});

test("dub_finished says what a dubbing spent on Perso, a failed one too, and nothing when the record has no number", () => {
  assert.equal(dubFinishedProps("error", "perso-failed", { dub_mode: "perso", perso_credits: 12 }).credits, 12);
  assert.equal(dubFinishedProps("done", undefined, { dub_mode: "perso", perso_credits: 0 }).credits, 0);
  assert.equal("credits" in dubFinishedProps("error", "timeout", { dub_mode: "local" }), false);
});

test("dub_finished says what ran and how whole the dubbing is: the two models, and the lines with no voice, no translation, cut short", () => {
  const p = dubFinishedProps("done", undefined, { dub_mode: "local", translator_model: "gpt-5.6-luna", separation_model: "RoFormer",
    result: { num_segments: 40, lines_silent: 2, lines_untranslated: 1, clipped_count: 3 } });
  assert.deepEqual([p.translator_model, p.separation_model], ["gpt_5_6_luna", "roformer"]);
  assert.deepEqual([p.lines, p.lines_silent, p.lines_untranslated, p.lines_clipped], [40, 2, 1, 3]);
  // A dubbing carried on with Resume says so, and a first run says nothing.
  assert.equal("resumed" in p, false);
  assert.equal(dubFinishedProps("done", undefined, { dub_mode: "local", resumed: true }).resumed, true);
  // A Perso dubbing has no lines of this computer's making, and a failed job no result.
  const perso = dubFinishedProps("done", undefined, { dub_mode: "perso", result: { num_segments: 0 } });
  assert.equal("lines" in perso || "lines_silent" in perso, false);
  assert.equal("lines" in dubFinishedProps("error", "timeout", { dub_mode: "local", result: null }), false);
});

test("a Text to speech job that stopped answers its one word and is reported once, with the report's own sentence and no job: what was typed never goes", async () => {
  const s = setup();
  const typed = "Q3 secret launch plan";
  assert.equal(await s.on["shell:count-voice"]({}, { detail: `Perso credits are used up. Recharge to continue. (line: ${typed})`, job: "ab12cd", client: "claude_code" }), "perso-credits");
  assert.equal(await s.on["shell:count-voice"]({}, { detail: "Perso credits are used up. Recharge to continue.", job: "ab12cd" }), "perso-credits");
  assert.equal(await s.on["shell:count-voice"]({}, { detail: `SynthesisError: cannot say '${typed}' in /home/me/voice-${typed}/x.wav`, job: "ab12ce" }), "unknown");
  assert.deepEqual(s.reported, [
    { kind: "voice", kitDir: "/kit", code: "perso-credits", client: "claude_code", message: "The voice job stopped: perso-credits" },
    { kind: "voice", kitDir: "/kit", code: "unknown", message: "The voice job stopped: unknown" },
  ]);
  assert.ok(!JSON.stringify(s.reported).includes("secret") && !JSON.stringify(s.reported).includes("ab12c"), "no typed words, no job to read a log of");
  assert.deepEqual(s.counted, [], "no usage count for it: the count server has no voice event");
});

test("a Text to speech job the app was closed on is not reported when the quit was a normal one", async () => {
  const s = setup({ lastRunClosedByUser: true });
  assert.equal(await s.on["shell:count-voice"]({}, { detail: "interrupted", job: "ab12cd" }), "interrupted");
  assert.deepEqual(s.reported, []);
});
