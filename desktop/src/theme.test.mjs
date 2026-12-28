// The shell's half of light/dark (owner, 2026-11-24): the page picks, the
// shell keeps the pick in a file so the next launch's window and waiting
// screens open in it, and paints the window frame in its colours.
//
// Run with: node --test desktop/src/theme.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readTheme, writeTheme, frameColors } from "./theme.js";

// Dark is what a first launch opens in (ui/src/theme.mjs).
test("no file, or anything but light, reads as dark", () => {
  const dir = mkdtempSync(join(tmpdir(), "theme-"));
  assert.equal(readTheme(dir), "dark");
  writeFileSync(join(dir, "theme"), "purple");
  assert.equal(readTheme(dir), "dark");
});

test("dark written is dark read", () => {
  const dir = mkdtempSync(join(tmpdir(), "theme-"));
  writeTheme(dir, "dark");
  assert.equal(readTheme(dir), "dark");
  writeTheme(dir, "light");
  assert.equal(readTheme(dir), "light");
});

test("frame colours are Perso's measured grounds", () => {
  assert.deepEqual(frameColors("light"), { background: "#ffffff", symbol: "#0f131d" });
  assert.deepEqual(frameColors("dark"), { background: "#16191f", symbol: "#ededf0" });
  assert.deepEqual(frameColors("x"), frameColors("light"));
});
