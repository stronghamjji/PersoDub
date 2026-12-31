// What a Settings pick button and its list show, read off the <select> behind them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickView, typedChoice } from "./plainPick.mjs";

const select = (value, options) => ({ value, options: options.map(([v, textContent, disabled]) => ({ value: v, textContent, disabled })) });

test("the button names the chosen option and the list marks it", () => {
  const view = pickView(select("ko", [["auto", "Auto"], ["ko", "한국어"], ["en", "English"]]));
  assert.equal(view.name, "한국어");
  assert.deepEqual(view.options.map((o) => o.on), [false, true, false]);
});

test("with no option chosen the button shows the first, the way a dropdown does", () => {
  assert.equal(pickView(select("7", [["", "Choose a workspace…"], ["3", "Studio"]])).name, "Choose a workspace…");
  assert.equal(pickView(select("", [])).name, "");
});

test("an option the page greys stays greyed in the list", () => {
  assert.deepEqual(pickView(select("a", [["a", "A"], ["b", "B", true]])).options.map((o) => o.disabled), [false, true]);
});

// ---- the keys, on a stand-in page: just what plainPick and pickList touch ----
function el(tag) {
  const e = {
    tagName: tag.toUpperCase(), id: "", className: "", textContent: "", children: [], parentElement: null, attrs: {}, style: {}, listeners: {},
    classList: { toggle(c, on) { const s = new Set(e.className.split(" ").filter(Boolean)); on ? s.add(c) : s.delete(c); e.className = [...s].join(" "); }, contains: (c) => e.className.split(" ").includes(c) },
    setAttribute(k, v) { e.attrs[k] = v; }, getAttribute: (k) => e.attrs[k] ?? null,
    appendChild(c) { c.parentElement = e; e.children.push(c); if (e.tagName !== "DIV") e.textContent = c.textContent; return c; },
    replaceChildren(...cs) { e.children = []; cs.forEach((c) => e.appendChild(c)); },
    after(c) { c.parentElement = e.parentElement; e.parentElement.children.splice(e.parentElement.children.indexOf(e) + 1, 0, c); },
    remove() { e.parentElement.children.splice(e.parentElement.children.indexOf(e), 1); e.parentElement = null; },
    contains: (o) => !!o && (o === e || e.contains(o.parentElement)),
    all: () => e.children.flatMap((c) => [c, ...c.all()]),
    querySelectorAll: (q) => e.all().filter((c) => q.split(":not(")[0].split(".").filter(Boolean).every((k) => c.classList.contains(k)) && !(q.includes("[disabled]") && c.disabled)),
    querySelector: (q) => e.querySelectorAll(q)[0] ?? null,
    addEventListener(type, fn) { (e.listeners[type] ||= []).push(fn); },
    dispatchEvent(ev) { ev.target ??= e; for (const fn of e.listeners[ev.type] || []) fn(ev); if (!ev.stopped && e.parentElement) e.parentElement.dispatchEvent(ev); },
    getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 40, width: 576 }), offsetHeight: 0,
    focus() { globalThis.document.activeElement = e; },
  };
  return e;
}
async function page(value, names) {
  const body = el("div");
  globalThis.document = { createElement: el, querySelector: () => null, addEventListener() {}, activeElement: body };
  const sel = el("select"); sel.id = "lang"; sel.value = value; sel.options = names.map((n) => ({ value: n, textContent: n }));
  body.appendChild(sel);
  const { initPlainPicks } = await import("./plainPick.mjs");
  initPlainPicks([sel]);
  const box = body.children[1], btn = box.children[0];
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const press = (key, timeStamp) => (globalThis.document.activeElement.dispatchEvent({ type: "keydown", key, timeStamp, stopPropagation() { this.stopped = true; }, preventDefault() {} }), tick());
  const focused = () => globalThis.document.activeElement.textContent;
  return { sel, body, box, btn, tick, press, focused, list: () => box.querySelector(".model-pick-list") };
}
const LANGS = ["Auto", "한국어", "English", "Português", "Español (España)", "Español (México)"];

test("a letter goes to the choice that starts with it, the same letter again to the next, and letters in a row spell the name", () => {
  assert.deepEqual(typedChoice(LANGS, "e", 1), { index: 2, typed: "e" });
  assert.deepEqual(typedChoice(LANGS, "ee", 2), { index: 4, typed: "e" }, "no name starts with ee: the letter again, on from English");
  assert.deepEqual(typedChoice(LANGS, "es", 4), { index: 4, typed: "es" }, "already on an Español: it stays");
  assert.deepEqual(typedChoice(LANGS, "es", 2), { index: 4, typed: "es" });
  assert.deepEqual(typedChoice(LANGS, "P", 1), { index: 3, typed: "P" }, "either case");
  assert.equal(typedChoice(LANGS, "한", 0).index, 1);
  assert.equal(typedChoice(LANGS, "z", 1).index, -1, "nothing starts with it: the focus stays");
  assert.equal(typedChoice(["Solo"], "s", 0).index, 0, "the only match keeps the focus");
});

test("with the list open a letter moves the focus and changes nothing; with it closed the letter opens the list on that choice", async () => {
  const h = await page("한국어", LANGS);
  h.btn.focus(); h.btn.dispatchEvent({ type: "click" }); await h.tick();
  assert.equal(h.focused(), "한국어", "the chosen one first");
  await h.press("e", 1000); assert.equal(h.focused(), "English");
  await h.press("e", 1100); assert.equal(h.focused(), "Español (España)");
  await h.press("p", 3000); assert.equal(h.focused(), "Português", "after a pause the letters start over");
  await h.press(" ", 3100); assert.equal(h.focused(), "Português", "Space is the button's own key, not a letter");
  assert.equal(h.sel.value, "한국어");
  await h.press("Escape", 3200); assert.equal(h.list(), null);
  assert.equal(globalThis.document.activeElement, h.btn);
  await h.press("p", 9000);
  assert.ok(h.list(), "the letter opened the list"); assert.equal(h.focused(), "Português"); assert.equal(h.sel.value, "한국어");
});

test("the focus leaving the field and its list closes the list and picks nothing; moving inside them does not", async () => {
  const h = await page("한국어", LANGS);
  const outside = h.body.appendChild(el("button"));
  h.btn.dispatchEvent({ type: "click" }); await h.tick();
  const opts = h.list().querySelectorAll(".model-opt");
  opts[1].dispatchEvent({ type: "focusout", relatedTarget: opts[2] });
  assert.ok(h.list(), "from one choice to the next");
  opts[0].dispatchEvent({ type: "focusout", relatedTarget: h.btn });
  assert.ok(h.list(), "Shift+Tab from the first choice lands on the button");
  opts[5].dispatchEvent({ type: "focusout", relatedTarget: outside });
  assert.equal(h.list(), null, "Tab past the last choice");
  assert.equal(h.btn.getAttribute("aria-expanded"), "false");
  assert.equal(h.sel.value, "한국어");
  h.btn.dispatchEvent({ type: "click" }); await h.tick();
  h.btn.dispatchEvent({ type: "focusout", relatedTarget: null });
  assert.equal(h.list(), null, "the window itself losing the focus");
});

// The dubbing options and the voice screen set a value without a change event: the button says it all the same.
test("a value the code sets without a change event reaches the button, by value or by place", async () => {
  globalThis.HTMLSelectElement = class {
    get value() { return this._v; } set value(v) { this._v = v; }
    get selectedIndex() { return this.options.findIndex((o) => o.value === this._v); }
    set selectedIndex(i) { this._v = this.options[i].value; }
  };
  try {
    const body = el("div");
    globalThis.document = { createElement: el, querySelector: () => null, addEventListener() {}, activeElement: body };
    const sel = el("select"); sel._v = "fast"; sel.options = [{ value: "fast", textContent: "Fast" }, { value: "high", textContent: "High quality" }];
    body.appendChild(sel);
    const { initPlainPicks } = await import("./plainPick.mjs");
    initPlainPicks([sel]);
    const btn = body.children[1].children[0];
    assert.equal(btn.children[0].textContent, "Fast");
    sel.value = "high";
    assert.equal(sel.value, "high");
    assert.equal(btn.children[0].textContent, "High quality");
    sel.selectedIndex = 0;   // a sent inquiry's type, put back to the first
    assert.equal(btn.children[0].textContent, "Fast");
  } finally { delete globalThis.HTMLSelectElement; }
});
