// What a Settings pick button and its list show, read off the <select> behind them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickView } from "./plainPick.mjs";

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
