// Run with: node --test ui/src/tour.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { initTour, nextIndex, TOUR_KEY } from "./tour.mjs";

function makeEl(id) {
  const attrs = {};
  return { id, hidden: true, listeners: {},
    setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    focus() {}, click() { for (const fn of this.listeners.click || []) fn({}); } };
}
function harness({ stored = null, blocked = () => false } = {}) {
  const els = new Map();
  const $ = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const kept = new Map(stored ? [[TOUR_KEY, stored]] : []);
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  const steps = [];
  const tour = initTour({ $, storage, blocked, record: (name, props) => steps.push([name, props]) });
  const on = () => [0, 1, 2, 3].filter((i) => $(`tourItem-${i}`).getAttribute("aria-selected") === "true");
  return { $, tour, kept, on, steps };
}

test("nextIndex goes round the four", () => {
  assert.equal(nextIndex(0, 4), 1);
  assert.equal(nextIndex(3, 4), 0);
});

test("first time on this computer: it opens once and keeps the mark", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = harness();
  h.tour.maybeOpenOnce();
  t.mock.timers.tick(1000);
  assert.equal(h.$("tour").hidden, false);
  assert.equal(h.kept.get(TOUR_KEY), "1");
  assert.deepEqual(h.steps, [["tour_shown", { auto: true }]], "opened by itself");
  h.$("tourClose").click();
  assert.equal(h.$("tour").hidden, true);
});

test("seen before: it does not open by itself, the menu still opens it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = harness({ stored: "1" });
  h.tour.maybeOpenOnce();
  t.mock.timers.tick(5000);
  assert.equal(h.$("tour").hidden, true);
  h.tour.open();
  assert.equal(h.$("tour").hidden, false);
  assert.deepEqual(h.steps, [["tour_shown", { auto: false }]], "asked for from the menu");
});

test("it waits for a dialog to go", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let cover = true;
  const h = harness({ blocked: () => cover });
  h.tour.maybeOpenOnce();
  t.mock.timers.tick(3000);
  assert.equal(h.$("tour").hidden, true);
  cover = false;
  t.mock.timers.tick(1000);
  assert.equal(h.$("tour").hidden, false);
});

test("it moves on every 4 seconds, and a press picks one and starts the clock again", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = harness();
  h.tour.open();
  assert.deepEqual(h.on(), [0]);
  assert.equal(h.$("tourScene-0").hidden, false);
  t.mock.timers.tick(4000);
  assert.deepEqual(h.on(), [1]);
  h.$("tourItem-2").click();
  assert.deepEqual(h.on(), [2]);
  assert.equal(h.$("tourScene-2").hidden, false);
  assert.equal(h.$("tourScene-1").hidden, true);
  t.mock.timers.tick(3999);
  assert.deepEqual(h.on(), [2]);
  t.mock.timers.tick(1);
  assert.deepEqual(h.on(), [3]);
  // Closed, the clock stops.
  h.$("tourStart").click();
  t.mock.timers.tick(8000);
  assert.deepEqual(h.on(), [3]);
});
