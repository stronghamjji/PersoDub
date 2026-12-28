// Run with: node --test ui/src/voiceScreen.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { firstVoice, initVoiceScreen, savedWords, voiceLabel } from "./voiceScreen.mjs";

const MODELS = [
  { id: "supertonic", name: "Supertonic 3", voices: ["F1", "M1"], native: {}, bytes: 401000000, ready: true,
    languages: [{ code: "en", name: "English" }, { code: "ko", name: "Korean" }] },
  { id: "custom", name: "Qwen3-TTS CustomVoice", voices: ["sohee", "ono_anna", "ryan"], native: { sohee: "ko", ono_anna: "ja", ryan: "en" },
    bytes: 4520000000, ready: false, languages: [{ code: "en", name: "English" }, { code: "ko", name: "Korean" }, { code: "zh", name: "Chinese" }] },
];

function makeEl(id) {
  const attrs = {};
  const classes = new Set();
  return { id, hidden: false, textContent: "", innerHTML: "", value: "", listeners: {},
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    pause() { this.paused = (this.paused || 0) + 1; },
    click() { for (const fn of this.listeners.click || []) fn({ target: this }); } };
}
const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r)); };

// A server that answers from `routes` ("METHOD path" -> [status, body]) and keeps what it was sent.
function harness(routes, more = {}) {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const sent = [], asked = [], records = [], waits = [], opened = [];
  const player = { src: "", played: 0, paused: 0, play() { this.played += 1; }, pause() { this.paused += 1; } };
  const fetch = async (path, { method = "GET", body } = {}) => {
    sent.push([method, path, typeof body === "string" ? JSON.parse(body) : body && "a file"]);
    const [status, answer] = [routes[`${method} ${path}`]].flat().length ? routes[`${method} ${path}`]() : [404, {}];
    return { ok: status < 400, status, json: async () => answer };
  };
  const screen = initVoiceScreen({ $, fetch, needModels: (detail, retry) => asked.push([detail, retry]), reveal: null,
    record: (name, props) => records.push([name, props]), later: (fn) => waits.push(fn), player,
    onTimeline: (id) => opened.push(id), ...more });
  return { $, screen, sent, asked, records, waits, opened, player };
}
const job = (status, made) => ({ id: "v1", status, voice_model: "supertonic", voice_name: "F1", language_code: "ko",
  seconds: made === 2 ? 1.3 : null, lines: [1, 2].map((n) => ({ n, text: `Line ${n}.`, made: n <= made, stale: false, seconds: n <= made ? 0.5 : null })) });

test("a voice is named for what it is, and a model starts on the voice that grew up in the language", () => {
  assert.equal(voiceLabel(MODELS[0], "F1"), "Female 1");
  assert.equal(voiceLabel(MODELS[0], "M1"), "Male 1");
  assert.equal(voiceLabel(MODELS[1], "ryan"), "Ryan · English");     // by name, on an English screen too
  assert.equal(voiceLabel(MODELS[1], "ono_anna"), "Ono Anna · ja");   // a language the model has no name for: its code
  assert.equal(firstVoice(MODELS[1], "ko"), "sohee");
  assert.equal(firstVoice(MODELS[1], "zh"), "sohee", "none grew up in it here: the model's first");
  assert.equal(savedWords("C:\\Users\\me\\Downloads\\One.mp3"), "Saved One.mp3 to Downloads");
  assert.equal(savedWords("C:\\Users\\me\\Downloads\\2026-12-20\\One.mp3"), "Saved One.mp3 to Downloads / 2026-12-20");
  assert.equal(savedWords("D:\\Voices\\One.mp3"), "Saved One.mp3 to D:\\Voices");
});

test("Make all sends the script with the voice picked, and the lines are followed until they are made", async () => {
  const answers = [job("running", 1), job("done", 2)];
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "POST /api/voice": () => [200, { job_id: "v1" }],
    "GET /api/voice/v1": () => [200, answers.shift()] });
  await h.screen.start("ko");
  h.$("voiceText").value = "Line 1. Line 2.";
  h.$("voiceMake").click();
  await settle();
  assert.deepEqual(h.sent[1], ["POST", "/api/voice", { text: "Line 1. Line 2.", model: "supertonic", voice: "F1", language: "ko" }]);
  assert.equal(h.$("voiceText").hidden, true);
  assert.match(h.$("voiceState").textContent, /1\/2$/);
  assert.equal(h.$("voiceMake").hidden, true, "Stop is in its place while lines are made");
  assert.equal(h.$("voiceSaveMp3").hidden, true);
  h.waits.shift()();   // the second, a second later
  await settle();
  assert.equal(h.$("voiceMake").hidden, false);
  assert.equal(h.$("voiceAudio").getAttribute("src"), "/api/voice/v1/audio?s=1.3");
  assert.equal(h.$("voiceSaveMp3").hidden, false);
  assert.equal(h.$("voiceSaveMp3").textContent, "Save mp3");
  const what = { mode: "local", voice: "supertonic", target_lang: "ko", lines: 2 };
  assert.deepEqual(h.records, [["tool_started", { tool: "voice", from: "voice", ...what }], ["tool_finished", { tool: "voice", outcome: "done", ...what }]]);
  assert.equal((h.$("voiceLines").innerHTML.match(/class="voice-row"/g) || []).length, 2);
});

test("a model that is not on this computer opens the download dialog, and the same press goes again after it", async () => {
  let have = false;
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, job("done", 2)],
    "POST /api/voice": () => (have ? [200, { job_id: "v1" }] : [409, { detail: { missing: [{ id: "supertonic-3" }], purpose: "making a voice" } }]) });
  await h.screen.start("ko");
  assert.match(h.$("voiceNote").textContent, /^Made on this computer, free\. Laughing and whispering with audio tags is only in Perso\./);
  h.$("voiceText").value = "Line 1. Line 2.";
  h.$("voiceMake").click();
  await settle();
  assert.equal(h.asked.length, 1);
  assert.equal(h.asked[0][0].missing[0].id, "supertonic-3");
  assert.equal(h.$("voiceError").textContent, "");
  assert.deepEqual(h.records, [["tool_not_started", { tool: "voice", from: "voice", reason: "models" }]], "a Start the app turned away says why");
  have = true;
  h.asked[0][1]();
  await settle();
  assert.equal(h.$("voiceLines").hidden, false);
});

test("a model changed after the lines are made marks every line, and a refusal is said under the script", async () => {
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, job("done", 2)],
    "POST /api/voice/v1/make": () => [422, { detail: "That model, voice or language cannot be chosen here." }] });
  await h.screen.open("v1");
  assert.equal((h.$("voiceLines").innerHTML.match(/voice-row stale/g) || []).length, 0);
  assert.equal(h.$("voiceState").textContent, "", "a whole voice has its Save buttons and nothing to explain");
  h.$("voiceModel").listeners.change[0]({ target: { value: "custom" } });
  assert.equal((h.$("voiceLines").innerHTML.match(/voice-row stale/g) || []).length, 2);
  assert.equal(h.$("voiceAudio").hidden, true, "the whole is the old voice's");
  // The Save buttons are gone, and where they were the foot says why (checklist K62, 2026-12-20).
  assert.deepEqual([h.$("voiceSaveWav").hidden, h.$("voiceSaveMp3").hidden], [true, true]);
  assert.equal(h.$("voiceState").textContent, "Make it again to save it.");
  h.$("voiceMake").click();
  await settle();
  assert.deepEqual(h.sent.at(-1), ["POST", "/api/voice/v1/make", { model: "custom", voice: "sohee", language: "ko" }]);
  assert.equal(h.$("voiceError").textContent, "That model, voice or language cannot be chosen here.");
});

test("a whole voice goes onto a video and opens on the timeline once its speech is taken out; its background or none of its sound is kept", async () => {
  const withVideo = { ...job("done", 2), video_name: "clip.mp4" };
  const answers = [job("done", 2), { ...withVideo, status: "running", separating: true }, withVideo];
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, answers.shift()],
    "POST /api/voice/v1/video": () => [200, { ...withVideo, status: "queued", separating: true }],
    "POST /api/voice/v1/place": () => [200, { ...withVideo, video_sound: "none" }] });
  await h.screen.start("ko");
  await h.screen.open("v1");
  assert.equal(h.$("voiceVideoLabel").hidden, false);
  assert.equal(h.$("voiceVideoWord").textContent, "Put on a video");
  assert.equal(h.$("voiceTimeline").hidden, true, "nothing to move until there is a video");
  // The button opens the window (owner, 2026-12-21): nothing is sent until the video is seen and its sound chosen.
  h.$("voiceVideoLabel").click();
  assert.equal(h.$("voicePutOverlay").classList.contains("open"), true);
  assert.deepEqual([h.$("voicePutGo").disabled, h.$("voicePutChosen").hidden, h.$("voicePutBg").checked], [true, true, true]);
  for (const fn of h.$("voiceVideo").listeners.change) fn({ target: { files: [Object.assign(new Blob(["v"]), { name: "clip.mp4" })], value: "clip.mp4" } });
  assert.deepEqual([h.$("voicePutGo").disabled, h.$("voicePutChosen").hidden, h.$("voicePutName").textContent], [false, false, "clip.mp4"]);
  assert.equal(h.sent.some(([, path]) => path === "/api/voice/v1/video"), false, "not before Put on a video is pressed");
  h.$("voicePutGo").click();
  assert.equal(h.$("voicePutOverlay").classList.contains("open"), false);
  await settle();
  assert.deepEqual(h.sent.at(-2), ["POST", "/api/voice/v1/video", "a file"]);
  assert.equal(h.$("voiceState").textContent, "Taking the speech out of the video…");
  assert.deepEqual(h.opened, [], "not while the video's speech is being taken out");
  h.waits.shift()();
  await settle();
  assert.deepEqual(h.opened, ["v1"]);
  assert.equal(h.$("voiceVideoWord").textContent, "Change the video");
  assert.equal(h.$("voiceTimeline").hidden, false);
  assert.equal(h.$("voiceSound").value, "background", "until the user says");
  for (const fn of h.$("voiceSound").listeners.change) fn({ target: { value: "none" } });
  await settle();
  assert.deepEqual(h.sent.at(-1), ["POST", "/api/voice/v1/place", { sound: "none" }]);
  assert.equal(h.$("voiceSound").value, "none");
  h.$("voiceTimeline").click();
  assert.deepEqual(h.opened, ["v1", "v1"]);
});

test("a link's video is read and shown, then fetched and put on with the sound chosen in the window", async () => {
  const withVideo = { ...job("done", 2), video_name: "Talk.mp4", video_sound: "none" };
  const downloads = [{ status: "downloading", percent: 40 }, { status: "ready", path: "/held/Talk.mp4" }];
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, job("done", 2)],
    "POST /api/source/probe": () => [200, { title: "Talk", duration_sec: 65, thumbnail_url: "https://example.com/t.jpg" }],
    "POST /api/downloads": () => [200, { id: "d1" }], "GET /api/downloads/d1": () => [200, downloads.shift()],
    "POST /api/voice/v1/place": () => [200, withVideo] });
  await h.screen.start("ko");
  await h.screen.open("v1");
  h.$("voiceVideoLabel").click();
  h.$("voicePutTabUrl").click();
  assert.deepEqual([h.$("voicePutZone").hidden, h.$("voicePutUrlBox").hidden], [true, false]);
  h.$("voicePutLink").value = "https://example.com/watch?v=1";
  for (const fn of h.$("voicePutLink").listeners.input) fn({});
  assert.equal(h.$("voicePutLinkCard").textContent, "Reading the link…");
  h.waits.shift()();
  await settle();
  assert.deepEqual([h.$("voicePutName").textContent, h.$("voicePutDur").textContent, h.$("voicePutGo").disabled], ["Talk", "01:05", false]);
  h.$("voicePutNone").checked = true;
  h.$("voicePutGo").click();
  await settle();
  assert.equal(h.$("voiceState").textContent, "Fetching the video · 40%");
  h.waits.shift()();
  await settle();
  assert.deepEqual(h.sent.at(-1), ["POST", "/api/voice/v1/place", { video_path: "/held/Talk.mp4", sound: "none" }]);
  assert.deepEqual(h.opened, ["v1"]);
});

test("a voice stopped while its video's speech was taken out is taken to the timeline by beginning that again", async () => {
  // The button did nothing: the work screen sent a voice that is not done back here (Windows, 2026-12-11).
  const stopped = { ...job("cancelled", 2), video_name: "clip.mp4", video_sound: "background", separating: true };
  const answers = [stopped, { ...stopped, status: "running" }, { ...stopped, status: "done", separating: false }];
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, answers.shift()],
    "POST /api/voice/v1/place": () => [200, { ...stopped, status: "running" }] });
  await h.screen.start("ko");
  await h.screen.open("v1");
  assert.equal(h.$("voiceTimeline").hidden, false);
  h.$("voiceTimeline").click();
  await settle();
  assert.deepEqual(h.sent.at(-2), ["POST", "/api/voice/v1/place", { sound: "background" }]);
  assert.deepEqual(h.opened, [], "not until the speech is out");
  assert.equal(h.$("voiceState").textContent, "Taking the speech out of the video…");
  h.waits.shift()();
  await settle();
  assert.deepEqual(h.opened, ["v1"]);
});

test("a voice the app closed on says so in words, not the record's token", async () => {
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, { ...job("error", 1), error: "interrupted" }] });
  await h.screen.open("v1");
  assert.equal(h.$("voiceError").textContent, "The app was closed before this finished. Press again to go on.");
});

test("a first line that carried the model's loading is not the pace kept", async () => {
  // 36 s said for 9 on Windows (2026-12-11): the run's whole time over its letters counted the loading into every line.
  let clock = 0;
  const kept = new Map();
  const answers = [job("running", 0), job("running", 1), job("done", 2), job("running", 0), job("done", 1)];
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "POST /api/voice": () => [200, { job_id: "v1" }],
    "GET /api/voice/v1": () => [200, answers.shift()], "POST /api/voice/v1/make": () => [200, {}] },
  { now: () => clock, store: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) } });
  await h.screen.start("ko");
  h.$("voiceText").value = "Line 1. Line 2.";
  h.$("voiceMake").click();
  await settle();
  clock = 35000;   // loading, and 7 letters
  h.waits.shift()();
  await settle();
  assert.equal(h.$("voiceState").textContent, "Making… 1/2 · about 00:35 left", "all there is to go by");
  clock = 42000;   // 7 letters in 7 s
  h.waits.shift()();
  await settle();
  assert.equal(kept.get("voicePace:supertonic:ko"), "1", "the second line's own pace, not 42 s over 14 letters");
  // A run whose only line made is its first keeps nothing over that.
  h.$("voiceMake").click();
  await settle();
  clock = 99000;
  h.waits.shift()();
  await settle();
  assert.equal(kept.get("voicePace:supertonic:ko"), "1");
});

test("one sound at a time: a line stops the whole voice, and the whole voice stops a line", async () => {
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, job("done", 2)] });
  await h.screen.open("v1");
  const row = { dataset: { n: "1" } };
  for (const fn of h.$("voiceLines").listeners.click) fn({ target: { disabled: false, closest: (sel) => (sel === "[data-n]" || sel === ".voice-play" ? row : null) } });
  assert.equal(h.$("voiceAudio").paused, 1, "the whole stops when a line is played");
  assert.equal(h.player.played, 1);
  for (const fn of h.$("voiceAudio").listeners.play) fn();
  assert.equal(h.player.paused, 1, "the line stops when the whole is played");
  // What sounds says so on its button, until it ends, is pressed again, or the page is left.
  const press = () => { for (const fn of h.$("voiceLines").listeners.click) fn({ target: { disabled: false, closest: (sel) => (sel === "[data-n]" || sel === ".voice-play" ? row : null) } }); };
  const marked = () => { h.$("voiceCount").textContent = ""; return /class="voice-play playing" data-key="line:1"/.test(h.$("voiceLines").innerHTML); };
  const again = async () => { h.$("voiceLang").listeners.change[0]({ target: { value: "ko" } }); await settle(); return marked(); };   // the list drawn again
  press();
  assert.equal(await again(), true);
  h.player.onended();
  assert.equal(await again(), false, "ended");
  press(); press();
  assert.equal(h.player.paused, 2, "pressed while it sounds: it stops");
  assert.equal(await again(), false);
  press();
  h.screen.quiet();
  assert.equal(h.player.paused, 3);
  assert.equal(await again(), false, "the page left");
});

test("a model with moods has a line, or every line, said in one; a model without shows none", async () => {
  const moody = [MODELS[0], { ...MODELS[1], ready: true, moods: ["bright", "sad"] }];
  const made = { ...job("done", 2), voice_model: "custom", voice_name: "sohee" };
  const h = harness({ "GET /api/voice/models": () => [200, { models: moody }], "POST /api/voice": () => [200, { job_id: "v1" }],
    "GET /api/voice/v1": () => [200, made],
    "PUT /api/voice/v1/mood": () => [200, { ...made, seconds: null, lines: made.lines.map((r) => (r.n === 2 ? { ...r, mood: "sad", made: false, stale: true } : r)) }] });
  const pickMood = (m) => h.$("voiceMoods").listeners.click[0]({ target: { closest: () => ({ dataset: { mood: m } }) } });
  await h.screen.start("ko");
  assert.equal(h.$("voiceMoodBox").hidden, true, "the fast model has no moods");
  assert.equal(h.$("voiceAdv").hidden, true, "nor an Advanced to open");
  h.$("voiceModel").listeners.change[0]({ target: { value: "custom" } });
  // Before there are lines the mood is behind Advanced, as on the web service (owner, 2026-12-17).
  assert.deepEqual([h.$("voiceMoodBox").hidden, h.$("voiceAdv").hidden, h.$("voiceAdv").getAttribute("aria-expanded")], [true, false, "false"]);
  h.$("voiceAdv").click();
  assert.deepEqual([h.$("voiceMoodBox").hidden, h.$("voiceAdv").getAttribute("aria-expanded")], [false, "true"]);
  assert.match(h.$("voiceMoods").innerHTML, /class="on" data-mood="" data-press="voice_mood_none"/);
  // No script made yet: the mood is every line's, and goes with the script.
  pickMood("bright");
  assert.match(h.$("voiceMoods").innerHTML, /class="on" data-mood="bright" data-press="voice_mood_bright"/);
  h.$("voiceText").value = "Line 1. Line 2.";
  h.$("voiceMake").click();
  await settle();
  assert.deepEqual(h.sent.find((s) => s[0] === "POST")[2], { text: "Line 1. Line 2.", model: "custom", voice: "sohee", language: "ko", mood: "bright" });
  // Made: the mood is the line's that was last touched.
  assert.deepEqual([h.$("voiceAdv").hidden, h.$("voiceMoodBox").hidden, h.$("voiceVoicePop").getAttribute("popover")], [true, false, null], "made: the side's own mood and list");
  assert.equal(h.$("voiceMoodAt").textContent, "Line 1");
  h.$("voiceLines").listeners.focusin[0]({ target: { closest: () => ({ dataset: { n: "2" } }) } });
  assert.equal(h.$("voiceMoodAt").textContent, "Line 2");
  pickMood("sad");
  await settle();
  assert.deepEqual(h.sent.at(-1), ["PUT", "/api/voice/v1/mood", { mood: "sad", line: 2 }]);
  assert.match(h.$("voiceLines").innerHTML, /<small>Sad · The words or the voice changed/);
  assert.match(h.$("voiceMoods").innerHTML, /class="on" data-mood="sad"/);
  h.$("voiceMoodAll").click();
  await settle();
  assert.deepEqual(h.sent.at(-1), ["PUT", "/api/voice/v1/mood", { mood: "sad" }]);
  pickMood("");
  await settle();
  assert.deepEqual(h.sent.at(-1), ["PUT", "/api/voice/v1/mood", { mood: null, line: 2 }]);
});

test("the wait is told: the time left by the lines made so far, or by this computer's pace the last time, and high quality says it is slow", async () => {
  let clock = 0;
  const kept = new Map();
  const answers = [job("running", 0), job("running", 1), job("done", 2), job("running", 0)];
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "POST /api/voice": () => [200, { job_id: "v1" }],
    "GET /api/voice/v1": () => [200, answers.shift()], "POST /api/voice/v1/make": () => [200, {}], "POST /api/voice/v1/lines/2/make": () => [200, job("done", 2)] },
  { now: () => clock, store: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) } });
  await h.screen.start("ko");
  assert.doesNotMatch(h.$("voiceNote").textContent, /much longer/);
  h.$("voiceText").value = "Line 1. Line 2.";
  h.$("voiceMake").click();
  await settle();
  assert.equal(h.$("voiceState").textContent, "Making… 0/2", "nothing to go by on a computer that never made one");
  clock = 14000;
  h.waits.shift()();
  await settle();
  assert.equal(h.$("voiceState").textContent, "Making… 1/2 · about 00:14 left", "7 letters took 14 s, and 7 are left");
  clock = 20000;
  answers.unshift(job("running", 1));
  h.waits.shift()();
  await settle();
  assert.equal(h.$("voiceState").textContent, "Making… 1/2 · about 00:08 left", "it counts down while the next line is made");
  clock = 40000;
  answers.unshift(job("running", 1));
  h.waits.shift()();
  await settle();
  assert.equal(h.$("voiceState").textContent, "Making… 1/2", "and says nothing once the guess is used up");
  clock = 28000;
  h.waits.shift()();
  await settle();
  assert.equal(h.$("voiceState").textContent, "");
  assert.equal(kept.get("voicePace:supertonic:ko"), "2", "14 letters in 28 s");
  // One line made again says its wait from the start, by the pace kept; so does the next run before its first line.
  const row = { dataset: { n: "2" } };
  h.$("voiceLines").listeners.click[0]({ target: { disabled: false, closest: (sel) => (sel === "[data-n]" || sel === "[data-make]" ? row : null) } });
  assert.equal(h.$("voiceState").textContent, "Making… · about 00:14 left");
  await settle();
  h.$("voiceMake").click();
  await settle();
  assert.equal(h.$("voiceState").textContent, "Making… 0/2 · about 00:28 left");
  // Not during the run above: a model pressed then changes nothing.
  const idle = harness({ "GET /api/voice/models": () => [200, { models: MODELS }] });
  await idle.screen.start("ko");
  idle.$("voiceModel").listeners.change[0]({ target: { value: "custom" } });
  assert.match(idle.$("voiceNote").textContent, /The natural model takes much longer than the fast one\./);
});

test("a line, or every line, is heard a pressed number of times as fast, with either model, once there are lines", async () => {
  const fast = { ...job("done", 2), lines: job("done", 2).lines.map((row, i) => ({ ...row, speed: i ? 1.25 : 1 })) };
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, fast], "PUT /api/voice/v1/speed": () => [200, fast] });
  await h.screen.start("ko");
  assert.equal(h.$("voiceSpeedBox").hidden, true, "no take to pace before the script is made");
  await h.screen.open("v1");
  assert.equal(h.$("voiceSpeedBox").hidden, false);
  assert.match(h.$("voiceSpeeds").innerHTML, /class="on" data-speed="1" [^>]*>1×</, "line 1 is the one touched, at its own pace");
  assert.match(h.$("voiceLines").innerHTML, /<small>1\.25×<\/small>/, "a line that is not at its own pace says so");
  h.$("voiceLines").listeners.focusin[0]({ target: { closest: () => ({ dataset: { n: "2" } }) } });
  assert.match(h.$("voiceSpeeds").innerHTML, /class="on" data-speed="1\.25"/);
  h.$("voiceSpeeds").listeners.click[0]({ target: { closest: () => ({ dataset: { speed: "1.5" } }) } });
  h.$("voiceSpeedAll").click();
  await settle();
  assert.deepEqual(h.sent.filter(([, path]) => path.endsWith("/speed")).map(([, , body]) => body), [{ speed: 1.5, line: 2 }, { speed: 1.25 }]);
});

test("a pace or a voice a line already has is not asked for again", async () => {
  // Pressed twice 90 ms apart, the second went out once the first was answered (checklist K32, 2026-12-19).
  const fast = { ...job("done", 2), lines: job("done", 2).lines.map((row, i) => ({ ...row, speed: i ? 1.25 : 1 })) };
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, fast],
    "PUT /api/voice/v1/speed": () => [200, fast], "PUT /api/voice/v1/voice": () => [200, fast] });
  await h.screen.start("ko");
  await h.screen.open("v1");
  h.$("voiceLines").listeners.focusin[0]({ target: { closest: () => ({ dataset: { n: "2" } }) } });
  h.$("voiceSpeeds").listeners.click[0]({ target: { closest: () => ({ dataset: { speed: "1.25" } }) } });
  h.$("voiceVoices").listeners.click[0]({ target: { closest: (sel) => (sel === "[data-voice]" ? { dataset: { voice: fast.voice_name } } : null) } });
  await settle();
  assert.deepEqual(h.sent.filter(([method]) => method === "PUT"), []);
});

test("a line's Make again under another model sends the model on screen", async () => {
  // It sent nothing: the line came back in the old model and still read "changed" (checklist K61, 2026-12-19).
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, job("done", 2)],
    "POST /api/voice/v1/lines/2/make": () => [200, job("done", 2)] });
  await h.screen.start("ko");
  await h.screen.open("v1");
  h.$("voiceModel").listeners.change[0]({ target: { value: "custom" } });
  const row = { dataset: { n: "2" } };
  h.$("voiceLines").listeners.click[0]({ target: { disabled: false, closest: (sel) => (sel === "[data-n]" || sel === "[data-make]" ? row : null) } });
  await settle();
  assert.deepEqual(h.sent.at(-1), ["POST", "/api/voice/v1/lines/2/make", { model: "custom", voice: "sohee", language: "ko" }]);
});

test("a voice pressed is the voice of the line last touched, or of every line; before there are lines it is the script's", async () => {
  const two = { ...job("done", 2), lines: job("done", 2).lines.map((row, i) => ({ ...row, voice: i ? "M1" : "F1" })) };
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, two], "POST /api/voice": () => [200, { job_id: "v1" }],
    "PUT /api/voice/v1/voice": () => [422, { detail: "A script can be said in up to 5 voices." }] });
  const pressVoice = (voice) => { for (const fn of h.$("voiceVoices").listeners.click) fn({ target: { closest: (sel) => (sel === "[data-voice]" ? { dataset: { voice } } : null) } }); };
  await h.screen.start("ko");
  pressVoice("M1");
  assert.equal(h.sent.some(([, path]) => path.endsWith("/voice")), false, "no line yet: the voice the script will be made in");
  assert.equal(h.$("voiceVoiceAll").hidden, true);
  await h.screen.open("v1");
  assert.match(h.$("voiceVoices").innerHTML, /class="voice-voice on" data-voice="F1"/, "line 1's");
  assert.match(h.$("voiceLines").innerHTML, /<small>Female 1<\/small>[\s\S]*<small>Male 1<\/small>/, "who says each line, once more than one does");
  assert.equal(h.$("voiceVoiceAt").textContent, "Line 1");
  h.$("voiceLines").listeners.focusin[0]({ target: { closest: () => ({ dataset: { n: "2" } }) } });
  pressVoice("F1");
  h.$("voiceVoiceAll").click();
  await settle();
  assert.deepEqual(h.sent.filter(([, path]) => path.endsWith("/voice")).map(([, , body]) => body), [{ voice: "F1", line: 2 }, { voice: "M1" }]);
  assert.equal(h.$("voiceError").textContent, "A script can be said in up to 5 voices.");
});

// The review of 2026-12-12.
test("the script's own model pressed again keeps the script's voice, and the same change pressed twice goes once", async () => {
  const mine = { ...job("done", 2), voice_name: "M1" };
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, mine],
    "PUT /api/voice/v1/speed": () => [200, mine], "POST /api/voice": () => [200, { job_id: "v1" }] });
  const model = (id) => h.$("voiceModel").listeners.change[0]({ target: { value: id } });
  await h.screen.start("ko");
  h.$("voiceText").value = "Line 1. Line 2.";
  h.$("voiceMake").click();
  h.$("voiceMake").click();
  await settle();
  assert.equal(h.sent.filter(([method, path]) => method === "POST" && path === "/api/voice").length, 1, "one project, not two");
  assert.match(h.$("voiceVoices").innerHTML, /class="voice-voice on" data-voice="M1"/);
  model("supertonic");
  assert.match(h.$("voiceVoices").innerHTML, /class="voice-voice on" data-voice="M1"/, "the one already on: nothing moves");
  model("custom");
  model("supertonic");
  assert.match(h.$("voiceVoices").innerHTML, /class="voice-voice on" data-voice="M1"/, "not the model's first: every line read as changed");
  assert.equal(h.$("voiceSaveMp3").hidden, false);
  for (let i = 0; i < 2; i += 1) h.$("voiceSpeedAll").click();
  await settle();
  assert.equal(h.sent.filter(([, path]) => path.endsWith("/speed")).length, 1);
});

test("an answer is for the script it was asked of, and the work screen opens at the first press when nothing is left to take out", async () => {
  const stopped = { ...job("cancelled", 2), video_name: "clip.mp4" };
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, stopped],
    "POST /api/voice/v1/place": () => [200, { ...stopped, status: "done" }],
    "PUT /api/voice/v1/speed": () => [200, { ...stopped, lines: [] }] });
  await h.screen.start("ko");
  await h.screen.open("v1");
  h.$("voiceTimeline").click();
  await settle();
  assert.deepEqual(h.opened, ["v1"], "the answer is the finished job: no run to follow to its end");
  // New script pressed while a change is out: its answer is not drawn over the empty page.
  h.$("voiceSpeedAll").click();
  h.$("voiceNew").click();
  await settle();
  assert.equal(h.$("voiceText").hidden, false);
  assert.equal(h.$("voiceLines").innerHTML, "");
  // A voice pressed during a run is not asked for (the run's own), and a voice is pressed by the keyboard too.
  const keys = h.$("voiceVoices").listeners.keydown[0];
  let clicked = 0, stopped2 = 0;
  keys({ key: "Enter", target: { matches: () => true, click: () => { clicked += 1; } }, preventDefault: () => { stopped2 += 1; } });
  keys({ key: "a", target: { matches: () => true, click: () => { clicked += 1; } }, preventDefault: () => { stopped2 += 1; } });
  assert.deepEqual([clicked, stopped2], [1, 1]);
});

test("a model or a language pressed while lines are made changes nothing: the run goes on as it was asked", async () => {
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, job("running", 1)] });
  await h.screen.start("ko");
  await h.screen.open("v1");
  h.$("voiceModel").listeners.change[0]({ target: { value: "custom" } });
  for (const fn of h.$("voiceLang").listeners.change) fn({ target: { value: "en" } });
  assert.match(h.$("voiceModel").innerHTML, /value="supertonic" selected/);
  assert.match(h.$("voiceLang").innerHTML, /value="ko" selected/);
});

// The second review of 2026-12-12.
test("words typed are kept when their box is left, Making… stays while a line is made, and a second press leaves the first to open the work screen", async () => {
  const stopped = { ...job("cancelled", 2), video_name: "clip.mp4" };
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, stopped],
    "PUT /api/voice/v1/lines/2": () => [200, stopped], "POST /api/voice/v1/lines/2/make": () => [200, stopped],
    "POST /api/voice/v1/place": () => [200, { ...stopped, status: "done" }] });
  await h.screen.start("ko");
  await h.screen.open("v1");
  const box = (value) => ({ target: { value, matches: () => true, closest: () => ({ dataset: { n: "2" } }) } });
  // The list drawn again puts the typed words into a new box, which says no change when it is left.
  h.$("voiceLines").listeners.focusout[0](box("Line 2."));
  assert.equal(h.sent.filter(([method]) => method === "PUT").length, 0, "as the app has them: nothing to keep");
  h.$("voiceLines").listeners.focusout[0](box("Other words."));
  const row = { dataset: { n: "2" } };
  h.$("voiceLines").listeners.click[0]({ target: { disabled: false, closest: (sel) => (sel === "[data-n]" || sel === "[data-make]" ? row : null) } });
  assert.deepEqual(h.sent.slice(-2), [["PUT", "/api/voice/v1/lines/2", { text: "Other words." }], ["POST", "/api/voice/v1/lines/2/make", undefined]]);
  h.$("voiceModel").listeners.change[0]({ target: { value: "custom" } });   // the page is drawn again, the make still out
  assert.match(h.$("voiceState").textContent, /^Making…/);
  h.$("voiceNew").click();
  assert.equal(h.$("voiceState").textContent, "", "not on another script's page");
  await h.screen.open("v1");
  await settle();
  assert.equal(h.$("voiceState").textContent, "");
  h.$("voiceTimeline").click();
  h.$("voiceTimeline").click();
  await settle();
  assert.deepEqual(h.opened, ["v1"]);
});

test("an erased video goes under the open voice and the work screen opens once its speech is out", async () => {
  const withVideo = { ...job("done", 2), video_name: "clip.mp4", video_sound: "background" };
  const running = { ...withVideo, status: "running", separating: true };
  const answers = [withVideo, running, withVideo];
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, answers.shift()],
    "POST /api/voice/v1/place": () => [200, running] });
  await h.screen.start("ko");
  await h.screen.open("v1");
  const put = h.screen.putOn("e1");
  await settle();
  assert.deepEqual(h.sent.find(([, path]) => path === "/api/voice/v1/place"), ["POST", "/api/voice/v1/place", { from_job: "e1" }]);
  assert.deepEqual(h.opened, [], "not while the speech is taken out of the erased video");
  h.waits.shift()();
  await settle();
  await put;
  assert.deepEqual(h.opened, ["v1"]);
});

test("a request that never reached the app is said in the page's words, not the browser's", async () => {
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, job("done", 2)],
    "POST /api/dub/jobs/v1/cancel": () => { throw new TypeError("Failed to fetch"); } });
  await h.screen.start("ko");
  await h.screen.open("v1");
  h.$("voiceStop").click();
  await settle();
  assert.match(h.$("voiceError").textContent, /^The connection to .* dropped for a moment\./);
});

test("Make all on a screen shown while the app did not answer is turned away in the page's words and leaves its step", async () => {
  let up = false;
  const h = harness({ "GET /api/voice/models": () => { if (!up) throw new TypeError("Failed to fetch"); return [200, { models: MODELS }]; },
    "POST /api/voice": () => [200, { job_id: "v1" }], "GET /api/voice/v1": () => [200, job("running", 0)] });
  await h.screen.start("ko").catch(() => {});   // the screen is shown, its models never came
  h.$("voiceText").value = "Line 1.";
  h.$("voiceMake").click();
  await settle();
  assert.match(h.$("voiceError").textContent, /^The connection to .* dropped for a moment\./);
  assert.deepEqual(h.records.filter(([name]) => name.startsWith("tool_")), [["tool_not_started", { tool: "voice", from: "voice", reason: "no_answer" }]]);
  // The app is back: the same press reads the models and goes.
  up = true;
  h.$("voiceMake").click();
  await settle();
  assert.equal(h.$("voiceError").textContent, "");
  assert.ok(h.sent.some(([method, path]) => method === "POST" && path === "/api/voice"));
});

test("before there are lines the voice is a button that says it, its list opening over it and closing on a pick", async () => {
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }] });
  await h.screen.start("ko");
  assert.equal(h.$("voiceVoiceBtn").textContent, "Female 1");
  assert.equal(h.$("voiceVoicePop").getAttribute("popover"), "");
  let closed = 0;
  h.$("voiceVoicePop").hidePopover = () => { closed += 1; };
  h.$("voiceVoices").listeners.click[0]({ target: { closest: (sel) => (sel === "[data-voice]" ? { dataset: { voice: "M1" } } : null) } });
  assert.deepEqual([h.$("voiceVoiceBtn").textContent, closed], ["Male 1", 1]);
});

const PERSO = { id: "perso", name: "Perso", paid: true, voices: [], native: {}, bytes: 0, ready: true, moods: [],
  languages: [{ code: "en", name: "English" }, { code: "ko", name: "Korean" }] };
const persoRoutes = (quote) => ({ "GET /api/voice/models": () => [200, { models: [...MODELS, PERSO] }],
  "GET /api/voice/perso/voices?language=ko": () => [200, { voices: [{ id: "19:Jessica", gender: "female", sample: "https://media/j.mp3" }, { id: "1:Mark", gender: "male", sample: null }] }],
  "POST /api/voice/perso/quote": () => [200, quote] });

test("Perso's model is in the one Model list and said to be paid where it is chosen, its voices and samples are Perso's, a tag goes into the words, and Make says what Perso says it takes", async () => {
  const h = harness(persoRoutes({ chars: 15, credits: { 15: 0.1 } }));
  await h.screen.start("ko");
  assert.equal(h.$("voiceTags").hidden, true, "the tags are Perso's alone");
  // Every model in the one list, with no free-or-paid switch before it (owner, 2026-12-23): the ones on this
  // computer by what they are like, Perso's by its name.
  assert.deepEqual(h.$("voiceModel").innerHTML.match(/>[^<]+</g), [">Fast model<", ">Natural model<", ">Perso<"]);
  assert.match(h.$("voiceModel").innerHTML, /value="supertonic" selected/);
  assert.match(h.$("voiceNote").textContent, /only in Perso\. Here the tags are left out\.$/);
  h.$("voiceModel").listeners.change[0]({ target: { value: "custom" } });
  h.$("voiceModel").listeners.change[0]({ target: { value: "perso" } });
  await settle();
  assert.match(h.$("voiceModel").innerHTML, /value="perso" selected/);
  assert.equal(h.$("voiceVoiceBtn").textContent, "Jessica · Female");
  assert.equal(h.$("voiceTags").hidden, false);
  assert.match(h.$("voiceNote").textContent, /^Made by Perso, with credits\. Put an audio tag such as \[laughs\]/);
  // Heard by Perso's own sample: nothing is made for it.
  h.$("voiceVoices").listeners.click[0]({ target: { closest: (sel) => (sel === "[data-sample]" ? { dataset: { sample: "19:Jessica", key: "voice:19:Jessica" } } : null) } });
  assert.equal(h.player.src, "https://media/j.mp3");
  assert.ok(!h.sent.some(([, path]) => path === "/api/voice/preview"));
  const box = h.$("voiceText");
  Object.assign(box, { value: "Hello.", selectionStart: 0, selectionEnd: 0, focus() {}, setRangeText(text) { box.value = text + box.value; } });
  h.$("voiceTags").listeners.click[0]({ target: { closest: () => ({ dataset: { tag: "[laughs]" } }) } });
  await settle();
  assert.equal(box.value, "[laughs] Hello.");
  assert.deepEqual(h.sent.at(-1), ["POST", "/api/voice/perso/quote", { text: "[laughs] Hello." }]);
  assert.equal(h.$("voiceMake").textContent, "Make all (0.1 credits)");
  // Back on a model of this computer: no credits on the button.
  h.$("voiceModel").listeners.change[0]({ target: { value: "custom" } });
  await settle();
  assert.equal(h.$("voiceMake").textContent, "Make all");
  assert.match(h.$("voiceModel").innerHTML, /value="custom" selected/);
});

test("a script made with Perso's model says on each button that makes what Perso says it takes", async () => {
  const made = { ...job("done", 1), voice_model: "perso", voice_name: "19:Jessica" };
  const h = harness({ ...persoRoutes({ chars: 7, credits: { 7: 0.014 } }), "GET /api/voice/v1": () => [200, made] });
  await h.screen.open("v1");
  await settle();
  assert.deepEqual(h.sent.filter(([, path]) => path === "/api/voice/perso/quote"), [["POST", "/api/voice/perso/quote", { chars: [7] }]], "asked once");
  assert.equal(h.$("voiceMake").textContent, "Make all (0.014 credits)", "the one line not made yet");
  assert.match(h.$("voiceLines").innerHTML, />Make again \(0\.014 credits\)<.*>Make \(0\.014 credits\)</s);
});

test("a script file's words come from the app into the box, Make says what they take, and a file that is no script says so", async () => {
  const asked = [];
  const h = harness({ ...persoRoutes({ chars: 9, credits: { 9: 0.02 } }),
    "POST /api/voice/script-file": (body) => { asked.push(body); return asked.length === 1 ? [200, { text: "One.\nTwo." }] : [422, { detail: "This file cannot be opened as a script." }]; } });
  await h.screen.start("ko");
  h.$("voiceModel").listeners.change[0]({ target: { value: "perso" } });
  await settle();
  const file = { name: "a.srt" }, input = { files: [file], value: "a.srt" };
  await h.$("voiceTxt").listeners.change[0]({ target: input });
  await settle();
  assert.equal(h.$("voiceText").value, "One.\nTwo.");
  assert.equal(input.value, "", "the same file can be chosen again");
  assert.match(h.$("voiceMake").textContent, /0\.02/);
  await h.$("voiceTxt").listeners.change[0]({ target: { files: [file], value: "a.pdf" } });
  await settle();
  assert.equal(h.$("voiceError").textContent, "This file cannot be opened as a script.");
  assert.equal(h.$("voiceText").value, "One.\nTwo.", "what was in the box stays");
});

test("a language chosen with Perso's model takes one of that language's voices, and keeps the chosen one where the language has it", async () => {
  const th = [{ id: "7:Songkran", gender: "male", sample: null }, { id: "1:Mark - Natural", gender: "male", sample: null }];
  const h = harness({ ...persoRoutes({ chars: 7, credits: { 7: 0.014 } }),
    "GET /api/voice/perso/voices?language=th": () => [200, { voices: [th[0]] }], "GET /api/voice/perso/voices?language=en": () => [200, { voices: th }] });
  await h.screen.start("ko");
  h.$("voiceModel").listeners.change[0]({ target: { value: "perso" } });
  await settle();
  const chosen = () => (/class="voice-voice on" data-voice="([^"]+)"/.exec(h.$("voiceVoices").innerHTML) || [])[1];
  assert.equal(chosen(), "19:Jessica");
  h.$("voiceLang").listeners.change[0]({ target: { value: "th" } });
  await settle();
  assert.equal(chosen(), "7:Songkran", "Thai has no Jessica: its own first, not Korean's");
  h.$("voiceVoices").listeners.click[0]({ target: { closest: (sel) => (sel === "[data-voice]" ? { dataset: { voice: "7:Songkran" } } : null) } });
  h.$("voiceLang").listeners.change[0]({ target: { value: "en" } });
  await settle();
  assert.equal(chosen(), "7:Songkran", "English has that voice too: it stays");
});

test("a script keeps its Perso voice chosen in the list when Perso names that voice differently now", async () => {
  const made = { ...job("done", 2), voice_model: "perso", voice_name: "19:Jessica Anne" };   // the list says "19:Jessica"
  const h = harness({ ...persoRoutes({ chars: 7, credits: { 7: 0.014 } }), "GET /api/voice/v1": () => [200, made] });
  await h.screen.open("v1");
  await settle();
  assert.match(h.$("voiceVoices").innerHTML, /class="voice-voice on" data-voice="19:Jessica"/);
  assert.doesNotMatch(h.$("voiceVoices").innerHTML, /class="voice-voice on" data-voice="1:Mark"/);
});

test("a line made on its own leaves a step, with the credits Perso quoted; one that fails says why in a word", async () => {
  const made = { ...job("done", 2), voice_model: "perso", voice_name: "19:Jessica" };
  let fail = false;
  const h = harness({ ...persoRoutes({ chars: 7, credits: { 7: 2.4 } }), "GET /api/voice/v1": () => [200, made],
    "POST /api/voice/v1/lines/2/make": () => (fail ? [500, { detail: "boom" }] : [200, made]) });
  await h.screen.open("v1");
  await settle();
  const row = { dataset: { n: "2" } };
  const press = () => h.$("voiceLines").listeners.click[0]({ target: { disabled: false, closest: (sel) => (sel === "[data-n]" || sel === "[data-make]" ? row : null) } });
  press();
  await settle();
  fail = true;
  press();
  await settle();
  assert.deepEqual(h.records, [
    ["lines_remade", { what: "voice", mode: "perso", lines: 1, outcome: "done", voice: "perso", credits: 2 }],
    ["lines_remade", { what: "voice", mode: "perso", lines: 1, outcome: "failed", reason: "engine-500", voice: "perso" }],
  ]);
});

test("Save wav is a step of the export tool from the voice page, done or failed", async () => {
  let fail = false;
  const h = harness({ "GET /api/voice/models": () => [200, { models: MODELS }], "GET /api/voice/v1": () => [200, job("done", 2)],
    "POST /api/voice/v1/save": () => (fail ? [500, { detail: "disk" }] : [200, { path: "/x/v.wav" }]) });
  await h.screen.start("ko");
  await h.screen.open("v1");
  h.$("voiceSaveWav").click();
  await settle();
  fail = true;
  h.$("voiceSaveWav").click();
  await settle();
  assert.deepEqual(h.records, [
    ["tool_started", { tool: "export", from: "voice", files: 1 }], ["tool_finished", { tool: "export", outcome: "done", files: 1 }],
    ["tool_started", { tool: "export", from: "voice", files: 1 }], ["tool_finished", { tool: "export", outcome: "failed", files: 0 }],
  ]);
});

test("Make all with Perso's model says what Perso quoted when the run is done; a refusal to start says why", async () => {
  const answers = [{ ...job("running", 0), voice_model: "perso", voice_name: "19:Jessica" }, { ...job("done", 2), voice_model: "perso", voice_name: "19:Jessica" }];
  const h = harness({ ...persoRoutes({ chars: 14, credits: { 14: 5 } }), "POST /api/voice": () => [200, { job_id: "v1" }], "GET /api/voice/v1": () => [200, answers.shift()] });
  await h.screen.start("ko");
  h.$("voiceModel").listeners.change[0]({ target: { value: "perso" } });
  await settle();
  h.$("voiceText").value = "Line 1. Line 2.";
  h.$("voiceText").listeners.input[0]();
  h.waits.pop()();   // the price is asked once the typing rests
  await settle();
  h.$("voiceMake").click();
  await settle();
  h.waits.pop()();   // the run's next look, a second later
  await settle();
  assert.deepEqual(h.records.map(([name, props]) => [name, props.outcome, props.credits, props.mode]),
    [["tool_started", undefined, undefined, "perso"], ["tool_finished", "done", 5, "perso"]]);
});
