import test from "node:test";
import assert from "node:assert/strict";
import { topOverlay, tabStays, initEscapeKey, WAYS_OUT, MENU_BUTTONS, ESC_POPUPS } from "./escapeKey.mjs";
import { readPage } from "../testlib/readPage.mjs";

// The page with its script written back in (ui/testlib/readPage.mjs).
const html = readPage();

test("the dialog on top is the highest one, and between equals the later one", () => {
  assert.equal(topOverlay([]), null);
  assert.equal(topOverlay([{ id: "projectOverlay", z: 20, order: 0 }, { id: "keyOverlay", z: 20, order: 1 }]), "keyOverlay");
  assert.equal(topOverlay([{ id: "chatgptSignInOverlay", z: 30, order: 0 }, { id: "settingsOverlay", z: 20, order: 1 }]), "chatgptSignInOverlay");
});

test("every dialog in the page has a way out for Escape, and every way out exists", () => {
  const overlays = [...html.matchAll(/class="modal-overlay[^"]*" id="([A-Za-z]+)"/g)].map((m) => m[1]);
  assert.ok(overlays.length >= 14);
  for (const id of overlays) assert.ok(WAYS_OUT[id], `${id} has no way out`);
  for (const buttons of Object.values(WAYS_OUT)) {
    for (const b of buttons) assert.ok(html.includes(`id="${b}"`), `#${b} is not in the page`);
  }
  for (const [, menus] of MENU_BUTTONS) {
    for (const m of menus) assert.ok(html.includes(`id="${m}"`), `#${m} is not in the page`);
  }
});

// The least of a page the listeners need: elements by id, the open dialogs,
// and a body whose click is counted.
function page({ open = [], hiddenIds = [], z = {}, stops = {} } = {}) {
  const els = new Map();
  const el = (id) => {
    // The feature tour is hidden until it is opened, as on the page.
    if (!els.has(id)) els.set(id, { id, hidden: hiddenIds.includes(id) || id === "tour", disabled: false, clicks: 0, click() { this.clicks += 1; } });
    return els.get(id);
  };
  const listeners = { key: null, click: [], mousedown: [] };
  const doc = {
    body: { clicks: 0, click() { this.clicks += 1; } },
    getElementById: (id) => el(id),
    querySelectorAll: () => open.map((id) => el(id)),
    addEventListener: (ev, fn) => { listeners[ev].push(fn); },
  };
  const win = { addEventListener: (_, fn) => { listeners.key = fn; } };
  const said = [];
  initEscapeKey({ doc, win, zOf: (e) => z[e.id] || 20, press: (name) => said.push(name),
                  stopsOf: (dialog) => (stops[dialog.id] || []).map((id) => el(id)) });
  // Tab (or Shift+Tab) with the keyboard on #on: what took the keyboard, and whether the browser was kept from it.
  const tab = (on, more = {}) => {
    doc.activeElement = on ? el(on) : doc.body;
    const took = [];
    for (const ids of Object.values(stops)) for (const id of ids) el(id).focus = () => took.push(id);
    const e = { key: "Tab", prevented: false, preventDefault() { this.prevented = true; }, ...more };
    listeners.key(e);
    return { took, prevented: e.prevented };
  };
  const press = () => {
    const e = { key: "Escape", stopped: false, preventDefault() {}, stopImmediatePropagation() { this.stopped = true; } };
    listeners.key(e);
    return e;
  };
  const fire = (ev, target) => {
    const e = { target, stopped: false, stopPropagation() { this.stopped = true; } };
    for (const fn of listeners[ev]) fn(e);
    return e;
  };
  // A dimmed backdrop, open, as the click listener sees it.
  const backdrop = (id) => Object.assign(el(id), { classList: { contains: (c) => c === "modal-overlay" || c === "open" } });
  return { el, doc, press, tab, said, backdrop, click: (target) => fire("click", target), down: (target) => fire("mousedown", target) };
}
const ALL_MENUS = ["ratioMenu", "previewMenu", "videoStylePop", "projectCardMenu"];

test("Tab goes round a dialog's stops and comes in from outside; in between it is the browser's", () => {
  assert.equal(tabStays(3, 2, false), 0, "past the last: the first");
  assert.equal(tabStays(3, 0, true), 2, "back from the first: the last");
  assert.equal(tabStays(3, -1, false), 0, "from outside: the first");
  assert.equal(tabStays(3, -1, true), 2, "back from outside: the last");
  assert.equal(tabStays(3, 0, false), null);
  assert.equal(tabStays(3, 1, false), null);
  assert.equal(tabStays(3, 1, true), null);
  assert.equal(tabStays(3, 2, true), null);
  assert.equal(tabStays(1, 0, false), 0, "one stop keeps it");
  assert.equal(tabStays(1, 0, true), 0);
});

// The download window (checklist I16, 2026-12-20): opened with the mouse the keyboard is on the page, and the
// first Tab went to the menu behind the window; from inside, the twentieth left for the top bar's back arrow.
test("Tab stays in the dialog on top: in from the page, round its ends, and never to the dialog under it", () => {
  const EXPORT = ["exportCloseX", "exportFolderPick", "exportGoBtn"];
  const p = page({ open: ["exportOverlay"], stops: { exportOverlay: EXPORT } });
  assert.deepEqual(p.tab(null), { took: ["exportCloseX"], prevented: true });
  assert.deepEqual(p.tab(null, { shiftKey: true }), { took: ["exportGoBtn"], prevented: true });
  assert.deepEqual(p.tab("topbarBackHome"), { took: ["exportCloseX"], prevented: true }, "from the page behind");
  assert.deepEqual(p.tab("exportGoBtn"), { took: ["exportCloseX"], prevented: true });
  assert.deepEqual(p.tab("exportCloseX", { shiftKey: true }), { took: ["exportGoBtn"], prevented: true });
  // Inside it, the browser's own next stop.
  assert.deepEqual(p.tab("exportFolderPick"), { took: [], prevented: false });
  assert.deepEqual(p.tab("exportGoBtn", { shiftKey: true }), { took: [], prevented: false });
  // Another program's shortcut is not Tab.
  assert.deepEqual(p.tab("exportGoBtn", { metaKey: true }), { took: [], prevented: false });
  // Two stacked: the one on top keeps it, from the one underneath too.
  const two = page({ open: ["newProjOverlay", "chatgptSignInOverlay"], z: { chatgptSignInOverlay: 30 },
                     stops: { newProjOverlay: ["newProjCloseX"], chatgptSignInOverlay: ["csSignIn"] } });
  assert.deepEqual(two.tab("newProjCloseX"), { took: ["csSignIn"], prevented: true });
  assert.deepEqual(two.tab("csSignIn"), { took: ["csSignIn"], prevented: true });
});

test("Tab with no dialog open is the browser's; a dialog with nothing to stop on keeps it from the page behind", () => {
  assert.deepEqual(page().tab("homeNavHome"), { took: [], prevented: false });
  assert.deepEqual(page({ open: ["updateOverlay"] }).tab(null), { took: [], prevented: true });
  // Under the sign-in screen the dialog is switched off with the rest of the page: the key is that screen's.
  const under = page({ open: ["exportOverlay"], stops: { exportOverlay: ["exportGoBtn"] } });
  under.el("exportOverlay").closest = (sel) => (sel === "[inert]" ? {} : null);
  assert.deepEqual(under.tab(null), { took: [], prevented: false });
});

test("Escape closes only the dialog on top of a stack", () => {
  const p = page({ open: ["projectOverlay", "chatgptSignInOverlay"], z: { chatgptSignInOverlay: 30 }, hiddenIds: ALL_MENUS });
  const told = [];
  for (const id of ["projectOverlay", "chatgptSignInOverlay"]) p.el(id).dispatchEvent = () => told.push(id);
  const e = p.press();
  assert.deepEqual(told, ["chatgptSignInOverlay"]);
  assert.equal(e.stopped, true);
});

// A dialog that only closes has no Cancel or Close beside its X, as Settings has none (owner, 2026-12-30):
// the X, Escape and the backdrop tell it, and it closes itself.
test("the dialogs that only close have no button for their way out: each is told", () => {
  for (const id of ["projectOverlay", "exportOverlay", "voicePutOverlay", "whatsNewOverlay", "feedbackOverlay", "helpOverlay",
                    "chatgptSignInOverlay", "keyOverlay", "modelsNeededOverlay", "creditOverlay", "newProjOverlay", "spaceOverlay"]) {
    assert.deepEqual(WAYS_OUT[id], [], id);
  }
  for (const gone of ["projectClose", "exportCloseBtn", "voicePutCancel", "wnOk", "feedbackClose", "helpClose", "csCancel", "keyCancel",
                      "newProjClose", "spaceCloseBtn"]) assert.ok(!html.includes(`id="${gone}"`), gone);
});

test("Escape is left alone when nothing is open", () => {
  const nothing = page({ hiddenIds: ALL_MENUS });
  assert.equal(nothing.press().stopped, false);
});

test("a press on one menu's button reaches the other menus as a click outside", () => {
  const p = page({ hiddenIds: ALL_MENUS.filter((m) => m !== "previewMenu") });
  p.click({ closest: (sel) => (sel === "#ratioBtn" ? {} : null) });
  assert.equal(p.doc.body.clicks, 1);
  // Its own menu open: the press is that menu's toggle, nothing is added.
  p.click({ closest: (sel) => (sel === "#previewBtn" ? {} : null) });
  assert.equal(p.doc.body.clicks, 1);
  // Anywhere else is already a click outside.
  p.click({ closest: () => null });
  assert.equal(p.doc.body.clicks, 1);
});

// The Subtitle style chip over the picture opens its looks the way Ratio
// opens its menu (owner, 2026-10-22): one open at a time, whichever was pressed.
test("Subtitle style's press shuts the Ratio and Preview menus, and theirs shut its looks", () => {
  const style = { closest: (sel) => (sel === "#subStyleChip" ? {} : null) };
  const shut = page({ hiddenIds: ALL_MENUS });
  shut.click(style);
  assert.equal(shut.doc.body.clicks, 1, "opening it reaches the other menus as a click outside");
  const open = page({ hiddenIds: ALL_MENUS.filter((m) => m !== "videoStylePop") });
  open.click(style);
  assert.equal(open.doc.body.clicks, 0, "with its looks open, the press is its own toggle");
  open.click({ closest: (sel) => (sel === "#ratioBtn" ? {} : null) });
  assert.equal(open.doc.body.clicks, 1, "Ratio's press reaches the open looks");
});

test("a press on the backdrop is the dialog's own way out, and the dialog's listeners never hear it", () => {
  const p = page({ open: ["deleteOverlay"] });
  const dim = p.backdrop("deleteOverlay");
  p.down(dim);
  const e = p.click(dim);
  assert.equal(p.el("deleteCancelBtn").clicks, 1);
  assert.equal(e.stopped, true);
});

test("a press that began inside the dialog and ended on the backdrop closes nothing", () => {
  const p = page({ open: ["keyOverlay"] });
  p.down(p.el("keyInput"));
  p.click(p.backdrop("keyOverlay"));
  assert.equal(p.el("keyCancel").clicks, 0);
});

test("a dialog that is working stays under a press on the backdrop", () => {
  const p = page({ open: ["deleteOverlay"] });
  p.el("deleteCancelBtn").disabled = true;
  const dim = p.backdrop("deleteOverlay");
  p.down(dim);
  p.click(dim);
  assert.equal(p.el("deleteCancelBtn").clicks, 0);
});

test("a dialog with no Close in its foot is told of Escape and the backdrop, and no answer is pressed", () => {
  const p = page({ open: ["updateOverlay"], hiddenIds: ALL_MENUS });
  const told = [];
  const dim = p.backdrop("updateOverlay");
  dim.dispatchEvent = (e) => { told.push(e.type); };
  assert.equal(p.press().stopped, true);
  p.down(dim);
  p.click(dim);
  assert.deepEqual(told, ["dismiss", "dismiss"]);
  assert.equal(p.el("updGo").clicks, 0);
});

// The dialog rule of 2026-09-30 kept every corner X off the screen. Perso's
// dialogs all carry one, and the warnings are to be Perso's down to the
// buttons (owner, 2026-11-26): the X is back, as Escape by a third hand.
test("a press on a dialog's corner X is its own way out, and the X's old listener never hears it", () => {
  const p = page({ open: ["deleteOverlay"] });
  const x = { closest: (sel) => (sel === ".modal-close" ? x : sel === ".modal-overlay" ? { id: "deleteOverlay" } : null) };
  const e = p.click({ closest: (sel) => (sel === ".modal-close" ? x : null) });
  assert.equal(p.el("deleteCancelBtn").clicks, 1);
  assert.equal(e.stopped, true);
  // The dialog with no Close in its foot is told, as Escape tells it.
  const q = page({ open: ["updateOverlay"] });
  const told = [];
  q.el("updateOverlay").dispatchEvent = (ev) => { told.push(ev.type); };
  const y = { closest: (sel) => (sel === ".modal-close" ? y : sel === ".modal-overlay" ? { id: "updateOverlay" } : null) };
  q.click(y);
  assert.deepEqual(told, ["dismiss"]);
});

test("every dialog that only closes shows Perso's corner X, a question of two answers none, and each way out is a button in its foot", () => {
  const shown = [...html.matchAll(/<button class="modal-close" id="([A-Za-z]+)"[^>]*>/g)];
  for (const m of shown) assert.doesNotMatch(m[0], / hidden/, `#${m[1]} is hidden`);
  // Every dialog that only closes (owner, 2026-11-26); a question of two answers has its two buttons alone (2026-12-30).
  assert.deepEqual(shown.map((m) => m[1]).sort(), ["creditCloseX", "csCloseX", "exportCloseX",
    "feedbackCloseX", "helpCloseX", "keyCloseX", "mnCloseX", "newProjCloseX", "projectCloseX",
    "settingsCloseBtn", "spaceCloseX", "updCloseX", "voicePutCloseX", "wnCloseX"]);
  for (const id of ["modelsNeededOverlay", "creditOverlay", "spaceOverlay", "projectOverlay", "whatsNewOverlay", "feedbackOverlay",
                    "helpOverlay", "updateOverlay", "chatgptSignInOverlay", "keyOverlay", "newProjOverlay"]) {
    const at = html.indexOf(`id="${id}"`);
    assert.match(html.slice(at, html.indexOf('<div class="modal-overlay"', at + 1)), /<div class="modal-head">\s*<button class="modal-close"/, id);
  }
  for (const [overlay, buttons] of Object.entries(WAYS_OUT)) {
    const at = html.indexOf(`id="${overlay}"`);
    const dialog = html.slice(at, html.indexOf('<div class="modal-overlay"', at + 1));
    const foot = dialog.slice(dialog.indexOf('class="modal-foot'));
    for (const b of buttons) assert.ok(foot.includes(`id="${b}"`), `#${b} is not in ${overlay}'s foot`);
  }
});

// Escape and the backdrop close a dialog by the person's hand: charted by how,
// never as the Cancel the code then presses (G39, owner 2026-11-29). The X is
// its own press. A menu Escape closes says so the same way.
test("Escape and a press outside are each one press named by how the dialog was left; a menu's Escape too", async () => {
  const esc = page({ open: ["settingsOverlay"], hiddenIds: ESC_POPUPS });
  // Settings has no button for its way out (Save alone in its foot): it is told.
  const told = [];
  esc.el("settingsOverlay").dispatchEvent = (ev) => { told.push(ev.type); };
  esc.press();
  assert.deepEqual(esc.said, ["settings_close_esc"]);
  assert.deepEqual(told, ["dismiss"]);
  const out = page({ open: ["deleteOverlay"], hiddenIds: ESC_POPUPS });
  const dim = out.backdrop("deleteOverlay");
  out.down(dim);
  out.click(dim);
  assert.deepEqual(out.said, ["delete_close_outside"]);
  const x = page({ open: ["helpOverlay"], hiddenIds: ESC_POPUPS });
  const helpTold = [];
  x.el("helpOverlay").dispatchEvent = (ev) => { helpTold.push(ev.type); };
  x.click({ closest: (sel) => (sel === ".modal-close" ? { closest: () => ({ id: "helpOverlay" }) } : null) });
  assert.deepEqual(helpTold, ["dismiss"]);
  assert.deepEqual(x.said, [], "the X is recorded by its own press");
  const menu = page({ hiddenIds: ESC_POPUPS.filter((m) => m !== "ratioMenu") });
  menu.press();
  assert.deepEqual(menu.said, ["ratioMenu_close_esc"]);
  // Escape that stops the Dub Agent's answer is its Stop, by key.
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("./agentStrip.mjs", import.meta.url), "utf8"),
    /e\.preventDefault\(\);\n    pressStep\("assistant_stop_esc"\);[^\n]*\n    stopTurn\(\);/);
});

test("no screen hears Escape before this file does, so an open list in a dialog closes alone", async () => {
  // The key window caught it first (a listener of its own, in the capturing phase) and closed under its open
  // workspace list (2026-12-30).
  const { readFileSync, readdirSync } = await import("node:fs");
  const dir = new URL(".", import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs") && n !== "escapeKey.mjs")) {
    const src = readFileSync(new URL(f, dir), "utf8");
    // Each keydown listener to its own end: `});`, or `}, true);` for one that hears the key first.
    for (const m of src.matchAll(/addEventListener\("keydown", \(?e\)? => \{([^]*?)\s*\}(, true)?\);/g)) {
      if (m[2]) assert.doesNotMatch(m[1], /Escape/, `${f} hears Escape before the dialogs' own handler`);
    }
  }
});

test("Escape with the keyboard in a dropdown's list leaves the dialog it stands in open, and charts the list's close", () => {
  // Settings names no button for Escape: it is told, and answers by itself (WAYS_OUT).
  const settings = { id: "settingsOverlay", told: 0, dispatchEvent() { this.told += 1; } };
  const option = {};
  const list = { id: "", hidden: false, contains: (el) => el === option, parentElement: { querySelector: () => ({ id: "uiLanguageSelectBtn" }) } };
  const doc = {
    activeElement: option,
    getElementById: (id) => (id === "settingsOverlay" ? settings : null),
    querySelectorAll: (sel) => (sel === ".model-pick-list" ? [list] : [settings]),
    addEventListener() {},
  };
  let onKey;
  const said = [];
  initEscapeKey({ doc, win: { addEventListener: (_, fn) => { onKey = fn; } }, zOf: () => 20, press: (name) => said.push(name), stopsOf: () => [] });
  const key = () => { const e = { key: "Escape", stopped: false, preventDefault() {}, stopImmediatePropagation() { this.stopped = true; } }; onKey(e); return e; };
  assert.equal(key().stopped, false, "the list's own listener hears the key");
  assert.equal(settings.told, 0, "Settings stays open");
  assert.deepEqual(said, ["uiLanguageSelectList_close_esc"]);
  doc.activeElement = {};   // the list is shut and the keyboard back on the button: the next Escape is the dialog's
  assert.equal(key().stopped, true);
  assert.equal(settings.told, 1);
});
