// The timeline draws real elements, measures them and is dragged about, so the
// tests hand it a paper-thin page: elements that are plain objects, a $ that
// makes more of them, and a window, document and localStorage of the same kind.
// What is asserted is what the user would see -- where every block lands and
// how wide it is, the ruler, the fold, the zoom, a subtitle block pulled by its
// end, the playhead scrubbed, the keyboard, the four grips putting remembered
// pane sizes back, the video lane's film strip and waveform, and a new
// project's video cut into clips before it is dubbed.
//
// The strip is written as ONE string of HTML, so a fake page cannot walk real
// nodes back out of it. Where a test needs to press something, it hands the
// event a target that answers closest() from a table of selectors -- the same
// answer the browser would have given from the node under the pointer.
//
// Run with: node --test ui/src/timeline.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { initTimelineUi, TL_LABEL_PX, TL_PPS, fmtRuler, fmtTimecode, labelEvery, laneScrollTop, waveSvg } from "./timeline.mjs";
import { getDraft, setDraft, clearDraft } from "./draft.mjs";

function makeEl(id) {
  const el = {
    id, textContent: "", title: "", disabled: false, hidden: false,
    clientWidth: 0, offsetWidth: 0, offsetHeight: 0, scrollLeft: 0,
    rect: { left: 0, top: 0, width: 0, height: 0 },
    style: {}, dataset: {}, attrs: {}, classes: new Set(), listeners: {},
    children: [], captured: [],
    // What each querySelectorAll / querySelector should find, filled in by the
    // test the way the browser would have filled it in from the HTML.
    qs: {}, qs1: {},
    set innerHTML(v) { this.html = v; },
    get innerHTML() { return this.html || ""; },
    // Only ever asked "is there anything drawn in here yet".
    get firstChild() { return this.html ? { nodeName: "DIV" } : null; },
    querySelectorAll(sel) { return this.qs[sel] || []; },
    querySelector(sel) { return this.qs1[sel] || null; },
    getBoundingClientRect() { return this.rect; },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    appendChild(kid) { this.children.push(kid); return kid; },
    remove() { this.removed = true; },
    setPointerCapture(pid) { this.captured.push(pid); },
    scrollIntoView(how) { this.shown = how; },
    focus() { this.focused = (this.focused || 0) + 1; },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    removeEventListener(ev, fn) {
      this.listeners[ev] = (this.listeners[ev] || []).filter((f) => f !== fn);
    },
    fire(ev, arg) { for (const fn of [...(this.listeners[ev] || [])]) fn(arg); },
  };
  el.style.setProperty = (k, v) => { el.style[k] = v; };
  el.classList = {
    add(...c) { for (const x of c) el.classes.add(x); },
    remove(...c) { for (const x of c) el.classes.delete(x); },
    contains(c) { return el.classes.has(c); },
    toggle(c, on) {
      const want = on === undefined ? !el.classes.has(c) : on;
      if (want) el.classes.add(c); else el.classes.delete(c);
      return want;
    },
  };
  return el;
}

/** An event whose target answers closest() from a table of selectors. */
function evt(hits, extra = {}) {
  return {
    target: { closest: (sel) => hits[sel] || null },
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
    pointerId: 7, clientX: 0, clientY: 0, ...extra,
  };
}

/** A handle that can be pressed and dragged: the trim handles and the grips. */
function makeHandle(side) {
  const h = makeEl(`hdl-${side}`);
  h.classList = { ...h.classList, contains: (c) => c === side };
  return h;
}

// A film strip of twelve frames and a second of sound at 25 values a second.
const STRIP = { width: 320 * 12 };
const WAVE = { rate: 25, duration: 10, peaks: Array.from({ length: 250 }, (_, i) => (i % 5) / 4) };

/** A page, the calls the strip reaches out through, and the globals it reads. */
function harness({ room = 600, innerHeight = 900, innerWidth = 1600,
                   stored = {}, media = null, own = false, join = null, fetchJson = null, moveLine = null } = {}) {
  const els = new Map();
  const $ = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  $("timelineTrack").clientWidth = room;
  const video = makeEl("doneVideo");
  video.currentTime = 0;
  video.paused = true;
  video.seeking = false;
  video.play = () => Promise.resolve();
  video.pause = () => { video.paused = true; };
  const log = { saved: 0, updated: 0, played: [], shown: [], cancelled: 0,
                painted: 0, toggled: 0, clipped: 0, frames: [], fetched: [],
                stored: new Map(Object.entries(stored)) };
  const subStyle = { enabled: true, preset: "clean", pos: null, size: null,
                     cues: {}, boxWidth: null, widths: {} };

  const real = { document: globalThis.document, window: globalThis.window,
                 localStorage: globalThis.localStorage,
                 ResizeObserver: globalThis.ResizeObserver,
                 requestAnimationFrame: globalThis.requestAnimationFrame };
  // The keyboard sits on the document and the refit on the window, so the fakes
  // have to hold those listeners for a test to fire them.
  const docListeners = {}, winListeners = {};
  globalThis.document = {
    body: { dataset: { screen: "done" } },
    createElement: (tag) => makeEl(tag),
    querySelector: () => null,     // no dialog is open
    addEventListener(ev, fn) { (docListeners[ev] ||= []).push(fn); },
  };
  log.fireDoc = (ev, arg) => { for (const fn of docListeners[ev] || []) fn(arg); };
  globalThis.window = {
    innerHeight, innerWidth,
    addEventListener(ev, fn) { (winListeners[ev] ||= []).push(fn); },
  };
  log.fireWin = (ev, arg) => { for (const fn of winListeners[ev] || []) fn(arg); };
  globalThis.localStorage = {
    getItem: (k) => (log.stored.has(k) ? log.stored.get(k) : null),
    setItem: (k, v) => log.stored.set(k, String(v)),
  };
  globalThis.ResizeObserver = class {
    constructor(fn) { log.observer = fn; }
    observe(el) { log.observed = el.id; }
  };
  // Held rather than run, so a test can see that the refit was queued once and
  // then run the frame by hand.
  globalThis.requestAnimationFrame = (fn) => log.frames.push(fn);
  log.restore = () => {
    globalThis.document = real.document;
    globalThis.window = real.window;
    globalThis.localStorage = real.localStorage;
    globalThis.ResizeObserver = real.ResizeObserver;
    globalThis.requestAnimationFrame = real.requestAnimationFrame;
    clearDraft();
  };

  const api = initTimelineUi({
    $,
    getVideo: () => video,
    getClock: () => "00:00:00.0 / 00:00:30.0",
    getMedia: () => media,
    getSubStyle: () => subStyle,
    // The page's own reader, which the overlay on the picture shares.
    subCueOf: (l, idx) => {
      const o = subStyle.cues[String(idx + 1)];
      return o ? { start: +o.start, end: +o.end } : { start: l.start, end: l.end };
    },
    saveSubStyle: () => { log.saved += 1; },
    updateSubtitleNow: () => { log.updated += 1; },
    isNowLine: (t, el) => t > +el.dataset.start && t <= +el.dataset.end,
    showVideoSource: async (which) => { log.shown.push(which); },
    playRange: (v, a, b) => { log.played.push([v.id, a, b]); },
    cancelRange: () => { log.cancelled += 1; },
    paintPlayhead: () => { log.painted += 1; },
    toggleDonePlay: () => { log.toggled += 1; },
    markClippedNames: () => { log.clipped += 1; },
    loadImage: async (url) => { log.fetched.push(url); return STRIP; },
    fetchJson: async (url) => { log.fetched.push(url); return fetchJson ? fetchJson(url) : WAVE; },
    ownSubtitles: () => own,
    getJoin: () => (typeof join === "function" ? join() : join),
    changeJoinVideo: () => { log.swapped = (log.swapped || 0) + 1; },
    getMoveLine: () => moveLine,
  });
  return { $, api, log, video, subStyle, box: $("timeline") };
}

/** Let the film strip and waveform "arrive". */
const settle = () => new Promise((r) => setTimeout(r, 0));

// Three lines of a real script: one whose voice fits its slot, one that runs a
// second past it, and one with no voice made yet.
const LINES = [
  { line: 1, start: 0, end: 2, slot: 2, estimated: 1.7, audio_sec: 1.7,
    text: "Hello", source: "안녕", fits: true },
  { line: 2, start: 2, end: 4, slot: 2, estimated: 3, audio_sec: 3,
    text: "Over", source: "길게", fits: false },
  { line: 3, start: 5, end: 6, slot: 1, estimated: 0.8, audio_sec: null,
    text: "Third", source: "셋", fits: true },
];

// -- a finished job, drawn ------------------------------------------------

// One line, six seconds, six hundred pixels of room, 77px to the second -- its
// 1.2s of voice in a 2s slot much shorter than it, so orange. Every
// line below the first of the strip's templates is HTML the browser receives,
// so its indentation is output, not layout. A pixel that moves has to move on
// purpose.
const ONE_LINE_TRACK = [
  '<div class="tl-inner" style="width:600px">',
  '    <div class="tl-ruler" style="--tl-step:15.40px"><span style="left:0.0px">00:00:00</span><span style="left:154.0px">00:00:02</span><span style="left:308.0px">00:00:04</span><span style="left:462.0px">00:00:06</span></div>',
  '    <div class="tl-lanes"><div class="tl-lane tl-lane-wave"><div class="tl-wave" style="width:462.0px"></div></div><div class="tl-lane tl-lane-spk tl-s1"><button type="button" class="tl-blk tl-voice tl-short tl-s1"',
  '    data-start="0" data-end="2" data-press="timeline_line"',
  '    style="left:0.0px;width:154.0px"',
  '    title="Hello">Hello<i class="tl-vlen" style="width:60.0%"></i></button></div>',
  '    <div class="tl-lane tl-lane-caps"><div class="tl-cap" data-idx="0" data-press="timeline_subtitle"',
  '      style="left:0.0px;width:154.0px"',
  '      title="Hello"><span class="tl-hdl l" data-press="timeline_subtitle_start"></span><span',
  '      class="tl-cap-txt">Hello</span><span class="tl-hdl r" data-press="timeline_subtitle_end"></span></div></div></div>',
  '    <div class="tl-playhead" id="timelinePlayhead"><i></i></div>',
  '  </div>',
].join("\n");

const ONE_LINE = { line: 7, start: 0, end: 2, slot: 2, estimated: 1.2,
                   audio_sec: 1.2, text: "Hello", source: "안녕", fits: true };

test("a finished job's strip is pinned byte for byte", (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.renderTimeline([ONE_LINE], 6);

  assert.equal(h.$("timelineTrack").innerHTML, ONE_LINE_TRACK);
});

// -- the redesign (owner, 2026-11-24): no picture lane, a lane per speaker ---

const SPOKEN = [
  { ...LINES[0], speaker: "SPEAKER_01" },   // speaks first, so it is Speaker 1
  { ...LINES[1], speaker: "SPEAKER_00" },
  { ...LINES[2], speaker: "SPEAKER_01" },
];
const lanesOf = (track) => track.split('<div class="tl-lane ').slice(1);

test("a finished job stacks the waveform, a lane per speaker, then the captions", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(SPOKEN, 30);
  const html = h.box.innerHTML;
  const track = h.$("timelineTrack").innerHTML;

  const names = ["Audio", "Speaker 1", "Speaker 2", "Captions"].map((n) => html.indexOf(`<span>${n}</span>`));
  assert.ok(names.every((i) => i > 0), "every lane is named");
  assert.deepEqual([...names].sort((a, b) => a - b), names);
  for (const gone of ["<span>Video</span>", "<span>Original</span>", "<span>Translated</span>", "tl-lane-video", "tl-film", "tl-wv"]) {
    assert.ok(!html.includes(gone), gone);
  }
  const lanes = lanesOf(track);
  assert.equal(lanes.length, 4, "the waveform, two speakers and the captions");
  assert.ok(lanes[0].startsWith("tl-lane-wave"));
  assert.ok(lanes[1].startsWith("tl-lane-spk tl-s1"));
  // The lane's badge is the speaker's number, the script pill's own (owner, 2026-11-25).
  assert.ok(html.includes('<b class="tl-spk">1</b><span>Speaker 1</span>') && html.includes('<b class="tl-spk">2</b><span>Speaker 2</span>'));
  assert.equal((lanes[1].match(/class="tl-blk /g) || []).length, 2, "Speaker 1 says lines 1 and 3");
  assert.ok(lanes[1].includes('data-start="5"') && lanes[1].includes(">Hello<"), "the translated words, nothing of the original");
  assert.ok(!lanes[1].includes("안녕"));
  assert.ok(lanes[2].startsWith("tl-lane-spk tl-s2") && lanes[2].includes('data-start="2"'));
  assert.ok(lanes[3].startsWith("tl-lane-caps"));
});

test("lines no speaker was found for are all Speaker 1's", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  const lanes = lanesOf(h.$("timelineTrack").innerHTML);
  assert.equal(lanes.length, 3);
  assert.equal((lanes[1].match(/class="tl-blk /g) || []).length, 3);
  assert.ok(h.box.innerHTML.includes("<span>Speaker 1</span>"));
});

test("the waveform lane draws the sound the player is on, fetched once", async (t) => {
  const h = harness({ media: { kind: "dubbed", id: "j 1", name: "cat-talk.mp4" } });
  t.after(h.log.restore);
  h.api.renderTimeline(SPOKEN, 10);
  assert.deepEqual(h.log.fetched, ["/api/media/dubbed/j%201/waveform"]);
  await settle();
  const lanes = lanesOf(h.$("timelineTrack").innerHTML);
  assert.ok(lanes[0].includes('<div class="tl-wave" style="width:770.0px"><i data-wave="0" style="left:0.0px;width:770.0px"><svg viewBox="0 0 250 100"'));
  assert.ok(!lanes[1].includes("<svg"), "the speakers' lanes are words, no waves");
  h.api.redraw();
  assert.equal(h.log.fetched.length, 1, "asked once");
});

// M2 (2026-11-25): a stopped job has no sound to draw yet; it is asked for
// again once the job has finished.
test("a waveform that could not be fetched is asked for again at the next draw", async (t) => {
  let ready = false;
  const h = harness({ media: { kind: "dubbed", id: "j1", name: "a.mp4" },
    fetchJson: async () => { if (!ready) throw new Error("404"); return WAVE; } });
  t.after(h.log.restore);
  h.api.renderTimeline(SPOKEN, 10);
  await settle();
  assert.ok(!lanesOf(h.$("timelineTrack").innerHTML)[0].includes("<svg"));
  ready = true;
  h.api.redraw();
  assert.equal(h.log.fetched.length, 2, "asked again");
  await settle();
  assert.ok(lanesOf(h.$("timelineTrack").innerHTML)[0].includes("<svg"));
});

test("a job made from the person's own subtitles shows its waveform and the captions", async (t) => {
  const h = harness({ own: true, media: { kind: "job", id: "j1", name: "a.mp4" } });
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 10);
  await settle();
  const html = h.box.innerHTML;
  assert.ok(html.indexOf("<span>Audio</span>") > 0 && html.indexOf("<span>Audio</span>") < html.indexOf("<span>Captions</span>"));
  const lanes = lanesOf(h.$("timelineTrack").innerHTML);
  assert.equal(lanes.length, 2);
  assert.ok(lanes[0].startsWith("tl-lane-wave") && lanes[0].includes('<svg viewBox="0 0 250 100"'));
});

test("the line being spoken is scrolled into view when its speaker's lane is below or above the view", () => {
  const view = { top: 100, bottom: 250 };
  assert.equal(laneScrollTop({ top: 300, bottom: 330 }, view, 0), 80, "below: down just far enough");
  assert.equal(laneScrollTop({ top: 50, bottom: 80 }, view, 120), 70, "above: up just far enough");
  assert.equal(laneScrollTop({ top: 120, bottom: 150 }, view, 40), null, "in view: left alone");
});

test("the ruler writes hours, minutes and seconds, and the clock says where the playhead is to a tenth", (t) => {
  assert.equal(fmtRuler(3), "00:00:03");
  assert.equal(fmtRuler(754), "00:12:34");
  assert.equal(fmtRuler(3723), "01:02:03");
  assert.equal(fmtTimecode(25.43), "00:00:25.4");
  assert.equal(fmtTimecode(3723.96), "01:02:04.0");

  const h = harness();
  t.after(h.log.restore);
  h.video.currentTime = 25.43;
  h.api.renderTimeline(LINES, 30);
  assert.ok(h.box.innerHTML.includes('<span class="tl-clock" id="timelineClock">00:00:25.4</span>'));
});

test("the toolbar carries the legend, the clock, fit, zoom and the fold; the names carry an icon each", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  const html = h.box.innerHTML;

  assert.ok(html.includes('<span><i class="tl-sw-voice"></i>Voice length</span>'));
  assert.ok(html.includes('<span><i class="tl-sw-slot"></i>Time available</span>'));
  assert.ok(html.includes('<span><i class="tl-sw-over"></i>Over time</span>'));
  assert.ok(html.indexOf('<span><i class="tl-sw-short"></i>Much shorter</span>')
    > html.indexOf('<span><i class="tl-sw-over"></i>Over time</span>'), "and after it, Much shorter");
  assert.ok(html.includes('<span class="tl-clock" id="timelineClock">00:00:00.0</span>'));
  for (const id of ["tlZoomFit", "tlZoomOut", "tlZoomLevel", "tlZoomIn", "timelineFold", "tlSubEye"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(html.indexOf('id="tlZoomFit"') < html.indexOf('id="tlZoomOut"'), "fit, zoom out, slider, zoom in");
  assert.ok(html.indexOf('id="tlZoomLevel"') < html.indexOf('id="tlZoomIn"'));
  assert.ok(!html.includes('id="tlSplit"'), "a finished job has no cut tools");
  // The lanes: one per speaker, then Captions.
  const names = ["Speaker 1", "Captions"].map((n) => html.indexOf(`<span>${n}</span>`));
  assert.ok(names.every((i) => i > 0), "every lane is named");
  assert.deepEqual([...names].sort((a, b) => a - b), names);
  assert.equal(h.box.classes.has("tl-draftmode"), false);
});

test("three lines land where their seconds are, and a long voice runs red past its slot", (t) => {
  const h = harness();            // 77px to the second at zoom 1
  t.after(h.log.restore);

  h.api.renderTimeline(LINES, 30);
  const track = h.$("timelineTrack").innerHTML;

  assert.match(track, /class="tl-inner" style="width:2390px"/, "30s at 77px, and 80px past the end");
  // Line 1: two seconds of slot from the very start, 1.7s of voice along its foot.
  assert.ok(track.includes('style="left:0.0px;width:154.0px"\n    title="Hello">Hello<i class="tl-vlen" style="width:85.0%"></i>'));
  // Line 2 runs a second past its slot: a red clip, a red foot all the way,
  // and a tint carrying on over what follows, saying how far.
  assert.ok(track.includes('class="tl-blk tl-voice tl-over tl-s1"'));
  assert.ok(track.includes('title="Over">Over<i class="tl-vlen" style="width:100.0%"></i>'));
  assert.ok(track.includes('<span class="tl-spill" style="left:308.0px;width:77.0px"' +
                           ' title="Line 2 runs 1.0s past its time"></span>'));
  // Line 3 has no voice yet: the dashed slot alone, and still the tab stop.
  assert.ok(track.includes('<button type="button" class="tl-blk tl-voice tl-novoice tl-s1"\n' +
                           '    data-start="5" data-end="6"'));
  assert.ok(track.includes('title="Third">Third</button>'));
  assert.equal((track.match(/tabindex="-1"/g) || []).length, 0, "every line's block is a tab stop, one per line");
  // The subtitle lane draws one block per line, over the same seconds.
  assert.ok(track.includes('<div class="tl-cap" data-idx="2" data-press="timeline_subtitle"\n' +
                           '      style="left:385.0px;width:77.0px"'));
});

test("a voice much shorter than its slot is orange, as in the table, its foot as long as the voice", (t) => {
  const h = harness();
  t.after(h.log.restore);
  const voice = (line, start, slot, sec) => ({ line, start, end: start + slot, slot, estimated: sec,
    audio_sec: sec, text: `L${line}`, source: "원문", fits: true });

  h.api.renderTimeline([
    voice(1, 0, 3.0, 1.6),     // 1.4 short
    voice(2, 3, 4.0, 3.1),     // 0.9 short
    voice(3, 7, 4.7, 4.4),     // 0.3 short: fits
    voice(4, 12, 1.9, 2.5),    // 0.6 over
  ], 30);
  const track = h.$("timelineTrack").innerHTML;

  assert.ok(track.includes('class="tl-blk tl-voice tl-short tl-s1"\n    data-start="0"'));
  assert.ok(track.includes('title="L1">L1<i class="tl-vlen" style="width:53.3%"></i>'));
  assert.ok(track.includes('class="tl-blk tl-voice tl-short tl-s1"\n    data-start="3"'));
  assert.ok(track.includes('class="tl-blk tl-voice tl-s1"\n    data-start="7"'), "green while it fits");
  assert.ok(track.includes('class="tl-blk tl-voice tl-over tl-s1"\n    data-start="12"'), "red past its slot");
  assert.equal((track.match(/tl-short/g) || []).length, 2);
});

test("each speaker wears a colour on the top edge of their lines", (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.renderTimeline([
    { ...LINES[0], speaker: "SPEAKER_01" },   // speaks first, so it is 1
    { ...LINES[1], speaker: "SPEAKER_00" },
    { ...LINES[2], speaker: "SPEAKER_01" },
  ], 30);
  const track = h.$("timelineTrack").innerHTML;

  assert.ok(track.includes('class="tl-blk tl-voice tl-s1"\n    data-start="0"'));
  assert.ok(track.includes('class="tl-blk tl-voice tl-over tl-s2"'));
  assert.ok(track.includes('class="tl-blk tl-voice tl-novoice tl-s1"'));
  // Seven voices: the seventh comes round to the first colour again.
  const many = Array.from({ length: 7 }, (_, i) => ({ ...LINES[0], line: i + 1, start: i * 2, end: i * 2 + 2, speaker: `S${i}` }));
  h.api.renderTimeline(many, 30);
  const again = h.$("timelineTrack").innerHTML;
  assert.equal((again.match(/tl-voice tl-s1"/g) || []).length, 2);
  assert.ok(again.includes("tl-s6"));
});

// A label wherever there is 120px for one (owner, 2026-11-26: zoomed in, the
// ruler has to say finer times, and it stood at every 2 seconds with room to
// spare): every 2 seconds at zoom 1, every second from about 1.6 times, and
// then half seconds and fifths, written to the tenth.
test("the ruler labels every 2 seconds at zoom 1, finer as the strip is zoomed in, and thins out as it shrinks", (t) => {
  assert.equal(TL_PPS, 77);
  assert.equal(TL_LABEL_PX, 58, "the trim bar's ruler is ruled by the same number");
  assert.equal(labelEvery(77), 2);
  assert.equal(labelEvery(120), 1);
  assert.equal(labelEvery(240), 0.5);
  assert.equal(labelEvery(77 * 8), 0.2);
  assert.equal(labelEvery(10), 15);

  const h = harness({ room: 200 });
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  // Fit: 30s in the 120px left of the 80px tail is 4px a second, however
  // small that is -- a 26-minute job has to fit too (owner, 2026-10-14).
  h.box.fire("click", evt({ "#tlZoomFit": {} }));
  const track = h.$("timelineTrack").innerHTML;
  assert.match(track, /class="tl-inner" style="width:200px"/);
  assert.ok(track.includes('style="left:0.0px;width:8.0px"\n    title="Hello"'));
  assert.equal(labelEvery(4), 30, "a label every half minute at 4px a second");
  assert.ok(track.includes('<span style="left:0.0px">00:00:00</span>'));
  assert.ok(track.includes("--tl-step:12.00px"), "and ten small ticks between two");
  // Zoomed all the way in, 616px a second: a label every fifth of a second, to the tenth.
  for (let i = 0; i < 20; i++) h.box.fire("click", evt({ "#tlZoomIn": {} }));   // from 4px a second up to the ceiling
  const close = h.$("timelineTrack").innerHTML;
  assert.ok(close.includes('<span style="left:0.0px">00:00:00.0</span><span style="left:123.2px">00:00:00.2</span><span style="left:246.4px">00:00:00.4</span>'));
  assert.ok(close.includes('<span style="left:616.0px">00:00:01.0</span>'), "no drift from adding fifths up");
});

test("a line too short to draw is still wide enough to see and to grab", (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.renderTimeline([{ line: 1, start: 0, end: 0.02, slot: 0.02, estimated: 0.01,
                          audio_sec: 0.01, text: "Hi", source: "네", fits: true }], 30);
  const track = h.$("timelineTrack").innerHTML;

  // Two hundredths of a second is 1.5px at this scale. A block is never thinner
  // than 3, and a subtitle block -- which has two handles to take hold of --
  // never thinner than 8.
  assert.equal((track.match(/width:3\.0px/g) || []).length, 1, "the line's block");
  assert.ok(track.includes('style="left:0.0px;width:8.0px"'));
});

test("the strip follows the playhead while it plays, and lets go when the viewer scrolls", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.video.paused = false;
  h.api.renderTimeline(LINES, 120);
  const track = h.$("timelineTrack");
  assert.equal(track.scrollLeft, 0);

  h.api.paintTimeline(100, 120, "clock");
  assert.equal(track.scrollLeft, 7500, "back into view, a third of the way in");

  // A paused strip belongs to whoever is reading it.
  h.video.paused = true;
  track.scrollLeft = 0;
  h.api.paintTimeline(110, 120, "clock");
  assert.equal(track.scrollLeft, 0);

  // And a strip the viewer just scrolled by hand is left alone for a while.
  h.video.paused = false;
  track.scrollLeft = 50;
  h.box.fire("scroll", { target: track });
  h.api.paintTimeline(100, 120, "clock");
  assert.equal(track.scrollLeft, 50);
});

// A line pressed in the script table puts the still video at its start; the
// strip is brought to it the way following would, playing or not (owner, 2026-10-21).
test("a moment the page moved the still video to is brought into view, and only when it is off the strip", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 120);
  const track = h.$("timelineTrack");
  assert.equal(h.video.paused, true);

  h.api.revealTime(100);
  assert.equal(track.scrollLeft, 7500, "a third of the way in, as following puts it");
  h.api.revealTime(101);
  assert.equal(track.scrollLeft, 7500, "already on show: left where it is");

  // Its scrolling is not the viewer's: once the video plays, following goes on.
  h.box.fire("scroll", { target: track });
  h.video.paused = false;
  h.api.paintTimeline(110, 120, "clock");
  assert.equal(track.scrollLeft, 8270);

  // A press wins over a strip just scrolled by hand.
  h.video.paused = true;
  track.scrollLeft = 0;
  h.box.fire("scroll", { target: track });
  h.api.revealTime(100);
  assert.equal(track.scrollLeft, 7500);
});

test("no lines, or no length yet, leaves the strip blank and forgets where it was scrolled", (t) => {
  const h = harness();
  t.after(h.log.restore);

  h.api.renderTimeline(LINES, 30);
  h.$("timelineTrack").fire("scroll", { target: h.$("timelineTrack") });
  h.api.renderTimeline([], 0);
  assert.equal(h.box.innerHTML, "");

  h.api.renderTimeline(LINES, 0);
  assert.equal(h.box.innerHTML, "");
  assert.deepEqual(h.api.getLines(), LINES, "the lines are still what the table fetched");

  h.api.renderTimeline(LINES, 30);
  assert.equal(h.$("timelineTrack").scrollLeft, 0);
});

test("the strip is drawn again when the video's real length arrives, and wears the clock", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 6);
  assert.ok(!h.$("timelineTrack").innerHTML.includes(">00:00:30<"));

  h.api.paintTimeline(1.5, 30, "00:00:01.5 / 00:00:30.0");

  assert.equal(h.$("timelineClock").textContent, "00:00:01.5");
  assert.ok(h.$("timelineTrack").innerHTML.includes(">00:00:30<"), "redrawn to 30 seconds");
  assert.equal(h.$("timelinePlayhead").style.left, "115.5px", "1.5s at 77px a second");

  // Nothing to paint on an empty strip.
  h.api.renderTimeline([], 0);
  h.api.paintTimeline(2, 30, "later");
  assert.equal(h.$("timelineClock").textContent, "00:00:01.5");
});

// -- the video lane's pictures -------------------------------------------------

// An audio project (ui/src/mediaKind.mjs) has sound and no frames.
test("an audio project's strip is a dubbing's: the Audio lane with its waveform, and no film strip asked for", async (t) => {
  const h = harness({ media: { kind: "job", id: "j1", name: "talk.wav", media: "audio" } });
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 10);
  const names = h.box.innerHTML;
  assert.ok(names.includes('<div class="tl-name tl-name-wave">'));
  assert.ok(names.includes("<span>Audio</span>") && !names.includes("<span>Video</span>"));
  // The lanes under it are a dubbing's as ever.
  assert.ok(names.includes("<span>Speaker 1</span>") && names.includes("<span>Captions</span>"));
  assert.deepEqual(h.log.fetched, ["/api/media/job/j1/waveform"]);
  await settle();
  const track = h.$("timelineTrack").innerHTML;
  assert.ok(!track.includes("tl-film") && !track.includes("filmstrip"));
  assert.match(track, /<div class="tl-lane tl-lane-wave"><div class="tl-wave" style="width:770\.0px"><i data-wave="0"[^>]*><svg viewBox="0 0 250 100" preserveAspectRatio="none"/);
  assert.ok(track.includes('class="tl-lane tl-lane-caps"'), "the subtitle lane stays");
  assert.deepEqual(h.log.fetched, ["/api/media/job/j1/waveform"]);
});

test("an audio draft's lane is named Audio, its clips are waveform alone, and no strip asks for its frames", async (t) => {
  clearDraft();
  const h = harness({ room: 850 });
  t.after(h.log.restore);
  h.api.attach();
  h.$("timeline").offsetWidth = 1200;   // on show
  setDraft({ ...DRAFT, name: "talk.wav", media: "audio" });
  h.api.showDraft();
  assert.ok(h.box.innerHTML.includes("<span>Audio</span>") && !h.box.innerHTML.includes("<span>Video</span>"));
  await settle();
  assert.deepEqual(h.log.fetched, [`/api/media/download/${DRAFT.downloadId}/waveform`]);
  const track = h.$("timelineTrack").innerHTML;
  assert.ok(track.includes('class="tl-vclip tl-cut') && !track.includes("tl-film"));
  assert.ok(track.includes('<div class="tl-wave"><i data-wave="0"'));
  // The Erase strip draws frames, and sound alone has none to ask for.
  globalThis.document.body.dataset.screen = "erase";
  h.api.showErase(AREA);
  await settle();
  assert.ok(!h.log.fetched.some((url) => url.includes("filmstrip")));
  assert.ok(!h.$("timelineTrack").innerHTML.includes("tl-film"));
});

// -- the toolbar's own controls ---------------------------------------------

test("zoom steps around the playhead, fits the whole video, and stops at the ends", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  h.video.currentTime = 10;
  const track = h.$("timelineTrack");
  track.scrollLeft = 570;       // the playhead a third of the way in

  const zoom = () => h.$("tlZoomLevel").getAttribute("aria-valuetext");
  assert.equal(zoom(), "×1");
  assert.equal(h.$("tlZoomOut").disabled, false, "a 30s video can shrink to fit");

  h.box.fire("click", evt({ "#tlZoomIn": {} }));
  assert.equal(zoom(), "×1.5");
  assert.match(track.innerHTML, /class="tl-inner" style="width:3545px"/);
  assert.equal(track.scrollLeft, 955, "the moment under the playhead stays where it was on screen");
  assert.equal(h.$("timelinePlayhead").style.left, "1155.0px");

  // Fit: 30 seconds and the 80px tail in 600px is about 17px a second.
  h.box.fire("click", evt({ "#tlZoomFit": {} }));
  assert.equal(zoom(), "×0.2");
  assert.match(track.innerHTML, /class="tl-inner" style="width:600px"/);
  assert.equal(h.$("tlZoomOut").disabled, true, "there is no zooming out past Fit");

  // The slider says the same on a log scale, and moves it.
  assert.equal(+h.$("tlZoomLevel").max, Math.log(8));
  h.box.fire("input", { target: { id: "tlZoomLevel", value: String(Math.log(2)) } });
  assert.equal(zoom(), "×2");
  for (let i = 0; i < 9; i++) h.box.fire("click", evt({ "#tlZoomIn": {} }));
  assert.equal(zoom(), "×8");
  assert.equal(h.$("tlZoomIn").disabled, true);
});

// Premiere's Alt and wheel: the strip zooms a little at a time around the
// pointer, not in the buttons' steps around the playhead (owner, 2026-11-26:
// "Ctrl and the wheel must zoom freely; see Premiere"). A trackpad's pinch
// arrives as a wheel with Ctrl held, so it is the same road.
// Premiere's own key only (owner, 2026-11-26: "if it is Alt, Alt; not both"):
// Alt (the Mac's Option) with the wheel zooms; Ctrl or Cmd with it does nothing here.
test("Alt with the wheel zooms freely around the pointer; Ctrl or Cmd with it and the bare wheel do not", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  const track = h.$("timelineTrack");
  track.scrollLeft = 100;
  const zoom = () => h.$("tlZoomLevel").getAttribute("aria-valuetext");

  for (const over of [{}, { ctrlKey: true }, { metaKey: true }]) {
    const other = evt({}, { ...over, deltaY: -100, clientX: 200 });
    h.box.fire("wheel", other);
    assert.equal(zoom(), "×1", JSON.stringify(over));
    assert.ok(!other.prevented, "left to the page");
  }

  // One notch in: e^(100/400), about 1.28 times. The moment under the pointer
  // (300px into the strip, 200px into the view) stays under it.
  const f = Math.exp(0.25);
  const inn = evt({}, { altKey: true, deltaY: -100, clientX: 200 });
  h.box.fire("wheel", inn);
  assert.ok(inn.prevented, "and the window does not zoom its page");
  assert.equal(zoom(), "×1.3");
  assert.ok(Math.abs(track.scrollLeft - (300 * f - 200)) < 0.01, String(track.scrollLeft));

  // Small steps add up, and out again lands where it began.
  for (let i = 0; i < 10; i++) h.box.fire("wheel", evt({}, { altKey: true, deltaY: 10, clientX: 200 }));
  assert.equal(zoom(), "×1");
  assert.ok(Math.abs(track.scrollLeft - 100) < 0.01, String(track.scrollLeft));
  h.box.fire("wheel", evt({}, { altKey: true, deltaY: 100000, clientX: 200 }));
  assert.equal(zoom(), "×0.2", "never past Fit");
});

// Fit used to zoom around the playhead like the other zoom buttons: with the
// playhead near the end, the strip was left scrolled and the browser clamped it
// to the 80px tail, so the first seconds and the first line were cut off.
test("Fit shows the whole video from 00:00, the end inside the room, wherever the playhead is", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.attach();
  h.api.renderTimeline(LINES, 30);
  const track = h.$("timelineTrack");
  h.video.currentTime = 28;
  track.scrollLeft = 28 * TL_PPS - 300;     // the playhead in the middle of the view
  h.box.fire("scroll", { target: track });

  h.box.fire("click", evt({ "#tlZoomFit": {} }));
  assert.equal(track.scrollLeft, 0, "the strip starts at 00:00");
  assert.match(track.innerHTML, /class="tl-inner" style="width:600px"/, "nothing left to scroll");
  assert.match(track.innerHTML, /<span style="left:0.0px">00:00:00<\/span>/);
  const end = +track.innerHTML.match(/<span style="left:([\d.]+)px">00:00:30<\/span>/)[1];
  assert.ok(end <= 600 - 40, `the video's end (${end}px) sits inside the room with a margin`);

  // Scrolled by hand afterwards, Fit brings the start back at the same zoom,
  // and so does the 0 key.
  track.scrollLeft = 50;
  h.box.fire("scroll", { target: track });
  h.box.fire("click", evt({ "#tlZoomFit": {} }));
  assert.equal(track.scrollLeft, 0);
  track.scrollLeft = 50;
  h.box.fire("scroll", { target: track });
  h.log.fireDoc("keydown", key("0"));
  assert.equal(track.scrollLeft, 0);
});

test("Fit on a draft shows every clip from the first one's start", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  const track = h.$("timelineTrack");
  h.video.currentTime = 9;
  track.scrollLeft = 9 * TL_PPS - 300;
  h.box.fire("scroll", { target: track });

  h.box.fire("click", evt({ "#tlZoomFit": {} }));
  assert.equal(track.scrollLeft, 0);
  assert.match(track.innerHTML, /class="tl-inner" style="width:850px"/);
});

test("a short video that fits at zoom 1 can still zoom out to half, and Fit fills the room", (t) => {
  const h = harness({ room: 1200 });
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 10);        // 770px of video in 1200px
  const zoom = () => h.$("tlZoomLevel").getAttribute("aria-valuetext");
  assert.equal(h.$("tlZoomOut").disabled, false);
  h.box.fire("click", evt({ "#tlZoomOut": {} }));
  h.box.fire("click", evt({ "#tlZoomOut": {} }));
  assert.equal(zoom(), "×0.5");
  assert.equal(h.$("tlZoomOut").disabled, true);
  h.box.fire("click", evt({ "#tlZoomFit": {} }));
  assert.equal(zoom(), "×1.5", "112px a second fills 1200px with ten seconds and the tail");
});

test("the fold is remembered, and the button says which way it points", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  assert.equal(h.box.classes.has("folded"), false);
  assert.equal(h.$("timelineFold").getAttribute("aria-label"), "Fold the timeline away");

  h.box.fire("click", evt({ ".tl-fold": {} }));

  assert.equal(h.box.classes.has("folded"), true);
  assert.equal(h.$("timelineFold").getAttribute("aria-expanded"), "false");
  assert.equal(h.$("timelineFold").title, "Show the timeline");
  assert.equal(h.log.stored.get("persodub.layout.timelineOpen"), "0");

  h.box.fire("click", evt({ ".tl-fold": {} }));
  assert.equal(h.box.classes.has("folded"), false);
  assert.equal(h.log.stored.get("persodub.layout.timelineOpen"), "1");

  // A strip folded away last time comes back folded.
  const again = harness({ stored: { "persodub.layout.timelineOpen": "0" } });
  t.after(again.log.restore);
  again.api.renderTimeline(LINES, 30);
  assert.equal(again.box.classes.has("folded"), true);
});

test("the eye switches the subtitle lane off, saves it and redraws the overlay", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);

  h.box.fire("click", evt({ "#tlSubEye": {} }));

  assert.equal(h.subStyle.enabled, false);
  assert.equal(h.log.saved, 1);
  assert.equal(h.log.updated, 1);
  assert.ok(h.box.innerHTML.includes('class="tl-name tl-name-caps off"'));
  assert.ok(h.box.innerHTML.includes('class="tl-eye" id="tlSubEye"'), "the eye is shut");
  assert.ok(h.box.innerHTML.includes('<path d="m2 2 20 20"/>'), "and drawn shut");
  assert.ok(h.$("timelineTrack").innerHTML.includes('class="tl-lane tl-lane-caps off"'));
});

test("the ✱ dot gives a line back the width every other line has", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.subStyle.widths["2"] = 60;
  h.api.renderTimeline(LINES, 30);
  assert.ok(h.$("timelineTrack").innerHTML.includes('class="tl-exdot"'));

  h.box.fire("click", evt({ ".tl-exdot": {}, ".tl-cap": { dataset: { idx: "1" } } }));

  assert.equal(h.subStyle.widths["2"], undefined);
  assert.equal(h.log.saved, 1);
  assert.equal(h.log.updated, 1);
  assert.ok(!h.$("timelineTrack").innerHTML.includes('class="tl-exdot"'));
});

// -- dragging --------------------------------------------------------------

/** Press a subtitle block's handle and hand back the pieces of the drag. */
function grabHandle(h, side, idx, clientX = 100) {
  const blk = makeEl("cap");
  blk.dataset.idx = String(idx);
  const hdl = makeHandle(side);
  hdl.closest = () => blk;
  h.box.fire("pointerdown", evt({ ".tl-hdl": hdl }, { clientX }));
  return { blk, hdl, tip: blk.children[0] };
}

test("a subtitle block is trimmed by its right end, and the tip says the new times", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);

  const { blk, hdl, tip } = grabHandle(h, "r", 1);   // line 2, 2s – 4s
  assert.equal(blk.classes.has("trimming"), true);
  hdl.fire("pointermove", { clientX: 138.5 });        // half a second, at 77px/s

  assert.equal(blk.style.left, "154.0px", "the block's start does not move");
  assert.equal(blk.style.width, "192.5px", "2.5 seconds of it");
  assert.equal(tip.textContent, "2.0s – 4.5s");

  hdl.fire("pointerup", {});
  assert.deepEqual(h.subStyle.cues, { 2: { start: 2, end: 4.5 } },
    "remembered to a tenth, under the line's own number");
  assert.equal(h.log.saved, 1);
  assert.equal(h.log.updated, 1);
  assert.equal(blk.classes.has("trimming"), false);
  assert.equal(tip.removed, true);
});

// A line that starts between tenths keeps that start when its end is
// trimmed: the line's own time still shows its subtitle.
test("a trim moves only the end it drags, the other end exactly as it was", (t) => {
  const h = harness();
  t.after(h.log.restore);
  const lines = LINES.map((l) => (l.line === 2 ? { ...l, start: 2.04, end: 4.03 } : l));
  h.api.renderTimeline(lines, 30);
  const right = grabHandle(h, "r", 1);
  right.hdl.fire("pointermove", { clientX: 138.5 });
  right.hdl.fire("pointerup", {});
  assert.deepEqual(h.subStyle.cues["2"], { start: 2.04, end: 4.5 });
  const left = grabHandle(h, "l", 1);
  left.hdl.fire("pointermove", { clientX: 138.5 });
  left.hdl.fire("pointerup", {});
  assert.deepEqual(h.subStyle.cues["2"], { start: 2.5, end: 4.5 });
});

test("a trim cannot be pulled through its own other end, or off the video", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);

  // The left end, pulled far past the right one: it stops a fifth of a second
  // short of it.
  const left = grabHandle(h, "l", 1);
  left.hdl.fire("pointermove", { clientX: 50000 });
  left.hdl.fire("pointerup", {});
  assert.deepEqual(h.subStyle.cues["2"], { start: 3.8, end: 4 });

  const again = grabHandle(h, "l", 0);
  again.hdl.fire("pointermove", { clientX: -50000 });
  again.hdl.fire("pointerup", {});
  assert.deepEqual(h.subStyle.cues["1"], { start: 0, end: 2 });

  const right = grabHandle(h, "r", 2);
  right.hdl.fire("pointermove", { clientX: 50000 });
  right.hdl.fire("pointerup", {});
  assert.deepEqual(h.subStyle.cues["3"], { start: 5, end: 30 });
});

test("the ruler seeks the video, and the playhead can be dragged along it", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  // The strip's own left edge, however far it has been scrolled.
  h.box.qs1[".tl-inner"] = { getBoundingClientRect: () => ({ left: 20 }) };

  // A press on the ruler is one jump, not a drag.
  h.box.fire("pointerdown", evt({ ".tl-ruler": {} }, { clientX: 790 }));
  assert.equal(h.video.currentTime, 10, "770px in, at 77px a second");
  assert.equal(h.log.cancelled, 1, "playing on from here means no stopping point");
  assert.equal(h.log.painted, 1);
  assert.equal(h.box.classes.has("scrubbing"), false);

  h.box.fire("pointerdown", evt({ ".tl-playhead": {}, ".tl-ruler": {} }, { clientX: 790 }));
  assert.equal(h.box.classes.has("scrubbing"), true);
  assert.deepEqual(h.box.captured, [7]);
  h.box.fire("pointermove", { clientX: 1175 });
  assert.equal(h.video.currentTime, 15);
  h.box.fire("pointermove", { clientX: 90000 });
  assert.equal(h.video.currentTime, 30, "and never past the end of the video");
  h.box.fire("pointerup", {});
  assert.equal(h.box.classes.has("scrubbing"), false);
  h.box.fire("pointermove", { clientX: 40 });
  assert.equal(h.video.currentTime, 30, "the drag is over");
});

// Move only, the way CapCut and Premiere do: a press on an empty part of a
// finished job's lane, or on its video clip, moves the playhead there as the
// ruler does, and Space plays. A line's bar still plays its line, and a
// subtitle block keeps its ends to trim (owner, 2026-10-11; Windows D2 found
// the empty lane and the Video lane did nothing).
test("on a finished job a press on an empty part of a lane moves the playhead, a bar still plays its line", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  h.box.qs1[".tl-inner"] = { getBoundingClientRect: () => ({ left: 20 }) };
  h.box.fire("pointerdown", evt({ ".tl-lanes": {} }, { clientX: 790 }));
  assert.equal(h.video.currentTime, 10, "moved there, as a press on the ruler does");
  h.video.currentTime = 0;
  h.box.fire("pointerdown", evt({ ".tl-lanes": {}, ".tl-blk": {} }, { clientX: 790 }));
  assert.equal(h.video.currentTime, 0, "a bar is its click's to play, not a jump");
  h.box.fire("pointerdown", evt({ ".tl-lanes": {}, ".tl-cap": {} }, { clientX: 790 }));
  assert.equal(h.video.currentTime, 0, "nor a subtitle block, whose ends are trimmed");
});

test("a block plays its own line, in the dub", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  const bar = makeEl("bar");
  bar.dataset.start = "5";
  bar.dataset.end = "6";

  h.box.fire("click", evt({ ".tl-blk": bar }));
  await Promise.resolve();
  assert.deepEqual(h.log.shown, ["dubbed"]);
  assert.deepEqual(h.log.played, [["doneVideo", 5, 6]]);

  // A press on a trim handle is a trim, not a way into the video.
  h.box.fire("click", evt({ ".tl-hdl": {}, ".tl-blk": bar }));
  assert.equal(h.log.shown.length, 1);
});

// -- the keyboard ----------------------------------------------------------

const key = (k, over = {}) => ({
  key: k, isComposing: false, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
  target: { closest: () => null },
  preventDefault() { this.prevented = true; }, ...over,
});

test("the keyboard plays, restarts and zooms -- and only on the finished screen", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.attach();
  h.api.renderTimeline(LINES, 30);
  const zoom = () => h.$("tlZoomLevel").getAttribute("aria-valuetext");

  const space = key(" ");
  h.log.fireDoc("keydown", space);
  assert.equal(h.log.toggled, 1);
  assert.equal(space.prevented, true, "space scrolls the page otherwise");

  h.video.currentTime = 12;
  h.log.fireDoc("keydown", key("Enter"));
  assert.equal(h.video.currentTime, 0, "Enter plays from the very start");
  assert.equal(h.log.cancelled, 1);

  h.log.fireDoc("keydown", key("+"));
  assert.equal(zoom(), "×1.5");
  h.log.fireDoc("keydown", key("="));
  assert.equal(zoom(), "×2.3", "the unshifted + key too");
  h.log.fireDoc("keydown", key("-"));
  assert.equal(zoom(), "×1.5");
  h.log.fireDoc("keydown", key("0"));
  assert.equal(zoom(), "×0.2", "0 fits the whole video");
  h.log.fireDoc("keydown", key("+"));
  h.log.fireDoc("keydown", key("\\"));
  assert.equal(zoom(), "×0.2", "and so does Premiere's backslash");

  // A space in the middle of a sentence stays a space; so does one pressed with
  // a modifier, or while an IME is still settling a syllable.
  h.log.fireDoc("keydown", key(" ", { target: { closest: () => ({}) } }));
  h.log.fireDoc("keydown", key(" ", { metaKey: true }));
  h.log.fireDoc("keydown", key(" ", { isComposing: true }));
  assert.equal(h.log.toggled, 1);

  // And nothing at all on another screen.
  globalThis.document.body.dataset.screen = "home";
  h.log.fireDoc("keydown", key(" "));
  assert.equal(h.log.toggled, 1);
});

// -- a new project, before it is dubbed ---------------------------------------

const DRAFT = { downloadId: "d1", name: "street-food.mp4", duration: 10, videoUrl: "/v" };

/** A draft screen: the timeline asked for the draft state, on show. */
// 850px of track: a 10s video fitted (770px and the 80px tail) is 77px to the
// second, zoom 1, so the tests below read in round numbers.
function drafting() {
  const h = harness({ room: 850 });
  h.api.attach();
  h.$("timeline").offsetWidth = 1200;   // on show
  setDraft(DRAFT);
  h.api.showDraft();
  return h;
}

test("a draft's video opens fitted to the strip, and a cut does not refit it", (t) => {
  clearDraft();
  const h = harness();            // 600px of track
  t.after(h.log.restore);
  h.api.attach();
  h.api.showDraft();
  setDraft(DRAFT);
  // 10s in 600px less the 80px tail: 52px to the second, less the 2px seam.
  assert.ok(h.$("timelineTrack").innerHTML.includes('style="left:0.0px;width:518.0px"'));
  h.video.currentTime = 5;
  h.api.paintTimeline(5, 10, "clock");
  h.box.fire("click", evt({ "#tlDelRight": {} }));
  assert.deepEqual(getDraft().ranges, [[0, 5]]);
  assert.ok(h.$("timelineTrack").innerHTML.includes('style="left:0.0px;width:258.0px"'), "the same scale after a cut");
});

test("before a video is imported, one row says what to do; an imported one is on it at once", (t) => {
  clearDraft();
  const h = harness({ room: 850 });
  t.after(h.log.restore);
  h.api.attach();
  h.api.showDraft();
  let html = h.box.innerHTML;
  const track = () => h.$("timelineTrack").innerHTML;
  // What is dropped here starts a dubbing, which takes audio too.
  assert.ok(track().includes('<span>Drop videos or audio here</span>'), "even before any video is imported");
  assert.equal(h.box.classes.has("tl-draftmode"), true);
  for (const id of ["tlUndo", "tlRedo", "tlSplit", "tlDelLeft", "tlDelRight", "tlDelete"]) {
    assert.ok(html.includes(`id="${id}"`), id);
    assert.equal(h.$(id).disabled, true, `${id} has nothing to work on`);
  }
  assert.ok(!html.includes("Voice length"), "no legend before dubbing");
  assert.ok(!track().includes('id="timelinePlayhead"'));

  // No + and no drag onto the strip (mockup edit-flow): imported is on it.
  setDraft(DRAFT);
  html = h.box.innerHTML;
  assert.ok(!track().includes("Drop videos"));
  assert.ok(html.includes('<span>Audio</span>'), "the waveform lane alone");
  assert.ok(!html.includes('<span>Original</span>'));
  // One clip, the whole video: 770px, less the 2px that shows where clips meet.
  assert.ok(h.$("timelineTrack").innerHTML.includes('class="tl-vclip tl-cut" data-i="0"\n      style="left:0.0px;width:768.0px"'));
});

// A draft left with Home, then an empty new project: the player went on
// saying the last draft's kept length, 00:01:10.7, over no video (2026-10-21).
test("an empty new project's player says the clock handed in, not the last draft's kept time", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  h.video.currentTime = 6;
  h.box.fire("click", evt({ "#tlDelRight": {} }));
  assert.deepEqual(getDraft().ranges, [[0, 6]]);
  h.api.paintTimeline(0, 10, "00:00:00.0 / 00:00:10.0");
  assert.equal(h.$("videoTime").textContent, "00:00:00.0 / 00:00:06.0", "a draft counts kept time");
  clearDraft();
  h.api.showDraft();
  // The clock the player last painted (the harness's getClock), on both clocks.
  assert.equal(h.$("videoTime").textContent, "00:00:00.0 / 00:00:30.0");
  assert.equal(h.$("timelineClock").textContent, "00:00:00.0", "no video, no time");
});

test("split, select, delete, undo and redo -- and the draft is told every time", async (t) => {
  const h = drafting();
  t.after(h.log.restore);
  await settle();   // the waveform of the held video
  assert.ok(h.log.fetched.includes("/api/media/download/d1/waveform"));

  h.video.currentTime = 3.4;
  h.api.paintTimeline(3.4, 10, "clock");
  assert.equal(h.$("tlSplit").disabled, false);
  assert.equal(h.$("tlDelete").disabled, true, "nothing chosen yet");
  h.box.fire("click", evt({ "#tlSplit": {} }));
  let track = h.$("timelineTrack").innerHTML;
  assert.equal((track.match(/class="tl-vclip tl-cut/g) || []).length, 2);
  assert.deepEqual(getDraft().ranges, [[0, 10]], "a split keeps every second");
  assert.ok(track.includes('data-i="1"\n      style="left:261.8px'), "the second clip starts where the first ends");
  // The cut itself has to be seen, not just felt: a seam between the two
  // pieces, and only between them -- never after the last one.
  assert.equal((track.match(/class="tl-seam"/g) || []).length, 1);

  // Choose the second clip: a white ring. Then Delete.
  h.box.fire("click", evt({ ".tl-cut": { dataset: { i: "1" } } }));
  assert.ok(h.$("timelineTrack").innerHTML.includes('class="tl-vclip tl-cut sel" data-i="1"'));
  assert.equal(h.$("tlDelete").disabled, false);
  const del = key("Delete");
  h.log.fireDoc("keydown", del);
  assert.equal(del.prevented, true);
  assert.deepEqual(getDraft().ranges, [[0, 3.4]]);
  assert.equal(h.$("tlDelete").disabled, true, "the last clip cannot go");

  // Cmd+Z brings it back, still split; Shift+Cmd+Z takes it out again.
  h.log.fireDoc("keydown", key("z", { metaKey: true }));
  assert.deepEqual(getDraft().ranges, [[0, 10]]);
  assert.equal((h.$("timelineTrack").innerHTML.match(/tl-cut/g) || []).length, 2);
  h.log.fireDoc("keydown", key("z", { ctrlKey: true, shiftKey: true }));
  assert.deepEqual(getDraft().ranges, [[0, 3.4]]);
  h.box.fire("click", evt({ "#tlUndo": {} }));
  h.box.fire("click", evt({ "#tlUndo": {} }));
  assert.equal((h.$("timelineTrack").innerHTML.match(/tl-cut/g) || []).length, 1, "back to the whole video");
  assert.ok(!h.$("timelineTrack").innerHTML.includes("tl-seam"), "one piece has no seam to show");
  assert.equal(h.$("tlUndo").disabled, true);
  h.box.fire("click", evt({ "#tlRedo": {} }));
  assert.equal((h.$("timelineTrack").innerHTML.match(/tl-cut/g) || []).length, 2);

  // A click away from every clip lets go of the choice.
  h.box.fire("click", evt({ ".tl-cut": { dataset: { i: "0" } } }));
  h.box.fire("click", evt({}));
  assert.ok(!h.$("timelineTrack").innerHTML.includes(" sel"));
});

// The cut keys are Premiere's (owner, 2026-11-26): Cmd/Ctrl+K is its Add Edit,
// Q and W its ripple trims of what is before and after the playhead. Cmd/Ctrl+B,
// the key these tools had first, still splits.
test("Q deletes what is left of the playhead and W what is right, as Premiere's ripple trims; Cmd/Ctrl+K splits", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  globalThis.document.body.dataset.screen = "new";
  h.$("timeline").offsetWidth = 1200;
  h.video.currentTime = 4;
  h.api.paintTimeline(4, 10, "clock");

  // In a field a q is a q, and with a modifier it is someone else's key.
  h.log.fireDoc("keydown", key("q", { target: { closest: () => ({}) } }));
  h.log.fireDoc("keydown", key("q", { metaKey: true }));
  assert.deepEqual(getDraft().ranges, [[0, 10]]);

  h.log.fireDoc("keydown", key("q"));
  assert.deepEqual(getDraft().ranges, [[4, 10]]);
  h.video.currentTime = 8;
  h.api.paintTimeline(8, 10, "clock");
  h.log.fireDoc("keydown", key("W"));
  assert.deepEqual(getDraft().ranges, [[4, 8]], "Caps Lock or not");

  h.video.currentTime = 6;
  const pressed = key("k", { ctrlKey: true });
  h.log.fireDoc("keydown", pressed);
  assert.equal(pressed.prevented, true);
  assert.equal((h.$("timelineTrack").innerHTML.match(/class="tl-vclip tl-cut/g) || []).length, 2);
});

test("Cmd/Ctrl+B splits at the playhead too, gated the same as the other cut keys", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  h.video.currentTime = 4;
  globalThis.document.body.dataset.screen = "new";

  // Typing in a field keeps a "b" a "b".
  h.log.fireDoc("keydown", key("b", { metaKey: true, target: { closest: () => ({}) } }));
  assert.deepEqual(getDraft().ranges, [[0, 10]]);
  // Not while the draft timeline is off screen either.
  h.$("timeline").offsetWidth = 0;
  h.log.fireDoc("keydown", key("b", { ctrlKey: true }));
  assert.deepEqual(getDraft().ranges, [[0, 10]]);

  h.$("timeline").offsetWidth = 1200;
  const pressed = key("b", { metaKey: true });
  h.log.fireDoc("keydown", pressed);
  assert.equal(pressed.prevented, true);
  // A split keeps every second (the draft joins the touching pieces back into
  // one range), but the timeline's own list keeps it a split -- same as a
  // press on the Split button (see "split, select, delete..." above).
  assert.deepEqual(getDraft().ranges, [[0, 10]], "Cmd+B splits where the playhead stands");
  const track = h.$("timelineTrack").innerHTML;
  assert.equal((track.match(/class="tl-vclip tl-cut/g) || []).length, 2);
  assert.ok(track.includes('data-i="1"\n      style="left:308.0px'), "the second piece starts at 4s");
});

test("a cut tool that cannot be used says why on its tip, and its name again once it can", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  h.api.paintTimeline(0, 10, "clock");
  assert.equal(h.$("tlSplit").disabled, true);
  for (const id of ["tlSplit", "tlDelLeft"]) {
    assert.equal(h.$(id).dataset.tip, "Move the playhead into the video", id);
  }
  assert.equal(h.$("tlDelete").dataset.tip, "Select a part first");
  assert.equal(h.$("tlUndo").dataset.tip, "Nothing to undo");
  h.video.currentTime = 3.4;
  h.api.paintTimeline(3.4, 10, "clock");
  assert.equal(h.$("tlSplit").disabled, false);
  assert.equal(h.$("tlSplit").dataset.tip, "Split at playhead");
  assert.equal(h.$("tlDelRight").dataset.tip, "Delete right of playhead");
});

test("the cut tools and the zoom buttons carry a fast tooltip, not the slow native one", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  const html = h.box.innerHTML;
  assert.ok(!/\btitle="/.test(html.slice(0, html.indexOf("tl-clock"))), "no slow native tooltip on the toolbar");
  // The tip says what the button does. The keys are listed in Settings, not here (owner, 2026-11-30).
  assert.ok(!html.includes("data-tip-key"));
  assert.ok(html.includes('id="tlUndo" type="button" data-tip="Undo" aria-label="Undo"'));
  assert.ok(html.includes('id="tlSplit" type="button" data-tip="Split at playhead" aria-label="Split at playhead"'));
  assert.ok(html.includes('id="tlDelLeft" type="button" data-tip="Delete left of playhead" aria-label="Delete left of playhead"'));
  assert.ok(html.includes('id="tlDelRight" type="button" data-tip="Delete right of playhead" aria-label="Delete right of playhead"'));
  assert.ok(html.includes('id="tlZoomFit" type="button" data-tip="Fit the whole video" aria-label="Fit the whole video"'));
  assert.ok(html.includes('id="tlZoomOut" type="button" data-tip="Zoom out" aria-label="Zoom out"'));
  assert.ok(html.includes('id="tlZoomIn" type="button" data-tip="Zoom in" aria-label="Zoom in"'));
});

// D73: a Korean input source sends the jamo on the key, not the letter.
test("the cut keys work under a Korean input source, by the key's place", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  globalThis.document.body.dataset.screen = "new";
  h.$("timeline").offsetWidth = 1200;
  const cuts = () => (h.$("timelineTrack").innerHTML.match(/class="tl-vclip tl-cut/g) || []).length;
  h.video.currentTime = 4;
  h.api.paintTimeline(4, 10, "clock");
  const before = cuts();
  h.log.fireDoc("keydown", key("ㅏ", { metaKey: true, code: "KeyK" }));
  assert.equal(cuts(), before + 1, "Cmd+K cuts when the key comes as ㅏ");
  h.log.fireDoc("keydown", key("ㅋ", { metaKey: true, code: "KeyZ" }));
  assert.equal(cuts(), before, "Cmd+Z undoes when the key comes as ㅋ");
  h.log.fireDoc("keydown", key("ㅂ", { code: "KeyQ" }));
  assert.deepEqual(getDraft().ranges, [[4, 10]], "Q drops what is left of the playhead when the key comes as ㅂ");
  // A letter of another alphabet that is not on a letter key stays what it is.
  h.log.fireDoc("keydown", key("ㅈ", { code: "" }));
  assert.deepEqual(getDraft().ranges, [[4, 10]]);
});

test("delete left and right trim the clip under the playhead", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  h.video.currentTime = 2;
  h.box.fire("click", evt({ "#tlDelLeft": {} }));
  assert.deepEqual(getDraft().ranges, [[2, 10]]);
  h.video.currentTime = 8;
  h.box.fire("click", evt({ "#tlDelRight": {} }));
  assert.deepEqual(getDraft().ranges, [[2, 8]]);
  // The playhead is somewhere still kept.
  assert.equal(h.video.currentTime, 8);
  h.video.currentTime = 9.5;
  h.box.fire("click", evt({ "#tlDelRight": {} }));
  assert.deepEqual(getDraft().ranges, [[2, 8]], "past the last clip there is nothing to trim");
});

test("a draft plays its kept parts only, and the clocks count kept time", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  // Cut out 3.4 - 6.8, the mockup's own cut.
  h.video.currentTime = 3.4;
  h.box.fire("click", evt({ "#tlSplit": {} }));
  h.video.currentTime = 6.8;
  h.box.fire("click", evt({ "#tlSplit": {} }));
  h.box.fire("click", evt({ ".tl-cut": { dataset: { i: "1" } } }));
  h.box.fire("click", evt({ "#tlDelete": {} }));
  assert.deepEqual(getDraft().ranges, [[0, 3.4], [6.8, 10]]);

  // The playhead and both clocks: 8.4s of the video is 5.0s kept, of 6.6.
  h.api.paintTimeline(8.4, 10, "00:00:08.4 / 00:00:10.0");
  assert.equal(h.$("timelinePlayhead").style.left, "385.0px");
  assert.equal(h.$("timelineClock").textContent, "00:00:05.0");
  assert.equal(h.$("videoTime").textContent, "00:00:05.0 / 00:00:06.6");

  // Playing into the cut-away part jumps over it...
  h.log.frames.length = 0;
  h.video.currentTime = 3.3;
  h.video.paused = false;
  h.video.fire("play");
  h.video.currentTime = 4;
  h.log.frames.shift()();
  assert.equal(h.video.currentTime, 6.8);
  // ...and the end of the last clip is the end.
  h.video.currentTime = 10;
  h.log.frames.shift()();
  assert.equal(h.video.paused, true);
  // Play again from the end: from the top.
  h.video.fire("play");
  assert.equal(h.video.currentTime, 0);

  // The ruler takes kept time back to the video's own.
  h.box.qs1[".tl-inner"] = { getBoundingClientRect: () => ({ left: 0 }) };
  h.box.fire("pointerdown", evt({ ".tl-ruler": {} }, { clientX: 385 }));
  assert.ok(Math.abs(h.video.currentTime - 8.4) < 1e-9);
});

test("the cut keys work only while the draft is on show and nobody is typing", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  h.video.currentTime = 5;
  h.box.fire("click", evt({ "#tlSplit": {} }));
  h.box.fire("click", evt({ ".tl-cut": { dataset: { i: "0" } } }));
  globalThis.document.body.dataset.screen = "new";

  h.log.fireDoc("keydown", key("Backspace", { target: { closest: () => ({}) } }));
  assert.deepEqual(getDraft().ranges, [[0, 10]], "a Backspace in a text box stays there");
  h.$("timeline").offsetWidth = 0;   // hidden
  h.log.fireDoc("keydown", key("Backspace"));
  assert.deepEqual(getDraft().ranges, [[0, 10]]);
  h.$("timeline").offsetWidth = 1200;
  h.log.fireDoc("keydown", key("Backspace"));
  assert.deepEqual(getDraft().ranges, [[5, 10]]);
});

test("a new video starts a fresh list; the draft's own echo keeps a split a split", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  h.video.currentTime = 5;
  h.box.fire("click", evt({ "#tlSplit": {} }));
  assert.equal((h.$("timelineTrack").innerHTML.match(/tl-cut/g) || []).length, 2);
  setDraft({ ...DRAFT, downloadId: "d2" });
  assert.equal((h.$("timelineTrack").innerHTML.match(/tl-cut/g) || []).length, 1);
  assert.equal(h.$("tlUndo").disabled, true, "and nothing to undo");
  // A finished job takes the strip over; with no job and no draft it is blank.
  h.api.renderTimeline(LINES, 30);
  assert.equal(h.box.classes.has("tl-draftmode"), false);
  clearDraft();
  assert.ok(h.box.innerHTML.includes("Voice length"), "the job keeps its strip");
  h.api.renderTimeline([], 0);
  assert.equal(h.box.innerHTML, "");
});

// -- the Erase tab ------------------------------------------------------------

const AREA = { strip: "draft", locked: false, lane: { text: "Erase · 00:10", cls: "", pct: 0 } };

test("the Erase tab draws the whole video as one strip, edge to edge, and frames the part to erase", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  globalThis.document.body.dataset.screen = "erase";
  h.api.showErase(AREA);
  const html = h.box.innerHTML;
  assert.equal(h.box.classes.has("tl-draftmode"), true);
  for (const id of ["tlUndo", "tlRedo", "tlSplit", "tlDelLeft", "tlDelRight", "tlDelete", "tlZoomFit", "tlZoomIn"]) {
    assert.ok(html.includes(`id="${id}"`), `${id} is on the Erase tab too`);
  }
  assert.ok(html.includes("<span>Video</span>") && html.includes("<span>Erase</span>"));
  assert.ok(!html.includes("<span>Audio</span>"), "an erase works on the picture, so the lane is the picture");
  // No zoom to press here: 10s fill the 850px there are, with no tail, less the 2px seam.
  const track = () => h.$("timelineTrack").innerHTML;
  assert.match(track(), /<div class="tl-inner" style="width:850px">/);
  assert.match(track(), /<div class="tl-lane tl-lane-erase"><div class="et-seg"\n      style="left:0.0px;width:848.0px;--pct:0%"><i class="et-hdl l"><\/i>Erase · 00:10<i class="et-hdl r"><\/i><\/div><\/div>/);
  assert.ok(track().includes('id="timelinePlayhead"'));

  // Cut here: the draft is told, as on the Dubbing tab, and Space still plays.
  h.video.currentTime = 4;
  h.api.paintTimeline(4, 10, "clock");
  assert.equal(h.$("tlDelLeft").disabled, false);
  h.box.fire("click", evt({ "#tlDelLeft": {} }));
  assert.deepEqual(getDraft().ranges, [[4, 10]]);
  // The strip is still the whole video, one clip; the block frames 4s to 10s of it.
  assert.equal((track().match(/tl-vclip/g) || []).length, 1);
  assert.ok(track().includes('style="left:0.0px;width:848.0px"'));
  assert.ok(track().includes('style="left:340.0px;width:508.0px;--pct:0%"'));
  h.log.fireDoc("keydown", key(" "));
  assert.equal(h.log.toggled, 1);
  h.log.fireDoc("keydown", key("z", { metaKey: true }));
  assert.deepEqual(getDraft().ranges, [[0, 10]]);
  // One stretch only (owner, 2026-11-27): nothing splits it here, not the tool, not its key.
  h.box.fire("click", evt({ "#tlSplit": {} }));
  h.log.fireDoc("keydown", key("k", { metaKey: true }));
  assert.deepEqual(getDraft().ranges, [[0, 10]]);

  // The lane's words change as the erase counts up: the track alone is redrawn.
  h.$("tlUndo").marker = "kept";
  h.api.showErase({ ...AREA, lane: { text: "Erase · 00:06", cls: "", pct: 0 } });
  assert.ok(track().includes(">Erase · 00:06<"));
  assert.equal(h.$("tlUndo").marker, "kept", "the head is not rebuilt for a lane's words");
});

test("while an erase runs the cuts are locked, but the playhead and playback are not", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  globalThis.document.body.dataset.screen = "erase";
  h.video.currentTime = 5;
  h.box.fire("click", evt({ "#tlSplit": {} }));
  h.box.fire("click", evt({ ".tl-cut": { dataset: { i: "0" } } }));
  const job = { media: { kind: "job", id: "E1", name: "street-food" }, duration: 10 };
  h.api.showErase({ strip: job, locked: true, lane: { text: "Erasing 35%", cls: "now", pct: 35 } });
  h.api.paintTimeline(5, 10, "clock");
  for (const id of ["tlUndo", "tlRedo", "tlSplit", "tlDelLeft", "tlDelRight", "tlDelete"]) {
    assert.equal(h.$(id).disabled, true, `${id} is locked`);
  }
  // The strip is the job's own video: one clip, its own film strip.
  const track = h.$("timelineTrack").innerHTML;
  assert.equal((track.match(/tl-cut/g) || []).length, 1);
  assert.ok(track.includes('class="et-seg now"') && track.includes("--pct:35%") && track.includes(">Erasing 35%<"));
  // Nothing cuts: not a tool, not Delete, not Cmd+Z.
  h.box.fire("click", evt({ "#tlDelRight": {} }));
  h.log.fireDoc("keydown", key("Delete"));
  h.log.fireDoc("keydown", key("z", { metaKey: true }));
  assert.deepEqual(getDraft().ranges, [[0, 10]]);
  // The playhead: a press on the ruler still goes there, and Space still plays.
  h.box.qs1[".tl-inner"] = { getBoundingClientRect: () => ({ left: 0 }) };
  h.box.fire("pointerdown", evt({ ".tl-ruler": {} }, { clientX: 170 }));   // 10s across 850px
  assert.ok(Math.abs(h.video.currentTime - 2) < 1e-9);
  h.log.fireDoc("keydown", key(" "));
  assert.equal(h.log.toggled, 1);
});

test("the empty row says what a drop on it takes: videos or audio for a dubbing, videos alone on the Erase tab", (t) => {
  clearDraft();
  const h = harness();
  t.after(h.log.restore);
  h.api.attach();
  h.api.showDraft();
  const row = () => /<div class="tl-empty" id="tlDrop">.*?<span>(.*?)<\/span><\/div>/.exec(h.$("timelineTrack").innerHTML)[1];
  assert.equal(row(), "Drop videos or audio here");
  h.api.showErase({ strip: null, lane: null, locked: true });
  assert.equal(row(), "Drop videos here");
  h.api.showErase(null);
  assert.equal(row(), "Drop videos or audio here");
});

test("an erase job's strip is its own video, and giving the strip back restores what was there", async (t) => {
  clearDraft();
  const h = harness();
  t.after(h.log.restore);
  h.api.attach();
  h.$("timeline").offsetWidth = 1200;
  h.api.renderTimeline(LINES, 30);
  globalThis.document.body.dataset.screen = "erase";
  // Nothing to erase yet: the frame an empty draft has, with the row that
  // asks for a video -- even with a draft left behind from before.
  setDraft(DRAFT);
  h.api.showErase({ strip: null, lane: null, locked: true });
  assert.ok(h.box.classes.has("tl-draftmode"));
  // Erase subtitles works on the picture: its row asks for videos alone.
  assert.ok(h.$("timelineTrack").innerHTML.includes('<span>Drop videos here</span>'));
  assert.ok(!h.$("timelineTrack").innerHTML.includes("tl-vclip"));
  clearDraft();
  // A finished dub's lines arriving meanwhile wait for the strip to come back.
  h.api.renderTimeline(LINES, 30);
  assert.ok(!h.box.innerHTML.includes("Voice length"));
  h.api.showErase({ strip: { media: { kind: "job", id: "E1", name: "x" }, duration: 8 },
                    locked: true, lane: { text: "Erased", cls: "ok", pct: 0 } });
  await settle();
  assert.ok(h.log.fetched.includes("/api/media/job/E1/filmstrip"));
  assert.ok(!h.$("timelineTrack").innerHTML.includes("et-hdl"), "a finished erase has no ends to drag");
  assert.ok(!h.$("timelineTrack").innerHTML.includes("Drop videos"));
  // Its time is the strip's own: 3s of the video is 3s along, 8s filling the 600px there are.
  h.api.paintTimeline(3, 8, "clock");
  assert.equal(h.$("timelinePlayhead").style.left, "225.0px");
  // Leaving the tab: the finished job's lanes, as they were.
  h.api.showErase(null);
  assert.ok(h.box.innerHTML.includes("Voice length"));
  assert.equal(h.box.classes.has("tl-draftmode"), false);
});

test("a press on a lane moves the playhead there before dubbing, and the click still picks the clip", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  h.box.qs1[".tl-inner"] = { getBoundingClientRect: () => ({ left: 0 }) };
  const press = evt({ ".tl-lanes": {}, ".tl-cut": { dataset: { i: "0" } } }, { clientX: 385 });
  h.box.fire("pointerdown", press);
  assert.ok(Math.abs(h.video.currentTime - 5) < 1e-9);
  assert.equal(press.prevented, undefined, "the click that follows is not stopped");
  assert.equal(h.log.painted, 1);
  // A tool pressed with the mouse does not keep the focus the space bar needs.
  const down = evt({ ".tl-head button, .tl-spd button": {} });
  h.box.fire("mousedown", down);
  assert.equal(down.prevented, true);
});

test("the cut tools end at Delete: saving is the top bar's Export", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.attach();
  h.$("timeline").offsetWidth = 1200;
  setDraft(DRAFT);
  h.api.showDraft();
  assert.match(h.box.innerHTML, /id="tlDelete"/);
  assert.doesNotMatch(h.box.innerHTML, /Save clip|tlSaveClip/);
});

// -- the grips that size the panes ----------------------------------------

/** A page whose panes have been measured, with sizes remembered from before. */
function laidOut(stored) {
  const h = harness({ stored });
  h.$("timeline").offsetHeight = 150;
  h.$("historySidebar").offsetWidth = 260;
  h.$("videoPane").offsetWidth = 400;
  h.$("doneMain").offsetHeight = 800;
  h.$("doneMain").offsetWidth = 1000;
  h.$("agentStrip").offsetWidth = 400;
  return h;
}

test("remembered pane sizes come back, clamped to the window as it stands now", (t) => {
  const h = laidOut({
    "persodub.layout.timelineHeight": "300",
    "persodub.layout.sidebarW": "999",     // saved on a much wider window
    "persodub.layout.videoWidth2": "400",
    "persodub.layout.agentWidth": "400",
  });
  t.after(h.log.restore);

  h.api.attach();

  assert.equal(h.$("timeline").style.height, "300px");
  assert.equal(h.$("historySidebar").style["--sidebar-w"], "480px",
    "480px of project names is as much as anyone wants");
  // Flex bases, not widths: the panels share the row by flex (mockup
  // 2026-09-29), and a width under a share is ignored. The video's is
  // written on the row, for whichever center panel is up.
  assert.equal(h.$("doneMain").style["--video-flex"], "0 0 400px");
  assert.equal(h.$("agentStrip").style.flex, "0 0 400px");
  assert.equal(h.log.clipped, 1, "the names are re-measured for their new column");

  // Nothing saved: the stylesheet's own size stands.
  const fresh = laidOut({});
  t.after(fresh.log.restore);
  fresh.api.fitLayout();
  assert.equal(fresh.$("timeline").style.height, undefined);
});

test("a grip drag sizes the pane below the line, and remembers what ended up on screen", (t) => {
  const h = laidOut({});
  t.after(h.log.restore);
  const grip = h.$("gripTimeline");

  // Pull the line up 50px and the pane below it grows by 50.
  grip.fire("pointerdown", evt({}, { clientY: 500 }));
  assert.equal(grip.classes.has("dragging"), true);
  grip.fire("pointermove", { clientY: 450 });
  assert.equal(h.$("timeline").style.height, "200px");

  // And never taller than 40% of the window, or than what the panes above it
  // can spare -- whichever is less.
  grip.fire("pointermove", { clientY: 100 });
  assert.equal(h.$("timeline").style.height, "360px", "40% of a 900px window");

  // What is remembered is measured off the box itself at the end, once, not
  // what the pointer asked for on the way.
  h.$("timeline").offsetHeight = 355;
  grip.fire("pointerup", {});
  assert.equal(h.log.stored.get("persodub.layout.timelineHeight"), "355");
  assert.equal(grip.classes.has("dragging"), false);

  // A press that never moved changes nothing and remembers nothing.
  const still = laidOut({});
  t.after(still.log.restore);
  still.$("gripPanes").fire("pointerdown", evt({}, { clientX: 500 }));
  still.$("gripPanes").fire("pointermove", { clientX: 500 });
  still.$("gripPanes").fire("pointerup", {});
  assert.equal(still.log.stored.has("persodub.layout.videoWidth2"), false);
});

// The owner's complaint (2026-09-30): the Erase tab came up with panels of
// its own widths. The center panel is one of three elements, and the width is
// one number for all of them.
test("the Erase tab's and the running video's grips size the same one width", (t) => {
  for (const [grip, pane] of [["gripPanesErase", "erasePane"], ["gripPanesRun", "runPane"]]) {
    const h = laidOut({});
    t.after(h.log.restore);
    // Only that panel is up: the finished video's has no width.
    h.$("videoPane").offsetWidth = 0;
    h.$(pane).offsetWidth = 500;
    h.$(grip).fire("pointerdown", evt({}, { clientX: 900 }));
    h.$(grip).fire("pointermove", { clientX: 880 });
    assert.equal(h.$("doneMain").style["--video-flex"], "0 0 520px", `${grip} starts from its own panel's width`);
    h.$(pane).offsetWidth = 520;
    h.$(grip).fire("pointerup", {});
    assert.equal(h.log.stored.get("persodub.layout.videoWidth2"), "520", "and is remembered under the one key");
    for (const id of ["videoPane", "runPane", "erasePane"]) {
      assert.equal(h.$(id).style.flex, undefined, `${id} carries no width of its own`);
    }
  }
});

test("the grip left of its pane counts the drag the other way round", (t) => {
  const h = laidOut({});
  t.after(h.log.restore);

  // The projects list is left of its handle, so pulling the line right grows it.
  h.$("gripSidebar").fire("pointerdown", evt({}, { clientX: 300 }));
  h.$("gripSidebar").fire("pointermove", { clientX: 340 });
  assert.equal(h.$("historySidebar").style["--sidebar-w"], "300px");

  // Layout G: the video pane is RIGHT of its handle, so pulling that line left
  // grows it -- the video keeps at least 320px of the row, the panel 380.
  h.$("gripPanes").fire("pointerdown", evt({}, { clientX: 900 }));
  h.$("gripPanes").fire("pointermove", { clientX: 870 });
  assert.equal(h.$("doneMain").style["--video-flex"], "0 0 430px");
  h.$("gripPanes").fire("pointermove", { clientX: 100 });
  assert.equal(h.$("doneMain").style["--video-flex"], "0 0 613px", "380px left of a 1000px row, less the gap");
  h.$("gripPanes").fire("pointerup", {});

  // Stacked, a basis would be the video's height: nothing is written.
  const stacked = laidOut({ "persodub.layout.videoWidth2": "400" });
  t.after(stacked.log.restore);
  stacked.$("doneMain").classes.add("stacked");
  stacked.api.fitLayout();
  assert.equal(stacked.$("videoPane").style.flex, undefined);
});

test("a window that changed size refits once a frame, and a track that changed width is redrawn", (t) => {
  const h = laidOut({ "persodub.layout.timelineHeight": "300" });
  t.after(h.log.restore);
  h.api.attach();
  assert.equal(h.log.observed, "timeline", "the strip itself is what is watched");

  h.$("timeline").style.height = "";
  h.log.fireWin("resize");
  h.log.fireWin("resize");
  h.log.fireWin("resize");
  assert.equal(h.log.frames.length, 1, "three events, one pass");
  h.log.frames.pop()();
  assert.equal(h.$("timeline").style.height, "300px");
  // The next resize gets its own frame again.
  h.log.fireWin("resize");
  assert.equal(h.log.frames.length, 1);

  // The observer only redraws when the width it measures has actually changed.
  h.api.renderTimeline(LINES, 30);
  const drawn = h.$("timelineTrack").innerHTML;
  h.log.observer();
  assert.equal(h.$("timelineTrack").innerHTML, drawn);
  h.$("timelineTrack").clientWidth = 3000;
  h.log.observer();
  assert.match(h.$("timelineTrack").innerHTML, /class="tl-inner" style="width:3000px"/);
});

// -- each project starts on its own view ---------------------------------------

test("a zoom left on one project is not the next project's", (t) => {
  const h = harness();
  t.after(h.log.restore);
  const zoom = () => h.$("tlZoomLevel").getAttribute("aria-valuetext");
  h.api.renderTimeline(LINES, 30);
  h.box.fire("click", evt({ "#tlZoomIn": {} }));
  h.box.fire("click", evt({ "#tlZoomIn": {} }));
  assert.notEqual(zoom(), "×1");

  // The page opens another job.
  h.api.resetView();
  h.api.renderTimeline(LINES, 30);
  assert.equal(zoom(), "×1");
  assert.equal(h.$("timelineTrack").scrollLeft, 0);
});

test("a new draft's video starts at zoom 1; a cut on the same video keeps the zoom", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  const zoom = () => h.$("tlZoomLevel").getAttribute("aria-valuetext");
  h.box.fire("click", evt({ "#tlZoomIn": {} }));
  assert.equal(zoom(), "×1.5");
  h.video.currentTime = 5;
  h.box.fire("click", evt({ "#tlSplit": {} }));
  assert.equal(zoom(), "×1.5", "the same video, still being cut");

  setDraft({ ...DRAFT, downloadId: "d2" });
  assert.equal(zoom(), "×1");
});

// A video with the user's own subtitles (kind "captions") has no voices: the
// strip is the video and the captions, with no voice lanes and no legend.
test("a video with its own subtitles shows the sound and captions lanes only, and no voice legend", (t) => {
  const h = harness({ own: true });
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  const html = h.box.innerHTML + h.$("timelineTrack").innerHTML;
  for (const gone of ["tl-sw-voice", "Voice length", "Much shorter", "<span>Original</span>", "<span>Translated</span>",
                      "tl-lane-org", "tl-lane-dub", "tl-voice", "tl-org"]) {
    assert.ok(!html.includes(gone), gone);
  }
  assert.ok(html.includes("<span>Audio</span>") && html.includes("<span>Captions</span>"));
  assert.equal((html.match(/class="tl-cap"/g) || []).length, 3, "the three lines on the captions lane");
  assert.ok(html.includes('id="timelineClock"') && html.includes('id="tlSubEye"'));
  // A dubbing's strip is as it was.
  const d = harness();
  t.after(d.log.restore);
  d.api.renderTimeline(LINES, 30);
  const dub = d.box.innerHTML + d.$("timelineTrack").innerHTML;
  for (const kept of ["Voice length", "<span>Audio</span>", "<span>Speaker 1</span>", "tl-lane-spk", "tl-voice"]) {
    assert.ok(dub.includes(kept), kept);
  }
});

// Handed no length (a player that has not read its video's yet), the strip
// keeps the one it has.
test("a moment with no length handed in keeps the strip's own length", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 300);
  h.api.paintTimeline(12, 0, "00:00:12.0 / 00:01:00.0");
  assert.ok(h.$("timelineTrack").innerHTML.includes('style="width:23180px"'), "still 5 minutes at 77px a second");
  assert.equal(h.$("timelineClock").textContent, "00:00:12.0");
});

// Owner, 2026-11-25: the dubbing's strip shows the sound as Erase subtitles'
// does. Bars a value wide read as a wave only from far off (Erase shows the
// whole video); zoomed in to the lines they were blocks. One outline reads as
// a wave at any zoom.
// Owner, 2026-11-27: the wave stands on a middle line, the same above as below,
// as the dubbing tool beside ours draws it (shape only, colours ours), and
// silence is a thin line through the middle.
test("the sound is one filled outline about its middle line, a point a value", () => {
  const wave = { rate: 2, peaks: [0.5, 1, 0.01, 0.2] };
  assert.equal(waveSvg(wave, 0, 2),
    '<svg viewBox="0 0 4 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 50L0.5 25.0L1.5 0.0L2.5 49.0L3.5 40.0L4 50L3.5 60.0L2.5 51.0L1.5 100.0L0.5 75.0z"/></svg>');
  // A piece of it: only its own values, from its own start.
  assert.equal(waveSvg(wave, 0.5, 1),
    '<svg viewBox="0 0 1 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 50L0.5 0.0L1 50L0.5 100.0z"/></svg>');
  assert.equal(waveSvg(null, 0, 1), "");
  assert.equal(waveSvg(wave, 5, 6), "");
  // Drawn into fewer pixels than it has values: the loudest of each group, a
  // point a pixel at most.
  assert.equal(waveSvg(wave, 0, 2, 2),
    '<svg viewBox="0 0 2 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 50L0.5 0.0L1.5 40.0L2 50L1.5 60.0L0.5 100.0z"/></svg>');
  assert.equal(waveSvg(wave, 0, 2, 4000), waveSvg(wave, 0, 2), "more room than values: every value");
});

// Zoomed in, Premiere's wave shows more of the sound; this one was the same
// 25 values a second pulled wide (owner, 2026-11-26). The server answers 200
// a second now, and the strip draws as many as there are pixels for -- of the
// part on show and a screen either side, so five minutes zoomed all the way
// in is still a few thousand points, and a scroll draws the next part.
test("the wave is drawn finer the closer the zoom, and only where the strip is looked at", async (t) => {
  const long = { rate: 200, duration: 300, peaks: Array.from({ length: 60000 }, (_, i) => (i % 7) / 6) };
  const h = harness({ media: { kind: "dubbed", id: "j1", name: "a.mp4" }, fetchJson: async () => long });
  t.after(h.log.restore);
  h.api.renderTimeline(SPOKEN, 300);
  await settle();
  const wave = () => h.$("timelineTrack").innerHTML.match(/<i data-wave="0" style="([^"]*)"><svg viewBox="0 0 (\d+) 100"/).slice(1);
  // 77px a second: three screens of 600 are 23.4s, 4676 values, two to a pixel.
  assert.deepEqual(wave(), ["left:0.0px;width:1800.0px", "2338"]);
  // All the way in, 616px a second: the same 1800px are 2.9s, and every one of their 585 values.
  for (let i = 0; i < 6; i++) h.box.fire("click", evt({ "#tlZoomIn": {} }));
  assert.deepEqual(wave(), ["left:0.0px;width:1800.0px", "585"]);

  // Scrolled eleven screens on: the part there, drawn into the wave that is on the page.
  const track = h.$("timelineTrack");
  const el = makeEl("wave");
  el.dataset.wave = "0";
  track.qs["i[data-wave]"] = [el];
  track.scrollLeft = 6700;
  h.box.fire("scroll", { target: track });
  h.log.frames.splice(0).forEach((fn) => fn());
  assert.equal(el.style.left, "6000.0px");
  assert.equal(el.style.width, "1800.0px");
  assert.match(el.innerHTML, /^<svg viewBox="0 0 585 100"/);
  // A scroll inside the same screen draws nothing again.
  el.innerHTML = "kept";
  track.scrollLeft = 6900;
  h.box.fire("scroll", { target: track });
  h.log.frames.splice(0).forEach((fn) => fn());
  assert.equal(el.innerHTML, "kept");
});

// What other subtitle erasers show under the video is its frames (HitPaw's
// strip, read 2026-11-26): an erase works on the picture, and the frames are
// how the scene with the subtitles is found. The Dubbing tab keeps the sound
// (owner, 2026-11-24).
test("on the Erase tab the clips are the video's frames; before a dub they stay its sound", async (t) => {
  const h = drafting();
  t.after(h.log.restore);
  await settle();
  assert.ok(h.$("timelineTrack").innerHTML.includes("tl-wave") && !h.$("timelineTrack").innerHTML.includes("tl-film"));
  globalThis.document.body.dataset.screen = "erase";
  h.api.showErase(AREA);
  await settle();
  const track = h.$("timelineTrack").innerHTML;
  assert.ok(h.log.fetched.includes("/api/media/download/d1/filmstrip"));
  // Twelve frames in the strip, each drawn whole at the lane's height: 320 x 180 at 44 tall is 78.2 wide,
  // one thin line of scenes as HitPaw's is (owner, 2026-11-27).
  assert.match(track, /<div class="tl-film" data-film="0" style="--strip:url\('\/api\/media\/download\/d1\/filmstrip'\);--strip-w:938\.7px"><i style="left:0\.0px;width:78\.2px;background-position:-0\.0px 0"><\/i><i style="left:78\.2px;width:78\.2px;background-position:-78\.2px 0"><\/i>/);
  assert.ok(track.includes('<div class="tl-lane tl-lane-video tl-lane-film">'));
  assert.ok(h.box.innerHTML.includes('<div class="tl-name tl-name-video tl-name-film">'));
  assert.ok(!track.includes("tl-wave"));
});

// Owner, 2026-11-27: "let me stretch it too; fixed is awkward".
test("the line over Erase subtitles' strip drags the strip taller, its film with it, remembered apart from the timeline", async (t) => {
  const h = drafting();
  t.after(h.log.restore);
  await settle();
  globalThis.document.body.dataset.screen = "erase";
  t.after(() => { delete globalThis.document.body.dataset.screen; });
  h.api.showErase(AREA);
  await settle();
  h.$("timeline").offsetHeight = 72;
  const grip = h.$("gripTimeline");
  grip.fire("pointerdown", evt({}, { clientY: 500 }));
  grip.fire("pointermove", { clientY: 452 });
  assert.equal(h.$("timeline").style["--erase-h"], "120px");
  assert.equal(h.$("timeline").style["--film-h"], "92px");
  assert.equal(h.$("timeline").style.height, undefined, "the timeline's own height is not this line's here");
  // 320 x 180 frames at 92 tall are 163.6 wide.
  assert.ok(h.$("timelineTrack").innerHTML.includes("width:163.6px"));
  // Never thinner than it starts.
  grip.fire("pointermove", { clientY: 900 });
  assert.equal(h.$("timeline").style["--erase-h"], "72px");
  grip.fire("pointermove", { clientY: 452 });
  h.$("timeline").offsetHeight = 120;
  grip.fire("pointerup", {});
  assert.equal(h.log.stored.get("persodub.layout.eraseStripHeight"), "120");
  assert.equal(h.log.stored.has("persodub.layout.timelineHeight"), false);
});

/** Press one end of the Erase lane's block. */
function grabEraseEnd(h, side, clientX = 100) {
  const seg = makeEl("seg");
  const hdl = makeHandle(side);
  hdl.closest = () => seg;
  const e = evt({ ".et-hdl": hdl, ".tl-lanes": {} }, { clientX });
  h.box.fire("pointerdown", e);
  return { seg, hdl, tip: seg.children[0], e };
}

// HitPaw and VMEG set when the erase works by the ends of a bar (read
// 2026-11-26). The strip is the whole video and the bar frames the part to
// erase: an end pulled in cuts, pulled back out gives back, as far as the video goes.
test("the Erase lane's ends are dragged to say where the erase starts and stops", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  globalThis.document.body.dataset.screen = "erase";
  h.api.showErase(AREA);
  h.video.currentTime = 0;

  let g = grabEraseEnd(h, "l");
  assert.equal(h.video.currentTime, 0, "a press on an end is not a jump of the playhead");
  g.hdl.fire("pointermove", { clientX: 270 });        // two seconds in, at 85px a second
  assert.equal(g.tip.textContent, "2.0s – 10.0s");
  assert.equal(g.seg.style.left, "170.0px");
  assert.equal(g.seg.style.width, "678.0px");
  g.hdl.fire("pointerup", {});
  assert.deepEqual(getDraft().ranges, [[2, 10]]);
  assert.equal(g.tip.removed, true);

  // Back out again by one second: what was cut comes back.
  g = grabEraseEnd(h, "l");
  g.hdl.fire("pointermove", { clientX: 15 });
  assert.equal(g.tip.textContent, "1.0s – 10.0s");
  assert.equal(g.seg.style.left, "85.0px", "the frame's own left edge moves back out over the strip");
  g.hdl.fire("pointerup", {});
  assert.deepEqual(getDraft().ranges, [[1, 10]]);

  // The right end, and never past the video's own end or its other end.
  g = grabEraseEnd(h, "r");
  g.hdl.fire("pointermove", { clientX: 100 - 255 });
  g.hdl.fire("pointerup", {});
  assert.deepEqual(getDraft().ranges, [[1, 7]]);
  g = grabEraseEnd(h, "r");
  g.hdl.fire("pointermove", { clientX: 5000 });
  g.hdl.fire("pointerup", {});
  assert.deepEqual(getDraft().ranges, [[1, 10]]);
  g = grabEraseEnd(h, "l");
  g.hdl.fire("pointermove", { clientX: 5000 });
  g.hdl.fire("pointerup", {});
  assert.deepEqual(getDraft().ranges, [[9.8, 10]]);

  // One step of history each, like any cut.
  h.log.fireDoc("keydown", key("z", { metaKey: true }));
  assert.deepEqual(getDraft().ranges, [[1, 10]]);

  // A press that goes nowhere changes nothing.
  g = grabEraseEnd(h, "r");
  g.hdl.fire("pointerup", {});
  assert.deepEqual(getDraft().ranges, [[1, 10]]);

  // While an erase runs there are no ends to drag.
  h.api.showErase({ strip: { media: { kind: "job", id: "E1", name: "x" }, duration: 10 }, locked: true,
                    lane: { text: "Erasing 35%", cls: "now", pct: 35 } });
  assert.ok(!h.$("timelineTrack").innerHTML.includes("et-hdl"));
});

// An end pulled out to the video's end is the video's end, not its length to a tenth: otherwise a video that is
// 10.016 s long came back as 10.0 s, "cut" a hair, and the erase card stopped saying "Whole video" (checklist E25).
test("the Erase lane's ends dragged back out to the video's ends give the whole video again", (t) => {
  const h = drafting();
  t.after(h.log.restore);
  setDraft({ ...DRAFT, duration: 10.016 });
  globalThis.document.body.dataset.screen = "erase";
  h.api.showErase(AREA);
  let g = grabEraseEnd(h, "r");
  g.hdl.fire("pointermove", { clientX: 100 - 255 });
  g.hdl.fire("pointerup", {});
  assert.deepEqual(getDraft().ranges, [[0, 7]]);
  g = grabEraseEnd(h, "r");
  g.hdl.fire("pointermove", { clientX: 5000 });
  g.hdl.fire("pointerup", {});
  assert.deepEqual(getDraft().ranges, [[0, 10.016]]);
});

// Kapwing, Subtitle Edit and Aegisub move a subtitle by its block (read
// 2026-11-26). On a video with the person's own subtitles the whole block is
// dragged to another time, its length kept; a dub's subtitles stay with their
// voices and keep only their ends.
test("a burn-in project's subtitle block is dragged whole to another time", (t) => {
  const h = harness({ own: true });
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  const press = (clientX = 100) => {
    const blk = makeEl("cap");
    blk.dataset.idx = "1";                               // line 2, 2s – 4s
    h.box.fire("pointerdown", evt({ ".tl-cap": blk }, { clientX }));
    return blk;
  };
  let blk = press();
  blk.fire("pointermove", { clientX: 102 });
  assert.equal(blk.classes.has("trimming"), false, "two pixels is a press, not a drag");
  blk.fire("pointermove", { clientX: 177 });           // one second later
  assert.equal(blk.classes.has("trimming"), true);
  assert.equal(blk.style.left, "231.0px");
  assert.equal(blk.children[0].textContent, "3.0s – 5.0s");
  blk.fire("pointerup", {});
  assert.deepEqual(h.subStyle.cues, { 2: { start: 3, end: 5 } });
  assert.equal(h.log.saved, 1);
  assert.equal(h.log.updated, 1);
  assert.equal(blk.classes.has("trimming"), false);

  // Never before the video starts or past its end, and the length stays.
  blk = press();
  blk.fire("pointermove", { clientX: -5000 });
  blk.fire("pointerup", {});
  assert.deepEqual(h.subStyle.cues[2], { start: 0, end: 2 });
  blk = press();
  blk.fire("pointermove", { clientX: 9000 });
  blk.fire("pointerup", {});
  assert.deepEqual(h.subStyle.cues[2], { start: 28, end: 30 });

  // A press alone saves nothing.
  blk = press();
  blk.fire("pointerup", {});
  assert.equal(h.log.saved, 3);
});

test("a dub's subtitle block is not dragged whole: its subtitles stay with their voices", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  const blk = makeEl("cap");
  blk.dataset.idx = "1";
  h.box.fire("pointerdown", evt({ ".tl-cap": blk }, { clientX: 100 }));
  assert.equal(blk.listeners.pointermove, undefined);
  assert.deepEqual(h.subStyle.cues, {});
});

test("a voice made from text is dragged to its second on the timeline, and the click that ends the drag plays nothing", (t) => {
  const moved = [];
  const h = harness({ moveLine: (line, start) => moved.push([line, start]) });
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 30);
  assert.equal(h.box.classes.has("tl-moves"), true);
  const pps = 77;   // this harness's scale: 30 s at the usual zoom, as the subtitle's drag above
  const press = (clientX = 100) => {
    const blk = makeEl("blk");
    blk.dataset.start = "2"; blk.dataset.end = "4";        // line 2
    blk.parentElement = makeEl("lane");
    h.box.fire("pointerdown", evt({ ".tl-voice": blk }, { clientX }));
    return blk;
  };
  let blk = press();
  blk.fire("pointermove", { clientX: 102 });
  blk.fire("pointerup", {});
  assert.deepEqual(moved, [], "two pixels is a press, not a drag");
  h.box.fire("click", evt({ ".tl-blk": blk }));
  assert.equal(h.log.shown.length, 1, "and a press still plays the line");

  blk = press();
  blk.fire("pointermove", { clientX: 100 + pps });       // one second later
  assert.equal(blk.classes.has("trimming"), true);
  assert.equal(blk.style.left, (3 * pps).toFixed(1) + "px");
  blk.fire("pointerup", {});
  assert.deepEqual(moved, [[2, { start: 3 }]]);
  assert.equal(blk.classes.has("applying") && !blk.classes.has("trimming"), true, "greyed until the video is written again");
  assert.equal(blk.dataset.press, "timeline_voice_move", "the click that ends the drag is recorded as the drag, once");
  blk.fire("click", {});
  assert.equal(blk.dataset.press, "timeline_line", "and a press after it is the line's");
  h.box.fire("click", evt({ ".tl-blk": blk }));
  assert.equal(h.log.shown.length, 1, "the click that ends a drag is not a press");

  // Never before the video starts, nor past its end.
  blk = press();
  blk.fire("pointermove", { clientX: -9000 });
  blk.fire("pointerup", {});
  blk = press();
  blk.fire("pointermove", { clientX: 90000 });
  blk.fire("pointerup", {});
  assert.deepEqual(moved.slice(1), [[2, { start: 0 }], [2, { start: 29.9 }]]);

  // By its right edge the block is made longer or shorter, its start where it was: line 2's take
  // is 3 s, so it is heard for no less than 1.5 s (twice as fast) and no more than 6 s (half).
  moved.length = 0;
  const edge = (to) => {
    const b = makeEl("blk");
    b.dataset.start = "2"; b.dataset.end = "4";
    b.parentElement = makeEl("lane");
    b.rect = { left: 2 * pps, right: 5 * pps };
    h.box.fire("pointerdown", evt({ ".tl-voice": b }, { clientX: 5 * pps - 2 }));   // two pixels inside its right edge
    b.fire("pointermove", { clientX: 5 * pps - 2 + to * pps });
    return b;
  };
  blk = edge(1);
  assert.equal(blk.style.width, (4 * pps).toFixed(1) + "px");
  assert.equal(blk.style.left, undefined, "its start stays");
  blk.fire("pointerup", {});
  blk = edge(-9); blk.fire("pointerup", {});
  blk = edge(9); blk.fire("pointerup", {});
  blk = edge(0.05); blk.fire("pointerup", {});   // back at its own pace: nothing to keep
  assert.deepEqual(moved, [[2, { seconds: 4 }], [2, { seconds: 1.5 }], [2, { seconds: 6 }]]);

  // A block too narrow to have a middle (one past the video's end is 8 px) is moved by its edge too.
  moved.length = 0;
  const thin = makeEl("blk");
  thin.dataset.start = "2"; thin.dataset.end = "4"; thin.parentElement = makeEl("lane");
  thin.rect = { left: 100, right: 108 };
  h.box.fire("pointerdown", evt({ ".tl-voice": thin }, { clientX: 106 }));
  thin.fire("pointermove", { clientX: 106 - pps });
  thin.fire("pointerup", {});
  assert.deepEqual(moved, [[2, { start: 1 }]]);
  // One just wide enough to be paced is still moved by its middle: its pace is the last third (12 px wide and
  // taken by its middle, a block past the video's end changed pace and stayed where it was; checklist K30, 2026-12-19).
  moved.length = 0;
  const narrow = (x) => {
    const b = makeEl("blk");
    b.dataset.start = "2"; b.dataset.end = "4"; b.parentElement = makeEl("lane");
    b.rect = { left: 100, right: 112 };
    h.box.fire("pointerdown", evt({ ".tl-voice": b }, { clientX: x }));
    b.fire("pointermove", { clientX: x - pps });
    b.fire("pointerup", {});
  };
  narrow(106);
  narrow(110);
  assert.deepEqual(moved, [[2, { start: 1 }], [2, { seconds: 2 }]]);
  // One at a time: no drag begins while the block before is still being written.
  h.box.qs1[".tl-voice.applying"] = thin;
  const second = makeEl("blk");
  h.box.fire("pointerdown", evt({ ".tl-voice": second }, { clientX: 100 }));
  assert.equal(second.captured.length, 0);

  // Any other job's blocks stay where they are.
  const still = harness();
  t.after(still.log.restore);
  still.api.renderTimeline(LINES, 30);
  assert.equal(still.box.classes.has("tl-moves"), false);
  const fixed = makeEl("blk");
  still.box.fire("pointerdown", evt({ ".tl-voice": fixed }, { clientX: 100 }));
  assert.equal(fixed.captured.length, 0);
});

// -- what every strip without a brought-in video draws, pinned -----------------
// A video brought into an audio project adds lanes to the same closure that
// draws a finished video job, a plain audio job, a draft and the Erase strip.
// Those four are pinned whole -- the head, the names, the track, the playhead
// and the tools' states -- so the brought-in video's lanes change none of
// them (timeline.pins.json). WRITE_PINS=1 writes the file afresh
// from what is drawn now, for a change to one of them that is meant.
const PINS_FILE = new URL("./timeline.pins.json", import.meta.url);
const PINS = existsSync(PINS_FILE) ? JSON.parse(readFileSync(PINS_FILE, "utf8")) : {};
const written = {};
function pinned(name, h) {
  const tools = Object.fromEntries(["tlUndo", "tlRedo", "tlSplit", "tlDelLeft", "tlDelRight", "tlDelete"]
    .map((id) => [id, [h.$(id).disabled, h.$(id).dataset.tip ?? null]]));
  const seen = { box: h.box.innerHTML, track: h.$("timelineTrack").innerHTML,
                 head: h.$("timelinePlayhead").style.left ?? null, clock: h.$("timelineClock").textContent, tools };
  if (process.env.WRITE_PINS) { written[name] = seen; return; }
  assert.deepEqual(seen, PINS[name], name);
}
test.after(() => {
  if (process.env.WRITE_PINS) writeFileSync(PINS_FILE, JSON.stringify({ ...PINS, ...written }, null, 1) + "\n");
});

test("a finished video job draws what it drew before a video could be brought into an audio project", async (t) => {
  const h = harness({ media: { kind: "job", id: "j1", name: "cat-talk.mp4" } });
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 10);
  pinned("video job, drawn", h);
  await settle();
  h.video.currentTime = 1.5;
  h.api.paintTimeline(1.5, 10, "00:00:01.5 / 00:00:10.0");
  pinned("video job, pictures in, moved", h);
});

test("a plain audio job draws what it drew before", async (t) => {
  const h = harness({ media: { kind: "job", id: "j1", name: "talk.wav", media: "audio" } });
  t.after(h.log.restore);
  h.api.renderTimeline(LINES, 10);
  await settle();
  h.video.currentTime = 4.5;
  h.api.paintTimeline(4.5, 10, "00:00:04.5 / 00:00:10.0");
  pinned("audio job", h);
});

test("a draft draws what it drew before, cut and picked", async (t) => {
  const h = drafting();
  t.after(h.log.restore);
  await settle();
  h.video.currentTime = 3.4;
  h.box.fire("click", evt({ "#tlSplit": {} }));
  h.box.fire("click", evt({ ".tl-cut": { dataset: { i: "1" } } }));
  h.api.paintTimeline(3.4, 10, "clock");
  pinned("draft", h);
});

test("the Erase strip draws what it drew before, the draft's and an erase job's own", async (t) => {
  const h = drafting();
  t.after(h.log.restore);
  globalThis.document.body.dataset.screen = "erase";
  h.api.showErase(AREA);
  await settle();
  h.video.currentTime = 4;
  h.api.paintTimeline(4, 10, "clock");
  pinned("erase, draft", h);
  h.api.showErase({ strip: { media: { kind: "job", id: "E1", name: "street-food" }, duration: 10 },
                    locked: true, lane: { text: "Erasing 35%", cls: "now", pct: 35 } });
  await settle();
  h.api.paintTimeline(4, 10, "clock");
  pinned("erase, job", h);
});

// -- a video brought into a finished audio project -------------------------------
// The join player's handle (ui/src/joinPlayer.mjs getJoin), as a fake that
// keeps what it is told: each lane's ranges, the speed and where the playhead
// is, in joined time. 10 s of picture and 8 s of sound unless a test says.
function fakeJoin({ video = 10, audio = 8, ranges = {}, tempo = 1 } = {}) {
  const cp = (r) => r.map(([a, b]) => [a, b]);
  const s = { video: ranges.video || [[0, video]], audio: ranges.audio || [[0, audio]], tempo };
  const log = { sets: [], tempos: [], seeks: [] };
  let at = 0;
  const end = () => s.video.reduce((n, [a, b]) => n + b - a, 0);
  return {
    log, video: { name: "walk.mp4", duration: video }, audio: { duration: audio },
    clips: () => ({ video: cp(s.video), audio: cp(s.audio) }),
    setClips: (c) => { s.video = cp(c.video); s.audio = cp(c.audio); log.sets.push({ video: cp(c.video), audio: cp(c.audio) }); },
    tempo: () => s.tempo,
    setTempo: (x) => { s.tempo = x; log.tempos.push(x); },
    time: () => at,
    seek: (j) => { log.seeks.push(j); at = Math.min(Math.max(0, j), end()); },
    paused: () => true,
  };
}
const TALK = { kind: "job", id: "j1", name: "talk.wav", media: "audio" };
// A video that has just come in is fitted to the room. The room here is what
// the lanes take at the usual scale and the tail, so fitted is 77px a second.
function joining(opts = {}, h0 = {}) {
  const join = fakeJoin(opts);
  const kept = (ranges) => ranges.reduce((n, [x, y]) => n + y - x, 0);
  const { video, audio } = join.clips();
  const room = Math.max(kept(video), kept(audio) / join.tempo()) * TL_PPS + 80;
  const h = harness({ media: TALK, join, room, ...h0 });
  h.api.attach();
  h.api.renderTimeline(LINES, opts.audio || 8);
  return { ...h, join };
}
const tr = (h) => h.$("timelineTrack").innerHTML;
const pick = (lane, i = 0) => evt({ ".tl-jclip": { dataset: { lane, i: String(i) } } });
const NO_LANE = "Click the video or the audio lane first";

test("a brought-in video is a Video lane over the Audio lane, each its kept parts laid end to end", async (t) => {
  const h = joining({ ranges: { video: [[0, 4], [6, 10]] } });
  t.after(h.log.restore);
  const html = h.box.innerHTML;
  const names = ["Video", "Audio", "Speaker 1", "Captions"].map((n) => html.indexOf(`<span>${n}</span>`));
  assert.ok(names.every((i) => i > 0), "every lane is named");
  assert.deepEqual([...names].sort((a, b) => a - b), names, "Video over Audio, then the lines");
  assert.ok(!html.includes("tl-name-wave"), "the sound's lane is its clips, not the whole wave beside them");
  assert.ok(html.includes('<div class="tl-name tl-name-join">'));
  assert.ok(html.includes('<button class="tl-swap" id="tlJoinSwap" type="button">Change the video</button>'));
  // The picture's two kept parts, one after the other, a seam between them.
  let track = tr(h);
  assert.ok(track.includes('<div class="tl-lane tl-lane-join">'));
  assert.ok(track.includes('class="tl-vclip tl-cut tl-jclip" data-lane="video" data-i="0"\n      style="left:0.0px;width:306.0px"'));
  assert.ok(track.includes('class="tl-vclip tl-cut tl-jclip" data-lane="video" data-i="1"\n      style="left:308.0px;width:306.0px"'));
  assert.equal((track.match(/class="tl-seam"/g) || []).length, 1);
  // The sound: one part, drawn as a draft's clip is, in the lane under the picture's.
  assert.ok(track.includes('</div><div class="tl-lane tl-lane-video"><div class="tl-vclip tl-cut tl-jclip" data-lane="audio" data-i="0"\n      style="left:0.0px;width:614.0px"><div class="tl-wave"></div></div></div>'));
  assert.ok(!track.includes("tl-lane-wave"));
  assert.match(track, /class="tl-inner" style="width:696px"/, "8 s at 77px, and the tail");
  // The picture's frames come from the brought-in video; the sound's loudness as today.
  assert.ok(h.log.fetched.includes("/api/media/join/j1/filmstrip?v=1"));
  assert.ok(h.log.fetched.includes("/api/media/job/j1/waveform"));
  assert.ok(!h.log.fetched.includes("/api/media/job/j1/filmstrip"));
  await settle();
  track = tr(h);
  assert.ok(track.includes("--strip:url('/api/media/join/j1/filmstrip?v=1')"));
  // All 8 s of the sound in its 616px: its 200 values.
  assert.match(track, /<div class="tl-wave"><i data-wave="0" style="left:0\.0px;width:616\.0px"><svg viewBox="0 0 200 100"/);
  // The lines lie on the sound's time: nothing cut, so where they always were.
  assert.ok(track.includes('data-start="5" data-end="6" data-press="timeline_line"\n    style="left:385.0px;width:77.0px"'));
});

test("with speed the audio lane and every line are narrower by the speed, and a line keeps its own times", async (t) => {
  const h = joining({ tempo: 2 });
  t.after(h.log.restore);
  let track = tr(h);
  assert.ok(track.includes('data-lane="audio" data-i="0"\n      style="left:0.0px;width:306.0px"><div class="tl-wave">'));
  assert.ok(track.includes('class="tl-blk tl-voice tl-novoice tl-s1"\n    data-start="5" data-end="6" data-press="timeline_line"\n    style="left:192.5px;width:38.5px"'));
  assert.ok(track.includes('<div class="tl-cap" data-idx="2" data-press="timeline_subtitle"\n      style="left:192.5px;width:38.5px"'));
  // Line 2's voice runs a second past its slot: half a second of red at 2x.
  assert.ok(track.includes('<span class="tl-spill" style="left:154.0px;width:38.5px"'));
  // The wave is the same 8 s of sound, in half the room.
  await settle();
  track = tr(h);
  assert.match(track, /<i data-wave="0" style="left:0\.0px;width:308\.0px"><svg viewBox="0 0 200 100"/);
});

test("a line whose sound was cut away is not drawn, and one that straddles a cut is clipped to what is kept", (t) => {
  const h = joining({ ranges: { audio: [[0, 1.5], [3, 8]] } });
  t.after(h.log.restore);
  let track = tr(h);
  assert.ok(track.includes('data-start="0" data-end="2" data-press="timeline_line"\n    style="left:0.0px;width:115.5px"'), "line 1 loses its last half second");
  assert.ok(track.includes('data-start="2" data-end="4" data-press="timeline_line"\n    style="left:115.5px;width:77.0px"'), "line 2 its first second");
  assert.ok(track.includes('data-start="5" data-end="6" data-press="timeline_line"\n    style="left:269.5px;width:77.0px"'), "line 3 moves 1.5 s earlier");
  // Captions follow the same sound, and are not pulled by their ends here.
  assert.ok(track.includes('<div class="tl-cap" data-idx="1" data-press="timeline_subtitle"\n      style="left:115.5px;width:77.0px"'));
  assert.ok(!track.includes("tl-hdl"));

  const g = joining({ ranges: { audio: [[0, 1.5], [4.5, 8]] } });
  t.after(g.log.restore);
  track = tr(g);
  assert.ok(!track.includes('data-start="2" data-end="4"'), "line 2 is all cut away");
  assert.equal((track.match(/class="tl-blk tl-voice/g) || []).length, 2);
  assert.equal((track.match(/class="tl-cap"/g) || []).length, 2);
});

test("the cut tools are there, off and saying why until a lane's clip is clicked, then act on that lane only", (t) => {
  const h = joining();
  t.after(h.log.restore);
  const html = h.box.innerHTML;
  for (const id of ["tlUndo", "tlRedo", "tlSplit", "tlDelLeft", "tlDelRight", "tlDelete"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(!html.includes("Voice length"), "the tools take the legend's place, as on a draft");
  h.join.seek(2);
  h.api.paintTimeline(2, 8, "clock");
  for (const id of ["tlSplit", "tlDelLeft", "tlDelRight", "tlDelete"]) {
    assert.equal(h.$(id).disabled, true, id);
    assert.equal(h.$(id).dataset.tip, NO_LANE, id);
  }
  assert.equal(h.$("tlUndo").dataset.tip, "Nothing to undo");
  // Pressing a tool with no lane does nothing.
  h.box.fire("click", evt({ "#tlSplit": {} }));
  assert.deepEqual(h.join.log.sets, []);

  // The sound's clip: the tools act on the sound.
  h.box.fire("click", pick("audio"));
  assert.ok(tr(h).includes('class="tl-vclip tl-cut tl-jclip sel" data-lane="audio" data-i="0"'));
  assert.equal(h.$("tlSplit").disabled, false);
  assert.equal(h.$("tlSplit").dataset.tip, "Split at playhead");
  assert.equal(h.$("tlDelete").dataset.tip, "The last part stays");
  h.box.fire("click", evt({ "#tlDelLeft": {} }));
  assert.deepEqual(h.join.log.sets.at(-1), { video: [[0, 10]], audio: [[2, 8]] });
  assert.equal(h.join.log.seeks.at(-1), 0, "the sound's moment that was under the playhead is now the start");
  assert.ok(tr(h).includes('data-lane="audio" data-i="0"\n      style="left:0.0px;width:460.0px"'));

  // The picture's clip: the tools act on the picture, and the sound stays as it is.
  h.join.seek(4);
  h.box.fire("click", pick("video"));
  h.box.fire("click", evt({ "#tlSplit": {} }));
  assert.deepEqual(h.join.log.sets.at(-1), { video: [[0, 10]], audio: [[2, 8]] }, "a split is saved whole");
  assert.equal((tr(h).match(/data-lane="video"/g) || []).length, 2, "but drawn split");
  h.box.fire("click", pick("video", 1));
  h.box.fire("click", evt({ "#tlDelete": {} }));
  assert.deepEqual(h.join.log.sets.at(-1), { video: [[0, 4]], audio: [[2, 8]] });
  assert.equal(h.join.log.seeks.at(-1), 4);
});

test("one undo stack over both lanes, and Cmd+Z, Cmd+B and Delete work on the picked lane", (t) => {
  const h = joining();
  t.after(h.log.restore);
  h.join.seek(3);
  h.box.fire("click", pick("audio"));
  h.box.fire("click", evt({ "#tlDelRight": {} }));
  assert.deepEqual(h.join.log.sets.at(-1).audio, [[0, 3]]);
  h.box.fire("click", pick("video"));
  h.log.fireDoc("keydown", key("b", { metaKey: true }));
  assert.equal((tr(h).match(/data-lane="video"/g) || []).length, 2, "Cmd+B splits the picture");
  h.box.fire("click", pick("video", 1));
  const del = key("Delete");
  h.log.fireDoc("keydown", del);
  assert.equal(del.prevented, true);
  assert.deepEqual(h.join.log.sets.at(-1), { video: [[0, 3]], audio: [[0, 3]] });
  // Back through all three, across both lanes.
  h.log.fireDoc("keydown", key("z", { metaKey: true }));
  assert.equal((tr(h).match(/data-lane="video"/g) || []).length, 2, "the split is back");
  h.box.fire("click", evt({ "#tlUndo": {} }));
  assert.deepEqual(h.join.log.sets.at(-1), { video: [[0, 10]], audio: [[0, 3]] });
  h.log.fireDoc("keydown", key("z", { ctrlKey: true }));
  assert.deepEqual(h.join.log.sets.at(-1), { video: [[0, 10]], audio: [[0, 8]] });
  assert.equal(h.$("tlUndo").disabled, true);
  h.log.fireDoc("keydown", key("z", { metaKey: true, shiftKey: true }));
  assert.deepEqual(h.join.log.sets.at(-1).audio, [[0, 3]]);
  // A click away from every clip lets go of the clip, not of the lane.
  h.box.fire("click", pick("audio"));
  h.box.fire("click", evt({ ".tl-ruler": {} }));
  assert.ok(!tr(h).includes(" sel"));
  assert.equal(h.$("tlSplit").dataset.tip !== NO_LANE, true);
  // A draft's other keys reach the picked lane too: Q and W trim to the playhead, Cmd+K splits.
  h.join.seek(1);
  h.log.fireDoc("keydown", key("q"));
  assert.deepEqual(h.join.log.sets.at(-1).audio, [[1, 3]]);
  h.join.seek(1);
  h.log.fireDoc("keydown", key("w"));
  assert.deepEqual(h.join.log.sets.at(-1).audio, [[1, 2]]);
  h.join.seek(0.5);
  h.log.fireDoc("keydown", key("k", { metaKey: true }));
  assert.equal((tr(h).match(/data-lane="audio"/g) || []).length, 2);
});

// The audio speed: a small button beside the Audio lane's name and the menu
// it opens. The icons are taken out so the markup reads whole.
const noIcons = (html) => html.replace(/<svg[^]*?<\/svg>/g, "<svg/>");
const SPEED_STEPS = [["0.5", "0.5×"], ["1", "1×"], ["1.5", "1.5×"], ["2", "2×"], ["3", "3×"]];
const speedCell = (now) => '<div class="tl-name tl-name-video"><svg/><span>Audio</span><span class="tl-spd">'
  + `<button class="tl-spd-btn" id="tlSpeed" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Audio speed ${now}×">${now}×<svg/></button>`
  + '<span class="tl-spd-menu" id="tlSpeedMenu" role="menu" aria-label="Audio speed" hidden>'
  + SPEED_STEPS.map(([x, words], i) => `<button type="button" id="tlSpeed${i}" data-tempo="${x}" role="menuitemradio" aria-checked="${x === now}">${words}<svg/></button>`).join("")
  + '</span></span></div><div class="tl-name tl-name-spk tl-s1">';
// The page as the strip's HTML leaves it: the menu shut. Hands back a press
// on the button, and what is open.
function speedMenu(h) {
  const btn = h.$("tlSpeed"), menu = h.$("tlSpeedMenu");
  menu.hidden = true;
  return { btn, menu, press: () => h.box.fire("click", evt({ "#tlSpeed": {} })),
           open: () => [menu.hidden, btn.attrs["aria-expanded"]].join() === "false,true",
           shut: () => [menu.hidden, btn.attrs["aria-expanded"]].join() === "true,false" };
}

test("Audio speed is a small button beside the Audio lane's name that says the speed, and the head keeps only the tools and the pill", (t) => {
  const h = joining({ tempo: 1.5 });
  t.after(h.log.restore);
  const html = noIcons(h.box.innerHTML);
  assert.ok(html.includes(speedCell("1.5")), "the Audio name, the button, then the menu of the five steps, shut");
  assert.ok(h.box.innerHTML.includes('aria-label="Audio speed 1.5×">1.5×<svg class="lu" width="12" height="12"'), "the speed and a small chevron");
  // After the picture's name and its Change the video, in the names.
  assert.ok(html.indexOf('id="tlJoinSwap"') < html.indexOf('id="tlSpeed"'));
  assert.ok(html.indexOf('<div class="tl-names">') < html.indexOf('id="tlJoinSwap"'));
  // Nothing of the head's switch is left: the clock, the tools, then the pill.
  const head = html.slice(html.indexOf('<div class="tl-head">'), html.indexOf('<div class="tl-body">'));
  assert.doesNotMatch(head, /tlSpeed|data-tempo|Audio speed/);
  assert.doesNotMatch(html, /tl-speed|export-seg|radiogroup|role="radio"/);
  assert.match(head, /id="tlDelete"[^]*?<\/button><\/span><span class="tl-pill warn" id="tlJoinPill"/);
  assert.ok(head.indexOf('id="timelineClock"') < head.indexOf('id="tlUndo"'));
});

test("the speed button opens its menu; a step chosen sets the speed, shuts the menu and takes part in undo", (t) => {
  const h = joining();
  t.after(h.log.restore);
  const m = speedMenu(h);
  const says = () => [noIcons(m.btn.innerHTML), m.btn.attrs["aria-label"]];
  const ticked = () => SPEED_STEPS.map((_, i) => h.$(`tlSpeed${i}`).attrs["aria-checked"]).join();
  m.press();
  assert.ok(m.open());
  assert.deepEqual(m.menu.shown, { block: "nearest" }, "a pane dragged short scrolls its menu into sight");
  assert.deepEqual(h.join.log.tempos, [], "opening changes nothing");

  h.join.seek(4);
  h.box.fire("click", evt({ "[data-tempo]": { dataset: { tempo: "2" } } }));
  assert.deepEqual(h.join.log.tempos, [2]);
  assert.equal(h.join.log.seeks.at(-1), 2, "the same word of the sound stays under the playhead");
  assert.ok(tr(h).includes('data-lane="audio" data-i="0"\n      style="left:0.0px;width:306.0px"'));
  assert.ok(m.shut());
  assert.deepEqual(says(), ["2×<svg/>", "Audio speed 2×"]);
  assert.equal(ticked(), "false,false,false,true,false");
  assert.equal(h.$("tlUndo").disabled, false, "a speed can be undone with no lane picked");

  // Undo and redo put the button's words and the tick back with the speed.
  h.box.fire("click", evt({ "#tlUndo": {} }));
  assert.deepEqual(h.join.log.tempos, [2, 1]);
  assert.deepEqual(says(), ["1×<svg/>", "Audio speed 1×"]);
  assert.equal(ticked(), "false,true,false,false,false");
  h.log.fireDoc("keydown", key("z", { metaKey: true, shiftKey: true }));
  assert.deepEqual(h.join.log.tempos, [2, 1, 2]);
  assert.deepEqual(says(), ["2×<svg/>", "Audio speed 2×"]);
  assert.ok(m.shut(), "neither opens it");

  // The step it is on already: no change, and the menu shuts all the same.
  m.press();
  assert.ok(m.open());
  h.box.fire("click", evt({ "[data-tempo]": { dataset: { tempo: "2" } } }));
  assert.deepEqual(h.join.log.tempos, [2, 1, 2]);
  assert.ok(m.shut());
  // The button again shuts what it opened.
  m.press();
  m.press();
  assert.ok(m.shut());
});

test("the speed menu shuts on a press anywhere else and on Escape, and a strip drawn again has it shut", (t) => {
  const h = joining();
  t.after(h.log.restore);
  const m = speedMenu(h);
  // A press on the button or in the menu is not a press elsewhere.
  m.press();
  h.log.fireDoc("click", evt({ ".tl-spd": {} }));
  assert.ok(m.open());
  h.log.fireDoc("click", evt({}));
  assert.ok(m.shut());
  assert.equal(m.btn.focused, undefined, "the focus is left where the press put it");

  m.press();
  h.log.fireDoc("keydown", key("Escape"));
  assert.ok(m.shut());
  assert.equal(h.log.toggled, 0, "and Escape does nothing else");

  // Shut from the keyboard with the focus on one of its steps: the focus
  // goes back to the button, not down with the menu.
  m.press();
  globalThis.document.activeElement = { closest: (sel) => (sel === "#tlSpeedMenu" ? {} : null) };
  h.log.fireDoc("keydown", key("Escape"));
  assert.ok(m.shut());
  assert.equal(m.btn.focused, 1);
  // Shut already: nothing to do.
  h.log.fireDoc("keydown", key("Escape"));
  assert.equal(m.btn.focused, 1);

  // Drawn again, the strip's HTML has the menu shut and the speed as it is now.
  h.box.fire("click", evt({ "[data-tempo]": { dataset: { tempo: "3" } } }));
  h.api.redraw();
  assert.ok(noIcons(h.box.innerHTML).includes(speedCell("3")));
});

test("a press of the mouse on the speed button or a step does not take the focus the space bar needs", (t) => {
  const h = joining();
  t.after(h.log.restore);
  const down = evt({ ".tl-head button, .tl-spd button": {} });
  h.box.fire("mousedown", down);
  assert.equal(down.prevented, true);
  const elsewhere = evt({ "#tlJoinSwap": {} });
  h.box.fire("mousedown", elsewhere);
  assert.equal(elsewhere.prevented, undefined);
});

test("the pill says which is longer, or that they match, and its tip what that means", (t) => {
  const pill = (opts) => {
    const h = joining(opts);
    t.after(h.log.restore);
    return /<span class="tl-pill (\w+)" id="tlJoinPill"( data-tip="([^"]*)")?>(?:<svg.*?<\/svg>)?([^<]*)<\/span>/.exec(h.box.innerHTML);
  };
  let m = pill({});
  assert.deepEqual([m[1], m[4], m[3]], ["warn", "The video is 2s longer", "The last 2s play without sound."]);
  m = pill({ ranges: { video: [[0, 5]] } });
  assert.deepEqual([m[1], m[4], m[3]], ["warn", "The audio is 3s longer", "The audio is cut where the video ends."]);
  m = pill({ video: 8 });
  assert.deepEqual([m[1], m[4], m[3]], ["ok", "Same length · 00:08", undefined]);
  assert.ok(m[0].includes("<svg"), "with a tick");

  // A cut on the sound: the pill follows, and its tip says what stays whole.
  const h = joining();
  t.after(h.log.restore);
  h.join.seek(6);
  h.box.fire("click", pick("audio"));
  h.box.fire("click", evt({ "#tlDelRight": {} }));
  assert.equal(h.$("tlJoinPill").innerHTML, "The video is 4s longer");
  assert.equal(h.$("tlJoinPill").className, "tl-pill warn");
  assert.equal(h.$("tlJoinPill").dataset.tip, "The last 4s play without sound. "
    + "Cuts here go into the dubbed video only. The dubbed audio and the script stay whole.");
});

test("the playhead, the ruler and a press on a lane read joined time, and the playhead snaps to a lane's end", (t) => {
  const h = joining();
  t.after(h.log.restore);
  h.box.qs1[".tl-inner"] = { getBoundingClientRect: () => ({ left: 0 }) };
  // A press on the ruler: 154px is 2 s joined.
  h.box.fire("pointerdown", evt({ ".tl-ruler": {} }, { clientX: 154 }));
  assert.equal(h.join.log.seeks.at(-1), 2);
  assert.equal(h.video.currentTime, 0, "the sound element is the join player's to move");
  assert.ok(h.log.painted > 0);
  // The playhead is drawn at the join player's time, whatever the sound's own is.
  h.video.currentTime = 7;
  h.api.paintTimeline(7, 8, "00:00:02.0 / 00:00:10.0");
  assert.equal(h.$("timelinePlayhead").style.left, "154.0px");
  assert.equal(h.$("timelineClock").textContent, "00:00:02.0", "and so is the strip's clock");
  // A press on a lane's empty stretch goes there too.
  h.box.fire("pointerdown", evt({ ".tl-lanes": {} }, { clientX: 231 }));
  assert.equal(h.join.log.seeks.at(-1), 3);
  // Within a few pixels of the sound's end (8 s = 616px) it lands on it.
  h.box.fire("pointerdown", evt({ ".tl-ruler": {} }, { clientX: 612 }));
  assert.equal(h.join.log.seeks.at(-1), 8);
  h.box.fire("pointerdown", evt({ ".tl-ruler": {} }, { clientX: 600 }));
  assert.ok(Math.abs(h.join.log.seeks.at(-1) - 600 / 77) < 1e-9, "farther off it does not");
  // Dragged by its head, the same.
  h.box.fire("pointerdown", evt({ ".tl-playhead": {} }, { clientX: 100 }));
  h.box.fire("pointermove", { clientX: 619 });
  assert.equal(h.join.log.seeks.at(-1), 8);
  h.box.fire("pointerup", {});
  // Enter plays the joined video from its start.
  h.log.fireDoc("keydown", key("Enter"));
  assert.equal(h.join.log.seeks.at(-1), 0);
  assert.equal(h.log.toggled, 1);
});

test("a line pressed still plays in the sound's own time, and Change the video asks for another file", async (t) => {
  const h = joining({ ranges: { audio: [[2, 8]] } });
  t.after(h.log.restore);
  h.box.fire("click", evt({ ".tl-blk": { classList: { contains: () => false }, dataset: { start: "5", end: "6" } } }));
  await settle();
  assert.deepEqual(h.log.played, [["doneVideo", 5, 6]]);
  h.box.fire("click", evt({ "#tlJoinSwap": {} }));
  assert.equal(h.log.swapped, 1);
});

test("another video, or the same project opened again, starts a fresh history; no video, the audio job's strip", (t) => {
  let join = fakeJoin();
  const h = harness({ media: TALK, join: () => join });
  t.after(h.log.restore);
  h.api.attach();
  h.api.renderTimeline(LINES, 8);
  h.join = join;
  join.seek(3);
  h.box.fire("click", pick("audio"));
  h.box.fire("click", evt({ "#tlDelRight": {} }));
  assert.equal(h.$("tlUndo").disabled, false);
  join = fakeJoin({ video: 20 });
  h.api.redraw();
  assert.equal(h.$("tlUndo").disabled, true);
  assert.equal(h.$("tlSplit").dataset.tip, NO_LANE, "no lane picked on the new one");
  assert.ok(h.log.fetched.includes("/api/media/join/j1/filmstrip?v=2"), "its own frames, not the last video's");
  // The video taken out: the audio project's strip, as it always was.
  join = null;
  h.api.redraw();
  assert.ok(h.box.innerHTML.includes("Voice length") && !h.box.innerHTML.includes("tlSplit"));
  assert.ok(!h.box.innerHTML.includes("tlSpeed"), "and no speed to pick");
  assert.ok(!tr(h).includes("tl-jclip"));
});

// The owner's capture (2026-11-13): a 10 s audio project sat fitted to the
// room, a 20 s video came in, and the film strip ran off the right edge.
test("a video that comes in or is changed is shown whole from 00:00, and a cut or a speed leaves the scale alone", (t) => {
  let join = null;
  const h = harness({ media: TALK, join: () => join, room: 1200 });
  t.after(h.log.restore);
  h.api.attach();
  h.api.renderTimeline(LINES, 8);
  const track = h.$("timelineTrack");
  assert.ok(track.innerHTML.includes('<div class="tl-lane tl-lane-wave"><div class="tl-wave" style="width:616.0px">'), "the audio project at the usual scale");
  h.box.fire("click", evt({ "#tlZoomIn": {} }));
  track.scrollLeft = 90;
  h.box.fire("scroll", { target: track });

  // 20 s in 1200px less the 80px tail: 56px to the second.
  join = fakeJoin({ video: 20 });
  h.api.redraw();
  assert.equal(track.scrollLeft, 0, "from 00:00");
  assert.match(track.innerHTML, /class="tl-inner" style="width:1200px"/, "nothing left to scroll");
  assert.ok(tr(h).includes('data-lane="video" data-i="0"\n      style="left:0.0px;width:1118.0px"'));

  // A cut and a speed are drawn at that same scale.
  join.seek(10);
  h.box.fire("click", pick("video"));
  h.box.fire("click", evt({ "#tlDelRight": {} }));
  assert.deepEqual(join.log.sets.at(-1).video, [[0, 10]]);
  assert.ok(tr(h).includes('data-lane="video" data-i="0"\n      style="left:0.0px;width:558.0px"'));
  h.box.fire("click", evt({ "[data-tempo]": { dataset: { tempo: "2" } } }));
  assert.deepEqual(join.log.tempos, [2]);
  assert.ok(tr(h).includes('data-lane="video" data-i="0"\n      style="left:0.0px;width:558.0px"'));

  // Another video in its place: fitted again, 28px to the second.
  join = fakeJoin({ video: 40 });
  h.api.redraw();
  assert.match(track.innerHTML, /class="tl-inner" style="width:1200px"/);
  assert.ok(tr(h).includes('data-lane="video" data-i="0"\n      style="left:0.0px;width:1118.0px"'));
});

// The owner's capture (2026-11-13): with the picture's lane added, Translated
// and Captions fell under the pane's foot. The lane is 55px and its 6px gap.
test("with a video brought in the timeline pane is one lane taller, and the remembered size stays the ordinary one", (t) => {
  let join = fakeJoin();
  const h = harness({ media: TALK, join: () => join,
                      stored: { "persodub.layout.timelineHeight": "250" } });
  t.after(h.log.restore);
  const box = h.$("timeline");
  h.api.attach();
  assert.equal(box.style.height, "250px", "no strip drawn yet: the remembered size");
  h.api.renderTimeline(LINES, 8);
  assert.equal(box.style.height, "311px");
  assert.equal(box.classes.has("tl-joined"), true);

  // Dragged with the video in: what is remembered is the size without its lane.
  const grip = h.$("gripTimeline");
  box.offsetHeight = 311;
  grip.fire("pointerdown", evt({}, { clientY: 500 }));
  grip.fire("pointermove", { clientY: 480 });
  assert.equal(box.style.height, "331px");
  // Never past the pane's ceiling: 40% of a 900px window, the lane included.
  grip.fire("pointermove", { clientY: 100 });
  assert.equal(box.style.height, "360px");
  grip.fire("pointermove", { clientY: 480 });
  box.offsetHeight = 331;
  grip.fire("pointerup", {});
  assert.equal(h.log.stored.get("persodub.layout.timelineHeight"), "270");

  // The video gone: the lane's room is given back.
  join = null;
  h.api.redraw();
  assert.equal(box.style.height, "270px");
  assert.equal(box.classes.has("tl-joined"), false);
  assert.equal(h.log.stored.get("persodub.layout.timelineHeight"), "270");
});

test("a remembered timeline height near the ceiling grows only as far as the window lets it, and none leaves it to the stylesheet", (t) => {
  // A 700px window: 40% of it is 280px.
  const h = harness({ media: TALK, join: fakeJoin(), innerHeight: 700,
                      stored: { "persodub.layout.timelineHeight": "250" } });
  t.after(h.log.restore);
  h.api.attach();
  h.api.renderTimeline(LINES, 8);
  assert.equal(h.$("timeline").style.height, "280px");

  // Nothing remembered: the class is the stylesheet's cue for the taller pane.
  const fresh = joining();
  t.after(fresh.log.restore);
  assert.equal(fresh.$("timeline").style.height, undefined);
  assert.equal(fresh.$("timeline").classes.has("tl-joined"), true);
});
