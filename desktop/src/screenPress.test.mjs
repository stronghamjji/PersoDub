// The shell's own screens record their presses (screens/press.js).
// Run with: node --test desktop/src/screenPress.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { cleanEvents } from "./events.js";

const dir = join(import.meta.dirname, "..", "screens");

test("every button, link and fold on a shell screen has a name of its own, and the screen loads press.js", () => {
  const names = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".html"))) {
    const html = readFileSync(join(dir, file), "utf8");
    const pressable = html.match(/<(button|a|summary)\b[^>]*>/g) || [];
    for (const tag of pressable) {
      const name = tag.match(/\bdata-press="([a-z][a-z0-9_]{0,39})"/)?.[1];
      assert.ok(name, `${file}: ${tag} has no data-press name`);
      names.push(name);
    }
    if (pressable.length) assert.match(html, /<script src="press\.js" data-screen="[a-z0-9_]{1,32}"><\/script>/, file);
  }
  assert.equal(new Set(names).size, names.length, "a name used twice");
});

test("a press sends its name, the screen and the moment, and a press on nothing named sends nothing", () => {
  const sent = [];
  let onClick;
  vm.runInNewContext(readFileSync(join(dir, "press.js"), "utf8"), {
    Date,
    window: { persodubShell: { sendEvents: async (list) => { sent.push(...list); } } },
    document: { currentScript: { dataset: { screen: "start" } }, addEventListener: (type, fn) => { if (type === "click") onClick = fn; } },
  });
  const named = { dataset: { press: "start_go" } };
  onClick({ target: { closest: (sel) => (sel === "[data-press]" ? named : null) } });  // the line, or a word inside it
  onClick({ target: { closest: () => null } });                                         // the box around it
  assert.equal(sent.length, 1);
  assert.deepEqual({ name: sent[0].name, screen: sent[0].screen }, { name: "start_go", screen: "start" });
  assert.equal(cleanEvents(sent).length, 1);   // the shape the shell keeps
});
