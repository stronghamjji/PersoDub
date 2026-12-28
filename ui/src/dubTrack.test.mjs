import test from "node:test";
import assert from "node:assert/strict";
import { parseProgress } from "./dubApi.mjs";
import { createDubTracker, dubStartedProps, langWord, linkFetchedProps, refusedProps, stageName, startedFromForm, startedFromJob } from "./dubTrack.mjs";

// A tracker with the real progress reader, a clock the test moves, and every
// step it recorded.
function tracker() {
  let clock = 1_000_000;
  const steps = [];
  const t = createDubTracker({ parse: parseProgress, record: (name, props) => steps.push([name, props]), now: () => clock });
  return { t, steps, tick: (s) => { clock += s * 1000; } };
}
// A dub's record with its log reaching stage `n` of six ("3/6 ..." lines, as app/pipeline.py writes).
const local = (id, n, status = "running", more = {}) => ({
  id, status, dub_mode: "local", logs: Array.from({ length: n }, (_, i) => `${i + 1}/6 step ${i + 1}`), ...more,
});

test("the stages a reading is on, by the engine's names, local and Perso API", () => {
  assert.equal(stageName(parseProgress(["1/6 Separating"])), "separate");
  assert.equal(stageName(parseProgress(["1/6 a", "2/6 b", "3/6 c", "4/6 d"])), "synthesize");
  assert.equal(stageName(parseProgress(["6/6 Building the video"])), "build");
  assert.equal(stageName(parseProgress(["Perso is dubbing (40%)"])), "perso-dubbing");
  assert.equal(stageName(parseProgress(["Downloading the finished video"])), "download");
  assert.equal(stageName(parseProgress([])), "");
});

test("a dubbing this page started: each stage's start and end, timed, then the last stage done", () => {
  const { t, steps, tick } = tracker();
  t.started("j1", "local");
  t.see(local("j1", 0, "queued"));
  tick(2);
  t.see(local("j1", 1));
  tick(30);
  t.see(local("j1", 1));
  t.see(local("j1", 2));
  tick(60);
  t.see(local("j1", 2, "done"));
  t.see(local("j1", 2, "done"));
  assert.deepEqual(steps, [
    ["dub_stage", { stage: "separate", state: "start", mode: "local" }],
    ["dub_stage", { stage: "separate", state: "done", seconds: 30, mode: "local" }],
    ["dub_stage", { stage: "transcribe", state: "start", mode: "local" }],
    ["dub_stage", { stage: "transcribe", state: "done", seconds: 60, mode: "local" }],
  ]);
});

test("a Claude's dubbing carries its client on every stage step; one without carries no key", () => {
  const { t, steps } = tracker();
  t.see(local("c1", 1, "running", { client: "claude_desktop" }));
  t.see(local("c1", 2, "running", { client: "claude_desktop" }));
  t.see(local("c1", 2, "error", { client: "claude_desktop" }));
  t.see(local("n1", 1));
  t.see(local("n1", 2));
  assert.deepEqual(steps, [
    ["dub_stage", { stage: "separate", state: "done", mode: "local", client: "claude_desktop" }],
    ["dub_stage", { stage: "transcribe", state: "start", mode: "local", client: "claude_desktop" }],
    ["dub_stage", { stage: "transcribe", state: "failed", seconds: 0, mode: "local", client: "claude_desktop" }],
    ["dub_stage", { stage: "separate", state: "done", mode: "local" }],
    ["dub_stage", { stage: "transcribe", state: "start", mode: "local" }],
  ]);
});

test("a stage first seen halfway has no seconds; a failure is the stage it stopped in; a list row moves nothing on", () => {
  const { t, steps, tick } = tracker();
  t.see(local("j2", 3));                       // opened mid-translate
  tick(20);
  t.see({ id: "j2", status: "running" });      // Home's list: no log
  t.see(local("j2", 4));
  tick(45);
  t.see({ id: "j2", status: "error", dub_mode: "local" });
  assert.deepEqual(steps, [
    ["dub_stage", { stage: "translate", state: "done", mode: "local" }],
    ["dub_stage", { stage: "synthesize", state: "start", mode: "local" }],
    ["dub_stage", { stage: "synthesize", state: "failed", seconds: 45, mode: "local" }],
  ]);
});

test("a job over before the page saw it run, another kind of job, or a cancel's own ending records no stage", () => {
  const { t, steps } = tracker();
  t.see(local("old", 6, "done"));
  t.see({ ...local("e1", 1), kind: "erase" });
  t.see(local("c1", 2));
  t.see(local("c1", 2, "cancelled"));
  assert.deepEqual(steps, []);
});

test("Stop dubbing records the stage it was on, and a Perso API dubbing says so", () => {
  const { t, steps } = tracker();
  t.see({ id: "p1", status: "running", dub_mode: "perso", logs: ["Uploading the video to Perso"] });
  t.cancelled({ id: "p1", status: "running", dub_mode: "perso" });
  t.cancelled({ id: "q1", status: "queued" });
  t.cancelled({ id: "e1", kind: "erase" });
  assert.deepEqual(steps, [
    ["dub_cancelled", { stage: "upload", mode: "perso" }],
    ["dub_cancelled", { mode: "local" }],
  ]);
});

test("dub_started's props off the form or the record: two-letter language, minutes and seconds, speakers or 0", () => {
  const fd = new FormData();
  fd.append("dub_mode", "perso");
  fd.append("language_code", "en-GB");
  fd.append("num_speakers", "2");
  assert.deepEqual(startedFromForm(fd, 170.4), { mode: "perso", target_lang: "en", minutes: 3, video_seconds: 170, speakers: 2 });
  fd.append("trim_start", "10");
  fd.append("trim_end", "40");
  assert.deepEqual(startedFromForm(fd, 170.4), { mode: "perso", target_lang: "en", minutes: 1, video_seconds: 30, speakers: 2 });
  const bare = new FormData();
  bare.append("dub_mode", "local");
  assert.deepEqual(startedFromForm(bare), { mode: "local", speakers: 0 });
  assert.deepEqual(startedFromJob({ dub_mode: "local", language_code: "ko", duration: 20, num_speakers: null }),
    { mode: "local", target_lang: "ko", minutes: 0, video_seconds: 20, speakers: 0 });
  assert.deepEqual(dubStartedProps({ mode: "cloud", speakers: 2.5 }), { mode: "local", speakers: 0 });
  bare.append("tts_engine", "moss");
  // tts is the older name for it, voice the one every model's step has (owner, 2026-11-27): both go, so neither chart breaks.
  assert.deepEqual(startedFromForm(bare), { mode: "local", speakers: 0, tts: "moss", voice: "moss" }, "the voice model of a dubbing made here");
  assert.equal(startedFromJob({ dub_mode: "local", tts: "qwen3" }).tts, "qwen3");
  assert.equal("tts" in startedFromJob({ dub_mode: "perso", tts: "qwen3" }), false, "Perso makes its own voices");
  // A Perso dub the agent started had no model in its record (paid run, 2026-11-29).
  assert.equal(startedFromJob({ dub_mode: "perso", tts: "qwen3", perso_model: "LINNET_4_LITE" }).voice, "linnet_4_lite");
});

test("a start says a chosen source language, and never the file's name, the name given or the link", () => {
  const fd = new FormData();
  fd.append("dub_mode", "local");
  fd.append("video", new File([new Uint8Array(2_400_000)], "Q3 회의 녹화.mp4", { type: "video/mp4" }));
  fd.append("project", "3분기 회의");
  fd.append("source_language_code", "ko-KR");
  assert.deepEqual(startedFromForm(fd), { mode: "local", speakers: 0, source_lang: "ko" });
  const link = new FormData();
  link.append("dub_mode", "perso");
  link.append("source_url", "https://www.youtube.com/watch?v=abc");
  assert.equal(startedFromForm(link).link, undefined);
  const held = new FormData();
  held.append("source_url", "held-video-7");
  assert.equal("link" in startedFromForm(held), false, "only a web address is a link");
});

test("a start that did not start says why: the server's status and one word", () => {
  assert.deepEqual(refusedProps({ status: 409, detail: { missing: [{ id: "qwen" }] } }, ""), { reason: "models", status: 409 });
  assert.deepEqual(refusedProps({ status: 422 }, "ChatGPT sign-in is needed"), { reason: "chatgpt_sign_in", status: 422 });
  assert.deepEqual(refusedProps({ status: 422 }, "Select a Perso workspace"), { reason: "perso_workspace", status: 422 });
  assert.deepEqual(refusedProps({ status: 422 }, "The voice engine is not running."), { reason: "voice_engine", status: 422 });
  assert.deepEqual(refusedProps({ status: 507 }, "not enough space"), { reason: "disk", status: 507 });
  assert.deepEqual(refusedProps({ status: 422 }, "저장된 키가 없어요"), { reason: "other", status: 422 });
  assert.deepEqual(refusedProps(new TypeError("Failed to fetch"), "Failed to fetch"), { reason: "no_answer" });
});

test("dub_started names the models it runs on, free or paid, so the charts can tell them apart (owner, 2026-11-27)", () => {
  const fd = new FormData();
  fd.append("dub_mode", "local");
  fd.append("stt_engine", "whisper");
  fd.append("translate_engine", "hunyuan");
  fd.append("tts_engine", "qwen3");
  fd.append("sep_engine", "local");
  fd.append("n_takes", "1");
  assert.deepEqual(startedFromForm(fd), { mode: "local", speakers: 0, tts: "qwen3", stt: "whisper", translator: "hunyuan",
    voice: "qwen3", separation: "local", quality: 1 });
  const paid = new FormData();
  paid.append("dub_mode", "perso");
  paid.append("perso_model", "LINNET_4_LITE");
  // What the page really sends with a Perso dubbing (measured 2026-12-08): the computer's choices ride along.
  for (const [k, v] of [["stt_engine", "local"], ["translate_engine", "chatgpt"], ["tts_engine", "qwen3"], ["sep_engine", "local"], ["n_takes", "1"]]) paid.append(k, v);
  assert.deepEqual(startedFromForm(paid), { mode: "perso", speakers: 0, voice: "linnet_4_lite" },
    "a Perso dubbing names Perso's model and none of the computer's (earlier builds said moss, local, chatgpt)");
  assert.deepEqual(startedFromJob({ dub_mode: "local", stt_engine: "whisper", translator: "chatgpt", tts: "moss",
    separation: "demucs", quality: 2 }),
  { mode: "local", speakers: 0, tts: "moss", stt: "whisper", translator: "chatgpt", voice: "moss", separation: "demucs", quality: 2 });
});

test("a link's fetch, ready or failed, for the charts: never its address or title", () => {
  assert.deepEqual(linkFetchedProps({ status: "ready", duration_sec: 30.6, title: "x", url: "https://y" }, "save"),
    { outcome: "done", video_seconds: 31, where: "save" });
  assert.deepEqual(linkFetchedProps({ status: "failed", reason: "geo" }, "erase"), { outcome: "failed", reason: "geo", where: "erase" });
  // A start refused before any record (the error startDownload throws).
  assert.deepEqual(linkFetchedProps({ reason: "unsupported" }, "dub"), { outcome: "failed", reason: "unsupported", where: "dub" });
  assert.deepEqual(linkFetchedProps({ status: "failed" }, "dub"), { outcome: "failed", reason: "unknown", where: "dub" });
});

test("the page's own same-language refusal is said as same_language, not as a server that did not answer", () => {
  assert.deepEqual(refusedProps(Object.assign(new Error("Source and target languages must be different."), { sameLanguage: true }), ""),
    { reason: "same_language" });
  assert.deepEqual(refusedProps(new TypeError("Failed to fetch"), ""), { reason: "no_answer" });
});

test("a language code is the charts' first part, two or three letters: fil and yue are not fi and yu", () => {
  assert.deepEqual(["fil", "yue", "es-MX", "zh_CN", "pt-BR", "ko"].map(langWord), ["fil", "yue", "es", "zh", "pt", "ko"]);
  assert.deepEqual(["", null, undefined, "x", "1234", "Korean"].map(langWord), ["", "", "", "", "", ""]);
  assert.equal(dubStartedProps({ mode: "local", lang: "fil" }).target_lang, "fil");
  const fd = new FormData();
  fd.append("source_language_code", "yue");
  assert.equal(startedFromForm(fd).source_lang, "yue");
});

test("dub_started's tts is a model's word as voice is, so a name with a dot or a dash is not dropped by the record server", () => {
  assert.equal(dubStartedProps({ mode: "local", tts: "Qwen3-TTS.1.7B" }).tts, "qwen3_tts_1_7b");
  assert.equal(dubStartedProps({ mode: "local", tts: "moss" }).tts, "moss");
});
