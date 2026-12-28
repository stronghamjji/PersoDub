// The draft state of the work screen paints real elements and asks the New
// project dialog to lend it its language/Advanced options block, so the
// tests hand it a paper-thin page -- the pattern ui/src/newProject.test.mjs
// already uses.
//
// Run with: node --test ui/src/draftSetup.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initDraftSetup } from "./draftSetup.mjs";
import { clearDraft, getDraft, keptSeconds, setDraft, setRanges } from "./draft.mjs";
import { loadTable, setLanguage } from "./i18n.mjs";

function makeEl(id) {
  const classes = new Set();
  return {
    id, textContent: "", value: "", hidden: false, disabled: false, children: [],
    listeners: {},
    set innerHTML(v) { this.html = v; },
    get innerHTML() { return this.html || ""; },
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c),
                 contains: (c) => classes.has(c) },
    appendChild: function (kid) { this.children.push(kid); },
    click: function () { this.clicked = (this.clicked || 0) + 1; },
    addEventListener: function (ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    fire: async function (ev, arg) { for (const fn of [...(this.listeners[ev] || [])]) await fn(arg); },
  };
}

function harness({ firstDownloadBytes = () => 0 } = {}) {
  const els = new Map();
  const $ = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  $("targetLangSelect").value = "en";
  $("qualitySelect").value = "fast";

  const log = { screens: [], topbars: [], fit: 0, sized: 0, tabs: [], mediaRendered: 0,
                imported: [], moved: 0, started: [], queued: [], removed: [] };
  const state = { jobId: null };
  const importer = {
    render: () => { log.mediaRendered += 1; },
    importSource: async (source) => {
      log.imported.push(source);
      setDraft({ downloadId: "d1", name: source.file ? source.file.name : "linked.mp4",
                 duration: 10, videoUrl: "/v" });
    },
  };
  const newProject = {
    startOnDefaults: async (kept) => { log.defaults = (log.defaults || 0) + 1; log.kept = kept; },
    currentLanguages: () => log.languages || [{ id: "en", code: "en", name: "English" }],
    // The languages picked, the first the hidden dropdown's (ui/src/newProject.mjs selectedTargets).
    selectedTargets: () => log.targets || [$("targetLangSelect").value],
    persoModel: () => log.model ?? "WREN",
    // What a Start sends: the row's model unless a test says otherwise (null: none).
    sentModel: () => (log.sent !== undefined ? log.sent : log.model ?? "WREN"),
    numSpeakers: () => log.speakers,
    defaultsReady: () => !log.settling,
    moveOptionsInto: (el) => { log.moved += 1; el.appendChild($("langGrid")); },
  };
  let submitResult = true;
  const submitDubStart = async (o) => { log.started.push(o); return submitResult; };
  // A next language's dubbing, which joins the queue behind the first.
  const queueDubStart = async (fd, seconds) => {
    if (fd.get("language_code") === log.failLang) throw new Error("refused");
    log.queued.push({ fd, seconds }); return `queued${log.queued.length}`;
  };
  log.notStarted = [];
  // A start whose answer the test lets through by hand.
  log.holdStart = () => { submitResult = new Promise((res) => { log.answerStart = res; }); };
  let restart = null;

  const api = initDraftSetup({
    $, state,
    showScreen: (name) => log.screens.push(name),
    setTopbar: (o) => log.topbars.push(o),
    fitLayout: () => { log.fit += 1; },
    sizeVideoPane: () => { log.sized += 1; },
    leftTabsShow: (name) => log.tabs.push(name),
    importer, newProject, submitDubStart, queueDubStart,
    languageNotStarted: (id, e) => log.notStarted.push([id, e.message]),
    record: (name, props) => (log.records ||= []).push([name, props]),
    setDubRestart: (fn) => { restart = fn; },
    getScreen: () => log.screen,
    removeDraft: (d) => log.removed.push(d.downloadId),
    firstDownloadBytes,
    askCredits: () => { log.askedCredits = (log.askedCredits || 0) + 1; },
    dubbed: (ids) => (log.dubbed || []).filter((j) => ids.includes(j.language_code)),
  });
  log.screen = "done";
  return { $, api, log, state, setSubmitResult: (v) => { submitResult = v; }, restart: () => restart };
}

test("opening an empty draft resets the work screen to a blank New project", async () => {
  clearDraft();
  const { $, api, log } = harness();
  await api.openDraft();
  assert.deepEqual(log.screens, ["done"]);
  assert.equal(log.topbars[0].title, "New project");
  assert.equal($("exportBtn").disabled, true);
  assert.equal($("doneLayout").hidden, false);
  assert.equal($("doneFail").hidden, true);
  assert.deepEqual(log.tabs, ["dubbing"], "Dubbing is the tab a new project opens on");
  assert.ok(log.mediaRendered >= 1, "the Import block is asked for");
  // Neither the card nor a script: the Import block is the tab's face.
  assert.equal($("draftSetup").hidden, true);
  assert.equal($("dubbingPaneHead").hidden, true);
  assert.equal($("scriptBox").hidden, true);
  assert.equal(log.fit, 1);
  assert.equal(log.sized, 1);
});

test("one file opens a draft with the video already on the timeline", async () => {
  clearDraft();
  const { api, log } = harness();
  await api.openDraft({ file: { name: "street-food.mp4" } });
  assert.deepEqual(log.imported, [{ file: { name: "street-food.mp4" } }]);
  assert.equal(getDraft().onTimeline, true);
});

test("the Dubbing tab's card shows once a video is imported, and hides the Script pane", () => {
  clearDraft();
  const { $, log } = harness();
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  assert.equal($("draftSetup").hidden, false);
  assert.equal($("dubbingPaneHead").hidden, true);
  assert.equal($("scriptBox").hidden, true);
  assert.equal($("draftPartCard").innerHTML,
    '<div class="k">Video</div><div class="m vc-name" title="a.mp4">a.mp4</div><div class="s vc-len">00:10</div>');
  assert.equal($("draftFootLabel").textContent, "Dubbing 00:10 · Fast mode");
  assert.equal(log.moved, 1);
});

// Checklist P-5 (2026-11-29): High quality pressed on Home's Dubbing page took
// the choices, the two model buttons with them, into the hidden editor.
test("a choice changed on Home leaves the choices on Home's Dubbing page", () => {
  clearDraft();
  const { $, log } = harness();
  log.screen = "home";
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  $("dubModeSelect").value = "perso";
  $("dubModeSelect").fire("change");
  assert.equal(log.moved, 0);
  log.screen = "done";
  $("dubModeSelect").fire("change");
  assert.equal(log.moved, 1, "on the editor they go in");
});

test("cutting a part out updates the card's numbers", () => {
  clearDraft();
  const { $ } = harness();
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  setRanges([[0, 7.6]]);
  assert.match($("draftPartCard").innerHTML, /<div class="s vc-len">00:07<span class="vc-cut">00:02 cut<\/span><\/div>/);
  assert.equal($("draftFootLabel").textContent, "Dubbing 00:07 · Fast mode");
});

test("a video over 30 minutes gets the long-video note on the card, gone once the kept part is under", () => {
  clearDraft();
  const { $ } = harness();
  setDraft({ downloadId: "d1", name: "long.mp4", duration: 31 * 60, videoUrl: "/v" });
  assert.equal($("draftLongHint").hidden, false);
  setRanges([[0, 29 * 60]]);
  assert.equal($("draftLongHint").hidden, true);
  setDraft({ downloadId: "d1", name: "short.mp4", duration: 10, videoUrl: "/v" });
  assert.equal($("draftLongHint").hidden, true);
});


test("a real job takes the card back down, even mid-draft", () => {
  clearDraft();
  const { $, state } = harness();
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  state.jobId = "j1";
  setDraft({ downloadId: "d2", name: "b.mp4", duration: 5, videoUrl: "/v2" });
  assert.equal($("draftSetup").hidden, true);
  assert.equal($("dubbingPaneHead").hidden, false);
});

test("Start dubbing posts the form and clears the draft once the job is under way", async () => {
  clearDraft();
  const { $, api, log } = harness();
  await api.openDraft({ file: { name: "a.mp4" } });
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length, 1);
  assert.equal(log.started[0].label, "a");
  assert.equal(getDraft(), null);
});

test("Add language does not dub a language its project already has, and says which (D86)", async () => {
  clearDraft();
  const { $, api, log } = harness();
  log.dubbed = [{ id: "j1", language_code: "en", language: "English" }];
  await api.openDraft({ file: { name: "a.mp4" } });
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length, 0);
  assert.equal($("draftError").textContent, "Already dubbed: English. Pick another language.");
  assert.deepEqual(log.records, [["dub_not_started", { reason: "already_dubbed" }]], "the refusal is a step as the app's own are");
  log.languages = [{ id: "ja", code: "ja", name: "Japanese" }];
  log.targets = ["ja"];
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length, 1);
});

test("A start refused on this screen brings its reason into view", async () => {
  // Under the opened options the line was below the window, 963 px in one 800 high: Start looked dead (checklist H29).
  clearDraft();
  const { $, api, log } = harness();
  await api.openDraft({ file: { name: "a.mp4" } });
  $("sourceLangSelect").value = "en";   // the dubbing language too
  let scrolled = null;
  $("draftError").scrollIntoView = (o) => { scrolled = o; };
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length, 0);
  assert.equal($("draftError").textContent, "Source and target languages must be different.");
  assert.deepEqual(scrolled, { block: "nearest" });
});

test("Start dubbing that comes back short leaves the draft in place to retry", async () => {
  clearDraft();
  const { $, api, log, setSubmitResult } = harness();
  setSubmitResult(false);
  await api.openDraft({ file: { name: "a.mp4" } });
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length, 1);
  assert.ok(getDraft());
});

test("cutting several parts starts the dub with the kept parts as pairs of seconds", async () => {
  clearDraft();
  const { $, api, log } = harness();
  await api.openDraft({ file: { name: "a.mp4" } });
  setRanges([[0, 2], [4, 8]]);
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length, 1);
  assert.equal(log.started[0].fd.get("ranges"), "[[0,2],[4,8]]");
  assert.equal(log.started[0].fd.get("trim_start"), null);
});

test("Start dubbing sends the Text-to-speech engine picked in Advanced options", async () => {
  clearDraft();
  const { $, api, log } = harness();
  $("voiceSelect").value = "qwen3";
  await api.openDraft({ file: { name: "a.mp4" } });
  await $("draftStartBtn").fire("click");
  assert.equal(log.started[0].fd.get("tts_engine"), "qwen3");
});

test("Add language and an erased video open on the Dubbing tab with the parts that were kept", async () => {
  clearDraft();
  const { api, log } = harness();
  await api.openDraft({ downloadId: "d1", name: "Cats", duration: 10 },
                      { tab: "dubbing", ranges: [[0, 2], [4, 6]] });
  assert.deepEqual(log.tabs, ["dubbing"]);
  assert.deepEqual(getDraft().ranges, [[0, 2], [4, 6]]);
  assert.equal(getDraft().onTimeline, true);
});

test("coming back from the Erase tab shows the same draft, cuts and all, without starting over", () => {
  clearDraft();
  const { $, api, log } = harness();
  setDraft({ downloadId: "d1", name: "street-food.mp4", duration: 10, videoUrl: "/v" });
  setRanges([[0, 3.4], [6.8, 10]]);
  // Cut on the Erase tab: that tab keeps its own top bar.
  log.screen = "erase";
  const before = log.topbars.length;
  setRanges([[0, 3.4], [6.8, 9]]);
  assert.equal(log.topbars.length, before, "the Erase tab's top bar is left alone");
  api.showDraftScreen();
  assert.deepEqual(log.screens.at(-1), "done");
  assert.equal(log.topbars.at(-1).title, "street-food");
  assert.deepEqual(getDraft().ranges, [[0, 3.4], [6.8, 9]]);
  assert.equal($("draftSetup").hidden, false);
  assert.equal(log.tabs.length, 0, "the tab the user pressed stays up");
});

test("Export on a draft: lit once a video is in, the kept parts as a video or their sound", async () => {
  clearDraft();
  const { $, api } = harness();
  const real = globalThis.fetch;
  let ok = true;
  const sent = [];
  globalThis.fetch = async (url, opts) => {
    sent.push({ url, body: JSON.parse(opts.body) });
    return ok ? { ok: true, json: async () => ({ path: "/Downloads/a/a.mp4" }) }
      : { ok: false, status: 500, json: async () => ({ detail: "Disk full" }) };
  };
  try {
    api.showDraftScreen();
    assert.equal(api.canExport(), false);
    assert.equal($("exportBtn").disabled, true, "nothing on the timeline, nothing to export");
    await assert.rejects(api.saveDraft(), /There is no video to save\./);
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
    assert.equal(api.canExport(), true);
    assert.equal($("exportBtn").disabled, false, "a video on the timeline can be exported before any dub");
    // The whole video: nothing to say about parts.
    assert.equal(await api.saveDraft(), "/Downloads/a/a.mp4");
    assert.deepEqual(sent[0], { url: "/api/downloads/d1/save", body: {} });
    // Several kept parts go as they are: the app joins them, as a dub does.
    setRanges([[0, 3], [5, 10]]);
    await api.saveDraft();
    assert.deepEqual(sent[1].body, { ranges: [[0, 3], [5, 10]] });
    await api.saveDraft({ audio: "wav" });
    assert.deepEqual(sent[2].body, { ranges: [[0, 3], [5, 10]], audio: "wav" });
    // The Ratio button's shape rides with the video, never with the sound.
    await api.saveDraft({ ratio: "9:16" });
    assert.deepEqual(sent[3].body, { ranges: [[0, 3], [5, 10]], ratio: "9:16" });
    await api.saveDraft({ ratio: "original" });
    assert.deepEqual(sent[4].body, { ranges: [[0, 3], [5, 10]] });
    await api.saveDraft({ audio: "mp3", ratio: "9:16" });
    assert.deepEqual(sent[5].body, { ranges: [[0, 3], [5, 10]], audio: "mp3" });
    ok = false;
    await assert.rejects(api.saveDraft(), /Disk full/);
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

// The foot went on saying "Fast mode" after High quality was picked, and said
// it under Perso API too, where the choice is not in force (2026-09-30).
test("the foot's mode follows the quality and the Dubbing choice as they are changed", async () => {
  clearDraft();
  const { $ } = harness();
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  $("qualitySelect").value = "high";
  await $("qualitySelect").fire("change");
  assert.equal($("draftFootLabel").textContent, "Dubbing 00:10 · High quality mode");
  $("dubModeSelect").value = "perso";
  await $("dubModeSelect").fire("change");
  assert.equal($("draftFootLabel").textContent, "Dubbing 00:10 · All-in-one dubbing model");
  assert.equal($("draftCost").textContent, "up to 10 credits charged");
});

// Before a Perso API dubbing, what it costs and what is left (owner,
// 2026-10-22, 2-1): the first thing a paid dubbing should say.
test("a Perso dubbing's foot says at most what it costs, the model's a second times the whole seconds kept, and asks only the plan, once", async () => {
  clearDraft();
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(url);
    return { ok: true, json: async () => (url === "/api/perso/spaces"
      ? { spaces: [{ seq: 7, name: "Mine", tier: "Pro", credits: 1280 }] } : { perso_space_seq: "7" }) };
  };
  try {
    const { $, log } = harness();
    log.model = "ORIOLE";
    setDraft({ downloadId: "d1", name: "paris_steps.mp4", duration: 24.7, videoUrl: "/v" });
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:24 · All-in-one dubbing model", "the price at once");
    assert.equal($("draftCost").textContent, "up to 24 credits charged", "the price at once");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:24 · All-in-one dubbing model", "nothing about what is left");
    assert.equal($("draftCost").textContent, "up to 24 credits charged", "nothing about what is left");
    // Another model prices it again (newProject.mjs fires the pick's change).
    log.model = "NIGHTINGALE";
    await $("persoModelPick").fire("change");
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:24 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 144 credits charged");
    log.model = "FINCH";
    await $("persoModelPick").fire("change");
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:24 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 4.8 credits charged");
    // A cut prices what is kept, in whole seconds; one credit is one.
    log.model = "ORIOLE";
    setRanges([[0, 1.6]]);
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:01 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 1 credit charged");
    // Only the workspace's plan is asked for the foot, once for this video.
    assert.deepEqual(asked, ["/api/perso/spaces", "/api/settings"]);
    // Back on Local model the foot is the mode alone again.
    $("dubModeSelect").value = "local";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:01 · Fast mode");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

// Free (on your PC) with Perso's speech-to-text or separation on credits says
// so beside Start, in the paid way's words (owner, 2026-11-29: no credits
// spent unsaid; C22, P-3).
test("a dubbing on this computer whose speech-to-text or separation takes credits says so beside Start", () => {
  clearDraft();
  const { $ } = harness();
  $("dubModeSelect").value = "local";
  $("sttSelect").value = "perso";
  $("sepSelect").value = "local";
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  assert.equal($("draftCost").hidden, false);
  assert.equal($("draftCost").textContent, "up to 0.5 credits charged");
  $("sepSelect").value = "perso";
  setRanges([[0, 10]]);
  assert.equal($("draftCost").textContent, "up to 1 credit charged");
  $("sttSelect").value = "local";
  setRanges([[0, 10]]);
  assert.equal($("draftCost").textContent, "up to 0.5 credits charged", "separation alone");
  $("sepSelect").value = "local";
  setRanges([[0, 10]]);
  assert.equal($("draftCost").hidden, true, "nothing on credits: no price");
});

// The price stands apart beside Start so nobody misses the charge (owner,
// 2026-11-18): the credits shown are the credits charged, at the chosen
// model's rate, and the foot's own line no longer carries them.
test("a Perso dubbing's price stands apart beside Start, at the chosen model's rate", async (t) => {
  clearDraft();
  const real = globalThis.fetch;
  globalThis.fetch = noWorkspace;
  try {
    const { $, log } = harness();
    log.model = "LINNET_4_LITE";
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 200, videoUrl: "/v" });
    assert.equal($("draftCost").hidden, true, "Local model: no price");
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftCost").hidden, false);
    assert.equal($("draftCost").textContent, "up to 48 credits charged");
    assert.equal($("draftFootLabel").textContent, "Dubbing 03:20 · All-in-one dubbing model", "the price is not in the foot's line");
    // Whole seconds times the rate, shown to one decimal.
    setRanges([[0, 20]]);
    assert.equal($("draftCost").textContent, "up to 4.8 credits charged");
    // A script that heard the video: still every second kept (2026-11-29).
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 200, videoUrl: "/v", speech: [[0, 200]] });
    assert.equal($("draftCost").textContent, "up to 48 credits charged");
    await korean(t);
    globalThis.fetch = noWorkspace;
    setRanges([[0, 200]]);
    assert.equal($("draftCost").textContent, "최대 48크레딧 차감");
    $("dubModeSelect").value = "local";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftCost").hidden, true, "Local model: the price goes away again");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

// A free plan dubs one minute at most (user, 2026-10-30): a longer video's
// first minute is what goes, and the foot and the card say so before Start.
test("on a free-plan workspace a video over a minute is dubbed for its first minute, said before Start", async () => {
  clearDraft();
  const real = globalThis.fetch;
  let answer;
  const gate = new Promise((r) => { answer = r; });
  globalThis.fetch = async (url) => {
    if (url === "/api/perso/spaces") await gate;
    return { ok: true, json: async () => (url === "/api/perso/spaces"
      ? { spaces: [{ seq: 7, name: "Mine", tier: "Free", credits: 1280 }] } : { perso_space_seq: "7" }) };
  };
  try {
    const { $, log } = harness();
    log.model = "ORIOLE";
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 150, videoUrl: "/v" });
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    // Start pressed before the plan is known waits for it, rather than send the whole video.
    const started = $("draftStartBtn").fire("click");
    answer();
    await started;
    assert.equal($("draftFootLabel").textContent, "Dubbing 01:00 · All-in-one dubbing model · "
      + "A free-plan workspace dubs the first minute only.");
    assert.equal($("draftCost").textContent, "up to 60 credits charged");
    assert.equal(log.started[0].fd.get("trim_start"), "0");
    assert.equal(log.started[0].fd.get("trim_end"), "60");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

// The plan is asked again at Start, for the workspace the dubbing goes to:
// one changed in Settings after Perso API was chosen, or picked only when
// Start asked for it, is the one that decides (cross-check, 2026-11-02).
test("Start asks the plan again, so a workspace changed since the foot was drawn decides the cut", async () => {
  clearDraft();
  const real = globalThis.fetch;
  let tier = "Free";
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (url === "/api/perso/spaces"
    ? { spaces: [{ seq: 7, name: "Mine", tier, credits: 1280 }] } : { perso_space_seq: "7" }) });
  try {
    const { $, log } = harness();
    log.model = "ORIOLE";
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 150, videoUrl: "/v" });
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    await new Promise((r) => setTimeout(r, 0));
    tier = "Pro";   // Settings, before Start
    await $("draftStartBtn").fire("click");
    assert.equal(log.started[0].fd.get("trim_end"), null, "a paid workspace's video goes whole");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

test("the mode Start was pressed with decides the cut, not one chosen while the plan was asked", async () => {
  clearDraft();
  const real = globalThis.fetch;
  let answer;
  const gate = new Promise((r) => { answer = r; });
  let calls = 0;
  globalThis.fetch = async (url) => {
    if (url === "/api/perso/spaces" && ++calls > 1) await gate;
    return { ok: true, json: async () => (url === "/api/perso/spaces"
      ? { spaces: [{ seq: 7, name: "Mine", tier: "Free", credits: 1280 }] } : { perso_space_seq: "7" }) };
  };
  try {
    const { $, log } = harness();
    log.model = "ORIOLE";
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 150, videoUrl: "/v" });
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    const started = $("draftStartBtn").fire("click");
    $("dubModeSelect").value = "local";   // while Start waits
    answer();
    await started;
    assert.equal(log.started[0].fd.get("trim_end"), "60");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

// A free-plan workspace's result comes into the app like any other
// (2026-11-07), so under a minute the foot says nothing of the plan; the plan
// is still asked each time Perso API is chosen, for the one-minute cut.
test("on a free-plan workspace a short Perso dubbing's foot says nothing of the plan", async () => {
  clearDraft();
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(url);
    return { ok: true, json: async () => (url === "/api/perso/spaces"
      ? { spaces: [{ seq: 7, name: "Mine", tier: "Free", credits: 1280 }] } : { perso_space_seq: "7" }) };
  };
  try {
    const { $ } = harness();
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:10 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 10 credits charged");
    $("dubModeSelect").value = "local";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:10 · Fast mode");
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    assert.equal(asked.length, 4, "asked again when Perso API is chosen again");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

test("the foot leaves out what is left when the workspace cannot be told", async () => {
  clearDraft();
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (url === "/api/perso/spaces"
    ? { spaces: [{ seq: 7, credits: 1280 }, { seq: 9, credits: 40 }] } : { perso_space_seq: "" }) });
  try {
    const { $ } = harness();
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:10 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 10 credits charged");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

// Perso charges only the seconds that are spoken, whole ones (owner,
// 2026-10-22). Before a script has heard the video that is at most every
// second kept: a 10.01-second video read 00:10 and 11 credits.
async function korean(t) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true,
    json: async () => JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8")) });
  await loadTable("ko");
  globalThis.fetch = real;
  setLanguage("ko");
  t.after(() => setLanguage("en"));
}
const noWorkspace = async () => ({ ok: false, json: async () => ({}) });

test("before a script has heard the video the foot says up to the whole seconds kept: 10.01 seconds is up to 10", async (t) => {
  clearDraft();
  const real = globalThis.fetch;
  globalThis.fetch = noWorkspace;
  try {
    const { $, api, log } = harness();
    log.model = "LINNET_4";
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 10.01, videoUrl: "/v" });
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:10 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 10 credits charged");
    await korean(t);
    globalThis.fetch = noWorkspace;
    api.paintFoot();
    assert.equal($("draftFootLabel").textContent, "00:10 더빙 · 더빙 올인원 모델");
    assert.equal($("draftCost").textContent, "최대 10크레딧 차감");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

// Add language: the dubbing it came from heard where the video is spoken,
// and the price is still every second kept: what the script heard came to
// less than Perso took (1.9 said, 2.40 taken, 2026-11-29).
test("once a script has heard the video the foot still says up to every second kept, never under what is charged", async (t) => {
  clearDraft();
  const real = globalThis.fetch;
  globalThis.fetch = noWorkspace;
  try {
    const { $, log } = harness();
    log.model = "NIGHTINGALE";
    // A minute of video, 45.6 seconds of it spoken, at Nightingale's 6 a second
    // (Perso took 180 for such a video while it was 4, until 2026-11-23).
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 60, videoUrl: "/v", speech: [[0, 20.3], [25, 50.3]] });
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftFootLabel").textContent, "Dubbing 01:00 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 360 credits charged");
    // A cut leaves less of it spoken: 20.3 and 5 seconds.
    setRanges([[0, 30]]);
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:30 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 180 credits charged");
    // One credit is one.
    log.model = "ORIOLE";
    setRanges([[0, 1.9]]);
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:01 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 1 credit charged");
    await korean(t);
    globalThis.fetch = noWorkspace;
    log.model = "NIGHTINGALE";
    setRanges([[0, 30]]);
    assert.equal($("draftFootLabel").textContent, "00:30 더빙 · 더빙 올인원 모델");
    assert.equal($("draftCost").textContent, "최대 180크레딧 차감");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

// What the choices still download, said before Start once and in total
// (owner, 2026-10-22, 1-3): the dialog asked 9.6 GB out of nowhere.
test("the foot says the first download's size while the choices need one, and paints it again on its own", () => {
  clearDraft();
  let bytes = 9.6e9;
  const { $, api, log } = harness({ firstDownloadBytes: () => bytes });
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 24, videoUrl: "/v" });
  assert.equal($("draftFootLabel").textContent, "Dubbing 00:24 · Fast mode · 9.6 GB the first time");
  const moved = log.moved;
  bytes = 0;   // downloaded from the line under a field
  api.paintFoot();
  assert.equal($("draftFootLabel").textContent, "Dubbing 00:24 · Fast mode");
  assert.equal(log.moved, moved, "the foot alone: Advanced options stay where they are");
});

// Both feet in one (2-1 and 1-3, 2026-10-22): a Perso API dubbing says what it
// costs, a local one what it downloads the first time, never the two together.
test("the foot says the credits for a Perso dubbing and the first download's size for a local one", async () => {
  clearDraft();
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (url === "/api/perso/spaces"
    ? { spaces: [{ seq: 7, credits: 1280 }] } : { perso_space_seq: "7" }) });
  try {
    const { $, log } = harness({ firstDownloadBytes: () => 9.6e9 });
    log.model = "ORIOLE";
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 24.7, videoUrl: "/v" });
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:24 · Fast mode · 9.6 GB the first time");
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:24 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 24 credits charged");
    $("dubModeSelect").value = "local";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:24 · Fast mode · 9.6 GB the first time");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

// The count comes from the shared block, which says auto-detect (undefined)
// under Default on the free way whatever the hidden field holds (design 5.2).
test("a draft's Start sends the speaker count the shared block gives, none for auto-detect", async () => {
  clearDraft();
  const { $, log } = harness();
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  $("numSpeakers").value = "2";
  await $("draftStartBtn").fire("click");
  assert.equal(log.started[0].fd.get("num_speakers"), null);
  log.speakers = 3;
  setDraft({ downloadId: "d2", name: "b.mp4", duration: 10, videoUrl: "/v" });
  await $("draftStartBtn").fire("click");
  assert.equal(log.started[1].fd.get("num_speakers"), "3");
});

test("a draft's Perso dubbing starts with the Dubbing model its row has selected", async () => {
  clearDraft();
  const { $, log } = harness();
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  $("dubModeSelect").value = "perso";
  await $("draftStartBtn").fire("click");
  assert.equal(log.started[0].fd.get("perso_model"), "WREN");
});

// The model a Start sends is the one the block says to send (ui/src/newProject.mjs
// sentModel): none while the plan is unknown and nobody picked, so the server decides.
test("a draft's Perso dubbing sends no model when the block names none", async () => {
  clearDraft();
  const { $, log } = harness();
  log.sent = null;
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  $("dubModeSelect").value = "perso";
  await $("draftStartBtn").fire("click");
  assert.equal(log.started[0].fd.get("perso_model"), null);
});

test("Start says why it is dim while the video is still coming in, and a new draft drops the last one's refusal", async () => {
  clearDraft();
  const { $, api } = harness();
  setDraft({ downloadId: "", name: "a.mp4", duration: 10, videoUrl: "/v" });
  assert.equal($("draftStartBtn").disabled, true);
  assert.equal($("draftStartBtn").title, "The video is still coming in");
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  assert.equal($("draftStartBtn").title, "");
  $("draftError").textContent = "The connection to PersoDub dropped for a moment. If it stays this way, quit and reopen PersoDub.";
  await api.openDraft(null);
  assert.equal($("draftError").textContent, "");
});

// -- a start that is picked up again after the person has moved on -----------

test("a start put off on one draft is not picked up again on another", async () => {
  clearDraft();
  const { $, log, setSubmitResult, restart } = harness();
  setDraft({ downloadId: "dA", name: "a.mp4", duration: 10, videoUrl: "/a" });
  setSubmitResult(false);           // models missing, or not signed in yet
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length, 1);

  // Meanwhile: another project, with its own video.
  clearDraft();
  setDraft({ downloadId: "dB", name: "b.mp4", duration: 5, videoUrl: "/b" });
  setSubmitResult(true);
  await restart()();                // the download finished, the sign-in landed
  await log.started.at(-1).retry();
  assert.equal(log.started.length, 1, "B is not dubbed with what was asked of A");
  assert.equal(getDraft().downloadId, "dB");
});

test("a start that lands after another draft was opened leaves that draft alone", async () => {
  clearDraft();
  const { $, log } = harness();
  setDraft({ downloadId: "dA", name: "a.mp4", duration: 10, videoUrl: "/a" });
  log.holdStart();
  const pressed = $("draftStartBtn").fire("click");
  await new Promise((r) => setImmediate(r));

  clearDraft();
  setDraft({ downloadId: "dB", name: "b.mp4", duration: 5, videoUrl: "/b" });
  log.answerStart(true);
  await pressed;
  assert.equal(getDraft().downloadId, "dB");
});

test("a new draft starts on the saved choices, not the ones the last draft was left on", async () => {
  clearDraft();
  const { api, log } = harness();
  await api.openDraft();
  assert.equal(log.defaults, 1);
  // Coming back to the same draft keeps what was chosen on it.
  api.showDraftScreen();
  assert.equal(log.defaults, 1);
});

// Add language (mockup script-buttons, 2026-10-01): the draft starts on the
// open dubbing's choices, and its dubbing joins that dubbing's project.
test("an Add language draft starts on the dubbing's choices and its start names the project", async () => {
  clearDraft();
  const { $, api, log, state } = harness();
  const choices = { dubMode: "perso", source: "ko", speakers: "" };
  await api.openDraft({ downloadId: "d1", name: "Cats", duration: 10 }, { tab: "dubbing", choices });
  assert.equal(log.kept, choices);
  state.draftProject = "ko123456";
  state.draftFromJob = "ja654321";
  await $("draftStartBtn").fire("click");
  assert.equal(log.started[0].fd.get("project_id"), "ko123456");
  assert.equal(log.started[0].fd.get("transcript_from"), "ja654321", "the dubbing Add language was pressed on gives its transcript");
});

test("an Add language draft opened with no dubbing behind it takes the project's first dubbing's transcript", async () => {
  clearDraft();
  const { $, api, log, state } = harness();
  await api.openDraft({ downloadId: "d1", name: "Cats", duration: 10 }, { tab: "dubbing", choices: { dubMode: "local", source: "ko", speakers: "" } });
  state.draftProject = "ko123456";
  await $("draftStartBtn").fire("click");
  assert.equal(log.started[0].fd.get("transcript_from"), "ko123456");
});

// The Video card's Replace and Remove (owner, 2026-10-22). Replace is the
// Import block's own picker (#draftFileInput); Remove is the page's delete
// question, which ui/src/dubbingPrep.test.mjs answers in the page itself.
test("Replace on the Video card opens the Import block's file picker, and Remove hands the draft to the delete question", async () => {
  clearDraft();
  const { $, log } = harness();
  await $("draftRemoveBtn").fire("click");
  assert.deepEqual(log.removed, [], "no video, nothing to remove");
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  await $("draftReplaceBtn").fire("click");
  assert.equal($("draftFileInput").clicked, 1);
  assert.deepEqual(log.removed, []);
  await $("draftRemoveBtn").fire("click");
  assert.deepEqual(log.removed, ["d1"]);
  assert.equal(getDraft().downloadId, "d1", "nothing is gone until the question is answered");
});

test("a plain draft's start names no project", async () => {
  clearDraft();
  const { $, api, log } = harness();
  await api.openDraft({ file: { name: "a.mp4" } });
  assert.equal(log.kept, null);
  await $("draftStartBtn").fire("click");
  assert.equal(log.started[0].fd.get("project_id"), null);
});

// A video with the user's own subtitles has no script (the Subtitle style
// tab on its own): one card with the way to dub it, never the script table.
test("a captions project's Dubbing tab is one card instead of the script; a dubbing keeps its script", () => {
  clearDraft();
  const { $, api, state } = harness();
  state.jobId = "c1";
  state.job = { id: "c1", kind: "captions", status: "done" };
  api.paint();
  assert.equal($("dubbingCaptions").hidden, false);
  assert.equal($("dubbingPaneHead").hidden, true, "no Apply changes, no Translate again");
  assert.equal($("scriptBox").hidden, true, "no script table");
  assert.equal($("draftSetup").hidden, true);
  state.jobId = "j1";
  state.job = { id: "j1", status: "done" };
  api.paint();
  assert.equal($("dubbingCaptions").hidden, true);
  assert.equal($("dubbingPaneHead").hidden, false);
  assert.equal($("scriptBox").hidden, false);
});

// The way to top up stands beside a Perso dubbing's price, whatever is left
// (owner, 2026-10-27: no balance on screen, just the button).
test("a Perso dubbing's foot offers Recharge credits; dubbing on this computer does not", async () => {
  clearDraft();
  try {
    const { $, log } = harness();
    log.model = "ORIOLE";
    setDraft({ downloadId: "d1", name: "paris_steps.mp4", duration: 24.7, videoUrl: "/v" });
    $("draftRechargeLink").hidden = true;   // as the markup has it
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftFootLabel").textContent, "Dubbing 00:24 · All-in-one dubbing model");
    assert.equal($("draftCost").textContent, "up to 24 credits charged");
    assert.equal($("draftRechargeLink").hidden, false);
    $("dubModeSelect").value = "local";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftRechargeLink").hidden, true);
  } finally { clearDraft(); }
});

// An audio project hands back no video (ui/src/mediaKind.mjs).
test("Before dubbing says an audio file comes out as dubbed audio, subtitles and script files", () => {
  clearDraft();
  const { $ } = harness();
  setDraft({ downloadId: "d1", name: "talk.wav", duration: 30, videoUrl: "/v", media: "audio" });
  assert.equal($("draftResultWhat").textContent, "Dubbed audio, subtitles and script files");
  // The card over it names the file as what it is.
  assert.ok($("draftPartCard").innerHTML.startsWith('<div class="k">Audio</div><div class="m vc-name" title="talk.wav">'));
  setDraft({ downloadId: "d2", name: "a.mp4", duration: 30, videoUrl: "/v" });
  assert.equal($("draftResultWhat").textContent, "Dubbed video, subtitles and audio files");
  assert.ok($("draftPartCard").innerHTML.startsWith('<div class="k">Video</div>'));
  clearDraft();
});

// Owner, 2026-11-19: with no credits for the Perso it would pay, Start asks
// (Recharge credits, or Choose another model) and sends nothing.
test("Perso API speech-to-text on a workspace with no credits: Start asks, and nothing is sent", async () => {
  clearDraft();
  const real = globalThis.fetch;
  let credits = 0;
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (url === "/api/perso/spaces"
    ? { spaces: [{ seq: 7, name: "Mine", tier: "Pro", credits }] } : { perso_space_seq: "7" }) });
  try {
    const { $, log } = harness();
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 192, videoUrl: "/v" });
    $("dubModeSelect").value = "local";
    $("sttSelect").value = "perso";
    await $("draftStartBtn").fire("click");
    assert.equal(log.askedCredits, 1);
    assert.equal(log.started.length, 0);
    assert.equal($("draftStartBtn").disabled, false, "and Start can be pressed again");
    credits = 3;
    await $("draftStartBtn").fire("click");
    assert.equal(log.askedCredits, 1);
    assert.equal(log.started.length, 1);
    // Whisper is this computer's: the workspace is not asked about.
    globalThis.fetch = async () => { throw new Error("not asked"); };
    setDraft({ downloadId: "d2", name: "b.mp4", duration: 192, videoUrl: "/v" });
    $("sttSelect").value = "local";
    await $("draftStartBtn").fire("click");
    assert.equal(log.started.length, 2);
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

test("a Perso API dubbing on a workspace with no credits: Start asks, and nothing is sent", async () => {
  clearDraft();
  const real = globalThis.fetch;
  let credits = 0;
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (url === "/api/perso/spaces"
    ? { spaces: [{ seq: 7, name: "Mine", tier: "Pro", credits }] } : { perso_space_seq: "7" }) });
  try {
    const { $, log } = harness();
    log.model = "ORIOLE";
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 30, videoUrl: "/v" });
    $("dubModeSelect").value = "perso";
    await $("draftStartBtn").fire("click");
    assert.equal(log.askedCredits, 1);
    assert.equal(log.started.length, 0);
    credits = 12;   // recharged, then Start again
    await $("draftStartBtn").fire("click");
    assert.equal(log.askedCredits, 1);
    assert.equal(log.started.length, 1);
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});

// Start waits for the starting choices on a draft too (ui/src/newProject.mjs
// defaultsReady): dim, and a press starts nothing, until they have settled.
test("a draft's Start waits for the starting choices", async () => {
  clearDraft();
  const { $, api, log } = harness();
  log.settling = true;
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  api.paint();
  assert.equal($("draftStartBtn").disabled, true);
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length, 0);
  log.settling = false;
  api.paint();
  assert.equal($("draftStartBtn").disabled, false);
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length, 1);
  clearDraft();
});

// Several target languages at once (owner, 2026-11-24): the first starts as
// ever, and each next one is a dubbing in the first's project that takes over
// its transcript.
const THREE = [["en", "English"], ["ja", "Japanese"], ["es", "Spanish"]].map(([id, name]) => ({ id, code: id, name }));

test("three languages start three dubbings: the first as ever, the others in its project taking its transcript", async () => {
  clearDraft();
  const { $, log, setSubmitResult } = harness();
  setSubmitResult("job1");
  log.languages = THREE;
  log.targets = ["en", "ja", "es"];
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length + log.queued.length, 3);
  assert.equal(log.started[0].fd.get("language_code"), "en");
  assert.equal(log.started[0].fd.get("project_id"), null);
  assert.equal(log.started[0].fd.get("transcript_from"), null);
  assert.deepEqual(log.queued.map((q) => q.fd.get("language_code")), ["ja", "es"]);
  assert.deepEqual(log.queued.map((q) => [q.fd.get("project_id"), q.fd.get("transcript_from"), q.fd.get("download_id")]),
                   [["job1", "job1", "d1"], ["job1", "job1", "d1"]]);
  assert.equal(getDraft(), null);
});

// A next language that is refused (Task 5 review): the ones after it still
// start, and the running screen, up by now, is told which one did not.
test("a next language that does not start is told, and the rest still start", async () => {
  clearDraft();
  const { $, log, setSubmitResult } = harness();
  setSubmitResult("job1");
  log.languages = THREE;
  log.targets = ["en", "ja", "es"];
  log.failLang = "ja";
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  await $("draftStartBtn").fire("click");
  assert.deepEqual(log.queued.map((q) => q.fd.get("language_code")), ["es"]);
  assert.deepEqual(log.notStarted, [["ja", "refused"]]);
  assert.equal($("draftError").textContent, "");
});

test("one language starts one dubbing and queues nothing", async () => {
  clearDraft();
  const { $, log, setSubmitResult } = harness();
  setSubmitResult("job1");
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  await $("draftStartBtn").fire("click");
  assert.equal(log.started.length, 1);
  assert.equal(log.queued.length, 0);
});

test("the other languages wait for the first to be taken: a refused first starts nothing more", async () => {
  clearDraft();
  const { $, log, setSubmitResult } = harness();
  setSubmitResult(false);
  log.languages = THREE;
  log.targets = ["en", "ja"];
  setDraft({ downloadId: "d1", name: "a.mp4", duration: 10, videoUrl: "/v" });
  await $("draftStartBtn").fire("click");
  assert.equal(log.queued.length, 0);
  assert.ok(getDraft(), "and the draft stays to retry");
  clearDraft();
});

test("a High quality dubbing into two languages is priced at twice one language's credits, and says how many", async () => {
  clearDraft();
  const real = globalThis.fetch;
  globalThis.fetch = noWorkspace;
  try {
    const { $, log } = harness();
    log.model = "LINNET_4_LITE";
    setDraft({ downloadId: "d1", name: "a.mp4", duration: 200, videoUrl: "/v" });
    $("dubModeSelect").value = "perso";
    await $("dubModeSelect").fire("change");
    assert.equal($("draftCost").textContent, "up to 48 credits charged");
    log.targets = ["en", "ja"];
    await $("targetLangSelect").fire("change");
    assert.equal($("draftCost").textContent, "2 languages · up to 96 credits");
    log.targets = ["en", "ja", "es"];
    await $("targetLangSelect").fire("change");
    assert.equal($("draftCost").textContent, "3 languages · up to 144 credits");
  } finally {
    globalThis.fetch = real;
    clearDraft();
  }
});
