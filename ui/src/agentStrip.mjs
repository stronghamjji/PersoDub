// The Dub Agent strip along the bottom of the finished screen: the line that
// says who is signed in, the model picker, the fold, the input row, and the
// streamed conversation above it. It is the app's second script for a reason --
// the whole feature is one block to delete, and a strip that throws must not
// take the page down with it. Keeping it in its own module keeps that true:
// static/index.html loads it from a second <script type="module">, and the four
// parts inside are still wired one by one (wire) so one broken part leaves the
// other three working.
//
// What is NOT here: the script table and the player. When the assistant rewrites
// a line or remakes the voices, this file says so on the window
// (persodub:script-changed, persodub:voices-remade) and the page's own module
// redraws. Those two event names, plus document.body's data-screen and
// data-job-id, are the ENTIRE contract between the strip and the app -- they are
// reached through deps (getScreen, getJobId, emit) rather than by touching the
// page, so the contract is visible in one place instead of scattered through the
// file.
//
// The elements this file touches: #assistantLog, #assistantInput,
// #assistantState, #assistantModelBtn, #assistantModelLabel, #assistantMenu,
// #assistantGo, #assistantGoIcon and #assistantFold. It never reaches the top
// bar, the timeline, the script table or `state`.
import { escapeHtml, errorText } from "./format.mjs";
import { CHECK_ICON_SM } from "./icons.mjs";
import { t } from "./i18n.mjs";
import { record as recordStep, press as pressStep } from "./events.mjs";
import { startedFromJob } from "./dubTrack.mjs";
import { voiceProps } from "./jobWatch.mjs";

// Model aliases, not version numbers -- an alias keeps pointing at the current
// model of that size, so this menu does not go stale.
const MODEL_LABELS = { fable: "Fable", opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" };

/**
 * The model's own name, as the CLI reported it, made readable.
 *
 * The picker can only offer aliases -- neither CLI will list what it has, so
 * the four Claude ones are written down here and Codex has none at all. But
 * once a turn runs the CLI says exactly what answered: "claude-opus-5",
 * "gpt-5.6-sol". That was being matched back to its alias and thrown away, so
 * the strip said "Opus" about a thing that had just called itself opus-5
 * (user, 2026-09-11).
 *
 * Anthropic's ids are "claude-<family>-<version parts>", so those become
 * "Opus 5" and "Fable 5.1"; a trailing date stamp is not a version and is
 * dropped. Everything else is left exactly as the vendor spells it -- Codex's
 * names are its own and guessing at them would only get them wrong.
 */
export function modelName(id) {
  const raw = String(id || "").trim();
  if (!raw) return "";
  const parts = raw.split("-");
  if (parts[0] !== "claude" || parts.length < 2) return raw;
  const family = MODEL_LABELS[parts[1]] || (parts[1].charAt(0).toUpperCase() + parts[1].slice(1));
  // 6 digits or more is a date, not a version: claude-haiku-4-5-20251001.
  const version = parts.slice(2).filter((p) => /^\d{1,5}$/.test(p));
  return version.length ? `${family} ${version.join(".")}` : family;
}

// The picker's "this one is chosen" tick. Drawn, not typed: a typed tick is a
// different shape in every font, and the rest of the app's marks are SVG.
// It is icons.mjs's tick at the picker's smaller size.
const CHECK_MARK = CHECK_ICON_SM;
// "there is more behind this row" and "back to the list", drawn for the same
// reason as the tick above: a typed chevron is a different shape, weight and
// height in every font, and next to real icons it reads as a stray character.
const CHEVRON_RIGHT = '<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
const CHEVRON_LEFT = '<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>';

// The picker's own label: who is answering, and on which model. Handed its three
// readings rather than reaching for them, so the words can be checked without a
// page: the chosen pick, the list the server sent, and the model the CLI said it
// actually ran.
export function labelFor(chosen, agentList, servedModel) {
  if (!chosen.agent) return t("Model");
  const a = agentList.find((x) => x.id === chosen.agent);
  // chosen.name is the vendor's own spelling, saved with the pick: while a dub
  // runs the picker is locked and the list may not have come back, and a strip
  // that forgets which assistant was chosen reads as no choice at all.
  const name = a ? a.name : (chosen.name || chosen.agent);
  // The served id when a turn has told us one, the alias until then: the real
  // name cannot be known before the CLI has answered once.
  if (servedModel) return `${name} · ${modelName(servedModel)}`;
  const model = chosen.model;
  return model ? `${name} · ${MODEL_LABELS[model] || model}` : name;
}

/**
 * Which of the picker's aliases a reported id belongs to, or "" for one this
 * app has no alias for -- Codex's names are all of those. The strip shows the
 * id itself now (see modelName), so this is only for matching a running model
 * back to a row in the picker.
 */
export function aliasOf(id) {
  return Object.keys(MODEL_LABELS).find((k) => String(id || "").includes(k)) || "";
}

// --- Signed in, or not ------------------------------------------------------
// Said in Korean, like the rest of what the assistant says to the user, while
// the picker's own labels stay in the app's English.

// null/undefined means the server has not been able to ask yet, and that must
// read as silence -- never as "you are signed out".
export function loginKnown(a) {
  return a && a.installed && a.supported && (a.logged_in === true || a.logged_in === false);
}

// What a row says under its name, and what the strip's first line says.
export function loginWords(a) {
  if (!loginKnown(a)) return "";
  if (a.logged_in) {
    // "as" only when the account is an address, which says which one: a
    // service's name ("claude.ai", "ChatGPT") only repeated the row's own.
    return a.account && a.account.includes("@") ? t("signed in as {account}", { account: a.account }) : t("signed in");
  }
  return t("not signed in");
}

// The two faces of the button at the end of the input row. Drawn, like every
// other mark in the strip: a typed arrow is a different shape in every font.
const GO_SEND = '<path d="M12 19V5"/><path d="M5 12l7-7 7 7"/>';
const GO_STOP = '<rect class="stop-mark" x="5.5" y="5.5" width="13" height="13" rx="2.5"/>';

// One row of the picker. It needs no page of its own -- it builds a button out
// of the document and hands it back for the menu to hang a click on -- so it
// sits out here where its markup can be read on its own.
export function menuRow(label, { note = "", sub = "", tick = false, disabled = false, chevron = false, press = "agent_menu_row" } = {}) {
  const b = document.createElement("button");
  b.type = "button";
  b.setAttribute("data-press", press);   // the name its press is recorded under (events.mjs), never the label
  b.className = "menu-item";
  b.disabled = disabled;
  // `sub` is the reason a row is greyed out. It goes under the name rather than
  // beside it: a sentence in the right-hand column would squeeze the name away.
  // Built as text, not markup: the day a reason is quoted from a CLI's own
  // error message, that sentence must not be able to become a tag.
  const name = document.createElement("span");
  name.className = "menu-name";
  name.appendChild(document.createTextNode(label));
  if (sub) {
    const why = document.createElement("em");
    why.textContent = sub;
    name.appendChild(why);
  }
  const right = document.createElement("span");
  right.className = "menu-right";
  if (tick) { right.innerHTML = '<span class="tick">' + CHECK_MARK + '</span>'; }
  else if (chevron) { right.innerHTML = CHEVRON_RIGHT; }
  // Still text, for the reason `sub` is: a note can be quoted from a CLI's own
  // words, and those must never be able to become a tag.
  else { right.textContent = note; }
  b.append(name, right);
  return b;
}

// The assistant writes a little markdown. Escape the whole answer first, then
// put back the marks it actually uses -- so nothing an answer contains
// can become a tag of its own, and no link or raw HTML ever survives.
export function replyHtml(text) {
  let html = "", table = false;
  const lines = escapeHtml(text).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const rows = [];
    while (i < lines.length && TABLE_ROW.test(lines[i])) rows.push(lines[i++]);
    if (rows.length) i--;
    // A table is a block of its own: no line break on either side of it.
    html += (html && !table && !rows.length ? "\n" : "") + (rows.length ? tableHtml(rows) : marks(lines[i]));
    table = rows.length > 0;
  }
  return html;
}

// Its | rows were shown as they came, |---| and all (C-1, 2026-11-29).
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const RULE_ROW = /^[\s|:-]*-[\s|:-]*$/;
function tableHtml(rows) {
  const head = rows.length > 1 && RULE_ROW.test(rows[1]);
  const cells = (row) => row.trim().slice(1, -1).split("|").map((c) => marks(c.trim()));
  return "<table>" + rows.filter((r) => !RULE_ROW.test(r)).map((r, n) => "<tr>"
    + cells(r).map((c) => (head && n === 0 ? `<th>${c}</th>` : `<td>${c}</td>`)).join("") + "</tr>").join("") + "</table>";
}

// One line's marks. Code and a link are taken out first and nothing inside
// them is read as a mark: a file's name_with_underscores lost them to slant
// (F-4). A link keeps its words, its address only on hover.
function marks(line) {
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  return line
    .replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${code}</code>`))
    // An address in angle brackets (escaped by now) may hold spaces and brackets of its own (checklist F56).
    .replace(/\[([^\]\n]+)\]\((?:&lt;(.+?)&gt;|([^)\s]+))\)/g, (_, words, wide, to) => keep(`<span title="${wide || to}">${words}</span>`))
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>")
    .replace(/(?<![\p{L}\p{N}_])_([^_\n]+)_(?![\p{L}\p{N}_])/gu, "<em>$1</em>")
    .replace(/\u0000(\d+)\u0000/g, (_, n) => kept[n]);
}

function renderReply(node, text) {
  node.innerHTML = replyHtml(text);
}

// A step in progress, and the same step once the next one starts.
const MARK_RUNNING = '<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v4h-4"/></svg>';
const MARK_DONE = '<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>';
// A step that says something went wrong must not settle into a tick: "Codex is
// not signed in" wearing a green check reads as a thing that worked
// (Windows saw it, 2026-09-11). A dash -- it happened, it is over, it is not
// an achievement.
const MARK_NOTE = '<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M6 12h12"/></svg>';

// "Rewriting a line" + [3] -> "Rewriting line 3"; + [1,3] -> "Rewriting lines
// 1, 3". The label the server sends already ends in the words for one line, so
// those come off before the numbers go on. A step that names no line at all --
// reading the script, remaking the voices -- keeps its label as it is.
export function chipText(label, lines) {
  // The label is the engine's, in English (app/agents/claude.py TOOL_LABELS),
  // and said here in the page's language: its keys are added to
  // static/i18n/ui.*.json by hand, the cut-down ones ("Rewriting") too.
  if (!lines.length) return t(label);
  const stem = t(label.replace(/\s+(?:a|this|the)\s+lines?$/i, ""));
  return lines.length > 1 ? t("{step} lines {lines}", { step: stem, lines: lines.join(", ") })
    : t("{step} line {lines}", { step: stem, lines: lines.join(", ") });
}

/**
 * Wire the Dub Agent strip to a page.
 *
 * @param {object} deps
 * @param {(id: string) => any} deps.$  the page's getElementById helper
 * @param {typeof globalThis.fetch} [deps.fetch]  how the strip talks to the app
 * @param {() => string} deps.getScreen  which screen is on show -- read late,
 *        because every paint asks again and the answer changes under this file
 * @param {() => string|null} deps.getJobId  the job the user is looking at, sent
 *        with every message so the assistant is not left asking for a number
 *        nobody can see
 * @param {(name: string, detail?: any) => void} deps.emit  tell the rest of the page something
 *        changed under it (persodub:script-changed, persodub:voices-remade)
 */
// The tools that add, stop or start jobs: after a turn that used one, the
// Projects list and the Up next card read their rows again.
const JOB_TOOLS = new Set(["queue_dub", "cancel_dub", "erase_subtitles", "resume_dub", "make_voice"]);
// The ones that can start one: what they started is a dub_started or a
// tool_started, as a start pressed on the screen is (F-8, 2026-11-29).
const START_TOOLS = new Set(["queue_dub", "erase_subtitles", "make_voice"]);

export function initAgentStripUi({ $, fetch = globalThis.fetch, getScreen, getJobId, emit, record = recordStep }) {
  const log = $("assistantLog"), input = $("assistantInput");
  const stateLine = $("assistantState");
  const modelBtn = $("assistantModelBtn"), modelLabel = $("assistantModelLabel");
  const menu = $("assistantMenu");
  const goBtn = $("assistantGo"), goIcon = $("assistantGoIcon");

  // The strip is four parts that do not need each other: the line that says who
  // is signed in, the model picker, the fold, and the input. They used to be set
  // up as one run of statements, so the first one to throw took the other three
  // with it and left a strip that looked finished and answered nothing. Each is
  // wired on its own now, and a part that fails says so in the console.
  const partsFailed = new Set();
  function wire(part, fn) {
    try {
      fn();
    } catch (e) {
      // Once per part. paintChoice runs on every screen change, and a part that
      // is broken is broken every time -- a line per repaint would bury the
      // first one, which is the one that says what actually happened.
      if (!partsFailed.has(part)) {
        partsFailed.add(part);
        console.error(`Dub Agent: the ${part} failed`, e);
      }
    }
  }

  // The side panel's remembered width, left behind when the panel became a strip.
  try { localStorage.removeItem("persodub.assistantWidth"); } catch { /* private window */ }

  // Where the picker starts before anyone has picked. "Model" named neither what
  // would answer nor the fact that something could, and it is what the strip read
  // on every screen until the list came back. A saved pick is loaded over this,
  // and picking never writes this one down, so the user's own choice still wins.
  const DEFAULT_CHOICE = { agent: "claude", model: "opus", name: "Claude" };
  let chosen = { ...DEFAULT_CHOICE };
  let agentList = [];
  // What the CLI said it actually used, and the one thing worth saying before a
  // message is sent. Both are shown, never saved: the user's pick stands.
  let servedModel = "";
  let notice = "";

  function loadChoice() {
    try {
      const raw = localStorage.getItem("persodub.assistantChoice");
      if (raw) chosen = JSON.parse(raw);
    } catch { /* private window, or nothing saved */ }
  }

  function saveChoice() {
    try { localStorage.setItem("persodub.assistantChoice", JSON.stringify(chosen)); }
    catch { /* private window */ }
  }

  // The chosen assistant, when we know it is signed out. Null otherwise -- which
  // includes "not asked yet", so an unchecked CLI never nags.
  function signedOutChoice() {
    const a = agentList.find((x) => x.id === chosen.agent);
    return loginKnown(a) && !a.logged_in ? a : null;
  }

  // Is there any assistant that could answer right now? The picker is only
  // worth a place in the row when there is: with both signed out it offers a
  // choice between two things that cannot answer, and takes 109px of a 245px
  // row to do it (user, 2026-09-10).
  function anySignedIn() {
    return agentList.some((a) => a.installed && a.supported && a.logged_in === true);
  }

  // The strip's first row.
  function paintState() {
    const a = agentList.find((x) => x.id === chosen.agent);
    stateLine.textContent = "";
    stateLine.classList.remove("warn");
    // Nobody has been able to ask who is signed in yet (the server only looks
    // when the strip is in use, and looking costs a child process). Say which
    // assistant is about to answer in the meantime: silence about the login is
    // the rule, but silence about the assistant left the folded heading row as a
    // chevron and nothing else. The sign-in state replaces this the moment it
    // lands. With no assistant picked there is nothing to name, so nothing shows.
    if (!loginKnown(a)) {
      const naming = labelFor(chosen, agentList, servedModel);
      stateLine.hidden = !chosen.agent || !naming;
      if (!stateLine.hidden) stateLine.textContent = naming;
      return;
    }
    stateLine.hidden = false;
    if (a.logged_in) {
      stateLine.textContent = `${a.name} · ${loginWords(a)}`;
      return;
    }
    // Both names only when both are out: then either will do, and naming the
    // one that happens to be picked hides the other. With one of them signed
    // in, "sign in to Claude or Codex" is wrong about Claude and unhelpful
    // about Codex -- the answer there is this one, by name, or switch to the
    // other (Windows saw it, 2026-09-11).
    stateLine.classList.add("warn");
    // A sign-in started from here is waiting on the browser.
    if (signingIn) {
      stateLine.textContent = t("Finish in your browser.");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "state-signin";
      b.setAttribute("data-press", "agent_signin_cancel");
      b.textContent = t("Cancel");
      b.addEventListener("click", cancelSignIn);
      stateLine.append(" ", b);
      return;
    }
    const oneOut = anySignedIn();
    // A button, not a terminal command: one for the assistant that is out, or
    // one each when both are, named, since either will do.
    const outs = oneOut ? [a]
      : agentList.filter((x) => x.installed && x.supported && loginKnown(x) && !x.logged_in);
    stateLine.textContent = oneOut ? t("{name} is not signed in.", { name: a.name })
      : outs.length > 1 ? t("Sign in with") : SIGN_IN();
    for (const x of outs) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "state-signin";
      b.setAttribute("data-press", "agent_signin");
      b.textContent = oneOut || outs.length < 2 ? t("Sign in") : x.name;
      b.addEventListener("click", () => signIn(x));
      stateLine.append(" ", b);
    }
  }

  // Signing in from the strip. Codex signs in with ChatGPT in the app's own
  // window (one sign-in for translation and the agent, 2026-09-28). Claude's
  // own sign-in is started the same way that window starts ChatGPT's -- the
  // app runs the CLI's login, which opens the browser -- and the strip asks
  // every three seconds, for three minutes, whether it has landed.
  let signingIn = "";
  function signIn(a) {
    if (!a.login_command) { emit("persodub:chatgpt-signin", () => signedIn(a.id)); return; }
    if (signingIn) return;
    signingIn = a.id;
    paintState();
    fetch("/api/agent/login", { method: "POST", headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ agent: a.id }) })
      .then(async (r) => {
        if (!r.ok) throw new Error(String((await r.json().catch(() => ({}))).detail || ""));
        waitForSignIn(a.id, 60);
      })
      .catch((e) => signInFailed(a, e && e.message));
  }
  // Checked every 3 s, and at once when the window gets focus back.
  let signInCheck = null;
  let signInLeft = 0;
  function waitForSignIn(id, left, delay = 3000) {
    clearTimeout(signInCheck);
    signInLeft = left;
    signInCheck = setTimeout(async () => {
      signInCheck = null;
      if (signingIn !== id) return;
      await loadAgents({ login: true }).catch(() => {});
      if (signingIn !== id) return;
      const a = agentList.find((x) => x.id === id);
      if (a && a.logged_in === true) { signingIn = ""; signedIn(id); return; }
      if (left > 1 && !(a && a.signing_in === false && a.logged_in === false)) waitForSignIn(id, left - 1);
      else signInFailed(a || { name: "", login_command: "" }, t("The sign-in did not finish. Try again."));
    }, delay);
  }
  globalThis.window?.addEventListener("focus", () => {
    if (signingIn && signInCheck) waitForSignIn(signingIn, signInLeft, 0);
  });
  function cancelSignIn() {
    clearTimeout(signInCheck);
    signInCheck = null;
    signingIn = "";
    paintState();
    fetch("/api/agent/login/cancel", { method: "POST" }).catch(() => {});
  }
  // The terminal command is the way left when the app could not start it.
  function signInFailed(a, why) {
    signingIn = "";
    paintState();
    showError(why || (a.login_command
      ? t("Could not start the sign-in. Run {command} in Terminal.", { command: a.login_command })
      : t("Could not start the sign-in.")));
  }
  // Signed in: if the assistant that was picked still cannot answer, this one
  // takes its place, and the list is read again for its models.
  function signedIn(id) {
    const a = agentList.find((x) => x.id === id);
    if (a && signedOutChoice() && chosen.agent !== id) {
      chosen = id === DEFAULT_CHOICE.agent ? { ...DEFAULT_CHOICE }
        : { agent: id, model: (a.models || [])[0] || "", name: a.name };
      saveChoice();
    }
    recheckLogin();
  }

  // Which one it is showing, and whether it can be pressed. While a turn runs it
  // is always pressable -- stopping is the whole point of it being there.
  function paintGo() {
    wire("send button", () => {
      const words = busy ? t("Stop") : t("Send");
      goIcon.innerHTML = busy ? GO_STOP : GO_SEND;
      goBtn.disabled = !busy && !input.value.trim();
      goBtn.dataset.press = busy ? "assistant_stop" : "assistant_go";   // one button, two presses (C-2)
      goBtn.setAttribute("aria-label", words);
      goBtn.title = words;
    });
  }

  function paintChoice() {
    // The screen only chooses the wording below. Nothing here is ever locked
    // for the screen it is on: a failed dub and an empty home are both moments
    // someone has a question (user, 2026-09-11).
    const screen = getScreen();
    wire("status line", () => {
      ensureLoginChecked();
      paintState();
    });
    wire("picker", () => {
      modelLabel.textContent = labelFor(chosen, agentList, servedModel);
      modelBtn.title = modelLabel.textContent;   // shortened to "…" in a narrow column (static/css/agent.css)
      // With nothing signed in there is nothing to pick, and the 109px it
      // takes is 109px the sentence in the box needs (user, 2026-09-10). The
      // wrap, not the button: the menu hangs off the wrap, and a menu left
      // open over an empty row is the sort of thing that outlives its own
      // trigger.
      const away = !!signedOutChoice() && !anySignedIn();
      $("assistantModelWrap").hidden = away;
      if (away) menu.hidden = true;
    });
    wire("input", () => {
      // Never locked. A dub that failed used to grey the whole strip out --
      // the reasoning being that a job with no script has nothing to fix --
      // but "why did this fail?" is the question a person has at exactly that
      // moment, and the assistant can read the log and answer it. It can also
      // be asked to dub the files in a folder, which needs no open job at all
      // (user, 2026-09-11).
      input.disabled = false;
      // The one line the strip has to say what it is waiting for: an assistant to
      // be installed, a model to be picked, or the user. A running dub is not on
      // the list -- the strip is off the page there, so nothing it said was read.
      if (notice) {
        input.placeholder = notice();
      } else if (!chosen.agent) {
        input.placeholder = t("Pick a model first");
      } else if (signedOutChoice()) {
        // It cannot answer yet. The row above says the same thing; this is the
        // one the user reads while typing.
        input.placeholder = anySignedIn() ? SIGN_IN_NARROW() : SIGN_IN_BOX();
      } else if (document.body.classList.contains("agent-open")) {
        input.placeholder = t("Ask for anything");
      } else if (screen === "home") {
        // No script on screen to point at, so no line-number example here.
        input.placeholder = t("Ask for anything");
      } else {
        // Three words, because the box is 107px wide: the example that used to
        // stand here needed 382px and the user saw the first two words of it.
        input.placeholder = t("Ask for a fix");
      }
    });
    paintGo();
  }

  // The app's screens live in another module; the strip follows them through the
  // one thing both can see.
  // Words typed and not sent belong to the project they were typed on: another
  // project's box starts empty, and this one's words are there on the way back.
  // Home, a new project and an erase have no job, and share one box.
  const unsent = new Map();
  let unsentFor = getJobId() || "";
  function followProject() {
    const now = getJobId() || "";
    if (now === unsentFor) return;
    unsent.set(unsentFor, input.value);
    unsentFor = now;
    input.value = unsent.get(now) || "";
    input.style.height = "auto";
  }
  wire("screen watch", () => {
    new MutationObserver(() => { followProject(); paintChoice(); })
      .observe(document.body, { attributeFilter: ["data-screen", "data-job-id"] });
  });

  // Two steps, the way the reference does it: the vendor first, then that
  // vendor's models. One flat list of every model from every vendor is a wall.
  let menuLevel = "";
  // The one pending look at the list while a Codex model is still being checked.
  let statesTimer = null;

  // Rows the same as those on show stay where they are: the sign-in check's answer, about 1.8s after opening, put new
  // rows in place of the same ones, and a click that landed as it did was lost, the menu left open (e2e, 2026-12-31).
  function buildMenu() {
    const box = document.createElement("div");
    fillMenu(box);
    if (box.innerHTML !== menu.innerHTML) menu.replaceChildren(...box.children);
  }
  function fillMenu(box) {

    if (!menuLevel) {
      const head = document.createElement("div");
      head.className = "menu-group";
      head.innerHTML = `<span>${t("Assistant")}</span>`;
      box.appendChild(head);
      for (const a of agentList) {
        const usable = a.installed && a.supported;
        // Signed out is greyed out. Picking one that cannot answer only moves
        // the dead end one step later, to the first thing the user types
        // (user, 2026-09-10); the row still says why, and the log says how to
        // fix it.
        const signedOut = loginKnown(a) && !a.logged_in;
        const pickable = usable && !signedOut;
        // One the app itself signs in (Codex, through ChatGPT): its models are
        // the account's, so there are none to show until then (2026-09-28).
        const signsInHere = usable && signedOut && !a.login_command;
        const row = menuRow(a.name, {
          press: `agent_menu_agent_${a.id}`,   // which one, not one name for both
          note: !a.installed ? t("not installed") : "",
          // Why this one cannot be picked, said where the picking happens -- or,
          // for one that can, whether it is signed in.
          sub: a.installed && !a.supported ? (a.reason || t("not supported"))
            : signsInHere ? t("Sign in first") : loginWords(a),
          chevron: pickable,
          // Not greyed out when a press can fix it: it opens the sign-in.
          disabled: !pickable && !signsInHere,
        });
        // Stopped here, because buildMenu() takes this very button off the page:
        // the click would then reach the document, which puts away any menu the
        // click landed outside of -- and a detached button is outside of it. That
        // is what closed the picker instead of opening the vendor's models.
        if (pickable) row.addEventListener("click", (e) => {
          e.stopPropagation(); menuLevel = a.id; buildMenu();
        });
        else if (signsInHere) row.addEventListener("click", () => {
          menu.hidden = true;
          emit("persodub:chatgpt-signin", () => recheckLogin());
        });
        box.appendChild(row);
      }
      return;
    }

    const a = agentList.find((x) => x.id === menuLevel);
    const back = document.createElement("div");
    back.className = "menu-group";
    // The arrow drawn, the name typed: a vendor's name is theirs to spell.
    const backLabel = back.appendChild(document.createElement("span"));
    backLabel.className = "menu-back";
    backLabel.innerHTML = CHEVRON_LEFT;
    backLabel.appendChild(document.createTextNode(a ? a.name : ""));
    back.style.cursor = "pointer";
    back.dataset.press = "agent_menu_back";   // a div: no name of its own (G39)
    back.addEventListener("click", (e) => { e.stopPropagation(); menuLevel = ""; buildMenu(); });
    box.appendChild(back);

    // Codex's whole list, each model with its check, when it has one: a model
    // still being checked, or one the account cannot use, is shown greyed and
    // says so, and the list is asked for again until the checks are done. The
    // list sat empty for half a minute after a sign-in (owner, 2026-10-18).
    const states = (a && a.model_states) || [];
    if (states.length) {
      for (const { id: m, state } of states) {
        const row = menuRow(MODEL_LABELS[m] || m, {
          press: `agent_menu_model_${m}`,
          tick: state === "ok" && chosen.agent === menuLevel && chosen.model === m,
          sub: state === "checking" ? t("Checking…") : state === "no" ? t("Not available on this account") : "",
          disabled: state !== "ok",
        });
        if (state === "ok") row.addEventListener("click", () => pickModel(a, m));
        box.appendChild(row);
      }
      if (states.some((s) => s.state === "checking") && !statesTimer) {
        const level = menuLevel;
        statesTimer = setTimeout(async () => {
          statesTimer = null;
          await loadAgents().catch(() => {});
          if (!menu.hidden && menuLevel === level) buildMenu();
        }, 3000);
      }
      return;
    }
    for (const m of (a && a.models && a.models.length ? a.models : [""])) {
      // A Claude alias reads as its family; a Codex model is its own name,
      // version and all ("gpt-6-luna"). Only an empty entry -- an assistant
      // with no list -- falls back to the assistant's name.
      const row = menuRow(MODEL_LABELS[m] || m || (a ? a.name : ""),
                          { press: `agent_menu_model_${m}`, tick: chosen.agent === menuLevel && chosen.model === m });
      row.addEventListener("click", () => pickModel(a, m));
      box.appendChild(row);
    }
  }
  // A row of a vendor's models picked: that model from now on.
  function pickModel(a, m) {
    chosen = { agent: menuLevel, model: m, name: a ? a.name : menuLevel };
    servedModel = "";
    saveChoice();
    paintChoice();
    menu.hidden = true;
    menuLevel = "";
    buildMenu();
  }

  // The button opens the menu, and the same button closes it again -- that is how
  // someone backs out without picking anything. Always reopen at the top level so
  // the menu never comes back showing one vendor's models out of nowhere.
  wire("picker", () => {
    modelBtn.addEventListener("click", async () => {
      if (!menu.hidden) { menu.hidden = true; return; }
      // The check runs once, at launch. If it failed -- a server still starting
      // up answers nothing -- the menu is empty and the user cannot change
      // assistant at all. Opening the picker is the moment to ask again.
      if (!agentList.length) await loadAgents();
      menuLevel = "";
      buildMenu();
      menu.hidden = false;
      // And ask who is signed in, because signing in happens in a Terminal
      // while this window is open: the user ran codex login and the picker
      // still said "not signed in", with no way to correct it but a restart
      // (user, 2026-09-11). Opening the picker is exactly when it matters and
      // is the one moment worth a child process for -- the server keeps its
      // answer a minute, so holding the menu open costs nothing more. The
      // answer lands after the menu is drawn, so it is drawn again.
      recheckLogin(() => { if (!menu.hidden) buildMenu(); });
    });

    // It now opens upward, over the timeline, so a click anywhere else has to put
    // it away -- otherwise it parks on top of the bars the user turned to read.
    document.addEventListener("click", (e) => {
      if (menu.hidden) return;
      if (menu.contains(e.target) || modelBtn.contains(e.target)) return;
      menu.hidden = true;
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !menu.hidden) menu.hidden = true;
    });
  });

  let recheckedLogin = false;   // see loadAgents: one second look, never a loop
  // Each check is a child process, so none is started until the strip is on
  // screen AND there is something to say to it. The "agent-open" class outlives
  // the screen that set it, which is why the screen is asked as well as the
  // class.
  function stripInUse() {
    const screen = getScreen();
    return screen === "home" || screen === "done" || screen === "running"
      || document.body.classList.contains("agent-open");
  }

  // Somebody who never opens a job never spawns a thing.
  let loginAsked = false;
  function ensureLoginChecked() {
    if (loginAsked || !stripInUse()) return;
    loginAsked = true;
    loadAgents({ login: true }).catch(() => {});
  }

  /**
   * Ask again whether the CLIs are signed in. Called when a turn ends in the
   * CLI saying it has no credentials: the strip asks once per launch, so
   * signing out while the app is open left it saying "signed in" under a
   * failure that was the signing out (user found it, 2026-09-11).
   */
  function recheckLogin(after) {
    // Twice. The server keeps each answer for a minute and refreshes behind
    // the request, so the first ask starts a fresh check and hands back the
    // stale one it already had -- which is the very answer being corrected.
    // The second ask, a moment later, is the one that gets the new value.
    const done = after || (() => {});
    loadAgents({ login: true }).then(done).catch(() => {});
    setTimeout(() => {
      if (stripInUse()) loadAgents().then(done).catch(() => {});
    }, 1800);
  }
  // Each sentence is a function, so it is read in the language of the moment it
  // is drawn. `notice` holds the function itself: compared by which one it is,
  // never by its words, which change with the language.
  const CHECK_FAILED = () => t("Could not check which assistants are available.");
  // What the strip says when it cannot answer, short enough for the heading
  // row and the input box (user, 2026-09-10). The full stop is for the log.
  const NONE_READY = () => t("Install Claude Code or Codex");
  const SIGN_IN = () => t("Sign in to Claude or Codex.");
  // Two lines for two situations. With nothing signed in the picker leaves the
  // row (there is nothing to pick), the box gets the whole width, and the
  // sentence that names both fits in it. With one of the two signed in the
  // picker stays -- switching to it is the fix -- and the box has 107px, which
  // holds the state and nothing else (user, 2026-09-10).
  const SIGN_IN_BOX = () => t("Sign in to Claude or Codex.");
  const SIGN_IN_NARROW = () => t("Not signed in");
  // The Terminal command is the one thing here a person cannot guess, and it
  // is said once: the log keeps it, the rows and the heading stay short.
  let signInHintSaid = false;
  // That sentence, kept so it can go once the sign-in lands: left in the log
  // it went on saying "not signed in" under a strip that said signed in
  // (Mac tester, 2026-09-28).
  let signInHint = null;

  async function loadAgents({ login = false } = {}) {
    // Whether the list arrived, said plainly. An empty list happens to mean the
    // fetch failed today, but only because the server always answers with one
    // row per assistant -- a flag says what is meant and cannot go quietly wrong.
    let arrived = false;
    try {
      // ?login=1 is what allows the server to spend a child process on asking
      // each CLI whether it is signed in. Off by default, so the first screen --
      // where the assistant is not even on show -- starts nothing.
      const r = await fetch("/api/agent/status" + (login ? "?login=1" : ""));
      // ChatGPT's translation sign-in rides on the same list; it is not an assistant.
      agentList = ((await r.json()).agents || []).filter((a) => !a.sign_in_only);
      arrived = true;
      // Only the fetch's own notice is cleared here. NONE_READY is judged
      // below, from what is in the list -- clearing it first is how the two
      // loads of every launch (the plain one, then the login check) each said
      // it: both had already started before either could mark it said.
      if (notice === CHECK_FAILED) notice = "";
    } catch {
      agentList = [];
      // Say it once. A retry that fails again should not stack up bubbles.
      if (notice !== CHECK_FAILED) bubble("ai", CHECK_FAILED());
      notice = CHECK_FAILED;
    }
    // A saved choice only stands if that assistant is still usable -- but a list
    // that never arrived is no evidence that it isn't, and throwing the pick away
    // there is what left the locked strip saying "Model" mid-dub.
    const still = agentList.find((a) => a.id === chosen.agent && a.installed && a.supported);
    if (arrived && !still) {
      // Back to a default rather than to nothing, for the reason above -- but to
      // one this machine can actually run, which is not always the first choice.
      const first = agentList.find((a) => a.installed && a.supported);
      chosen = !first ? { agent: "", model: "" }
        : first.id === DEFAULT_CHOICE.agent ? { ...DEFAULT_CHOICE }
        : { agent: first.id, model: first.models[0] || "", name: first.name };
    }
    // A pick saved before the name was stored would fall back to the raw id and
    // read "claude · Opus". Write the vendor's spelling in the moment we have it.
    if (still && chosen.name !== still.name) { chosen.name = still.name; saveChoice(); }
    buildMenu();
    paintChoice();
    // The server checks the CLIs' logins behind its own answer, so a list that DID
    // ask can arrive before that landed. Look once more, a moment later -- and
    // look without the flag, because the check it would ask for is already
    // running: the second look only has to read what it left behind.
    // Only after a look that asked (a plain load must never arm this -- that is
    // how the first screen ended up starting the checks 1.2s after every launch),
    // only while the strip is still in use, and once, never in a loop.
    if (login && arrived && !recheckedLogin
        && agentList.some((a) => a.installed && a.supported && a.logged_in == null)) {
      recheckedLogin = true;
      setTimeout(() => {
        if (!stripInUse()) return;   // the user left before the second look
        loadAgents().catch(() => {});
      }, 1200);
    }
    // Same reason: a list that never arrived says nothing about what is
    // installed, and "install one of these three" is the wrong thing to tell
    // someone who already has one. The fetch's own message stands instead.
    if (arrived && !agentList.some((a) => a.installed && a.supported)) {
      if (notice !== NONE_READY) bubble("ai", t("Install Claude Code or Codex."));
      notice = NONE_READY;
      paintChoice();
    } else if (arrived && notice === NONE_READY) {
      notice = "";   // one got installed since
      paintChoice();
    }
    // The log is where the sentence goes. The box beside it has room for three
     // words and the picker for none, so this is the one place that can say
     // both what is wrong and what to do about it (user, 2026-09-10). Said once
     // -- it is the same sentence every time the strip is painted.
    if (arrived && signInHint && !signedOutChoice()) {
      signInHint.remove();
      signInHint = null;
      signInHintSaid = false;   // a later sign-out is said again
    }
    if (arrived && !signInHintSaid && signedOutChoice()) {
      signInHintSaid = true;
      // Same rule as the line above: name the one that is out when the other
      // is there to switch to, and both when neither is.
      const out = signedOutChoice();
      // The button at the top signs in: one short sentence says so.
      signInHint = bubble("ai", anySignedIn()
        ? t("{name} is not signed in. Pick another assistant, or press Sign in above.", { name: out.name })
        : t("Sign in to Claude or Codex to use this. Press a button above."));
    }
  }

  // A red line the user can act on, and nothing more: the program's own words
  // stay in the app's log (user, 2026-09-28 -- a raw "thread/resume failed ...
  // code -32600" under Details was not something anyone using the app needs).
  function showError(message) {
    const d = document.createElement("div");
    d.className = "assistant-err";
    d.textContent = message;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }

  // The three things the log can hold: a message, a step chip, and the dots that
  // say a turn is running. Each appends and scrolls, so the newest is in view.
  // The one way a model download starts from the conversation: the person
  // presses Download here. The agent can only put the card up (2026-09-26,
  // after Codex started 7.6 GB by itself). Pressed once, it cannot be pressed
  // again.
  async function offerDownload(id) {
    let row = null;
    try {
      row = ((await (await fetch("/api/models")).json()).models || []).find((m) => m.id === id) || null;
    } catch { row = null; }
    if (!row || row.state === "ready" || row.state === "downloading") return;
    const gb = ((row.bytes || 0) / 1e9).toFixed(1);
    const card = document.createElement("div");
    card.className = "offer-card";
    const title = document.createElement("div");
    title.className = "offer-title";
    title.textContent = t("Download {name}?", { name: row.name });
    const sub = document.createElement("div");
    sub.className = "offer-sub";
    sub.textContent = t("{gb} GB · on this computer", { gb });
    const btns = document.createElement("div");
    btns.className = "offer-btns";
    const yes = document.createElement("button");
    yes.type = "button"; yes.className = "btn btn-primary btn-sm"; yes.textContent = t("Download"); yes.setAttribute("data-press", "agent_offer_download");
    const no = document.createElement("button");
    no.type = "button"; no.className = "btn btn-outline btn-sm"; no.textContent = t("Not now"); no.setAttribute("data-press", "agent_offer_not_now");
    yes.addEventListener("click", async () => {
      yes.disabled = no.disabled = true;
      try {
        const r = await fetch(`/api/models/${encodeURIComponent(id)}/download`, { method: "POST" });
        if (!r.ok) {
          const detail = (await r.json().catch(() => ({}))).detail;
          throw new Error(typeof detail === "string" ? detail : t("Could not start the download."));
        }
        btns.remove();
        sub.textContent = t("Downloading · {gb} GB", { gb });
        emit("persodub:models-changed");
        // Follow it to the end: set once, the line said Downloading long after
        // the model was ready (Windows, 2026-09-26). A stopped one is followed
        // too, at a slower pace: resumed in Settings and finished, it still
        // said "Download stopped" (Windows H9/H10, 2026-10-06).
        const follow = async () => {
          if (card.isConnected === false) return;
          let m = null;
          try {
            m = ((await (await fetch("/api/models")).json()).models || []).find((x) => x.id === id) || null;
          } catch { m = null; }
          if (m && m.state === "ready") { sub.textContent = t("Downloaded · {gb} GB", { gb }); return; }
          const stopped = m && m.state !== "downloading";
          if (stopped) sub.textContent = t("Download stopped. Resume it in Settings.");
          else if (m) sub.textContent = t("Downloading · {gb} GB", { gb });
          setTimeout(follow, stopped ? 5000 : 2000);
        };
        setTimeout(follow, 2000);
      } catch (e) {
        sub.textContent = errorText(e);
        yes.disabled = no.disabled = false;
      }
    });
    no.addEventListener("click", () => { btns.remove(); sub.textContent = t("Not downloaded."); });
    btns.append(yes, no);
    card.append(title, sub, btns);
    log.appendChild(card);
    log.scrollTop = log.scrollHeight;
  }

  function bubble(cls, text) {
    const d = document.createElement("div");
    d.className = "bubble " + cls;
    // Only the assistant's own words are marked up. What the user typed is shown
    // exactly as it was typed.
    if (cls === "ai") { d.dataset.raw = text; renderReply(d, text); }
    else d.textContent = text;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }

  // One chip per RUN of calls to the same step. The assistant calls a tool once
  // per line, so twenty rewritten lines used to be twenty chips all saying
  // "Rewriting a line"; now they are one chip saying which lines.
  // { label, lines, calls, finished, node, text } while a run is open, else null.
  let run = null;

  // What the chip on screen says right now, and which mark it wears: spinning
  // while any of its calls is still out, ticked once they are all back.
  function paintRun() {
    let text = chipText(run.label, run.lines);
    // "· 1 of 2" -- how far through the run it is. Only worth saying while there
    // is more than one call in the chip and one of them has yet to land.
    if (run.calls > 1 && run.finished < run.calls) {
      text = t("{step} · {done} of {total}", { step: text, done: run.finished, total: run.calls });
    }
    run.text.nodeValue = text;
    const settled = run.finished >= run.calls;
    const mark = run.node.querySelector(".chip-mark");
    if (mark) mark.innerHTML = settled ? (run.note ? MARK_NOTE : MARK_DONE) : MARK_RUNNING;
    if (settled) run.node.classList.add("chip-done");
    else run.node.classList.remove("chip-done");
    log.scrollTop = log.scrollHeight;
  }

  // One more call to a step. The same step as the one on screen grows that chip;
  // a different one starts a new chip and finishes whatever was above it.
  function chipStep(label, line, note) {
    if (!run || run.label !== label) {
      settlePrevious();
      const d = document.createElement("div");
      d.className = "chip";
      d.innerHTML = '<span class="chip-mark">' + MARK_RUNNING + '</span>';
      if (note) d.dataset.note = "1";
      const text = document.createTextNode("");
      d.appendChild(text);
      log.appendChild(d);
      // A transport step is the CLI telling us something went wrong, never a
      // piece of work it finished: it settles with a dash rather than a tick.
      run = { label, lines: [], calls: 0, finished: 0, node: d, text, note };
    }
    run.calls += 1;
    if (typeof line === "number" && !run.lines.includes(line)) {
      run.lines.push(line);
      run.lines.sort((a, b) => a - b);
    }
    paintRun();
  }

  // A call in the chip on screen has landed. Which one it was is not said and
  // does not matter -- the chip is counting its own run, and a call that comes
  // back after the run is closed has nothing left to count.
  function chipFinished() {
    if (!run) return;
    run.finished = Math.min(run.finished + 1, run.calls);
    paintRun();
  }

  // Only one chip is ever "in progress": the previous step is finished the moment
  // the next one starts, so ticking it off keeps the column honest. A word from
  // the assistant closes the run too -- otherwise a later call to the same tool
  // would join a chip that sits ABOVE what was said in between, and the column
  // would no longer be in the order things happened.
  function settlePrevious() {
    // The run is over, so its count is over too: a chip left saying "1 of 2"
    // under a tick would be counting calls nothing is waiting for any more.
    if (run) { run.finished = run.calls; paintRun(); }
    run = null;
    const chips = log.querySelectorAll(".chip:not(.chip-done)");
    chips.forEach((c) => {
      c.classList.add("chip-done");
      const mark = c.querySelector(".chip-mark");
      if (mark) mark.innerHTML = c.dataset.note ? MARK_NOTE : MARK_DONE;
    });
  }

  function thinking(label) {
    const d = document.createElement("div");
    d.className = "thinking";
    // The mascot, tilting its head under a question mark while the turn is
    // thought over (owner, 2026-11-16: the tilt, small, the size it would
    // have beside an answer). In a <div>: the label is this line's only <span>.
    d.innerHTML = '<div class="think-mascot"><img src="/mascot.png" alt=""><i>?</i></div>';
    const s = document.createElement("span");
    s.textContent = label;
    d.appendChild(s);
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }

  // "A turn is on air, so the button says Stop and the row will not send." It is
  // put down the moment Stop is pressed rather than when the stream finally ends,
  // because the point of Stop is being able to type the next thing at once.
  let busy = false;
  // On the page too, as body[data-agent-turn]: Settings reads it before it
  // starts the page again in a new language, because leaving the page ends
  // the turn on air (app/api/agent.py).
  function setBusy(on) {
    busy = on;
    document.body.dataset.agentTurn = on ? "on" : "";
  }
  // Which turn is the current one. A stopped turn's stream runs on for a moment
  // after the next has started, and without this its clean-up would put the new
  // turn's button back to Send.
  let turnToken = 0;
  // The running turn's stream, so Stop can cut it mid-sentence -- asking the
  // server alone left the text pouring in for seconds (user feedback).
  let turnAbort = null;
  // The first turn after the page opens starts a new conversation, and so
  // does the next turn after New chat: the panel used to carry an invisible
  // old conversation across launches, and a long one kept following its old
  // habits over new instructions (Windows F36, 2026-10-08).
  let fresh = true;
  if ($("assistantNewChat")) {
    $("assistantNewChat").addEventListener("click", () => {
      if (busy) stopTurn();
      log.innerHTML = "";
      fresh = true;
      bubble("ai", t("New conversation.")).className += " new-chat";   // the examples stay under it (static/css/app.css)
    });
  }

  // Press Stop, and the server ends the CLI. The conversation is not lost: the
  // CLI is asked to go rather than shot, so the next message carries on.
  async function stopTurn() {
    if (!busy) return;
    setBusy(false);
    paintGo();
    turnAbort?.abort();
    try { await fetch("/api/agent/stop", { method: "POST" }); }
    catch { /* the turn ends on its own when the server is gone */ }
  }

  // Esc stops a running turn from anywhere: on a maximized window the Stop
  // button sits far away (user request 2026-09-01). Fields keep their own
  // Escape meaning -- a script cell reverts, an input drops focus -- so the
  // key only reaches the agent when nothing is being typed.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !busy) return;
    const a = document.activeElement;
    if (a && (a.isContentEditable || a.tagName === "INPUT" || a.tagName === "TEXTAREA")) return;
    e.preventDefault();
    pressStep("assistant_stop_esc");   // Stop by key: no click to record
    stopTurn();
  });

  // The muted line under whatever the turn had already said.
  function stoppedLine() {
    const d = document.createElement("div");
    d.className = "assistant-stopped";
    d.textContent = t("Stopped");
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }

  // The jobs the agent started already said, so a turn that looks again says none twice.
  const startsSaid = new Set();
  // Which jobs began during the turn: the list's own record of when (jobs.py
  // "created", this computer's clock). shortcut: a dub a person starts by hand
  // in the same seconds would count as the agent's too; the agent's tool
  // answers would have to carry the job id to tell them apart.
  async function sayAgentStarts(since) {
    let jobs = [];
    try { jobs = (await (await fetch("/api/dub/jobs")).json()).jobs || []; } catch { return; }
    for (const job of jobs) {
      if (startsSaid.has(job.id) || !(Date.parse(job.created) >= since)) continue;
      startsSaid.add(job.id);
      if (job.kind === "erase" || job.kind === "voice") record("tool_started", { tool: job.kind, from: "agent", ...(job.kind === "voice" ? voiceProps(job) : {}) });
      else if (!job.kind || job.kind === "dub") record("dub_started", { ...startedFromJob(job), agent: true });
    }
  }

  async function ask(message) {
    // The same allow-list submit() had stood here too, so removing one without
    // the other would have moved the silent refusal rather than ended it.
    // Every message sent, however it was sent: Enter leaves no press behind (2026-12-09). Never its words.
    record("agent_asked", { agent: chosen.agent, model: chosen.model });
    const token = ++turnToken;
    const askedAt = Date.now();
    let mayHaveStarted = false;
    setBusy(true);
    paintGo();
    bubble("me", message);
    let answer = null;
    // Two jobs, two variables. `answer` is only "which bubble am I appending to",
    // and a chip deliberately clears it so the next thing said starts below the
    // step. `saidSomething` is "did this turn say anything at all", which is what
    // the end of the turn asks -- reading `answer` for that printed "(empty
    // answer)" under a good reply whose last event happened to be a step.
    let saidSomething = false;
    let touchedScript = false;
    // A job the agent queued or cancelled: the Projects list only re-read its
    // rows when the person moved screens, so a cancel showed "queued" for over
    // a minute (Windows full test, 2026-09-25).
    let touchedJobs = false;
    // A model the agent offered: its Download button goes up when the call
    // is back. Only that press downloads (download_model never does).
    let offerModel = null;
    let remadeVoices = false;
    let dots = thinking(t("Thinking…"));
    const clearDots = () => { if (dots) { dots.remove(); dots = null; } };
    // A slow turn should say so rather than look stuck.
    const slow = setTimeout(() => {
      if (!dots) return;
      dots.querySelector("span").textContent = t("Still working…");
      // From here the words are drawn beside the bubble, not only read out.
      dots.classList.add("thinking-slow");
    }, 12000);

    turnAbort = new AbortController();
    try {
      const freshTurn = fresh;
      fresh = false;
      const res = await fetch("/api/agent/chat", {
        method: "POST",
        signal: turnAbort.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          agent: chosen.agent,
          model: chosen.model,
          resume: !freshTurn,
          // Whatever job is on screen. Without it the assistant asks for a job
          // number the user never sees.
          //
          // Except on the erase screen: the id parked for the strip is the
          // last DUB opened, and an erase is a different job with no script
          // at all. Sending it there had the assistant answering about a dub
          // the user was not looking at -- and "fix line 3" would have gone
          // to it (Windows saw the first half of that, 2026-09-11). No id is
          // the honest answer: the home screen sends none either.
          job_id: getScreen() === "erase" ? null : getJobId(),
          // A draft (the work screen with no job yet), or Home's Dubbing page,
          // where a dubbing is set up (F49): the language its picker is set
          // to. The assistant quoted English while it said Korean (2026-11-23).
          draft_language: (((getScreen() === "done" && !getJobId()) || (getScreen() === "home" && $("homePageDub")?.hidden === false))
            && $("targetLangSelect")?.value) || undefined,
        }),
      });
      if (!res.ok) {
        const detail = await res.json().catch(() => ({}));
        throw new Error(detail.detail || t("{app} answered {status}.", { status: res.status }));
      }

      // The body is one JSON event per line, arriving as the turn runs.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          let ev;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.kind === "start") {
            // Which model actually answered, in its own words:
            // "claude-opus-5", "gpt-5.6-sol". It used to be matched back to
            // its alias, so a thing that had just called itself opus-5 was
            // shown as "Opus" (user, 2026-09-11). The saved choice is left
            // alone -- this says what answered, not what to ask for next.
            if (ev.model && ev.model !== servedModel) { servedModel = ev.model; paintChoice(); }
          } else if (ev.kind === "progress" && ev.done) {
            // A call the chip on screen is already counting has come back.
            chipFinished();
            // The job is queued or cancelled now, not when the agent stops
            // talking: waiting for the turn left the list stale while it went
            // on (Windows recheck, 2026-09-25).
            if (touchedJobs) emit("persodub:jobs-changed");
            if (offerModel) { const id = offerModel; offerModel = null; offerDownload(id); }
          } else if (ev.kind === "progress") {
            clearDots(); chipStep(ev.label, ev.line, ev.tool === "transport");
            // Whatever the assistant says next belongs BELOW this step, not
            // appended to the paragraph above it. Without this, an assistant
            // that speaks before its first tool call -- which Codex does every
            // turn -- ends up with its answer printed above the steps that
            // produced it.
            answer = null;
            // The assistant just rewrote a line. Tell the script table so the
            // change shows up where the user is looking, without a refresh.
            // The chip fires when the tool is CALLED, a moment before the line is
            // actually written -- redrawing only here showed the old words back.
            // Redraw now for responsiveness, and again when the turn ends.
            // change_speaker belongs here too: it rewrites a Perso dub's
            // script on the server, and the table must catch up the same way.
            if (ev.tool === "edit_script_line" || ev.tool === "change_speaker") {
              touchedScript = true;
              emit("persodub:script-changed");
            }
            // The remake is told at the end of the turn instead (below): this
            // chip fires when the tool is CALLED, and reloading the player then
            // would fetch the video halfway through being written again.
            // retranslate_lines rewrites the words only, and takes a while:
            // the table is drawn again when the turn ends.
            if (ev.tool === "retranslate_lines") touchedScript = true;
            if (ev.tool === "remake_voices") remadeVoices = true;
            if (JOB_TOOLS.has(ev.tool)) touchedJobs = true;
            if (START_TOOLS.has(ev.tool)) mayHaveStarted = true;
            if (ev.tool === "download_model" && ev.model) offerModel = ev.model;
          }
          else if (ev.kind === "text") {
            clearDots();
            settlePrevious();
            if (!answer) answer = bubble("ai", "");
            saidSomething = true;
            answer.dataset.raw += ev.text;
            renderReply(answer, answer.dataset.raw);
            log.scrollTop = log.scrollHeight;
          } else if (ev.kind === "error") {
            clearDots();
            settlePrevious();
            // The engine's sentence (app/agents/), English; its keys are added
            // to the page's tables by hand, and one with none reads as it came.
            showError(t(ev.message));
            // The CLI just told us it has no credentials -- a flag from the
            // reader that knows each CLI's way of saying it, not a phrase
            // matched here. The strip above still says the opposite, because
            // it asked at launch and this happened after (user, 2026-09-11).
            if (ev.signed_out) recheckLogin();
            // A model the account turned down is off the server's list now;
            // read it again so the menu stops offering it.
            if (ev.models_changed) recheckLogin(() => { if (!menu.hidden) buildMenu(); });
          } else if (ev.kind === "done") {
            clearDots();
            settlePrevious();
            // Stopped on purpose. Not an empty answer, and not a failure --
            // whatever it had said stays, with a line under it saying why it
            // ends there.
            if (ev.stopped) stoppedLine();
            else if (!saidSomething && ev.text) bubble("ai", ev.text);
            else if (!saidSomething) bubble("ai", t("(empty answer)"));
          }
        }
      }
    } catch (e) {
      clearDots();
      settlePrevious();
      // A cut stream is the Stop working, not a failure.
      if (e && e.name === "AbortError") stoppedLine();
      else showError(errorText(e));
    } finally {
      clearTimeout(slow);
      // The writes have certainly landed by the time the turn is over, so this is
      // the redraw that is guaranteed to show the new words.
      // The remake redraws the table as well, so a turn that did both needs the
      // one redraw and not two racing each other.
      if (touchedScript && !remadeVoices) {
        emit("persodub:script-changed");
      }
      // Same reason, and the player with it: the remake rebuilds the video in
      // place, and the turn being over is what says the new file is whole.
      if (remadeVoices) emit("persodub:voices-remade");
      if (touchedJobs) emit("persodub:jobs-changed");
      if (mayHaveStarted) sayAgentStarts(askedAt);
      // A turn that ends having shown nothing at all is the failure that looks
      // exactly like the app being broken. Say so instead.
      if (dots) { clearDots(); bubble("ai", t("No answer came back. Try sending that again.")); }
      // Only if this is still the turn on air: a stopped one finishing after the
      // next has started must not say the row is free when it is not.
      if (token === turnToken) setBusy(false);
      paintChoice();
      log.scrollTop = log.scrollHeight;
    }
  }

  function submit() {
    // No screen is refused. There was an allow-list here -- done, home,
    // running -- and every screen outside it was turned away in silence: the
    // strip open, the button pressable, the words left sitting in the box and
    // nothing happening. Running was the first to be caught that way
    // (2026-09-09) and failed was the second: the controls were unlocked
    // without this line being unlocked with them, so the one screen where
    // someone most wants to ask "why did this fail?" swallowed the question
    // (Windows found it, 2026-09-11).
    //
    // If the strip can be typed into, what is typed gets sent. Whether there
    // is a job to talk about is a separate question, and one the assistant
    // answers better than a guard here can: the home screen has none either,
    // and "dub the files in this folder" needs none.
    const message = input.value.trim();
    if (!message || busy) return;
    if (!chosen.agent) { menu.hidden = false; return; }
    input.value = "";
    input.style.height = "auto";
    setCollapsed(false);
    ask(message);
    paintGo();
  }

  // The box stays typeable while an answer is coming, so Enter has to mean
  // something there: stop the answer, then send what was typed -- in that order,
  // and waiting for the stop, so the CLI has gone before the next turn asks it to
  // carry the conversation on.
  input.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter" || e.shiftKey) return;
    // Korean (and any IME) fires Enter once more to settle the syllable being
    // composed. Acting on that one sent the leftover syllable as a message of
    // its own -- and stopped the turn in flight to do it. keyCode 229 is the
    // same event as Safari reports it.
    if (e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (busy && input.value.trim()) await stopTurn();
    submit();
  });
  const typed = () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
    paintGo();      // pressable only once there is something to send
  };
  input.addEventListener("input", typed);
  // Wired once, here, rather than in paintChoice -- that runs on every screen
  // change, and a listener added there would stack up a press per repaint.
  wire("send button", () => {
    goBtn.addEventListener("click", () => {
      if (busy) stopTurn();
      else submit();
    });
  });

  // Open means the conversation is on show above the input row; closed is the
  // heading row and the input row alone. Clicking the input row is the other way
  // back in; the fold in the heading row goes both ways and says which it is
  // doing -- to a reader, through its arrow, and to a screen reader, through
  // aria-expanded.
  const AGENT_OPEN_KEY = "persodub.layout.agentOpen";
  function setCollapsed(collapsed) {
    // The class first, on its own: it is what the CSS folds the strip by, so it
    // has to land even if the button that says which way it went has gone.
    document.body.classList.toggle("agent-open", !collapsed);
    try { localStorage.setItem(AGENT_OPEN_KEY, collapsed ? "0" : "1"); } catch { /* private window */ }
    wire("fold", () => {
      const fold = $("assistantFold");
      const words = collapsed ? t("Show the conversation") : t("Hide the conversation");
      fold.setAttribute("aria-expanded", String(!collapsed));
      fold.setAttribute("aria-label", words);
      fold.title = words;
    });
    paintChoice();
    wire("input", () => { if (!collapsed) input.focus(); });
  }

  wire("fold", () => {
    $("assistantFold").addEventListener("click", () => {
      setCollapsed(document.body.classList.contains("agent-open"));
    });
  });
  wire("input", () => {
    input.addEventListener("focus", () => setCollapsed(false));
  });

  // Closed on launch, the way the mockup opens: one row under the timeline. The
  // model list loads now regardless -- the picker is on show even when closed --
  // but without the flag that lets the server ask each CLI who it is signed in
  // as. That waits for the strip to be in use (ensureLoginChecked above).
  wire("saved pick", loadChoice);
  loadAgents().catch((e) => console.error("Dub Agent: the model list failed", e));
  // As it was when the app was closed; open the first time.
  let agentWasClosed = false;
  try { agentWasClosed = localStorage.getItem(AGENT_OPEN_KEY) === "0"; } catch { /* private window */ }
  setCollapsed(agentWasClosed);
}
