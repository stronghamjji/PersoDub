// The finished screen's player (ui/src/donePlayer.mjs) on a paper-thin page:
// what a job new to the player clears, and what the same job keeps.
//
// Run with: node --test ui/src/donePlayer.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { initDonePlayer } from "./donePlayer.mjs";

function makeEl() {
  const attrs = new Map();
  return {
    dataset: {}, style: { props: {}, setProperty(k, v) { this.props[k] = v; } }, hidden: false, disabled: false, title: "", innerHTML: "", textContent: "",
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    addEventListener() {},
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: (k) => attrs.delete(k),
    querySelectorAll: () => [],
  };
}

function harness() {
  const els = new Map();
  const watched = [];   // [element, callback] of every ResizeObserver the player sets
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl()); return els.get(id); };
  const globals = {
    document: { body: { dataset: { screen: "done" } }, querySelectorAll: () => [] },
    ResizeObserver: class { constructor(cb) { this.cb = cb; } observe(el) { watched.push([el, this.cb]); } },
  };
  const saved = Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  Object.assign(globalThis, globals);
  const video = Object.assign(makeEl(), { paused: true, ended: false, currentTime: 0, duration: NaN,
                                          videoWidth: 0, videoHeight: 0, pause() {}, load() {},
                                          play: async () => {} });
  const state = { job: { id: "a" }, jobId: "a" };
  const player = initDonePlayer({ $, state, doneVideo: video, timeline: { paintTimeline() {} } });
  const restore = () => {
    for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  };
  return { player, state, video, restore, scriptBox: $("scriptBox"), played: $("videoPlayed"), wrap: $("videoWrap"), main: $("doneMain"), watched };
}

// renderDone asks this on every poll of a finished job; only another job may
// clear what the player holds for the one on screen.
test("a job new to the player starts on the dubbed file with no remake mark; the same job keeps both", () => {
  const { player, state, video, restore } = harness();
  try {
    assert.equal(player.openJob("a"), true, "the first job is new to the player");
    // A voice's video is written again outside this screen, and the browser plays its own copy of an address it used
    // in the last 30 s: each opening has an address of its own.
    assert.equal(player.openJob("v", true), true);
    assert.match(player.doneVideoSrc({ id: "v" }, "dubbed"), /\/v\?v=\d{13}$/);
    assert.match(player.doneVideoSrc({ id: "v" }, "original"), /\/original\?v=\d{13}$/);
    assert.equal(player.openJob("a"), true);
    assert.equal(player.doneVideoSrc(state.job, "dubbed"), "/api/dub/result/a");
    // A line was made again: the video is fetched afresh, under a new mark.
    player.reloadDoneVideo();
    assert.equal(player.getDoneVersion(), 1);
    assert.equal(video.getAttribute("src"), "/api/dub/result/a?v=1");
    player.showVideoSource("original");
    assert.equal(player.getDoneSource(), "original");
    // The same job reported again: nothing is cleared.
    assert.equal(player.openJob("a"), false);
    assert.equal(player.getDoneVersion(), 1);
    assert.equal(player.getDoneSource(), "original");
    assert.equal(player.doneVideoSrc(state.job, "original"), "/api/dub/result/a/original?v=1");
    // Another job: back to its dubbed file, and no mark of the last job's.
    state.job = { id: "b" };
    state.jobId = "b";
    assert.equal(player.openJob("b"), true);
    assert.equal(player.getDoneVersion(), 0);
    assert.equal(player.getDoneSource(), "dubbed");
    assert.equal(player.doneVideoSrc(state.job, "dubbed"), "/api/dub/result/b");
  } finally {
    restore();
  }
});

// A voice made again keeps the sound's address: the timeline's kept waveform has to go with the old video.
test("a voice made again, or a project opened again, has the timeline fetch the waveform afresh; its polls and tabs keep it", () => {
  const { player, state, restore } = harness();
  const forgot = [];
  const own = initDonePlayer({ $: () => makeEl(), state, doneVideo: Object.assign(makeEl(), { paused: true, currentTime: 0, pause() {}, load() {} }),
                               timeline: { paintTimeline() {}, redraw() {}, forgetPictures: () => forgot.push(1) } });
  try {
    own.openJob("a");
    assert.equal(forgot.length, 1, "a project opened may have been made again while it was away");
    own.openJob("a");
    own.showVideoSource("original");
    own.showVideoSource("dubbed");
    assert.equal(forgot.length, 1, "its polls and its own tabs keep the pictures they have");
    own.reloadDoneVideo();
    assert.equal(forgot.length, 2);
    own.openJob("v", true);   // a voice laid on its video again outside this screen
    assert.equal(forgot.length, 3);
    own.releaseDoneVideo();   // left, then opened again
    own.openJob("v");
    assert.equal(forgot.length, 4);
    player.reloadDoneVideo();   // a timeline with no such call (the stand-ins above) is fine
  } finally {
    restore();
  }
});

// Leaving a job puts the player back to nothing, so the next job's own first
// look is a new one too, even when it is the job just left.
test("letting go of the player forgets the job it showed", () => {
  const { player, video, restore } = harness();
  try {
    player.openJob("a");
    player.reloadDoneVideo();
    player.releaseDoneVideo();
    assert.equal(video.getAttribute("src"), null);
    assert.equal(player.getDoneVersion(), 0);
    assert.equal(player.openJob("a"), true);
  } finally {
    restore();
  }
});

// A video with the user's own subtitles is one file: Original only, lit,
// and the player stays on the file the subtitles are drawn over.
test("a video with its own subtitles shows only the Original tab and keeps the subtitled file", () => {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl()); return els.get(id); };
  const lit = {};
  const tab = (src) => ({ dataset: { src }, addEventListener() {},
                          classList: { toggle: (c, on) => { if (c === "active") lit[src] = on; } } });
  const tabs = [tab("original"), tab("dubbed")];
  const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
  globalThis.document = { body: { dataset: { screen: "done" } }, querySelectorAll: () => tabs };
  globalThis.ResizeObserver ??= class { observe() {} };
  try {
    const video = Object.assign(makeEl(), { paused: true, currentTime: 0, pause() {}, load() {}, play: async () => {} });
    const state = { job: { id: "c", kind: "captions" }, jobId: "c" };
    const player = initDonePlayer({ $, state, doneVideo: video, timeline: { paintTimeline() {} } });
    player.openJob("c");
    assert.equal($("vtabDubbed").hidden, true, "no Dubbed tab: there is one file");
    assert.deepEqual(lit, { original: true, dubbed: false }, "Original is the one lit");
    player.showVideoSource("original");
    assert.equal(player.getDoneSource(), "dubbed", "the file the subtitles are drawn over");
    // A dubbing: both tabs, Dubbed lit, and Original goes to the original.
    state.job = { id: "d" };
    state.jobId = "d";
    player.openJob("d");
    assert.equal($("vtabDubbed").hidden, false);
    assert.deepEqual(lit, { original: false, dubbed: true });
    player.showVideoSource("original");
    assert.equal(player.getDoneSource(), "original");
  } finally {
    if (saved) Object.defineProperty(globalThis, "document", saved); else delete globalThis.document;
  }
});

// ---- A video brought into an audio project (ui/src/joinPlayer.mjs) ----

// Elements that keep their listeners, so a press can be sent to them.
function listeningEl(extra = {}) {
  const el = Object.assign(makeEl(), { listeners: {}, classes: {} }, extra);
  el.addEventListener = (type, fn) => { (el.listeners[type] ||= []).push(fn); };
  el.fire = (type) => { for (const fn of el.listeners[type] || []) fn({ type, target: el }); };
  el.classList = { toggle: (c, on) => { el.classes[c] = on; }, add() {}, remove() {}, contains: () => false };
  return el;
}

function joinHarness() {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, listeningEl()); return els.get(id); };
  const saved = ["document", "ResizeObserver"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  globalThis.document = { body: { dataset: { screen: "done" } }, querySelectorAll: () => [] };
  globalThis.ResizeObserver = class { observe() {} };
  const sound = listeningEl({ paused: true, ended: false, currentTime: 0, duration: 30, videoWidth: 0, videoHeight: 0,
                              pauses: 0, plays: 0, pause() { sound.pauses += 1; }, load() {},
                              play: async () => { sound.plays += 1; } });
  const picture = listeningEl({ videoWidth: 1080, videoHeight: 1920 });
  // What the join player answers: no video in until `on`.
  const join = { on: false, isPlaying: false, at: 0, length: 40, calls: [],
                 getJoin: () => (join.on ? {} : null), playing: () => join.isPlaying,
                 play() { join.calls.push("play"); join.isPlaying = true; },
                 pause() { join.calls.push("pause"); join.isPlaying = false; },
                 time: () => join.at, end: () => join.length };
  const painted = [];
  $("doneMain").clientWidth = 1200;
  const player = initDonePlayer({ $, state: { job: { id: "a", media: "audio" }, jobId: "a" }, doneVideo: sound,
                                  timeline: { paintTimeline: (t, total, clock) => painted.push({ t, total, clock }) },
                                  join, picture });
  const restore = () => {
    for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  };
  return { player, $, sound, picture, join, painted, restore };
}

test("with no video brought in, the player is the sound element's as before", () => {
  const { player, $, sound, picture, join, restore } = joinHarness();
  try {
    player.toggleDonePlay();
    assert.equal(sound.plays, 1);
    assert.deepEqual(join.calls, []);
    sound.currentTime = 12;
    player.paintPlayhead();
    assert.equal($("videoTime").textContent, "00:00:12.0 / 00:00:30.0");
    // A stopped sound shows the big play sign.
    $("bigPlay").hidden = true;
    sound.fire("pause");
    assert.equal($("bigPlay").hidden, false);
    // The pane's shape is the sound element's: none.
    player.sizeVideoPane();
    assert.equal($("videoPane").classes.portrait, false);
    assert.equal(picture.listeners.click.length, 1, "the picture is there to be pressed all the same");
  } finally { restore(); }
});

test("with a video brought in, play and pause are the joined video's, from every button and from the picture", () => {
  const { player, $, sound, picture, join, restore } = joinHarness();
  try {
    join.on = true;
    player.toggleDonePlay();
    assert.deepEqual(join.calls, ["play"]);
    assert.equal(sound.plays, 0, "the join player plays the sound itself, or the picture alone in its tail");
    $("playToggle").fire("click");
    assert.deepEqual(join.calls, ["play", "pause"]);
    $("bigPlay").fire("click");
    picture.fire("click");
    assert.deepEqual(join.calls, ["play", "pause", "play", "pause"]);
  } finally { restore(); }
});

test("with a video brought in, the clock is joined time over the joined length, and the script keeps the sound's time", () => {
  const { player, $, sound, join, painted, restore } = joinHarness();
  try {
    join.on = true;
    // In the tail: the sound stands at its end, the picture is 35 s in.
    sound.currentTime = 30;
    join.at = 35;
    player.paintPlayhead();
    assert.equal($("videoTime").textContent, "00:00:35.0 / 00:00:40.0");
    assert.equal(player.getDoneClock(), "00:00:35.0 / 00:00:40.0");
    assert.deepEqual(painted.at(-1), { t: 30, total: 30, clock: "00:00:35.0 / 00:00:40.0" });
  } finally { restore(); }
});

test("in the tail the buttons go on saying it plays, and say stopped when the join player says so", () => {
  const { player, $, sound, join, restore } = joinHarness();
  try {
    join.on = true;
    join.isPlaying = true;
    $("bigPlay").hidden = true;
    // The sound ran out; the picture runs on.
    sound.paused = true;
    sound.fire("pause");
    assert.equal($("bigPlay").hidden, true, "no play sign over a picture that is playing");
    assert.equal($("playToggle").classes.playing, true);
    // The end of the joined video: the join player tells the page.
    join.isPlaying = false;
    join.at = 40;
    player.paintJoined();
    assert.equal($("bigPlay").hidden, false);
    assert.equal($("playToggle").classes.playing, false);
    assert.equal($("videoTime").textContent, "00:00:40.0 / 00:00:40.0");
  } finally { restore(); }
});

test("with a video brought in, the pane takes the picture's shape", () => {
  const { player, $, picture, join, restore } = joinHarness();
  try {
    join.on = true;
    picture.fire("loadedmetadata");
    assert.equal($("videoPane").classes.portrait, true);
    picture.videoWidth = 1920; picture.videoHeight = 1080;
    player.sizeVideoPane();
    assert.equal($("videoPane").classes.portrait, false);
  } finally { restore(); }
});

test("the line being spoken scrolls into the table's view as it turns current while playing", () => {
  const h = harness();
  try {
    const row = (start, end) => {
      const cls = new Set();
      return { dataset: { start: String(start), end: String(end) }, scrolled: [],
               classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), contains: (c) => cls.has(c) },
               scrollIntoView(o) { this.scrolled.push(o); } };
    };
    const rows = [row(0, 2), row(2, 4)];
    h.scriptBox.querySelectorAll = () => rows;
    h.video.paused = false;
    h.video.currentTime = 3;
    h.player.paintPlayhead();
    assert.deepEqual(rows[1].scrolled, [{ block: "nearest" }]);
    h.player.paintPlayhead();
    assert.equal(rows[1].scrolled.length, 1, "once, as it turns current");
    h.video.paused = true;
    h.video.currentTime = 1;
    h.player.paintPlayhead();
    assert.equal(rows[0].scrolled.length, 0, "not while it stands still");
  } finally {
    h.restore();
  }
});

// Perso's line along the picture's foot: how far the video is, in its purple (owner, 2026-11-25 night).
test("the line along the picture's foot is as long as the video is far", () => {
  const { player, video, played, restore } = harness();
  try {
    Object.assign(video, { currentTime: 30, duration: 120, offsetLeft: 0, offsetTop: 0, offsetWidth: 400, offsetHeight: 225 });
    player.paintPlayhead();
    assert.equal(played.style.width, "100px");
    Object.assign(video, { currentTime: 5, duration: NaN });
    player.paintPlayhead();
    assert.equal(played.style.width, "0px", "no length known yet, no line");
  } finally {
    restore();
  }
});

// The pane widened past the picture's shape leaves black on both sides; the line and its track stay on the picture (checklist D3).
test("the line and its track follow the picture, not the black beside it", () => {
  const { player, video, played, wrap, restore } = harness();
  try {
    // A 16:9 picture in a 720 x 225 box: 400 wide, 160 from the left.
    Object.assign(video, { currentTime: 60, duration: 120, offsetLeft: 0, offsetTop: 0, offsetWidth: 720, offsetHeight: 225,
                           videoWidth: 1280, videoHeight: 720 });
    player.paintPlayhead();
    assert.equal(played.style.left, "160px");
    assert.equal(played.style.width, "200px");
    assert.equal(wrap.style.props["--pic-left"], "160px");
    assert.equal(wrap.style.props["--pic-width"], "400px");
  } finally {
    restore();
  }
});

// Past its tallest the picture keeps its size and only moves to stay in the middle of a wider pane; nothing
// about the video's own box changes then, so the pane's box is watched as well (Mac and Windows, 2026-12-20:
// paused, the line stayed 83 px left of the picture until the video played).
test("a paused picture that only moves sideways takes its line along", () => {
  const { player, video, played, wrap, watched, restore } = harness();
  try {
    Object.assign(video, { currentTime: 2, duration: 10, offsetLeft: 2, offsetTop: 0, offsetWidth: 549, offsetHeight: 309,
                           videoWidth: 1280, videoHeight: 720 });
    player.paintPlayhead();
    assert.equal(played.style.left, "2px");
    video.offsetLeft = 85;   // the pane is 720 wide now; the picture is still 549
    const onWrap = watched.filter(([el]) => el === wrap);
    assert.equal(onWrap.length, 1, "the pane's box is watched");
    onWrap[0][1]();
    assert.equal(played.style.left, "85px");
    assert.equal(wrap.style.props["--pic-left"], "85px");
  } finally {
    restore();
  }
});

// 820 was the floor while the panels shared the row half and half. Perso's
// video column is narrower and its foot taller, so stacked it left the script
// no rows in a 1280 window with the agent open (734 of room, 2026-11-25
// night): side by side holds down to the two floors and the gap, 320 + 380 + 16.
test("the two panels stand side by side down to 716 of room, and stack under it", () => {
  const { player, main, restore } = harness();
  try {
    const seen = [];
    main.classList.toggle = (name, on) => { if (name === "stacked") seen.push(on); };
    main.clientWidth = 734;
    player.sizeVideoPane();
    main.clientWidth = 715;
    player.sizeVideoPane();
    assert.deepEqual(seen, [false, true]);
  } finally {
    restore();
  }
});
