// The New project dialog paints real elements and asks the engine for the
// saved defaults, so the tests hand it a paper-thin page: elements that are
// plain objects, a document that makes more of them, and a fetch that answers
// from a script. What is asserted is what the user would see (the dialog open,
// the names in the target dropdown, the trim readout) and what a dub would be
// started with (readOptions' object, field for field).
//
// Run with: node --test ui/src/newProject.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initNewProjectUi, lengthLine } from "./newProject.mjs";
import { LANGUAGES } from "./dubApi.mjs";
import { loadTable, setLanguage } from "./i18n.mjs";
import { readRemembered, rememberChoice } from "./rememberedChoices.mjs";

function makeEl(id) {
  const classes = new Set();
  return {
    id, textContent: "", className: "", value: "", max: "", title: "",
    src: "", hidden: false, disabled: false, muted: true, paused: true,
    ended: false, currentTime: 0, duration: 0, clientWidth: 600,
    style: {}, dataset: {}, children: [], listeners: {}, attrs: {},
    // The dialog empties boxes with innerHTML = ""; nothing reads one back.
    set innerHTML(v) { this.html = v; if (v === "") this.children = []; },
    get innerHTML() { return this.html || ""; },
    get options() { return this.children; },
    // The real page finds an <option> by value; the fake list is small enough
    // to walk, and the selector is the only one this file ever writes.
    querySelector: function (sel) {
      const m = /^option\[value="(.*)"\]$/.exec(sel);
      return m ? this.children.find((o) => o.value === m[1]) || null : null;
    },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    getBoundingClientRect: () => ({ left: 0, width: 600 }),
    setAttribute: function (k, v) { this.attrs[k] = v; },
    removeAttribute: function (k) { delete this.attrs[k]; },
    load: function () { this.loaded = (this.loaded || 0) + 1; },
    appendChild: function (kid) { this.children.push(kid); },
    append: function (...kids) { this.children.push(...kids); },
    // restoreOptionsHome/moveOptionsInto (newProject.mjs) move a fixed few
    // elements around a page that, in these tests, never actually nests them --
    // only that the move does not throw matters here.
    insertBefore: function (kid) { this.children.push(kid); return kid; },
    addEventListener: function (ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    removeEventListener: function (ev, fn) {
      this.listeners[ev] = (this.listeners[ev] || []).filter((f) => f !== fn);
    },
    fire: async function (ev, arg) { for (const fn of [...(this.listeners[ev] || [])]) await fn(arg); },
    // What the page's own code fires (the Processing halves fire the select's change).
    dispatchEvent: function (ev) { for (const fn of [...(this.listeners[ev.type] || [])]) fn(ev); return true; },
  };
}

/** The browser's own storage, a Map underneath. One shared by two harnesses
    is the app being closed and opened again. */
function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
}

/** A page, a fetch log and the callbacks the dialog reaches out through. */
function harness({ responses = {}, storage = memoryStorage(), pickedFolder, persoSpace,
                   modelRow, getVoiceModel, cancelVoiceModel, askChatgptSignIn } = {}) {
  const els = new Map();
  const $ = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  const state = { newProject: null, linkProbe: null };
  const log = { calls: [], requests: [], docKeydown: [], hints: 0, dubMode: 0, engines: 0,
                started: 0, closed: 0, picked: 0, played: [], cancelled: [], erased: [] };

  const real = { fetch: globalThis.fetch, document: globalThis.document, URL: globalThis.URL,
                 setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  // The dialog asks how far along a download is once a second. The tests hold
  // that tick themselves -- log.tick() is one second going by -- so nothing
  // waits on a real clock and no test leaves a timer running behind it.
  let ticks = new Map(), nextTick = 1;
  globalThis.setInterval = (fn) => { ticks.set(nextTick, fn); return nextTick++; };
  globalThis.clearInterval = (id) => { ticks.delete(id); };
  log.tick = async () => { for (const fn of [...ticks.values()]) await fn(); };
  log.ticking = () => ticks.size;
  globalThis.document = {
    createElement: (tag) => makeEl(tag),
    addEventListener: (ev, fn) => { if (ev === "keydown") log.docKeydown.push(fn); },
  };
  globalThis.URL = {
    createObjectURL: () => "blob:fake",
    revokeObjectURL: (u) => log.calls.push(`revoke ${u}`),
  };
  // The method and the body come along now: the download routes are POSTs, and
  // what a Save clip asked for is the whole point of that button.
  globalThis.fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    log.calls.push(`${method} ${url}`);
    log.requests.push({ url, method, body: init.body });
    const r = responses[url];
    if (typeof r === "function") return r(url, init);
    return r ?? { ok: true, json: async () => ({}) };
  };
  log.restore = () => {
    globalThis.fetch = real.fetch;
    globalThis.document = real.document;
    globalThis.URL = real.URL;
    globalThis.setInterval = real.setInterval;
    globalThis.clearInterval = real.clearInterval;
  };

  const api = initNewProjectUi({
    $, state,
    onStart: () => { log.started += 1; },
    applyEngineAvailability: () => { log.engines += 1; },
    updateEngineHints: () => { log.hints += 1; },
    paintDubMode: () => { log.dubMode += 1; },
    playRange: (v, a, b) => { log.played.push([a, b]); return Promise.resolve(); },
    cancelRange: (v) => { log.cancelled.push(v.id); },
    labelPx: () => 58,
    onClosed: () => { log.closed += 1; },
    onPickFile: () => { log.picked += 1; },
    onErase: (source) => { log.erased.push(source); },
    storage,
    pickedFolder,
    ...(persoSpace ? { persoSpace } : {}),
    ...(modelRow ? { modelRow, getVoiceModel, cancelVoiceModel } : {}),
    ...(askChatgptSignIn ? { askChatgptSignIn } : {}),
  });
  return { $, api, state, log };
}

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
// Advanced options, the toggle under the languages (owner, 2026-11-18): open
// is Advanced, closed is Default. Each press starts from the other state, so
// a press that did nothing cannot pass for one.
async function openAdvanced(h) {
  assert.equal(h.$("advancedToggle").attrs["aria-expanded"], "false", "the toggle is closed before it is opened");
  await h.$("advancedToggle").fire("click");
}
async function closeAdvanced(h) {
  assert.equal(h.$("advancedToggle").attrs["aria-expanded"], "true", "the toggle is open before it is closed");
  await h.$("advancedToggle").fire("click");
}
const bad = (status, detail) => ({ ok: false, status, json: async () => ({ detail }) });
// A link's dialog with the holding area answering: POST /api/downloads hands
// back id "d1", and every tick of the clock reads the next record in `steps`
// (the last one repeats).
function linkHarness(steps, extra = {}, more = {}) {
  let at = 0;
  return harness({ ...more, responses: {
    "/api/downloads": () => ok({ id: "d1" }),
    "/api/downloads/d1": () => ok({ id: "d1", url: "https://x/y",
                                    ...steps[Math.min(at++, steps.length - 1)] }),
    ...extra,
  } });
}
const PROBE = { url: "https://x/y", title: "A talk", duration_sec: 90 };
// The Advanced-options dropdowns as the markup ships them, so loadSavedDefaults
// has real options to find (or fail to find).
function fillAdvanced($) {
  const opts = {
    dubModeSelect: ["local", "perso"],
    sepSelect: ["local", "perso"],
    sttSelect: ["local", "perso"],
    translateSelect: ["hunyuan", "gemma", "gemini", "chatgpt"],
    qualitySelect: ["fast", "high"],
    voiceSelect: ["qwen3", "moss"],
  };
  for (const [id, values] of Object.entries(opts)) {
    const sel = $(id);
    for (const v of values) { const o = makeEl("option"); o.value = v; sel.appendChild(o); }
    sel.value = values[0];
  }
}

// -- the two dropdowns the dialog fills for itself -------------------------

test("the language dropdowns are filled from LANGUAGES, names without flags", (t) => {
  const h = harness();
  t.after(h.log.restore);

  assert.equal(h.$("sourceLangSelect").children.length, 10);
  assert.equal(h.$("targetLangSelect").children.length, 10);
  assert.equal(h.$("sourceLangSelect").children[0].textContent, "English");
  assert.equal(h.$("targetLangSelect").children[0].textContent, "English");
  // English is the target's default; the source keeps its markup's Auto-detect.
  assert.equal(h.$("targetLangSelect").children[0].selected, true);
  assert.ok(!h.$("sourceLangSelect").children.some((o) => o.selected));
});

// -- opening ---------------------------------------------------------------

test("openNewProject on a link sets state.newProject and opens the overlay", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  const probe = { url: "https://x/y", title: "A talk", duration_sec: 90, thumbnail_url: "https://x/t.jpg" };

  h.api.openNewProject({ probe });

  assert.deepEqual(h.state.newProject,
    { file: null, files: null, probe, trim: null, downloadId: null,
      title: "" });
  assert.equal(h.$("projectOverlay").classList.contains("open"), true);
  assert.equal(h.$("projectTitle").textContent, "New project");
  // A link has no video to scrub -- a still, a length, and no trim bar.
  assert.equal(h.$("projectVideo").hidden, true);
  assert.equal(h.$("projectThumb").style.backgroundImage, "url(https://x/t.jpg)");
  assert.equal(h.$("projectDur").textContent, "01:30");
  assert.equal(h.$("trimBox").innerHTML, "");
});

test("a link over 30 minutes shows the long-video note; a short one hides it", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.openNewProject({ probe: { url: "https://x/y", title: "Long", duration_sec: 1900 } });
  assert.equal(h.$("projectDur").textContent, "31:40");
  assert.equal(h.$("projectLongHint").hidden, false);
  h.api.openNewProject({ probe: { url: "https://x/z", title: "Short", duration_sec: 90 } });
  assert.equal(h.$("projectLongHint").hidden, true);
});

test("openNewProject on one file plays it from memory and clears the last error", (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.openNewProject({ file: { name: "a.mp4" } });

  assert.equal(h.state.newProject.file.name, "a.mp4");
  assert.equal(h.state.newProject.files, null);
  assert.equal(h.$("projectVideo").hidden, false);
  assert.equal(h.$("projectVideo").src, "blob:fake");
  assert.equal(h.$("projectReplace").hidden, false);
  assert.equal(h.$("projectError").textContent, "");
});

test("several files are one dialog: the batch title, no Replace, no trim bar", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  const files = [{ name: "a.mp4" }, { name: "b.mp4" }, { name: "c.mp4" }];

  h.api.openNewProject({ files });
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");

  assert.equal(h.$("projectTitle").textContent, "New project · 3 videos");
  // Replace picks ONE file, which would silently drop the rest of the batch.
  assert.equal(h.$("projectReplace").hidden, true);
  // Said once, in the title: not on the picture and not in the foot.
  assert.equal(h.$("projectDur").textContent, "");
  // A cut made on the first video would mean nothing to the others.
  assert.equal(h.$("trimBox").innerHTML, "");
});

// Dubbing takes audio files too, and a batch may hold either kind: told by
// the end of each name, as at the ways in (ui/src/mediaKind.mjs).
test("a batch with audio files in it counts files, and asks nothing about a picture", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  const files = [{ name: "a.wav" }, { name: "b.FLAC" }, { name: "c.mp3" }, { name: "d.m4a" }];

  h.api.openNewProject({ files });
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");

  assert.equal(h.$("projectTitle").textContent, "New project · 4 files");
  assert.equal(h.state.newProject.files, files, "every one of them is what Start dubs");
  // No cut, no clip to save and nothing to erase subtitles from; Start is on.
  assert.equal(h.$("trimBox").innerHTML, "");
  assert.equal(h.$("saveClipBtn").disabled, true);
  assert.equal(h.$("eraseBtn").disabled, true);
  await tick();   // Start waits for the starting choices
  assert.equal(h.$("startBtn").disabled, false);
  // Nothing is sent before Start: the app says what each file is when it arrives.
  assert.deepEqual(h.log.calls.filter((c) => /\/api\/(downloads|media)/.test(c)), []);

  // One audio file among videos is enough: they are not all videos.
  h.api.openNewProject({ files: [{ name: "a.mp4" }, { name: "b.mov" }, { name: "c.wav" }] });
  assert.equal(h.$("projectTitle").textContent, "New project · 3 files");
  h.api.openNewProject({ files: [{ name: "a.mp4" }, { name: "b.MOV" }] });
  assert.equal(h.$("projectTitle").textContent, "New project · 2 videos");
});

// The owner's capture (2026-11-13): three audio files, and the box on the
// left was plain black. A sound has no picture; the finished screen's box
// says so with the sound sign and the word, and so does this one.
test("a batch with no video in it shows the Audio sign in the box, and one with a video shows its first video", (t) => {
  const h = harness();
  t.after(h.log.restore);
  globalThis.URL.createObjectURL = (file) => `blob:${file.name}`;
  const thumb = h.$("projectThumb");

  h.api.openNewProject({ files: [{ name: "a.wav" }, { name: "b.MP3" }, { name: "c.m4a" }] });
  assert.equal(thumb.classList.contains("audio"), true);

  // A sound first and videos after it: the first video is the picture there is.
  h.api.openNewProject({ files: [{ name: "a.wav" }, { name: "b.mp4" }, { name: "c.mov" }] });
  assert.equal(thumb.classList.contains("audio"), false);
  assert.equal(h.$("projectVideo").src, "blob:b.mp4");
  assert.equal(h.state.newProject.file.name, "a.wav", "what Start dubs is as it was");

  // Videos alone, as before: the first one.
  h.api.openNewProject({ files: [{ name: "a.mp4" }, { name: "b.mov" }] });
  assert.equal(thumb.classList.contains("audio"), false);
  assert.equal(h.$("projectVideo").src, "blob:a.mp4");

  // The sign does not outlive its batch: a link's still is a picture.
  h.api.openNewProject({ files: [{ name: "a.wav" }, { name: "b.wav" }] });
  assert.equal(thumb.classList.contains("audio"), true);
  h.api.openNewProject({ probe: { url: "https://x/y", title: "Clip", duration_sec: 90 } });
  assert.equal(thumb.classList.contains("audio"), false);
});

test("in Korean that batch is 파일 4개", async (t) => {
  await inKorean(t);
  const h = harness();
  t.after(h.log.restore);
  h.api.openNewProject({ files: [{ name: "a.wav" }, { name: "b.flac" }, { name: "c.mp3" }, { name: "d.m4a" }] });
  assert.equal(h.$("projectTitle").textContent, "새 프로젝트 · 파일 4개");
});

test("opening re-reads the saved defaults, then repaints hints, mode and greying", async (t) => {
  const h = harness({ responses: { "/api/setup": ok({ defaults: {} }) } });
  t.after(h.log.restore);

  h.api.openNewProject({ probe: { url: "u", title: "t" } });
  await new Promise((r) => setTimeout(r, 0));

  assert.ok(h.log.calls.includes("GET /api/setup"));
  assert.equal(h.log.hints, 1);
  assert.equal(h.log.dubMode, 1);
  assert.equal(h.log.engines, 1);
});

// -- the trim bar ----------------------------------------------------------

// The trim box exactly as the page drew it before this file existed
// (`git show 72b709a:static/index.html`, renderTrim, for duration 30). Every
// line below the template's first is HTML the browser receives, so its leading
// spaces are output, not layout: this pins them the way scriptTable.test.mjs
// and timeline.test.mjs pin theirs, so the next re-indent of the module cannot
// quietly change what is on screen.
const TRIM_BOX =
  '\n' +
  '    <div class="trim-row">\n' +
  '      <button class="trim-play" id="trimPlay" type="button" title="Play the selected part" aria-label="Play the selected part">\n' +
  '        <svg class="ico-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5.5v13l10.5-6.5z"/></svg>\n' +
  '        <svg class="ico-pause" viewBox="0 0 18 18" aria-hidden="true"><rect x="5" y="3" width="3" height="12" rx="1"/><rect x="10" y="3" width="3" height="12" rx="1"/></svg>\n' +
  '      </button>\n' +
  '      <span class="trim-label">Trim</span>\n' +
  '      <span class="trim-read" id="trimRead"></span>\n' +
  '    </div>\n' +
  '    <div class="trim-scale" id="trimScale">\n' +
  '      <div class="trim-bar">\n' +
  '        <div class="trim-hatch" id="trimHatchStart" style="left: 0"></div>\n' +
  '        <div class="trim-hatch" id="trimHatchEnd" style="right: 0"></div>\n' +
  '        <div class="trim-sel" id="trimSel"></div>\n' +
  '        <input type="range" class="trim-range" id="trimStart" data-press="trim_start" min="0" step="0.1" aria-label="Trim start">\n' +
  '        <input type="range" class="trim-range" id="trimEnd" data-press="trim_end" min="0" step="0.1" aria-label="Trim end">\n' +
  '        <div class="trim-head" id="trimHead" hidden><i></i></div>\n' +
  '      </div>\n' +
  '      <div class="trim-ruler" id="trimRuler"></div>\n' +
  '    </div>';

test("the trim box is byte for byte the box the page drew before this file existed", async (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.openNewProject({ file: { name: "a.mp4" } });
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");

  assert.equal(h.$("trimBox").innerHTML, TRIM_BOX);
});

test("a file's length draws the trim bar and its readout", async (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.openNewProject({ file: { name: "a.mp4" } });
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");

  assert.equal(h.$("projectDur").textContent, "00:30");
  assert.match(h.$("trimBox").innerHTML, /id="trimStart"/);
  assert.equal(h.$("trimStart").value, "0");
  assert.equal(h.$("trimEnd").value, "30");
  assert.equal(h.$("trimEnd").max, "30");
  assert.equal(h.$("trimRead").textContent,
    "00:00:00.0 – 00:00:30.0 · 00:30 of 00:30");
  // Both handles at the ends is not a trim: nothing goes on the wire.
  assert.equal(h.state.newProject.trim, null);
});

test("dragging the end handle in writes the range onto state.newProject", async (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.openNewProject({ file: { name: "a.mp4" } });
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");
  h.$("trimEnd").value = "20";
  await h.$("trimEnd").fire("input");

  assert.deepEqual(h.state.newProject.trim, { start: 0, end: 20 });
  assert.equal(h.$("trimRead").textContent,
    "00:00:00.0 – 00:00:20.0 · 00:20 of 00:30");
});

test("a length too short to scrub draws no bar at all", async (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.openNewProject({ file: { name: "a.mp4" } });
  h.$("projectVideo").duration = 0.4;
  await h.$("projectVideo").fire("loadedmetadata");

  assert.equal(h.$("trimBox").innerHTML, "");
});

// -- the held video: a link fetched, a file copied --------------------------

test("a pasted link is fetched the moment the dialog opens, and the row counts it down", async (t) => {
  const h = linkHarness([{ status: "downloading", percent: 43 }]);
  t.after(h.log.restore);

  h.api.openNewProject({ probe: PROBE });
  await new Promise((r) => setTimeout(r, 0));

  assert.ok(h.log.calls.includes("POST /api/downloads"));
  assert.equal(h.$("dlRow").hidden, false);
  // Nothing can be done to a video that is not on this computer yet.
  assert.equal(h.$("startBtn").disabled, true);
  assert.equal(h.$("saveClipBtn").disabled, true);
  assert.equal(h.$("eraseBtn").disabled, true);

  await h.log.tick();

  assert.equal(h.$("dlPercent").textContent, "43%");
  assert.equal(h.$("dlFill").style.width, "43%");
});

test("when the file has landed it plays from the app and gets a trim bar", async (t) => {
  const h = linkHarness([{ status: "downloading", percent: 20 }, { status: "ready", percent: 100 }]);
  t.after(h.log.restore);
  h.api.openNewProject({ probe: PROBE });
  await new Promise((r) => setTimeout(r, 0));

  await h.log.tick();
  await h.log.tick();

  assert.equal(h.$("dlRow").hidden, true, "the row goes rather than sitting at 100%");
  assert.equal(h.$("projectVideo").hidden, false);
  assert.equal(h.$("projectVideo").src, "/api/downloads/d1/video");
  assert.equal(h.state.newProject.downloadId, "d1");
  assert.equal(h.api.readOptions().downloadId, "d1");
  assert.equal(h.$("startBtn").disabled, false);
  assert.equal(h.$("saveClipBtn").disabled, false);
  assert.equal(h.$("eraseBtn").disabled, false);
  assert.equal(h.log.ticking(), 0, "nothing left to ask about");

  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");

  assert.equal(h.$("projectDur").textContent, "00:30");
  assert.match(h.$("trimBox").innerHTML, /id="trimStart"/);
});

// Coming back from the erase screen: the dialog is opened again on the video
// the app is already holding, and the handles have to be where they were left
// -- a trim thrown away on the way out is a cut the user has to make twice
// (user, 2026-09-09).
test("reopening the dialog on a held video puts the trim handles back", async (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.openNewProject({ downloadId: "d1", title: "clip", trim: { start: 5, end: 20 } });
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");

  assert.equal(h.$("projectVideo").src, "/api/downloads/d1/video");
  assert.equal(h.$("trimStart").value, "5");
  assert.equal(h.$("trimEnd").value, "20");
  assert.deepEqual(h.state.newProject.trim, { start: 5, end: 20 });
});

test("a fetch that fails says why on the dialog's own line and stops asking", async (t) => {
  const h = linkHarness([{ status: "failed", error: "This video is private." }]);
  t.after(h.log.restore);
  h.api.openNewProject({ probe: PROBE });
  await new Promise((r) => setTimeout(r, 0));

  await h.log.tick();

  assert.equal(h.$("projectError").textContent, "This video is private.");
  assert.equal(h.$("dlRow").hidden, true);
  assert.equal(h.log.ticking(), 0);
  assert.equal(h.$("startBtn").disabled, true);
});

test("closing the dialog stops watching the download", async (t) => {
  const h = linkHarness([{ status: "downloading", percent: 10 }]);
  t.after(h.log.restore);
  h.api.openNewProject({ probe: PROBE });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.log.ticking(), 1);

  h.api.closeNewProject();

  assert.equal(h.log.ticking(), 0);
});

test("the same link is played from the copy already held, not fetched again", async (t) => {
  const h = linkHarness([{ status: "ready", percent: 100 }]);
  t.after(h.log.restore);
  h.api.openNewProject({ probe: PROBE });
  await new Promise((r) => setTimeout(r, 0));
  await h.log.tick();
  h.api.closeNewProject();
  const fetches = h.log.calls.filter((c) => c === "POST /api/downloads").length;

  h.api.openNewProject({ probe: PROBE });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(h.log.calls.filter((c) => c === "POST /api/downloads").length, fetches);
  assert.equal(h.state.newProject.downloadId, "d1");
  assert.equal(h.$("projectVideo").src, "/api/downloads/d1/video");
});

test("a dropped file is copied into the holding area behind the video it is already playing", async (t) => {
  const h = harness({ responses: { "/api/downloads/upload": () => ok({ id: "u9", status: "ready" }) } });
  t.after(h.log.restore);
  const file = { name: "a.mp4" };

  h.api.openNewProject({ file });
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");
  await new Promise((r) => setTimeout(r, 0));

  const up = h.log.requests.find((r) => r.url === "/api/downloads/upload");
  assert.equal(up.method, "POST");
  assert.equal(up.body.get("duration_sec"), "30");
  assert.equal(h.state.newProject.downloadId, "u9");
  assert.equal(h.$("saveClipBtn").disabled, false);
  // Nothing on screen waited for the copy: no progress row, and the video has
  // been playing from memory the whole time.
  assert.equal(h.$("dlRow").hidden, true);
  assert.equal(h.$("projectVideo").src, "blob:fake");
});

test("a copy that will not upload leaves the file itself to be dubbed", async (t) => {
  const h = harness({ responses: { "/api/downloads/upload": () => bad(500, "No room on the disk.") } });
  t.after(h.log.restore);
  const file = { name: "a.mp4" };

  h.api.openNewProject({ file });
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(h.state.newProject.downloadId, null);
  assert.equal(h.api.readOptions().video, file);
  // The two that need the copy stay off; the dub carries the file as it always did.
  assert.equal(h.$("saveClipBtn").disabled, true);
  assert.equal(h.$("startBtn").disabled, false);
  assert.equal(h.$("projectError").textContent, "", "a quiet copy fails quietly");
});

// -- Save clip and Erase subtitles ------------------------------------------

/** A dialog whose link has landed, with the trim bar drawn for a 30s video. */
async function readyDialog(extra = {}, more = {}) {
  const h = linkHarness([{ status: "ready", percent: 100 }], extra, more);
  h.api.openNewProject({ probe: PROBE });
  await new Promise((r) => setTimeout(r, 0));
  await h.log.tick();
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");
  return h;
}

test("Save clip sends the chosen stretch, then says where the file went", async (t) => {
  const h = await readyDialog({
    "/api/downloads/d1/save": () => ok({ path: "/Users/x/Downloads/A talk (0s-20s).mp4", seconds: 20 }),
  });
  t.after(h.log.restore);
  h.$("trimEnd").value = "20";
  await h.$("trimEnd").fire("input");

  await h.$("saveClipBtn").fire("click");

  const save = h.log.requests.find((r) => r.url === "/api/downloads/d1/save");
  assert.equal(save.method, "POST");
  assert.deepEqual(JSON.parse(save.body), { start: 0, end: 20 });
  assert.equal(h.$("projectSaved").textContent, "Saved to Downloads");
  // The button is itself again, so another stretch can be cut straight away.
  assert.equal(h.$("saveClipBtn").textContent, "Save clip");
  assert.equal(h.$("saveClipBtn").disabled, false);
});

test("Save clip with the handles at the ends asks for the whole video", async (t) => {
  const h = await readyDialog({ "/api/downloads/d1/save": () => ok({ path: "/Users/x/Downloads/A talk.mp4", seconds: 30 }) });
  t.after(h.log.restore);

  await h.$("saveClipBtn").fire("click");

  const save = h.log.requests.find((r) => r.url === "/api/downloads/d1/save");
  assert.deepEqual(JSON.parse(save.body), {});
  assert.equal(h.$("projectSaved").textContent, "Saved to Downloads");
});

// The folder the Download dialog's Change picked (owner, 2026-10-22): the app
// saves the clip there, and the line names it as it names Downloads.
test("Save clip names the folder picked for downloads by its own name", async (t) => {
  const h = await readyDialog({
    "/api/downloads/d1/save": () => ok({ path: "/Volumes/Work SSD/2026-10-22/A talk/A talk.mp4", seconds: 30 }),
  }, { pickedFolder: async () => "/Volumes/Work SSD" });
  t.after(h.log.restore);

  await h.$("saveClipBtn").fire("click");

  assert.equal(h.$("projectSaved").textContent, "Saved to Work SSD / 2026-10-22 / A talk");
});

test("a clip that cannot be saved says so on the red line, and claims nothing", async (t) => {
  const h = await readyDialog({ "/api/downloads/d1/save": () => bad(503, "ffmpeg could not cut this video.") });
  t.after(h.log.restore);

  await h.$("saveClipBtn").fire("click");

  assert.equal(h.$("projectError").textContent, "ffmpeg could not cut this video.");
  assert.equal(h.$("projectSaved").textContent, "");
  assert.equal(h.$("saveClipBtn").textContent, "Save clip");
  assert.equal(h.$("saveClipBtn").disabled, false);
});

test("Erase subtitles hands the held video over and gets out of the way", async (t) => {
  const h = await readyDialog();
  t.after(h.log.restore);

  await h.$("eraseBtn").fire("click");

  assert.deepEqual(h.log.erased,
    [{ downloadId: "d1", title: "A talk", duration_sec: 30, trim: null }]);
  assert.equal(h.$("projectOverlay").classList.contains("open"), false);
  assert.equal(h.state.newProject, null);
});

test("and the part the handles kept goes with it", async (t) => {
  const h = await readyDialog();
  t.after(h.log.restore);

  h.state.newProject.trim = { start: 2, end: 12 };
  await h.$("eraseBtn").fire("click");

  assert.deepEqual(h.log.erased,
    [{ downloadId: "d1", title: "A talk", duration_sec: 30, trim: { start: 2, end: 12 } }]);
});

test("the choices made before Erase subtitles are still there on the way back", async (t) => {
  // Reopening starts the dropdowns on the saved defaults: Whisper, chosen a
  // moment ago, came back as Perso API and the dub spent credits (2026-09-29).
  const h = await readyDialog({ "/api/setup": () => ok({ defaults: {
    stt: "perso", translator: "hunyuan", voice_quality: "fast" } }) });
  t.after(h.log.restore);
  fillAdvanced(h.$);
  h.$("sttSelect").value = "local";
  h.$("translateSelect").value = "gemma";
  h.$("qualitySelect").value = "high";

  await h.$("eraseBtn").fire("click");
  h.api.openNewProject({ downloadId: "d1", title: "A talk", duration_sec: 30, fromErase: true });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(h.$("sttSelect").value, "local");
  assert.equal(h.$("translateSelect").value, "gemma");
  assert.equal(h.$("qualitySelect").value, "high");

  // Any other way in starts again, a held video too: leaving the erase
  // screen for home must not carry the choices to the next video. Nothing
  // remembered, it starts on Default's models (design 5.2).
  h.$("sttSelect").value = "local";
  await h.$("eraseBtn").fire("click");
  h.api.openNewProject({ downloadId: "d2", title: "Another" });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.$("translateSelect").value, "hunyuan");
  assert.equal(h.$("qualitySelect").value, "fast");
});

// -- the saved defaults ----------------------------------------------------

test("loadSavedDefaults picks the saved value of every dropdown that has it", async (t) => {
  const h = harness({ responses: { "/api/setup": ok({ defaults: {
    dub_mode: "perso", separation: "perso", stt: "perso",
    translator: "gemini", voice_quality: "high",
  }, saved: ["dub_mode"] }) } });
  t.after(h.log.restore);
  fillAdvanced(h.$);

  await h.api.loadSavedDefaults();

  assert.equal(h.$("dubModeSelect").value, "perso");
  assert.equal(h.$("sepSelect").value, "perso");
  assert.equal(h.$("sttSelect").value, "perso");
  assert.equal(h.$("translateSelect").value, "gemini");
  assert.equal(h.$("qualitySelect").value, "high");
});

test("a saved value no dropdown offers is ignored, and so is an empty one", async (t) => {
  const h = harness({ responses: { "/api/setup": ok({ defaults: {
    translator: "gemma-4", voice_quality: "", dub_mode: "perso",
  }, saved: ["dub_mode"] }) } });
  t.after(h.log.restore);
  fillAdvanced(h.$);

  await h.api.loadSavedDefaults();

  // A model that was renamed, or one this build never shipped, must not
  // silently blank the dropdown it was saved for.
  assert.equal(h.$("translateSelect").value, "hunyuan");
  assert.equal(h.$("qualitySelect").value, "fast");
  assert.equal(h.$("dubModeSelect").value, "perso");
});

test("an engine that will not answer leaves the form on its shipped defaults", async (t) => {
  const h = harness({ responses: { "/api/setup": () => { throw new Error("down"); } } });
  t.after(h.log.restore);
  fillAdvanced(h.$);

  await h.api.loadSavedDefaults();

  assert.equal(h.$("dubModeSelect").value, "local");
  assert.equal(h.$("translateSelect").value, "hunyuan");
});

// -- what a dub is started with -------------------------------------------

test("readOptions hands back the whole form, field for field", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  await new Promise((r) => setTimeout(r, 0));   // the language lists have been asked for
  // Advanced: the face whose rows are all on show, the speaker count with them
  // (Default sends auto-detect, design 5.2).
  await openAdvanced(h);
  const file = { name: "a.mp4" };
  h.state.newProject = { file, files: null, probe: null, trim: { start: 1, end: 9 } };
  h.$("sourceLangSelect").value = "ko";
  h.$("targetLangSelect").value = "en";
  h.$("sttSelect").value = "local";
  h.$("sepSelect").value = "perso";
  h.$("dubModeSelect").value = "local";
  h.$("qualitySelect").value = "high";
  h.$("numSpeakers").value = "2";
  h.$("translateSelect").value = "gemini";
  h.$("voiceSelect").value = "qwen3";

  assert.deepEqual(h.api.readOptions(), {
    video: file,
    sourceUrl: null,
    downloadId: null,
    sourceLang: "ko",
    targetLang: "en",
    sttEngine: "local",
    sepEngine: "perso",
    dubMode: "local",
    // What the Dubbing model row would select, nobody having chosen one; only
    // a Perso dubbing sends it.
    persoModel: "LINNET_4_LITE",
    qualityMode: "high",
    numSpeakers: 2,
    translateEngine: "gemini",
    ttsEngine: "qwen3",
    // The list the target was picked from (the model's ten until the app
    // answers /api/languages; this harness answers nothing useful).
    languages: LANGUAGES.map((l) => ({ id: l.code, code: l.code, name: l.name, tag: null })),
    project: undefined,
    trim: { start: 1, end: 9 },
  });
});

test("a link's readOptions carries its URL and title instead of a file", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.state.newProject = { file: null, files: null, trim: null,
                         probe: { url: "https://x/y", title: "A talk" } };

  const o = h.api.readOptions();

  assert.equal(o.video, null);
  assert.equal(o.sourceUrl, "https://x/y");
  assert.equal(o.project, "A talk");
  assert.equal(o.trim, null);
});

test("an empty speaker count is left out, not sent as zero", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.$("numSpeakers").value = "";

  assert.equal(h.api.readOptions().numSpeakers, undefined);
});

test("readOptions on an empty dialog answers with no source at all", (t) => {
  const h = harness();
  t.after(h.log.restore);

  const o = h.api.readOptions();

  assert.equal(o.video, null);
  assert.equal(o.sourceUrl, null);
  assert.equal(o.project, undefined);
});

// -- closing ---------------------------------------------------------------

test("closing hides the dialog, drops the pending video and clears the source", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.openNewProject({ file: { name: "a.mp4" } });

  h.api.closeNewProject();

  assert.equal(h.$("projectOverlay").classList.contains("open"), false);
  assert.equal(h.state.newProject, null);
  assert.equal(h.log.closed, 1);
  // The object URL the dropped file was played from is handed back.
  assert.ok(h.log.calls.includes("revoke blob:fake"));
  assert.equal(h.$("projectVideo").attrs.src, undefined);
});

test("the X closes it", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.openNewProject({ probe: { url: "u", title: "t" } });

  h.$("projectOverlay").fire("dismiss");   // the X, Escape or a press outside (ui/src/escapeKey.mjs)

  assert.equal(h.$("projectOverlay").classList.contains("open"), false);
});

test("Escape closes the dialog only while it is open", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  const esc = { key: "Escape" };

  for (const fn of h.log.docKeydown) await fn(esc);
  assert.equal(h.log.closed, 0, "nothing to close, nothing cleared");

  h.api.openNewProject({ probe: { url: "u", title: "t" } });
  for (const fn of h.log.docKeydown) await fn(esc);
  assert.equal(h.log.closed, 1);
  assert.equal(h.$("projectOverlay").classList.contains("open"), false);
});

test("Replace closes the dialog and reopens the file picker", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.openNewProject({ file: { name: "a.mp4" } });

  h.$("projectReplace").fire("click");

  assert.equal(h.$("projectOverlay").classList.contains("open"), false);
  assert.equal(h.log.picked, 1);
});

// -- the rest of the dialog's own chrome -----------------------------------

// No fold any more (owner, 2026-10-22, remark 2): the heading over the six
// stage rows answers no press, and under the paid way opening the dialog
// leaves the rows in sight; the free way has the Advanced options toggle instead.
test("under Step models the Advanced options toggle shows the rows", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.openNewProject({ probe: PROBE });
  // Under Step models the toggle hides or shows them (design 5.2; owner, 2026-11-18).
  await openAdvanced(h);
  assert.equal(h.$("advancedBody").hidden, false);
});

test("Start hands the job back to the page", (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.$("startBtn").fire("click");

  assert.equal(h.log.started, 1);
});


// -- the Dubbing model row ---------------------------------------------------

// No Linnet 4 in these: a dubbing nobody chose a model for is Oriole's here.
const PERSO_LANGS = [
  { id: "en", code: "en", name: "English (US)", tag: null, models: ["NIGHTINGALE", "ORIOLE", "WREN"] },
  { id: "en-GB", code: "en", name: "English (UK)", tag: "en-GB", models: ["NIGHTINGALE", "ORIOLE"] },
  { id: "en-AU", code: "en", name: "English (Australia)", tag: "en-AU", models: ["NIGHTINGALE"] },
];
async function persoHarness(extra = {}, storage = memoryStorage()) {
  const h = harness({ responses: { "/api/languages": ok({ local: [], perso: PERSO_LANGS }), ...extra }, storage });
  fillAdvanced(h.$);
  await new Promise((r) => setTimeout(r, 0));
  return h;
}
async function persoDialog(extra = {}, storage = memoryStorage()) {
  const h = await persoHarness(extra, storage);
  h.$("dubModeSelect").value = "perso";
  await h.$("dubModeSelect").fire("change");
  return h;
}
// The Dubbing model choice: a button, and the list it opens under it. A model
// row's name is the first line of its text.
const pick = (h) => h.$("persoModelPick");
async function openModels(h) {
  if (pick(h).children.length < 2) await pick(h).children[0].fire("click");
  return pick(h).children[1].children;
}
const nameOf = (opt) => opt.children[0].children[0].textContent;
/** Every model the list offers, the chosen one in brackets; the list is closed again after. */
async function models(h) {
  const names = (await openModels(h)).map((o) => (o.attrs["aria-selected"] === "true" ? `[${nameOf(o)}]` : nameOf(o)));
  await pick(h).children[0].fire("click");
  return names;
}
/** Open the list and press the row named `name`. */
async function chooseModel(h, name) {
  const opt = (await openModels(h)).find((o) => nameOf(o) === name);
  await opt.fire("click");
  return opt;
}
const targets = (h) => h.$("targetLangSelect").children.map((o) => o.value);

test("the Dubbing model row shows only under Perso API, with Oriole selected", async (t) => {
  const h = await persoDialog();
  t.after(h.log.restore);
  assert.equal(h.$("persoModelRow").hidden, false);
  assert.deepEqual(await models(h), ["Nightingale", "Wren", "[Oriole]"]);
  assert.equal(h.api.readOptions().persoModel, "ORIOLE");

  h.$("dubModeSelect").value = "local";
  await h.$("dubModeSelect").fire("change");
  assert.equal(h.$("persoModelRow").hidden, true);
});

test("pressing a segment chooses that model, and it is what the dubbing starts with", async (t) => {
  const h = await persoDialog();
  t.after(h.log.restore);
  await chooseModel(h, "Wren");
  assert.deepEqual(await models(h), ["Nightingale", "[Wren]", "Oriole"]);
  assert.equal(nameOf({ children: [pick(h).children[0]] }), "Wren");     // the button names it
  assert.equal(h.api.readOptions().persoModel, "WREN");
  assert.equal(h.api.persoModel(), "WREN");
});

test("choosing a model says so on the pick, as a dropdown's change does: the card's foot prices by it", async (t) => {
  const h = await persoDialog();
  t.after(h.log.restore);
  let said = 0;
  pick(h).addEventListener("change", () => { said += 1; });
  await chooseModel(h, "Wren");
  assert.equal(said, 1);
  assert.equal(h.api.persoModel(), "WREN");
});

test("the target languages are the ones the chosen model has", async (t) => {
  const h = await persoDialog();
  t.after(h.log.restore);
  assert.deepEqual(targets(h), ["en", "en-GB"]);                    // Oriole
  await chooseModel(h, "Nightingale");            // Nightingale
  assert.deepEqual(targets(h), ["en", "en-GB", "en-AU"]);
  assert.equal(h.$("persoModelHint").textContent, "6 credits per second · 3\u00a0supported\u00a0languages");
  assert.deepEqual(await models(h), ["[Nightingale]", "Wren", "Oriole"]);
  await chooseModel(h, "Wren");            // Wren
  assert.deepEqual(targets(h), ["en"]);
});

test("a model that lacks the chosen language cannot be chosen, so the language never changes under the user", async (t) => {
  // Choosing it used to swap the language for English without a word, and a
  // Start then dubbed into the wrong language for credits (Windows C11, 2026-10-07).
  const h = await persoDialog();
  t.after(h.log.restore);
  await chooseModel(h, "Nightingale");
  h.$("targetLangSelect").value = "en-GB";
  await h.$("targetLangSelect").fire("change");
  const [oriole, wren] = await openModels(h);
  assert.equal(oriole.disabled, false);                            // Oriole has en-GB
  assert.equal(wren.disabled, true);                               // Wren does not
  assert.equal(wren.title, "Wren has no English (UK)");
  await wren.fire("click");
  assert.equal(h.$("targetLangSelect").value, "en-GB");
  assert.equal(h.api.readOptions().persoModel, "NIGHTINGALE");
  await chooseModel(h, "Oriole");                                       // Oriole has en-GB
  assert.equal(h.$("targetLangSelect").value, "en-GB");
  assert.equal(h.api.readOptions().persoModel, "ORIOLE");
});

// Checklist C11 (Mac, 2026-11-29): Korean + Akan on Nightingale, Wren pressed,
// Akan gone without a word. Every language picked counts, not the first alone.
test("a model that lacks any of the languages picked, not only the first, cannot be chosen", async (t) => {
  const h = await persoDialog();
  t.after(h.log.restore);
  await chooseModel(h, "Nightingale");
  const { opts } = await openLanguages(h);
  await opts.children.find((o) => o.dataset.lang === "en-AU").fire("click");
  assert.deepEqual(h.api.selectedTargets(), ["en", "en-AU"]);
  const rows = await openModels(h);
  const wren = rows.find((o) => nameOf(o) === "Wren");
  assert.equal(wren.disabled, true, "Wren has English (US) but not English (Australia)");
  assert.equal(wren.title, "Wren has no English (Australia)");
  assert.equal(rows.find((o) => nameOf(o) === "Oriole").disabled, true);
  await wren.fire("click");
  assert.deepEqual(h.api.selectedTargets(), ["en", "en-AU"], "nothing dropped");
});

// A press on a greyed model left the focus on the page, out of the list's
// reach, and Escape no longer closed it (Mac check, 2026-10-22, remark 6):
// the list takes the focus itself now (ui/src/pickList.mjs).
test("after a press on a greyed model the list stays open, and Escape closes it", async (t) => {
  const h = await persoDialog();
  t.after(h.log.restore);
  await chooseModel(h, "Nightingale");
  h.$("targetLangSelect").value = "en-GB";
  await h.$("targetLangSelect").fire("change");
  const wren = (await openModels(h)).find((o) => nameOf(o) === "Wren");
  assert.equal(wren.disabled, true);
  await wren.fire("click");
  const list = pick(h).children[1];
  assert.ok(list, "still open");
  assert.equal(list.tabIndex, -1, "the list takes the focus the greyed row cannot");
  let stopped = false;
  await list.fire("keydown", { key: "Escape", stopPropagation: () => { stopped = true; } });
  assert.equal(pick(h).children.length, 1, "Escape closed it");
  assert.equal(pick(h).children[0].attrs["aria-expanded"], "false");
  assert.ok(stopped, "and the dialog under it stays open");
  assert.equal(h.api.readOptions().persoModel, "NIGHTINGALE");
});

test("a remembered model Perso no longer names gives way to Oriole", async (t) => {
  const storage = memoryStorage();
  storage.setItem("persodub.lastChoices", JSON.stringify({ persoModel: { value: "DODO", over: null } }));
  const h = await persoDialog({}, storage);
  t.after(h.log.restore);
  assert.equal(h.api.readOptions().persoModel, "ORIOLE");
});

test("every model Perso names is offered, a new one under a name made from its id, each with its line", async (t) => {
  // A model Perso adds shows up without an app update (owner, 2026-10-19).
  const h = harness({ responses: { "/api/languages": ok({ local: [], perso: [
    { id: "en", code: "en", name: "English (US)", tag: null, models: ["NIGHTINGALE", "FINCH", "ORIOLE", "NEW_ONE"] },
  ] }) } });
  t.after(h.log.restore);
  fillAdvanced(h.$);
  await new Promise((r) => setTimeout(r, 0));
  h.$("dubModeSelect").value = "perso";
  await h.$("dubModeSelect").fire("change");
  const rows = await openModels(h);
  assert.deepEqual(rows.map(nameOf), ["Nightingale", "Oriole", "Finch", "New One"]);
  const caption = (o) => o.children[0].children[1].textContent;
  assert.equal(caption(rows[1]), "Natural local pronunciation, steady voice. Lectures and corporate video · 1 credit per second · 1\u00a0supported\u00a0languages");
  assert.equal(caption(rows[2]), "Keeps your own voice, lowest cost. Interviews and whole channels · 0.2 credits per second · 1\u00a0supported\u00a0languages");
  assert.equal(caption(rows[3]), "1\u00a0supported\u00a0languages");    // nothing known of it but its languages
  assert.equal(rows[2].children[1].textContent, "Pro and up");       // the Pro badge
  assert.equal(rows[1].children.length, 1);                          // none on Oriole
  assert.equal(rows[0].attrs.role, "option");
  assert.equal(pick(h).children[1].attrs.role, "listbox");
  await rows[2].fire("click");
  assert.equal(h.api.readOptions().persoModel, "FINCH");
  assert.equal(pick(h).children.length, 1, "choosing closes the list");
  assert.equal(h.$("persoModelHint").textContent, "0.2 credits per second · 1\u00a0supported\u00a0languages · Perso Pro plan and up");
});

test("the default model's row says Perso default, and no other row does", async (t) => {
  const h = harness({ responses: { "/api/languages": ok({ local: [], perso: [
    { id: "en", code: "en", name: "English (US)", tag: null, models: ["NIGHTINGALE", "LINNET_4_LITE", "LINNET_4", "ORIOLE"] },
  ] }) } });
  t.after(h.log.restore);
  fillAdvanced(h.$);
  await new Promise((r) => setTimeout(r, 0));
  h.$("dubModeSelect").value = "perso";
  await h.$("dubModeSelect").fire("change");
  const rows = await openModels(h);
  assert.deepEqual(rows.map(nameOf), ["Nightingale", "Linnet 4 Lite", "Linnet 4", "Oriole"]);
  assert.equal(rows[1].children[1].textContent, "Perso default");
  assert.equal(rows[3].children.length, 1, "none on Oriole");
  assert.equal(rows[2].children.length, 1, "none on Linnet 4");
  assert.equal(rows[0].children.length, 1, "none on Nightingale: every paid plan has it (perso.ai/pricing, 2026-11-23)");
});

// A Free plan is refused Linnet 4 Lite (VT40314, 2026-11-18): its default,
// badge and price are Linnet 4's, once the workspace is read; a pick stays.
test("on a Free plan the default model, its badge and its price are Linnet 4's", async (t) => {
  let space = null;
  const h = harness({ persoSpace: () => space, responses: { "/api/languages": ok({ local: [], perso: [
    { id: "en", code: "en", name: "English (US)", tag: null, models: ["NIGHTINGALE", "LINNET_4_LITE", "LINNET_4", "ORIOLE"] },
  ] }) } });
  t.after(h.log.restore);
  fillAdvanced(h.$);
  await new Promise((r) => setTimeout(r, 0));
  h.$("dubModeSelect").value = "perso";
  await h.$("dubModeSelect").fire("change");
  // Not read yet: as for any plan.
  assert.equal(h.api.persoModel(), "LINNET_4_LITE");
  // Read as Free: the row follows without a pick.
  space = { tier: "Free", credits: 60 };
  h.api.refillTargetLanguages();
  assert.equal(h.api.persoModel(), "LINNET_4");
  assert.equal(h.api.readOptions().persoModel, "LINNET_4");
  assert.equal(h.$("persoModelHint").textContent, "1 credit per second · 1\u00a0supported\u00a0languages");
  const rows = await openModels(h);
  assert.deepEqual(rows.map(nameOf), ["Nightingale", "Linnet 4 Lite", "Linnet 4", "Oriole"]);
  assert.equal(rows[1].children.length, 1, "none on Lite");
  assert.equal(rows[2].children[1].textContent, "Perso default");
  // Lite picked by hand is never swapped.
  await rows[1].fire("click");
  h.api.refillTargetLanguages();
  assert.equal(h.api.readOptions().persoModel, "LINNET_4_LITE");
});

// What a Start sends: a model only when the person picked one or the plan is
// known. Not knowing the plan (not read yet, or a read that failed), the page
// sends none and the server picks from its own read (app/dub_launch.py
// run_cloud_dub): a Free plan sent Lite as if picked was refused (VT40314).
test("a Start sends no model while the plan is unknown and nobody picked one", async (t) => {
  let space = null;
  const h = harness({ persoSpace: () => space, responses: { "/api/languages": ok({ local: [], perso: [
    { id: "en", code: "en", name: "English (US)", tag: null, models: ["LINNET_4_LITE", "LINNET_4", "ORIOLE"] },
  ] }) } });
  t.after(h.log.restore);
  fillAdvanced(h.$);
  await new Promise((r) => setTimeout(r, 0));
  h.$("dubModeSelect").value = "perso";
  await h.$("dubModeSelect").fire("change");
  assert.equal(h.api.sentModel(), null);
  assert.equal(h.api.readOptions().persoModel, "LINNET_4_LITE", "the row still shows one");
  // Known: the plan's default.
  space = { tier: "Free", credits: 60 };
  h.api.refillTargetLanguages();
  assert.equal(h.api.sentModel(), "LINNET_4");
  space = { tier: "Pro", credits: 900 };
  h.api.refillTargetLanguages();
  assert.equal(h.api.sentModel(), "LINNET_4_LITE");
  // Unknown again, but picked by hand: the pick.
  space = null;
  await chooseModel(h, "Oriole");
  assert.equal(h.api.sentModel(), "ORIOLE");
});

test("the chosen model survives the trip to Erase subtitles, and a new video starts on it too", async (t) => {
  const h = await persoDialog({
    "/api/setup": () => ok({ defaults: { dub_mode: "perso" }, saved: ["dub_mode"] }),
    "/api/downloads/d1": () => ok({ id: "d1", status: "ready" }),
  });
  t.after(h.log.restore);
  h.api.openNewProject({ downloadId: "d1", title: "A talk" });
  await new Promise((r) => setTimeout(r, 0));
  await chooseModel(h, "Wren");            // Wren

  await h.$("eraseBtn").fire("click");
  h.api.openNewProject({ downloadId: "d1", title: "A talk", fromErase: true });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(await models(h), ["Nightingale", "[Wren]", "Oriole"]);

  // The next project is the person's next one: Wren was their choice, so it
  // is remembered (owner, 2026-10-06; Oriole came back in Windows test B7).
  h.api.openNewProject({ downloadId: "d2", title: "Another" });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(await models(h), ["Nightingale", "[Wren]", "Oriole"]);
});

// -- the choices remembered for the next project ----------------------------

const tick = () => new Promise((r) => setTimeout(r, 0));
const SETUP = { defaults: { dub_mode: "local", separation: "local", stt: "local",
                            translator: "hunyuan", voice_quality: "fast", voice: "qwen3" },
                keys: { perso: true, gemini: true }, models: [] };
const setupWith = (over = {}) => ({ "/api/setup": () => ok({ ...SETUP, ...over }) });
// As the app ships: Choose a model starts on Perso API (app/setup.py), and it
// is the saved default, not the last pick, that a new project starts on
// (owner, 2026-11-13).
const onPerso = (over = {}) => setupWith({ defaults: { ...SETUP.defaults, dub_mode: "perso" }, saved: ["dub_mode"], ...over });
async function choose(h, id, value) {
  h.$(id).value = value;
  await h.$(id).fire("change");
}

test("Perso API with Wren is what the next project starts on, after a restart too (B7)", async (t) => {
  const store = memoryStorage();
  const h = await persoHarness(onPerso(), store);
  h.api.openNewProject({ downloadId: "d1", title: "First" });
  await tick();
  await choose(h, "dubModeSelect", "perso");
  await chooseModel(h, "Wren");            // Wren
  await choose(h, "numSpeakers", "2");
  h.log.restore();

  // The app is closed and opened again: a new page on the same storage.
  const h2 = await persoHarness(onPerso(), store);
  t.after(h2.log.restore);
  h2.api.openNewProject({ downloadId: "d2", title: "Next" });
  await tick();
  assert.equal(h2.$("dubModeSelect").value, "perso");
  assert.deepEqual(await models(h2), ["Nightingale", "[Wren]", "Oriole"]);
  assert.equal(h2.$("persoModelRow").hidden, false);
  assert.equal(h2.$("numSpeakers").value, "2");
  assert.equal(h2.api.readOptions().persoModel, "WREN");
});

// Processing (owner, 2026-10-22): Local model | Perso API above the languages,
// two halves over the hidden #dubModeSelect that everything else reads.
const litHalf = (h) => ["dubModeLocal", "dubModePerso"].filter((id) => h.$(id).attrs["aria-checked"] === "true");

test("Processing's two halves set the dubbing mode, and the half it is on is lit", async (t) => {
  const h = await persoHarness();
  t.after(h.log.restore);
  let changes = 0;
  h.$("dubModeSelect").addEventListener("change", () => { changes += 1; });
  await h.$("dubModePerso").fire("click");
  assert.equal(h.$("dubModeSelect").value, "perso");
  assert.deepEqual(litHalf(h), ["dubModePerso"]);
  assert.equal(h.$("persoModelRow").hidden, false, "the Dubbing model row comes with it");
  assert.deepEqual(targets(h), ["en", "en-GB"], "and the languages follow it");
  assert.equal(h.api.readOptions().dubMode, "perso");
  await h.$("dubModePerso").fire("click");
  assert.equal(changes, 1, "pressing the lit half again changes nothing");
  await h.$("dubModeLocal").fire("click");
  assert.equal(h.$("dubModeSelect").value, "local");
  assert.deepEqual(litHalf(h), ["dubModeLocal"]);
  assert.equal(h.$("persoModelRow").hidden, true);
  assert.equal(h.api.readOptions().dubMode, "local");
});

test("the lit half follows the select whoever sets it: a project's start, the key window's Cancel", async (t) => {
  const h = await persoHarness(setupWith({ defaults: { ...SETUP.defaults, dub_mode: "perso" }, saved: ["dub_mode"] }));
  t.after(h.log.restore);
  h.api.openNewProject({ downloadId: "d1", title: "First" });
  await tick();
  assert.equal(h.$("dubModeSelect").value, "perso");
  assert.deepEqual(litHalf(h), ["dubModePerso"], "put back by the saved default, which fires no change");
  // The key window's Cancel sets the select back and fires its change (ui/src/keyWindow.mjs).
  h.$("dubModeSelect").value = "local";
  h.$("dubModeSelect").dispatchEvent(new Event("change"));
  assert.deepEqual(litHalf(h), ["dubModeLocal"]);
});

test("Choose a model starts on the saved default every time, whichever half was pressed last", async (t) => {
  // As shipped: Perso API. Local model pressed for one project does not keep the next on it.
  const store = memoryStorage();
  const h = await persoHarness(onPerso(), store);
  h.api.openNewProject({ downloadId: "d1", title: "First" });
  await tick();
  assert.deepEqual(litHalf(h), ["dubModePerso"]);
  await h.$("dubModeLocal").fire("click");
  h.log.restore();

  const h2 = await persoHarness(onPerso(), store);
  h2.api.openNewProject({ downloadId: "d2", title: "Next" });
  await tick();
  assert.equal(h2.$("dubModeSelect").value, "perso");
  assert.deepEqual(litHalf(h2), ["dubModePerso"]);
  h2.log.restore();

  // And the other way, where a default of Local model was set (the Dub Agent's set_default).
  const store3 = memoryStorage();
  const h3 = await persoHarness(setupWith(), store3);
  h3.api.openNewProject({ downloadId: "d3", title: "First" });
  await tick();
  await h3.$("dubModePerso").fire("click");
  h3.log.restore();
  const h4 = await persoHarness(setupWith(), store3);
  t.after(h4.log.restore);
  h4.api.openNewProject({ downloadId: "d4", title: "Next" });
  await tick();
  assert.equal(h4.$("dubModeSelect").value, "local");
  assert.deepEqual(litHalf(h4), ["dubModeLocal"]);
});

// The Dubbing model is remembered as every other choice is (rememberedChoices'
// "persoModel"); Settings keeps no default for it, so nothing newer can win
// over it. Choose a model itself is not remembered: it starts on its default.
test("the Dubbing model chosen under Perso API on Processing is what the next project starts on, after a restart too", async (t) => {
  const store = memoryStorage();
  const h = await persoHarness(onPerso(), store);
  h.api.openNewProject({ downloadId: "d1", title: "First" });
  await tick();
  await h.$("dubModePerso").fire("click");
  await chooseModel(h, "Nightingale");
  h.log.restore();

  const h2 = await persoHarness(onPerso(), store);
  t.after(h2.log.restore);
  h2.api.openNewProject({ downloadId: "d2", title: "Next" });
  await tick();
  assert.deepEqual(litHalf(h2), ["dubModePerso"]);
  assert.equal(h2.$("persoModelRow").hidden, false);
  assert.equal(h2.api.readOptions().persoModel, "NIGHTINGALE");
  assert.deepEqual(await models(h2), ["[Nightingale]", "Wren", "Oriole"]);
});

test("every Advanced option and the target language are remembered", async (t) => {
  const store = memoryStorage();
  const h = await persoHarness(setupWith(), store);
  h.api.openNewProject({ downloadId: "d1", title: "First" });
  await tick();
  await choose(h, "sepSelect", "perso");
  await choose(h, "sttSelect", "perso");
  await choose(h, "translateSelect", "gemini");
  await choose(h, "qualitySelect", "high");
  await choose(h, "dubModeSelect", "perso");
  await choose(h, "targetLangSelect", "en-GB");
  await choose(h, "dubModeSelect", "local");
  h.log.restore();

  const h2 = await persoHarness(setupWith(), store);
  t.after(h2.log.restore);
  h2.api.openNewProject({ downloadId: "d2", title: "Next" });
  await tick();
  // Behind Advanced, where a new project keeps them (owner, 2026-12-01).
  await openAdvanced(h2);
  const o = h2.api.readOptions();
  assert.deepEqual([o.dubMode, o.sepEngine, o.sttEngine, o.translateEngine, o.ttsEngine, o.qualityMode],
                   ["local", "perso", "perso", "gemini", "moss", "high"]);
  // en-GB is a Perso language: it comes back once Perso dubs again.
  await choose(h2, "dubModeSelect", "perso");
  assert.equal(h2.$("targetLangSelect").value, "en-GB");
});

test("a remembered Perso language waits for the language list that has it", async (t) => {
  const store = memoryStorage();
  const h = await persoHarness(onPerso(), store);
  h.api.openNewProject({ downloadId: "d1", title: "First" });
  await tick();
  await choose(h, "dubModeSelect", "perso");
  await choose(h, "targetLangSelect", "en-GB");
  h.log.restore();

  // After a restart the list comes in only after the project has opened.
  let answer;
  const late = new Promise((r) => { answer = r; });
  const h2 = harness({ storage: store, responses: { ...onPerso(),
    "/api/languages": () => late.then(() => ok({ local: [], perso: PERSO_LANGS })) } });
  t.after(h2.log.restore);
  fillAdvanced(h2.$);
  h2.api.openNewProject({ downloadId: "d2", title: "Next" });
  await tick();
  assert.equal(h2.$("dubModeSelect").value, "perso");
  assert.equal(h2.$("targetLangSelect").value, "en");             // not in the list yet
  answer();
  await tick();
  assert.equal(h2.$("targetLangSelect").value, "en-GB");
});

test("Perso separation without its key starts on this computer, and comes back with the key", async (t) => {
  const store = memoryStorage();
  const h = await persoHarness(setupWith(), store);
  h.api.openNewProject({ downloadId: "d1", title: "First" });
  await tick();
  await choose(h, "sepSelect", "perso");
  h.log.restore();

  const noKey = setupWith({ keys: { perso: false, gemini: true } });
  const h2 = await persoHarness(noKey, store);
  h2.api.openNewProject({ downloadId: "d2", title: "Next" });
  await tick();
  h2.log.restore();
  assert.equal(h2.$("sepSelect").value, "local");

  // Falling back wrote nothing: once the key is saved again, so is the choice.
  const h3 = await persoHarness(setupWith(), store);
  t.after(h3.log.restore);
  h3.api.openNewProject({ downloadId: "d3", title: "Later" });
  await tick();
  await openAdvanced(h3);
  assert.equal(h3.$("sepSelect").value, "perso");
});

// Nobody who never saved a way to dub has chosen the paid one: the ads say
// free, so a new project starts on Step models. Only the screen: the
// saved default (/api/setup defaults) stays Perso for the Dub Agent (design 5.2a).
test("a new project starts on Step models when no way to dub was saved", async (t) => {
  const never = { defaults: { ...SETUP.defaults, dub_mode: "perso" }, saved: [] };
  const h = await persoHarness(setupWith(never));
  t.after(h.log.restore);
  await h.api.startOnDefaults();
  assert.equal(h.$("dubModeSelect").value, "local");
  assert.deepEqual(litHalf(h), ["dubModeLocal"]);
  assert.equal(h.$("persoModelRow").hidden, true);
  assert.equal(h.api.readOptions().dubMode, "local");
  // The repaint that follows sees the final mode too.
  assert.equal(h.log.dubMode, 1);

  // A saved way to dub, even Perso, is kept.
  h.log.restore();
  const h2 = await persoHarness(setupWith({ ...never, saved: ["dub_mode"] }));
  t.after(h2.log.restore);
  await h2.api.startOnDefaults();
  assert.equal(h2.$("dubModeSelect").value, "perso");
  assert.deepEqual(litHalf(h2), ["dubModePerso"]);
});

test("a new project on Step models lists the languages of the local way, not Perso's", async (t) => {
  const never = { defaults: { ...SETUP.defaults, dub_mode: "perso" }, saved: [] };
  const LOCAL_LANGS = [{ id: "en", code: "en", name: "English" }, { id: "ko", code: "ko", name: "Korean" }];
  const h = harness({ responses: { ...setupWith(never), "/api/languages": ok({ local: LOCAL_LANGS, perso: PERSO_LANGS }) } });
  t.after(h.log.restore);
  fillAdvanced(h.$);
  await tick();
  await h.api.startOnDefaults();
  assert.equal(h.$("dubModeSelect").value, "local");
  assert.deepEqual(targets(h), LOCAL_LANGS.map((l) => l.id));
});

test("choices handed in keep their mode even when no way to dub was saved", async (t) => {
  // Add language, Back from Out of credits, the way back from the erase screen.
  const never = setupWith({ defaults: { ...SETUP.defaults, dub_mode: "perso" }, saved: [] });
  const h = await persoHarness(never);
  t.after(h.log.restore);
  await h.api.startOnDefaults({ dubMode: "perso", source: "", speakers: "" });
  assert.equal(h.$("dubModeSelect").value, "perso");
  assert.deepEqual(litHalf(h), ["dubModePerso"]);
  await h.api.startOnDefaults({ dubMode: "local", source: "", speakers: "" });
  assert.equal(h.$("dubModeSelect").value, "local");
  // Handed in without a mode (no caller does: choicesOf and takeChoices
  // always name one): left where it was, never the unsaved default (M1).
  await h.api.startOnDefaults({ source: "", speakers: "" });
  assert.equal(h.$("dubModeSelect").value, "local");
  // Add language's source language is not the next new project's (Windows, 2026-11-30).
  await h.api.startOnDefaults({ dubMode: "local", source: "ko", speakers: "" });
  assert.equal(h.$("sourceLangSelect").value, "ko");
  await h.api.startOnDefaults();
  assert.equal(h.$("sourceLangSelect").value, "", "a new project starts on Auto-detect");
});

test("an engine that does not answer changes nothing about the starting mode", async (t) => {
  const h = await persoHarness({ "/api/setup": () => { throw new Error("down"); } });
  t.after(h.log.restore);
  await h.api.startOnDefaults();
  assert.equal(h.$("dubModeSelect").value, "local", "the page's own first choice, untouched");
  h.$("dubModeSelect").value = "perso";
  await h.api.startOnDefaults();
  assert.equal(h.$("dubModeSelect").value, "perso", "no Free put over a choice the person made");
});

test("a dubbing's own choices (Add language) win over the remembered ones", async (t) => {
  const store = memoryStorage();
  const h = await persoHarness(setupWith(), store);
  t.after(h.log.restore);
  h.api.openNewProject({ downloadId: "d1", title: "First" });
  await tick();
  await choose(h, "dubModeSelect", "perso");
  await chooseModel(h, "Wren");            // Wren
  await choose(h, "numSpeakers", "3");

  await h.api.startOnDefaults({ dubMode: "local", source: "", speakers: "1", translator: "gemini" });
  assert.equal(h.$("dubModeSelect").value, "local");
  assert.equal(h.$("translateSelect").value, "gemini");
  assert.equal(h.$("numSpeakers").value, "1");
  assert.equal(h.api.persoModel(), "ORIOLE");
});

test("choices handed in without a speech-to-text one start it where a new project would", async (t) => {
  // A Perso API dubbing records no speech-to-text engine, so Back from Out of
  // credits hands none in (ui/src/languageRow.mjs choicesOf).
  // Where a new project would: on the remembered pick, in sight on its field
  // under the switch, so Advanced has no reason to open (owner, 2026-12-23).
  const store = memoryStorage();
  const h = await persoHarness(setupWith(), store);
  t.after(h.log.restore);
  h.api.openNewProject({ downloadId: "d1", title: "First" });
  await tick();
  await choose(h, "sttSelect", "perso");
  h.$("sttSelect").value = "local";
  await h.api.startOnDefaults({ dubMode: "perso", source: "", speakers: "" });
  assert.equal(h.$("sttSelect").value, "perso");
  await h.$("dubModeLocal").fire("click");
  assert.equal(h.$("stepModels").hidden, false, "the pick is in sight");
  assert.equal(h.$("advancedToggle").attrs["aria-expanded"], "false");
});

test("a storage the browser blocks leaves the dialog working on its defaults", async (t) => {
  const blocked = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  const h = await persoHarness(setupWith(), blocked);
  t.after(h.log.restore);
  h.api.openNewProject({ downloadId: "d1", title: "First" });
  await tick();
  await choose(h, "dubModeSelect", "perso");
  await chooseModel(h, "Wren");
  assert.equal(h.api.readOptions().persoModel, "WREN");
  h.api.openNewProject({ downloadId: "d2", title: "Next" });
  await tick();
  assert.equal(h.$("dubModeSelect").value, "local");
});

// -- the Target language's list (owner, 2026-10-22) ---------------------------
// A button and, pressed, a list in the Dubbing model's dress with a search
// field on top; it sets the hidden #targetLangSelect that everything reads.

const BUNDLED = JSON.parse(readFileSync(new URL("../../app/perso_languages.json", import.meta.url), "utf8")).languages
  .map((l) => ({ id: l.tag || l.code, code: l.code, name: l.name, tag: l.tag, models: l.models }));
async function inKorean(t) {
  const real = globalThis.fetch;
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  globalThis.fetch = async () => ({ ok: true, json: async () => ko });
  await loadTable("ko");
  globalThis.fetch = real;
  setLanguage("ko");
  t.after(() => setLanguage("en"));
}
// A project open on the bundled list (app/perso_languages.json), Perso API chosen.
async function bundledPerso(storage = memoryStorage()) {
  const h = harness({ responses: { "/api/languages": ok({ local: [], perso: BUNDLED }), ...setupWith() }, storage });
  fillAdvanced(h.$);
  h.api.openNewProject({ downloadId: "d1", title: "A talk" });
  await tick();
  if (h.$("dubModeSelect").value !== "perso") await choose(h, "dubModeSelect", "perso");
  return h;
}
const langBox = (h) => h.$("targetLangPick");
async function openLanguages(h) {
  await langBox(h).children[0].fire("click");
  const list = langBox(h).children[1];
  const [search, opts, count] = list.children;
  return { list, field: search.children[0], opts, count };
}
const rowNames = (opts) => opts.children.map((o) => o.children[0].children[0].textContent);
const key = (k, target = null) => ({ key: k, target, preventDefault() {}, stopPropagation() {} });

test("the Target language opens as a list with a search: 스페 leaves the two Spanish, 83개 중 2개", async (t) => {
  await inKorean(t);
  const h = await bundledPerso();
  t.after(h.log.restore);
  assert.equal(langBox(h).children[0].children[0].textContent, "영어(미국)", "the button names the language");
  const { opts, field, count } = await openLanguages(h);
  assert.equal(opts.children.length, 83, "Linnet 4 Lite's 80 and the three only Oriole has");
  assert.equal(opts.children[0].attrs["aria-selected"], "true", "the chosen one is marked");
  assert.equal(count.hidden, true, "nothing to count before a search");
  assert.equal(field.placeholder, "언어 검색");
  field.value = "스페";
  await field.fire("input");
  assert.deepEqual(rowNames(opts), ["스페인어(멕시코)", "스페인어(스페인)"]);
  assert.equal(count.hidden, false);
  assert.equal(count.textContent, "83개 중 2개");
  field.value = "";
  await field.fire("input");
  assert.equal(opts.children.length, 83);
});

test("the search also finds a language by its English name and its code, so eng finds English in Korean", async (t) => {
  await inKorean(t);
  const h = await bundledPerso();
  t.after(h.log.restore);
  const { opts, field, count } = await openLanguages(h);
  field.value = "eng";
  await field.fire("input");
  // Bengali too: its English name has "eng" in it.
  assert.deepEqual(rowNames(opts), ["영어(미국)", "벵골어", "영어(영국)"]);
  assert.equal(count.textContent, "83개 중 3개");
  // "zh" is in no name: Chinese is found by its code.
  field.value = "ZH";
  await field.fire("input");
  assert.deepEqual(rowNames(opts), ["중국어"]);
});

test("a language chosen in the list, English switched off, is the hidden dropdown's, so it is what is started with and remembered", async (t) => {
  const store = memoryStorage();
  const h = await bundledPerso(store);
  const { opts, field } = await openLanguages(h);
  field.value = "spanish";
  await field.fire("input");
  assert.deepEqual(rowNames(opts), ["Spanish (Mexico)", "Spanish (Spain)"]);
  await opts.children[1].fire("click");
  assert.equal(langBox(h).children.length, 1, "choosing closes the list");
  assert.deepEqual(h.api.selectedTargets(), ["en", "es-ES"], "it joins English");
  await h.$("langChips").children.find((c) => c.id === "langChip-en").fire("click");
  assert.equal(h.$("targetLangSelect").value, "es-ES");
  assert.equal(langBox(h).children[0].children[0].textContent, "Spanish (Spain)");
  assert.equal(h.api.readOptions().targetLang, "es-ES");
  h.log.restore();

  // The next project, after a restart: Perso API and Spanish (Spain) again.
  const h2 = await bundledPerso(store);
  t.after(h2.log.restore);
  assert.equal(h2.$("targetLangSelect").value, "es-ES");
  assert.equal(langBox(h2).children[0].children[0].textContent, "Spanish (Spain)");
});

test("Enter in the search takes the first language left, and Escape closes the list", async (t) => {
  const h = await bundledPerso();
  t.after(h.log.restore);
  let { list, field } = await openLanguages(h);
  field.value = "japan";
  await field.fire("input");
  await list.fire("keydown", key("Enter", field));
  assert.deepEqual(h.api.selectedTargets(), ["en", "ja"], "Japanese joins English");
  assert.equal(langBox(h).children.length, 1);
  ({ list } = await openLanguages(h));
  await list.fire("keydown", key("Escape"));
  assert.equal(langBox(h).children.length, 1, "closed");
  assert.deepEqual(h.api.selectedTargets(), ["en", "ja"], "and nothing chosen by it");
});

// Nobody choosing, the model is Linnet 4 Lite, Perso's own default, or Linnet 4
// and then Oriole for a language Lite lacks (2026-11-18); a model the person
// chose still wins, after a restart too.
test("a dubbing nobody chose a model for is Linnet 4 Lite, Oriole where the language lacks it, and a choice wins", async (t) => {
  const store = memoryStorage();
  const h = await bundledPerso(store);
  const button = (x) => pick(x).children[0].children[0].textContent;
  assert.equal(button(h), "Linnet 4 Lite");
  assert.equal(h.api.readOptions().persoModel, "LINNET_4_LITE");
  assert.ok(targets(h).includes("es-ES") && targets(h).includes("yue"), "Oriole's languages and Lite's both");
  await choose(h, "targetLangSelect", "es-ES");              // Spanish (Spain): Oriole, not Lite
  assert.equal(button(h), "Oriole");
  assert.equal(h.api.readOptions().persoModel, "ORIOLE");
  assert.equal((await openModels(h)).find((o) => nameOf(o) === "Linnet 4 Lite").disabled, true);
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.api.readOptions().persoModel, "LINNET_4_LITE");
  // Oriole chosen for Korean is the person's: the next project starts on it,
  // with Oriole's own languages.
  await chooseModel(h, "Oriole");
  h.log.restore();
  const h2 = await bundledPerso(store);
  t.after(h2.log.restore);
  assert.equal(h2.$("targetLangSelect").value, "ko");
  assert.equal(button(h2), "Oriole");
  assert.equal(h2.api.readOptions().persoModel, "ORIOLE");
  assert.equal(targets(h2).length, 77);
});

// A country flag is a pair of regional-indicator letters.
const FLAG = /\p{Regional_Indicator}/u;

test("no language in any of the three lists carries a flag, regional variants keep their own names", async (t) => {
  // The bundled lists are the ones the app ships (app/perso_languages.json,
  // app/omnivoice_languages.json).
  const { readFileSync } = await import("node:fs");
  const perso = JSON.parse(readFileSync(new URL("../../app/perso_languages.json", import.meta.url), "utf8")).languages
    .map((l) => ({ id: l.tag || l.code, code: l.code, name: l.name, tag: l.tag }));
  const omnivoice = JSON.parse(readFileSync(new URL("../../app/omnivoice_languages.json", import.meta.url), "utf8")).languages
    .map((l) => ({ id: l.code, code: l.code, name: l.name, tag: null }));
  const h = harness({ responses: { "/api/languages": { ok: true, json: async () => ({ local: [], perso, omnivoice }) } } });
  t.after(h.log.restore);
  const voice = makeEl("option");
  voice.value = "omnivoice";
  h.$("voiceSelect").appendChild(voice);
  await new Promise((r) => setTimeout(r, 0));
  h.$("dubModeSelect").value = "perso";
  await h.$("dubModeSelect").fire("change");
  const opts = h.$("targetLangSelect").options;
  assert.equal(opts.length, perso.length);
  assert.deepEqual(opts.filter((o) => FLAG.test(o.textContent)).map((o) => o.value), [], "no Perso option has a flag");
  const byId = Object.fromEntries(opts.map((o) => [o.value, o.textContent]));
  assert.notEqual(byId["en-GB"], byId["en"], "UK and US English differ");
  assert.notEqual(byId["pt"], byId["pt-PT"]);
  assert.notEqual(byId["es"], byId["es-ES"]);
  // Back on the local list, plain Portuguese and Spanish are just their names.
  h.$("dubModeSelect").value = "local";
  await h.$("dubModeSelect").fire("change");
  const local = h.$("targetLangSelect").options;
  assert.deepEqual(local.filter((o) => FLAG.test(o.textContent)).map((o) => o.value), [], "no local option has a flag");
  const localById = Object.fromEntries(local.map((o) => [o.value, o.textContent]));
  assert.equal(localById["pt"], "Portuguese");
  assert.equal(localById["es"], "Spanish");
  // And OmniVoice's own list, where most languages could never have had one.
  h.$("voiceSelect").value = "omnivoice";
  await h.$("voiceSelect").fire("change");
  const omni = h.$("targetLangSelect").options;
  assert.equal(omni.length, omnivoice.length);
  assert.deepEqual(omni.filter((o) => FLAG.test(o.textContent)).map((o) => o.value), [], "no OmniVoice option has a flag");
});

// The dialog's bottom line (mockup 2026-09-29): "Duration: 00:10", and what
// is kept once the handles have cut into it.
test("lengthLine says the length, and the kept part only when there is a cut", () => {
  assert.equal(lengthLine(10, null), "Duration: 00:10");
  assert.equal(lengthLine(728, null), "Duration: 12:08");
  assert.equal(lengthLine(3723, null), "Duration: 1:02:03");
  assert.equal(lengthLine(10, { start: 0, end: 6.5 }), "Duration: 00:10 \u00b7 00:06 kept");
  assert.equal(lengthLine(NaN, null), "");
  assert.equal(lengthLine(0, null), "");
});

test("the bottom line follows the video: its length, the cut, the batch, a link", async (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.openNewProject({ file: { name: "a.mp4" } });
  assert.equal(h.$("projectLength").textContent, "", "nothing until the length is known");
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");
  assert.equal(h.$("projectLength").textContent, "Duration: 00:30");

  h.$("trimEnd").value = "12";
  await h.$("trimEnd").fire("input");
  assert.equal(h.$("projectLength").textContent, "Duration: 00:30 \u00b7 00:12 kept");

  h.api.openNewProject({ files: [{ name: "a.mp4" }, { name: "b.mp4" }] });
  h.$("projectVideo").duration = 30;
  await h.$("projectVideo").fire("loadedmetadata");
  assert.equal(h.$("projectLength").textContent, "");

  h.api.openNewProject({ probe: PROBE });
  assert.equal(h.$("projectLength").textContent, "Duration: 01:30");
});

// -- Default / Advanced under Step models (design 5.2) -----------------------
// The four step fields stand under the switch on both faces (owner,
// 2026-12-23). Default dubs with the Fast voice quality and sends no speaker
// count; Advanced shows the quality, the count and the original language.

/** A dialog on a fresh install (no way to dub saved), the model rows `models`
    and the storage `storage`. */
// `gpt`: this computer is signed in to ChatGPT (Default translates with it, owner, 2026-11-24).
const gptStatus = (loggedIn) => ({ "/api/agent/status?login=1": ok({ agents: [{ id: "chatgpt", logged_in: loggedIn }] }) });
async function presetHarness({ models = [], storage = memoryStorage(), persoSpace, gpt = false } = {}) {
  const h = harness({ storage, persoSpace,
                      responses: { "/api/languages": ok({ local: [], perso: PERSO_LANGS }),
                                   ...setupWith({ saved: [], models }), ...gptStatus(gpt) } });
  fillAdvanced(h.$);
  await tick();
  return h;
}
const steps = (h) => { const o = h.api.readOptions(); return [o.sepEngine, o.sttEngine, o.translateEngine, o.ttsEngine, o.qualityMode]; };
// `summary` is the box that offers ChatGPT's free sign-in: in sight on both
// faces while this computer is not signed in and Hunyuan stands in for it.
const face = (h) => ({ row: !h.$("advancedToggle").hidden, basic: h.$("advancedToggle").attrs["aria-expanded"] === "false",
                       summary: !h.$("basicSummary").hidden,
                       rows: !h.$("advancedBody").hidden });

// Advanced options is a toggle under the languages (owner, 2026-11-18):
// closed is Default; open is Advanced, the quality, the speaker count and the
// original language. The four step fields are over it on both (owner,
// 2026-12-23). The all-in-one way has neither the fields, the toggle nor the
// rows (owner, 2026-12-01).
test("Step models shows the four step fields and the Advanced options toggle, closed on Default; the all-in-one way shows no step at all", async (t) => {
  const store = memoryStorage();
  const h = await presetHarness({ storage: store });
  t.after(h.log.restore);
  await h.api.startOnDefaults();
  assert.deepEqual(face(h), { row: true, basic: true, summary: true, rows: false });
  assert.equal(h.$("stepModels").hidden, false, "the step fields are in sight under Default");
  assert.equal(h.$("advancedToggle").attrs["aria-expanded"], "false");
  // Opening shows the rows; closing puts Default's quality back.
  await h.$("advancedToggle").fire("click");
  assert.deepEqual(face(h), { row: true, basic: false, summary: true, rows: true });
  assert.equal(h.$("stepModels").hidden, false);
  assert.equal(h.$("advancedToggle").attrs["aria-expanded"], "true");
  await choose(h, "qualitySelect", "high");
  await h.$("advancedToggle").fire("click");
  assert.deepEqual(face(h), { row: true, basic: true, summary: true, rows: false });
  assert.equal(h.api.readOptions().qualityMode, "fast");

  // The all-in-one way: no step field, no toggle, no sign-in box, no rows.
  // And no speaker count sent from the field nobody sees.
  h.$("numSpeakers").value = "2";
  await h.$("dubModePerso").fire("click");
  assert.deepEqual(face(h), { row: false, basic: true, summary: false, rows: false });
  assert.equal(h.$("stepModels").hidden, true);
  assert.equal(h.api.readOptions().numSpeakers, undefined);
  // And back: Default again.
  await h.$("dubModeLocal").fire("click");
  assert.deepEqual(face(h), { row: true, basic: true, summary: true, rows: false });
  assert.equal(h.$("stepModels").hidden, false);
  // Advanced pressed, then the all-in-one way and back: Advanced again.
  await openAdvanced(h);
  assert.equal(h.api.readOptions().numSpeakers, 2);
  await h.$("dubModePerso").fire("click");
  assert.equal(h.api.readOptions().numSpeakers, undefined, "Advanced left open is no reason to send it either");
  await h.$("dubModeLocal").fire("click");
  assert.deepEqual(face(h), { row: true, basic: false, summary: true, rows: true });
});

// The step fields are in sight and the person's to pick (owner, 2026-12-23):
// a pick made before is what a new project starts on, over the basic choice;
// the quality, behind Advanced, starts on Fast whatever was picked.
test("a new project starts the step fields on the basic choices under what was picked before, and the quality on Fast", async (t) => {
  // Whisper, Demucs, the Gemini picked before over ChatGPT (signed in), Fast, and the voice
  // English starts on, MOSS-TTS-Nano (ui/src/voiceForLanguage.mjs, 2026-11-24).
  const store = memoryStorage();
  rememberChoice(store, "translator", "gemini", SETUP.defaults);
  rememberChoice(store, "quality", "high", SETUP.defaults);
  rememberChoice(store, "speakers", "2", SETUP.defaults);
  const h = await presetHarness({ storage: store, gpt: true });
  t.after(h.log.restore);
  await h.api.startOnDefaults();
  assert.deepEqual(steps(h), ["local", "local", "gemini", "moss", "fast"]);
  assert.equal(face(h).basic, true, "closed all the same");
  // The speaker count comes back as before, and nothing the dialog put was remembered.
  assert.equal(h.$("numSpeakers").value, "2");
  assert.deepEqual(Object.keys(readRemembered(store)).sort(), ["quality", "speakers", "translator"]);
  assert.equal(readRemembered(store).translator.value, "gemini");
  // The repaints that follow a put still run once each.
  assert.deepEqual([h.log.hints, h.log.dubMode, h.log.engines], [1, 1, 1]);
  h.log.restore();

  // Not signed in to ChatGPT: Hunyuan, here or not
  // (downloaded at Start), and Hunyuan here does not keep a signed-in computer off ChatGPT.
  for (const state of ["ready", "not_downloaded"]) {
    const h2 = await presetHarness({ models: [{ id: "hunyuan", state }] });
    t.after(h2.log.restore);
    await h2.api.startOnDefaults();
    assert.deepEqual(steps(h2), ["local", "local", "hunyuan", "moss", "fast"], state);
    h2.log.restore();
  }
  const h3 = await presetHarness({ models: [{ id: "hunyuan", state: "ready" }], gpt: true });
  t.after(h3.log.restore);
  await h3.api.startOnDefaults();
  assert.equal(h3.api.readOptions().translateEngine, "chatgpt");
});

test("a step model picked before is what the next project starts on, with Advanced closed", async (t) => {
  const store = memoryStorage();
  const h = await presetHarness({ storage: store });
  t.after(h.log.restore);
  await h.api.startOnDefaults();
  await choose(h, "translateSelect", "gemma");
  assert.equal(readRemembered(store).translator.value, "gemma", "a pick under Default is remembered");
  h.log.restore();
  const next = await presetHarness({ storage: store });
  t.after(next.log.restore);
  await next.api.startOnDefaults();
  assert.equal(next.$("translateSelect").value, "gemma");
  assert.equal(next.api.readOptions().translateEngine, "gemma");
  assert.deepEqual(face(next), { row: true, basic: true, summary: false, rows: false });
});

test("closing Advanced puts the quality back on Fast and leaves a step model changed meanwhile alone", async (t) => {
  const h = await presetHarness();
  t.after(h.log.restore);
  await h.api.startOnDefaults();
  await openAdvanced(h);
  await choose(h, "qualitySelect", "high");
  await choose(h, "translateSelect", "gemma");
  await choose(h, "sepSelect", "perso");
  await closeAdvanced(h);
  assert.deepEqual(steps(h), ["perso", "local", "gemma", "moss", "fast"]);
  // And opening it again brings the quality back, the step models as they are.
  await openAdvanced(h);
  assert.deepEqual(steps(h), ["perso", "local", "gemma", "moss", "high"]);
});

test("Advanced opens on the same models and quality until one is changed", async (t) => {
  const store = memoryStorage();
  const h = await presetHarness({ storage: store });
  t.after(h.log.restore);
  await h.api.startOnDefaults();
  const before = steps(h);

  await openAdvanced(h);
  assert.deepEqual(face(h), { row: true, basic: false, summary: true, rows: true });
  assert.equal(h.$("advancedToggle").attrs["aria-expanded"], "true");
  assert.deepEqual(steps(h), before);
  assert.deepEqual(readRemembered(store), {}, "a press is no step choice");

  // The next project starts closed all the same (owner, 2026-12-01).
  h.log.restore();
  const h2 = await presetHarness({ storage: store });
  t.after(h2.log.restore);
  await h2.api.startOnDefaults();
  assert.deepEqual(face(h2), { row: true, basic: true, summary: true, rows: false });

  // Default pressed: its quality put back.
  await openAdvanced(h2);
  await choose(h2, "qualitySelect", "high");
  await closeAdvanced(h2);
  assert.equal(h2.api.readOptions().qualityMode, "fast");
  assert.equal(readRemembered(store).quality.value, "high", "Default does not forget the pick");
  // Advanced again: the remembered pick is back.
  await openAdvanced(h2);
  assert.equal(h2.api.readOptions().qualityMode, "high");
});

// A new project is closed whatever was picked before (owner, 2026-12-01). A
// step model picked before is on its field, in sight (owner, 2026-12-23); the
// quality dubs with Default's, and the pick is back the moment Advanced is
// opened. The sign-in box goes where Hunyuan is not the translator.
test("Gemini or Perso's separation remembered is on its field from the start, closed; High quality remembered waits behind Advanced", async (t) => {
  for (const [name, value, field, atStart, summary] of [["translator", "gemini", "translateEngine", "gemini", false],
                                                        ["quality", "high", "qualityMode", "fast", true],
                                                        ["sep", "perso", "sepEngine", "perso", true]]) {
    const store = memoryStorage();
    rememberChoice(store, name, value, SETUP.defaults);
    const h = await presetHarness({ storage: store });
    await h.api.startOnDefaults();
    assert.deepEqual(face(h), { row: true, basic: true, summary, rows: false }, name);
    assert.equal(h.api.readOptions()[field], atStart, name);
    await openAdvanced(h);
    h.log.restore();
    assert.equal(h.api.readOptions()[field], value, name);
  }
});

// Windows, 2026-12-01: the toggle pressed in the first half second of the app showed
// Default's steps, then closed by itself when /api/setup answered.
test("Advanced options opened before the starting choices are in stays open, on the remembered picks", async (t) => {
  const store = memoryStorage();
  rememberChoice(store, "quality", "high", SETUP.defaults);
  const h = await presetHarness({ storage: store });
  t.after(h.log.restore);
  const settled = h.api.startOnDefaults();
  await h.$("advancedToggle").fire("click");
  await settled;
  assert.deepEqual(face(h), { row: true, basic: false, summary: true, rows: true });
  assert.equal(h.api.readOptions().qualityMode, "high");
  h.log.restore();
  // The same rows a press after they are in gives.
  const late = await presetHarness({ storage: store });
  t.after(late.log.restore);
  await late.api.startOnDefaults();
  await openAdvanced(late);
  assert.deepEqual(steps(h), steps(late));
});

test("choices handed in win, and the face is the one they match", async (t) => {
  // Add language, the way back from erase, Back from Out of credits.
  const store = memoryStorage();
  const h = await presetHarness({ storage: store, gpt: true });
  t.after(h.log.restore);
  await h.api.startOnDefaults({ dubMode: "local", source: "", speakers: "", translator: "gemini", quality: "high" });
  assert.deepEqual(face(h), { row: true, basic: false, summary: false, rows: true });
  assert.deepEqual(steps(h), ["local", "local", "gemini", "moss", "high"]);
  // Default's own: Default, and a speech-to-text handed in is kept. Signed in
  // to ChatGPT, the sign-in box is on neither face.
  await h.api.startOnDefaults({ dubMode: "local", source: "", speakers: "", sep: "local", stt: "local",
                                translator: "chatgpt", quality: "fast", voice: "qwen3" });
  assert.deepEqual(face(h), { row: true, basic: true, summary: false, rows: false });
  assert.equal(h.api.readOptions().sttEngine, "local");
  // A step model that is not Default's is in sight on its field: no reason to open (owner, 2026-12-23).
  await h.api.startOnDefaults({ dubMode: "local", source: "", speakers: "", sep: "perso", translator: "gemini", quality: "fast" });
  assert.deepEqual(face(h), { row: true, basic: true, summary: false, rows: false });
  assert.deepEqual(steps(h), ["perso", "local", "gemini", "moss", "fast"]);
  // A Perso dubbing records few steps: under Default the others are Default's.
  h.$("translateSelect").value = "gemma";
  await h.api.startOnDefaults({ dubMode: "perso", source: "", speakers: "" });
  assert.deepEqual(steps(h), ["local", "local", "chatgpt", "moss", "fast"]);
});

// A new project is closed (owner, 2026-12-01), and its speech-to-text field is
// in sight over the toggle (owner, 2026-12-23): a remembered Perso pick is on
// it from the start, so the credits come from a field the person sees.
test("a new project's speech-to-text is Whisper; a remembered Perso pick is on its field from the start, in sight", async (t) => {
  const remembering = (pairs) => {
    const store = memoryStorage();
    for (const [name, value] of pairs) rememberChoice(store, name, value, SETUP.defaults);
    return store;
  };
  const start = async (opts) => { const h = await presetHarness(opts); await h.api.startOnDefaults(); h.log.restore(); return h; };
  // Perso remembered: Default, on Perso, its field in sight; Advanced opened, still on Perso.
  let h = await presetHarness({ storage: remembering([["stt", "perso"]]) });
  await h.api.startOnDefaults();
  assert.deepEqual(face(h), { row: true, basic: true, summary: true, rows: false });
  assert.equal(h.$("stepModels").hidden, false);
  assert.equal(h.api.readOptions().sttEngine, "perso");
  await openAdvanced(h);
  h.log.restore();
  assert.equal(h.api.readOptions().sttEngine, "perso");
  // Whisper remembered or nothing: Default, on Whisper.
  for (const store of [remembering([["stt", "local"]]), memoryStorage()]) {
    h = await start({ storage: store });
    assert.equal(face(h).basic, true);
    assert.equal(h.api.readOptions().sttEngine, "local");
  }
});

test("a step default saved in kit.env is on its field from the start too; a remembered pick still wins over it", async (t) => {
  const savedGemini = { saved: ["translator"], defaults: { ...SETUP.defaults, translator: "gemini" } };
  const h = harness({ responses: { ...setupWith(savedGemini) } });
  fillAdvanced(h.$);
  await tick();
  await h.api.startOnDefaults();
  assert.deepEqual(face(h), { row: true, basic: true, summary: false, rows: false });
  assert.equal(h.api.readOptions().translateEngine, "gemini");
  await openAdvanced(h);
  h.log.restore();
  assert.equal(h.api.readOptions().translateEngine, "gemini");
  // Saved the same as Default's: Default.
  const h2 = harness({ responses: { ...setupWith({ saved: ["translator"], defaults: { ...SETUP.defaults, translator: "hunyuan" } }) } });
  fillAdvanced(h2.$);
  await tick();
  await h2.api.startOnDefaults();
  h2.log.restore();
  assert.equal(face(h2).basic, true);
  // Nothing saved, not signed in to ChatGPT: Default, on Hunyuan.
  const h3 = await presetHarness();
  await h3.api.startOnDefaults();
  h3.log.restore();
  assert.equal(face(h3).basic, true);
  assert.equal(h3.api.readOptions().translateEngine, "hunyuan");
  // A remembered pick over the saved one wins, as it always did.
  const store = memoryStorage();
  rememberChoice(store, "translator", "gemma", savedGemini.defaults);
  const h4 = harness({ storage: store, responses: { ...setupWith(savedGemini) } });
  t.after(h4.log.restore);
  fillAdvanced(h4.$);
  await tick();
  await h4.api.startOnDefaults();
  assert.equal(face(h4).basic, true);
  assert.equal(h4.api.readOptions().translateEngine, "gemma");
  await openAdvanced(h4);
  assert.equal(h4.api.readOptions().translateEngine, "gemma");
});

// Default's speaker count is auto-detect (design 5.2): a remembered count,
// hidden with the step rows, must not split one speaker into two voices.
// With no answer from /api/setup nothing is put, so the dropdowns hold what
// the last project left: Default's sentences would name models that are not
// sent. The rows show instead, and Default cannot be pressed into them until
// an answer says whether Hunyuan is on this computer (review, 2026-11-18).
test("with no answer from the engine the rows show what is sent, and Default puts no translator", async (t) => {
  const store = memoryStorage();
  const h = harness({ storage: store, responses: { "/api/setup": () => { throw new Error("down"); } } });
  t.after(h.log.restore);
  fillAdvanced(h.$);
  await tick();
  // What the last project left.
  h.$("sepSelect").value = "perso";
  h.$("translateSelect").value = "gemma";
  h.$("qualitySelect").value = "high";
  h.$("numSpeakers").value = "3";
  await h.api.startOnDefaults();
  assert.deepEqual(face(h), { row: true, basic: false, summary: false, rows: true });
  assert.equal(h.$("advancedToggle").attrs["aria-expanded"], "true", "the toggle is open");
  const o = h.api.readOptions();
  assert.deepEqual([o.sepEngine, o.translateEngine, o.qualityMode, o.numSpeakers], ["perso", "gemma", "high", 3]);
  // Default pressed: nothing is put, and the rows stay.
  await closeAdvanced(h);
  assert.equal(h.api.readOptions().translateEngine, "gemma");
  assert.deepEqual(face(h), { row: true, basic: false, summary: false, rows: true });
});

test("Default pressed before the first answer puts no translator either", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  fillAdvanced(h.$);
  h.$("translateSelect").value = "hunyuan";
  await openAdvanced(h);
  await closeAdvanced(h);
  assert.equal(h.api.readOptions().translateEngine, "hunyuan");
});

// A job's own speaker count handed in (Add language) is a choice Default does
// not make: Advanced, with the count in sight and sent (ruling R21).
test("choices handed in with a speaker count open Advanced and send it; without one, Default as before", async (t) => {
  const h = await presetHarness();
  t.after(h.log.restore);
  const same = { dubMode: "local", source: "", sep: "local", stt: "local", translator: "hunyuan", quality: "fast", voice: "qwen3" };
  await h.api.startOnDefaults({ ...same, speakers: "2" });
  assert.deepEqual(face(h), { row: true, basic: false, summary: true, rows: true });
  assert.equal(h.api.readOptions().numSpeakers, 2);
  await h.api.startOnDefaults({ ...same, speakers: "" });
  assert.deepEqual(face(h), { row: true, basic: true, summary: true, rows: false });
  assert.equal(h.api.readOptions().numSpeakers, undefined);
});

test("Default on the free way and the paid way go with auto-detect speakers; only Advanced sends the count", async (t) => {
  const store = memoryStorage();
  rememberChoice(store, "speakers", "2", SETUP.defaults);
  const h = await presetHarness({ storage: store });
  t.after(h.log.restore);
  await h.api.startOnDefaults();
  assert.equal(face(h).basic, true);
  assert.equal(h.api.readOptions().numSpeakers, undefined);
  assert.equal(h.api.numSpeakers(), undefined);
  assert.equal(h.$("numSpeakers").value, "2", "the field keeps the count for Advanced");
  await openAdvanced(h);
  assert.equal(h.api.readOptions().numSpeakers, 2);
  assert.equal(h.api.numSpeakers(), 2);
  await closeAdvanced(h);
  assert.equal(h.api.readOptions().numSpeakers, undefined);
  await h.$("dubModePerso").fire("click");
  assert.equal(h.api.readOptions().numSpeakers, undefined);
  assert.equal(h.api.numSpeakers(), undefined);
});

test("Default says only ChatGPT's free sign-in, and names no model", async (t) => {
  const h = await presetHarness();
  t.after(h.log.restore);
  await h.api.startOnDefaults();
  assert.equal(h.$("basicTranslateText").textContent,
    "Sign in with a free ChatGPT account to translate fast and well, with no download.");
  assert.equal(h.$("basicGptSignIn").hidden, false);
  h.log.restore();

  // In Korean, the owner's own sentences.
  await inKorean(t);
  const h3 = await presetHarness({ models: [{ id: "hunyuan", state: "ready" }] });
  t.after(h3.log.restore);
  await h3.api.startOnDefaults();
  assert.equal(h3.$("basicTranslateText").textContent, "ChatGPT 무료 계정으로 로그인하면 다운로드 없이 빠르게 고품질로 번역해요.");
});
test("the options block goes home to the box that scrolls, in order, and out to a borrower", (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.openNewProject({ probe: PROBE });
  // The voice engine's warning goes with the languages (issue #187), and
  // Default's sentences right under them, over Advanced options (mockup v14).
  assert.deepEqual(h.$("projectOptions").children.map((e) => e.id),
    ["langGrid", "engineWarning", "basicSummary", "advancedToggle", "advancedBody"]);

  const slot = h.$("draftOptionsSlot");
  h.api.moveOptionsInto(slot);
  assert.deepEqual(slot.children.map((e) => e.id), ["langGrid", "engineWarning", "basicSummary", "advancedToggle", "advancedBody"]);
});

// The block is put in again at every change of a choice (ui/src/draftSetup.mjs paints the tab): a browser takes
// the keyboard off whatever in it had it (checklist B83, 2026-12-20: High quality picked with an arrow).
test("the choice the keyboard is on keeps it when the options block is put in again", (t) => {
  const h = harness();
  t.after(h.log.restore);
  const slot = h.$("draftOptionsSlot");
  const half = { focused: 0, focus() { this.focused += 1; globalThis.document.activeElement = this; } };
  // As a browser does it: the first block moved takes the keyboard off what is inside it.
  const body = {};
  globalThis.document.activeElement = half;
  const append = slot.appendChild;
  slot.appendChild = function (kid) { globalThis.document.activeElement = body; return append.call(this, kid); };
  slot.contains = (el) => el === half;
  h.api.moveOptionsInto(slot);
  assert.equal(half.focused, 1, "given back");
  // The keyboard somewhere outside the block: it is left there.
  const other = { focus() { throw new Error("not this one"); } };
  globalThis.document.activeElement = other;
  slot.appendChild = function (kid) { return append.call(this, kid); };
  h.api.moveOptionsInto(slot);
  assert.equal(half.focused, 1);
});

// Start waits for the starting choices (review of the Default/Advanced task):
// pressed before /api/setup has answered, a dubbing went
// out with what the last project left (ChatGPT on a computer with Hunyuan). Disabled until the current startOnDefaults
// has settled, answer or not; a press in that window starts nothing.
test("Start waits for the starting choices, and comes on after a failed answer too", async (t) => {
  let answer;
  const held = new Promise((r) => { answer = r; });
  const h = harness({ responses: { "/api/setup": () => held } });
  t.after(h.log.restore);
  fillAdvanced(h.$);
  await tick();
  h.api.openNewProject({ file: { name: "a.mp4" } });
  const settled = h.api.startOnDefaults();
  await tick();
  assert.equal(h.$("startBtn").disabled, true, "not before the answer");
  await h.$("startBtn").fire("click");
  assert.equal(h.log.started, 0, "a press starts nothing");
  answer(ok(SETUP));
  await settled;
  assert.equal(h.$("startBtn").disabled, false, "on once it has answered");
  await h.$("startBtn").fire("click");
  assert.equal(h.log.started, 1);
  h.log.restore();

  // No answer at all: on again, on the Advanced face as today (Hunyuan left
  // on the field and no sign-in known of: the sign-in box is offered).
  const h2 = harness({ responses: { "/api/setup": () => { throw new Error("down"); } } });
  t.after(h2.log.restore);
  fillAdvanced(h2.$);
  await tick();
  h2.api.openNewProject({ file: { name: "a.mp4" } });
  await h2.api.startOnDefaults();
  assert.equal(h2.$("startBtn").disabled, false);
  assert.deepEqual(face(h2), { row: true, basic: false, summary: true, rows: true });
  h2.log.restore();

  // A press on Default between two opens does not use the last answer: the
  // second open's answer is held while Default is pressed.
  let calls = 0, answer2;
  const held2 = new Promise((r) => { answer2 = r; });
  const withHunyuan = ok({ ...SETUP, saved: [], models: [{ id: "hunyuan", state: "ready" }] });
  const h3 = harness({ responses: { "/api/setup": () => (++calls === 1 ? withHunyuan : held2) } });
  t.after(h3.log.restore);
  fillAdvanced(h3.$);
  await tick();
  await h3.api.startOnDefaults();
  await openAdvanced(h3);
  h3.$("translateSelect").value = "gemma";
  const second = h3.api.startOnDefaults();
  await closeAdvanced(h3);
  assert.equal(h3.api.readOptions().translateEngine, "gemma", "nothing put from the answer before");
  answer2(withHunyuan);
  await second;
});

test("a saved High quality still opens on High quality", async (t) => {
  const h = harness({ responses: { "/api/languages": ok({ local: [], perso: PERSO_LANGS }),
                                   ...setupWith({ defaults: { ...SETUP.defaults, dub_mode: "perso" }, saved: ["dub_mode"] }) } });
  t.after(h.log.restore);
  fillAdvanced(h.$);
  await tick();
  await h.api.startOnDefaults();
  assert.equal(h.$("dubModeSelect").value, "perso");
});

// -- several target languages (owner, 2026-11-24) ---------------------------
// Quick buttons beside the list, each a toggle; the first language picked is
// the hidden #targetLangSelect's, so everything that reads one language goes
// on reading it.
const chipIds = (h) => h.$("langChips").children.map((c) => c.id);
const chipsOn = (h) => h.$("langChips").children.filter((c) => c.attrs["aria-pressed"] === "true").map((c) => c.id);

test("the quick language buttons are the list's own, English on", (t) => {
  const h = harness();
  t.after(h.log.restore);
  assert.deepEqual(chipIds(h), ["langChip-en", "langChip-ja", "langChip-es", "langChip-pt", "langChip-zh"]);
  assert.deepEqual(chipsOn(h), ["langChip-en"]);
  assert.deepEqual(h.api.selectedTargets(), ["en"]);
});

test("pressing quick buttons picks several languages, the first being the dropdown's, and the last one cannot be switched off", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  await h.$("langChips").children[1].fire("click");           // Japanese
  await h.$("langChips").children[2].fire("click");           // Spanish
  assert.deepEqual(h.api.selectedTargets(), ["en", "ja", "es"]);
  assert.equal(h.$("targetLangSelect").value, "en");
  assert.deepEqual(chipsOn(h), ["langChip-en", "langChip-ja", "langChip-es"]);
  // The first taken away: the next is the dropdown's now.
  await h.$("langChips").children[0].fire("click");
  assert.deepEqual(h.api.selectedTargets(), ["ja", "es"]);
  assert.equal(h.$("targetLangSelect").value, "ja");
  assert.equal(h.api.readOptions().targetLang, "ja");
  await h.$("langChips").children[1].fire("click");           // Japanese off
  assert.deepEqual(h.api.selectedTargets(), ["es"]);
  await h.$("langChips").children[2].fire("click");           // Spanish is the last one: stays
  assert.deepEqual(h.api.selectedTargets(), ["es"]);
  assert.deepEqual(chipsOn(h), ["langChip-es"]);
});

test("a language chosen in the list joins the ones picked, and shows as a button of its own when it is not a quick one", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  const { opts } = await openLanguages(h);
  await opts.children.find((o) => o.dataset.lang === "ko").fire("click");
  assert.deepEqual(h.api.selectedTargets(), ["en", "ko"]);
  assert.ok(chipIds(h).includes("langChip-ko"));
  assert.equal(langBox(h).children[0].children[0].textContent, "English, Korean");
});

test("a language set from outside is the only one picked", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  await h.$("langChips").children[1].fire("click");
  await choose(h, "targetLangSelect", "es");
  assert.deepEqual(h.api.selectedTargets(), ["es"]);
});

test("switching the dubbing way keeps the languages both lists have", async (t) => {
  const h = await bundledPerso();
  t.after(h.log.restore);
  await h.$("langChips").children.find((c) => c.id === "langChip-ja").fire("click");
  assert.deepEqual(h.api.selectedTargets(), ["en", "ja"]);
  await choose(h, "dubModeSelect", "local");
  assert.deepEqual(h.api.selectedTargets(), ["en", "ja"]);
});

test("each language is sent with the Perso model it gets, the person's pick for all", async (t) => {
  const h = await bundledPerso();
  t.after(h.log.restore);
  assert.equal(h.api.persoModel("ko"), "LINNET_4_LITE");
  assert.equal(h.api.persoModel("es-ES"), "ORIOLE", "Lite has no Spanish (Spain)");
  assert.equal(h.api.sentModel("ko"), null, "none sent while nothing is picked and the plan is not known");
  await chooseModel(h, "Oriole");
  assert.equal(h.api.sentModel("ko"), "ORIOLE");
});

// The script table's head asks for one flag by code (ui/src/app.mjs).
test("flagOf: a language's flag by its code, the local list's own for pt and es, none where none is drawn", async () => {
  const { flagOf } = await import("./newProject.mjs");
  assert.equal(flagOf("ko"), "\u{1F1F0}\u{1F1F7}");
  assert.equal(flagOf("pt"), "\u{1F1E7}\u{1F1F7}");
  assert.equal(flagOf("pt", true), "\u{1F1F5}\u{1F1F9}");
  assert.equal(flagOf("zh-TW"), "", "no country's flag on purpose, and none borrowed from zh");
  assert.equal(flagOf(null), "");
});

// -- the voice follows the dubbing language (owner, 2026-11-24) -------------
// English starts on MOSS-TTS-Nano, the nine Qwen3-TTS reads better on it, and
// the languages only MOSS speaks on MOSS with Qwen greyed; a computer with MOSS
// alone is offered Qwen under the language (ui/src/voiceForLanguage.mjs).
const LOCAL_VOICES = [
  { id: "en", code: "en", name: "English", voices: ["qwen3", "moss"] },
  { id: "ko", code: "ko", name: "Korean", voices: ["qwen3", "moss"] },
  { id: "el", code: "el", name: "Greek", voices: ["moss"], no_translators: ["hunyuan"] },
];
const BOTH_READY = { "qwen3-tts": { state: "ready", bytes: 4544000000 }, "moss-nano": { state: "ready", bytes: 763000000 } };
const MOSS_ONLY = { "qwen3-tts": { state: "not_downloaded", bytes: 4544000000 }, "moss-nano": { state: "ready", bytes: 763000000 } };
async function voiceHarness(rows, storage = memoryStorage()) {
  let table = rows;
  const asked = { got: 0, cancelled: 0 };
  const h = harness({ storage, responses: { "/api/languages": ok({ local: LOCAL_VOICES, perso: PERSO_LANGS }) },
                      modelRow: (id) => table[id] || null,
                      getVoiceModel: () => { asked.got += 1; }, cancelVoiceModel: () => { asked.cancelled += 1; } });
  fillAdvanced(h.$);
  await tick();   // the language list answers
  // The model rows change, as the 2 s poll tells app.mjs.
  const rowsAre = (next) => { table = next; h.api.followVoice(); };
  return { ...h, asked, rowsAre };
}
const voiceOption = (h, v) => h.$("voiceSelect").options.find((o) => o.value === v);

test("English starts on MOSS, a language only MOSS speaks greys Qwen with why, and Korean starts on Qwen", async (t) => {
  const h = await voiceHarness(BOTH_READY);
  t.after(h.log.restore);
  assert.equal(h.$("targetLangSelect").value, "en");
  assert.equal(h.$("voiceSelect").value, "moss");
  await choose(h, "targetLangSelect", "el");
  assert.equal(h.$("voiceSelect").value, "moss");
  assert.equal(voiceOption(h, "qwen3").disabled, true);
  assert.equal(voiceOption(h, "qwen3").title, "Cannot dub into Greek");
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.$("voiceSelect").value, "qwen3");
  assert.equal(voiceOption(h, "qwen3").disabled, false);
  assert.equal(h.$("voiceOffer").hidden, true, "Qwen is here: nothing to offer");
});

test("a voice the person picks stays while the language has it, and is remembered", async (t) => {
  const store = memoryStorage();
  const h = await voiceHarness(BOTH_READY, store);
  t.after(h.log.restore);
  await choose(h, "targetLangSelect", "ko");
  assert.equal(readRemembered(store).voice, undefined, "the voice the language brought is no pick");
  await choose(h, "voiceSelect", "moss");
  await choose(h, "targetLangSelect", "ja");   // not in this list: falls back to English
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.$("voiceSelect").value, "moss", "the pick stays on Korean");
  assert.equal(readRemembered(store).voice.value, "moss");
  // Qwen picked, Greek puts MOSS on screen, and Korean has the pick again.
  await choose(h, "voiceSelect", "qwen3");
  await choose(h, "targetLangSelect", "el");
  assert.equal(h.$("voiceSelect").value, "moss");
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.$("voiceSelect").value, "qwen3", "the pick comes back");
  assert.equal(readRemembered(store).voice.value, "qwen3", "Greek's MOSS was no pick");
});

test("a computer with MOSS alone is offered Qwen under Korean; Get starts it and the voice goes to Qwen, Cancel puts MOSS back", async (t) => {
  const h = await voiceHarness(MOSS_ONLY);
  t.after(h.log.restore);
  assert.equal(h.$("voiceOffer").hidden, true, "English is MOSS's own");
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.$("voiceSelect").value, "moss", "no 4.5 GB before a dubbing");
  const box = h.$("voiceOffer");
  assert.equal(box.hidden, false);
  assert.equal(box.children[0].textContent, "For more natural-sounding voices");
  const get = box.children[1];
  assert.equal(get.id, "voiceOfferGet");
  assert.deepEqual(get.children.map((c) => c.textContent), ["Get Qwen3-TTS", "(4.5 GB)"]);
  await get.fire("click");
  assert.equal(h.asked.got, 1);

  h.rowsAre({ ...MOSS_ONLY, "qwen3-tts": { state: "downloading", progress: 37, bytes: 4544000000 } });
  assert.equal(h.$("voiceSelect").value, "qwen3", "Qwen on its way is Korean's own");
  assert.equal(box.children[0].textContent, "Qwen3-TTS Downloading 37%");
  assert.equal(box.children[1].id, "voiceOfferCancel");
  await box.children[1].fire("click");
  assert.equal(h.asked.cancelled, 1);

  // Cancel pauses the download: MOSS again, and the line as at first (Get resumes it).
  h.rowsAre({ ...MOSS_ONLY, "qwen3-tts": { state: "paused", progress: null, bytes: 4544000000 } });
  assert.equal(h.$("voiceSelect").value, "moss", "stopped: MOSS again");
  assert.equal(box.children[0].textContent, "For more natural-sounding voices");
  assert.equal(box.children[1].id, "voiceOfferGet");
  assert.deepEqual(box.children[1].children.map((c) => c.textContent), ["Get Qwen3-TTS", "(4.5 GB)"]);
  h.rowsAre(BOTH_READY);
  assert.equal(h.$("voiceSelect").value, "qwen3");
  assert.equal(box.hidden, true, "Qwen is here: the line goes");
  await choose(h, "dubModeSelect", "perso");
  h.rowsAre(MOSS_ONLY);
  assert.equal(box.hidden, true, "Perso makes the voices: no line");
});

// Hunyuan has no Greek (huggingface.co/tencent/Hy-MT2-1.8B): greyed with why,
// the dubbing goes to Gemma when downloaded, else ChatGPT, and Korean brings
// Hunyuan back (owner, 2026-11-24).
test("a translator that cannot translate the language is greyed with why, Gemma or ChatGPT stands in, and it comes back", async (t) => {
  const store = memoryStorage();
  const h = await voiceHarness({ ...BOTH_READY, gemma: { state: "ready" } }, store);
  t.after(h.log.restore);
  const tr = h.$("translateSelect");
  const option = (v) => tr.options.find((o) => o.value === v);
  await choose(h, "translateSelect", "hunyuan");
  await choose(h, "targetLangSelect", "el");
  assert.equal(tr.value, "gemma");
  assert.equal(option("hunyuan").disabled, true);
  assert.equal(option("hunyuan").title, "Cannot translate into Greek");
  assert.equal(readRemembered(store).translator.value, "hunyuan", "Gemma standing in is no pick");
  await choose(h, "targetLangSelect", "ko");
  assert.equal(tr.value, "hunyuan", "Hunyuan comes back");
  assert.equal(option("hunyuan").disabled, false);

  h.rowsAre({ ...BOTH_READY, gemma: { state: "not_downloaded" } });
  await choose(h, "targetLangSelect", "el");
  assert.equal(tr.value, "chatgpt", "no Gemma here: ChatGPT");
  // Picking Gemini on Greek makes it the translator: Korean keeps it.
  await choose(h, "translateSelect", "gemini");
  await choose(h, "targetLangSelect", "ko");
  assert.equal(tr.value, "gemini");
});

// + Add language hands in the dubbing's own choices (ui/src/languageRow.mjs
// choicesOf): a Korean dub made with Qwen3-TTS and Hunyuan, given Greek, goes
// to MOSS and to Gemma or ChatGPT, and Korean again has both back (owner, 2026-11-24).
test("Add language on a Qwen and Hunyuan dubbing: Greek takes MOSS and ChatGPT, Korean gives both back", async (t) => {
  const h = await voiceHarness(BOTH_READY);
  t.after(h.log.restore);
  await h.api.startOnDefaults({ dubMode: "local", source: "", speakers: "", voice: "qwen3", translator: "hunyuan" });
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.$("voiceSelect").value, "qwen3");
  assert.equal(h.$("translateSelect").value, "hunyuan");
  await choose(h, "targetLangSelect", "el");
  assert.equal(h.$("voiceSelect").value, "moss");
  assert.equal(h.$("translateSelect").value, "chatgpt", "no Gemma in BOTH_READY");
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.$("voiceSelect").value, "qwen3");
  assert.equal(h.$("translateSelect").value, "hunyuan");
});

// Checklist C104: Korean + Greek sent Greek the Korean Qwen3 and Hunyuan, refused.
test("each language after the first is sent with the voice and translator it would show, not the first's", async (t) => {
  const h = await voiceHarness(BOTH_READY);
  t.after(h.log.restore);
  await choose(h, "translateSelect", "hunyuan");
  await choose(h, "targetLangSelect", "en");
  assert.equal(h.$("voiceSelect").value, "moss", "English on screen: MOSS");
  assert.deepEqual(h.api.choicesFor("ko"), { ttsEngine: "qwen3", translateEngine: "hunyuan" });
  assert.deepEqual(h.api.choicesFor("el"), { ttsEngine: "moss", translateEngine: "chatgpt" });
  await choose(h, "voiceSelect", "moss");   // a pick goes to every language that has it
  assert.equal(h.api.choicesFor("ko").ttsEngine, "moss");
  await choose(h, "dubModeSelect", "perso");
  assert.deepEqual(h.api.choicesFor("ko"), {}, "Perso makes the voices");
});

// Default's box right under the languages (mockup v14, owner, 2026-11-24):
// green offers the ChatGPT sign-in or says it is done. What translates without
// it is no longer said: no model is named there (owner, 2026-11-27).
async function gptHarness(t, { gpt = false, rows = {}, storage = memoryStorage() } = {}) {
  const asked = [];
  const h = harness({ storage, responses: { "/api/languages": ok({ local: LOCAL_VOICES, perso: PERSO_LANGS }),
                                   ...setupWith({ saved: [] }), ...gptStatus(gpt) },
                      modelRow: (id) => ({ ...BOTH_READY, ...rows })[id] || null,
                      askChatgptSignIn: (then) => asked.push(then) });
  t.after(h.log.restore);
  fillAdvanced(h.$);
  await tick();
  await h.api.startOnDefaults();
  return { ...h, asked };
}
const HUNYUAN_NOT_HERE = { hunyuan: { state: "not_downloaded", bytes: 1100000000 } };

test("Default's box: not signed in offers the sign-in, and Hunyuan translates", async (t) => {
  const h = await gptHarness(t, { rows: HUNYUAN_NOT_HERE });
  assert.equal(h.$("translateSelect").value, "hunyuan");
  assert.equal(h.$("basicTranslateText").textContent,
    "Sign in with a free ChatGPT account to translate fast and well, with no download.");
  assert.equal(h.$("basicGptSignIn").hidden, false);
  // Already here: no download said. (One harness at a time: each puts back the globals it found.)
  h.log.restore();
  const h2 = await gptHarness(t, { rows: { hunyuan: { state: "ready", bytes: 1100000000 } } });
});

// Found after a merge (checklist C103, 2026-11-28): opening and
// closing put the voice on screen back as if it were the person's pick.
test("opening and closing Advanced options is no voice pick: the next language still brings its own", async (t) => {
  const h = await gptHarness(t);
  assert.equal(h.$("voiceSelect").value, "moss", "English");
  await openAdvanced(h);
  await closeAdvanced(h);
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.$("voiceSelect").value, "qwen3", "Korean's own after open and close");
  await openAdvanced(h);
  await choose(h, "targetLangSelect", "en");
  assert.equal(h.$("voiceSelect").value, "moss", "and with it left open");
  // A real pick made in there stays through a close.
  await choose(h, "voiceSelect", "qwen3");
  await closeAdvanced(h);
  await choose(h, "targetLangSelect", "ko");
  await choose(h, "targetLangSelect", "en");
  assert.equal(h.$("voiceSelect").value, "qwen3", "the pick stays on English");
});

// Signed in, the Translation field over the toggle says ChatGPT, so the box
// has nothing left to say (owner, 2026-12-23).
test("the sign-in box: signed in, it is out of sight and the Translation field says ChatGPT", async (t) => {
  const h = await gptHarness(t, { gpt: true });
  assert.equal(h.$("translateSelect").value, "chatgpt");
  assert.equal(h.$("basicSummary").hidden, true);
});

test("Default's box on a language Hunyuan cannot translate: Gemma when here, else the sign-in asked for", async (t) => {
  const h = await gptHarness(t, { rows: HUNYUAN_NOT_HERE });
  await choose(h, "targetLangSelect", "el");
  assert.equal(h.$("translateSelect").value, "chatgpt");
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.$("translateSelect").value, "hunyuan");
  h.log.restore();
  const h2 = await gptHarness(t, { rows: { ...HUNYUAN_NOT_HERE, gemma: { state: "ready", bytes: 8100000000 } } });
  await choose(h2, "targetLangSelect", "el");
  assert.equal(h2.$("translateSelect").value, "gemma");
});

test("Default's Sign in opens the sign-in window; once signed in, ChatGPT translates and nothing is remembered", async (t) => {
  const store = memoryStorage();
  const h = await gptHarness(t, { rows: HUNYUAN_NOT_HERE, storage: store });
  assert.equal(h.$("basicSummary").hidden, false);
  await h.$("basicGptSignIn").fire("click");
  assert.equal(h.asked.length, 1);
  h.asked[0]();
  assert.equal(h.$("translateSelect").value, "chatgpt");
  assert.equal(h.$("basicSummary").hidden, true, "the box goes once signed in");
  assert.equal(readRemembered(store).translator, undefined);
});

test("a sign-in on a language Hunyuan cannot translate keeps ChatGPT on the next language too", async (t) => {
  // The language had put ChatGPT there; signed in, it is Default's own, and
  // English used to go back to Hunyuan under a box saying ChatGPT (review, 2026-11-25).
  const h = await gptHarness(t, { rows: HUNYUAN_NOT_HERE });
  await choose(h, "targetLangSelect", "el");
  await h.$("basicGptSignIn").fire("click");
  h.asked[0]();
  await choose(h, "targetLangSelect", "en");
  assert.equal(h.$("translateSelect").value, "chatgpt");
});

test("Default's box in Korean, the owner's sentences", async (t) => {
  await inKorean(t);
  const h = await gptHarness(t, { rows: HUNYUAN_NOT_HERE });
  assert.equal(h.$("basicTranslateText").textContent, "ChatGPT 무료 계정으로 로그인하면 다운로드 없이 빠르게 고품질로 번역해요.");
  await choose(h, "targetLangSelect", "el");
});

// Checklist B21 (2026-12-01): Korean and Japanese picked for a draft came back from its Home card as Korean alone.
test("a kept draft opens on every language picked for it", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  await h.api.startOnDefaults({ dubMode: "local", target: "ja", targets: "ja,es,xx", source: "", speakers: "" });
  assert.deepEqual(h.api.selectedTargets(), ["ja", "es"], "its own, less one the list no longer has");
  assert.deepEqual(chipsOn(h), ["langChip-ja", "langChip-es"]);
  await h.api.startOnDefaults({ dubMode: "local", target: "ja", source: "", speakers: "" });
  assert.deepEqual(h.api.selectedTargets(), ["ja"], "one kept before then, or Add language's: that one");
  await h.api.startOnDefaults();
  assert.deepEqual(h.api.selectedTargets(), ["ja"], "and a new project starts on one");
});

// -- OmniVoice's languages ----------------------------------------------------
// A local dubbing offers OmniVoice's own languages (app/omnivoice_languages.json)
// in the same list as the others', and the voice follows the language picked.

const TEN = LANGUAGES.map((l) => ({ id: l.code, code: l.code, name: l.name, tag: null }));
const OMNI = JSON.parse(readFileSync(new URL("../../app/omnivoice_languages.json", import.meta.url), "utf8")).languages
  .map((l) => ({ id: l.code, code: l.code, name: l.name, tag: null }));
async function omniHarness() {
  const h = harness({ responses: { "/api/languages": ok({ local: TEN, perso: PERSO_LANGS, omnivoice: OMNI }), ...setupWith() } });
  fillAdvanced(h.$);
  const o = makeEl("option");
  o.value = "omnivoice";
  h.$("voiceSelect").appendChild(o);
  await tick();
  return h;
}

test("the local list holds OmniVoice's 646 with the ten first, and a language only OmniVoice speaks is dubbed with it", async (t) => {
  const h = await omniHarness();
  t.after(h.log.restore);
  assert.equal(targets(h).length, 646);
  assert.deepEqual(targets(h).slice(0, 10), TEN.map((l) => l.id), "the ten come first");
  assert.equal(h.$("targetLangSelect").children[0].textContent, "English", "and look as they always did");
  assert.equal(h.api.readOptions().languages.length, 646, "what Start resolves the language against");
  assert.equal(h.$("sourceLangSelect").children.length, 10, "the original language is the speech-to-text engine's");
  const voice = (v) => h.$("voiceSelect").children.find((o) => o.value === v);

  // Standard Arabic is OmniVoice's alone: the voice goes there, and the others are greyed with why.
  await choose(h, "targetLangSelect", "arb");
  const o = h.api.readOptions();
  assert.deepEqual([o.targetLang, o.ttsEngine, o.languages.find((l) => l.id === "arb").name],
                   ["arb", "omnivoice", "Standard Arabic"]);
  assert.equal(langBox(h).children[0].children[0].textContent, "Standard Arabic", "the button names it");
  assert.deepEqual(["qwen3", "moss", "omnivoice"].map((v) => voice(v).disabled), [true, true, false]);
  assert.equal(voice("qwen3").title, "Cannot dub into Standard Arabic");

  // A language the others speak brings its own voice back, and every voice can be picked there.
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.api.readOptions().ttsEngine, "qwen3");
  assert.deepEqual(["qwen3", "moss", "omnivoice"].map((v) => voice(v).disabled), [false, false, false]);

  // Perso dubs with its own voices, whatever the voice row says.
  await choose(h, "dubModeSelect", "perso");
  assert.deepEqual(targets(h), ["en", "en-GB"]);
});

test("OmniVoice picked by hand stays the voice on a language the others speak too", async (t) => {
  const h = await omniHarness();
  t.after(h.log.restore);
  await choose(h, "voiceSelect", "omnivoice");
  await choose(h, "targetLangSelect", "ko");
  assert.equal(h.api.readOptions().ttsEngine, "omnivoice");
  await choose(h, "targetLangSelect", "arb");
  assert.equal(h.api.readOptions().ttsEngine, "omnivoice");
  // Each language after the first is sent with its own voice (ui/src/langChips.mjs).
  assert.equal(h.api.choicesFor("fi").ttsEngine, "omnivoice");
});

test("a dubbing made with OmniVoice (Add language) opens on OmniVoice", async (t) => {
  const h = await omniHarness();
  t.after(h.log.restore);
  await h.api.startOnDefaults({ dubMode: "local", voice: "omnivoice", source: "", speakers: "" });
  assert.equal(h.$("voiceSelect").value, "omnivoice");
  assert.equal(targets(h).length, 646);
  await h.api.startOnDefaults({ dubMode: "local", voice: "qwen3", source: "", speakers: "" });
  assert.equal(h.$("voiceSelect").value, "qwen3");
});

test("in Korean no two of OmniVoice's languages share a name, and a search finds one by its English name", async (t) => {
  await inKorean(t);
  const h = await omniHarness();
  t.after(h.log.restore);
  const { opts, field, count } = await openLanguages(h);
  assert.equal(new Set(rowNames(opts)).size, 646);
  field.value = "standard arabic";
  await field.fire("input");
  assert.equal(opts.children.length, 1);
  assert.equal(opts.children[0].dataset.lang, "arb");
  assert.equal(count.textContent, "646개 중 1개");
});
