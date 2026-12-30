// The models controller talks to /api/models and paints real elements, so the
// tests give it a paper-thin page: elements that are plain objects, a fetch
// that answers from a script, and a setTimeout that records the poll instead
// of running it (the real one would keep polling for the life of the test).
// What is asserted is what a user would see or the engine would receive: the
// dialog's words, which endpoints were called, and when the dub restarts.
//
// Run with: node --test ui/src/modelsDialog.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initModelsUi } from "./modelsDialog.mjs";
import { loadTable, setLanguage } from "./i18n.mjs";

function makeEl(id) {
  const classes = new Set();
  return {
    id, textContent: "", className: "", hidden: false, open: false,
    style: {}, dataset: {}, children: [], listeners: {}, onclick: null, type: "",
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    replaceChildren: function () { this.children = []; },
    append: function (...kids) { this.children.push(...kids); },
    addEventListener: function (ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    click: function () { for (const fn of this.listeners.click || []) fn(); },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

/** A page, a fetch log and a stopped clock. `fetchModels` is the rows the next
 * GET /api/models answers with; `write` records every other call. */
function harness({ rows = [], shell = null, ramOk = true } = {}) {
  const els = new Map();
  const $ = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  const state = { rows, calls: [], timers: [], started: 0, settings: 0, painted: [] };

  const realFetch = globalThis.fetch;
  const realDocument = globalThis.document;
  const realWindow = globalThis.window;
  const realSetTimeout = globalThis.setTimeout;
  globalThis.document = Object.assign(makeEl("document"), { createElement: (tag) => makeEl(tag) });
  globalThis.window = makeEl("window");
  globalThis.setTimeout = (fn, ms) => { state.timers.push({ fn, ms }); return state.timers.length; };
  globalThis.fetch = async (url, opts) => {
    state.calls.push(`${(opts && opts.method) || "GET"} ${url}`);
    if (url === "/api/models") return { ok: true, json: async () => ({ models: state.rows }) };
    return state.responses?.[url] ?? { ok: true, json: async () => ({}) };
  };
  state.restore = () => {
    globalThis.fetch = realFetch;
    globalThis.document = realDocument;
    globalThis.window = realWindow;
    globalThis.setTimeout = realSetTimeout;
  };

  const api = initModelsUi({
    $,
    onStartDubbing: () => { state.started += 1; },
    onOpenSettings: () => { state.settings += 1; },
    onUsePerso: () => { state.usePerso = (state.usePerso || 0) + 1; },
    onRowsChanged: (r) => { state.painted.push(r); },
    shell,
    keepPolling: () => state.keepPolling === true,
    ramOk: () => ramOk,
    // The Delete dialog: records the question, answers Delete unless a test says No.
    askToDelete: async (q) => { (state.askedToDelete ||= []).push(q); return state.deleteAnswer ?? true; },
    record: (name, props) => { (state.steps ||= []).push([name, props]); },
  });
  return { $, api, state };
}

/** A stand-in for window.persodubShell: records what the page asked of the
 * desktop app, answers installs from a script, and can send progress. */
function fakeShell({ install = async () => ({ ok: true }) } = {}) {
  const shell = { asked: [], progress: null };
  shell.installPack = async (id) => { shell.asked.push(`install ${id}`); return install(id); };
  shell.cancelPack = async (id) => { shell.asked.push(`cancel ${id}`); };
  shell.removePack = async (id) => { shell.asked.push(`remove ${id}`); return { ok: true }; };
  shell.onInstallProgress = (cb) => { shell.progress = cb; };
  return shell;
}

const ENGINE = { id: "engine", role: "pack", name: "Python + PyTorch", bytes: 2e9, state: "not_downloaded" };
const WHISPER = { id: "whisper", role: "stt", name: "Whisper", bytes: 2.9e9, state: "not_downloaded" };
const PACK_409 = { missing: [
  { id: "engine", kind: "pack", name: "Python + PyTorch", bytes: 2e9 },
  { id: "whisper", kind: "model", name: "Whisper", bytes: 2.9e9 },
] };

/** Let the module's own awaits run out (its fetches resolve immediately). */
const settle = () => new Promise((r) => setImmediate(r));

/** The Settings catalog's model rows, without the group headings between them. */
const listRows = (h) => h.$("modelsList").children.filter((c) => c.className.includes("model-row"));

/** What the browser does when an event reaches `el`: its listeners run. */
const fire = (el, ev) => { for (const fn of el.listeners[ev] || []) fn({}); };
/** The timers set for the next tick -- not the 2s poll's. */
const nextTick = (h) => h.state.timers.filter((x) => x.ms === 0);

const DETAIL_TWO = {
  missing: [{ id: "whisper", name: "Whisper", bytes: 1.5e9 },
            { id: "qwen3-tts", name: "Qwen3 TTS", bytes: 2.5e9 }],
  total_bytes: 4e9,
};
const ready = (id, name, bytes) => ({ id, name, bytes, state: "ready", progress: 100 });
const downloading = (id, name, bytes, progress) => ({ id, name, bytes, state: "downloading", progress });

test("refreshModels stores the rows and hands them to the page's repaint", async (t) => {
  const h = harness({ rows: [ready("whisper", "Whisper", 1e9)] });
  t.after(h.state.restore);

  const rows = await h.api.refreshModels();

  assert.deepEqual(h.state.calls, ["GET /api/models"]);
  assert.equal(rows.length, 1);
  assert.equal(h.api.modelRow("whisper").name, "Whisper");
  assert.equal(h.api.modelRow("nope"), null);
  assert.equal(h.state.painted.length, 1);
  assert.deepEqual(h.state.painted[0], rows);
});

test("a failed /api/models keeps the rows it already had", async (t) => {
  const h = harness({ rows: [ready("whisper", "Whisper", 1e9)] });
  t.after(h.state.restore);
  await h.api.refreshModels();

  globalThis.fetch = async () => { throw new Error("engine down"); };
  await h.api.refreshModels();

  assert.equal(h.api.modelRow("whisper").name, "Whisper");
});

test("showModelsDialog paints the 409's title and line and opens the overlay", async (t) => {
  const h = harness();
  t.after(h.state.restore);

  h.api.showModelsDialog(DETAIL_TWO);

  assert.equal(h.$("mnTitle").textContent, "Download 4.0 GB?");
  assert.equal(h.$("mnLine").textContent,
    "A one-time download, separate from the app install.\nNeeds 8 GB of memory (16 GB recommended).");
  assert.equal(h.$("mnError").textContent, "");
  assert.equal(h.$("mnProgress").hidden, true);
  assert.equal(h.$("mnDownload").hidden, false);
  assert.equal(h.$("mnCancel").hidden, true);
  assert.equal(h.$("modelsNeededOverlay").classList.contains("open"), true);
});

test("the dub's download says the room left and the memory it needs, and Download and Start is on", (t) => {
  const h = harness();
  t.after(h.state.restore);
  h.api.showModelsDialog({ ...DETAIL_TWO, free_bytes: 112.4e9 });
  assert.equal(h.$("mnLine").textContent,
    "A one-time download, separate from the app install.\n112.4 GB free · Needs 8 GB of memory (16 GB recommended).");
  assert.equal(h.$("mnError").textContent, "");
  assert.equal(h.$("mnDownload").disabled, false);
});

// Run on after the sentence, the room left broke as "남은 / 공간" in the
// middle of the dialog (owner, 2026-10-22, 5): the sentence is one line, and
// the room left with the memory note is the next, as the approved picture
// draws them. The stylesheet keeps the break (indexHtml.test.mjs).
async function inKorean(t) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true,
    json: async () => JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8")) });
  await loadTable("ko");
  globalThis.fetch = real;
  setLanguage("ko");
  t.after(() => setLanguage("en"));
}
test("in Korean the dialog says the sentence, then the room left and the memory on a line of their own", async (t) => {
  await inKorean(t);
  const h = harness();
  t.after(h.state.restore);
  // A first dubbing on this computer: the voice parts, 9.6 GB.
  h.api.showModelsDialog({ missing: [{ id: "engine", kind: "pack", bytes: 2.0e9 }, { id: "whisper", kind: "model", bytes: 3.091e9 },
                                     { id: "qwen3-tts", kind: "model", bytes: 4.544e9 }], free_bytes: 21.8e9 });
  assert.equal(h.$("mnTitle").textContent, "9.6 GB를 다운로드할까요?");
  assert.deepEqual(h.$("mnLine").textContent.split("\n"),
    ["앱 설치와 따로, 처음 한 번만 다운로드해요.", "남은 공간 21.8 GB · 메모리 8 GB 이상 필요 (16 GB 권장)"]);
  // No voice part (the owner's 2.5 GB): no memory note, and the room left alone on its line.
  h.api.showModelsDialog({ missing: [{ id: "vocal-separator", kind: "model", bytes: 0.913e9 },
                                     { id: "ollama-runtime", kind: "pack", bytes: 0.46e9 }, { id: "hunyuan", kind: "model", bytes: 1.1e9 }],
                           free_bytes: 21.8e9 });
  assert.equal(h.$("mnTitle").textContent, "2.5 GB를 다운로드할까요?");
  assert.deepEqual(h.$("mnLine").textContent.split("\n"), ["앱 설치와 따로, 처음 한 번만 다운로드해요.", "남은 공간 21.8 GB"]);
});

test("a computer short of memory gets the red line instead, and no download", (t) => {
  const h = harness({ ramOk: false });
  t.after(h.state.restore);
  h.api.showModelsDialog({ ...DETAIL_TWO, free_bytes: 112.4e9 });
  assert.equal(h.$("mnLine").textContent, "A one-time download, separate from the app install.\n112.4 GB free");
  assert.equal(h.$("mnError").textContent,
    "This computer does not have enough memory to dub on this computer. Try the All-in-one dubbing model.");
  assert.equal(h.$("mnDownload").disabled, true);
  assert.equal(h.$("mnSettings").hidden, false);   // Use Perso API is the way round
});

test("a download that is not a dub's (Separate audio) says nothing about memory", (t) => {
  const h = harness({ ramOk: false });
  t.after(h.state.restore);
  h.api.showModelsDialog({ ...PACK_409, purpose: "separating audio" });
  assert.equal(h.$("mnLine").textContent, "A one-time download, separate from the app install.");
  assert.equal(h.$("mnError").textContent, "");
  assert.equal(h.$("mnDownload").disabled, false);
});

test("Download and Start fetches only what is missing and swaps the buttons", async (t) => {
  const h = harness({ rows: [ready("whisper", "Whisper", 1.5e9)] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  h.state.calls.length = 0;
  h.api.showModelsDialog(DETAIL_TWO);

  h.$("mnDownload").click();
  await settle();

  // Whisper is already on disk; only the voice model is asked for.
  assert.deepEqual(h.state.calls.slice(0, 1), ["POST /api/models/qwen3-tts/download"]);
  assert.equal(h.$("mnDownload").hidden, true);
  assert.equal(h.$("mnSettings").hidden, true);
  assert.equal(h.$("mnCancel").hidden, false);
  assert.equal(h.$("mnProgress").hidden, false);
});

test("the dialog polls every 2s while the download runs, then stops", async (t) => {
  const h = harness({ rows: [downloading("whisper", "Whisper", 1.5e9, 40),
                             downloading("qwen3-tts", "Qwen3 TTS", 2.5e9, 0)] });
  t.after(h.state.restore);
  h.api.showModelsDialog(DETAIL_TWO);

  h.$("mnDownload").click();
  await settle();

  assert.deepEqual(h.state.timers.map((x) => x.ms), [2000]);
  // 40% of 1.5GB out of 4GB = 15%, byte-weighted: one number, nothing else.
  assert.equal(h.$("mnTitle").textContent, "Downloading 15%");
  assert.equal(h.$("mnLine").textContent, "");
  assert.equal(h.$("mnBar").style.width, "15%");

  // The next tick finds them both on disk: no further timer, and no dub yet
  // started before that moment.
  assert.equal(h.state.started, 0);
  h.state.rows = [ready("whisper", "Whisper", 1.5e9),
                  ready("qwen3-tts", "Qwen3 TTS", 2.5e9)];
  await h.state.timers.pop().fn();
  await settle();

  assert.equal(h.state.started, 1);
  assert.deepEqual(h.state.timers, []);
  // Each download is a step when it starts and when the poll finds it on disk (2026-12-09).
  assert.deepEqual(h.state.steps.map(([n, p]) => `${n} ${p.model} ${p.outcome}`).sort(), [
    "model_download qwen3-tts done", "model_download qwen3-tts started",
    "model_download whisper done", "model_download whisper started"]);
});

test("the dub restarts exactly once when every pending model is ready", async (t) => {
  const h = harness({ rows: [ready("whisper", "Whisper", 1.5e9),
                             ready("qwen3-tts", "Qwen3 TTS", 2.5e9)] });
  t.after(h.state.restore);
  h.api.showModelsDialog(DETAIL_TWO);
  h.$("mnDownload").click();
  await settle();

  assert.equal(h.state.started, 1);
  assert.equal(h.$("modelsNeededOverlay").classList.contains("open"), false);

  // Later refreshes have no pending dub left to start.
  await h.api.refreshModels();
  await h.api.refreshModels();
  assert.equal(h.state.started, 1);
});

test("a stalled model says so in the dialog without cancelling the dub", async (t) => {
  const h = harness({ rows: [downloading("whisper", "Whisper", 1.5e9, 50),
                             { id: "qwen3-tts", name: "Qwen3 TTS", bytes: 2.5e9,
                               state: "paused", error: "Not enough space on this computer." }] });
  t.after(h.state.restore);
  h.api.showModelsDialog(DETAIL_TWO);

  h.$("mnDownload").click();
  await settle();

  assert.equal(h.$("mnError").textContent,
    "Qwen3 TTS stopped: Not enough space on this computer. Resume it from the line under its dropdown.");
  assert.equal(h.state.started, 0);
});

test("Cancel stops the downloads that are running and closes the dialog", async (t) => {
  const h = harness({ rows: [downloading("whisper", "Whisper", 1.5e9, 20),
                             { id: "qwen3-tts", name: "Qwen3 TTS", bytes: 2.5e9,
                               state: "paused" }] });
  t.after(h.state.restore);
  h.api.showModelsDialog(DETAIL_TWO);
  h.$("mnDownload").click();
  await settle();
  h.state.calls.length = 0;

  h.$("mnCancel").click();
  await settle();

  // Only the live download is cancelled; the paused one keeps its pieces.
  assert.deepEqual(h.state.calls.filter((c) => c.includes("/cancel")),
                   ["POST /api/models/whisper/cancel"]);
  assert.equal(h.$("modelsNeededOverlay").classList.contains("open"), false);
  // With the dub gone, a later refresh must not start it.
  h.state.rows = [ready("whisper", "Whisper", 1.5e9),
                  ready("qwen3-tts", "Qwen3 TTS", 2.5e9)];
  await h.api.refreshModels();
  assert.equal(h.state.started, 0);
});

test("Cancel before any download started asks the engine for nothing", async (t) => {
  const h = harness();
  t.after(h.state.restore);
  h.api.showModelsDialog(DETAIL_TWO);

  h.$("mnCancel").click();

  assert.deepEqual(h.state.calls, []);
  assert.equal(h.$("modelsNeededOverlay").classList.contains("open"), false);
});

// No Cancel beside the X until something downloads (owner, 2026-12-30): the X, Escape and a press outside
// are Cancel before it and hide it while it runs, and Cancel then stands in sight to stop the downloads.
test("the X is Cancel before a download and Hide while one runs, and Cancel is in sight only then", async (t) => {
  const h = harness({ rows: [downloading("whisper", "Whisper", 1.5e9, 20)] });
  t.after(h.state.restore);
  const dismiss = () => { for (const fn of h.$("modelsNeededOverlay").listeners.dismiss || []) fn(); };
  h.api.showModelsDialog(DETAIL_TWO);
  assert.equal(h.$("mnCancel").hidden, true);
  dismiss();
  assert.equal(h.$("modelsNeededOverlay").classList.contains("open"), false);
  assert.deepEqual(h.state.calls, []);
  h.api.showModelsDialog(DETAIL_TWO);
  h.$("mnDownload").click();
  await settle();
  assert.equal(h.$("mnCancel").hidden, false);
  h.state.calls.length = 0;
  dismiss();
  assert.equal(h.$("modelsNeededOverlay").classList.contains("open"), false);
  assert.deepEqual(h.state.calls.filter((c) => c.includes("/cancel")), [], "hidden, the downloads go on");
});

test("hidden by the X while it downloads, the dub stays pending, and the topbar chip brings the dialog back", async (t) => {
  const h = harness({ rows: [downloading("whisper", "Whisper", 1.5e9, 20)] });
  t.after(h.state.restore);
  h.api.showModelsDialog(DETAIL_TWO);
  h.$("mnDownload").click();
  await settle();

  const paintsBefore = h.state.painted.length;
  for (const fn of h.$("modelsNeededOverlay").listeners.dismiss || []) fn();
  assert.equal(h.$("modelsNeededOverlay").classList.contains("open"), false);
  assert.equal(h.state.painted.length, paintsBefore + 1, "the page repaints, so its chip can show in the dialog's place");

  h.api.reopenDialogOrSettings();
  assert.equal(h.$("modelsNeededOverlay").classList.contains("open"), true);
  assert.equal(h.state.settings, 0);

  // With nothing pending the same chip opens the Settings catalog instead.
  h.$("mnCancel").click();
  h.api.reopenDialogOrSettings();
  assert.equal(h.state.settings, 1);
});

test("Use Perso API closes the dialog and hands the switch to the page", (t) => {
  const h = harness();
  t.after(h.state.restore);
  h.api.showModelsDialog({ missing: [{ id: "engine", kind: "pack", name: "Python + PyTorch", bytes: 2e9 }] });
  assert.equal(h.$("mnSettings").hidden, false);
  h.$("mnSettings").click();
  assert.equal(h.state.usePerso, 1);
  assert.equal(h.$("modelsNeededOverlay").classList.contains("open"), false);
});

test("the Settings catalog lists a row per model with the right button", async (t) => {
  const h = harness({ rows: [
    ready("whisper", "Whisper", 1.5e9),
    downloading("qwen3-tts", "Qwen3 TTS", 2.5e9, 30),
    { id: "hunyuan", name: "Hunyuan", bytes: 1.1e9, state: "paused" },
    { id: "gemma", name: "Gemma", bytes: 3e9, state: "not_downloaded" },
  ] });
  t.after(h.state.restore);

  await h.api.refreshModels();

  const rows = listRows(h);
  assert.equal(rows.length, 4);
  const cells = (i) => rows[i].children.map((c) => c.textContent);
  assert.deepEqual(cells(0), ["Whisper", "1.5 GB", "Ready", "Remove"]);
  assert.deepEqual(cells(1), ["Qwen3 TTS", "2.5 GB", "Downloading Qwen3 TTS… 30%", "Cancel"]);
  assert.deepEqual(cells(2), ["Hunyuan", "1.1 GB", "Paused", "Resume"]);
  // Nothing downloaded yet reads as its size alone, with no status beside it.
  assert.deepEqual(cells(3), ["Gemma", "3.0 GB", "", "Download"]);
  assert.equal(h.$("modelsSummary").textContent,
    "4 models · 1.5 GB on this computer · downloading");
  // The mark Settings reads to open on the Models tab.
  assert.equal(h.$("modelsFold").dataset.attention, "1");
});

test("a quiet catalog counts what is on disk and asks for no attention", async (t) => {
  const h = harness({ rows: [ready("whisper", "Whisper", 1.5e9),
                             { id: "gemma", name: "Gemma", bytes: 3e9, state: "not_downloaded" }] });
  t.after(h.state.restore);

  await h.api.refreshModels();

  assert.equal(h.$("modelsSummary").textContent, "2 models · 1.5 GB on this computer");
  assert.equal(h.$("modelsFold").dataset.attention, "");
});

test("a catalog row's button calls the endpoint it is labelled with", async (t) => {
  const h = harness({ rows: [ready("whisper", "Whisper", 1e9)] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  h.state.calls.length = 0;

  const btn = () => listRows(h)[0].children[3];
  btn().onclick();   // Remove: the first press only asks
  await settle();
  assert.equal(btn().textContent, "Remove 1.0 GB?");
  assert.equal(h.state.calls.length, 0, "nothing removed on one press");
  btn().onclick();   // the second press removes
  await settle();

  assert.equal(h.state.calls[0], "DELETE /api/models/whisper");
});


test("the Remove question carries the size, and a paused download is said as paused", async (t) => {
  const h = harness({ rows: [ready("whisper", "Whisper", 1e9),
                             { id: "hunyuan", name: "Hunyuan", bytes: 1.1e9, state: "paused" }] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  assert.equal(h.$("modelsSummary").textContent, "2 models · 1.0 GB on this computer · a download is paused");
  const btn = () => listRows(h)[0].children[3];
  btn().onclick();
  await settle();
  assert.equal(btn().textContent, "Remove 1.0 GB?");
});

test("a refused Remove shows the engine's own sentence", async (t) => {
  const h = harness({ rows: [ready("whisper", "Whisper", 1e9)] });
  t.after(h.state.restore);
  const pass = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (opts && opts.method === "DELETE") {
      return { ok: false, json: async () => ({ detail: "It is in use by a running job." }) };
    }
    return pass(url, opts);
  };

  await h.api.removeModel("whisper");

  assert.equal(h.$("modelsError").textContent, "It is in use by a running job.");
});

test("Remove with the engine gone says to check the engine", async (t) => {
  const h = harness();
  t.after(h.state.restore);
  globalThis.fetch = async () => { throw new Error("offline"); };

  await h.api.removeModel("whisper");

  assert.equal(h.$("modelsError").textContent, "Could not remove it. Is PersoDub running?");
});

test("downloadModel and cancelModel hit their endpoints and start the poll", async (t) => {
  const h = harness({ rows: [downloading("whisper", "Whisper", 1e9, 5)] });
  t.after(h.state.restore);

  await h.api.downloadModel("whisper");
  await settle();
  assert.equal(h.state.calls[0], "POST /api/models/whisper/download");
  assert.deepEqual(h.state.timers.map((x) => x.ms), [2000]);

  // The poll is a single loop: a second operation does not add a second one.
  h.state.timers.length = 0;
  await h.api.cancelModel("whisper");
  await settle();
  assert.equal(h.state.calls.includes("POST /api/models/whisper/cancel"), true);
  assert.deepEqual(h.state.timers, []);
});


// A refresh that rebuilt the list between pointerdown and click took the
// pressed button away, so the click reached no button: the second Cancel on
// Gemma sent nothing and the download went on (Windows C18, 2026-10-20).
test("a refresh during a press keeps the pressed Cancel, and its click still stops the download", async (t) => {
  const h = harness({ rows: [downloading("gemma", "Gemma 3", 8e9, 7)] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const cancel = listRows(h)[0].children[3];
  assert.equal(cancel.textContent, "Cancel");

  fire(h.$("modelsList"), "pointerdown");
  h.state.rows = [downloading("gemma", "Gemma 3", 8e9, 24)];
  await h.api.refreshModels();   // the focus refresh a click into a background window starts
  assert.equal(listRows(h)[0].children[3], cancel, "the button under the finger is still on screen");

  fire(document, "pointerup");
  cancel.onclick();
  await settle();
  assert.equal(h.state.calls.includes("POST /api/models/gemma/cancel"), true);
});

test("the refresh a press held back is drawn just after the release, however the press ends", async (t) => {
  const h = harness({ rows: [downloading("gemma", "Gemma 3", 8e9, 7)] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const status = () => listRows(h)[0].children[2].textContent;

  let pct = 7;
  for (const [el, ev] of [[document, "pointerup"], [document, "pointercancel"],
                          [window, "blur"], [document, "visibilitychange"]]) {
    fire(h.$("modelsList"), "pointerdown");
    pct += 1;
    h.state.rows = [downloading("gemma", "Gemma 3", 8e9, pct)];
    await h.api.refreshModels();
    assert.equal(status(), `Downloading Gemma 3… ${pct - 1}%`, `held back until ${ev}`);

    assert.equal(nextTick(h).length, 0);
    fire(el, ev);
    // A tick later, so the click that follows pointerup lands first.
    const later = nextTick(h);
    assert.equal(later.length, 1, `${ev} sends the repaint`);
    h.state.timers.splice(h.state.timers.indexOf(later[0]), 1);
    later[0].fn();
    assert.equal(status(), `Downloading Gemma 3… ${pct}%`, `drawn after ${ev}`);
  }
});

test("a refresh with no press rebuilds the list at once, and a keyboard click still cancels", async (t) => {
  const h = harness({ rows: [downloading("gemma", "Gemma 3", 8e9, 7)] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const before = listRows(h)[0].children[3];

  h.state.rows = [downloading("gemma", "Gemma 3", 8e9, 24)];
  await h.api.refreshModels();
  assert.equal(listRows(h)[0].children[2].textContent, "Downloading Gemma 3… 24%");
  assert.notEqual(listRows(h)[0].children[3], before, "rebuilt, as it always was");
  assert.deepEqual(nextTick(h), [], "nothing waits for a release");
  // A release with no press before it schedules nothing either.
  fire(document, "pointerup");
  assert.deepEqual(nextTick(h), []);

  // Enter or Space on the focused button: a click with no pointer before it.
  listRows(h)[0].children[3].onclick();
  await settle();
  assert.equal(h.state.calls.includes("POST /api/models/gemma/cancel"), true);
});

// ── packs: the desktop app installs them, then the models download ─────────
test("Download and Start installs the packs through the desktop app first, then downloads the models", async (t) => {
  const shell = fakeShell({ install: async (id) => {
    // The pack lands on disk: the next GET /api/models says so.
    h.state.rows = [{ ...ENGINE, state: "ready" }, WHISPER];
    return { ok: true };
  } });
  const h = harness({ rows: [ENGINE, WHISPER], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  h.api.showModelsDialog(PACK_409);
  assert.equal(h.$("mnTitle").textContent, "Download 4.9 GB?");   // 4.9e9 bytes
  h.$("mnDownload").click();
  await settle(); await settle(); await settle();
  assert.deepEqual(shell.asked, ["install engine"]);
  // The model's download went out only after the pack was in.
  const order = h.state.calls.filter((c) => c.startsWith("POST"));
  assert.deepEqual(order, ["POST /api/models/whisper/download"]);
  assert.equal(h.state.started, 0, "the dub waits for the model");
});

test("while a pack installs the dialog shows its progress line, and Cancel stops it through the desktop app", async (t) => {
  let finish;
  const shell = fakeShell({ install: () => new Promise((r) => { finish = r; }) });
  const h = harness({ rows: [ENGINE], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  h.api.showModelsDialog({ missing: [PACK_409.missing[0]] });
  h.$("mnDownload").click();
  await settle();
  // Before a byte counts the shell sends no percent: no number, where 0% held
  // for seconds read as stuck (Windows C2). The Settings row says the same.
  shell.progress({ pack: "engine", stepId: "venv-engines", title: "Installing Python + PyTorchs", state: "start", pct: null });
  assert.equal(h.$("mnTitle").textContent, "Getting ready…");
  assert.equal(h.$("mnBar").style.width, "0%");
  assert.equal(listRows(h)[0].children[2].textContent, "Getting ready… · Installing Python + PyTorchs");
  shell.progress({ pack: "engine", stepId: "venv-engines", title: "Installing Python + PyTorchs", state: "progress", detail: "torch 40%", pct: 40 });
  assert.equal(h.$("mnBar").style.width, "40%", "the bar follows the pack's percent, not the engine's row");
  // Only the percent: which file or step it is on is not shown (user, 2026-09-28).
  assert.equal(h.$("mnTitle").textContent, "Downloading 40%");
  assert.equal(h.$("mnLine").textContent, "");
  h.$("mnCancel").click();
  assert.deepEqual(shell.asked, ["install engine", "cancel engine"]);
  finish({ ok: false, reason: "Cancelled." });
  await settle(); await settle();
});

test("a retry notice is shown on its own, so the Settings row does not cut it off", async (t) => {
  let finish;
  const shell = fakeShell({ install: () => new Promise((r) => { finish = r; }) });
  const h = harness({ rows: [ENGINE], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const p = h.api.downloadModel("engine");
  await settle();
  shell.progress({ pack: "engine", stepId: "models", title: "Downloading sound-separation model (~80 MB)", state: "progress", pct: 63, detail: "Connection problem, retrying (2/3)" });
  // The Settings row keeps 34 characters: the step title in front of the
  // notice hid the word "retrying" behind an ellipsis (W22, 2026-09-22).
  const row = listRows(h)[0];
  assert.equal(row.children[2].textContent, "Connection problem, retrying (2/3)");
  assert.equal(row.children[3].textContent, "Cancel");
  shell.progress({ pack: "engine", stepId: "models", title: "Downloading sound-separation model (~80 MB)", state: "progress", pct: 63, detail: "Folder is blocked, retrying (2/3)" });
  assert.equal(listRows(h)[0].children[2].textContent, "Folder is blocked, retrying (2/3)");
  // The next ordinary progress line puts the title back.
  shell.progress({ pack: "engine", stepId: "models", title: "Downloading sound-separation model (~80 MB)", state: "progress", pct: 70, detail: "12 MB / 80 MB" });
  assert.equal(listRows(h)[0].children[2].textContent, "Downloading Python + PyTorch… 70% · Downloading sound-separation model (~80 MB): 12 MB / 80 MB");
  finish({ ok: true });
  await p; await settle();
});

test("a pack the desktop app could not install stops the dub and says why, with the button back", async (t) => {
  const shell = fakeShell({ install: async () => ({ ok: false, reason: "Not enough space: needs 2.0 GB." }) });
  const h = harness({ rows: [ENGINE, WHISPER], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  h.api.showModelsDialog(PACK_409);
  h.$("mnDownload").click();
  await settle(); await settle(); await settle();
  assert.equal(h.$("mnError").textContent, "Python + PyTorch: Not enough space: needs 2.0 GB.");
  assert.equal(h.$("mnDownload").hidden, false);
  assert.ok(!h.state.calls.some((c) => c.startsWith("POST")), "no model download was started");
});

// The dev build's refusal comes right after Start: the title stayed
// "Downloading 0%" above the reason and the Download button (click-through, 2026-10-21).
test("a pack that fails at once puts the dialog's opening words back, without the bar or a percent", async (t) => {
  const shell = fakeShell({ install: async () => ({ ok: false, reason: "This build carries no bundled files to install from." }) });
  const h = harness({ rows: [ENGINE, WHISPER], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  h.api.showModelsDialog(PACK_409);
  const opening = [h.$("mnTitle").textContent, h.$("mnLine").textContent];
  h.$("mnDownload").click();
  await settle(); await settle(); await settle();
  assert.equal(h.$("mnError").textContent, "Python + PyTorch: This build carries no bundled files to install from.");
  assert.deepEqual([h.$("mnTitle").textContent, h.$("mnLine").textContent], opening);
  assert.equal(h.$("mnProgress").hidden, true);
  assert.equal(h.$("mnDownload").hidden, false);
});

test("without the desktop app a pack cannot be installed from the page, and the dialog says so", async (t) => {
  const h = harness({ rows: [ENGINE, WHISPER] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  h.api.showModelsDialog(PACK_409);
  h.$("mnDownload").click();
  await settle(); await settle();
  assert.equal(h.$("mnError").textContent, "Python + PyTorch: Installed by PersoDub.");
  assert.ok(!h.state.calls.some((c) => c.startsWith("POST")));
});

test("the Settings catalog's pack rows ask the desktop app to install or remove, and are read-only without it", async (t) => {
  const shell = fakeShell();
  const h = harness({ rows: [ENGINE, { ...ENGINE, id: "ollama-runtime", name: "Ollama", state: "ready" }], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const [engineRow, runtimeRow] = listRows(h);
  const btn = (row) => row.children[3];
  assert.equal(btn(engineRow).textContent, "Download");
  // Which row and what the press does, by name (G39: every row's was model_btn).
  assert.deepEqual([btn(engineRow).dataset.press, btn(runtimeRow).dataset.press], ["model_download_engine", "model_remove_ollama-runtime"]);
  btn(engineRow).onclick();
  await settle(); await settle();
  assert.equal(btn(runtimeRow).textContent, "Remove");
  // Remove asks the engine first (it knows whether a dub is running); its
  // "packs are the desktop app's" refusal is the all-clear.
  h.state.responses = { "/api/models/ollama-runtime": { ok: false, json: async () => ({ detail: "PersoDub installs this itself." }) } };
  btn(runtimeRow).onclick();   // the Delete dialog asks, and Delete is pressed
  await settle(); await settle(); await settle();
  assert.deepEqual(shell.asked, ["install engine", "remove ollama-runtime"]);
  assert.ok(h.state.calls.includes("DELETE /api/models/ollama-runtime"));

  // A dub in progress: the engine's sentence is shown and the desktop app is not asked.
  h.state.responses = { "/api/models/ollama-runtime": { ok: false, json: async () => ({ detail: "Dubbing is running right now. Wait for it to finish, then remove the model." }) } };
  btn(runtimeRow).onclick();
  await settle(); await settle(); await settle();
  assert.deepEqual(shell.asked, ["install engine", "remove ollama-runtime"], "not asked again");
  assert.match(h.$("modelsError").textContent, /Dubbing is running/);

  const bare = harness({ rows: [ENGINE] });
  t.after(bare.state.restore);
  await bare.api.refreshModels();
  const row = listRows(bare)[0];
  assert.equal(btn(row).disabled, true);
  assert.equal(row.children[2].textContent, "Installed by PersoDub");
});

test("removing Python + PyTorch or Ollama asks in the Delete dialog what stops working, and No keeps it", async (t) => {
  const shell = fakeShell();
  const h = harness({ rows: [{ ...ENGINE, state: "ready" },
                             { ...ENGINE, id: "ollama-runtime", name: "Ollama", bytes: 0.46e9, state: "ready" },
                             { ...ENGINE, id: "subtitle-eraser", name: "Subtitle eraser", bytes: 1.0e9, state: "ready" }], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const btn = (name) => listRows(h).find((r) => r.children[0].textContent === name).children[3];

  h.state.deleteAnswer = false;   // Keep it
  btn("Python + PyTorch").onclick();
  await settle(); await settle(); await settle();
  assert.deepEqual(h.state.askedToDelete, [{
    title: "Delete Python + PyTorch?",
    line: "Without it, this computer cannot separate the background, transcribe or make voices.",
  }]);
  assert.equal(btn("Python + PyTorch").textContent, "Remove", "no second-press question on the button");
  assert.ok(!h.state.calls.some((c) => c.startsWith("DELETE")), "kept: the engine is not even asked");
  assert.deepEqual(shell.asked, []);

  h.state.deleteAnswer = true;    // Delete
  btn("Python + PyTorch").onclick();
  await settle(); await settle(); await settle();
  assert.ok(h.state.calls.includes("DELETE /api/models/engine"), "one press and a yes goes on to remove it");

  btn("Ollama").onclick();
  await settle();
  assert.deepEqual(h.state.askedToDelete.at(-1),
                   { title: "Delete Ollama?", line: "Without it, the translation models on this computer cannot run." });

  // Anything else keeps its two presses and asks nothing in a dialog.
  const asked = h.state.askedToDelete.length;
  btn("Subtitle eraser").onclick();
  await settle();
  assert.equal(btn("Subtitle eraser").textContent, "Remove 1.0 GB?");
  assert.equal(h.state.askedToDelete.length, asked);
});

test("an Ollama pull that failed before it began is told in the dialog, not polled at 0% forever", async (t) => {
  const h = harness({ rows: [{ id: "hunyuan", role: "translate", name: "Hunyuan", bytes: 1.1e9, state: "not_downloaded" }] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  h.api.showModelsDialog({ missing: [{ id: "hunyuan", kind: "model", name: "Hunyuan", bytes: 1.1e9 }] });
  h.$("mnDownload").click();
  await settle();
  // The runtime refused the connection: no pieces on disk, so not "paused" -- just failed.
  h.state.rows = [{ id: "hunyuan", role: "translate", name: "Hunyuan", bytes: 1.1e9, state: "not_downloaded", error: "Connection lost." }];
  await h.api.refreshModels();
  assert.match(h.$("mnError").textContent, /Hunyuan stopped: Connection lost\./);
});

test("a download the engine refuses shows its sentence instead of starting nothing", async (t) => {
  const h = harness({ rows: [{ id: "hunyuan", role: "translate", name: "Hunyuan", bytes: 1.1e9, state: "not_downloaded" }] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  h.state.responses = { "/api/models/hunyuan/download": { ok: false, json: async () => ({ detail: "Local translation models (Hunyuan, Gemma 3) need a program called Ollama to run. Download it in Settings > Models." }) } };
  await h.api.downloadModel("hunyuan");
  assert.equal(h.$("modelsError").textContent, "Hunyuan: Local translation models (Hunyuan, Gemma 3) need a program called Ollama to run. Download it in Settings > Models.");
});

test("a ready row says what it is for after its status, and a row on its way says only its status", async (t) => {
  const h = harness({ rows: [
    { id: "gemma", role: "translate", name: "Gemma 3", bytes: 8.1e9, state: "ready", hint: "More careful" },
    { id: "hunyuan", role: "translate", name: "Hunyuan", bytes: 1.1e9, state: "downloading", progress: 10, hint: "Small and quick" },
  ] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const [gemma, hunyuan] = listRows(h);
  assert.deepEqual(gemma.children[0].children, [], "nothing under the name");
  const note = gemma.children[2].children[0];
  assert.equal(note.className, "model-note");
  assert.equal(note.textContent, "More careful");
  assert.equal(hunyuan.children[2].textContent, "Downloading Hunyuan… 10%");
  assert.deepEqual(hunyuan.children[2].children, [], "no note beside a download's line");
});

test("Demucs is listed under Audio separation as part of Python + PyTorch, with no button of its own", async (t) => {
  const demucs = { id: "demucs", role: "sep", name: "Demucs", bytes: 0.081e9, comes_with: "engine",
                   hint: "Default · Comes with Python + PyTorch" };
  const h = harness({ rows: [{ ...demucs, state: "ready" },
                             { id: "vocal-separator", role: "sep", name: "Mel-Band RoFormer", bytes: 0.9e9, state: "not_downloaded" },
                             { ...ENGINE, state: "ready" }] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const [row, roformer] = listRows(h);
  assert.deepEqual(row.children.map((c) => c.textContent), ["Demucs", "0.1 GB", "Ready", ""]);
  assert.equal(row.children[2].children[0].textContent, "Default · Comes with Python + PyTorch");
  assert.notEqual(row.children[3].className, "btn btn-outline model-btn", "nothing to press");
  assert.equal(roformer.children[3].textContent, "Download");
  assert.equal(h.$("modelsSummary").textContent, "3 models · 2.1 GB on this computer");
  // Before Python + PyTorch is here: no state of its own, only where it comes from.
  h.state.rows = [{ ...demucs, state: "not_downloaded" }];
  await h.api.refreshModels();
  const [missing] = listRows(h);
  assert.equal(missing.children[2].children[0].textContent, "Default · Comes with Python + PyTorch");
  assert.equal(missing.children[3].className, "", "still nothing to press");
});

test("the rows sit under a heading for each purpose, each with what its ready rows take", async (t) => {
  const h = harness({ rows: [
    { ...ENGINE, state: "ready" },
    { id: "whisper", role: "stt", name: "Whisper", bytes: 3.1e9, state: "ready" },
    { id: "gemma", role: "translate", name: "Gemma 3", bytes: 8.1e9, state: "not_downloaded" },
    { id: "hunyuan", role: "translate", name: "Hunyuan", bytes: 1.1e9, state: "ready" },
  ] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  // Headings and rows are siblings in the one list, each heading before its rows.
  assert.deepEqual(h.$("modelsList").children.map((c) => [c.className, c.children[0].textContent, c.children[1].textContent]), [
    ["model-group-head", "Speech-to-text", "3.1 GB"],
    ["settings-row model-row", "Whisper", "3.1 GB"],
    ["model-group-head", "Translation", "1.1 GB"],
    ["settings-row model-row", "Gemma 3", "8.1 GB"],
    ["settings-row model-row", "Hunyuan", "1.1 GB"],
    ["model-group-head", "Required programs", "2.0 GB"],
    ["settings-row model-row", "Python + PyTorch", "2.0 GB"],
  ]);
});

test("the programs' heading says under its name what they are there for, and no other heading does", async (t) => {
  const h = harness({ rows: [
    { id: "whisper", role: "stt", name: "Whisper", bytes: 3.1e9, state: "ready" },
    { ...ENGINE, state: "ready" },
  ] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const [stt, programs] = h.$("modelsList").children.filter((c) => c.className === "model-group-head");
  assert.deepEqual(stt.children.map((c) => c.textContent), ["Speech-to-text", "3.1 GB"]);
  // Name, size, then the note: the note's own line is the stylesheet's.
  assert.deepEqual(programs.children.map((c) => [c.className, c.textContent]), [
    ["", "Required programs"], ["model-size", "2.0 GB"], ["model-group-note", "Needed to run the models"],
  ]);
});

test("a program not here yet says what it is for beside its size, and gives the place up to its download", async (t) => {
  const OLLAMA = { id: "ollama-runtime", role: "pack", name: "Ollama", bytes: 0.46e9, state: "not_downloaded",
                   hint: "Local translation (Hunyuan, Gemma 3)" };
  const shell = fakeShell({ install: () => new Promise(() => {}) });
  const h = harness({ rows: [
    { ...ENGINE, state: "ready", hint: "Audio separation, speech-to-text, voices" },
    OLLAMA,
    { id: "gemma", role: "translate", name: "Gemma 3", bytes: 8.1e9, state: "not_downloaded", hint: "More careful" },
  ], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const status = (id) => listRows(h).find((r) => r.children[0].textContent === id).children[2];
  // Ready, then what it is for -- as before.
  assert.equal(status("Python + PyTorch").className, "settings-hint model-ok");
  assert.equal(status("Python + PyTorch").children[0].textContent, "Audio separation, speech-to-text, voices");
  // Not here yet: only what it is for, where Ready would be (no line of its own).
  assert.equal(status("Ollama").className, "settings-hint");
  assert.deepEqual(status("Ollama").children.map((c) => [c.className, c.textContent]),
    [["model-note", "Local translation (Hunyuan, Gemma 3)"]]);
  // A model is not a program: one not downloaded keeps its cell empty, as before.
  assert.deepEqual(status("Gemma 3").children, []);
  // Installing, the line is the download's own.
  h.api.installPack("ollama-runtime");
  await settle();
  assert.equal(status("Ollama").className, "settings-hint model-busy model-status-long");
  assert.deepEqual(status("Ollama").children, [], "no note beside the download's line");
});

test("in a plain browser a program not here yet says who installs it, not what it is for", async (t) => {
  const h = harness({ rows: [{ id: "ollama-runtime", role: "pack", name: "Ollama", bytes: 0.46e9, state: "not_downloaded",
                               hint: "Local translation (Hunyuan, Gemma 3)" }] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const [row] = listRows(h);
  assert.equal(row.children[2].textContent, "Installed by PersoDub");
  assert.deepEqual(row.children[2].children, []);
});

test("a busy model's status takes its own line, so the percent is never cut; Ready stays beside the name", async (t) => {
  const h = harness({ rows: [
    { id: "whisper", role: "stt", name: "Whisper", bytes: 2.9e9, state: "ready" },
    { id: "qwen3-tts", role: "tts", name: "Qwen3-TTS", bytes: 4.3e9, state: "downloading", progress: 43 },
    { id: "gemma", role: "translate", name: "Gemma 3", bytes: 7.6e9, state: "paused", error: "The connection dropped." },
  ] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  // In group order: Gemma (Translation) comes before Qwen3-TTS (Text-to-speech).
  const status = listRows(h).map((row) => row.children[2]);
  assert.equal(status[0].className, "settings-hint model-ok");
  assert.equal(status[1].className, "settings-hint model-busy model-status-long");
  assert.equal(status[2].textContent, "Downloading Qwen3-TTS\u2026 43%");
  assert.equal(status[2].className, "settings-hint model-busy model-status-long");
});

test("a pack being installed reads as downloading in the rows the page paints, and a failed one as paused with the reason", async (t) => {
  let finish;
  const shell = fakeShell({ install: () => new Promise((r) => { finish = r; }) });
  const h = harness({ rows: [ENGINE], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  // Started from a dropdown hint (downloadModel), not the dialog: the hints
  // and the topbar chip only know rows, so the pack must show up as one.
  const p = h.api.downloadModel("engine");
  await settle();
  let painted = h.state.painted.at(-1).find((r) => r.id === "engine");
  assert.equal(painted.state, "downloading");
  shell.progress({ pack: "engine", stepId: "venv-engines", title: "Installing Python + PyTorchs", state: "progress", pct: 42, detail: "torch" });
  painted = h.state.painted.at(-1).find((r) => r.id === "engine");
  assert.equal(painted.progress, 42);
  finish({ ok: false, reason: "Health check timed out" });
  await p; await settle();
  painted = h.state.painted.at(-1).find((r) => r.id === "engine");
  assert.equal(painted.state, "paused");
  assert.equal(painted.error, "Health check timed out");
  // Settings says the same, with Resume.
  const row = listRows(h)[0];
  assert.equal(row.children[2].textContent, "Stopped: Health check timed out");
  assert.equal(row.children[3].textContent, "Resume");
});

// A pack can be started from a screen that is not this dialog. That screen is
// told the same progress and the same refusal, or the button it owns looks
// dead (user, 2026-09-09: the erase screen's Download).
test("a watcher outside the dialog is told the progress, and the reason a pack failed", async (t) => {
  const shell = fakeShell({ install: async () => ({ ok: false, reason: "No room on the disk." }) });
  const h = harness({ rows: [ENGINE], shell });
  await h.api.refreshModels();
  const seen = [];
  h.api.onPackProgress((p) => seen.push(p));

  const running = h.api.installPack("engine");
  shell.progress({ pack: "engine", state: "progress", title: "Downloading", detail: "half way", pct: 50 });
  await running;
  await settle();

  // The title travels apart from the line: a screen with room for one short
  // sentence takes the title alone.
  assert.deepEqual(seen[0],
    { id: "engine", title: "Downloading", line: "Downloading: half way", pct: 50 });
  assert.deepEqual(seen.at(-1), { id: "engine", error: "Python + PyTorch: No room on the disk." });
});

test("a watcher outside the dialog hears when the pack is finally there", async (t) => {
  const shell = fakeShell();
  const h = harness({ rows: [ENGINE], shell });
  await h.api.refreshModels();
  const seen = [];
  h.api.onPackProgress((p) => seen.push(p));

  await h.api.installPack("engine");
  await settle();

  assert.deepEqual(seen.at(-1), { id: "engine", done: true });
});

test("downloadAll installs the packs first, one after another, then downloads the models", async (t) => {
  const shell = fakeShell({ install: async () => { h.state.rows = [{ ...ENGINE, state: "ready" }, WHISPER]; return { ok: true }; } });
  const h = harness({ rows: [ENGINE, WHISPER], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  await h.api.downloadAll(["engine", "whisper"]);
  await settle();
  assert.deepEqual(shell.asked, ["install engine"]);
  assert.ok(h.state.calls.includes("POST /api/models/whisper/download"));
});

test("downloadAll stops at a pack that failed and downloads no model", async (t) => {
  const shell = fakeShell({ install: async () => ({ ok: false, reason: "Cancelled." }) });
  const h = harness({ rows: [ENGINE, WHISPER], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  assert.equal(await h.api.downloadAll(["engine", "whisper"]), false);
  assert.ok(!h.state.calls.some((c) => c.startsWith("POST")));
});

test("the dub dialog names no files, only the size, what it is for and the way round it", async (t) => {
  const h = harness({ rows: [ENGINE, WHISPER] });
  t.after(h.state.restore);
  await h.api.refreshModels();
  h.api.showModelsDialog({ missing: [
    { id: "engine", kind: "pack", name: "Python + PyTorch", bytes: 2e9 },
    { id: "whisper", kind: "model", name: "Whisper", bytes: 2.9e9 },
  ] });
  assert.equal(h.$("mnTitle").textContent, "Download 4.9 GB?");
  assert.equal(h.$("mnSettings").hidden, false);
  // A translator's model has nothing to do with Perso dubbing: no way round offered.
  h.api.showModelsDialog({ missing: [{ id: "hunyuan", name: "Hunyuan", bytes: 1.1e9 }] });
  assert.equal(h.$("mnSettings").hidden, true);
});


test("the poll keeps running while the page says so, and a paint that throws does not end it", async (t) => {
  const h = harness({ rows: [WHISPER] });
  t.after(h.state.restore);
  h.state.keepPolling = true;
  h.api.startPolling();
  await settle();
  assert.equal(h.state.timers.length, 1, "scheduled again with nothing downloading");
  const realErr = console.error; console.error = () => {};
  t.after(() => { console.error = realErr; });
  const origPush = h.state.painted.push;
  h.state.painted.push = () => { throw new Error("paint boom"); };
  await h.state.timers[0].fn();
  h.state.painted.push = origPush;
  assert.equal(h.state.timers.length, 2, "still scheduled after the throw");
});


test("a second pack pressed while one installs waits: the first keeps its place, the other button is locked, the notice clears when the first finishes", async (t) => {
  let finish;
  const shell = fakeShell({ install: () => new Promise((r) => { finish = r; }) });
  const RUNTIME = { id: "ollama-runtime", role: "pack", name: "Ollama", bytes: 4.6e8, state: "not_downloaded" };
  const h = harness({ rows: [ENGINE, RUNTIME], shell });
  t.after(h.state.restore);
  await h.api.refreshModels();
  const first = h.api.installPack("engine");
  await settle();
  assert.equal(await h.api.installPack("ollama-runtime"), false);
  assert.deepEqual(shell.asked, ["install engine"], "the desktop app was not asked twice");
  assert.equal(h.$("modelsError").textContent, "Python + PyTorch is still installing. Wait for it to finish.");
  const painted = h.state.painted.at(-1).find((r) => r.id === "engine");
  assert.equal(painted.state, "downloading", "the first keeps its busy state");
  const runtimeBtn = listRows(h)[1].children[3];
  assert.equal(runtimeBtn.disabled, true);
  finish({ ok: true });
  await first; await settle();
  assert.equal(h.$("modelsError").textContent, "", "the notice is gone once the first is done");
});

test("a download started elsewhere is followed until it is ready", async (t) => {
  // The Dub Agent started it: this page only sees it on a refresh, and used to
  // keep that first percent on screen (Windows, 2026-09-25).
  const h = harness({ rows: [downloading("gemma", "Gemma 3", 7.6e9, 18)] });
  t.after(h.state.restore);

  await h.api.refreshModels();
  await settle();
  assert.deepEqual(h.state.timers.map((x) => x.ms), [2000]);

  h.state.rows = [ready("gemma", "Gemma 3", 7.6e9)];
  await h.state.timers.pop().fn();
  await settle();
  assert.equal(h.api.modelRow("gemma").state, "ready");
  assert.deepEqual(h.state.timers, []);
});

test("an open Settings sheet keeps reading the list, so a model finished elsewhere shows as ready", async (t) => {
  // Nothing was downloading when the sheet opened; the agent's download then
  // finished in under a second and the sheet kept saying Download (2026-09-26).
  const h = harness({ rows: [{ id: "hunyuan", name: "Hunyuan", bytes: 1.1e9, state: "not_downloaded" }] });
  t.after(h.state.restore);
  h.state.keepPolling = true;

  await h.api.refreshModels();
  await settle();
  assert.deepEqual(h.state.timers.map((x) => x.ms), [2000]);

  h.state.rows = [ready("hunyuan", "Hunyuan", 1.1e9)];
  await h.state.timers.pop().fn();
  await settle();
  assert.equal(h.api.modelRow("hunyuan").state, "ready");
  // Still open, so it keeps going; closing it is what ends the poll.
  assert.deepEqual(h.state.timers.map((x) => x.ms), [2000]);
  h.state.keepPolling = false;
  await h.state.timers.pop().fn();
  assert.deepEqual(h.state.timers, []);
});
