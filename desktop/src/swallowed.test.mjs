import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// A failure must not vanish: an empty `catch {}` or a `.catch(() => {})` / `() => null` leaves nothing to read when it
// matters. They are counted per file and may not grow. A new one: log in it (shellLog in the shell), or when the
// silence is right (a best-effort cleanup) raise the file's number in swallow_allowlist.json and say why beside it.
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const ALLOWED = JSON.parse(readFileSync(join(HERE, "swallow_allowlist.json"), "utf8"));
const SILENT = new RegExp([
  String.raw`catch\s*(?:\([^)]*\))?\s*\{(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*\}`,
  String.raw`\.catch\(\s*\(\s*\w*\s*\)\s*=>\s*(?:\{(?:\s|\/\*[\s\S]*?\*\/)*\}|null|undefined)\s*\)`,
].join("|"), "g");

function counts(dir) {
  const out = {};
  for (const name of readdirSync(join(ROOT, dir))) {
    if (!/\.m?js$/.test(name) || /\.test\.m?js$/.test(name)) continue;
    const n = (readFileSync(join(ROOT, dir, name), "utf8").match(SILENT) || []).length;
    if (n) out[`${dir}/${name}`] = n;
  }
  return out;
}

test("no file swallows more failures than the allow list says", () => {
  const found = { ...counts("desktop/src"), ...counts("ui/src") };
  const grew = Object.entries(found).filter(([f, n]) => n > (ALLOWED[f] ?? 0)).map(([f, n]) => `${f}: ${n} now, ${ALLOWED[f] ?? 0} allowed`);
  const shrank = Object.entries(ALLOWED).filter(([f, n]) => (found[f] ?? 0) < n).map(([f, n]) => `${f}: ${found[f] ?? 0} now, ${n} listed`);
  assert.deepEqual(grew, [], "A catch that is new and says nothing: log in it, or if it may stay quiet raise its number in desktop/src/swallow_allowlist.json");
  assert.deepEqual(shrank, [], "Fewer than the allow list says: lower the numbers in desktop/src/swallow_allowlist.json");
});
