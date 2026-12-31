// A guard on what the app records. A step the app sends whose name, or one of whose properties, is not in the
// record server's list (relay/events-logic.js STEPS) is dropped there without a word: no error anywhere, the
// chart is just empty. Found by hand again and again; this fails the build when the app and the list part.
// Run with: node --test desktop/src/recordNames.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { STEPS } from "../../relay/events-logic.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url)).replace(/\\/g, "/");
const read = (rel) => readFileSync(ROOT + rel, "utf8");
const list = (dir, ok) => readdirSync(ROOT + dir).filter(ok).map((n) => `${dir}/${n}`);

const SOURCES = [
  ...list("ui/src", (n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs")),
  ...list("desktop/src", (n) => n.endsWith(".js")),
  "desktop/main.js",
].sort();

const HOW = "The app sends this, but relay/events-logic.js STEPS has no such entry, so the record server drops it without a word. "
  + "Put it in STEPS (name, properties, and the words a property may be) in the same change, and in desktop/src/events.js's filter if it needs a new shape.";

// Steps the app sends that are not in STEPS on purpose. The shell's own boxes (a system dialog's two buttons), pressed
// where the page cannot see them: no screen, no chart, only the shell log reads them.
const NOT_IN_STEPS = {
  vc_runtime_download: "the system's dialog before the Visual C++ runtime is fetched (desktop/src/packIpc.js); not charted",
  vc_runtime_not_now: "the same dialog, its other button; not charted",
  update_lock_anyway: "the system's dialog when Claude holds the install folder (desktop/src/updateFlow.js); not charted",
  update_lock_not_now: "the same dialog, its other button; not charted",
};

// Calls with a part this scan cannot read (a spread of something a function returns): `file name`, and what the
// spread brings. The literal keys beside it are checked; the spread's are the function's own test's to check.
const UNREADABLE = {
  "ui/src/agentStrip.mjs dub_started": "startedFromJob, ui/src/dubTrack.test.mjs",
  "ui/src/agentStrip.mjs tool_started": "voiceProps, ui/src/jobWatch.test.mjs",
  "ui/src/app.mjs dub_started": "startedFromForm / startedFromJob, ui/src/dubTrack.test.mjs",
  "ui/src/app.mjs dub_not_started": "refusedProps, ui/src/dubTrack.test.mjs",
  "ui/src/dubTrack.mjs dub_stage": "who: the Claude's client word when there is one",
  "ui/src/jobWatch.mjs dub_started": "startedFromJob, ui/src/dubTrack.test.mjs",
  "ui/src/jobWatch.mjs tool_started": "voiceProps, ui/src/jobWatch.test.mjs",
  "ui/src/jobWatch.mjs tool_finished": "voiceProps, ui/src/jobWatch.test.mjs",
  "ui/src/voiceScreen.mjs tool_started": "voiceProps, ui/src/jobWatch.test.mjs",
  "desktop/src/events.js app_quit": "the props the quit is given (desktop/main.js: signed_in)",
  "desktop/src/usageIpc.js dub_finished": "dubFinishedProps, desktop/src/usageIpc.test.mjs",
  "ui/src/draftImport.mjs link_fetched": "linkFetchedProps, ui/src/dubTrack.test.mjs",
  "ui/src/eraseScreen.mjs link_fetched": "linkFetchedProps, ui/src/dubTrack.test.mjs",
  "ui/src/newProject.mjs link_fetched": "linkFetchedProps, ui/src/dubTrack.test.mjs",
  "ui/src/draftSetup.mjs dub_not_started": "refusedProps, ui/src/dubTrack.test.mjs",
  "ui/src/outsideAsks.mjs outside_ask_shown": "who(ask): the client word, ui/src/outsideAsks.test.mjs",
  "ui/src/outsideAsks.mjs outside_ask_answered": "who(ask): the client word, ui/src/outsideAsks.test.mjs",
  "ui/src/scriptTable.mjs lines_remade": "a computed key (voice or translator by what), ui/src/scriptTable.test.mjs",
};

// --- reading the calls ---------------------------------------------------------------------------------

/** The text of the argument list that opens at `open` (the "(" of a call), and where it ends. */
function balanced(src, open) {
  let depth = 0, quote = "";
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
    if (`"'\``.includes(c)) quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth === 0) return src.slice(open + 1, i);
  }
  return "";
}

/** The elements of an object literal's body at its own depth: [{key, value}] and, for a spread, {spread}. */
function members(body) {
  const out = [];
  let depth = 0, quote = "", from = 0;
  const cut = (end) => {
    const part = body.slice(from, end).trim();
    from = end + 1;
    if (!part) return;
    if (part.startsWith("...")) return out.push({ spread: part.slice(3).trim() });
    const m = /^(?:"([^"]+)"|([A-Za-z_$][\w$]*))\s*(?::([\s\S]*))?$/.exec(part);
    if (!m) return out.push({ spread: part });   // [computed]: or a method: not readable
    out.push({ key: m[1] ?? m[2], value: m[3] === undefined ? undefined : m[3].trim() });
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
    if (`"'\``.includes(c)) quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) cut(i);
  }
  cut(body.length);
  return out;
}

/** The two object bodies of "(cond ? { ... } : { ... })", or null when the text is not that. */
function branches(text) {
  const t = text.trim();
  if (!t.startsWith("(") || !t.endsWith(")")) return null;
  const inner = t.slice(1, -1);
  const q = inner.indexOf("?");
  if (q < 0) return null;
  const first = inner.indexOf("{", q);
  if (first < 0 || inner.slice(q + 1, first).trim()) return null;
  const a = balanced(inner.slice(first), 0) ?? "";
  const rest = inner.slice(first + a.length + 2).trim();
  if (!rest.startsWith(":")) return null;
  const second = rest.slice(1).trim();
  return second.startsWith("{") ? [a, balanced(second, 0)] : null;
}

/** Every record("name", {...}) / track("name", {...}) in `src`: {name, keys: [{key, value}], unreadable: [text]}. */
function calls(rel, src) {
  const found = [];
  for (const m of src.matchAll(/(?<![\w$.])(?:record|recordStep|track|events\.track)\??\.?\(\s*"([a-z][a-z0-9_]*)"\s*([,)])/g)) {
    const open = src.indexOf("(", m.index);
    const arg = balanced(src, open).replace(/^\s*"[^"]+"\s*,?/, "").trim();
    const entry = { rel, name: m[1], keys: [], unreadable: [] };
    if (arg.startsWith("{")) {
      for (const el of members(balanced(arg, 0))) {
        if (el.spread !== undefined) {
          // A spread of a conditional of literal objects, ...(cond ? { a } : { b }), is read as the keys of both.
          const objects = branches(el.spread);
          if (objects) for (const o of objects) for (const inner of members(o)) inner.spread === undefined ? entry.keys.push(inner) : entry.unreadable.push(inner.spread);
          else entry.unreadable.push(el.spread);
        } else entry.keys.push(el);
      }
    } else if (arg) entry.unreadable.push(arg);
    found.push(entry);
  }
  // A step named by a choice of two ("cond ? "a" : "b""): both names, no properties.
  for (const m of src.matchAll(/(?<![\w$.])(?:record|track)\(\s*[^"'`(),]+\?\s*"([a-z][a-z0-9_]*)"\s*:\s*"([a-z][a-z0-9_]*)"\s*\)/g)) {
    for (const name of [m[1], m[2]]) found.push({ rel, name, keys: [], unreadable: [] });
  }
  return found;
}

const ALL = SOURCES.flatMap((rel) => calls(rel, read(rel)));

// The word a property's value is, when it is only literal words: "a", or `cond ? "a" : "b"`.
function literalWords(value) {
  if (value === undefined) return null;
  const only = /^"([^"]*)"$/.exec(value);
  if (only) return [only[1]];
  const pick = /^[^"'`]+\?\s*"([^"]*)"\s*:\s*"([^"]*)"$/.exec(value);
  return pick ? [pick[1], pick[2]] : null;
}

// --- the checks ----------------------------------------------------------------------------------------

test("the scan reads the app's calls at all", () => {
  assert.ok(ALL.length > 80, `only ${ALL.length} calls read`);
  for (const name of ["dub_started", "tool_finished", "app_launch", "key_saved"]) assert.ok(ALL.some((c) => c.name === name), name);
});

test("every step the app sends is in the record server's list", () => {
  const missing = ALL.filter((c) => !Object.hasOwn(STEPS, c.name) && !Object.hasOwn(NOT_IN_STEPS, c.name));
  assert.deepEqual(missing.map((c) => `${c.rel}: ${c.name}`), [], HOW);
  const stale = Object.keys(NOT_IN_STEPS).filter((n) => !ALL.some((c) => c.name === n));
  assert.deepEqual(stale, [], "an exception that no call needs any more: take it out of NOT_IN_STEPS");
});

test("every property a step is sent with is on that step's list, and a fixed word is one the list holds", () => {
  const bad = [];
  for (const c of ALL) {
    const list = STEPS[c.name];
    if (!list) continue;
    for (const { key, value } of c.keys) {
      if (!Object.hasOwn(list, key)) { bad.push(`${c.rel}: ${c.name} sends "${key}", which STEPS.${c.name} does not have`); continue; }
      const words = Array.isArray(list[key]) ? literalWords(value) : null;
      for (const w of words || []) if (!list[key].includes(w)) bad.push(`${c.rel}: ${c.name}.${key} is sent as "${w}", which STEPS.${c.name}.${key} does not list`);
    }
  }
  assert.deepEqual(bad, [], HOW);
});

test("a call this scan cannot read to the end is written down", () => {
  const seen = new Set(ALL.filter((c) => c.unreadable.length && Object.hasOwn(STEPS, c.name)).map((c) => `${c.rel} ${c.name}`));
  assert.deepEqual([...seen].filter((k) => !(k in UNREADABLE)), [],
    "a record call with a spread this scan cannot read: list it in UNREADABLE here with where its keys are tested");
  assert.deepEqual(Object.keys(UNREADABLE).filter((k) => !seen.has(k)), [], "a line of UNREADABLE no call needs any more");
});

test("the links that are a step beside their press are steps the server lists", () => {
  const body = /const LINK_STEPS = \{([\s\S]*?)\n\};/.exec(read("ui/src/events.mjs"))[1];
  const links = [...body.matchAll(/(\w+):\s*\["(\w+)",\s*\{([^}]*)\}\]/g)];
  assert.ok(links.length >= 4);
  for (const [, link, step, props] of links) {
    assert.ok(Object.hasOwn(STEPS, step), `LINK_STEPS.${link}: ${step} is not in STEPS. ${HOW}`);
    for (const [, key, word] of props.matchAll(/(\w+):\s*"([^"]+)"/g)) {
      assert.ok(Object.hasOwn(STEPS[step], key), `LINK_STEPS.${link}: ${step} has no "${key}"`);
      if (Array.isArray(STEPS[step][key])) assert.ok(STEPS[step][key].includes(word), `LINK_STEPS.${link}: ${step}.${key} does not list "${word}"`);
    }
  }
});

test("a step's names and properties are in the shapes the shell and the server take, and none has more properties than the shell keeps", () => {
  const shell = read("desktop/src/events.js");
  const max = Number(/const MAX_PROPS = (\d+);/.exec(shell)[1]);
  const widest = Math.max(...Object.values(STEPS).map((p) => Object.keys(p).length));
  for (const [name, props] of Object.entries(STEPS)) {
    assert.match(name, /^[a-z][a-z0-9_]{0,39}$/, name);
    const keys = Object.keys(props);
    assert.ok(keys.length <= max, `${name} has ${keys.length} properties and the shell keeps ${max}: the rest are dropped before they leave the computer (desktop/src/events.js MAX_PROPS)`);
    for (const k of keys) {
      assert.match(k, /^[a-z][a-z0-9_]{0,23}$/, `${name}.${k}`);
      if (Array.isArray(props[k])) for (const w of props[k]) assert.match(w, /^[a-z0-9][a-z0-9_.-]{0,31}$/, `${name}.${k} word "${w}"`);
    }
  }
  assert.equal(widest, max, "the widest step fills the shell's limit exactly (dub_finished): a property more is lost, so MAX_PROPS and STEPS are raised together");
});

test("the tools a user's own Claude can ask the window about, and the Claudes it names, are the same words in the app and the record server", () => {
  const words = (src) => [...src.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort();
  const server = read("relay/events-logic.js");
  const outside = /const OUTSIDE_TOOLS = \[([^\]]*)\]/.exec(server)[1];
  const engine = /^TOOLS = \{([^}]*)\}/m.exec(read("app/api/outside.py"))[1];
  assert.deepEqual(words(outside), words(engine), "app/api/outside.py TOOLS and relay/events-logic.js OUTSIDE_TOOLS");
  const clients = words(/const CLIENTS = \[([^\]]*)\]/.exec(server)[1]);
  assert.deepEqual(words(/export const CLIENTS = new Set\(\[([^\]]*)\]/.exec(read("desktop/src/analytics.js"))[1]), clients, "desktop/src/analytics.js CLIENTS");
  assert.deepEqual(words(/CLIENTS = \(([^)]*)\)/.exec(read("app/api/_launch.py"))[1]), clients, "app/api/_launch.py CLIENTS");
  const py = read("app/mcp_server.py");
  const named = [...new Set([...words(/CLIENT_WORDS = \{([^}]*)\}/.exec(py)[1]).filter((w) => w.startsWith("claude_")),
    ...[.../def client_word[\s\S]*?\n\n\n/.exec(py)[0].matchAll(/return "([a-z_]+)"/g)].map((m) => m[1]), "other"])].sort();
  assert.deepEqual(named, clients, "app/mcp_server.py client_word");
});
