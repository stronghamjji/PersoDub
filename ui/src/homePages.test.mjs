// Run with: node --test ui/src/homePages.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { initHomePages, pageTitle } from "./homePages.mjs";

function makeEl(id) {
  const on = new Set();
  return { id, hidden: false, textContent: "", disabled: false, listeners: {},
    classList: { toggle: (c, yes) => (yes ? on.add(c) : on.delete(c)), contains: (c) => on.has(c) },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    dispatchEvent(e) { for (const fn of this.listeners[e.type] || []) fn(e); },
    click() { for (const fn of this.listeners.click || []) fn({}); } };
}
function harness({ probe } = {}) {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const next = [];
  const sent = [];
  const pages = initHomePages({ $, onNext: (v) => next.push(v),
    onErase: (v) => sent.push(["erase", v]), onCaptions: (v, srt) => sent.push(["cap", v, srt]),
    onSave: (url) => sent.push(["save", url]), probe });
  return { $, pages, next, sent };
}
// A file picked in a page's file field (its change event, as a browser fires it).
const pick = (h, id, name) => { h.$(id).files = [{ name }]; for (const fn of h.$(id).listeners.change || []) fn({}); };
// Leaving a field after typing in it (its change event, as a browser fires it).
const leave = (h, id) => { for (const fn of h.$(id).listeners.change || []) fn({}); };
const settle = () => new Promise((r) => setImmediate(r));
const type = (h, id, value) => { h.$(id).value = value; for (const fn of h.$(id).listeners.input || []) fn({}); };
const PANELS = ["homePageHome", "homePageDub", "homePageErase", "homePageCap", "homePageSave"];
const NAV = ["homeNavHome", "homeNavDub", "homeNavErase", "homeNavCaptions", "homeNavSave"];
const lit = (h) => NAV.filter((id) => h.$(id).classList.contains("on"));
const shown = (h) => PANELS.filter((id) => !h.$(id).hidden);

test("each page shows its own panel alone and names itself in the header", () => {
  const h = harness();
  assert.deepEqual(shown(h), ["homePageHome"], "Home is the page a launch opens on, as on the web");
  assert.deepEqual(lit(h), ["homeNavHome"]);
  h.pages.show("erase");
  assert.deepEqual(shown(h), ["homePageErase"]);
  assert.deepEqual(lit(h), ["homeNavErase"], "the page's item in the menu is the one lit");
  assert.equal(h.$("homePageTitle").textContent, pageTitle("erase"));
  assert.equal(pageTitle("erase"), "Erase subtitles");
  assert.equal(pageTitle("save"), "Download video");
  assert.equal(h.pages.current(), "erase");
});

// Beside a job the menu lights the kind of work open, by the top bar's name for it: the Erase subtitles
// screen lit nothing, where Text to Speech lit its item (2026-12-31).
test("the menu lights exactly one item for every kind of work, by its title or its page's name", () => {
  const h = harness();
  const all = [...NAV, "homeNavVoice"];
  const litAll = () => all.filter((id) => h.$(id).classList.contains("on"));
  for (const [kind, id] of [["Dubbing", "homeNavDub"], ["Erase subtitles", "homeNavErase"], ["Burn in subtitles", "homeNavCaptions"],
    ["Download video", "homeNavSave"], ["Text to Speech", "homeNavVoice"], ["home", "homeNavHome"], ["voice", "homeNavVoice"]]) {
    h.pages.light(kind);
    assert.deepEqual(litAll(), [id], kind);
  }
  assert.equal(h.pages.current(), "home", "lighting an item opens no page");
});

// Home is where a job is started from (owner, 2026-11-27): the five tools one
// press away, and the last few projects under them. The dubbing card picks no
// model: that is done where the dubbing is set up (owner, 2026-12-23).
test("Home's cards open the pages, the one dubbing card leaving the way to dub as it was", () => {
  const h = harness();
  const changes = [];
  h.$("dubModeSelect").value = "perso";
  h.$("dubModeSelect").addEventListener("change", () => changes.push(h.$("dubModeSelect").value));
  h.$("homeCardDub").click();
  assert.deepEqual([shown(h), lit(h), changes, h.$("dubModeSelect").value], [["homePageDub"], ["homeNavDub"], [], "perso"]);
  for (const [card, panel] of [["homeCardErase", "homePageErase"], ["homeCardCaptions", "homePageCap"], ["homeCardSave", "homePageSave"]]) {
    h.pages.show("home");
    h.$(card).click();
    assert.deepEqual(shown(h), [panel], card);
  }
});

test("a video put in on Home goes to the Dubbing page, on the free model", () => {
  const h = harness();
  h.$("dubModeSelect").value = "perso";
  h.pages.hold({ file: { name: "talk.mp4" }, name: "talk.mp4" });
  assert.deepEqual(shown(h), ["homePageDub"]);
  assert.equal(h.$("dubModeSelect").value, "local");
  assert.equal(h.$("homeVideoCard").hidden, false);
  assert.equal(h.$("homeNextBtn").disabled, false);
});

test("Home lists the recent projects until See all, and the other pages list them all", () => {
  const h = harness();
  const recent = () => [h.$("screen-home").classList.contains("recent"), h.$("projectsTitle").textContent];
  assert.deepEqual(recent(), [true, "Recent projects"]);
  h.$("projectsSeeAll").click();
  assert.deepEqual(recent(), [false, "Projects"]);
  h.pages.show("dub");
  assert.deepEqual(recent(), [false, "Projects"]);
  h.pages.show("home");
  assert.deepEqual(recent(), [true, "Recent projects"]);
});

test("a video put in waits in its card, Next is lit, and visiting another page keeps it", () => {
  const h = harness();
  assert.equal(h.$("homeNextBtn").disabled, true);
  assert.equal(h.$("homeVideoCard").hidden, true);
  h.pages.hold({ file: { name: "talk.mp4" }, name: "talk.mp4", seconds: 75 });
  assert.equal(h.$("homeVideoCard").hidden, false);
  assert.equal(h.$("uploadZone").hidden, true);
  assert.equal(h.$("homeVideoName").textContent, "talk.mp4");
  assert.equal(h.$("homeVideoMeta").textContent, "01:15");
  assert.equal(h.$("homeNextBtn").disabled, false);
  h.pages.show("save");
  h.pages.show("dub");
  assert.equal(h.$("homeVideoCard").hidden, false);
  h.$("homeNextBtn").click();
  assert.deepEqual(h.next, [{ file: { name: "talk.mp4" }, name: "talk.mp4", seconds: 75 }]);
});

test("Remove lets the video go and the drop zone comes back", () => {
  const h = harness();
  h.pages.hold({ link: "https://example.com/v", name: "A video" });
  h.$("homeVideoRemove").click();
  assert.equal(h.pages.held(), null);
  assert.equal(h.$("homeVideoCard").hidden, true);
  assert.equal(h.$("homeNextBtn").disabled, true);
});

test("the File and URL tabs show one way in each", () => {
  const h = harness();
  assert.equal(h.$("homeUrlBox").hidden, true);
  h.$("homeTabUrl").click();
  assert.equal(h.$("homeUrlBox").hidden, false);
  assert.equal(h.$("homeTabUrl").classList.contains("on"), true);
  assert.equal(h.$("homeTabFile").classList.contains("on"), false);
  assert.equal(h.$("uploadZone").hidden, true);
  h.$("homeTabFile").click();
  assert.equal(h.$("homeUrlBox").hidden, true);
  assert.equal(h.$("uploadZone").hidden, false);
});

// Home's other three pages (owner 2026-11-24): each takes its
// video on the page itself, Perso's way, and Next or Go takes it on.
test("Erase subtitles: a video from a file or a link lights Next, which sends it", () => {
  const h = harness();
  assert.equal(h.$("homeEraseNext").disabled, true);
  type(h, "homeEraseLink", "not a link");
  assert.equal(h.$("homeEraseNext").disabled, true);
  type(h, "homeEraseLink", "https://youtu.be/x");
  assert.equal(h.$("homeEraseNext").disabled, false);
  pick(h, "homeEraseInput", "clip.mp4");
  assert.equal(h.$("homeEraseFile").textContent, "clip.mp4");
  h.$("homeEraseNext").click();
  assert.deepEqual(h.sent, [["erase", { file: { name: "clip.mp4" } }]]);
});

test("Burn in subtitles: Next waits for the video and the .srt both", () => {
  const h = harness();
  pick(h, "homeCapInput", "talk.mp4");
  assert.equal(h.$("homeCapNext").disabled, true);
  pick(h, "homeCapSrtInput", "talk.srt");
  assert.equal(h.$("homeCapSrtFile").textContent, "talk.srt");
  assert.equal(h.$("homeCapNext").disabled, false);
  h.$("homeCapNext").click();
  assert.deepEqual(h.sent, [["cap", { file: { name: "talk.mp4" } }, { name: "talk.srt" }]]);
});

// 2026-11-29: A .txt was taken without a word, and Next made a
// project with no subtitles in it.
test("Burn in subtitles: a file that is not an .srt is refused in red, as the editor's box refuses it", () => {
  const h = harness();
  pick(h, "homeCapInput", "talk.mp4");
  pick(h, "homeCapSrtInput", "talk.txt");
  assert.equal(h.$("homeCapSrtError").textContent, "Choose a subtitle file that ends in .srt");
  assert.equal(h.$("homeCapSrtFile").textContent, "");
  assert.equal(h.$("homeCapNext").disabled, true);
  pick(h, "homeCapSrtInput", "talk.SRT");
  assert.equal(h.$("homeCapSrtError").textContent, "");
  assert.equal(h.$("homeCapNext").disabled, false);
});

test("Save video: Go with no link does nothing, with one sends it", async () => {
  const h = harness();
  h.$("homeSaveGo").click();
  type(h, "homeSaveLink", "  ");
  h.$("homeSaveGo").click();
  assert.deepEqual(h.sent, []);
  type(h, "homeSaveLink", " https://vimeo.com/1 ");
  h.$("homeSaveGo").click();
  await settle();
  assert.deepEqual(h.sent, [["save", "https://vimeo.com/1"]]);
});

// 2026-11-29: Its line says a pasted link is saved at once;
// only Save or Enter started it.
test("Save video: a link pasted starts at once, one typed waits, words pasted are no link", async () => {
  const h = harness();
  const paste = (value) => { h.$("homeSaveLink").value = value; for (const fn of h.$("homeSaveLink").listeners.input || []) fn({ inputType: "insertFromPaste" }); };
  type(h, "homeSaveLink", "https://vimeo.com/2");
  await settle();
  assert.deepEqual(h.sent, [], "typed: waits for Save");
  paste("youtube clip");
  await settle();
  assert.deepEqual(h.sent, []);
  paste("https://vimeo.com/3");
  await settle();
  assert.deepEqual(h.sent, [["save", "https://vimeo.com/3"]]);
});

// Owner, 2026-11-25: a wrong link is told it is wrong. Something typed that
// is no link at all did nothing, with no word why: Next stayed dim on Erase
// and Burn in, and Save's button was simply deaf.
test("something typed that is not a link is told so under its field, and typing again takes the line away", () => {
  const h = harness();
  const NOT = "That is not a link. Paste one that starts with https://";
  for (const [field, line] of [["homeEraseLink", "homeEraseLinkError"], ["homeCapLink", "homeCapLinkError"]]) {
    type(h, field, "youtube clip");
    assert.equal(h.$(line).textContent, "", "not while it is being typed");
    leave(h, field);
    assert.equal(h.$(line).textContent, NOT);
    type(h, field, "https://youtu.be/x");
    assert.equal(h.$(line).textContent, "");
    leave(h, field);
    assert.equal(h.$(line).textContent, "", "a link is not told off");
  }
  type(h, "homeSaveLink", "youtube clip");
  h.$("homeSaveGo").click();
  assert.equal(h.$("homeSaveLinkError").textContent, NOT);
  assert.deepEqual(h.sent, []);
  type(h, "homeSaveLink", "");
  assert.equal(h.$("homeSaveLinkError").textContent, "");
});

// A link that gives no video went on to an empty screen and failed there
// (review, 2026-11-25). It is read first, on the page it was typed on.
test("a link is read before the page is left: one with no video is told it is wrong there, and nothing is sent", async () => {
  let fail = Object.assign(new Error("This site is not supported yet."), { reason: "unsupported" });
  const read = [];
  const h = harness({ probe: async (url) => { read.push(url); if (fail) throw fail; } });
  pick(h, "homeCapSrtInput", "talk.srt");
  for (const [field, line, btn] of [["homeEraseLink", "homeEraseLinkError", "homeEraseNext"], ["homeCapLink", "homeCapLinkError", "homeCapNext"],
                                    ["homeSaveLink", "homeSaveLinkError", "homeSaveGo"]]) {
    type(h, field, "https://example.com/page");
    h.$(btn).click();
    assert.equal(h.$(line).textContent, "Reading the link…");
    assert.equal(h.$(btn).disabled, true, "not pressed twice while it is read");
    await settle();
    assert.equal(h.$(line).textContent, "The link is wrong. This site is not supported yet.");
    assert.equal(h.$(btn).disabled, false);
    assert.equal(h.$(field).value, "https://example.com/page", "the link stays to be mended");
  }
  assert.deepEqual(h.sent, []);
  assert.equal(read.length, 3);
  // No internet is not the link's fault: the reason alone.
  fail = Object.assign(new Error("Check your internet connection."), { reason: "network" });
  h.$("homeSaveGo").click();
  await settle();
  assert.equal(h.$("homeSaveLinkError").textContent, "Check your internet connection.");
  // A link that reads goes on as before, and its field and line are cleared.
  fail = null;
  h.$("homeEraseNext").click();
  await settle();
  assert.deepEqual(h.sent, [["erase", { link: "https://example.com/page" }]]);
  assert.equal(h.$("homeEraseLinkError").textContent, "");
  assert.equal(h.$("homeEraseLink").value, "");
});

// A file is on the computer already: nothing to read first.
test("a file goes straight on, its page's link never read", () => {
  const read = [];
  const h = harness({ probe: async (url) => { read.push(url); } });
  type(h, "homeEraseLink", "https://youtu.be/x");
  pick(h, "homeEraseInput", "clip.mp4");
  h.$("homeEraseNext").click();
  assert.deepEqual(h.sent, [["erase", { file: { name: "clip.mp4" } }]]);
  assert.deepEqual(read, []);
});

// M1 (2026-11-25): the field is emptied once its file is taken, or picking
// the same file again fires no change event.
test("a file field is emptied once its file is taken, so the same file can be picked again", () => {
  const h = harness();
  for (const id of ["homeEraseInput", "homeCapInput", "homeCapSrtInput"]) {
    h.$(id).value = "C:\\fakepath\\a.mp4";
    pick(h, id, "a.mp4");
    assert.equal(h.$(id).value, "", id);
  }
  assert.equal(h.$("homeEraseFile").textContent, "a.mp4");
});

// M6 (2026-11-25): the three boxes open from the keyboard, as the Dubbing box does.
test("Enter or Space on a file box opens its file field; another key, or a key inside it, does not", () => {
  const h = harness();
  for (const [zone, input] of [["homeEraseZone", "homeEraseInput"], ["homeCapZone", "homeCapInput"], ["homeCapSrtZone", "homeCapSrtInput"]]) {
    let opened = 0, stopped = 0;
    h.$(input).click = () => { opened += 1; };
    const key = (k, target = h.$(zone)) => { for (const fn of h.$(zone).listeners.keydown || []) fn({ key: k, target, preventDefault() { stopped += 1; } }); };
    key("Enter"); key(" ");
    assert.deepEqual([opened, stopped], [2, 2], zone);
    key("a"); key("Enter", h.$(input));
    assert.equal(opened, 2, zone);
  }
});

// A press in Home's other link fields was charted under no name at all (2026-11-29).
test("the Erase, Burn in and Save pages' link fields each have a press name", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../../static/index.html", import.meta.url), "utf8");
  for (const [id, name] of [["homeEraseLink", "home_erase_link_field"], ["homeCapLink", "home_cap_link_field"], ["homeSaveLink", "home_save_link_field"]]) {
    assert.match(html, new RegExp(`<label class="link-field" data-press="${name}"><svg[^]*?</svg><input id="${id}"`));
  }
});

// The tools opened where their work is done (the app, 2026-12-22): no page of Home's is turned to for them.
function benchHarness() {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const next = [];
  const tools = [];
  const pages = initHomePages({ $, onNext: (v) => next.push(v), onTool: (name) => tools.push(name) });
  return { $, pages, next, tools };
}

test("with the tools opened elsewhere, a tool asked for is handed on and Home stays the page", () => {
  const h = benchHarness();
  for (const name of ["dub", "erase", "cap", "save"]) h.pages.show(name);
  assert.deepEqual(h.tools, ["dub", "erase", "cap", "save"]);
  assert.deepEqual([shown(h), lit(h), h.pages.current()], [["homePageHome"], ["homeNavHome"], "home"]);
  h.pages.show("voice");
  assert.deepEqual([h.pages.current(), h.$("homePageVoice").hidden, h.tools.length], ["voice", false, 4],
    "Text to Speech is still a page of Home");
});

test("with the tools opened elsewhere, Home's cards hand their tool on, the dubbing card with the way to dub left as it was", () => {
  const h = benchHarness();
  h.$("dubModeSelect").value = "perso";
  h.$("homeCardDub").click();
  assert.deepEqual([h.tools, h.$("dubModeSelect").value], [["dub"], "perso"]);
  for (const card of ["homeCardErase", "homeCardCaptions", "homeCardSave"]) h.$(card).click();
  assert.deepEqual(h.tools.slice(1), ["erase", "cap", "save"]);
  assert.deepEqual(shown(h), ["homePageHome"]);
});

test("with the tools opened elsewhere, a video put in goes on at once, on the free model", () => {
  const h = benchHarness();
  h.$("dubModeSelect").value = "perso";
  const video = { file: { name: "talk.mp4" }, name: "talk.mp4" };
  h.pages.hold(video);
  assert.deepEqual([h.next, h.$("dubModeSelect").value, h.pages.held()], [[video], "local", null]);
  assert.deepEqual(shown(h), ["homePageHome"], "nothing waits on a page for Next");
});
