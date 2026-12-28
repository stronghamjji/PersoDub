// Run with: node --test desktop/src/shortcuts.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { blockedKey } from "./shortcuts.js";

const down = (key, mods = {}) => ({ type: "keyDown", key, control: false, meta: false, shift: false, alt: false, ...mods });

test("the keys that closed, reloaded, zoomed or opened the tools are swallowed on each system", () => {
  for (const key of ["w", "W", "r", "R", "=", "+", "-", "_", "0"]) {
    assert.equal(blockedKey(down(key, { meta: true }), "darwin"), true, `Cmd+${key}`);
    assert.equal(blockedKey(down(key, { control: true }), "win32"), true, `Ctrl+${key}`);
  }
  assert.equal(blockedKey(down("r", { meta: true, shift: true }), "darwin"), true, "Cmd+Shift+R");
  assert.equal(blockedKey(down("i", { meta: true, alt: true }), "darwin"), true, "Cmd+Alt+I");
  assert.equal(blockedKey(down("i", { control: true, shift: true }), "win32"), true, "Ctrl+Shift+I");
  assert.equal(blockedKey(down("f", { meta: true, control: true }), "darwin"), true, "Ctrl+Cmd+F");
  for (const key of ["F5", "F11", "F12"]) {
    assert.equal(blockedKey(down(key), "win32"), true, key);
    assert.equal(blockedKey(down(key), "darwin"), true, key);
  }
});

test("the page's own keys and the other system's modifier go through", () => {
  for (const key of ["c", "v", "z", "a", "s", "i", "f"]) {
    assert.equal(blockedKey(down(key, { meta: true }), "darwin"), false, `Cmd+${key}`);
    assert.equal(blockedKey(down(key, { control: true }), "win32"), false, `Ctrl+${key}`);
  }
  assert.equal(blockedKey(down("w", { control: true }), "darwin"), false, "Ctrl+W on a Mac is not the close key");
  assert.equal(blockedKey(down("w", { meta: true }), "win32"), false, "Win+W is not the close key");
  assert.equal(blockedKey(down("w"), "win32"), false, "a bare w types");
  assert.equal(blockedKey(down("Backspace"), "win32"), false);
  assert.equal(blockedKey(down("Escape"), "darwin"), false);
  assert.equal(blockedKey(down("ArrowLeft", { alt: true }), "win32"), false, "Alt+Left never navigated here");
  assert.equal(blockedKey({ type: "keyUp", key: "w", meta: true }, "darwin"), false, "only the press is swallowed");
});

// A real Cmd+Option+I on a Mac gives "ˆ" as its key, not "i" (H50, 2026-11-29).
test("a letter Option or an input source turned into another is still known by its physical key", () => {
  const mac = (key, code, mods) => blockedKey({ ...down(key, { meta: true, ...mods }), code }, "darwin");
  assert.equal(mac("ˆ", "KeyI", { alt: true }), true, "Cmd+Option+I");
  assert.equal(mac("Dead", "KeyI", { alt: true }), true, "Cmd+Option+I as a dead key");
  assert.equal(mac("ㄱ", "KeyR", {}), true, "Cmd+R on the Korean input source");
  assert.equal(mac("ㅈ", "KeyW", {}), true, "Cmd+W on the Korean input source");
  assert.equal(mac("ƒ", "KeyF", { control: true, alt: true }), true, "Ctrl+Cmd+Option+F");
  assert.equal(mac("∆", "KeyJ", { alt: true }), false, "Cmd+Option+J opens nothing here");
  assert.equal(mac("ç", "KeyC", { alt: true }), false, "Cmd+Option+C opens nothing here");
  // A plain letter is read as typed: on a French keyboard the physical W key is Z, and Cmd+Z still undoes.
  assert.equal(mac("z", "KeyW", {}), false, "Cmd+Z on AZERTY");
});
