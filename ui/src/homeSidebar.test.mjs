// Run with: node --test ui/src/homeSidebar.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { homeAgentHidden, initHomeSidebar, openHomeAgent, whatsNewTitle } from "./homeSidebar.mjs";

function makeEl(id) {
  const classes = new Set();
  return {
    id, value: "", textContent: "", dataset: {}, listeners: {}, focused: false, events: [], attrs: new Map(),
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
                 toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    fire(ev, arg) { for (const fn of this.listeners[ev] || []) fn(arg); },
    click() { this.fire("click"); },
    dispatchEvent(e) { this.events.push(e.type); },
    focus() { this.focused = true; },
    scrollIntoView(opts) { this.scrolled = opts; },
  };
}

function makeBody(screen, classes = []) {
  const set = new Set(classes);
  return {
    dataset: { screen },
    classList: {
      contains: (c) => set.has(c),
      add: (c) => set.add(c),
      toggle: (c, on) => (on ? set.add(c) : set.delete(c)),
    },
  };
}

function harness({ screen = "home", classes = [], version = "0.7.1", onFeedback, language = "en" } = {}) {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const body = makeBody(screen, classes);
  // Pressing the hidden fold is what opens the strip on the page.
  $("assistantFold").addEventListener("click", () => body.classList.toggle("agent-open", !body.classList.contains("agent-open")));
  const log = { urls: [], calls: [], events: [] };
  const realWindow = globalThis.window;
  globalThis.window = { dispatchEvent: (e) => log.events.push(e.type) };
  log.restore = () => { globalThis.window = realWindow; };
  initHomeSidebar({
    $, body, repoUrl: "https://example.test/owner/PersoDub",
    persoUrl: () => "https://perso.test/pricing?utm_content=sidebar_pricing",
    openUrl: (u) => log.urls.push(u),
    showHomePage: (name) => log.calls.push(name),
    onTour: () => log.calls.push("tour"),
    onTheme: (name) => log.calls.push(`theme:${name}`),
    theme: "light",
    onSettings: (...args) => log.calls.push(`settings(${args.length})`),
    onHelp: () => log.calls.push("help"),
    loadWhatsNew: async () => ({ version }),
    onFeedback,
    language: () => language,
    onLanguage: (code) => log.calls.push(`lang:${code}`),
  });
  return { $, body, log };
}

const clickOn = (target) => ({ target: { closest: (sel) => (sel === "[data-prompt]" ? target : null) } });

test("the agent column is held back on Home only, until Home opens it", () => {
  assert.equal(homeAgentHidden(makeBody("home")), true);
  assert.equal(homeAgentHidden(makeBody("home", ["home-agent"])), false);
  assert.equal(homeAgentHidden(makeBody("done")), false);
});

test("the brand opens the repo, perso.ai the price page, and Send feedback the issues page", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.$("homeBrand").fire("click");
  h.$("homePerso").fire("click");
  h.$("homeFeedback").fire("click");
  assert.deepEqual(h.log.urls, [
    "https://example.test/owner/PersoDub",
    "https://perso.test/pricing?utm_content=sidebar_pricing",
    "https://example.test/owner/PersoDub/issues",
  ]);
});

test("Send feedback opens the inquiry form when the build has an address", (t) => {
  const opened = [];
  const h = harness({ onFeedback: () => opened.push("sheet") });
  t.after(h.log.restore);
  h.$("homeFeedback").fire("click");
  assert.deepEqual(opened, ["sheet"]);
  assert.deepEqual(h.log.urls, [], "not the issues page");
});

// Which item is lit is the page's to say (ui/src/homePages.mjs show).
test("the four tool items show their page on Home", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.$("homeNavErase").fire("click", {});
  assert.deepEqual(h.log.calls, ["erase"]);
  for (const id of ["homeNavDub", "homeNavCaptions", "homeNavSave"]) h.$(id).fire("click", {});
  assert.deepEqual(h.log.calls, ["erase", "dub", "cap", "save"]);
});

// A second press closes it again, as the top bar's button does on a job
// (owner, 2026-11-26: "press it and it opens, press again and it closes").
test("a second press on Bangul in the sidebar or Ask Bangul in the header closes the agent", (t) => {
  for (const id of ["homeNavAgent", "homeAgentBtn"]) {
    const h = harness();
    t.after(h.log.restore);
    h.$(id).fire("click", {});
    h.$(id).fire("click", {});
    assert.equal(h.body.classList.contains("agent-open"), false, id);
    h.$(id).fire("click", {});
    assert.equal(h.body.classList.contains("agent-open"), true, id);
  }
});

test("Bangul in the sidebar and Ask Bangul in the header both open the agent", (t) => {
  for (const id of ["homeNavAgent", "homeAgentBtn"]) {
    const h = harness();
    t.after(h.log.restore);
    h.$(id).fire("click", {});
    assert.equal(h.body.classList.contains("home-agent"), true, id);
    assert.equal(h.body.classList.contains("agent-open"), true, id);
    assert.equal(h.$("assistantInput").focused, true, id);
  }
});

test("Feature tour opens the tour", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.$("homeTour").fire("click", {});
  assert.deepEqual(h.log.calls, ["tour"]);
});

test("the sun and moon pick light or dark and show which is on", (t) => {
  const h = harness();
  t.after(h.log.restore);
  assert.equal(h.$("themeLight").classList.contains("on"), true);
  assert.equal(h.$("themeDark").classList.contains("on"), false);
  h.$("themeDark").fire("click", {});
  assert.deepEqual(h.log.calls, ["theme:dark"]);
  assert.equal(h.$("themeLight").classList.contains("on"), false);
  assert.equal(h.$("themeDark").classList.contains("on"), true);
  h.$("themeLight").fire("click", {});
  assert.deepEqual(h.log.calls, ["theme:dark", "theme:light"]);
  assert.equal(h.$("themeLight").classList.contains("on"), true);
});

// A caret alone in the banner's field read as nothing happening (2026-10-21).

// Projects left the Management group (2026-10-21); Settings is its one item.
test("Settings opens the dialog with no section named, and Projects is not wired", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.$("homeNavSettings").fire("click", { type: "click" });
  assert.deepEqual(h.log.calls, ["settings(0)"]);
  assert.equal(h.$("homeNavProjects").listeners.click, undefined);
});

test("Help opens the Help dialog and nothing else", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.$("homeHelp").fire("click");
  assert.deepEqual(h.log.calls, ["help"]);
  assert.deepEqual(h.log.urls, []);
});

test("the What's new card asks the update window to open, and names the version", async (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.$("homeWhatsNew").fire("click");
  assert.deepEqual(h.log.events, ["persodub:open-update"]);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.$("homeWhatsNewTitle").textContent, "What’s new in 0.7.1");
});

// The update module may have named a downloaded update on the card before
// the running version's answer came in; that answer does not write over it.
test("the What's new card keeps an update's ready title", async (t) => {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  $("homeWhatsNew").classList.add("ready");
  $("homeWhatsNewTitle").textContent = "Update 0.8.6 is ready";
  const realWindow = globalThis.window;
  globalThis.window = { dispatchEvent() {} };
  t.after(() => { globalThis.window = realWindow; });
  const none = () => {};
  initHomeSidebar({ $, body: makeBody("home"), repoUrl: "", persoUrl: () => "", openUrl: none, showHomePage: none,
    onTour: none, onTheme: none, onSettings: none, onHelp: none, loadWhatsNew: async () => ({ version: "0.8.5" }) });
  await new Promise((r) => setImmediate(r));
  assert.equal($("homeWhatsNewTitle").textContent, "Update 0.8.6 is ready");
});

test("a build with no version number says just What's new", () => {
  assert.equal(whatsNewTitle("0.0.0"), "What’s new");
  assert.equal(whatsNewTitle(""), "What’s new");
});

test("a chip opens the agent with its sentence in the box, not sent", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.$("homeAgentChips").fire("click", clickOn({ dataset: { prompt: "Fix lines that run long" } }));
  assert.equal(h.body.classList.contains("home-agent"), true);
  assert.equal(h.body.classList.contains("agent-open"), true);
  assert.equal(h.$("assistantInput").value, "Fix lines that run long");
  assert.deepEqual(h.$("assistantInput").events, ["input"]);
  assert.equal(h.$("assistantInput").focused, true);
  assert.equal(homeAgentHidden(h.body), false);
});

test("a press beside the chips opens the agent as it is, and never closes an open one", (t) => {
  const h = harness({ classes: ["agent-open"] });
  t.after(h.log.restore);
  h.$("assistantInput").value = "half a question";
  h.$("homeAgentChips").fire("click", clickOn(null));
  assert.equal(h.body.classList.contains("agent-open"), true);
  assert.equal(h.$("assistantInput").value, "half a question");
  assert.deepEqual(h.$("assistantInput").events, []);
});

test("openHomeAgent works from the top bar's pane button too", () => {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const body = makeBody("home");
  let presses = 0;
  $("assistantFold").addEventListener("click", () => { presses++; body.classList.add("agent-open"); });
  openHomeAgent($, body);
  assert.equal(presses, 1);
  assert.equal(homeAgentHidden(body), false);
});

// Home heads the menu as on Perso's web (owner, 2026-11-26): Home's first page.
test("Home at the top of the menu shows Home's own page", (t) => {
  const h = harness();
  t.after(h.log.restore);
  h.$("homeNavErase").fire("click", {});
  h.$("homeNavHome").fire("click", {});
  assert.deepEqual(h.log.calls, ["erase", "home"]);
});

// The menu stands beside a job too, folded to its icons until its button
// opens it (owner, 2026-11-26: an app needs the fold; plan A, the icon rail).
test("the menu's fold button opens and folds it, and says which", (t) => {
  const h = harness({ screen: "done" });
  t.after(h.log.restore);
  h.$("sideFold").fire("click", {});
  assert.equal(h.body.classList.contains("side-open"), true);
  assert.equal(h.$("sideFold").attrs.get("aria-expanded"), "true");
  h.$("sideFold").fire("click", {});
  assert.equal(h.body.classList.contains("side-open"), false);
  assert.equal(h.$("sideFold").attrs.get("aria-expanded"), "false");
});

// The header's language button, as Perso's workspace has it (owner, 2026-11-26: "가 웹처럼 똑같이"):
// the code on the button, a menu of the languages in their own words, Korean first.
test("the header's language button shows the language on now and its menu picks another", async (t) => {
  const { LANGUAGES } = await import("./i18n.mjs");
  const h = harness({ language: "ko" });
  t.after(h.log.restore);
  assert.equal(h.$("homeLangCode").textContent, "KO");
  // Each row has an id, so its press is recorded with the language picked (ui/src/events.mjs).
  const items = [...h.$("homeLangMenu").innerHTML.matchAll(/id="homeLang-([^"]+)" data-lang="\1">([^<]+)</g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(items, ["ko:한국어", "en:English", "pt:Português", "es:Español (España)", "es-MX:Español (México)"]);
  assert.deepEqual(new Set(items.map((i) => i.split(":")[0])), new Set(LANGUAGES), "one row for every language the app has");
  assert.equal(h.$("homeLangMenu").hidden, true);
  h.$("homeLangBtn").fire("click", { stopPropagation() {} });
  assert.equal(h.$("homeLangMenu").hidden, false);
  assert.equal(h.$("homeLangBtn").attrs.get("aria-expanded"), "true");
  const pick = (lang) => h.$("homeLangMenu").fire("click", { target: { closest: () => ({ dataset: { lang } }) } });
  pick("ko");   // the one on now: nothing to do
  assert.ok(!h.log.calls.some((c) => c.startsWith("lang:")));
  assert.equal(h.$("homeLangMenu").hidden, true);
  h.$("homeLangBtn").fire("click", { stopPropagation() {} });
  pick("en");
  assert.deepEqual(h.log.calls.filter((c) => c.startsWith("lang:")), ["lang:en"]);
  assert.equal(h.$("homeLangMenu").hidden, true);
});

test("lying over the job, the open menu folds on a press beside it, a row chosen or Escape; pushing it, it stays", (t) => {
  let floats = "1";
  const keys = [];
  const real = { gcs: globalThis.getComputedStyle, doc: globalThis.document };
  globalThis.getComputedStyle = () => ({ getPropertyValue: (k) => (k === "--side-floats" ? floats : "") });
  globalThis.document = { addEventListener: (ev, fn) => { if (ev === "keydown") keys.push(fn); } };
  t.after(() => { globalThis.getComputedStyle = real.gcs; globalThis.document = real.doc; });
  const h = harness({ screen: "dub" });
  const open = () => { h.$("sideFold").click(); assert.ok(h.body.classList.contains("side-open")); h.$("sideFold").focused = false; };

  open(); h.$("sideScrim").click();
  assert.equal(h.body.classList.contains("side-open"), false);
  assert.equal(h.$("sideFold").attrs.get("aria-expanded"), "false");
  assert.ok(h.$("sideFold").focused, "the keys go back to the fold button");

  open(); h.$("homeNavDub").click();
  assert.equal(h.body.classList.contains("side-open"), false);
  assert.deepEqual(h.log.calls, ["dub"], "the row still does its own job");

  open(); for (const fn of keys) fn({ key: "Escape" });
  assert.equal(h.body.classList.contains("side-open"), false);
  assert.ok(h.$("sideFold").focused);

  floats = "";   // a window wide enough that it pushes the job
  open(); h.$("homeNavDub").click(); for (const fn of keys) fn({ key: "Escape" });
  assert.ok(h.body.classList.contains("side-open"));
});

test("opened to push the job aside, the menu folds when it would lie over it; a drawer the fold button opened stays", (t) => {
  let floats = "";
  let changed = () => {};
  const real = { gcs: globalThis.getComputedStyle, doc: globalThis.document, mo: globalThis.MutationObserver };
  globalThis.getComputedStyle = () => ({ getPropertyValue: (k) => (k === "--side-floats" ? floats : "") });
  globalThis.document = { addEventListener() {} };
  globalThis.MutationObserver = class { constructor(fn) { changed = fn; } observe() {} };
  t.after(() => { globalThis.getComputedStyle = real.gcs; globalThis.document = real.doc; globalThis.MutationObserver = real.mo; });
  const h = harness({ screen: "home" });
  h.$("sideFold").click();                       // open on Home, beside the open agent
  floats = "1"; changed();                       // a card opens a job: the menu would now lie over it
  assert.equal(h.body.classList.contains("side-open"), false, "no drawer and no veil came up by themselves");
  h.$("sideFold").click(); changed();            // the fold button opens it over the job
  assert.ok(h.body.classList.contains("side-open"), "a drawer asked for stays");
  floats = ""; changed(); floats = "1"; changed();   // the window widened, then narrowed again
  assert.equal(h.body.classList.contains("side-open"), false);
});
