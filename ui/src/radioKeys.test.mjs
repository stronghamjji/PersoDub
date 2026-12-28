// Run with: node --test ui/src/radioKeys.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { arrowTo, initRadioKeys } from "./radioKeys.mjs";
import { readPage } from "../testlib/readPage.mjs";

test("an arrow goes to the next choice round the ends, Home and End to the ends, another key nowhere", () => {
  assert.equal(arrowTo("ArrowRight", 0, 2), 1);
  assert.equal(arrowTo("ArrowRight", 1, 2), 0, "round the end");
  assert.equal(arrowTo("ArrowLeft", 0, 2), 1, "round the start");
  assert.equal(arrowTo("ArrowDown", 0, 3), 1);
  assert.equal(arrowTo("ArrowUp", 2, 3), 1);
  assert.equal(arrowTo("Home", 2, 3), 0);
  assert.equal(arrowTo("End", 0, 3), 2);
  assert.equal(arrowTo("Enter", 0, 2), null);
  assert.equal(arrowTo(" ", 0, 2), null);
  assert.equal(arrowTo("ArrowRight", -1, 2), null, "not on a choice");
});

// A row of choices as the listener sees it: each knows its row, and counts its presses.
function row(names, { disabled = [] } = {}) {
  const log = [];
  const group = { querySelectorAll: () => radios };
  const radios = names.map((name) => ({
    name, disabled: disabled.includes(name),
    closest: (sel) => (sel === '[role="radio"]' ? radios.find((r) => r.name === name) : sel === '[role="radiogroup"]' ? group : null),
    focus() { log.push(`focus ${name}`); },
    click() { log.push(`click ${name}`); },
  }));
  let listener = null;
  initRadioKeys({ doc: { addEventListener: (type, fn) => { assert.equal(type, "keydown"); listener = fn; } },
                  pressed: (el) => log.push(`charted ${el.name}`) });
  const key = (on, k, more = {}) => {
    const e = { key: k, target: radios.find((r) => r.name === on), prevented: false, preventDefault() { this.prevented = true; }, ...more };
    listener(e);
    return e;
  };
  return { log, key, listener };
}

test("Right on Free moves the keyboard to High quality, charts the press and presses it (checklist B83)", () => {
  const r = row(["dubModeLocal", "dubModePerso"]);
  const e = r.key("dubModeLocal", "ArrowRight");
  assert.deepEqual(r.log, ["focus dubModePerso", "charted dubModePerso", "click dubModePerso"]);
  assert.equal(e.prevented, true);
  r.log.length = 0;
  r.key("dubModePerso", "ArrowLeft");
  assert.deepEqual(r.log, ["focus dubModeLocal", "charted dubModeLocal", "click dubModeLocal"]);
});

test("a key that is not an arrow, an arrow with a modifier, and one off a row of choices are left alone", () => {
  const r = row(["mp3", "wav"]);
  assert.equal(r.key("mp3", "Enter").prevented, false);
  assert.equal(r.key("mp3", " ").prevented, false);
  assert.equal(r.key("mp3", "ArrowRight", { metaKey: true }).prevented, false);
  const off = { key: "ArrowRight", target: { closest: () => null }, prevented: false, preventDefault() { this.prevented = true; } };
  r.listener(off);
  assert.equal(off.prevented, false);
  assert.deepEqual(r.log, []);
});

test("a choice that cannot be pressed is passed over, and the only one left is not pressed again", () => {
  const r = row(["a", "b", "c"], { disabled: ["b"] });
  r.key("a", "ArrowRight");
  assert.deepEqual(r.log, ["focus c", "charted c", "click c"]);
  const one = row(["a", "b"], { disabled: ["b"] });
  const e = one.key("a", "ArrowRight");
  assert.deepEqual(one.log, []);
  assert.equal(e.prevented, true);
});

test("the page starts the rule, and its rows of choices are radiogroups of radios", () => {
  const html = readPage();
  assert.ok(html.includes('import { initRadioKeys } from "./radioKeys.mjs";'), "app.mjs imports it");
  assert.ok(html.includes("\ninitRadioKeys();"), "and starts it");
  for (const id of ["dubModeSeg"]) {
    const at = html.indexOf(`id="${id}" role="radiogroup"`);
    assert.ok(at > 0, `#${id} is a radiogroup`);
    assert.equal(html.slice(at, html.indexOf("</div>", at)).match(/role="radio"/g).length, 2);
  }
});
