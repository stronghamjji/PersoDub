// The keys every pick list of the dubbing options shares (ui/src/pickList.mjs):
// the list can take the focus itself, so a press on a greyed option, which
// takes none, leaves Escape working; from there Down goes to the first option
// that can be chosen and Up to the last (Mac check, 2026-10-22, remark 6).
//
// Run with: node --test ui/src/pickList.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { listKeys, placeList, arrowsOpen, typeToFind } from "./pickList.mjs";

// The focus, as the arrows read it.
function useDocument(t) {
  const real = globalThis.document;
  const doc = { activeElement: null };
  globalThis.document = doc;
  t.after(() => { globalThis.document = real; });
  return doc;
}

// A list of options by name, some greyed, that hears keys.
function fakeList(names, greyed = []) {
  const opts = names.map((name) => ({ name, disabled: greyed.includes(name),
                                      focus() { globalThis.document.activeElement = this; } }));
  const keydown = [];
  return {
    addEventListener: (type, fn) => { if (type === "keydown") keydown.push(fn); },
    querySelectorAll: (sel) => (sel === ".model-opt:not([disabled])" ? opts.filter((o) => !o.disabled) : []),
    querySelector: () => null,
    key(name) {
      const e = { key: name, stopped: false, stopPropagation() { this.stopped = true; }, preventDefault() {} };
      for (const fn of keydown) fn(e);
      return e;
    },
  };
}

test("a press on a greyed option leaves the focus in the list, so Escape still closes it", (t) => {
  const doc = useDocument(t);
  const list = fakeList(["Oriole", "Linnet 4", "Nightingale"], ["Linnet 4"]);
  let closed = 0;
  listKeys(list, () => { closed += 1; });
  // A greyed option takes no focus, and a browser hands it to the nearest
  // box around it that can take one: the list, now (Chrome, 2026-10-22).
  assert.equal(list.tabIndex, -1);
  doc.activeElement = list;
  const e = list.key("Escape");
  assert.equal(closed, 1);
  assert.ok(e.stopped, "the dialog under the list stays open");
});

test("from the list itself Down goes to the first option that can be chosen and Up to the last", (t) => {
  const doc = useDocument(t);
  const list = fakeList(["Oriole", "Linnet 4", "Wren", "Nightingale"], ["Linnet 4"]);
  listKeys(list, () => {});
  doc.activeElement = list;
  list.key("ArrowDown");
  assert.equal(doc.activeElement.name, "Oriole");
  doc.activeElement = list;
  list.key("ArrowUp");
  assert.equal(doc.activeElement.name, "Nightingale");
  // On from an option the greyed one is passed by.
  list.key("ArrowUp");
  list.key("ArrowUp");
  assert.equal(doc.activeElement.name, "Oriole");
});

test("a list longer than the room scrolls inside itself and stays on screen", (t) => {
  const real = globalThis.innerHeight;
  globalThis.innerHeight = 800;
  t.after(() => { globalThis.innerHeight = real; });
  const btn = { getBoundingClientRect: () => ({ left: 10, width: 320, top: 300, bottom: 340 }) };
  const list = (h) => ({ style: {}, offsetHeight: h });
  const long = list(700);
  placeList(long, btn);
  assert.equal(long.style.top, "345px");
  assert.equal(long.style.maxHeight, "334px");   // eight lines and the edges, though 447 (800 - 345 - 8) were free
  assert.equal(long.style.overflowY, "auto");
  // Low on the screen it opens up, no taller than that: Text to Speech's languages had covered its title.
  const low = { getBoundingClientRect: () => ({ left: 10, width: 320, top: 700, bottom: 740 }) };
  const up = list(700);
  placeList(up, low);
  assert.equal(up.style.bottom, "105px");   // 800 - 700 + 5
  assert.equal(up.style.maxHeight, "334px");
  const short = list(300);
  placeList(short, btn);
  assert.equal(short.style.maxHeight, undefined, "no scrollbar when it fits");
});

test("a list fitted to its words is as wide as its button or its longest choice, and its height is taken after that", (t) => {
  const real = [globalThis.innerHeight, globalThis.innerWidth];
  globalThis.innerHeight = 800;
  globalThis.innerWidth = 960;
  t.after(() => { [globalThis.innerHeight, globalThis.innerWidth] = real; });
  const btn = { getBoundingClientRect: () => ({ left: 100, width: 90, top: 300, bottom: 340 }) };
  // The height the list has at the width it was given when it is measured: two lines a choice when narrowed.
  const list = { style: {}, get offsetHeight() { return this.style.width === "max-content" ? 300 : 600; } };
  placeList(list, btn, { fitWords: true });
  assert.equal(list.style.width, "max-content");
  assert.equal(list.style.minWidth, "90px");
  assert.equal(list.style.maxWidth, "852px");   // 960 - 100 - 8
  assert.equal(list.style.maxHeight, undefined, "measured at its own width, it fits under the button");
  assert.equal(list.style.top, "345px");
});

test("Tab leaves an open list in one press, and the arrows open a closed one without picking", (t) => {
  useDocument(t);
  const list = fakeList(["Oriole", "Wren"]);
  let closed = 0;
  listKeys(list, () => { closed += 1; });
  const e = list.key("Tab");
  assert.equal(closed, 1, "closed, the focus back on its button, from where the key goes on");
  assert.equal(e.stopped, false);
  const keys = [];
  let clicks = 0, open = false;
  const btn = { addEventListener: (type, fn) => { if (type === "keydown") keys.push(fn); }, click() { clicks += 1; } };
  arrowsOpen(btn, () => open);
  const press = (key) => { let held = false; for (const fn of keys) fn({ key, preventDefault() { held = true; } }); return held; };
  assert.ok(press("ArrowDown"));
  assert.ok(press("ArrowUp"));
  assert.equal(clicks, 2);
  assert.equal(press("Enter"), false);
  open = true;
  press("ArrowDown");
  assert.equal(clicks, 2, "an open list keeps the arrows to itself");
});

test("a letter on a closed list opens it and goes to the first choice it starts, picking nothing; on an open one it moves", async (t) => {
  const doc = useDocument(t);
  const opts = ["Demucs", "Mel-Band RoFormer", "MOSS-TTS-Nano"].map((textContent) => ({ textContent, focus() { doc.activeElement = this; } }));
  const list = { querySelectorAll: () => opts };
  let open = null, opened = 0;
  const keydown = [];
  typeToFind({ addEventListener: (type, fn) => keydown.push(fn) }, () => open, () => { opened++; open = list; });
  const key = (k, timeStamp) => keydown.forEach((fn) => fn({ key: k, timeStamp }));
  key("m", 1000);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(opened, 1, "a closed list opens");
  assert.equal(doc.activeElement, opts[1], "m: the first that starts with it");
  key("o", 1100);
  assert.equal(doc.activeElement, opts[2], "mo in a row: MOSS-TTS-Nano");
  key("Enter", 1200);
  key("x", 3000);
  assert.equal(doc.activeElement, opts[2], "nothing starts with x: the focus stays");
  assert.equal(opened, 1);
});
