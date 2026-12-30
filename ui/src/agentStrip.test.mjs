// The Dub Agent strip talks to a page, a server and a stream, so the tests hand
// it a paper-thin page: elements that are plain objects, a $ that makes more of
// them, a document that creates them, a localStorage that is a Map and a fetch
// that answers from a script -- including the chat's line-per-event body, which
// is handed over a chunk at a time the way the real one arrives.
//
// What is asserted is what the user would see: the words each login state puts
// under a name, a row of the picker, the chip that counts a run of edits, the
// four parts of the strip coming up one by one (and one broken part leaving the
// other three alone), a pick surviving to localStorage, the body of the message
// that goes to /api/agent/chat with the open job's id in it, and Stop.
//
// The numbers and the wording are not this file's opinion: every assertion below
// was first run against static/index.html's own copy of this code as it stood at
// HEAD (`git show HEAD:static/index.html`, the strip's <script type="module">
// block, wrapped in a function against this same fake page) and matched there
// before the code moved out. A word that changes has to change on purpose.
//
// Run with: node --test ui/src/agentStrip.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { initAgentStripUi, loginWords, loginKnown, labelFor, aliasOf, modelName, chipText,
         menuRow, replyHtml } from "./agentStrip.mjs";

function makeEl(id) {
  const el = {
    id, textContent: "", type: "", title: "", value: "",
    placeholder: "", disabled: false, hidden: false, scrollTop: 0,
    scrollHeight: 0, focused: false,
    style: {}, dataset: {}, attrs: {}, classes: new Set(), listeners: {},
    children: [],
    set innerHTML(v) { this.html = v; if (!v) this.children = []; },
    // Children are part of it, as on a page: the picker keeps rows that read the same.
    get innerHTML() { return this.html || this.children.map((c) => JSON.stringify([c.tag, c.className, c.textContent, c.disabled, c.attrs]) + c.innerHTML).join(""); },
    querySelector(sel) { return this.qs1 && this.qs1[sel] ? this.qs1[sel] : null; },
    querySelectorAll(sel) {
      if (sel !== ".chip:not(.chip-done)") throw new Error(`unexpected query ${sel}`);
      return this.children.filter((c) => String(c.className).includes("chip")
                                      && !String(c.className).includes("chip-done"));
    },
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    appendChild(kid) { kid.parent = this; this.children.push(kid); return kid; },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = []; kids.forEach((k) => this.appendChild(k)); },
    // The thinking dots are taken off the page, not just marked: the log's own
    // children are read back below, and a removed node is not on screen.
    remove() {
      this.removed = true;
      if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    },
    contains(node) { return this.children.includes(node); },
    focus() { this.focused = true; },
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
    async fire(ev, arg) { for (const fn of [...(this.listeners[ev] || [])]) await fn(arg); },
  };
  // className and classList are two views of one thing, as they are in a
  // browser: the chip is given its class as a word and ticked off as a list.
  Object.defineProperty(el, "className", {
    get() { return [...el.classes].join(" "); },
    set(v) { el.classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
  });
  el.classList = {
    add(...c) { for (const x of c) el.classes.add(x); },
    remove(...c) { for (const x of c) el.classes.delete(x); },
    contains(c) { return el.classes.has(c); },
    toggle(c, on) {
      const want = on === undefined ? !el.classes.has(c) : on;
      if (want) el.classes.add(c); else el.classes.delete(c);
      return want;
    },
  };
  // The chip's mark is looked up by selector. A chip writes it as part of its
  // own HTML, so the fake hands back the same node every time it is asked for.
  el.qs1 = {
    get ".chip-mark"() {
      if (!el.innerHTML.includes("chip-mark")) return null;
      return (el.mark ||= { innerHTML: el.innerHTML });
    },
  };
  return el;
}

/** The words of a node and everything under it -- what the user reads. */
function words(node) {
  if (node.nodeValue !== undefined) return node.nodeValue;
  const own = node.textContent || "";
  return own + node.children.map(words).join("");
}

/** A page, a fetch log, and the globals the strip reads. */
function harness({ agents = [], stored = {}, screen = "done", jobId = "job-1",
                   chat = null, breakPicker = false, models = [], jobs = [] } = {}) {
  const els = new Map();
  const $ = (id) => {
    if (!els.has(id)) {
      const el = makeEl(id);
      // As the page ships them (static/index.html): three of the nine start
      // hidden, and the picker opening at all depends on it.
      el.hidden = ["assistantState", "assistantMenu", "assistantFold"].includes(id);
      els.set(id, el);
    }
    return els.get(id);
  };
  if (breakPicker) {
    // The one thing the picker does that can throw: writing its own label.
    Object.defineProperty($("assistantModelLabel"), "textContent", {
      set() { throw new Error("no label"); }, get() { return ""; },
    });
  }
  const log = { calls: [], emitted: [], errors: [], timers: [], steps: [],
                stored: new Map(Object.entries(stored)) };

  const real = { document: globalThis.document, localStorage: globalThis.localStorage,
                 MutationObserver: globalThis.MutationObserver,
                 setTimeout: globalThis.setTimeout,
                 clearTimeout: globalThis.clearTimeout,
                 console: globalThis.console };
  const docListeners = {};
  const body = makeEl("body");
  body.dataset.screen = screen;
  globalThis.document = {
    body,
    activeElement: null,
    createElement: (tag) => { const e = makeEl(tag); e.tag = tag; return e; },
    createTextNode: (t) => ({ nodeValue: t }),
    addEventListener(ev, fn) { (docListeners[ev] ||= []).push(fn); },
  };
  log.fireDoc = async (ev, arg) => {
    for (const fn of docListeners[ev] || []) await fn(arg);
  };
  globalThis.localStorage = {
    getItem: (k) => (log.stored.has(k) ? log.stored.get(k) : null),
    setItem: (k, v) => log.stored.set(k, String(v)),
    removeItem: (k) => log.stored.delete(k),
  };
  // The strip watches document.body for a screen change; nothing here changes
  // the screen behind its back, so the callback is only held.
  globalThis.MutationObserver = class {
    constructor(fn) { log.observer = fn; }
    observe(el, opts) { log.observed = [el.id, opts]; }
  };
  // Held rather than run: the 1.2s second look at the logins and the 12s "still
  // working" line would otherwise fire long after the test is over.
  globalThis.setTimeout = (fn) => { log.timers.push(fn); return log.timers.length; };
  globalThis.clearTimeout = () => {};
  globalThis.console = { ...real.console, error: (...a) => log.errors.push(a) };
  log.restore = () => {
    globalThis.document = real.document;
    globalThis.localStorage = real.localStorage;
    globalThis.MutationObserver = real.MutationObserver;
    globalThis.setTimeout = real.setTimeout;
    globalThis.clearTimeout = real.clearTimeout;
    globalThis.console = real.console;
  };

  let refuseLogin = false;
  const fetch = async (url, init = {}) => {
    log.calls.push({ url, method: init.method || "GET", body: init.body,
                     headers: init.headers, signal: init.signal });
    if (url.startsWith("/api/agent/status")) {
      return { ok: true, json: async () => ({ agents }) };
    }
    if (url === "/api/agent/chat") {
      if (!chat) throw new Error("no chat scripted");
      return chat;
    }
    if (url === "/api/agent/login" && refuseLogin) return { ok: false, json: async () => ({}) };
    if (url === "/api/models") return { ok: true, json: async () => ({ models }) };
    if (url === "/api/dub/jobs") return { ok: true, json: async () => ({ jobs: typeof jobs === "function" ? jobs() : jobs }) };
    return { ok: true, json: async () => ({}) };
  };

  initAgentStripUi({
    $, fetch,
    getScreen: () => document.body.dataset.screen,
    // A test opens another project by naming it here.
    getJobId: () => ("jobId" in log ? log.jobId : jobId),
    emit: (name) => log.emitted.push(name),
    record: (name, props) => log.steps.push([name, props]),
  });
  return { $, log, body, refuseLogin: () => { refuseLogin = true; } };
}

/** Let every promise the strip started settle. */
async function flush(times = 20) {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

/** A chat response whose body hands over one JSON event per line. */
function stream(events, { tail = null } = {}) {
  const enc = new TextEncoder();
  const chunks = events.map((e) => enc.encode(JSON.stringify(e) + "\n"));
  let i = 0;
  return {
    ok: true,
    body: {
      getReader: () => ({
        read: async () => {
          if (i < chunks.length) return { value: chunks[i++], done: false };
          return tail ? tail() : { value: undefined, done: true };
        },
      }),
    },
  };
}

/**
 * A chat response the test hands events to one at a time, so a turn can be read
 * WHILE a call is still out -- which is when the chip says how far in it is.
 * `stream` above cannot: it has every event before the strip asks for the first.
 */
function heldStream() {
  const enc = new TextEncoder();
  const waiting = [];   // reads the strip has made and nothing has answered yet
  const ready = [];     // events sent before the strip asked for them
  const hand = (chunk) => (waiting.length ? waiting.shift()(chunk) : ready.push(chunk));
  return {
    ok: true,
    body: {
      getReader: () => ({
        read: () => new Promise((resolve) => {
          if (ready.length) resolve(ready.shift());
          else waiting.push(resolve);
        }),
      }),
    },
    send: (ev) => hand({ value: enc.encode(JSON.stringify(ev) + "\n"), done: false }),
    end: () => hand({ value: undefined, done: true }),
  };
}

/** Type a message and press Enter, the way the user starts a turn. */
async function say(h, text) {
  h.$("assistantInput").value = text;
  await h.$("assistantInput").fire("keydown", { key: "Enter", isComposing: false,
                                                keyCode: 13, preventDefault() {} });
  await flush(60);
}

/** The chips on screen: what each says, and whether it is still spinning. */
function chips(h) {
  return h.$("assistantLog").children
    .filter((c) => String(c.className).includes("chip"))
    .map((c) => ({ text: words(c), running: !String(c.className).includes("chip-done") }));
}

// The events the server sends per tool call (app/agents/claude.py, codex.py).
const EDIT = (line) => ({ kind: "progress", label: "Rewriting a line", line,
                          tool: "edit_script_line" });
const LANDED = { kind: "progress", done: true };

const CLAUDE = { id: "claude", name: "Claude", installed: true, supported: true,
                 models: ["opus", "sonnet"], logged_in: true, account: "me@example.com" };
const CODEX = { id: "codex", name: "Codex", installed: true, supported: true,
                models: ["gpt"], logged_in: false, login_command: "codex login" };

// -- the pure helpers -----------------------------------------------------

test("what a row says under a name, in every login state", () => {
  // Not asked yet, not installed, not supported: silence, never "signed out".
  assert.equal(loginWords(null), "");
  assert.equal(loginWords({ installed: true, supported: true, logged_in: null }), "");
  assert.equal(loginWords({ installed: false, supported: true, logged_in: true }), "");
  assert.equal(loginWords({ installed: true, supported: false, logged_in: true }), "");
  assert.equal(loginKnown({ installed: true, supported: true, logged_in: false }), true);

  assert.equal(loginWords(CLAUDE), "signed in as me@example.com");
  assert.equal(loginWords({ ...CLAUDE, account: "" }), "signed in");
  // A service's name is not an account: "signed in as claude.ai" said nothing
  // the row's own name had not (user, 2026-09-10). An address is.
  assert.equal(loginWords({ ...CLAUDE, account: "claude.ai" }), "signed in");
  assert.equal(loginWords({ ...CLAUDE, account: "ChatGPT" }), "signed in");
  assert.equal(loginWords(CODEX), "not signed in");
  assert.equal(loginWords({ ...CODEX, login_command: "" }), "not signed in");
});

test("the picker's label names the assistant and the model actually served", () => {
  const chosen = { agent: "claude", model: "opus", name: "Claude" };
  assert.equal(labelFor({ agent: "" }, [], ""), "Model");
  assert.equal(labelFor(chosen, [CLAUDE], ""), "Claude · Opus");
  // The list has not come back: the name saved with the pick stands in.
  assert.equal(labelFor(chosen, [], ""), "Claude · Opus");
  assert.equal(labelFor({ agent: "claude", model: "opus" }, [], ""), "claude · Opus");
  // What the CLI said it ran wins over what was asked for -- and it is said
  // in the CLI's own words, version and all. The alias is all the picker can
  // offer, because neither CLI will list what it has; the id is what comes
  // back once something has actually answered (user, 2026-09-11).
  assert.equal(labelFor(chosen, [CLAUDE], "claude-haiku-4-5-20251001"), "Claude · Haiku 4.5");
  assert.equal(labelFor(chosen, [CLAUDE], "claude-opus-5"), "Claude · Opus 5");
  assert.equal(labelFor({ agent: "codex", model: "" }, [CODEX], "gpt-5.6-sol"), "Codex · gpt-5.6-sol");
  assert.equal(labelFor({ agent: "codex", model: "" }, [CODEX], ""), "Codex");

  assert.equal(aliasOf("claude-opus-4-6-20260514"), "opus");
  assert.equal(aliasOf("gpt-5"), "");
  assert.equal(aliasOf(null), "");
});

// Anthropic spells its ids "claude-<family>-<version>"; everyone else spells
// them their own way and guessing would only get them wrong.
test("a model id is made readable without being rewritten", () => {
  assert.equal(modelName("claude-opus-5"), "Opus 5");
  assert.equal(modelName("claude-fable-5-1"), "Fable 5.1");
  // A date stamp on the end is not a version.
  assert.equal(modelName("claude-haiku-4-5-20251001"), "Haiku 4.5");
  // A family this app has no label for still reads as a name.
  assert.equal(modelName("claude-newthing-2"), "Newthing 2");
  assert.equal(modelName("claude-opus"), "Opus");
  // Anyone else's id is left exactly as they spell it.
  assert.equal(modelName("gpt-5.6-sol"), "gpt-5.6-sol");
  assert.equal(modelName("o3"), "o3");
  assert.equal(modelName(""), "");
  assert.equal(modelName(null), "");
});

test("a run of edits is one chip that lists its lines", () => {
  assert.equal(chipText("Reading the script", []), "Reading the script");
  assert.equal(chipText("Rewriting a line", [3]), "Rewriting line 3");
  assert.equal(chipText("Rewriting a line", [1, 3]), "Rewriting lines 1, 3");
  assert.equal(chipText("Remaking this line", [2]), "Remaking line 2");
});

test("the assistant's markdown comes back as three tags and nothing else", () => {
  assert.equal(replyHtml("**bold** and *slanted* and _also_ and `code`"),
    "<strong>bold</strong> and <em>slanted</em> and <em>also</em> and <code>code</code>");
  // Nothing an answer contains can become a tag of its own.
  assert.equal(replyHtml('<img src=x onerror="alert(1)">'),
    "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
});

test("a file name keeps its underscores, a link keeps its words, and a | table is a table (F-4, C-1)", () => {
  assert.equal(replyHtml("`여행_둘째날_영상.mp4` and 여행_둘째날_영상.mp4"),
    "<code>여행_둘째날_영상.mp4</code> and 여행_둘째날_영상.mp4");
  assert.equal(replyHtml("**`a_b_c.mp4`**"), "<strong><code>a_b_c.mp4</code></strong>");
  assert.equal(replyHtml("Saved [F_x_.srt](/Users/me/_work_/F_x_.srt)."),
    'Saved <span title="/Users/me/_work_/F_x_.srt">F_x_.srt</span>.');
  // An address with a space in it comes in angle brackets, and was shown as it came, "](<" and all (F56).
  assert.equal(replyHtml("[Saved](</Users/me/my clips/paris (no subtitles).mp4>). Next."),
    '<span title="/Users/me/my clips/paris (no subtitles).mp4">Saved</span>. Next.');
  assert.equal(replyHtml("[A](<C:\\x y\\a.mp4>) and [B](</b c.mp4>)"),
    '<span title="C:\\x y\\a.mp4">A</span> and <span title="/b c.mp4">B</span>');
  assert.equal(replyHtml("Here:\n| File | Size |\n|---|---|\n| `a_b.mp4` | 2 MB |\nThat is all."),
    "Here:<table><tr><th>File</th><th>Size</th></tr><tr><td><code>a_b.mp4</code></td><td>2 MB</td></tr></table>That is all.");
});

test("a row of the picker: the name, the reason, the tick and the chevron", () => {
  const real = globalThis.document;
  globalThis.document = {
    createElement: (tag) => { const e = makeEl(tag); e.tag = tag; return e; },
    createTextNode: (t) => ({ nodeValue: t }),
  };
  try {
    const plain = menuRow("Claude", { note: "not installed" });
    assert.equal(plain.type, "button");
    assert.equal(plain.className, "menu-item");
    assert.equal(plain.disabled, false);
    const [name, right] = plain.children;
    assert.equal(name.className, "menu-name");
    assert.equal(words(name), "Claude");
    assert.equal(right.className, "menu-right");
    // A note is text, never markup: a CLI's own words end up here.
    assert.equal(right.textContent, "not installed");
    assert.equal(right.innerHTML, "");

    const off = menuRow("Codex", { sub: "needs a newer version", disabled: true });
    assert.equal(off.disabled, true);
    assert.equal(words(off.children[0]), "Codexneeds a newer version");
    // The reason is an <em> under the name, built as text -- never as markup.
    assert.equal(off.children[0].children[1].tag, "em");
    assert.equal(off.children[0].children[1].innerHTML, "");

    assert.match(menuRow("Opus", { tick: true }).children[1].innerHTML,
      /^<span class="tick"><svg class="icon icon-sm"/);
    assert.match(menuRow("Claude", { chevron: true }).children[1].innerHTML,
      /^<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"\/><\/svg>$/);
  } finally {
    globalThis.document = real;
  }
});

// -- the strip, wired -----------------------------------------------------

test("the four parts come up: the state line, the picker, the input and the button", async () => {
  const h = harness({ agents: [CLAUDE, CODEX] });
  try {
    await flush();
    assert.equal(h.$("assistantState").textContent, "Claude · signed in as me@example.com");
    assert.equal(h.$("assistantModelLabel").textContent, "Claude · Opus");
    assert.equal(h.$("assistantGo").getAttribute("aria-label"), "Send");
    // Nothing typed yet, so there is nothing to send.
    assert.equal(h.$("assistantGo").disabled, true);
    // Nothing was remembered, so the strip opens open -- and says so both ways.
    assert.equal(h.$("assistantFold").getAttribute("aria-expanded"), "true");
    assert.equal(h.$("assistantFold").title, "Hide the conversation");
    assert.equal(h.log.stored.get("persodub.layout.agentOpen"), "1");
    assert.equal(h.$("assistantInput").placeholder, "Ask for anything");
    assert.equal(h.$("assistantInput").focused, true);
    // The strip follows the app's screens through document.body alone.
    // ...and the project that is open, the same way.
    assert.deepEqual(h.log.observed, ["body", { attributeFilter: ["data-screen", "data-job-id"] }]);
    assert.deepEqual(h.log.errors, []);
  } finally { h.log.restore(); }

  // Folded away, as it was left last time: the input row is on its own, so the
  // one line it has says what to ask for.
  const shut = harness({ agents: [CLAUDE], stored: { "persodub.layout.agentOpen": "0" } });
  try {
    await flush();
    assert.equal(shut.$("assistantInput").placeholder, "Ask for a fix");
    assert.equal(shut.$("assistantFold").getAttribute("aria-expanded"), "false");
  } finally { shut.log.restore(); }
});

test("a part that throws is said once and leaves the other three working", async () => {
  const h = harness({ agents: [CLAUDE], breakPicker: true });
  try {
    await flush();
    assert.equal(h.$("assistantState").textContent, "Claude · signed in as me@example.com");
    assert.equal(h.$("assistantInput").placeholder, "Ask for anything");
    assert.equal(h.$("assistantGo").title, "Send");
    // Said once, however many repaints ran -- and it names the part.
    const said = h.log.errors.filter((a) => String(a[0]).includes("picker"));
    assert.equal(said.length, 1);
    assert.equal(said[0][0], "Dub Agent: the picker failed");
  } finally { h.log.restore(); }
});

// A failed dub is when someone most wants to ask "why did this fail?", and a
// folder of videos can be handed over with no job open at all. Nothing in the
// strip is ever greyed out for the screen it is on (user, 2026-09-11).
test("a job that stopped early leaves the row open", async () => {
  const h = harness({ agents: [CLAUDE], screen: "failed" });
  try {
    await flush();
    assert.equal(h.$("assistantInput").disabled, false);
    assert.equal(h.$("assistantModelBtn").disabled, false);
    assert.notEqual(h.$("assistantInput").placeholder, "Nothing to fix");
  } finally { h.log.restore(); }
});

// It used to lock this one too, and the strip was off the page besides. A dub
// in progress is exactly when someone asks the assistant to stop it (user,
// 2026-09-09).
test("a dub in progress leaves the row open", async () => {
  const h = harness({ agents: [CLAUDE], screen: "running" });
  try {
    await flush();
    assert.equal(h.$("assistantInput").disabled, false);
    assert.equal(h.$("assistantModelBtn").disabled, false);
    assert.equal(h.$("assistantGo").getAttribute("aria-label"), "Send");
  } finally { h.log.restore(); }
});

test("picking a model writes the choice down, and a saved one is read back", async () => {
  const h = harness({ agents: [CLAUDE, CODEX] });
  try {
    await flush();
    const menu = h.$("assistantMenu");
    await h.$("assistantModelBtn").fire("click");
    await flush();
    assert.equal(menu.hidden, false);
    // A heading, then one row per assistant.
    assert.deepEqual(menu.children.slice(1).map((r) => words(r.children[0])),
      ["Claudesigned in as me@example.com", "Codexnot signed in"]);
    assert.deepEqual(menu.children.slice(1).map((r) => r.getAttribute("data-press")), ["agent_menu_agent_claude", "agent_menu_agent_codex"]);

    // Codex is signed out, so its row is greyed out and does not open
    // (user, 2026-09-10) -- picking one that cannot answer only moves the dead
    // end to the first thing typed.
    assert.equal(menu.children[2].disabled, true);

    // Into Claude, then its first model.
    await menu.children[1].fire("click", { stopPropagation() {} });
    // Back up and Claude's models have press names of their own, as Codex's do (G39).
    assert.equal(menu.children[0].dataset.press, "agent_menu_back");
    assert.match(menu.children[1].getAttribute("data-press"), /^agent_menu_model_\w/, "the model's own name, not one for every model");
    await menu.children[1].fire("click");
    assert.equal(JSON.parse(h.log.stored.get("persodub.assistantChoice")).agent, "claude");
    assert.equal(h.$("assistantModelLabel").textContent, "Claude · Opus");
    assert.equal(menu.hidden, true);
  } finally { h.log.restore(); }

  // The saved pick is what the next launch opens on.
  const back = harness({ agents: [CLAUDE, CODEX],
    stored: { "persodub.assistantChoice": '{"agent":"codex","model":"gpt","name":"Codex"}' } });
  try {
    await flush();
    assert.equal(back.$("assistantModelLabel").textContent, "Codex · gpt");
  } finally { back.log.restore(); }
});

test("the sign-in check's answer, the same as what the picker shows, leaves its rows in place, so a press as it lands counts", async () => {
  const h = harness({ agents: [CLAUDE, CODEX] });
  try {
    await flush();
    const menu = h.$("assistantMenu");
    await h.$("assistantModelBtn").fire("click");
    const row = menu.children[1];
    await flush();   // the check's answer is in, the menu drawn again
    assert.equal(menu.children[1], row, "the same row, not a new one in its place");
    await row.fire("click", { stopPropagation() {} });
    assert.equal(menu.children[0].dataset.press, "agent_menu_back", "the press on it opened Claude's models");
  } finally { h.log.restore(); }
});

test("a signed-in Codex lists its models by their own names, version and all", async () => {
  const codex = { ...CODEX, logged_in: true, login_command: "",
                  models: ["gpt-6-luna", "gpt-5.6-terra", "gpt-5.5"] };
  const h = harness({ agents: [CLAUDE, codex] });
  try {
    await flush();
    const menu = h.$("assistantMenu");
    await h.$("assistantModelBtn").fire("click");
    await flush();
    await menu.children[2].fire("click", { stopPropagation() {} });   // into Codex
    // Each row its model, not "Codex" four times (Mac tester, 2026-09-28).
    assert.deepEqual(menu.children.slice(1).map((r) => words(r.children[0])),
      ["gpt-6-luna", "gpt-5.6-terra", "gpt-5.5"]);
  } finally { h.log.restore(); }
});

test("the sign-in sentence goes away once Codex is signed in", async () => {
  const codex = { ...CODEX, login_command: "", models: [] };
  const h = harness({ agents: [CLAUDE, codex],
    stored: { "persodub.assistantChoice": '{"agent":"codex","model":"","name":"Codex"}' } });
  try {
    await flush();
    const said = () => h.$("assistantLog").children.map((d) => d.textContent || d.dataset.raw || "");
    assert.ok(said().some((t) => /press Sign in above/.test(t)));
    codex.logged_in = true;                         // signed in through the window
    await h.$("assistantModelBtn").fire("click");   // any fresh look at who is signed in
    await flush();
    assert.ok(!said().some((t) => /press Sign in above/.test(t)));
  } finally { h.log.restore(); }
});

// -- a turn ---------------------------------------------------------------

// The strip was unlocked on the running screen but submit() still turned the
// message away, in silence: the words stayed in the box and nothing happened.
// That is exactly what "why won't it stop when I ask?" was (user, 2026-09-09).
test("a message sent while a dub runs actually goes out", async () => {
  const chat = stream([
    { kind: "start", model: "claude-opus-4-6" },
    { kind: "text", text: "Stopping it." },
    { kind: "done" },
  ]);
  const h = harness({ agents: [CLAUDE], chat, screen: "running" });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "중단해줘";
    await input.fire("input", {});
    await h.$("assistantGo").fire("click", {});
    await flush(60);

    const post = h.log.calls.find((c) => c.url === "/api/agent/chat");
    assert.ok(post, "the turn was sent");
    assert.equal(JSON.parse(post.body).message, "중단해줘");
    assert.equal(input.value, "", "and the box is emptied, as on every other screen");
  } finally { h.log.restore(); }
});

// Unlocking the controls was not enough: submit() and ask() each kept their
// own allow-list of screens, so the failed screen took the question, left the
// words in the box and did nothing at all -- the same silent refusal the
// running screen used to give (Windows found it, 2026-09-11).
test("a question asked on the failed screen actually goes out", async () => {
  const chat = stream([
    { kind: "start", model: "claude-opus-4-6" },
    { kind: "text", text: "Perso gave up on it." },
    { kind: "done" },
  ]);
  const h = harness({ agents: [CLAUDE], chat, screen: "failed" });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "why did this fail?";
    await input.fire("input", {});
    await h.$("assistantGo").fire("click", {});
    await flush(60);

    const post = h.log.calls.find((c) => c.url === "/api/agent/chat");
    assert.ok(post, "the turn was sent");
    assert.equal(JSON.parse(post.body).message, "why did this fail?");
    assert.equal(input.value, "", "and the box is emptied, as on every other screen");
  } finally { h.log.restore(); }
});

// The strip's job id is the last dub opened; an erase is a different job with
// no script. Handing the assistant the dub had it answering about a job the
// user was not looking at (Windows, 2026-09-11).
test("on the erase screen no job is claimed, and the message still goes", async () => {
  const chat = stream([{ kind: "text", text: "That screen erases subtitles." }, { kind: "done" }]);
  const h = harness({ agents: [CLAUDE], chat, screen: "erase", jobId: "abc123" });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "what is this screen for?";
    await input.fire("input", {});
    await h.$("assistantGo").fire("click", {});
    await flush(60);
    const post = h.log.calls.find((c) => c.url === "/api/agent/chat");
    assert.ok(post, "the turn was sent");
    assert.equal(JSON.parse(post.body).job_id, null);
  } finally { h.log.restore(); }
});

// A draft is no job yet: its language picker is the only place the language is,
// and an estimate went out in English while it said Korean (2026-11-23).
test("on a draft the message carries the language its picker is set to", async () => {
  const chat = stream([{ kind: "done" }]);
  const h = harness({ agents: [CLAUDE], chat, screen: "done", jobId: null });
  try {
    await flush();
    h.$("targetLangSelect").value = "ko";
    const input = h.$("assistantInput");
    input.value = "how many credits?";
    await input.fire("input", {});
    await h.$("assistantGo").fire("click", {});
    await flush(60);
    const post = h.log.calls.find((c) => c.url === "/api/agent/chat");
    assert.equal(JSON.parse(post.body).draft_language, "ko");
  } finally { h.log.restore(); }
});

// A dubbing is set up on Home's Dubbing page: no job, and the screen is "home" (F49).
test("on Home's Dubbing page the message carries the language its picker is set to, and on Home's own page none", async () => {
  const chat = stream([{ kind: "done" }]);
  const h = harness({ agents: [CLAUDE], chat, screen: "home", jobId: null });
  try {
    await flush();
    h.$("targetLangSelect").value = "ko";
    for (const hidden of [false, true]) {
      h.$("homePageDub").hidden = hidden;
      const input = h.$("assistantInput");
      input.value = "how many credits?";
      await input.fire("input", {});
      await h.$("assistantGo").fire("click", {});
      await flush(60);
    }
    const posts = h.log.calls.filter((c) => c.url === "/api/agent/chat").map((c) => JSON.parse(c.body).draft_language);
    assert.deepEqual(posts, ["ko", undefined]);
  } finally { h.log.restore(); }
});

// What the agent started is charted as a start on the screen is, once each,
// and a plan it only priced is no start at all (F-8, 2026-11-29).
test("a dub or an erase the agent started is one dub_started or tool_started, marked as the agent's", async () => {
  const now = new Date();
  const at = (s) => new Date(now.getTime() + s * 1000);
  // jobs.py writes "created" in this computer's local time, without an offset.
  const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 23);
  const list = [
    { id: "old", kind: "dub", created: local(at(-600)), dub_mode: "local", language_code: "en" },
    { id: "d1", kind: "dub", created: local(at(1)), dub_mode: "local", language_code: "ko", tts: "moss", duration: 10 },
    { id: "e1", kind: "erase", created: local(at(2)) },
    { id: "v1", kind: "voice", created: local(at(3)), voice_model: "custom", language_code: "yue" },
  ];
  const chat = () => stream([
    { kind: "progress", label: "Queueing dubbing", tool: "queue_dub" }, LANDED,
    { kind: "progress", label: "Erasing subtitles", tool: "erase_subtitles" }, LANDED,
    { kind: "done" },
  ]);
  const h = harness({ agents: [CLAUDE], chat: chat(), jobs: list });
  try {
    await flush();
    await say(h, "dub it and erase the other one");
    await flush(60);
    // The message itself is a step first, however it was sent, and never its words (2026-12-09).
    assert.deepEqual([h.log.steps[0][0], h.log.steps[0][1].agent], ["agent_asked", "claude"]);
    assert.ok(!JSON.stringify(h.log.steps[0]).includes("dub it"));
    assert.deepEqual(h.log.steps.slice(1), [
      ["dub_started", { mode: "local", target_lang: "ko", minutes: 0, video_seconds: 10, speakers: 0, tts: "moss", voice: "moss", agent: true }],
      ["tool_started", { tool: "erase", from: "agent" }],
      ["tool_started", { tool: "voice", from: "agent", mode: "local", voice: "custom", target_lang: "yue" }],
    ]);
  } finally { h.log.restore(); }
});

test("Stop is charted apart from Send: the one button names its press by what it does", async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const h = harness({ agents: [CLAUDE], chat: stream([{ kind: "text", text: "Working" }], { tail: () => held }) });
  try {
    await flush();
    assert.equal(h.$("assistantGo").dataset.press, "assistant_go");
    await say(h, "Shorten line 4");
    assert.equal(h.$("assistantGo").dataset.press, "assistant_stop");
    await h.$("assistantGo").fire("click");
    await flush();
    assert.equal(h.$("assistantGo").dataset.press, "assistant_go");
    release({ value: undefined, done: true });
    await flush(40);
  } finally { h.log.restore(); }
});

test("a message carries the open job, and a rewritten line tells the page twice", async () => {
  const chat = stream([
    { kind: "start", model: "claude-opus-4-6" },
    { kind: "progress", label: "Rewriting a line", line: 4, tool: "edit_script_line" },
    { kind: "progress", done: true },
    { kind: "text", text: "Shortened **line 4**." },
    { kind: "done" },
  ]);
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "Shorten line 4";
    let prevented = false;
    await input.fire("keydown", { key: "Enter", shiftKey: false, isComposing: false,
                                  keyCode: 13, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    await flush(60);

    const post = h.log.calls.find((c) => c.url === "/api/agent/chat");
    assert.equal(post.method, "POST");
    assert.deepEqual(post.headers, { "Content-Type": "application/json" });
    assert.deepEqual(JSON.parse(post.body),
      { message: "Shorten line 4", agent: "claude", model: "opus", resume: false, job_id: "job-1" });
    // The box is emptied and the strip opened the moment it is sent.
    assert.equal(input.value, "");
    assert.equal(h.log.stored.get("persodub.layout.agentOpen"), "1");

    // Once when the tool was called, once when the turn was over -- the first is
    // for the eye, the second is the one that is certainly true.
    assert.deepEqual(h.log.emitted, ["persodub:script-changed", "persodub:script-changed"]);

    const drawn = h.$("assistantLog").children;
    assert.equal(drawn[0].className, "bubble me");
    assert.equal(drawn[0].textContent, "Shorten line 4");
    const chip = drawn.find((d) => d.className.includes("chip"));
    assert.equal(words(chip), "Rewriting line 4");
    const said = drawn.find((d) => d.className.includes("bubble ai"));
    assert.equal(said.innerHTML, "Shortened <strong>line 4</strong>.");
    // The model the CLI actually ran is what the picker ends up saying --
    // its own id, version and all, not the alias it was asked for.
    assert.equal(h.$("assistantModelLabel").textContent, "Claude · Opus 4.6");
  } finally { h.log.restore(); }
});

test("one chip per run of calls, ticked, in the order things happened", async () => {
  // The assistant calls its tool once per line; twenty lines must not become
  // twenty chips. A word from it in between closes the run, so the column stays
  // in the order things actually happened.
  const chat = stream([
    { kind: "progress", label: "Rewriting a line", line: 3, tool: "edit_script_line" },
    { kind: "progress", done: true },
    { kind: "progress", label: "Rewriting a line", line: 1, tool: "edit_script_line" },
    { kind: "progress", done: true },
    { kind: "text", text: "Both shortened." },
    { kind: "progress", label: "Remaking this line", line: 1, tool: "remake_line_voice" },
    { kind: "progress", done: true },
    { kind: "done" },
  ]);
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    h.$("assistantInput").value = "Shorten lines 1 and 3";
    await h.$("assistantInput").fire("keydown", { key: "Enter", isComposing: false,
                                                  keyCode: 13, preventDefault() {} });
    await flush(60);
    const drawn = h.$("assistantLog").children;
    assert.deepEqual(drawn.map((d) => d.className),
      ["bubble me", "chip chip-done", "bubble ai", "chip chip-done"]);
    // Sorted, said once each, and the label's own "a line" is gone.
    assert.equal(words(drawn[1]), "Rewriting lines 1, 3");
    assert.equal(words(drawn[3]), "Remaking line 1");
    // Every call is back, so both chips wear the tick rather than the spinner.
    assert.equal(drawn[1].mark.innerHTML, drawn[3].mark.innerHTML);
    assert.match(drawn[1].mark.innerHTML, /M5 13l4 4L19 7/);
  } finally { h.log.restore(); }
});

test("a chip counts its own run while a call is still out", async () => {
  const chat = heldStream();
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    await say(h, "Shorten lines 1 and 3");
    chat.send(EDIT(1)); chat.send(LANDED); chat.send(EDIT(3));
    await flush(40);
    // Two calls in the chip and one of them still out: how far in it is is worth
    // saying, because the row is locked until the turn is over.
    assert.deepEqual(chips(h), [{ text: "Rewriting lines 1, 3 · 1 of 2", running: true }]);

    chat.send(LANDED);
    await flush(40);
    // Everything is back, so the count goes and the tick arrives -- without
    // waiting for the turn to end.
    assert.deepEqual(chips(h), [{ text: "Rewriting lines 1, 3", running: false }]);
    chat.end();
    await flush(40);
  } finally { h.log.restore(); }
});

test("one call on its own is not counted at the user", async () => {
  const chat = heldStream();
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    await say(h, "Shorten line 3");
    chat.send(EDIT(3));
    await flush(40);
    // "· 0 of 1" would be noise: there is nothing to be part-way through.
    assert.deepEqual(chips(h), [{ text: "Rewriting line 3", running: true }]);

    chat.send(LANDED);
    await flush(40);
    assert.deepEqual(chips(h), [{ text: "Rewriting line 3", running: false }]);
    chat.end();
    await flush(40);
  } finally { h.log.restore(); }
});

// Between the message and the first thing back there is only the mascot,
// its head tilted under a question mark. The word is in the page for a screen reader from the
// start; it is drawn only once the turn has run long enough to need saying.
test("while it thinks the mascot tilts its head under a question mark, and a slow turn says so", async () => {
  const chat = heldStream();
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    await say(h, "Shorten line 3");
    const drawn = h.$("assistantLog").children;
    assert.deepEqual(drawn.map((c) => c.className), ["bubble me", "thinking"]);
    const dots = drawn[1];
    // Decoration, so no alt text: the span is what says it.
    assert.equal(dots.innerHTML, '<div class="think-mascot"><img src="/mascot.png" alt=""><i>?</i></div>');
    const [label] = dots.children;
    assert.equal(label.tag, "span");
    assert.equal(label.textContent, "Thinking…");
    assert.equal(dots.classList.contains("thinking-slow"), false);

    // The 12s timer, run by hand. The fake finds a node by selector in its own
    // table, so the span is entered there the way a chip's mark is.
    dots.qs1.span = label;
    await h.log.timers.pop()();
    assert.equal(label.textContent, "Still working…");
    assert.equal(dots.classList.contains("thinking-slow"), true);

    // The turn ends and the row is taken off the page, as it always was.
    chat.end();
    await flush(40);
    assert.equal(dots.removed, true);
    assert.ok(!h.$("assistantLog").children.includes(dots));
  } finally { h.log.restore(); }
});

test("the numbers come out sorted, and a line rewritten twice is named once", async () => {
  // 12 after 2 and 3, not between them: they are numbers, not words.
  const chat = stream([EDIT(3), LANDED, EDIT(12), LANDED, EDIT(3), LANDED,
                       EDIT(2), LANDED, { kind: "done" }]);
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    await say(h, "Shorten lines 2, 3 and 12");
    assert.deepEqual(chips(h).map((c) => c.text), ["Rewriting lines 2, 3, 12"]);
  } finally { h.log.restore(); }
});

test("a step that names no line keeps its label, and repeats do not pile up", async () => {
  const read = { kind: "progress", label: "Reading the script", tool: "get_script" };
  const chat = stream([read, LANDED, read, LANDED,
                       { kind: "progress", label: "Checking the timing", tool: "check_fit" },
                       LANDED, { kind: "done" }]);
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    await say(h, "Does line 4 fit?");
    // Reading the script twice is one chip -- a step is a step, however many
    // times the assistant takes it -- and the next step is its own.
    assert.deepEqual(chips(h).map((c) => c.text),
      ["Reading the script", "Checking the timing"]);
  } finally { h.log.restore(); }
});

test("a run cut short is ticked rather than left counting", async () => {
  // The second call never comes back and the turn ends anyway: a chip left
  // saying "1 of 2" under a finished turn is counting nothing.
  const chat = stream([EDIT(1), LANDED, EDIT(3), { kind: "done" }]);
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    await say(h, "Shorten lines 1 and 3");
    assert.deepEqual(chips(h), [{ text: "Rewriting lines 1, 3", running: false }]);
  } finally { h.log.restore(); }
});

test("a remake tells the page once, at the end, and never mid-write", async () => {
  const chat = stream([
    { kind: "progress", label: "Remaking the voices", tool: "remake_voices" },
    { kind: "progress", done: true },
    { kind: "done", text: "Done." },
  ]);
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "Remake the voices";
    await input.fire("keydown", { key: "Enter", isComposing: false, keyCode: 13,
                                  preventDefault() {} });
    await flush(60);
    assert.deepEqual(h.log.emitted, ["persodub:voices-remade"]);
    // Nothing was said, so the server's own last word is what shows.
    const said = h.$("assistantLog").children.find((d) => d.className.includes("bubble ai"));
    assert.equal(said.innerHTML, "Done.");
  } finally { h.log.restore(); }
});

test("Stop cuts the stream, asks the server to end the turn, and frees the row", async () => {
  // The stream stalls after its first word, the way a long answer does.
  let release;
  const held = new Promise((r) => { release = r; });
  const chat = stream([{ kind: "text", text: "Working" }],
                      { tail: () => held });
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "Shorten line 4";
    await input.fire("keydown", { key: "Enter", isComposing: false, keyCode: 13,
                                  preventDefault() {} });
    await flush(40);
    // A turn is on air: the button is Stop, and it can be pressed.
    assert.equal(h.$("assistantGo").title, "Stop");
    assert.equal(h.$("assistantGo").disabled, false);
    // And the page knows it, for Settings (ui/src/settingsDialog.mjs).
    assert.equal(document.body.dataset.agentTurn, "on");

    await h.$("assistantGo").fire("click");
    await flush();
    const stop = h.log.calls.find((c) => c.url === "/api/agent/stop");
    assert.equal(stop.method, "POST");
    // The row is free again straight away -- the point of Stop is typing next.
    assert.equal(h.$("assistantGo").title, "Send");
    assert.equal(document.body.dataset.agentTurn, "");
    // And the stream it was reading was cut rather than left pouring in.
    const post = h.log.calls.find((c) => c.url === "/api/agent/chat");
    assert.equal(post.signal.aborted, true);
    release({ value: undefined, done: true });
    await flush(40);
  } finally { h.log.restore(); }
});

test("while a turn is thought over, the line shows the mascot under a question mark and the words", async () => {
  // The stream stalls before any word, so the thinking line stays on the page.
  let release;
  const held = new Promise((r) => { release = r; });
  const chat = stream([], { tail: () => held });
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "Shorten line 4";
    await input.fire("keydown", { key: "Enter", isComposing: false, keyCode: 13,
                                  preventDefault() {} });
    await flush(40);
    const line = h.$("assistantLog").children.find((k) => k.classes.has("thinking"));
    assert.ok(line, "a thinking line is on the page");
    assert.match(line.innerHTML, /<div class="think-mascot"><img src="\/mascot\.png" alt=""><i>\?<\/i><\/div>/);
    // The label is the line's only span, after the mascot.
    const spans = line.children.filter((k) => k.tag === "span");
    assert.equal(spans.length, 1);
    assert.match(spans[0].textContent, /Thinking/);

    release({ value: undefined, done: true });
    await flush(40);
  } finally { h.log.restore(); }
});

test("Enter is ignored while an IME is still settling a syllable", async () => {
  const h = harness({ agents: [CLAUDE], chat: stream([{ kind: "done", text: "hi" }]) });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "해";
    await input.fire("keydown", { key: "Enter", isComposing: true, keyCode: 229,
                                  preventDefault() { assert.fail("must not act"); } });
    await input.fire("keydown", { key: "Enter", isComposing: false, keyCode: 229,
                                  preventDefault() { assert.fail("must not act"); } });
    await flush(20);
    assert.equal(h.log.calls.some((c) => c.url === "/api/agent/chat"), false);
    assert.equal(input.value, "해");
  } finally { h.log.restore(); }
});

// Three places, three jobs. The line above names both. The box reports the
// state in three words, because an instruction written inside a text box reads
// as an instruction to type into it. The log is the one with room to say what
// to do (user, 2026-09-10).
// A step that reports a problem must not settle into a green tick. "Codex is
// not signed in" wearing a check read as a thing that had worked (Windows saw
// it, 2026-09-11). Transport steps -- the only kind that carries bad news --
// settle with a dash instead.
test("a step that reports trouble settles with a dash, not a tick", async () => {
  const h = harness({ agents: [CLAUDE], chat: stream([
    { kind: "progress", tool: "transport", label: "Codex is not signed in. Run codex login in Terminal." },
    { kind: "progress", tool: "read_script", label: "Reading the script" },
    { kind: "done", text: "" },
  ]) });
  try {
    await flush();
    h.$("assistantInput").value = "hi";
    await h.$("assistantGo").fire("click");
    await flush();
    const chips = h.$("assistantLog").children.filter((d) => /chip/.test(d.className));
    assert.equal(chips.length, 2, "one chip per step");
    // The flag the mark is chosen from. The swap itself happens through
    // querySelector(".chip-mark") on a node built from an HTML string, which
    // only a real DOM can find -- so this pins the decision, and the page's
    // own markup test pins the two marks being different shapes.
    assert.equal(chips[0].dataset.note, "1", "the transport step is marked as a note");
    assert.equal(chips[1].dataset.note, undefined, "a real step is not");
  } finally { h.log.restore(); }
});

// Nothing signed in: there is nothing to pick, so the picker leaves the row
// and the box -- now the width of the whole row -- says the sentence in full
// (user, 2026-09-10).
test("with neither signed in the picker goes and the box says it in full", async () => {
  const out = { ...CLAUDE, logged_in: false, account: "", login_command: "claude login" };
  const h = harness({ agents: [out, CODEX] });
  try {
    await flush();
    assert.equal(h.$("assistantModelWrap").hidden, true);
    assert.equal(h.$("assistantMenu").hidden, true);
    assert.equal(h.$("assistantInput").placeholder, "Sign in to Claude or Codex.");
  } finally { h.log.restore(); }
});

// Three places, three jobs. The line above names the one that is out -- the
// other is signed in and switching to it is the fix, so "sign in to Claude or
// Codex" would be wrong about one and unhelpful about the other (Windows saw
// it, 2026-09-11). The box reports the state in three words, because an
// instruction written inside a text box reads as an instruction to type into
// it. The log is the one with room to say what to do.
test("one of two signed out: the line names it, the box says the state, the log says what to do", async () => {
  const h = harness({ agents: [CLAUDE, CODEX],
                      stored: { "persodub.assistantChoice": JSON.stringify({ agent: "codex", model: "gpt", name: "Codex" }) } });
  try {
    await flush();
    assert.equal(h.$("assistantState").textContent, "Codex is not signed in.");
    assert.equal(h.$("assistantState").classList.contains("warn"), true);
    // Codex is the choice and is signed out, but Claude is signed in: the
    // picker stays, because switching to it is the fix, and the box keeps the
    // short line that fits beside it.
    assert.equal(h.$("assistantModelWrap").hidden, false);
    assert.equal(h.$("assistantInput").placeholder, "Not signed in");
    // Asked twice (see below), said once -- and only the commands that apply.
    assert.equal(h.log.calls.filter((c) => c.url.startsWith("/api/agent/status")).length, 2);
    assert.deepEqual(h.$("assistantLog").children.map((d) => d.innerHTML),
      ["Codex is not signed in. Pick another assistant, or press Sign in above."]);
  } finally { h.log.restore(); }
});

test("with no assistant ready the strip says so once and sends nothing", async () => {
  const h = harness({ agents: [{ id: "claude", name: "Claude", installed: false,
                                 supported: true, models: [] }] });
  try {
    await flush();
    const said = h.$("assistantLog").children.map((d) => d.innerHTML);
    // The list is asked for twice on a screen where the strip is in use (the
    // plain load, then the one that checks logins); the sentence shows once.
    assert.equal(h.log.calls.filter((c) => c.url.startsWith("/api/agent/status")).length, 2);
    assert.deepEqual(said, ["Install Claude Code or Codex."]);
    assert.equal(h.$("assistantInput").placeholder, "Install Claude Code or Codex");
    assert.equal(h.$("assistantModelLabel").textContent, "Model");
  } finally { h.log.restore(); }
});

test("a turn that cancelled or queued a job tells the page to re-read its jobs", async () => {
  const chat = stream([
    { kind: "progress", label: "Cancelling dubbing", tool: "cancel_dub" },
    { kind: "progress", done: true },
    { kind: "done", text: "Cancelled." },
  ]);
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "Cancel the queued one";
    await input.fire("keydown", { key: "Enter", isComposing: false, keyCode: 13,
                                  preventDefault() {} });
    await flush(60);
    // Once when the cancel came back, once when the turn was over.
    assert.deepEqual(h.log.emitted, ["persodub:jobs-changed", "persodub:jobs-changed"]);
  } finally { h.log.restore(); }
});


test("a turn that resumed a job tells the page to re-read its jobs", async () => {
  const chat = stream([
    { kind: "progress", label: "Resuming dubbing", tool: "resume_dub" },
    { kind: "progress", done: true },
    { kind: "done", text: "Resumed." },
  ]);
  const h = harness({ agents: [CLAUDE], chat });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "Resume the stopped one";
    await input.fire("keydown", { key: "Enter", isComposing: false, keyCode: 13,
                                  preventDefault() {} });
    await flush(60);
    assert.deepEqual(h.log.emitted, ["persodub:jobs-changed", "persodub:jobs-changed"]);
  } finally { h.log.restore(); }
});


test("a download offer puts a Download button up, and only pressing it downloads", async () => {
  // Codex once started 7.6 GB before asking (2026-09-25): the agent can now
  // only offer, and the person's press is the one thing that downloads.
  const chat = stream([
    { kind: "progress", label: "Offering a download", tool: "download_model", model: "gemma" },
    { kind: "progress", done: true },
    { kind: "text", text: "A Download button for Gemma 3 (7.6 GB) is in the chat." },
    { kind: "done" },
  ]);
  const models_ = [{ id: "gemma", name: "Gemma 3", bytes: 7.6e9, state: "not_downloaded" }];
  const h = harness({ agents: [CLAUDE], chat, models: models_ });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "기본 번역을 Gemma로 바꿔줘";
    await input.fire("keydown", { key: "Enter", isComposing: false, keyCode: 13, preventDefault() {} });
    await flush(80);
    const card = h.$("assistantLog").children.find((c) => c.className === "offer-card");
    assert.ok(card, "no Download card");
    assert.equal(card.children[0].textContent, "Download Gemma 3?");
    assert.equal(card.children[1].textContent, "7.6 GB · on this computer");
    const posts = () => h.log.calls.filter((c) => c.method === "POST" && c.url.startsWith("/api/models/"));
    assert.equal(posts().length, 0);                 // nothing before the press
    const [yes] = card.children[2].children;
    await yes.fire("click");
    await flush(20);
    assert.deepEqual(posts().map((c) => c.url), ["/api/models/gemma/download"]);
    assert.ok(h.log.emitted.includes("persodub:models-changed"));
    assert.equal(yes.disabled, true);
    // It follows the download to the end rather than saying Downloading for ever.
    models_[0].state = "downloading";
    await h.log.timers.pop()();
    await flush(20);
    assert.equal(card.children[1].textContent, "Downloading · 7.6 GB");
    models_[0].state = "ready";
    await h.log.timers.pop()();
    await flush(20);
    assert.equal(card.children[1].textContent, "Downloaded · 7.6 GB");
  } finally { h.log.restore(); }
});

test("a download offer that stopped follows the model when Settings finishes it", async () => {
  // The card said "Download stopped" for good after the download was
  // resumed in Settings and finished (Windows H9/H10, 2026-10-06).
  const chat = stream([
    { kind: "progress", label: "Offering a download", tool: "download_model", model: "whisper" },
    { kind: "progress", done: true },
    { kind: "done", text: "Button shown." },
  ]);
  const models_ = [{ id: "whisper", name: "Whisper", bytes: 2.9e9, state: "not_downloaded" }];
  const h = harness({ agents: [CLAUDE], chat, models: models_ });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "Whisper 받아줘";
    await input.fire("keydown", { key: "Enter", isComposing: false, keyCode: 13, preventDefault() {} });
    await flush(80);
    const card = h.$("assistantLog").children.find((c) => c.className === "offer-card");
    await card.children[2].children[0].fire("click");
    await flush(20);
    models_[0].state = "paused";
    await h.log.timers.pop()();
    await flush(20);
    assert.equal(card.children[1].textContent, "Download stopped. Resume it in Settings.");
    models_[0].state = "downloading";
    await h.log.timers.pop()();
    await flush(20);
    assert.equal(card.children[1].textContent, "Downloading · 2.9 GB");
    models_[0].state = "ready";
    await h.log.timers.pop()();
    await flush(20);
    assert.equal(card.children[1].textContent, "Downloaded · 2.9 GB");
  } finally { h.log.restore(); }
});

test("Not now on a download offer downloads nothing", async () => {
  const chat = stream([
    { kind: "progress", label: "Offering a download", tool: "download_model", model: "hunyuan" },
    { kind: "progress", done: true },
    { kind: "done", text: "Button shown." },
  ]);
  const h = harness({ agents: [CLAUDE], chat,
                      models: [{ id: "hunyuan", name: "Hunyuan", bytes: 1.1e9, state: "not_downloaded" }] });
  try {
    await flush();
    const input = h.$("assistantInput");
    input.value = "훈위안 받아줘";
    await input.fire("keydown", { key: "Enter", isComposing: false, keyCode: 13, preventDefault() {} });
    await flush(80);
    const card = h.$("assistantLog").children.find((c) => c.className === "offer-card");
    const [, no] = card.children[2].children;
    await no.fire("click");
    await flush(10);
    assert.equal(h.log.calls.filter((c) => c.method === "POST" && c.url.startsWith("/api/models/")).length, 0);
    assert.equal(card.children[1].textContent, "Not downloaded.");
  } finally { h.log.restore(); }
});

// -- words typed and not sent belong to the project they were typed on --------

test("words typed and not sent stay with their project, and are there again on the way back", async () => {
  const h = harness({ agents: [{ id: "claude", name: "Claude", available: true, logged_in: true, models: [] }] });
  try {
    await new Promise((r) => setImmediate(r));
    const input = h.$("assistantInput");
    input.value = "make line 3 shorter";
    await input.fire("input");
    assert.equal(h.$("assistantGo").disabled, false);

    // The same project reporting in again changes nothing.
    h.log.observer();
    assert.equal(input.value, "make line 3 shorter");

    h.log.jobId = "job-2";
    h.log.observer();
    assert.equal(input.value, "", "the next project's box starts empty");
    assert.equal(h.$("assistantGo").disabled, true);

    h.log.jobId = null;          // Home
    h.log.observer();
    h.log.jobId = "job-1";
    h.log.observer();
    assert.equal(input.value, "make line 3 shorter");
  } finally { h.log.restore(); }
});

// Signed out is a button, not a terminal command (owner, 2026-09-30): Codex
// through the ChatGPT sign-in window, Claude through its own sign-in, started
// by the app the same way.
test("signed out, the heading row has a Sign in button for each assistant, and Claude's starts its own sign-in", async () => {
  const claude = { ...CLAUDE, logged_in: false, account: "", login_command: "claude" };
  const codex = { ...CODEX, login_command: "" };
  const h = harness({ agents: [claude, codex] });
  try {
    await flush();
    const state = h.$("assistantState");
    // The fake page keeps every child ever appended; the last two are the row as painted.
    const buttons = () => state.children.filter((k) => k.tag === "button").slice(-2);
    assert.equal(state.textContent, "Sign in with");
    assert.deepEqual(buttons().map((b) => b.textContent), ["Claude", "Codex"]);
    assert.ok(h.$("assistantLog").children.some((d) => /Press a button above/.test(d.innerHTML)));

    // Codex: the app's own ChatGPT sign-in window.
    await buttons()[1].fire("click");
    assert.deepEqual(h.log.emitted.filter((n) => n === "persodub:chatgpt-signin"), ["persodub:chatgpt-signin"]);

    // Claude: the app starts its sign-in, and the row says where to finish it.
    await buttons()[0].fire("click");
    await flush();
    const posted = h.log.calls.find((c) => c.url === "/api/agent/login");
    assert.equal(posted.method, "POST");
    assert.equal(posted.body, '{"agent":"claude"}');
    assert.equal(state.textContent, "Finish in your browser.");

    // It lands: the next look finds Claude signed in, and the row says so.
    claude.logged_in = true;
    claude.account = "claude.ai";
    for (const t of h.log.timers.splice(0)) await t();
    await flush();
    assert.notEqual(state.textContent, "Finish in your browser.");
    assert.match(state.textContent, /^Claude · /);
    assert.equal(state.classList.contains("warn"), false);
  } finally { h.log.restore(); }
});

test("a sign-in the app could not start says so, with the terminal command as the way left", async () => {
  const claude = { ...CLAUDE, logged_in: false, account: "", login_command: "claude" };
  const h = harness({ agents: [claude, { ...CODEX, logged_in: true, login_command: "" }] });
  try {
    await flush();
    const state = h.$("assistantState");
    assert.equal(state.textContent, "Claude is not signed in.");
    const button = state.children.filter((k) => k.tag === "button").at(-1);
    assert.equal(button.textContent, "Sign in");
    // The harness answers every other request with ok:true; refuse this one.
    const calls = h.log.calls;
    const before = calls.length;
    h.refuseLogin();
    await button.fire("click");
    await flush();
    assert.equal(calls.slice(before).filter((c) => c.url === "/api/agent/login").length, 1);
    assert.equal(state.textContent, "Claude is not signed in.");
    const last = h.$("assistantLog").children.at(-1);
    assert.equal(last.textContent, "Could not start the sign-in. Run claude in Terminal.");
  } finally { h.log.restore(); }
});


test("the first turn after the page opens starts a new conversation, the next continues it, and New chat starts over", async () => {
  // The panel used to carry an invisible old conversation across launches, and
  // a long one kept following its old habits over new instructions (Windows F36, 2026-10-08).
  const h = harness({ agents: [CLAUDE], chat: stream([{ kind: "done", text: "ok" }]) });
  try {
    await flush();
    const input = h.$("assistantInput");
    const send = async (text) => {
      input.value = text;
      await input.fire("keydown", { key: "Enter", isComposing: false, keyCode: 13, preventDefault() {} });
      await flush(60);
    };
    const resumes = () => h.log.calls.filter((c) => c.url === "/api/agent/chat").map((c) => JSON.parse(c.body).resume);
    await send("first");
    await send("second");
    assert.deepEqual(resumes(), [false, true]);
    await h.$("assistantNewChat").fire("click");
    assert.deepEqual(h.$("assistantLog").children.map((d) => d.innerHTML), ["New conversation."]);
    // Marked, so the examples to start from come back under it (static/css/app.css; checklist F58).
    assert.equal(h.$("assistantLog").children[0].className, "bubble ai new-chat");
    await send("third");
    assert.deepEqual(resumes(), [false, true, false]);
  } finally { h.log.restore(); }
});

// Codex checks each model of its list against the account before offering it,
// and the list sat empty until those checks were done, half a minute after a
// sign-in (owner, 2026-10-18). The whole list now shows at once: a model still
// being checked, or one the account cannot use, is there, greyed, saying so.
test("Codex's list shows at once, a model still being checked or out of the plan greyed and saying so", async () => {
  const codex = { ...CODEX, logged_in: true, login_command: "", models: ["gpt-6-astra"],
                  model_states: [{ id: "gpt-6-astra", state: "ok" }, { id: "gpt-6-luna", state: "checking" },
                                 { id: "gpt-5.5", state: "no" }] };
  const h = harness({ agents: [CLAUDE, codex] });
  try {
    await flush();
    const menu = h.$("assistantMenu");
    await h.$("assistantModelBtn").fire("click");
    await flush();
    await menu.children[2].fire("click", { stopPropagation() {} });   // into Codex
    const rows = () => menu.children.slice(1);
    assert.deepEqual(rows().map((r) => words(r.children[0])),
      ["gpt-6-astra", "gpt-6-luna" + "Checking…", "gpt-5.5" + "Not available on this account"]);
    assert.deepEqual(rows().map((r) => r.disabled), [false, true, true]);
    // While one is being checked the list is asked for again, and drawn again.
    codex.models = ["gpt-6-astra", "gpt-6-luna"];
    codex.model_states = [{ id: "gpt-6-astra", state: "ok" }, { id: "gpt-6-luna", state: "ok" },
                          { id: "gpt-5.5", state: "no" }];
    await h.log.timers.pop()();
    await flush();
    assert.deepEqual(rows().map((r) => r.disabled), [false, false, true]);
  } finally { h.log.restore(); }
});

