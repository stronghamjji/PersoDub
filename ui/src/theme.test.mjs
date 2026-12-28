// Light or dark (owner, 2026-11-24): dark unless light was picked, kept in
// localStorage, stamped on <html data-theme>, and told to the shell so the
// window's own title bar follows.
//
// Run with: node --test ui/src/theme.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { initialTheme, applyTheme, THEME_KEY } from "./theme.mjs";

test("dark unless light was stored", () => {
  assert.equal(initialTheme(null), "dark");
  assert.equal(initialTheme("dark"), "dark");
  assert.equal(initialTheme("light"), "light");
  assert.equal(initialTheme("weird"), "dark");
});

test("applying dark stamps the page, stores it and tells the shell once", () => {
  const doc = { documentElement: { dataset: {} } };
  const storage = { setItem(k, v) { this[k] = v; } };
  const told = [];
  applyTheme("dark", { doc, storage, shell: { setTheme: (n) => told.push(n) } });
  assert.equal(doc.documentElement.dataset.theme, "dark");
  assert.equal(storage[THEME_KEY], "dark");
  assert.deepEqual(told, ["dark"]);
});

test("a browser with no shell or no storage still switches", () => {
  const doc = { documentElement: { dataset: {} } };
  const storage = { setItem() { throw new Error("blocked"); } };
  applyTheme("light", { doc, storage, shell: null });
  assert.equal(doc.documentElement.dataset.theme, "light");
});
