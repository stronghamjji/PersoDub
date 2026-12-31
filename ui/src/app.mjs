// The page's script. static/index.html imports it from its one inline module
// block, which it used to be: it was lifted out unchanged (2026-10-10), so the
// order below is still the order the page starts in, and that order is
// behaviour. initEscapeKey() runs first, so Escape is answered before any
// dialog's own listener; openLastScreen() runs last, once everything it can
// open is wired; and the hooks assigned further down (workFrame,
// leaveEraseTimeline, fitWorkLayout, dubRestart) are read only
// when called, or checked for null first.
//
// Its imports are "./x.mjs": app/main.py stamps that form (and "/js/x.mjs")
// with the launch token, so an update never runs this file against a module a
// browser kept from the version before.
import { otherLanguageForms } from "./langChips.mjs";
import { LANGUAGES, buildDubFormData, buildBatchForms, startDubJob, pollDubJob, cancelDubJob, parseProgress, applyEngineAvailability, probeSource, engineChips, engineLine, voiceLabel, dubAgainSource, holdDownload, downloadVideoUrl } from "./dubApi.mjs";
import { gb, stageNeeds, modelStatusLine, downloadChipText } from "./modelsUi.mjs";
import { initModelsUi } from "./modelsDialog.mjs";
import { choiceReady, initStagePickers } from "./stagePicker.mjs";
import { initSubtitleOverlay } from "./subtitleOverlay.mjs";
import { initEscapeKey } from "./escapeKey.mjs";
// Escape closes what is on top, and one menu is open at a time
// (ui/src/escapeKey.mjs). First, so it is asked before every dialog's own listener.
initEscapeKey();
import { initRadioKeys } from "./radioKeys.mjs";
// The arrow keys move along a row of choices (ui/src/radioKeys.mjs).
initRadioKeys();
import { keyPress, record, startEvents } from "./events.mjs";
// The buttons pressed and screens shown, while Settings > Privacy allows it
// (ui/src/events.mjs). Early, so no press goes unseen.
startEvents();
import { initSettingsUi } from "./settingsDialog.mjs";
import { initPlainPicks } from "./plainPick.mjs";
import { initWhatsNew } from "./whatsNew.mjs";
import { initHomePages } from "./homePages.mjs";
import { initVoiceScreen } from "./voiceScreen.mjs";
import { initKeyWindow } from "./keyWindow.mjs";
import { initChatgptSignIn } from "./chatgptSignIn.mjs";
import { flagOf, initNewProjectUi } from "./newProject.mjs";
import { initEraseScreenUi, PACK_ID as ERASER_PACK_ID } from "./eraseScreen.mjs";
import { initProjectsUi, shownName } from "./projects.mjs";
import { initHomeScreen } from "./homeScreen.mjs";
import { initHomeSidebar, homeAgentHidden, openHomeAgent } from "./homeSidebar.mjs";
import { initFeedbackSheet } from "./feedbackSheet.mjs";
import { initHelpSheet } from "./helpSheet.mjs";
import { persoLink, persoPricingLink, persoResultLink } from "./persoLinks.mjs";
import { countedOnce } from "./reportedOnce.mjs";
import { initRunningScreenUi, stoppedMark, outOfCredits } from "./runningScreen.mjs";
import { translatorChoices } from "./translatorChoice.mjs";
import { initScriptTableUi } from "./scriptTable.mjs";
import { scriptChecker, LOOK_EVERY_MS } from "./scriptWatch.mjs";
import { initTimelineUi, TL_LABEL_PX } from "./timeline.mjs";
import { playRange, cancelRange } from "./playRange.mjs";
import { initDonePlayer } from "./donePlayer.mjs";
import { initJoinPlayer } from "./joinPlayer.mjs";
import { initLeftTabs } from "./leftTabs.mjs";
import { initWorkFrame } from "./workFrame.mjs";
import { initPlayerFoot, clockLine } from "./playerFoot.mjs";
import { initDraftImport } from "./draftImport.mjs";
import { openSeparated, importCaptions, eraseToDub, fetchDownload, continueFrom, fetchPersoSpace } from "./dubApi.mjs";
import { initNewProjectWindow } from "./newProjectWindow.mjs";
import { initDraftSetup } from "./draftSetup.mjs";
import { initLanguageRow, alreadyDubbed, choicesOf, projectKey } from "./languageRow.mjs";
import { stepsHtml, toolsCrowd } from "./stepsBar.mjs";
import { initConfirmDialogs } from "./confirmDialogs.mjs";
import { initExportDialog } from "./exportDialog.mjs";
import { clearDraft, getDraft, keptSeconds, onDraftChange, setDraft, setRanges, setDraftRatio } from "./draft.mjs";
import { readKept, keepDraft, keepFetched, dropKept, draftMark } from "./keptDrafts.mjs";
import { initRatioUi } from "./ratio.mjs";
import { wireUpdates } from "./updateWindow.mjs";
import { createDubTracker, refusedProps, startedFromForm, startedFromJob } from "./dubTrack.mjs";
import { fmtClock, fmtClockTenths, fmtLength, escapeHtml, errorText, serverText, statusParts, rawLogLines, restartFailure, restartRanOutOfMemory } from "./format.mjs";
import { currentLanguage, LANGUAGE_SHORT, languageName, pageLanguage, savedSettings, t, useLanguage } from "./i18n.mjs";
import { paintMarkupWords } from "./markupWords.mjs";
import { isAudio, dubFormatProblem, videoFormatProblem } from "./mediaKind.mjs";
import { applyTheme, initialTheme, THEME_KEY } from "./theme.mjs";
import { createNotices } from "./notice.mjs";
import { createOutsideAsks } from "./outsideAsks.mjs";
import { initOutsideConnect } from "./outsideConnect.mjs";
import { createJobWatch, createListWatch, countEnded, sayOutsideStarts } from "./jobWatch.mjs";
import { waitWhileStarting } from "./engineWait.mjs";

// The language before anything is drawn, so the first paint is already in it
// (ui/src/i18n.mjs; capped, so a slow answer only means starting in English).
// The markup's words that cannot carry data-i18n follow it (ui/src/markupWords.mjs).
await pageLanguage();
paintMarkupWords();
// Light or dark as last picked (the page's head stamped it already); said
// again so the shell's frame and title bar match it (ui/src/theme.mjs).
let storedTheme = null;
try { storedTheme = localStorage.getItem(THEME_KEY); } catch { /* the default */ }
applyTheme(initialTheme(storedTheme));

const $ = (id) => document.getElementById(id);

// ---------------- localStorage-backed settings ---------------------------
// The API keys moved to the backend: GET/POST /api/settings (app/main.py's
// settings_get/settings_post) reads and writes kit.env. What is left in this
// block is client-side only -- the one-time cleanup of the key values this
// localStorage entry used to hold, and dropping the old job-history key.
const SETTINGS_KEY = "persodub_settings";
const HISTORY_KEY = "persodub_job_history";

function loadSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; }
  catch { return {}; }
}
function saveSettings(s) { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }
// One-time cleanup: the pre-2026-08-04 flow stored key VALUES in localStorage.
{
  const s = loadSettings();
  if ("persoApiKey" in s || "geminiApiKey" in s) {
    delete s.persoApiKey; delete s.geminiApiKey; saveSettings(s);
  }
}
// (The Defaults section is gone: the Upload form always opens on the shipped
// defaults, so the stored defaultTranslateEngine/defaultQualityMode values --
// and the migrateStoredSettings pass that guarded them -- no longer apply.)

// The job list used to live here too, and so was lost the moment the user
// opened the app on another day or cleared their browser data. The server now
// keeps a job.json beside every video, so GET /api/dub/jobs is the list and
// this key is dead weight -- dropped once, on launch.
localStorage.removeItem(HISTORY_KEY);

// ---------------- App state ----------------
const state = {
  linkProbe: null,    // {url, title, duration_sec, thumbnail_url} once a link probes OK
  newProject: null,   // {file, probe, trim} -- what the New project dialog is working on
  jobId: null,
  job: null,
  pollGeneration: 0, // bumped whenever we switch jobs, so a stale poll loop stops itself
};
// A dubbing's stages for the charts, off every job record the page reads
// (ui/src/dubTrack.mjs).
const dubTrack = createDubTracker({ parse: parseProgress });

// ---------------- The top bar's pane button ----------------
// Pressed = open. It presses the agent strip's fold, so it stays a remote and
// never a second source of truth; the observers below repaint whichever way
// the column was opened. The left panel's and the timeline's buttons are gone
// (owner, 2026-12-28): the timeline folds by its own arrow
// (ui/src/timeline.mjs), and a left panel closed with its button before comes
// back, its remembered state dropped once, on launch.
localStorage.removeItem("persodub.layout.leftPanelOpen");
function paintPanes() {
  const open = document.body.classList.contains("agent-open") && !homeAgentHidden(document.body);
  $("paneAgent").classList.toggle("on", open);
  $("paneAgent").setAttribute("aria-pressed", String(open));
}
// On Home the column is held back until asked for (ui/src/homeSidebar.mjs).
$("paneAgent").addEventListener("click", () => {
  if (homeAgentHidden(document.body)) openHomeAgent($, document.body);
  else $("assistantFold").click();
});
new MutationObserver(paintPanes).observe(document.body,
  { attributes: true, attributeFilter: ["class", "data-screen"] });
paintPanes();
// On a window squeezed too narrow the agent column folds first; the pane
// button reopens it. Only on the way DOWN through the line, so reopening it
// on a small window is respected. Folded so, it comes back on the way up,
// unless it was opened or folded by hand in between (2026-12-31).
let paneWasNarrow = window.innerWidth < 1080;
let paneFoldedByWidth = false;
window.addEventListener("resize", () => {
  const narrow = window.innerWidth < 1080;
  const open = document.body.classList.contains("agent-open");
  if (narrow && !paneWasNarrow && open) {
    $("assistantFold").click();
    paneFoldedByWidth = true;
  } else if (!narrow && paneWasNarrow) {
    if (paneFoldedByWidth && !open) $("assistantFold").click();
    paneFoldedByWidth = false;
  }
  paneWasNarrow = narrow;
});
// A press on the fold by hand ends the width's claim on it.
for (const id of ["assistantFold", "paneAgent"]) $(id).addEventListener("click", (e) => { if (e.isTrusted) paneFoldedByWidth = false; });

// ---------------- Settings modal ----------------
// The sheet itself is ui/src/settingsDialog.mjs -- it owns everything inside
// #settingsOverlay: the API keys, the Perso workspace picker, Storage, the
// Privacy switch and the About lines. What stays on this page are the
// ways IN (the gear below, the Advanced-options keys link, the models dialog
// and the out-of-credits popup all call settings.openSettings()) and the two
// things the sheet reaches back for: re-checking which engines a saved key
// makes usable, and the Models catalog, which modelsDialog.mjs paints.
// The window's title is the name the shell gives the app; a plain browser keeps the page's own.
if (window.persodubShell?.name) document.title = window.persodubShell.name;
// The page redrawn in a new language without starting again (while the Dub Agent answers).
async function relanguage(code) {
  await useLanguage(code);
  paintMarkupWords();
  $("homeLangCode").textContent = LANGUAGE_SHORT[currentLanguage()] || currentLanguage().toUpperCase();
}
// Every other dropdown of the app is the same button and list, as Settings' two are.
const settingsPicks = initPlainPicks(["persoSpaceSelect", "uiLanguageSelect", "qualitySelect", "sourceLangSelect", "voiceLang", "voiceModel",
                                      "voiceSound", "feedbackType", "keySpace"].map($));
const settings = initSettingsUi({
  $,
  paintPicks: settingsPicks.paint,
  onSaved: () => { applyEngineAvailabilityToForm(); refreshPersoSpace(); },
  // A new screen language: the page starts again, on the screen it was on.
  startAgain,
  refreshModelCatalog: () => models.refreshModels(),
  // Storage says where downloads go; only the desktop shell knows.
  shell: window.persodubShell || null,
  // The Connect buttons for a user's own Claude.
  outsideConnect: initOutsideConnect({ $, t, record }),
});


// What's new: shown once after an update, from the "Updated to" notice; a
// fresh install only records the version, and Settings > About reopens it
// (ui/src/whatsNew.mjs).
initWhatsNew({ $ });

// Help's two links open the repo's docs in the system browser, the way the
// sidebar's links do.
for (const [id, doc] of [["helpGuide", "usage"], ["helpFaq", "faq"]]) {
  $(id).addEventListener("click", (e) => {
    e.preventDefault();
    window.open(`${REPO_URL}/blob/main/docs/${doc}.md`, "_blank", "noopener");
  });
}
// The way out of a greyed-out "needs API key" option, inside Advanced options.

// ---------------- Engine availability (progressive enhancement) ----------------
// GET /api/engines reports which translate/STT engines actually work on this
// machine (e.g. no Ollama installed, no API key saved yet). A fetch failure
// or non-200 response just leaves the form at its static defaults -- see
// applyEngineAvailability in dubApi.mjs for the pure decision logic.

// Rebuilds the option's label from a base captured on first call instead of
// `textContent +=` -- this runs again after every Settings save, and
// appending unconditionally would double the suffix on a second disabled run.
// Which keyed engines have a key saved. A choice that needs one is no longer
// greyed out: picking it asks for the key on the spot (Mac tester,
// 2026-09-28 -- "needs API key" in grey said what was missing and nothing
// about where to put it).
const keySaved = { perso: true, gemini: true };
// The model behind each voice engine (GET /api/engines voice_models): the
// Text-to-speech dropdown and a job's engine line name it with the engine.
let voiceModels = {};
// Whether this computer has the memory to dub on it (GET /api/engines ram_ok),
// for the download dialog. Enough until the answer comes.
let ramOk = true;

// (loadSavedDefaults -- the GET /api/setup pass that starts those dropdowns on
// the app's saved defaults -- moved with the dialog it fills, into
// ui/src/newProject.mjs.)

async function applyEngineAvailabilityToForm() {
  // The dropdowns this greys out live in Advanced options, inside the New
  // project dialog.
  const translateSel = $("translateSelect");
  const sttSel = $("sttSelect");

  let av;
  try {
    const r = await fetch("/api/engines");
    if (!r.ok) return;
    av = await r.json();
  } catch {
    return;
  }
  const result = applyEngineAvailability(av, {
    translate: translateSel.value,
    stt: sttSel.value,
    dubMode: $("dubModeSelect").value,
    voice: $("voiceSelect").value,
  });

  keySaved.perso = !result.disable.perso;
  keySaved.gemini = !result.disable.gemini;
  voiceModels = av.voice_models || {};
  ramOk = av.ram_ok !== false;
  for (const o of $("voiceSelect").options) o.textContent = voiceLabel(o.value, voiceModels);

  $("engineWarning").textContent = result.warning || "";
}
applyEngineAvailabilityToForm();

// Picking a keyed engine with no key saved opens the key window (ui/src/keyWindow.mjs).
// Save keeps the choice; Cancel puts the dropdown back where it was.
const keyWindow = initKeyWindow({ $, keySaved, onSaved: () => { applyEngineAvailabilityToForm(); refreshPersoSpace(); },
  persoKeyLink: () => savedSettings()?.perso_signup_link });

// Picking Hunyuan before it is downloaded shows a Download button in the
// field's own hint -- a 1.1GB download must be asked for, never started by a
// mere selection (user decision 2026-08-31). An install already running (the
// dialog was reopened mid-download) resumes its progress display instead.
// ---------------- Models: hints, dialog, chip, Settings catalog ----------
// One controller over GET /api/models (ui/src/modelsDialog.mjs) owns the rows
// and the pending dub, and renders the Settings catalog and the download
// dialog. The status line under each dropdown and the topbar chip stay here,
// because they read the New project form's own selects; the controller calls
// paintModelStatusLines after every refresh so they repaint with the rest.
// Which "start again" a finished model download resumes: the New project
// dialog's own startDubbing by default, or a draft's startDraftDubbing while
// that is the one waiting on the download (ui/src/draftSetup.mjs sets this
// back before every attempt of its own, the way startDubbing does below).
let dubRestart = startDubbing;
const models = initModelsUi({
  $,
  onStartDubbing: () => dubRestart(),
  onOpenSettings: () => settings.openSettings("models"),
  // Dubbing on Perso makes the voices there; no key yet opens the key window.
  onUsePerso: () => {
    const sel = $("dubModeSelect");
    sel.value = "perso";
    sel.dispatchEvent(new Event("change"));
  },
  onRowsChanged: paintModelStatusLines,
  // The desktop app's bridge (absent in a plain browser): packs are its to install.
  shell: window.persodubShell || null,
  // Keep the catalog fresh while Settings shows it.
  keepPolling: () => $("settingsOverlay").classList.contains("open"),
  ramOk: () => ramOk,
  // The Delete dialog is made further down; it is asked only on a press.
  askToDelete: (q) => confirmDialogs.askToDelete(q),
});
// The four stage dropdowns as buttons whose lists hold every choice, the
// models not downloaded yet included (ui/src/stagePicker.mjs); painted with
// the lines under them.
// The Perso workspace the saved key pays from (ui/src/dubApi.mjs fetchPersoSpace), null while it is
// not known: on a Free plan the model row's default, and so the foot's price, is Linnet 4's.
let persoSpace = null;
function refreshPersoSpace() {
  return fetchPersoSpace().then((space) => {
    persoSpace = space;
    newProject.refillTargetLanguages();
    paintDraftFoot();
  });
}
const stagePickers = initStagePickers({ $, rowOf: (id) => models.modelRow(id) });

// One line under the dropdown, one button. Nothing missing: hidden (or Ready,
// once this session saw it busy). Something downloading or stopped: that
// row's own status, with Cancel or Resume. Otherwise every missing thing by
// name -- "Needs Translation runtime + Hunyuan · 1.4 GB" -- and one Download
// that fetches them all, in order, so a pack never arrives without a word
// about what it is or why (user, 2026-09-07).
function paintHint(el, needs, ready) {
  const active = needs.find((r) => r.state === "downloading") || needs.find((r) => r.state === "paused");
  if (active) el.dataset.everBusy = "1";
  if (!needs.length) {
    el.dataset.hintKey = "";
    if (ready && el.dataset.everBusy) {
      el.hidden = false;
      el.className = "settings-hint model-line model-ok";
      el.replaceChildren(document.createTextNode(t("Ready")));
    } else el.hidden = true;
    return;
  }
  el.hidden = false;
  const ids = needs.map((r) => r.id);
  const line = active ? modelStatusLine(active) : null;
  // Same row, same verb, same things to fetch: only the words change, and the
  // button stays, since a press that began on it would land on nothing if it
  // were drawn anew by the 2 s poll (Windows, 2026-12-06).
  const key = [active ? active.id : "", line ? line.button : "download", ids.join(",")].join("|");
  let span = el.dataset.hintKey === key ? el.children[0] : null;
  let btn = span && el.children[1];
  if (!btn) {
    el.replaceChildren();
    span = document.createElement("span");
    btn = document.createElement("button");
    btn.type = "button";
    btn.className = "keys-link";
    btn.setAttribute("data-press", "model_line_btn");
    if (active) {
      btn.textContent = line.button === "cancel" ? t("Cancel") : t("Resume");
      btn.addEventListener("click", () =>
        line.button === "cancel" ? models.cancelModel(active.id) : models.downloadAll(ids));
    } else {
      btn.textContent = t("Download");   // the size is in the sentence beside it
      btn.addEventListener("click", () => models.downloadAll(ids));
    }
    el.append(span, btn);
    el.dataset.hintKey = key;
  }
  if (active) {
    el.className = "settings-hint model-line " + line.cls;
    // A stopped one is named: "Paused" alone under a dropdown says nothing
    // about which of the things the choice needs it is.
    span.textContent = active.state === "paused"
      ? (active.error ? t("{name} paused: {error}", { name: active.name, error: active.error })
        : t("{name} paused", { name: active.name }))
      : line.text;
  } else {
    const total = needs.reduce((n, r) => n + r.bytes, 0);
    el.className = "settings-hint model-line";
    span.textContent = t("Needs {names} · {size} GB", { names: needs.map((r) => r.name).join(" + "), size: gb(total) });
  }
}

// Each field's line: what its choice still needs, each thing counted once
// (ui/src/modelsUi.mjs stageNeeds). Cloud dubbing needs no local models --
// their download lines would only confuse; the per-stage dropdowns are
// greyed by paintDubMode below.
const STAGE_FIELDS = [["sep", "sepSelect", "sepModelHint"], ["stt", "sttSelect", "sttModelHint"],
                      ["translate", "translateSelect", "translateModelHint"], ["voice", "voiceSelect", "voiceModelHint"]];
function stageLines() {
  if ($("dubModeSelect").value === "perso") return STAGE_FIELDS.map(() => ({ needs: [], ready: false }));
  return stageNeeds(STAGE_FIELDS.map(([role, sel]) => [role, $(sel).value]), models.modelRow);
}
/** What a dubbing on the form's choices downloads first, in bytes (0: nothing). */
function firstDownloadBytes() {
  return stageLines().reduce((n, line) => n + line.needs.reduce((m, r) => m + r.bytes, 0), 0);
}
// The draft's foot says that size too (ui/src/draftSetup.mjs); wired below,
// once the draft screen is.
let paintDraftFoot = () => {};
// A Qwen3-TTS download started or ended moves the voice the language starts
// on (ui/src/voiceForLanguage.mjs): set once the New project dialog is.
let followVoice = () => {};

// The parts of the model UI this page owns: the three dropdown hints and the
// topbar download chip.
function paintModelStatusLines(rows) {
  stageLines().forEach((line, i) => paintHint($(STAGE_FIELDS[i][2]), line.needs, line.ready));
  stagePickers.paint();
  paintDraftFoot();
  followVoice();
  // The one under way, not one queued behind it: before its first byte it
  // has no figure either (Windows, 2026-10-21).
  const dl = rows.find((m) => m.state === "downloading" && m.progress != null)
          || rows.find((m) => m.state === "downloading" && !m.queued)
          || rows.find((m) => m.state === "downloading");
  // The chip stands in for the download dialog, not beside it: it shows only
  // once the X hid the dialog (the dialog itself carries the percent). Same
  // rule for the erase screen, which draws its pack's percentage on its own
  // line -- the chip beside it was the same number twice (user, 2026-09-09).
  const dialogOpen = $("modelsNeededOverlay").classList.contains("open");
  const shownElsewhere = dl && dl.id === ERASER_PACK_ID
    && document.body.dataset.screen === "erase";
  $("topbarDl").hidden = !dl || dialogOpen || shownElsewhere;
  if (dl) $("topbarDl").textContent = downloadChipText(dl);
}

$("topbarDl").addEventListener("click", () => models.reopenDialogOrSettings());
// The translator decides two of the warnings over the options: its runtime
// off, and a memory slow for it.
$("translateSelect").addEventListener("change", () => applyEngineAvailabilityToForm());
// ...and the voice engine's warning is the chosen one's.
$("voiceSelect").addEventListener("change", () => applyEngineAvailabilityToForm());
// One sentence per line (they read as a wall when joined -- user feedback):
// the hint slots render these with pre-line whitespace. Getters, so each is
// read in the language of the moment. The switch between step models and the
// all-in-one model has no line of its own (owner, 2026-12-23).
const ENGINE_HINTS = {
  sep: { get local() { return [t("Runs on this computer, free."), t("For accuracy, use the Perso API.")]; },
         get roformer() { return [t("Runs on this computer, free."), t("For accuracy, use the Perso API.")]; },
         get perso() { return [t("Most accurate."), t("Uses Perso credits.")]; } },
  stt: { get local() { return [t("Runs on this computer, free."), t("For accuracy, use the Perso API.")]; },
         get perso() { return [t("Most accurate."), t("Uses Perso credits.")]; } },
  translate: { get hunyuan() { return [t("Runs on this computer, free and fastest."), t("For accuracy, use the Gemini API.")]; },
               get gemma() { return [t("Runs on this computer, free."), t("For accuracy, use the Gemini API.")]; },
               get gemini() { return [t("Most accurate."), t("Needs a Google (Gemini) key in Settings > API keys.")]; },
               get chatgpt() { return [t("Free within a ChatGPT account's limit. Sign in once, no download.")]; } },
  voice: { get qwen3() { return [t("Runs on this computer, free."), t("Clones each speaker\u2019s voice most naturally.")]; },
           get omnivoice() { return [t("Runs on this computer, free."), t("Personal, non-commercial use only.")]; },
           get moss() { return [t("Runs on this computer, free and fastest."), t("Clones each speaker\u2019s voice, but may sound robotic.")]; } },
};
function updateEngineHints() {
  const stage = (hints, value) => (hints[value] || []).join("\n");
  $("sepHint").textContent = stage(ENGINE_HINTS.sep, $("sepSelect").value);
  $("sttHint").textContent = stage(ENGINE_HINTS.stt, $("sttSelect").value);
  $("translateHint").textContent = stage(ENGINE_HINTS.translate, $("translateSelect").value);
  $("voiceHint").textContent = stage(ENGINE_HINTS.voice, $("voiceSelect").value);
}
for (const id of ["dubModeSelect", "sepSelect", "sttSelect", "translateSelect", "voiceSelect"]) {
  $(id).addEventListener("change", updateEngineHints);
}
updateEngineHints();

function paintDubMode() {
  const cloud = $("dubModeSelect").value === "perso";
  // The rows are out of sight for a Perso dubbing (ui/src/newProject.mjs
  // paintPreset): each keeps the choice made for this computer as its value,
  // back in sight the moment Local model is chosen again.
  for (const id of ["sepSelect", "sttSelect", "translateSelect", "voiceSelect", "qualitySelect"]) {
    $(id).disabled = cloud;
  }
}
// The voice engine's warning is for a dub on this computer only: asked again
// when the choice changes.
$("dubModeSelect").addEventListener("change", () => { paintDubMode(); models.repaint(); applyEngineAvailabilityToForm(); });
paintDubMode();
models.refreshModels();

// ---------------- Screens and top bar ----------------
// Two sections live inside <main class="work"> and exactly one is shown.
// Everything else in the app changes screens through showScreen() alone.
// #screen-done is the work screen, and it goes by four names: a dub that is
// running, one that finished, one that stopped, and the Erase tab all wear
// the same frame. The name is what the stylesheet picks each one's panels by,
// and what the agent strip and the shortcuts tell them apart by.
const SCREEN_SECTION = { failed: "done", running: "done", erase: "done" };
// The left panel's tab row follows the name (ui/src/workFrame.mjs). Wired
// further down, once the tabs are; a screen shown before that has no row to
// move.
let workFrame = null;
// The Erase tab borrows the timeline; any other screen gives it back. Set once
// the timeline is wired, further down.
let leaveEraseTimeline = null;
// The panels' remembered sizes (timeline.fitLayout), set the same way. They
// can only be put back on a work screen that is on show, whichever of its
// names it came up under: the Erase tab opened first had widths of its own.
let fitWorkLayout = null;
// The player each screen shows. A screen that goes takes its sound with it:
// a video left playing went on talking behind Home and behind the next project.
const SCREEN_VIDEO = { done: "doneVideo", running: "runningVideo", failed: "runningVideo", erase: "eraseVideo" };
function showScreen(name) {
  const id = `screen-${SCREEN_SECTION[name] || name}`;
  for (const s of document.querySelectorAll(".screen")) s.hidden = s.id !== id;
  for (const v of new Set(Object.values(SCREEN_VIDEO))) if (v !== SCREEN_VIDEO[name]) $(v).pause();
  const was = document.body.dataset.screen;
  document.body.dataset.screen = name;   // the assistant reads this, and the stylesheet
  if (window.persodubShell && window.persodubShell.setBarHeight) window.persodubShell.setBarHeight(name === "home" ? 36 : 68);
  if (name !== was && name !== "home" && fitWorkLayout) fitWorkLayout();
  if (workFrame) workFrame.onScreen(name);
  if (name !== "erase" && leaveEraseTimeline) leaveEraseTimeline();
}

// The top bar carries the whole state of the app: what is open, what it is
// doing, and the one or two buttons that apply right now.
let exportBlockedWhy = "";
function paintExportTip() {
  $("exportBtn").title = $("exportBtn").disabled ? (exportBlockedWhy || t("Nothing to download yet")) : "";
}

// What kind of work the top bar names. A new project with no job yet is the
// tool whose tab is lit: Burn in subtitles and Download video said "Dubbing" (2026-12-28).
function paintKind(erase = false) {
  const job = state.job && state.job.id === state.jobId ? state.job : null;
  const tab = !state.jobId && $("leftTabs").querySelector("[data-tab].on")?.dataset.tab;
  const kind = erase || document.body.dataset.screen === "erase" ? "Erase subtitles"
    : job && job.kind === "captions" || tab === "captions" ? "Burn in subtitles"
    : job && job.kind === "voice" ? "Text to Speech"
    : tab === "save" ? "Download video" : "Dubbing";
  $("topbarKind").textContent = t(kind);
  // The menu lights where the user is: Home's page on Home, the kind of work beside a job.
  homePages.light(document.body.dataset.screen === "home" ? homePages.current() : kind);
}

function setTopbar({ title, subtitle = "", running = false, done = false, back = false,
                     estimate = "", erase = false, exportable = undefined, exportBlocked = "" }) {
  $("topbarTitle").textContent = title;
  // A job's name can be changed; the first screen's "PersoDub" cannot.
  $("topbarTitle").dataset.editable = state.jobId ? "1" : "0";
  $("topbarTitle").title = state.jobId ? t("Click to rename") : "";
  $("topbarTitle").hidden = false;
  $("topbarRename").hidden = true;
  // Several parts are chips, and so is a finished job's lone "Done"; any other
  // single part is the plain label it always was ("Local dubbing").
  const parts = statusParts(subtitle);
  const asChips = parts.length >= 2 || (done && parts.length === 1);
  const sub = $("topbarSub");
  sub.textContent = asChips ? "" : subtitle;
  if (asChips) parts.forEach((part, i) => {
    const chip = document.createElement("span");
    chip.className = "status-chip" + (done && i === 0 ? " done" : "");
    chip.textContent = part;
    sub.appendChild(chip);
  });
  $("homeBtn").hidden = !back;
  $("newProjectBtn").hidden = !back;
  $("leftTabs").hidden = !back;
  $("topbarBackHome").hidden = $("topbarKind").hidden = !back;
  paintKind(erase);
  $("cancelBtn").hidden = !running;
  // Only a finished job has anything to hand back. On the work screen the
  // button is there all along (in the video panel's tab row since
  // 2026-10-22, ui/src/workFrame.mjs), and dim until then.
  $("exportBtn").hidden = !done && !back;
  // A draft with a video on its timeline has its kept parts to hand back,
  // on the Erase tab too -- which says itself (`exportable`) whether that
  // draft is the video it shows.
  $("exportBtn").disabled = exportable !== undefined ? !exportable
    : !done && !(back && !state.jobId && !!(getDraft() || {}).downloadId);
  // A free-plan Perso dubbing plays here and is not handed back (owner,
  // 2026-11-09): the button stays, dim, and its tip says why.
  exportBlockedWhy = exportBlocked;
  if (exportBlocked) $("exportBtn").disabled = true;
  paintExportTip();
  // The erase screen's pair. Named here rather than left to that screen so
  // that every other call to setTopbar puts them away without knowing they
  // exist -- which is the whole point of one top bar.
  $("eraseEst").textContent = estimate;
  $("eraseEst").hidden = !estimate;
  $("eraseRunBtn").hidden = !erase;
  paintForward();
  paintSteps();
}
// The tools the open job's Home card went through, beside its name
// (ui/src/stepsBar.mjs): the erase screen's job there, running or done, the
// open job elsewhere.
let cardJobs = [];
// The voice job whose card an erase joined (cardId on the erase screen), or null. Read from the Projects list: the
// erase screen's own record of its job carries no card.
const voiceOf = (eraseId) => {
  const erase = cardJobs.find((j) => j.id === eraseId);
  const v = erase && cardJobs.find((j) => j.id === erase.project_id);
  return v && v.kind === "voice" ? v.id : null;
};
let erasedOnScreen = () => null;   // the erase screen's job id, once that screen is wired
function paintSteps() {
  const onWork = !$("topbarKind").hidden;
  const erasing = erasedOnScreen();
  const openId = erasing ? erasing : state.job && state.job.id === state.jobId ? state.jobId : null;
  const html = onWork ? stepsHtml(openId, cardJobs, langName) : "";
  $("topbarSteps").innerHTML = html;
  $("topbarSteps").hidden = !html;
  fitTools();
}
// The tools are their pictures alone while their words leave the open step no room (ui/src/stepsBar.mjs
// toolsCrowd), and say their names on hover. Measured with the words showing, in one go.
function fitTools() {
  const bar = $("topbar"), lit = $("topbarSteps").querySelector(".on");
  bar.classList.remove("tight");
  const name = $("topbarTitle");
  const tight = toolsCrowd({ stepsRoom: $("topbarSteps").clientWidth, openStep: lit ? lit.offsetWidth : 0,
                             nameRoom: name.clientWidth, name: name.scrollWidth });
  bar.classList.toggle("tight", tight);
  // Words at no size (static/css/app.css .topbar.tight) are said on hover.
  for (const b of bar.querySelectorAll(".left-tab")) b.title = getComputedStyle(b).fontSize === "0px" ? b.textContent.trim() : "";
  // More steps than the bar has room for (static/css/app.css): the open one is brought into sight, and again when
  // the room changes (a window widened back to words left it half out of the bar; Windows, 2026-12-17).
  if (lit) lit.scrollIntoView({ block: "nearest", inline: "center" });
}
window.addEventListener("resize", fitTools);
// And when the bar's buttons change without the steps being painted again (an empty Burn in or Download screen
// shows its tools after them): the name squeezed to one letter is what says so (es at 960, 2026-12-30).
new ResizeObserver(fitTools).observe($("topbarTitle"));
// A mouse wheel has no sideways turn: over the steps it moves them along.
$("topbarSteps").addEventListener("wheel", (e) => { $("topbarSteps").scrollLeft += e.deltaY; }, { passive: true });
$("topbarSteps").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-job]");
  if (btn && !btn.classList.contains("on")) resumeJob(btn.dataset.job);
});

// ---- The way back into the job you just left --------------------------------
// The back arrow leaves a job for the list of projects; this is the other half
// of that step. Held in memory only: a fresh launch has nothing behind it, and
// an arrow that reopened a job from days ago would be a different promise.
let lastJobId = null;
let lastJobName = "";
// Or the draft Home just left, by its card's id (ui/src/keptDrafts.mjs): the arrow went on naming the job before
// it (2026-12-20). One of the two at a time.
let lastDraftId = null;

// A job that failed counts too, on purpose: the failure card is where "Try
// again" lives, so the arrow back to it is a way on rather than a dead end.
// Where the app was when it was closed: the job on screen, or "" for home.
// Read once at launch (openLastScreen) so the app comes back where it was.
const LAST_SCREEN_KEY = "persodub.layout.lastJobId";
function noteLastScreen(jobId) {
  try { localStorage.setItem(LAST_SCREEN_KEY, jobId || ""); } catch { /* private window */ }
}

function rememberLastJob() {
  if (state.jobId) {
    lastJobId = state.jobId;
    lastDraftId = null;
    lastJobName = state.job ? jobLabel(state.job) : "";
    return;
  }
  // A draft that was on screen and has its Home card. Not one waiting on Home for Next: that one was never opened.
  const d = document.body.dataset.screen !== "home" && getDraft();
  const kept = d && keptDrafts.find((k) => k.downloadId === d.downloadId);
  if (!kept) return;
  lastJobId = null;
  lastDraftId = kept.downloadId;
  lastJobName = kept.name;
}

// That job is gone (deleted, or the server no longer has it), so the way back
// to it has to go too -- an arrow that lands on an error is worse than no arrow.
function forgetLastJob() {
  lastJobId = null;
  lastDraftId = null;
  lastJobName = "";
  paintForward();
}

function paintForward() {
  const btn = $("topbarForward");
  // Only on the first screen: inside a job the back arrow is the way out, and
  // an arrow pointing the other way would have nowhere to go.
  btn.hidden = !(lastJobId || lastDraftId) || document.body.dataset.screen !== "home";
  // The job's name on the button, so it reads as that job and not as "next".
  $("topbarForwardName").textContent = lastJobName || t("Last project");
  const what = lastJobName ? t("Reopen {name}", { name: lastJobName }) : t("Reopen the last project");
  btn.setAttribute("aria-label", what);
  btn.title = what;
}

$("topbarForward").addEventListener("click", () => {
  if (lastJobId) resumeJob(lastJobId);
  else if (lastDraftId) reopenDraft(lastDraftId);
});

// The resting state: no job open, the first screen showing.
function showHome() {
  // Home hides the Dub Agent again until something on it opens the column.
  document.body.classList.remove("home-agent");
  // A project opened from Home later has no dub to go back to, and is no
  // other dubbing's language.
  state.draftFromJob = null;
  state.draftProject = null;
  paintDraftBack();
  showScreen("home");
  // The languages and choices come to Home's Dubbing page, on the saved
  // ones as a new project's do; Next takes them to the editor as they are.
  newProject.moveOptionsInto($("homeOptionsSlot"));
  // And the draft's Start once they have settled: Next pressed before that
  // (the first seconds after the app starts) left it dim until a choice was
  // changed (2026-11-30).
  const settled = () => { paintHomeFoot(); draftSetup.paint(); };
  newProject.startOnDefaults().then(settled, settled);
  // The workspace's plan may have changed since: the model row follows it.
  refreshPersoSpace();
  setTopbar({ title: t("{app}"), subtitle: t("Local dubbing") });
  projects.renderQueueCard().catch(() => {});
  noteLastScreen("");
}

// The page starts itself again to be drawn in another screen language. Where it
// was is kept for that one start (sessionStorage, which a launch begins empty):
// the job that was open, or Home and its page, where a draft that was open has
// its card too. Nothing is kept for an empty project: it opens as a launch's does.
const COME_BACK_KEY = "persodub.session.comeBack";
function startAgain() {
  rememberDraft();   // a draft on screen is kept as it stands, as on leaving it
  const home = document.body.dataset.screen === "home";
  const on = home ? `home:${homePages.current()}` : state.jobId || (getDraft() ? "home:home" : "");
  try { sessionStorage.setItem(COME_BACK_KEY, on); } catch { /* blocked: it opens as a launch does */ }
  window.location.reload();
}

// A launch opens the work screen on an empty dubbing: the place the work is
// done is the first thing there. Home is set up first, as every way in passes
// it; the work left open is a card there, one press away. A start the page
// made itself (startAgain) is no launch: it comes back to where it was.
function openLastScreen() {
  let on = "";
  // Read once and emptied, so only the start that follows startAgain comes back.
  try {
    on = sessionStorage.getItem(COME_BACK_KEY) || "";
    if (on) sessionStorage.setItem(COME_BACK_KEY, "");
  } catch { /* blocked: a launch */ }
  showHome();
  if (on.startsWith("home:")) {
    // Text to Speech by its own press, which fills the page as well as showing it.
    if (on === "home:voice") $("homeNavVoice").click();
    return;
  }
  // The job that was open, opened as its card opens it: one gone in that
  // moment leaves Home up with the reason.
  if (on) { resumeJob(on); return; }
  openBench("dub");
}

// The folder the Download dialog's Change picked ("" while downloads go to
// Downloads), for the lines that say which folder a file was saved in
// (ui/src/format.mjs downloadsLabel). Asked of the desktop shell each time.
const pickedFolder = async () => (await window.persodubShell?.downloadFolder?.()?.catch(() => null))?.chosen || "";

// ---------------- New project dialog ----------------
// Opens the moment a video or a link is ready, and is the only place a job can
// be started from. Everything it holds -- the thumbnail and its trim bar, the
// language dropdowns, Advanced options and Start -- lives in
// ui/src/newProject.mjs; what stays here is everything that dialog reaches
// out to: the repaint passes that grey and hint dropdowns across sections,
// startDubbing (which drives the running screen and the top bar), and the two
// ways in on the home screen that call openNewProject().
const newProject = initNewProjectUi({
  $,
  state,
  onStart: startDubbing,
  applyEngineAvailability: applyEngineAvailabilityToForm,
  // The download line under each dropdown too: a remembered translator that
  // is still downloading must say so the moment the dialog puts it back.
  updateEngineHints: () => { updateEngineHints(); updateQualityHint(); models.repaint(); },
  paintDubMode,
  // The workspace whose plan decides the default Perso model.
  persoSpace: () => persoSpace,
  // The voice the language starts on reads what is downloaded, and the line
  // under the language downloads what Qwen3-TTS needs, or stops it.
  modelRow: (id) => models.modelRow(id),
  getVoiceModel: () => models.downloadAll(stageNeeds([["voice", "qwen3"]], models.modelRow)[0].needs.map((r) => r.id)),
  cancelVoiceModel: () => models.cancelModel("qwen3-tts"),
  playRange,
  cancelRange,
  // The timeline's own measure of how much room a time label needs, imported
  // from ui/src/timeline.mjs: the trim bar's ruler and the strip's thin out
  // their labels by the same number.
  labelPx: () => TL_LABEL_PX,
  // Closing the dialog throws the pending source away with it: the first
  // screen's error line, the file input (otherwise re-picking the same file
  // fires no change event) and the link field with its card (the probe only
  // runs on an `input` event, so a URL left sitting there could never open the
  // dialog again).
  onClosed: () => {
    // The dialog borrowed Home's choices; closed over Home, they go back.
    if (document.body.dataset.screen === "home") newProject.moveOptionsInto($("homeOptionsSlot"));
    $("formError").textContent = "";
    videoInput.value = "";
    $("linkInput").value = "";
    clearLink();
  },
  onPickFile: () => videoInput.click(),
  onErase: (source) => eraseScreen.openEraseWith(source),
  // Only the desktop app can open a folder (see the erase screen's own Show).
  reveal: window.persodubShell?.revealPath
    ? (path) => window.persodubShell.revealPath(path) : null,
  pickedFolder,
  // Where the last project's choices are kept for the next one.
  storage: localStorage,
  // Default's Sign in button: the same window, a sign-in alone (set up below, pressed later).
  askChatgptSignIn: (then) => chatgptSignIn.askChatgptSignIn(then, false, true),
});
followVoice = newProject.followVoice;
// After the dialog's own listeners: a voice picked is stored before the
// repaint moves the voice to the language's (Windows, 2026-11-24).
for (const id of ["sepSelect", "sttSelect", "translateSelect", "voiceSelect"]) {
  $(id).addEventListener("change", () => models.repaint());
}

// ---------------- Erase subtitles ----------------
// The Erase tab and the video its box is drawn on (#tabErase, #erasePane)
// belong to
// ui/src/eraseScreen.mjs. What the page hands it is what is the page's: the
// one way screens are swapped, the one top bar, and the rule about which
// files a tool that works on the picture takes -- videoProblem: a video,
// under the size limit every way in shares. (Dubbing's ways in take audio
// too: dubFileProblem.)
const eraseScreen = initEraseScreenUi({
  $, showScreen, setTopbar, checkFile: videoProblem,
  getScreen: () => document.body.dataset.screen,
  // A dubbing project's Erase tab has nothing to export until its erase is done.
  projectOpen: () => !!state.jobId,
  // The eraser arrives as a pack, and packs are the models controller's to
  // install: it owns the progress the top-bar chip and Settings both show.
  installPack: (id) => models.installPack(id),
  packRow: (id) => models.modelRow(id),
  // ...and the progress and the refusals that go with it, so the erase screen
  // can draw them where the button was pressed.
  onPackProgress: (fn) => models.onPackProgress(fn),
  // An erase is a job like any other, so the list and the waiting line have a
  // new row the moment one starts and a changed one when it ends.
  onJobsChanged: () => {
    projects.renderHistory().catch(() => {});
    projects.renderQueueCard().catch(() => {});
  },
  // From its erase's start a video's card on Home is that erase's own.
  onEraseStarted: draftBecameJob,
  // The way on from an erased video: the cleaned file rather than the one
  // with the writing still on it, on the same Home card.
  onContinue: (jid, tab) => (tab === "voice" ? backToVoice(jid) : continueTo(jid, tab)),
  // An erase of a voice's video joins that voice's card, so the way back is in its record: after a restart, and after
  // another project's Erase was opened meanwhile (15 minutes for a 15 s video on a Mac, 2026-12-12).
  voiceFor: (erase) => voiceOf(erase && erase.id),
  cardId: () => state.draftProject || (erasingFor && erasingFor.voice && eraseScreen.sourceId() === erasingFor.downloadId ? erasingFor.jobId : null),
  // Only the desktop app can open a folder. In a browser there is none to
  // open, and the "Show" beside "Saved to Downloads" stays away.
  reveal: window.persodubShell?.revealPath
    ? (path) => window.persodubShell.revealPath(path) : null,
  pickedFolder,
  // The timeline under it is the one the dub and the draft use (read late:
  // it is wired further down).
  showTimeline: (info) => timeline.showErase(info),
});
erasedOnScreen = () => (document.body.dataset.screen === "erase" ? eraseScreen.jobId() : null);
// The work screen's left panel: Dubbing, Erase, which is the way to the erase
// screen, Captions (Burn in subtitles) and Save video (ui/src/leftTabs.mjs).
const leftTabs = initLeftTabs({ $, onErase: () => {
  // Lit here as well as by the screen's name: with no job to go back to, the
  // erase screen can be standing under another tab.
  leftTabs.show("erase");
  openEraseForProject();
},
// A voice on its video: Burn in subtitles is that video with the voice on it, and its script the subtitles, at once
// (owner, 2026-12-12). Any other project's tab asks for a subtitle file.
onCaptions: () => {
  const job = state.job;
  if (!job || job.id !== state.jobId || job.kind !== "voice" || document.body.dataset.screen !== "done") return false;
  burnVoiceScript(job.id);
  return true;
},
// Save video: the project's own video as a file -- the Download dialog with
// that one row ticked and no other (owner, 2026-10-23). A project's is its
// original; a draft's, or the erase screen's, the video it shows, cuts and
// all. With no video yet it is the tab of a link field that brings one in
// (owner, 2026-10-24); the erase screen's empty face leaves for it.
onSave: () => {
  const erase = document.body.dataset.screen === "erase";
  if (!state.jobId && !getDraft() && !(erase && (eraseScreen.sourceId() || eraseScreen.hasJob()))) {
    if (erase) draftSetup.showDraftScreen();
    leftTabs.show("save");
    return;
  }
  // A project's Erase tab holds the project's video, not one of its own, until
  // it has erased it: Save video there is the project's original still.
  const own = erase && (eraseScreen.erasedJob() || eraseScreen.exportsDraft());
  const row = state.jobId && !own ? ["original"] : ["video"];
  exportDialog.open(row, row);
} });
// A dub that is open (running, finished or stopped): its Erase tab starts
// from that project's own video, held again the way + Add language holds it,
// rather than asking for a video. The first press holds it; after that the
// tab comes back as it was left.
let erasingFor = null;   // {jobId, downloadId, voice}
async function openEraseForProject() {
  const jid = state.jobId, job = state.job;
  const ownDub = jid && job && job.id === jid && ["dub", "voice"].includes(job.kind || "dub");
  if (!ownDub || (erasingFor && erasingFor.jobId === jid && eraseScreen.sourceId() === erasingFor.downloadId)) {
    eraseScreen.openEraseTab();
    return;
  }
  try {
    const src = await dubAgainSource(jid);
    // Another project was opened, or another tab pressed, while it was held.
    if (state.jobId !== jid || leftTabs.current() !== "erase") return;
    erasingFor = { jobId: jid, downloadId: src.download_id, voice: job.kind === "voice" };
    eraseScreen.openEraseOn({ downloadId: src.download_id, title: src.title,
                              duration: src.duration_sec, ranges: src.ranges });
  } catch (e) {
    // The video is gone, or still being fetched: the empty tab, and why.
    eraseScreen.openErase();
    $("eraseDropError").textContent = errorText(e);
  }
}
// Any other tab pressed there is the way back to the job that is open. With
// no job open the tab's own body is all there is to show. Burn in subtitles
// stays on the erase screen: it starts from the video there (workFrame).
workFrame = initWorkFrame({
  $, tabs: leftTabs,
  getScreen: () => document.body.dataset.screen,
  onLeaveErase: () => {
    if (state.job && state.job.id === state.jobId) handleJobUpdate(state.job, { opened: true });
    // An erase opened from Home has no draft behind it, and the other tabs
    // were an empty "New project" with nothing on it to press (2026-09-30).
    // Erased: they take the way on its own button takes, Dubbing this video.
    // Not finished: there is nothing for them yet, so the Erase tab stays.
    else if (!getDraft() && eraseScreen.hasJob()) {
      leftTabs.show("erase");
      if (eraseScreen.erasedJob()) $("eraseDubBtn").click();
    }
    // No job: the draft the Erase tab was cutting, as the Dubbing tab shows
    // it (or the empty new project, to bring one in). Its Home card is a
    // dubbing draft again (2026-11-29).
    else { draftSetup.showDraftScreen(); rememberDraft(); }
  },
});
// The player row under the two videos that are not a finished job's.
initPlayerFoot({ video: $("runningVideo"), time: $("runTime"), play: $("runPlay"),
                 fullscreen: $("runFs"), stage: $("runStage") });
initPlayerFoot({ video: $("eraseVideo"), time: $("eraseTime"), play: $("erasePlay"),
                 fullscreen: $("eraseFs"), stage: $("eraseStage") });

// ---------------- An audio project ----------------
// What is open -- the job, or the draft before it -- is sound with no picture
// (ui/src/mediaKind.mjs). The layout stays as it is: the video box says
// "Audio" (the stylesheet, off the body's "audio-project"), the tabs that
// work on a picture are locked, and full screen, which would be of nothing,
// is off. The Ratio buttons, the timeline and the Before dubbing card ask the
// same question for themselves.
// What is open: the job, once its record is the one in hand, or the draft.
function openProject() {
  return state.jobId ? (state.job && state.job.id === state.jobId ? state.job : null) : getDraft();
}
// A finished audio project takes a video (ui/src/joinPlayer.mjs): the way to
// bring one in sits in the box that says "Audio", and once it is in the box
// shows its picture, playing with the dubbed sound. The player, the subtitles
// and the timeline are wired further down, so they are reached when called.
// joinPlayer.getJoin() is what the timeline's lanes and the Download dialog
// read; joinPlayer.saved() sends a change still waiting.
const joinPlayer = initJoinPlayer({
  $, sound: $("doneVideo"), picture: $("joinVideo"), checkFile: videoProblem,
  // A video came in or was let go: the box, the pane's shape, the clock,
  // where the subtitles sit and the timeline's lanes all follow it.
  onChange: () => {
    paintMediaKind();
    donePlayer.sizeVideoPane();
    donePlayer.paintPlayhead();
    subtitles.syncVideoChrome();
    timeline.redraw();
  },
  onTick: () => donePlayer.paintJoined(),
});
function paintMediaKind() {
  const audio = isAudio(openProject());
  document.body.classList.toggle("audio-project", audio);
  // Whether a video was brought in is asked of the app once per finished
  // audio project, and its answer paints this again (onChange above).
  const finished = audio && !!state.jobId && state.job.status === "done";
  joinPlayer.open(finished ? state.jobId : null);
  const joined = !!joinPlayer.getJoin();
  document.body.classList.toggle("joined-video", joined);
  // The erase screen opened from Home asks for a video of its own, whatever
  // draft is held behind it: its tab is not locked while it is up. The other
  // two would still start from that draft.
  const locked = document.body.dataset.screen === "erase" ? ["captions", "save"] : ["erase", "captions", "save"];
  leftTabs.lock(audio ? locked : [], joined ? t("Not for a video brought into an audio project.")
    : t("Only for projects with a video."));
  // Full screen of the brought-in picture is of something.
  $("fullscreenBtn").disabled = audio && !joined;
  $("runFs").disabled = audio;
}
onDraftChange(paintMediaKind);
new MutationObserver(paintMediaKind).observe(document.body, { attributes: true, attributeFilter: ["data-screen"] });

// ---------------- The draft state of the work screen ----------------------
// A video imported for a new project that is not dubbed yet: how it comes in
// (ui/src/draftImport.mjs) and the Dubbing tab's "Before dubbing" card and
// openDraft() (ui/src/draftSetup.mjs). timeline.fitLayout/sizeVideoPane are
// read late, the way newProject's labelPx is -- both are declared further
// down than this screen is wired up.
const draftImport = initDraftImport({
  $, state,
  getScreen: () => document.body.dataset.screen,
  checkFile: (file) => dubFileProblem(file),
  // A video replaced on the draft is let go the way one an erase was started
  // on is: its Draft card leaves Home, so drafts do not pile up (owner, 2026-10-22).
  onReplaced: (downloadId) => forgetDraft(downloadId),
  // A link pasted on Save video is saved once it is in: the Dubbing tab
  // under it, as for any draft, and the Download dialog's Video row.
  onSaveLinkReady: () => {
    if (state.jobId || document.body.dataset.screen !== "done") return;
    leftTabs.show("dubbing");
    exportDialog.open(["video"], ["video"]);
  },
});
const draftSetup = initDraftSetup({
  $, state, showScreen, setTopbar,
  fitLayout: () => timeline.fitLayout(),
  showDraftTimeline: () => timeline.showDraft(),
  sizeVideoPane: () => donePlayer.sizeVideoPane(),
  leftTabsShow: (name) => { leftTabs.show(name); paintKind(); },
  importer: draftImport, newProject, queueDubStart, languageNotStarted,
  // Start with no credits for the Perso it would pay: the stopped dubbing's own popup, before anything is sent.
  askCredits: () => runningScreen.showCreditModal({ type: "perso_credit_exhausted", link: savedSettings()?.perso_recharge_link }),
  // A draft that becomes a dubbing is no longer a draft to come back to.
  submitDubStart: async (o) => {
    const d = getDraft();
    const started = await submitDubStart({ ...o, seconds: d ? keptSeconds(d) : undefined });
    if (started && d) forgetDraft(d.downloadId);
    if (started) state.draftProject = null;
    return started;
  },
  setDubRestart: (fn) => { dubRestart = fn; },
  getScreen: () => document.body.dataset.screen,
  // Remove on the Video card: the Home card's Delete, asked the same way,
  // and then the empty project, top bar and all (owner, 2026-10-22).
  removeDraft: (d) => confirmDialogs.askDelete({ draftId: d.downloadId, project: d.name || "this draft",
                                                onGone: () => draftSetup.showDraftScreen() }),
  firstDownloadBytes,
  dubbed: (ids) => alreadyDubbed(cardJobs, state.draftProject, ids),
});
paintDraftFoot = draftSetup.paintFoot;
// A row in the Projects list: a separation made before Separate audio left
// the tools (owner, 2026-10-23). Its video is held again and opened as a
// draft on the Dubbing tab, with the parts it kept.
async function openSeparatedJob(job) {
  const held = await openSeparated(job.id);
  resetForNewJob();
  forgetLastJob();
  state.draftFromJob = null;
  state.draftProject = null;
  paintDraftBack();
  await draftSetup.openDraft({ downloadId: held.download_id, name: job.title || held.title,
                               duration: held.duration_sec }, { tab: "dubbing", ranges: held.ranges });
}

// The top bar's New project: what the Home banner does with a video, from
// the work screen. The open job is left the way Home leaves it first
// (resetForNewJob: its id, script and timeline lanes); a job still running
// carries on, and a dub started meanwhile waits its turn.
initNewProjectWindow({
  $, checkFile: dubFileProblem,
  leaveJob: () => resetForNewJob(),
  openDraft: (source) => draftSetup.openDraft(source),
  openNewProject: (source) => newProject.openNewProject(source),
  emptyImport: emptyImportLink,
});
// An empty new project already shows the Import block New project would
// open again in a window (2026-10-21): the link id of the one on screen, or
// null. Each tab shows its block only while it has no video -- the Erase tab
// even with an older draft still held, which Home's Erase card keeps -- so
// the block being on screen is the test; under a hidden left panel, tab or
// face it is not. The erase screen is known by its name, since its tab can
// stand under another.
function emptyImportLink() {
  if (state.jobId) return null;
  const tab = document.body.dataset.screen === "erase" ? "erase" : leftTabs.current();
  const id = { dubbing: "dubbingLink", erase: "eraseLink", captions: "capLink" }[tab];
  return id && $(`${id}Input`).offsetParent ? id : null;
}
// A new draft opened from wherever the person stands -- a dubbing's
// + Add language, a finished erase's Dub this video: the job on screen is let
// go first, the way Home lets it go, and stays behind the top bar's forward
// arrow. The job it was opened from keeps a way back: the draft's Back button.
// `project` is the project an Add language draft's dubbing joins.
function openDraftHere(source, opts, project = null) {
  // resetForNewJob passes through Home, which forgets the dub to go back
  // to: note it first and put it back after.
  const from = state.jobId || null;
  // The draft is the open job's own file held again (+ Add language), so it
  // is what that job is: a video, or sound alone.
  const media = state.job && state.job.id === from ? state.job.media : undefined;
  // From an erased video the way back is to that erase, not to a dubbing;
  // the same from a video with the user's own subtitles.
  const fromErase = document.body.dataset.screen === "erase"
    || (!!state.job && state.job.id === from && state.job.kind === "captions");
  resetForNewJob();
  state.draftFromJob = from;
  state.draftBackTip = fromErase ? "Back" : "Back to the dubbing";
  state.draftProject = project;
  paintDraftBack();
  // Back forgets a draft nothing was done to (draftOpened below). One that
  // was already a card before this opened it is never forgotten that way.
  const had = !!source && keptDrafts.some((k) => k.downloadId === source.downloadId);
  state.draftOpened = null;
  return draftSetup.openDraft(source && { ...source, media }, opts).then(() => {
    const d = getDraft();
    if (d && !had) state.draftOpened = { downloadId: d.downloadId, mark: draftMark(d), touched: false };
  });
}
// A choice made on the Before dubbing card is a change to the draft too.
for (const evt of ["change", "input"]) {
  $("draftSetup").addEventListener(evt, () => { if (state.draftOpened) state.draftOpened.touched = true; });
}
// The way on from any finished result (owner, 2026-11-27): its video held for
// the next tool, opened as a draft on that tool's tab, and whatever comes of it
// joins the same Home card (app/api/chain.py).
async function continueTo(jid, tab) {
  const held = await continueFrom(jid);
  await openDraftHere({ downloadId: held.download_id, name: held.title, duration: held.duration_sec },
                      { tab: tab === "erase" ? "dubbing" : tab }, held.project_id);
  // The Erase tab is a screen of its own, opened on the draft's video.
  if (tab === "erase" && getDraft()) { leftTabs.show("erase"); eraseScreen.openEraseTab(); }
}
// The same from a button that says it is opening, and why it could not.
async function goOnFrom(btn, jid, tab) {
  if (btn.disabled) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = t("Opening…");
  try {
    await continueTo(jid, tab);
    btn.textContent = label;
  } catch (e) {
    btn.textContent = t("Could not open");
    btn.title = errorText(e);
    setTimeout(() => { btn.textContent = label; btn.title = ""; }, 4000);
  } finally {
    btn.disabled = false;
  }
}
function paintDraftBack() {
  $("draftBackBtn").hidden = !state.draftFromJob;
  // The tip is kept in English ("Back", "Back to the dubbing") and said here.
  $("draftBackBtn").title = state.draftFromJob ? t(state.draftBackTip) : "";
}
$("draftBackBtn").addEventListener("click", () => {
  const jid = state.draftFromJob;
  state.draftFromJob = null;
  state.draftProject = null;
  paintDraftBack();
  // Opened and left as it was (no cut, no option): no Draft card stays on
  // Home for it. One that was cut is kept.
  const d = getDraft(), was = state.draftOpened;
  state.draftOpened = null;
  if (d && was && was.downloadId === d.downloadId && !was.touched && was.mark === draftMark(d)) {
    forgetDraft(d.downloadId);
  }
  if (jid) resumeJob(jid);   // resumeJob clears the draft itself
});
// The open dubbing's languages, at the foot of the left panel. The jobs list
// comes from the same fetch Home's cards are drawn from (onJobs below).
const languageRow = initLanguageRow({
  $, getJob: () => state.job, langName,
  onOpenJob: (jobId) => resumeJob(jobId),
  openDraft: openDraftHere,
  nameOf: (job) => shownName(job),
  // Read when + Add language is pressed: the table is wired further down.
  linesOf: (jobId) => scriptTable.linesOf(jobId),
  onContinue: (jobId, tab, btn) => goOnFrom(btn, jobId, tab),
});
// Perso's desktop app page, from the logo in Settings > About. window.open
// rather than an <a>: the shell hands every http(s) open to the OS browser
// (desktop/src/windowFactory.js), and in a plain browser it is a new tab either way.
// The shell names the repository; a plain browser has no shell and shows the
// public one.
const REPO_URL = `https://github.com/${window.persodubShell?.repo || "stronghamjji/PersoDub"}`;
$("brandBtn").addEventListener("click", () => window.open(REPO_URL, "_blank", "noopener"));

// ---------------- Upload zone (drag & drop + click to browse) ----------------
const uploadZone = $("uploadZone");
const videoInput = $("videoInput");

// The zone itself never reports "video ready" any more: a good file opens the
// New project dialog straight away, and that dialog is the confirmation.
// Why a file is not taken, or null. Dubbing takes video and audio; the tools
// that work on the picture (Erase subtitles, Burn in subtitles) take video
// alone (ui/src/mediaKind.mjs). A file of any size is taken: the 2 GB limit is
// Perso's own (ui/src/dubApi.mjs persoSizeProblem).
function dubFileProblem(file) { return dubFormatProblem(file); }
function videoProblem(file) { return videoFormatProblem(file); }

function setVideoFiles(fileList) {
  $("formError").textContent = "";
  const files = Array.from(fileList || []);
  if (!files.length) return;
  // One bad file stops the whole drop: silently dubbing the rest would leave
  // the user thinking every video they dropped is in line.
  for (const f of files) {
    const bad = dubFileProblem(f);
    if (bad) {
      // What was turned away at the door, by its kind and size, never its name (2026-12-09).
      record("media_refused", { reason: "type",
                                file_ext: (/\.([a-z0-9]{1,8})$/i.exec(f.name) || ["", ""])[1].toLowerCase(), file_mb: Math.round(f.size / 1048576) });
      $("formError").textContent = files.length > 1 ? `${f.name}: ${bad}` : bad;
      return;
    }
  }
  // One video opens straight into its own draft, already on the timeline
  // (mockup hdrop, user 2026-09-29); several still open the New project
  // dialog, which dubs them one after another (ui/src/newProject.mjs).
  // One video waits on Home's Dubbing page until Next (ui/src/homePages.mjs).
  if (files.length === 1) homePages.hold({ file: files[0], name: files[0].name });
  else newProject.openNewProject({ files });
}

// Home's Dubbing page (Perso's layout, owner 2026-11-24): Next takes the held
// video and the choices beside it to the editor, which keeps those choices.
// Voice maker: a model not on this computer opens the download dialog, then the same press again.
const voiceScreen = initVoiceScreen({ $, record,
  needModels: (detail, retry) => { dubRestart = retry; models.refreshModels().then(() => models.showModelsDialog(detail)); },
  reveal: window.persodubShell?.revealPath ? (path) => window.persodubShell.revealPath(path) : null,
  // A voice with a video: the work screen, where its lines stand on the timeline.
  onTimeline: (id) => resumeJob(id) });
// Voice maker's page with this job on it: where its words and its voice are changed.
async function openVoicePage(id) { $("homeBtn").click(); homePages.show("voice"); await voiceScreen.open(id); }
// Its page reads the models when its menu item is pressed (the menu shows the page, ui/src/homeSidebar.mjs).
$("homeNavVoice").addEventListener("click", () => voiceScreen.start(currentLanguage().slice(0, 2)).catch(() => {}));
$("homeCardVoice").addEventListener("click", () => $("homeNavVoice").click());
// The four tools open on the work screen itself, an empty
// project on the tool's own tab: a video is brought in, set up, run and edited
// there with no page turned. Home's choices go on as they are (a card's model).
function openBench(name) {
  if (name === "erase") eraseScreen.openErase();
  else draftSetup.openDraft(null, { tab: { dub: "dubbing", cap: "captions", save: "save" }[name], keep: true });
}
const homePages = initHomePages({ $, onTool: openBench, onNext: (v) => {
  homePages.clear();
  $("linkInput").value = "";
  draftSetup.openDraft(v.file ? { file: v.file } : { link: v.link }, { tab: "dubbing", keep: true });
},
// Erase subtitles: the video comes in as a draft, then the Erase tab takes it.
// A link's draft comes once its download is in (onReady), a file's at once.
onErase: async (v) => {
  const goErase = () => { if (getDraft()) { leftTabs.show("erase"); eraseScreen.openEraseTab(); } };
  await draftSetup.openDraft(v.link ? { ...v, from: "erase", onReady: goErase } : v);
  if (v.file) goErase();
},
// Burn in subtitles: the video as a draft on the Captions tab, and its .srt
// kept until the video is in, then the two sent (ui/src/captionsTab.mjs takeSrt).
onCaptions: (v, srt) => {
  draftSetup.openDraft({ ...v, from: "captions" }, { tab: "captions" });
  subtitles.takeSrt(srt, true);
},
// Download video: once its video is in, Download opens, Video ticked.
onSave: (url) => draftSetup.openDraft({ link: url, from: "save", onReady: () => exportDialog.open(["video"]) }),
// Read on the page first: a link with no video is told so there (ui/src/homePages.mjs readLink).
probe: probeSource });
$("homeVideoReplace").addEventListener("click", () => { homePages.clear(); videoInput.click(); });
// What the foot says follows the way of dubbing picked beside it.
function paintHomeFoot() {
  $("homeFootLabel").textContent = $("dubModeSelect").value === "perso"
    ? t("Dub in high quality with Perso") : t("Dub for free on this computer");
}
$("dubModeSelect").addEventListener("change", paintHomeFoot);

uploadZone.addEventListener("click", () => videoInput.click());
// Home's "Upload right away" (owner, 2026-11-27): the same picker and the same
// drop; the video then waits on the Dubbing page, on the free model (homePages.hold).
const quickDrop = $("homeQuickDrop");
quickDrop.addEventListener("click", () => videoInput.click());
quickDrop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); keyPress(quickDrop); videoInput.click(); } });
// A link pasted on Home, not into a field, is a video put in there: the work
// screen reads it, and says so under its Import block if it gives no video.
document.addEventListener("paste", (e) => {
  if (document.body.dataset.screen !== "home" || homePages.current() !== "home" || e.target.closest?.("input, textarea")) return;
  const text = (e.clipboardData?.getData("text") || "").trim();
  if (!/^https?:\/\/\S+$/.test(text)) return;
  homePages.hold({ link: text });
});
// Only the zone itself: Enter on the Choose File… button inside it already
// clicks the button, and that click bubbles up to the handler above.
uploadZone.addEventListener("keydown", (e) => {
  if (e.target === uploadZone && (e.key === "Enter" || e.key === " ")) { keyPress(uploadZone); videoInput.click(); }
});
videoInput.addEventListener("change", () => setVideoFiles(videoInput.files));

// The link field lives inside the banner now -- clicking or typing into it
// must not also open the file picker the banner's own click handler opens.
$("homeBannerLink").addEventListener("click", (e) => e.stopPropagation());

for (const zone of [uploadZone, quickDrop]) {
  ["dragenter", "dragover"].forEach((evt) =>
    zone.addEventListener(evt, (e) => { e.preventDefault(); zone.classList.add("drag-over"); })
  );
  ["dragleave", "drop"].forEach((evt) =>
    zone.addEventListener(evt, (e) => { e.preventDefault(); zone.classList.remove("drag-over"); })
  );
  zone.addEventListener("drop", (e) => {
    setVideoFiles(e.dataTransfer.files);
  });
}

// ---------------- Updates (desktop shell only) ----------------
// The top bar's update icon and the update window (ui/src/updateWindow.mjs).
// Outside Electron (plain browser, tests) persodubShell is absent: the icon
// stays grey and the window says the app is up to date.
// An update with no notes links to its release page.
wireUpdates({ $, shell: window.persodubShell || null,
  notesPage: (version) => `${REPO_URL}/releases/tag/v${version}` });

// ---------------- Link source (paste a URL) ----------------
// Probing is cheap (seconds, no download), so it runs as soon as a URL looks
// complete. The card is advisory -- it never blocks the rest of the form, which
// is why this is inline rather than a modal (see the spec's confirm-card note).
// There is no upload/link toggle any more: both ways in are on screen at once
// and whichever one produces a video wins.

// Which reading of the link field is the current one. Emptying the field, or
// leaving Home, makes an answer still on its way nobody's.
let probeTimer = null;
let probeSeq = 0;
function clearLink() {
  clearTimeout(probeTimer);
  probeSeq += 1;
  state.linkProbe = null;
  $("linkCard").hidden = true;
  $("linkCard").classList.remove("error");
  $("linkCard").innerHTML = "";
}

function renderLinkLoading() {
  const card = $("linkCard");
  card.hidden = false;
  card.classList.remove("error");
  card.innerHTML = `<div class="lc-loading">${t("Reading the link…")}</div>`;
}

function renderLinkCard(info) {
  const card = $("linkCard");
  card.hidden = false;
  card.classList.remove("error");
  const thumb = info.thumbnail_url
    ? `<img src="${escapeHtml(info.thumbnail_url)}" alt="">` : "";
  card.innerHTML = `
    <div class="lc-row">
      ${thumb}
      <div>
        <div class="lc-title">${escapeHtml(info.title)}</div>
        <div class="lc-meta">${info.duration_sec ? fmtLength(info.duration_sec) : ""}</div>
      </div>
    </div>`;
}

function renderLinkError(message) {
  const card = $("linkCard");
  card.hidden = false;
  card.classList.add("error");
  card.innerHTML = `
    <p class="lc-msg">${escapeHtml(message)}</p>
    <p class="lc-sub">${t("You can download the video yourself and drop it in.")}</p>
    <button class="btn btn-secondary" type="button" id="linkToUpload">${t("Upload a file")}</button>`;
  $("linkToUpload").addEventListener("click", () => videoInput.click());
}

// Enter on something that is not a link did nothing at all, with no word why
// (2026-09-30). The card under the banner says what the field takes.
$("linkInput").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const typed = $("linkInput").value.trim();
  if (!typed || /^https?:\/\/\S+$/.test(typed)) return;
  const card = $("linkCard");
  card.hidden = false;
  card.classList.add("error");
  card.innerHTML = `<p class="lc-msg">${t("That is not a link. Paste one that starts with https://")}</p>`;
});

// Home's link field is read from Home only: an answer that lands after a
// project was opened must not put a new draft in its place.
const probeIsStale = (mySeq) => mySeq !== probeSeq || document.body.dataset.screen !== "home";
$("linkInput").addEventListener("input", () => {
  clearLink();
  const url = $("linkInput").value.trim();
  if (!/^https?:\/\/\S+$/.test(url)) return;
  const mySeq = ++probeSeq;
  renderLinkLoading();
  probeTimer = setTimeout(async () => {
    try {
      const info = await probeSource(url);
      if (probeIsStale(mySeq)) return;   // a newer edit, or another screen by now
      state.linkProbe = { url, ...info };
      renderLinkCard(info);
      // A read link waits on the Dubbing page until Next, as a file does.
      $("linkCard").hidden = true;
      homePages.hold({ link: url, name: info.title, seconds: info.duration_sec });
    } catch (e) {
      if (probeIsStale(mySeq)) return;
      renderLinkError(errorText(e));
    }
  }, 400);
});

// ---------------- The open job in the top bar ----------------
// The bar carries the job's name and the one line that says where it is. The
// step-by-step display of the same thing lives on the running screen.

// What the user called this job. The server stamps the name onto the job when
// it starts, so the name is the same one whether the job is minutes or months
// old -- the browser used to remember it, and forgot on every restart.
function jobLabel(job) {
  return shownName(job);
}

// ---- Renaming a project ----------------------------------------------------
// The name a link brings is the video's own, which fills the top bar and is
// cut off in the Projects list; a file brings whatever it was called. The
// folder keeps the name it was made with -- the files inside it are written
// there already -- and this changes only what the screens show (user,
// 2026-09-10).
function startRename() {
  const job = state.job;
  if (!job || !state.jobId) return;
  const field = $("topbarRename");
  field.value = shownName(job);
  $("topbarTitle").hidden = true;
  field.hidden = false;
  field.focus();
  field.select();
}

async function finishRename(save) {
  const field = $("topbarRename");
  if (field.hidden) return;
  const typed = field.value.trim();
  field.hidden = true;
  $("topbarTitle").hidden = false;
  if (!save || !state.jobId) return;
  // An unchanged name is not a save: the folder's own name coming back is,
  // which is what an emptied field means.
  if (typed === shownName(state.job)) return;
  try {
    const r = await fetch(`/api/dub/jobs/${state.jobId}/title`,
      { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: typed }) });
    if (!r.ok) throw new Error("rename failed");
    const { title } = await r.json();
    if (state.job) state.job.title = title;
    $("topbarTitle").textContent = jobLabel(state.job || {});
    timeline.redraw();   // the video clip on the strip wears the name too
    projects.renderHistory().catch(() => {});
  } catch {
    // The name on screen is the one the server has; putting the old one back
    // is the honest answer to a save that did not happen. And a line beside
    // it for a few seconds, so the old name coming back is not a mystery.
    $("topbarTitle").textContent = jobLabel(state.job || {});
    const note = $("topbarNote");
    note.textContent = t("Could not rename");
    setTimeout(() => { note.textContent = ""; }, 6000);
  }
}

$("topbarTitle").addEventListener("click", () => {
  if ($("topbarTitle").dataset.editable === "1") startRename();
});
$("topbarRename").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); finishRename(true); }
  else if (e.key === "Escape") { e.preventDefault(); finishRename(false); }
});
$("topbarRename").addEventListener("blur", () => finishRename(true));

// A job started with a Trim dubbed only part of the video, and both screens say
// which part -- otherwise a ten-second result out of a half-hour video reads as
// something that stopped early. Empty for a job with no trim, which is what
// makes the caption disappear on its own. `withLength` adds how much video that
// range is, which the running screen has the room for and the top bar does not.
// The source video's own length is not kept on the job (app/jobs.py:
// SAVED_FIELDS), so it is not part of this line.
function trimLabel(job, withLength = false) {
  const trim = (job || {}).trim;
  if (!trim || trim.start == null || trim.end == null) return "";
  const range = t("Trimmed {start} – {end}", { start: fmtClockTenths(trim.start), end: fmtClockTenths(trim.end) });
  return withLength ? `${range} · ${fmtLength(trim.end - trim.start)}` : range;
}

// One short line. The WHY of a failure renders separately (paintNotices,
// ui/src/runningScreen.mjs) --
// four competing failure messages meant the user read none of them
// (feedback 2026-08-06).
// "English → Spanish · Fast mode · Translation ChatGPT · Voice Qwen3-TTS 1.7B":
// the languages, then what did each part of the dub, each with its role. The
// running card says it, and so does the foot of a finished dub's script.
function jobNote(job) {
  return [
    `${langName(job.source_lang) || t("Auto-detect")} → ${langName(job.language_code, job.language) || ""}`.trim(),
    engineLine(job, { voiceModels }),
  ].filter(Boolean).join(" · ");
}
function paintJobNote(job) {
  const el = $("scriptJobNote");
  const show = !!job && job.status === "done" && (job.kind || "dub") === "dub";
  el.hidden = !show;
  el.textContent = show ? jobNote(job) : "";
}
function jobStatusLine(job, progress) {
  if (job.status === "queued") return t("Waiting for its turn");
  if (job.status === "cancelling") return t("Cancelling…");
  if (job.status === "cancelled") return t("Cancelled");
  if (job.status === "error") return t("Dubbing failed");
  if (job.status === "on_perso") return t("See it on Perso");
  if (job.status !== "running") {
    // What made it rides on this same line (quality, then the engines), in
    // place of the chip row that used to sit under the top bar: one muted
    // line reads as one fact, where a row of pills read as buttons (2026-08-28).
    // A job saved before the app kept those choices simply has no engine part.
    const engines = engineChips(job, { voiceModels }).map((c) => c.label).join(" · ");
    return [t("Done"), trimLabel(job), engines].filter(Boolean).join(" · ");
  }
  // While it runs the top bar says exactly what the progress card says --
  // which stage, how far in. Never how long is left: the stages are too
  // uneven for a guess to be anything but a broken promise.
  return progress.stage > 0
    ? `${progress.label} · ${progress.percent}%`
    : t("Starting…");
}

// --- #10: reset everything for a fresh job without restarting the app ---
function resetForNewJob() {
  // A draft on screen is kept as it stands, the shape of its canvas included
  // (that one changes without a word to anyone).
  rememberDraft();
  // A video held beside the project being left (its Erase tab's) goes with it.
  if (state.jobId && getDraft()) clearDraft();
  state.pollGeneration += 1; // stops any stale poll loop
  // Noted before it is cleared: the top bar's other arrow is the way back in.
  rememberLastJob();
  state.jobId = null;
  state.job = null;
  paintMediaKind();
  delete document.body.dataset.jobId;
  videoInput.value = ""; // otherwise re-picking the same file fires no change event
  $("formError").textContent = "";
  state.newProject = null;
  // Both ways in are on the first screen at once now, so the link field has to
  // be emptied too -- otherwise the last job's link is still sitting there.
  $("linkInput").value = "";
  clearLink();
  // A video still coming in for the draft being left has nowhere to land.
  draftImport.cancelImport();
  runningScreen.reset();
  $("formError").textContent = "";
  donePlayer.releaseDoneVideo();
  homeNoticeAndLog();
  scriptTable.reset();
  paintJobNote(null);
  languageRow.paint();
  timeline.renderTimeline([], 0);
  runningScreen.paintCancel();
  showHome();
}
// The header's back arrow (Perso's) is Home's other door.
$("topbarBackHome").addEventListener("click", () => $("homeBtn").click());
// Home is the way out of a job -- the same "start another one" the New job
// button used to be, at the left end of the top bar.
$("homeBtn").addEventListener("click", () => {
  // Leaving the erase screen that a New project dialog sent us to puts that
  // dialog back, with the same video and the same trim -- home would throw
  // away the video the user was in the middle of (user, 2026-09-09).
  const back = eraseScreen.origin();
  const fromDialog = document.body.dataset.screen === "erase" && back;
  resetForNewJob();
  if (fromDialog) newProject.openNewProject({ ...back, fromErase: true });
});

// A failure's own text goes here when the screen showed only its plain
// sentence (ui/src/format.mjs rawLogLines).
function renderLog(job) {
  $("logBox").textContent = rawLogLines(job.logs, job.status === "error" ? job.error : "").join("\n");
}

// ---------------- Running, inside the work screen ----------------
// The original in the center panel, the progress card and its four stages, the one notice
// line a job gets, the out-of-credits popup and the Cancel button are all
// drawn by ui/src/runningScreen.mjs. What stays here is the job-state engine
// that feeds it -- handleJobUpdate and runPollLoop below -- plus the two lines
// the running screen borrows from elsewhere: trimLabel, which the top bar says
// in its short form, and homeNoticeAndLog, which the failure card borrows the
// notice and the raw log through.
const runningScreen = initRunningScreenUi({
  $,
  parseProgress,
  trimLabel,
  // "English → Spanish · Fast mode · ChatGPT": the languages, then whatever
  // the job says it was made with.
  jobNote: (job) => jobNote(job),
  homeNoticeAndLog,
  // Read late: which job is open, and what it is doing, change all day under
  // the button that offers to stop it.
  getJobId: () => state.jobId,
  getJobStatus: () => (state.job ? state.job.status : null),
  onBack: (jobId) => backToDraft(jobId),
  onCancel: (jobId) => {
    if (state.job && state.job.id === jobId) dubTrack.cancelled(state.job);
    return cancelDubJob(jobId);
  },
  // The question, asked in the app's own dialog rather than the browser's.
  askCancel: () => confirmDialogs.askCancelDub(),
  onOpenSettings: (type) => settings.openSettings(type === "chatgpt_signed_out" ? "connections" : "keys"),
  // The popup's Recharge button is an anchor with target="_blank"; arming its
  // href is all the opening it needs. Handed in so the desktop shell could one
  // day open it its own way, and so a test can see the link offered.
  openExternal: (a, url) => { a.href = url; },
  // ChatGPT stopped the dubbing: which translators could carry on, asked
  // fresh (a model downloaded or a key saved since counts), and Resume with
  // the one picked.
  translatorChoices: async (job) => {
    const [engines, rows] = await Promise.all([
      fetch("/api/engines").then((r) => (r.ok ? r.json() : {})), models.refreshModels()]);
    return translatorChoices(job.translator, engines, rows);
  },
  onResumeWith: (jobId, translator) => resumeStopped(jobId, translator),
});

// ---------------- Projects (the job list, read from the server) ----------------
// Nothing is remembered in the browser any more: every job leaves a job.json
// beside its video, so GET /api/dub/jobs is the same list tomorrow morning as
// it is now -- which is what the sidebar is for. The rows themselves -- and the
// Up next card on the home screen, which reads the same list -- are drawn by
// ui/src/projects.mjs. What stays here is everything a row reaches out to and
// the list does not own: opening a job, the delete dialog, the cancel question,
// and the rail's fold (the topbar's pane buttons watch that one).
const projects = initProjectsUi({
  $,
  // Read late: which job is open changes all day, and the row marked "current"
  // has to be the one open at the moment the list is drawn.
  getActiveJobId: () => state.jobId,
  isHomeScreen: () => document.body.dataset.screen === "home",
  langName,
  onOpenJob: (jobId) => resumeJob(jobId),
  onDeleteJob: (job) => confirmDialogs.askDelete(job),
  onCancelJob: (job) => cancelQueuedJob(job),
  // The Home screen's own Projects grid (the mockup's shape, mockup 2026-09-29):
  // it never asks the server itself -- these two hooks hand it the same list
  // renderHistory just fetched and the same percent renderQueueCard just
  // worked out, so nothing here costs a second request.
  onJobs: (jobs) => { home.renderProjects(jobs); languageRow.setJobs(jobs); cardJobs = jobs || []; paintSteps(); },
  onRunningPct: (jobId, pct) => home.setRunningPct(jobId, pct),
  // Every job Home's Up next card reads: a dubbing's stages for the charts.
  onSeen: (job) => { dubTrack.see(job); confirmDialogs.jobSeen(job); },
});

const home = initHomeScreen({
  $, langName,
  onOpenJob: (jobId) => resumeJob(jobId),
  onDeleteJob: (job, members) => confirmDialogs.askDelete(job, members),
  onError: homeError,
  onOpenDraft: (id) => reopenDraft(id),
  onDeleteDraft: (d) => confirmDialogs.askDelete({ draftId: d.downloadId, project: d.name || "this draft" }),
  storage: localStorage,
});

// ---------------- Drafts left before dubbing ----------------
// Leaving a draft with Home keeps it (owner, 2026-09-30): what it is goes
// into the browser's storage every time it changes (ui/src/keptDrafts.mjs),
// and Home shows it as a "Draft" card that opens it again with its cuts. It
// is let go when it is dubbed, deleted, or its video is no longer there.
let keptDrafts = readKept(localStorage);
// The videos an erase or a separation was started on in this run: that job's
// own card ("Erasing", then "Erased" or "Failed"; the same for separating)
// stands for each on Home, so none is kept as a draft again (2026-10-21).
const startedOn = new Set();
function draftBecameJob(downloadId) {
  startedOn.add(downloadId);
  forgetDraft(downloadId);
}
function rememberDraft() {
  const d = getDraft();
  // A video held beside an open project (its Erase tab's) is not a draft.
  if (!d || !d.downloadId || state.jobId || startedOn.has(d.downloadId)) return;
  // The tab it is on, so its card says what it was being made into and
  // opens there again. Home is a card being opened: it keeps the one it had.
  const screen = document.body.dataset.screen;
  const was = keptDrafts.find((k) => k.downloadId === d.downloadId) || {};
  const tab = screen === "erase" ? "erase" : screen === "home" ? was.tab : leftTabs.current();
  // The choices made for it, which win when it is opened again
  // (2026-11-29): Whisper picked came back as Perso after a restart. Kept
  // as they were while Home holds the page's own or they are still settling.
  // Under Default the quality is Default's and no count is sent, no picks. The
  // voice follows the language unless picked.
  let choices = was.choices;
  if (screen !== "home" && newProject.defaultsReady()) {
    const onDefault = newProject.onDefault();
    // Every language picked, as one word (ui/src/keptDrafts.mjs keeps words): the second was lost (2026-12-01).
    choices = { ...newProject.takeChoices(), target: $("targetLangSelect").value,
                targets: newProject.selectedTargets().join(","), source: $("sourceLangSelect").value,
                speakers: $("numSpeakers").value };
    if (!newProject.voicePicked()) delete choices.voice;   // not picked, it follows the language
    if (!newProject.sttPicked()) delete choices.stt;
    if (onDefault) for (const k of ["quality", "speakers"]) delete choices[k];
  }
  keptDrafts = keepDraft(localStorage, { ...d, tab, choices }, keptDrafts);
  home.renderDrafts(keptDrafts);
}
// A choice changed is the draft's own too.
for (const id of ["dubModeSelect", "sepSelect", "sttSelect", "translateSelect", "qualitySelect",
                  "voiceSelect", "targetLangSelect", "sourceLangSelect", "numSpeakers", "persoModelPick"]) {
  $(id).addEventListener("change", rememberDraft);
}
function forgetDraft(downloadId) {
  keptDrafts = dropKept(localStorage, downloadId, keptDrafts);
  home.renderDrafts(keptDrafts);
  // Its card is gone (deleted, or dubbed and a project now): so is the way back to it.
  if (lastDraftId === downloadId) forgetLastJob();
}
onDraftChange(rememberDraft);
// A video on the draft screen is a step in the charts, once a draft.
let draftOnScreen = "";
onDraftChange((d) => {
  if (d && d.downloadId !== draftOnScreen) record("draft_opened", {});
  draftOnScreen = d ? d.downloadId : "";
});
async function reopenDraft(downloadId) {
  const kept = keptDrafts.find((k) => k.downloadId === downloadId);
  if (!kept) return;
  // The last click wins: a project opened while the video was being held
  // again is the one on screen, and this draft stays a card.
  state.pollGeneration += 1;
  const myGeneration = state.pollGeneration;
  try {
    // The app forgets what it holds when it restarts; the file is still there.
    await holdDownload(downloadId, { title: kept.name, duration: kept.duration });
  } catch (e) {
    forgetDraft(downloadId);
    homeError(errorText(e));
    return;
  }
  if (myGeneration !== state.pollGeneration) return;
  // Still the draft in hand (left with Home a moment ago): as it was, splits
  // and undo steps too. Otherwise made again from what was kept.
  const live = getDraft();
  if (!live || live.downloadId !== downloadId) {
    setDraft({ downloadId, name: kept.name, duration: kept.duration,
               videoUrl: downloadVideoUrl(downloadId), ratio: kept.ratio, media: kept.media });
    setRanges(kept.ranges);
  }
  // And on the remembered choices, as a new draft starts: after a restart
  // nothing else had put them back, and the card opened on the page's own
  // English, ChatGPT and Fast mode, ready to start with them (Windows, 2026-10-10).
  // Its own, once it has them, over the remembered ones (2026-11-29).
  // The draft still in hand too: Home had started on its own choices since, one language (2026-12-01).
  newProject.startOnDefaults(kept.choices || null).then(draftSetup.paint, draftSetup.paint);
  $("draftError").textContent = "";
  // On the tab it was left on (2026-10-21): the Erase tab is a screen of its own.
  if (kept.tab === "erase") { eraseScreen.openEraseTab(); return; }
  draftSetup.showDraftScreen();
  leftTabs.show(kept.tab);
}
// At launch: each kept draft's video is held again, so its card has a picture
// and opens at once; one whose file is gone is let go without a word.
(async () => {
  for (const k of [...keptDrafts]) {
    try { await holdDownload(k.downloadId, { title: k.name, duration: k.duration }); }
    catch (e) { if (e && e.status === 404) forgetDraft(k.downloadId); }
  }
  home.renderDrafts(keptDrafts);
})();

// The Home sidebar and the cards under the banner (the mockup's first screen,
// user 2026-09-30): each one opens a way in this page already has.
// Send feedback: a Service inquiry form, sent through the shell to the
// support web app (ui/src/feedbackSheet.mjs) -- when the build has its address.
const shellInfo = window.persodubShell || {};
const openFeedback = shellInfo.inquiry && shellInfo.sendInquiry ? initFeedbackSheet({
  $, send: (form) => shellInfo.sendInquiry(form),
  language: currentLanguage,
  openUrl: (url) => window.open(persoLink(url, "privacy_policy", savedSettings()?.perso_utm), "_blank", "noopener"),
}) : null;
// Help: Bangul explains each feature in a window of the app's own (owner,
// 2026-11-19). The tour is made at the end of this file, so it is looked up
// when the button is pressed.
const openHelpSheet = initHelpSheet({
  $, t, language: currentLanguage,
  onGuide: () => tour.open(),
  // A build with no form sends feedback to the repository's issues page, as the sidebar does.
  onFeedback: openFeedback || (() => window.open(`${REPO_URL}/issues`, "_blank", "noopener")),
});
initHomeSidebar({
  $, body: document.body, repoUrl: REPO_URL, onFeedback: openFeedback,
  // The UTM-tagged link from the start-up's GET /api/settings; the plain page
  // until that has answered.
  persoUrl: () => persoPricingLink(savedSettings()?.perso_utm),
  openUrl: (url) => window.open(url, "_blank", "noopener"),
  // The menu stands beside a job too: its pages are Home's, so Home first.
  showHomePage: (name) => {
    if (document.body.dataset.screen !== "home") $("homeBtn").click();
    homePages.show(name);
  },
  onTour: () => tour.open(),
  theme: initialTheme(storedTheme),
  onTheme: (name) => applyTheme(name),
  onSettings: () => settings.openSettings(),
  onHelp: () => openHelpSheet(),
  loadWhatsNew: async () => (await fetch("/api/whats-new")).json(),
  // Saved as Settings saves it, then the page starts again in it (ui/src/settingsDialog.mjs);
  // while the Dub Agent answers, leaving would end its turn, so the page redraws in place.
  onLanguage: async (code) => {
    const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" },
                                             body: JSON.stringify({ ui_language: code }) }).catch(() => null);
    if (!r?.ok) return;
    if (!document.body.dataset.agentTurn) { startAgain(); return; }
    await relanguage(code);
  },
});

// ---------------- Up next: the waiting line on the first screen ----------
// The card follows the queue while the first screen is up. Cheap when idle:
// one list request a tick, and none at all off the home screen.
setInterval(() => { projects.renderQueueCard().catch(() => {}); }, 2500);

// A dubbing or an erase that ends says so, on whatever screen is open: a
// banner while the app is in front, the system's notification while another
// window is (owner, 2026-11-27). Home's poll above stops off Home, so the list
// is read here on its own clock. Not for the job open on screen in front: its
// own screen already says it.
const notices = createNotices({ $ });
const outsideAsks = createOutsideAsks({ $, t, langName, notices, record,
  // A pack approved from outside installs as Download in Settings does; on one already here it starts its process again.
  installPack: window.persodubShell && window.persodubShell.installPack ? (id) => models.installPack(id) : null,
  onPackProgress: (fn) => models.onPackProgress(fn),
  // A link Claude fetched is a Draft card on Home, as one pasted on the screen is.
  onFetched: (video) => { keptDrafts = keepFetched(localStorage, video, keptDrafts); home.renderDrafts(keptDrafts); } });
const watchNotices = createJobWatch((job) => {
  const kind = job.kind || "dub";
  if (kind !== "dub" && kind !== "erase") return;
  const seen = () => (kind === "erase" ? erasedOnScreen() === job.id
    : state.jobId === job.id && ["running", "done"].includes(document.body.dataset.screen));
  if (seen() && document.hasFocus()) return;
  const done = job.status === "done";
  const name = shownName(job);
  // The sentence in the page's language when the server sent one: a Korean page said the voice engine's in English (Windows, 2026-11-30).
  const why = done ? "" : errorText(job.error_shown || job.error || "").split("\n")[0];
  const title = kind === "erase" ? (done ? t("Erasing finished") : t("Erasing stopped"))
    : (done ? t("Dubbing finished") : t("Dubbing stopped"));
  // The reason on a line of its own: after a long name it was cut off with the name's "…" (2026-12-30).
  const body = [[name, kind === "dub" && done ? langName(job.language_code) : ""].filter(Boolean).join(" · "), why].filter(Boolean).join("\n");
  notices.show({ what: kind, outcome: done ? "done" : "failed", id: job.id, title, body,
    action: t("Open"), onOpen: () => resumeJob(job.id), seen });
});
// Counted and reported on whatever screen, even a job no screen drew (owner, 2026-12-05).
// "error" is fresh because a job can fail inside one tick; a first-seen done may be a record brought in, not a dubbing made.
const countJobs = createJobWatch(
  (job) => countEnded(job, { shell: window.persodubShell, fetch, countedOnce, record }),
  ["done", "error", "on_perso", "cancelled"], ["error"]);
// A job started from outside (a user's own Claude) raises no page event, so Home's cards follow the list here.
const watchList = createListWatch(() => projects.renderHistory().catch(() => {}));
const outsideStartsSaid = new Set();
const watchJobs = (jobs) => { watchNotices(jobs); countJobs(jobs); watchList(jobs); sayOutsideStarts(jobs, { record, startedFromJob, countedOnce, said: outsideStartsSaid }); };
setInterval(() => {
  fetch("/api/dub/jobs").then((r) => r.json()).then((d) => watchJobs(d.jobs || [])).catch(() => {});
  // Also tells the engine which job is open on screen, so it is asked every time, card or no card.
  outsideAsks.poll(JOB_SCREENS.has(document.body.dataset.screen) ? state.jobId || "" : "");
}, 3000);

// A queue row's X, asked here because the answer is the page's: a waiting job
// goes quietly, but stopping the one on air is asked about first, since minutes
// of work go with it.
// One line on the first screen for something that did not work there, gone
// again after a few seconds: it is about a press, not about the screen.
let homeErrorTimer = null;
function homeError(text) {
  $("formError").textContent = text;
  clearTimeout(homeErrorTimer);
  homeErrorTimer = setTimeout(() => {
    if ($("formError").textContent === text) $("formError").textContent = "";
  }, 6000);
}

async function cancelQueuedJob(job) {
  const live = job.status !== "queued";
  const question = job.kind === "separate" ? t("Stop separating?") : job.kind === "erase" ? t("Stop erasing?") : undefined;
  if (live && !(await confirmDialogs.askCancelDub(question, job.id))) return;
  dubTrack.cancelled(job);
  try {
    const r = await fetch(`/api/dub/jobs/${job.id}/cancel`, { method: "POST" });
    // 409: it was over already, and the list drawn below says so.
    if (!r.ok && r.status !== 409) throw new Error("cancel failed");
  } catch { homeError(t("Could not stop {name}. Try again.", { name: shownName(job) })); }
  projects.renderQueueCard().catch(() => {});
  projects.renderHistory().catch(() => {});
}

// Stopping a dub, deleting a project and a full disk are asked in dialogs of
// the app's own (ui/src/confirmDialogs.mjs): window.confirm() freezes every
// event in the Electron shell until it is dismissed.
const confirmDialogs = initConfirmDialogs({
  $, state, forgetDraft, resetForNewJob,
  getLastJobId: () => lastJobId,
  forgetLastJob,
  projects,
});

async function resumeJob(jobId) {
  // A real job takes the work screen back from whatever draft was showing.
  clearDraft();
  state.jobId = jobId;
  state.pollGeneration += 1;
  const myGeneration = state.pollGeneration;
  try {
    const job = await (await fetch(`/api/dub/jobs/${jobId}`)).json();
    // Another project was clicked (or Home) while this one was being read:
    // the last click is the one on screen, and this answer is dropped whole.
    if (myGeneration !== state.pollGeneration) return;
    if (job.detail) throw new Error(t("This project is no longer available. {app} may have restarted."));
    // Erasing subtitles is the other work this app does, and it has a screen of
    // its own: the same row, the same click, a different place to land.
    if (job.kind === "erase") { eraseScreen.openEraseJob(job); return; }
    // A separation made before it left the tools: its video comes back as a draft.
    if (job.kind === "separate") { await openSeparatedJob(job); return; }
    // A script and its voice: Voice maker's page, with this one on it. Laid onto a video and made, it
    // goes on as a dubbing does: that video, and its lines on the timeline (app/voice_maker.py lay).
    if (job.kind === "voice" && !(job.video_name && job.status === "done")) { await openVoicePage(job.id); return; }
    // A voice has no Burn in subtitles body of its own (its press makes a project, burnVoiceScript): come back to
    // from that project by a step of the top bar, the tool was still lit, the script hidden, and a press of it
    // only put the script back (real mouse, 2026-12-17).
    if (job.kind === "voice") leftTabs.show("dubbing");
    // Asked for by name, from wherever the person happens to be standing: this
    // one is allowed to change the screen.
    handleJobUpdate(job, { opened: true });
    noteLastScreen(jobId);
    // queued is alive too (handleJobUpdate paints it as waiting): a job
    // restored at launch while it waits in line must keep polling.
    if (job.status === "running" || job.status === "cancelling" || job.status === "queued") {
      runPollLoop(jobId, myGeneration);
    }
  } catch (e) {
    if (myGeneration !== state.pollGeneration) return;
    // Nothing to show: fall back to the first screen with the reason on it.
    // The same full reset as a delete -- state.jobId was set optimistically at
    // the top of this function, and leaving it (and the previous job's rows
    // and video) behind on the home screen is what I-3 was about.
    resetForNewJob();
    // This job could not be opened, so it is not somewhere to go back to either
    // -- and resetForNewJob has just noted it as exactly that.
    forgetLastJob();
    $("formError").textContent = errorText(e);
  }
}

// ---------------- Quality mode hint ----------------
// The mode names alone don't tell a user what they trade away; spell it out.
const QUALITY_HINTS = {
  get fast() { return t("Fast · One take per line"); },
  get high() { return t("More natural · Best of 4 takes · 4× slower"); },
};
function updateQualityHint() {
  $("qualityHint").textContent = QUALITY_HINTS[$("qualitySelect").value] || "";
}
$("qualitySelect").addEventListener("change", updateQualityHint);
$("dubModeSelect").addEventListener("change", updateQualityHint);
updateQualityHint();

// ---------------- Start dubbing ----------------
// (readOptions -- the whole form read back as one object -- moved with the
// dialog that holds it: newProject.readOptions() in ui/src/newProject.mjs.)

// The one line under the job's name while it runs: which way the dub is going.
function langsLabel() {
  const src = $("sourceLangSelect");
  const target = $("targetLangSelect");
  // Plain names, as the dropdown shows them.
  // The chosen option carries its English name: only the ten are known here.
  const name = [...target.options].find((o) => o.value === target.value)?.dataset.name;
  return `${langName(src.value) || t("Auto-detect")} → ${langName(target.value, name)}`;
}

// Lives in the New project dialog, which is where the whole start-a-job
// decision now sits.
// The voice engine's pack is on disk but its process is not up (its start
// after an on-demand install timed out, or it died): the desktop app can start
// it again, and the dub goes on -- no "quit and reopen" for the user.
// errorEl: the dialog's own line -- or, for a draft's Start dubbing
// (ui/src/draftSetup.mjs), that panel's own -- since this is the one status
// word shown while the engine comes back up.
// {ok, why, alone}: why is the line said under the refusal when it did not
// come back (ui/src/format.mjs restartFailure) -- without it the same "try
// again" came back and the shell's reason was thrown away. alone: the memory
// ran out again, and that line says all of it. `voice`: the dub's
// Text-to-speech choice; OmniVoice runs in a pack of its own.
async function restartVoiceEngine(errorEl, voice) {
  const shell = window.persodubShell;
  if (!shell || !shell.installPack) return { ok: false, why: "" };
  errorEl.textContent = t("Starting the voice engine…");
  const r = await shell.installPack(voice === "omnivoice" ? "omnivoice" : "engine").catch(() => ({ ok: false }));
  return r && r.ok ? { ok: true }
    : { ok: false, why: restartFailure(r && r.reason), alone: restartRanOutOfMemory(r && r.reason) };
}

// Posts the form and walks through every way a start can come back short --
// models missing (409), ChatGPT not signed in, no Perso workspace chosen, the
// voice engine still starting, out of disk space -- before giving up and
// printing the plain error on `errorEl`. Shared by the New project dialog's
// Start (below) and a draft's own (ui/src/draftSetup.mjs), so a fifth way to
// fail short never has to be taught to both.
// `retried`: this attempt already restarted the voice engine once. A start
// that "succeeded" while the engine still said it was not running retried
// forever, 2,676 times in 13 seconds on one Mac (issue #117, 2026-09-28).
// `retry`: try the whole thing again once whatever was missing is fixed (a
// key saved, a workspace picked, models downloaded, signed in to ChatGPT).
// `waited`: this attempt already waited for the engines to finish starting.
async function submitDubStart({ fd, label, errorEl, retry, retried = false, waited = false, seconds }) {
  errorEl.textContent = "";
  try {
    const jobId = await startDubJob(fd);
    // A step in the charts, and its stages watched from here (ui/src/dubTrack.mjs).
    record("dub_started", startedFromForm(fd, seconds));
    dubTrack.started(jobId, fd.get("dub_mode"));
    ratioUi.carryTo(jobId);   // a draft's ratio goes with the job it becomes
    state.jobId = jobId;
    noteLastScreen(jobId);
    state.pollGeneration += 1;
    const myGeneration = state.pollGeneration;
    // The server has the job on file already, so the sidebar only has to ask
    // again -- the new row comes back with it.
    projects.renderHistory().catch(() => {});
    // Until the first answer the pane is this dubbing's and empty, not the
    // last one's percent, video and log; nor is the last job still "open".
    state.job = null;
    runningScreen.starting();
    $("logBox").textContent = "";
    showScreen("running");
    // No back arrow while it runs: Cancel is the only way out of a live job.
    setTopbar({ title: label, subtitle: `${t("Working")} · ${langsLabel()}`, running: true, back: true });
    runPollLoop(jobId, myGeneration);
    return jobId;
  } catch (e) {
    // The window opens before the app's own engines are up (owner, 2026-11-26):
    // a start refused because one is still starting waits for it and goes on,
    // once; the second answer is then the engine's own.
    if (!waited && e && e.status === 422) {
      const from = Date.now();
      const w = await waitWhileStarting({
        onWait: () => { errorEl.textContent = t("The engines are starting. Your dubbing starts as soon as they are up."); },
      });
      if (w.waited) {
        record("engine_waited", { outcome: w.up ? "done" : "failed", seconds: Math.round((Date.now() - from) / 1000) });
        return submitDubStart({ fd, label, errorEl, retry, retried, waited: true, seconds });
      }
    }
    record("dub_not_started", refusedProps(e, serverText(e)));
    if (e && e.status === 409 && e.detail && e.detail.missing) {
      await models.refreshModels();
      models.showModelsDialog(e.detail);
    } else if (e && e.status === 422 && /ChatGPT sign-in/.test(serverText(e))) {
      chatgptSignIn.askChatgptSignIn(retry);
    } else if (e && e.status === 422 && /Select a Perso workspace/.test(serverText(e))) {
      // A key with several workspaces and none picked: pick one here, then go on.
      keyWindow.askKey("perso", null, null, { spaceOnly: true, then: retry });
    } else if (!retried && e && e.status === 422 && /voice engine is not running/.test(serverText(e))) {
      const restart = await restartVoiceEngine(errorEl, fd.get("tts_engine"));
      if (restart.ok) {
        return submitDubStart({ fd, label, errorEl, retry, retried: true, waited, seconds });
      }
      // The refusal, and under it why starting the engine again did not work.
      errorEl.textContent = restart.alone ? restart.why : [errorText(e), restart.why].filter(Boolean).join("\n");
    } else if (!confirmDialogs.showIfOutOfSpace(e)) {
      errorEl.textContent = errorText(e);
    }
    // Under the six stage rows the line sits below the fold, where a
    // refused Start looked like nothing happened (2026-10-20).
    if (errorEl.textContent) errorEl.scrollIntoView({ block: "nearest" });
    return false;
  }
}

// A next language that was refused: the running screen is up by then, and the
// start's own error line (#draftError, #projectError) is behind it.
function languageNotStarted(id, e, where = "runLangError") {
  record("dub_not_started", refusedProps(e, serverText(e)));
  const el = $(where);
  const line = t("Dubbing into {language} did not start: {why}", { language: langName(id), why: errorText(e) });
  el.textContent = el.textContent ? `${el.textContent}\n${line}` : line;
  el.hidden = false;
}

// One more dubbing joined to the queue, with the screen left as it is: a next
// language's, or a next file's (owner, 2026-11-24).
async function queueDubStart(fd, seconds) {
  const jobId = await startDubJob(fd);
  record("dub_started", startedFromForm(fd, seconds));
  dubTrack.started(jobId, fd.get("dub_mode"));
  projects.renderHistory().catch(() => {});
  return jobId;
}

async function startDubbing() {
  const np = state.newProject;
  // Three ways a video can be in this dialog: dropped, pasted as a link, or
  // already in the app's hands (the erase screen's result).
  if (!np || (!np.file && !np.probe && !np.downloadId)) {
    $("projectError").textContent = t("Choose a video first."); return;
  }

  if (np.files) return startBatchDubbing(np.files);

  $("startBtn").disabled = true;
  dubRestart = startDubbing;
  try {
    // The model only when picked or the plan is known (ui/src/newProject.mjs sentModel).
    const targets = newProject.selectedTargets();
    const opts = { ...newProject.readOptions(), persoModel: newProject.sentModel(targets[0]) };
    const fd = buildDubFormData(opts);
    const label = np.file ? np.file.name : (np.probe ? np.probe.title : (np.title || t("Dubbing")));
    const started = await submitDubStart({
      fd, label, errorEl: $("projectError"), retry: () => startDubbing(),
      seconds: np.probe ? np.probe.duration_sec : undefined,
    });
    if (started) {
      for (const next of otherLanguageForms(opts, targets, started, newProject.sentModel, newProject.choicesFor)) {
        try { await queueDubStart(next.form()); } catch (e) { languageNotStarted(next.id, e); }
      }
      // The video is on its way to the server now; the dialog's copy of it can go.
      $("projectOverlay").classList.remove("open");
      newProject.releaseProjectVideo();
    }
  } catch (e) {
    $("projectError").textContent = errorText(e);
  } finally {
    $("startBtn").disabled = false;
  }
}

// First dub with ChatGPT and no sign-in yet: ask in a window of its own
// (ui/src/chatgptSignIn.mjs) instead of sending the user to Settings. Handed
// startDubbing: what a sign-in goes on with when no retry is named (a batch).
const chatgptSignIn = initChatgptSignIn({
  $, startDubbing,
  onTranslateHere: () => {
    const sel = $("translateSelect");
    sel.value = "hunyuan";
    sel.dispatchEvent(new Event("change"));
  },
  // The language greys Hunyuan out when it cannot translate it (ui/src/newProject.mjs followVoice).
  canTranslateHere: () => !$("translateSelect").querySelector('option[value="hunyuan"]')?.disabled,
});

// Several videos, one set of choices: the first starts now, the rest join the
// queue, and the first screen's Up next card is where the line shows.
async function startBatchDubbing(files) {
  $("startBtn").disabled = true;
  try {
    const targets = newProject.selectedTargets();
    const opts = { ...newProject.readOptions(), persoModel: newProject.sentModel(targets[0]) };
    // File by file: its first language, then the others behind it. A batch
    // lands on Home, so a language that did not start says so in Up next.
    $("queueLangError").hidden = true;
    $("queueLangError").textContent = "";
    const forms = buildBatchForms(opts, files);
    for (const [i, fd] of forms.entries()) {
      const jobId = await queueDubStart(fd);
      const same = { ...opts, video: files[i], sourceUrl: null, downloadId: null, project: undefined, trim: null };
      for (const next of otherLanguageForms(same, targets, jobId, newProject.sentModel, newProject.choicesFor)) {
        try { await queueDubStart(next.form()); } catch (e) { languageNotStarted(next.id, e, "queueLangError"); }
      }
    }
    newProject.closeNewProject();
    projects.renderHistory().catch(() => {});
    showHome();
    projects.renderQueueCard().catch(() => {});
  } catch (e) {
    // The jobs already posted are in line and stay there -- only the rest of
    // the batch stops, and the dialog says why.
    record("dub_not_started", refusedProps(e, serverText(e)));
    if (e && e.status === 409 && e.detail && e.detail.missing) {
      await models.refreshModels();
      models.showModelsDialog(e.detail);
    } else if (e && e.status === 422 && /ChatGPT sign-in/.test(serverText(e))) {
      chatgptSignIn.askChatgptSignIn();
    } else if (e && e.status === 422 && /Select a Perso workspace/.test(serverText(e))) {
      // A key with several workspaces and none picked: pick one here, then go on.
      keyWindow.askKey("perso", null, null, { spaceOnly: true, then: () => startDubbing() });
    } else if (!confirmDialogs.showIfOutOfSpace(e)) {
      $("projectError").textContent = errorText(e);
    }
  } finally {
    $("startBtn").disabled = false;
  }
}

function runPollLoop(jobId, myGeneration) {
  pollDubJob(jobId, {
    onUpdate: (job) => { if (myGeneration === state.pollGeneration) handleJobUpdate(job); },
    shouldStop: () => myGeneration !== state.pollGeneration,
    // The server stopped answering (app quit, machine slept). Say so, and keep
    // asking: the dub is very likely still running back there, so Cancel stays
    // exactly as it was and the loop only ends when the user leaves the job.
    // The next answer redraws this line through paintNotices, which is what
    // takes the red away again the moment the server is back.
    onUnreachable: (e) => {
      if (myGeneration !== state.pollGeneration) return;
      runningScreen.showNoticeError(t("{app} is not answering. Still trying."));
    },
  }).catch((e) => {
    // Leaving the job settles the loop without a word (it resolves, it does not
    // throw). What lands here is the server answering that this job is gone, and
    // that has to be said once rather than retried for ever.
    if (myGeneration !== state.pollGeneration) return;
    runningScreen.showNoticeError(errorText(e));
  });
}

// The screens a job owns. Everywhere else -- the erase tool, the first
// screen -- belongs to the person, not to the job.
const JOB_SCREENS = new Set(["running", "done", "failed"]);

// `opened` is the difference between the two ways this is called: the person
// clicked the job (resumeJob), or the job reported in on its own (the poll).
// Only the second one has to keep its hands off the screen.
async function handleJobUpdate(job, { opened = false } = {}) {
  // Its stage, for the charts, wherever the person is (ui/src/dubTrack.mjs).
  dubTrack.see(job);
  // The Dubbing tab shows this project's script, not the Import block an
  // empty new project left there: painted when another project takes the
  // screen, not on every report of the same one.
  const newlyOpen = !state.job || state.job.id !== job.id;
  state.job = job;
  if (newlyOpen) { draftSetup.paint(); paintMediaKind(); }
  // The script assistant runs in its own module and cannot see `state`. Parking
  // the id here lets it answer "this job" without asking the user for a number
  // they have no way of knowing.
  document.body.dataset.jobId = job.id;
  // A dub reports its progress every second or so, and every report used to
  // put its own screen back up: pressing Erase subtitles mid-dub lit the rail
  // icon and then the running screen returned, so the tool could not be
  // reached until the dub ended (user, 2026-09-10). The job still updates --
  // its record, its row in Projects, the waiting card -- but it stops taking
  // the screen back from somewhere the person went on purpose.
  if (!opened && !JOB_SCREENS.has(document.body.dataset.screen)) {
    projects.renderHistory().catch(() => {});
    projects.renderQueueCard().catch(() => {});
    return;
  }
  const progress = parseProgress(job.logs);
  // "queued" is alive too -- it shows the waiting version of the running
  // screen rather than a failure, and starts by itself.
  const running = job.status === "running" || job.status === "cancelling"
    || job.status === "queued";
  if (!running) confirmDialogs.dropCancelDub();
  showScreen(running ? "running" : job.status === "done" ? "done" : "failed");
  setTopbar({
    title: jobLabel(job),
    subtitle: jobStatusLine(job, progress),
    running,
    done: job.status === "done",
    exportBlocked: job.status === "done" && job.free_plan ? t("A free plan cannot download. Upgrade your Perso plan to download it.") : "",
    // Always: the first screen's Up next card keeps a running job in view
    // now, so going back mid-dub no longer means losing it (user request
    // 2026-09-01 -- with a queue there has to be a way back to the line).
    back: true,
  });
  paintJobNote(job);
  languageRow.paint();
  renderLog(job);
  runningScreen.paintNotices(job);
  runningScreen.paintCancel();

  if (running) {
    // A stopped dub that was resumed: its failure card has to go, or it stands
    // under the progress card and squeezes it (2026-09-30).
    $("doneFail").hidden = true;
    runningScreen.paintRunning(job);
    return;
  }

  // The job is over, so its row's status dot has changed colour.
  projects.renderHistory().catch(() => {});

  // Desktop only: in a plain browser persodubShell is undefined and nothing is
  // counted, which is the intended behaviour -- the counts describe app installs.
  // The id goes with it: a failure report is built in the shell, and without
  // the job it cannot ask the engine which stage died or read that job's own
  // log -- it would travel with the app log alone and no "3/6 translate".
  // Never the first line: a job log opens with the video's own name -- a
  // title, a link, a file name -- and on a job that died early that line was
  // inside the last six and went into twelve public issues (2026-09-15).
  // Once per job, and remembered across restarts. This runs every time a
  // finished job is drawn -- opened from the list, walked back to, restored as
  // the last screen at launch -- and each of those sent another report. The
  // shell keeps its own guard for the session; this one survives a restart,
  // which is the case that produced the empty second report: a job's log is
  // not saved to disk, so after a restart there is nothing left to send and
  // the relay files the blank as a failure of its own (2026-09-18).
  // A video with the user's own subtitles is not a dubbing to count.
  // By job and ending: "이어서 하기" carries a job on under the same id.
  if (job.kind !== "captions" && job.kind !== "voice" && !countedOnce(job.id, job.status)) {
    window.persodubShell?.countDub?.(job.status, (job.logs || []).slice(1).slice(-6).join("\n"), job.id);
  }

  await renderDone(job);
}

// Human name for a language code, falling back to the code itself; in the
// page's language (ui/src/i18n.mjs languageName). `english` is the name a job
// was started with: a Perso or OmniVoice language is not one of the ten here.
function langName(code, english) {
  if (!code) return null;
  const l = LANGUAGES.find((x) => x.code === code);
  return languageName(code, english || (l ? l.name : code.toUpperCase()));
}

// The two language names, as the script table heads its columns and the
// timeline labels its lanes -- one source of truth, so the two can never
// disagree. That is why it stays on the page rather than moving into
// ui/src/scriptTable.mjs with the table: the timeline is the other caller.
// "Original / Script" said nothing about which languages were being compared.
// The source is whichever the user chose, or -- when they left it on auto --
// whatever was detected.
// The two columns were "Original" and "Translated" (user, 2026-09-11);
// Perso's head names the languages behind their flags, and the head is
// Perso's now (owner, 2026-11-25 night). A language the job does not say
// (Auto-detect) keeps the plain word.
function scriptLangNames() {
  const job = state.job || {}, local = job.dub_mode !== "perso";
  return { source: langName(job.source_lang) || "Original", target: langName(job.language_code) || "Translated",
           sourceFlag: flagOf(job.source_lang, local), targetFlag: flagOf(job.language_code, local) };
}

// ---------------- The finished screen ----------------
// The script table on the left, the video on the right, and the top bar's
// Export button over a small dialog of downloads. A job that failed or was
// cancelled has neither, so it shows the reason instead.

const doneVideo = $("doneVideo");

// The notice line and the raw log exist once each, so a failed job borrows them
// rather than printing a second copy. Everything else keeps them where they
// belong: the log in the progress card, the notice above the script.
function moveInto(el, parent, first = false) {
  if (el.parentElement === parent) return;
  if (first) parent.prepend(el); else parent.appendChild(el);
}

// Called by every screen that is not the failure one -- a borrowed log left on
// the done screen is a log the next running job writes into and nobody sees.
function homeNoticeAndLog() {
  moveInto($("doneNotice"), $("tabDubbing"), true);
  moveInto($("rawLogDetails"), $("runFoot"));
}

async function renderDone(job) {
  const finished = job.status === "done";
  // A different job starts its own count of remade-line changes, and its own
  // clean slate under the Retry button; the URL of a video nobody has remade
  // carries no mark at all. Only on the change of job: this runs on every poll,
  // and clearing it each time wiped the retry's own error message a moment
  // after it was written.
  if (donePlayer.openJob(job.id, job.kind === "voice")) {
    $("doneRetryError").textContent = "";
    // The rest of the previous job's transient state, which nothing else
    // clears: how far the timeline was scrolled. (The player forgets its
    // own: which of its two files it showed, and a line's armed stop.)
    timeline.resetView();
  }
  $("doneFail").hidden = finished;
  timeline.fitLayout();   // the two panes have a width to measure only now they are on show
  donePlayer.sizeVideoPane();   // and only now can the row say whether the two fit side by side
  if (!finished) {
    // Cancelled and failed are two different stories, and neither has a screen
    // of its own: the back chevron in the top bar is the way out of both. The
    // reason itself is the notice line's job -- it is the copy that carries the
    // Recharge link, and one sentence said twice reads as a bug. A dubbing done
    // on Perso is a third: made, its file on Perso's site (a free-plan
    // workspace cannot download it), never worded as a failure.
    const onPerso = job.status === "on_perso";
    runningScreen.paintStopped(job);
    $("doneFailMark").innerHTML = stoppedMark(job.status);
    $("doneFailWhy").textContent = onPerso ? t("See it on Perso")
      : job.status === "cancelled" ? t("This dubbing was stopped.")
        : t("Dubbing didn't finish.");
    // Appended in the order they should read -- why it stopped, what to do
    // about it, and the log last. moveInto leaves a borrowed element where it
    // already is, which put the log above the button the second time round.
    moveInto($("doneNotice"), $("doneFailBody"));
    $("doneFailBody").appendChild($("doneFailActions"));
    $("doneFailBody").appendChild($("doneRetryError"));
    $("doneFailBody").appendChild($("rawLogDetails"));
    $("doneRetry").disabled = false;
    $("doneResume").disabled = false;
    // A cloud dub was made on Perso's side: nothing here to pick up from.
    $("doneResume").hidden = job.dub_mode === "perso";
    $("doneRetry").className = job.dub_mode === "perso" ? "btn btn-primary" : "btn btn-secondary";
    // Nothing to make again there, only the way to it.
    $("doneRetry").hidden = onPerso;
    $("doneOpenPerso").hidden = !onPerso;
    // Perso stopped a Perso API dubbing for want of credits: Back and
    // Recharge, and the card says so itself (runningScreen.mjs outOfCredits).
    const credit = !onPerso && job.status === "error" ? outOfCredits(job) : null;
    $("doneBack").hidden = !credit;
    $("doneBack").disabled = false;
    $("doneRecharge").hidden = !credit || !credit.link;
    if (credit) {
      $("doneRetry").hidden = true;
      $("doneRecharge").href = credit.link || "#";
      $("doneFailWhy").textContent = t("Perso credits are used up. Recharge, or go back and change the model.");
    }
    return;
  }
  homeNoticeAndLog();
  // Tell the shell where this job's downloads belong. It has to be handed over
  // before any button is clicked, because will-download cannot ask for it.
  window.persodubShell?.rememberJob?.({ id: job.id, project: job.project, day: job.day });
  const src = donePlayer.doneVideoSrc(job, donePlayer.getDoneSource());
  // Assigning src on every poll would restart the download from the top.
  if (doneVideo.getAttribute("src") !== src) doneVideo.setAttribute("src", src);
  subtitles.loadSubStyle(job.id);
  ratioUi.refresh();
  await scriptTable.renderScript(job.id);
}

// Start over, on a dubbing stopped by the person or by a failure, is not the
// same dubbing run again: it opens the Before dubbing card with the same video
// and the choices it was started with, where the model can be changed first
// (owner, 2026-11-19; a failed one too, 2026-11-24).
$("doneRetry").addEventListener("click", () => { if (state.job) backToDraft(state.job.id); });
// Back, from a Perso API dubbing that ran out of credits, and Start over on a
// dubbing that was stopped: the Before dubbing
// card again with the same video, held the way + Add language holds it, and
// the choices that dubbing was started with -- nothing is put in twice, and
// the model can be changed there (owner, 2026-11-13). The new dubbing joins
// the stopped one's project.
async function backToDraft(jobId) {
  const job = state.job && state.job.id === jobId ? state.job : null;
  if (!job) return;
  $("doneBack").disabled = true;
  setFailButtons(true);
  $("doneRetryError").textContent = "";
  try {
    const src = await dubAgainSource(jobId);
    // Another project was opened while it was held.
    if (state.jobId !== jobId) return;
    await openDraftHere({ downloadId: src.download_id, name: src.title, duration: src.duration_sec },
                        { tab: "dubbing", ranges: src.ranges,
                          choices: { ...choicesOf(job), ...(job.language_code ? { target: job.language_code } : {}) } },
                        projectKey(job));
  } catch (e) {
    $("doneRetryError").textContent = errorText(e);
  } finally {
    $("doneBack").disabled = false;
    setFailButtons(false);
  }
}
$("doneBack").addEventListener("click", () => { if (state.job) backToDraft(state.job.id); });
// The project's own page on Perso's site, in the browser.
$("doneOpenPerso").addEventListener("click", () => {
  if (state.job) window.open(persoResultLink(state.job.perso_project_seq, savedSettings()?.perso_utm), "_blank", "noopener");
});

// Resume: the same job carries on in its own folder, keeping every stage the
// earlier run finished -- separation, the transcript, the translation, each
// voice line made -- so nothing is paid for or waited on twice (2026-09-23).
function setFailButtons(disabled) {
  // Both at once: Resume then Start over (or the reverse) before the screen
  // changed started the same video twice (review 2026-09-23).
  $("doneResume").disabled = disabled;
  $("doneRetry").disabled = disabled;
}
// A Try again or a Resume the server turned down. Models it still needs get
// the download dialog a start gets, which runs `again` once they are in;
// anything else is thrown with the server's sentence, or `fallback`. Try
// again threw the 409's detail itself, an object, and the card read
// "[object Object]" (2026-10-10).
async function refusedRestart(r, again, fallback) {
  const detail = (await r.json().catch(() => ({}))).detail;
  if (r.status === 409 && detail && detail.missing) {
    dubRestart = again;
    await models.refreshModels();
    models.showModelsDialog(detail);
    return;
  }
  throw new Error(detail || fallback);
}
// `translator`: carry on with another one (the ChatGPT popup's buttons). One
// not downloaded yet gets the download dialog a start gets, then this again.
// `retried`: the voice engine was started again for this press already.
async function resumeStopped(jobId, translator = null, retried = false) {
  setFailButtons(true);
  $("doneRetryError").textContent = "";
  try {
    const r = await fetch(`/api/dub/jobs/${jobId}/resume`, translator
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ translator }) }
      : { method: "POST" });
    if (!r.ok) {
      // A voice engine that died is started again, once, as Start dubbing
      // does (submitDubStart): the first press was refused with "quit and
      // reopen" (Windows 2026-11-07 and 2026-11-28).
      const said = (await r.clone().json().catch(() => ({}))).detail;
      if (!retried && r.status === 422 && /voice engine is not running/.test(String(said))) {
        record("dub_not_started", { ...refusedProps({ status: r.status }, String(said)), resumed: true });
        const restart = await restartVoiceEngine($("doneRetryError"));
        if (restart.ok) {
          $("doneRetryError").textContent = "";
          return await resumeStopped(jobId, translator, true);
        }
        $("doneRetryError").textContent = restart.alone ? restart.why : [t(String(said)), restart.why].filter(Boolean).join("\n");
        return;
      }
      await refusedRestart(r, () => resumeStopped(jobId, translator), t("Could not resume this project."));
      return;
    }
    runningScreen.forgetPopups(jobId);
    // It ends in a dub_finished of its own, so it starts with one too (earlier builds had ends with no start).
    if (state.job && state.job.id === jobId) record("dub_started", { ...startedFromJob(state.job), resumed: true });
    dubTrack.started(jobId, state.job && state.job.id === jobId ? state.job.dub_mode : undefined);
    projects.renderHistory().catch(() => {});
    if (state.jobId === jobId) await resumeJob(jobId);
  } catch (e) {
    $("doneRetryError").textContent = errorText(e);
  } finally {
    setFailButtons(false);
  }
}
$("doneResume").addEventListener("click", () => { if (state.job) resumeStopped(state.job.id); });

// The player itself -- play and pause, the clock and the script row it is on,
// the Original / Dubbing tabs, the pane's size -- is ui/src/donePlayer.mjs.
const donePlayer = initDonePlayer({
  $, state, doneVideo,
  join: joinPlayer, picture: $("joinVideo"),
  // Reached for when called: the timeline is wired further down this file.
  timeline: { paintTimeline: (t, total, clock) => timeline.paintTimeline(t, total, clock),
              redraw: () => timeline.redraw(), forgetPictures: () => timeline.forgetPictures() },
});

// ---------------- Export dialog ----------------
// One Export button for everything a project can hand back: a draft's kept
// parts, a finished dub's files, an erased video. The dialog, its rows and
// the receipt each row gives are ui/src/exportDialog.mjs; this is only what
// is on screen right now, in the shape that file reads.
async function exportContext(only = null) {
  // The shape the Ratio button is on: every video row is saved in it
  // (ui/src/exportDialog.mjs puts it on the links and hands it to save).
  const ratio = ratioUi.current();
  // An erased video: the app writes the file itself. Its player has no Ratio
  // button, so the shape is the one its draft was left on; an erase opened
  // from Projects has no draft behind it and is saved as it is.
  if (document.body.dataset.screen === "erase" && eraseScreen.erasedJob()) {
    return { kind: "erase", ratio: (getDraft() || {}).ratio || "original", where: t("Saved in Downloads"), save: (what) => eraseScreen.exportErased(what) };
  }
  // Any other erase screen hands back only the draft it shows: an empty one
  // saved whatever draft was still held (Windows). An open project's
  // original, asked for by name (Save video), is the project's to give
  // whichever tab is up.
  const original = !!state.jobId && (only || []).includes("original");
  if (document.body.dataset.screen === "erase" && !eraseScreen.exportsDraft() && !original) return null;
  // A draft with a video on the timeline, before any dub. An audio draft
  // says so (`media`), and the dialog offers its sound alone.
  if (!state.jobId && draftSetup.canExport()) {
    return { kind: "draft", media: getDraft().media, ratio, where: t("Saved in Downloads"), save: (what) => draftSetup.saveDraft(what) };
  }
  const job = state.job;
  if (!job) return null;
  // A video with the user's own subtitles: that video in the look picked, and the file.
  if (job.kind === "captions") {
    const { preset, query } = subtitles.exportParams();
    return { kind: "captions", jobId: job.id, ratio, where: whereDownloadsGo(job),
             subtitled: { href: `/api/dub/result/${job.id}/subtitled?preset=${preset}${query}&download=1`,
                          name: `video-sub-${preset}.mp4` } };
  }
  // The subtitles are only offered when there are some (an older job may have
  // none). Asked with HEAD: whether the file exists is the whole question, and
  // fetching it to find out downloaded the subtitles nobody had asked for yet.
  const hasSrt = await fetch(`/api/dub/result/${job.id}/srt`, { method: "HEAD" })
    .then((r) => r.ok).catch(() => false);
  // The script goes out as Perso's spreadsheet whenever the job has one: a
  // dubbing made here has it when it has that subtitles file, and one made on
  // Perso keeps its lines there, where app/api/script.py reads them back.
  // A voice made from text has no original and no translation to set side by side.
  const hasScript = job.kind !== "voice" && (hasSrt || (job.dub_mode === "perso" && !!job.perso_project_seq));
  // The original's voice and background, each only while the job's folder
  // still has it (a dubbing made wholly on Perso has neither).
  const stems = await fetch(`/api/dub/result/${job.id}/stems`)
    .then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  // A video brought into an audio project: a cut still waiting goes out first,
  // then the app is asked, so the Dubbed video link carries the stamp of what
  // the timeline shows now. No answer leaves the audio project's own rows.
  let joined = null;
  if (joinPlayer.getJoin()) {
    await joinPlayer.saved();
    const d = await fetch(`/api/dub/jobs/${job.id}/join`)
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    joined = d && d.video ? d : null;
  }
  // The subtitled video downloads in the look chosen on the work screen: the
  // same subStyle the player edits (preset, position, size). Nothing to pick
  // here -- the dialog only hands files over (user, 2026-09-03). The remake
  // mark rides along for the same cache reason as the video row's.
  const target = job.language_code || "out";
  const doneVersion = donePlayer.getDoneVersion();
  const mark = doneVersion ? `&v=${doneVersion}` : "";
  const { preset: subPreset, query: posQ } = subtitles.exportParams();
  return {
    kind: "dub", voice: job.kind === "voice", jobId: job.id, target, mark, hasSrt, hasScript, stems, project: job.project, fromLink: !!job.from_link, ratio,
    // "audio" for an audio project, whose rows are its sounds and no video,
    // and the video brought into it, when there is one.
    media: job.media, joined,
    // The script's file name: the project as the screens show it, and both languages.
    title: shownName(job), source: job.source_lang,
    // The same URL the player is on, remake mark and all: without it a download
    // taken straight after a remake can be served the old video from cache.
    videoHref: donePlayer.doneVideoSrc(job, "dubbed"),
    subtitled: { href: `/api/dub/result/${job.id}/subtitled?preset=${subPreset}${posQ}&download=1${mark}`,
                 name: `${job.kind === "voice" ? "voice" : "dub"}_${target}-sub-${subPreset}.mp4` },
    // The day with the project: the dated folder the files go in, inside a
    // folder picked with Change as inside Downloads.
    where: whereDownloadsGo(job), day: job.day,
  };
}
const exportDialog = initExportDialog({
  $, getContext: exportContext, storage: localStorage, shell: window.persodubShell || null,
  notify: (notice) => notices.show(notice),
});
$("exportBtn").addEventListener("click", () => exportDialog.open());
// Why Export is dim, on its tip. Three places switch it on and off, so the tip
// follows the button itself rather than each of them. The Save video tab is
// never dim: with no video it is the way to bring one in (owner, 2026-10-24).
new MutationObserver(paintExportTip).observe($("exportBtn"), { attributes: true, attributeFilter: ["disabled"] });

// A button keeps the keyboard after the mouse presses it, and the timeline's
// keys -- Space to play, Delete, undo -- stand down while a button has it (a
// focused button answers Space itself). So after clicking a tab or Export,
// Space no longer played the video until something else was clicked
// (2026-09-30). A press with the mouse gives the keyboard back; a press from
// the keyboard (detail 0) leaves focus where it is, and so does a dialog:
// a window of its own too (the tour is no .modal-overlay, so a press on one
// of its items took the keyboard from it and Escape no longer shut it, 2026-11-30).
document.addEventListener("click", (e) => {
  if (!e.detail || !e.target.closest) return;
  const button = e.target.closest("button");
  if (button && document.activeElement === button && !button.closest('.modal-overlay, [aria-modal="true"]')) button.blur();
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("exportOverlay").classList.contains("open")) exportDialog.close();
});

// The one sentence that says what clicking a link above will do. In the desktop
// shell the file is saved silently into <Downloads>/<day>/<project>/ -- the
// folder desktop/src/downloadsIpc.js builds in its will-download handler, from the day and
// project this same job carries. A plain browser saves it wherever the browser
// is set to, which is the browser's business, not ours.
function whereDownloadsGo(job) {
  if (!window.persodubShell) return t("Saves to the Downloads folder");
  return job?.day && job?.project
    ? t("Saved in Downloads / {day} / {project}", { day: job.day, project: job.project })
    : t("Saved in Downloads");
}

// ---------------- the script table ----------------
// The editable grid of lines lives in ui/src/scriptTable.mjs, tested there.
// What it needs from this page: the pair of language names (shared with the
// timeline), whether the open job is a Perso dub, the timeline and playhead it
// redraws under itself, and the finished screen's player -- which it only ever
// asks to show the dub, play one line and fetch itself again after a remake.
const scriptTable = initScriptTableUi({
  $,
  scriptLangNames,
  isPersoJob: () => !!(state.job && state.job.dub_mode === "perso"),
  // Reached for when it is called, not now: the timeline is wired up further
  // down this file, and naming it here would read a const that does not exist
  // yet.
  renderTimeline: (lines, duration) => {
    timeline.renderTimeline(lines, duration);
    subtitles.subLinesChanged();   // new words: the subtitles' layout is measured again
    // And shown again: the subtitle style can land before the script, and the
    // overlay it drew then held the previous project's line (2026-09-25).
    subtitles.updateSubtitleNow();
  },
  paintPlayhead: donePlayer.paintPlayhead,
  getVideo: () => doneVideo,
  showVideoSource: donePlayer.showVideoSource,
  playRange,
  reloadVideo: donePlayer.reloadDoneVideo,
  openVoiceMaker: (id) => openVoicePage(id),
  // Every block greyed until the video is written again, as the one block that is dragged (ui/src/timeline.mjs).
  setVoiceSpeed: (speed) => { timeline.forgetPictures(); for (const b of $("timeline").querySelectorAll(".tl-voice")) b.classList.add("applying"); return moveVoiceLine(null, { speed }); },
  getJob: () => state.job,
  // ChatGPT stopped Translate again: the dubbing's own popup, whose
  // translator buttons translate those lines with the one picked.
  askTranslator: (notice, pick) =>
    runningScreen.showCreditModal(notice, { id: state.jobId, translator: "chatgpt" }, pick),
  // The project's translator is not downloaded: the dub start's dialog.
  needModels: (detail, retry) => {
    dubRestart = retry;
    models.refreshModels().then(() => models.showModelsDialog(detail));
  },
  // A line pressed: the video stops just inside its start (exactly on it, the
  // line before, which ends there, is the one lit: donePlayer isNowLine), the
  // clock, the row and the playhead follow, and the strip scrolls to it.
  onSeekLine: (start) => {
    cancelRange(doneVideo);
    doneVideo.currentTime = start + 0.001;
    donePlayer.paintPlayhead();
    timeline.revealTime(start);
  },
});

// ---------------- Subtitles on the player ----------------
// One object mirrors the job's subtitle_style.json: how the subtitles look
// (style, size, position), whether they go on at all, and any lines the user
// retimed on the timeline. The overlay, the timeline lane and the Export
// dialog all read and write it; saves are debounced PUTs.
// It lives in ui/src/subtitleOverlay.mjs, with the overlay and the work of the
// Captions tab's tools. What it needs from here: the finished screen's player
// and which of its two files is on, the left panel's tabs, and the timeline.
const subtitles = initSubtitleOverlay({
  $, state, doneVideo, leftTabs,
  // Reached for when called: the timeline is wired further down this file.
  timeline: {
    getLines: () => timeline.getLines(),
    redraw: () => timeline.redraw(),
    drawTimelineTrack: () => timeline.drawTimelineTrack(),
  },
  getDoneSource: donePlayer.getDoneSource,
  showVideoSource: donePlayer.showVideoSource,
  // A brought-in video's picture is on an element of its own.
  getPicture: () => (joinPlayer.getJoin() ? $("joinVideo") : doneVideo),
  // The Captions tab with no project open: the video comes in as the draft,
  // and the video with its subtitle file is opened as a finished project,
  // the way Projects opens a dub, on this tab.
  alone: {
    // Burning subtitles in needs a picture. The video comes in as the draft,
    // whose own check takes audio, so an audio file is turned away here first.
    importSource: (source) => {
      const bad = source.file ? videoProblem(source.file) : null;
      if (bad) { draftImport.say(bad, true); return Promise.resolve(); }
      return draftImport.importSource(source);
    },
    say: (text, isError) => draftImport.say(text, isError),
    // A project's own video, held again the way + Add language holds it; an
    // erased video, held the way its Dubbing button holds it.
    hold: async (from) => (await (from.erase ? eraseToDub(from.id) : dubAgainSource(from.id))).download_id,
    erased: () => { const v = eraseScreen.erasedVideo(); return v && { ...v, erase: true }; },
    lengthOf: (id) => fetchDownload(id).then((d) => d.duration_sec || 0, () => 0),
    // A draft opened from another result's video joins that result's card.
    upload: (downloadId, file) => importCaptions({ downloadId, file, projectId: state.draftProject }),
    // The video stays on screen for another subtitle file, and is no Draft card in this run: forgotten alone, a
    // choice still settling after the refusal kept it again (the first Next after a start, 2026-12-19).
    refused: (downloadId) => draftBecameJob(downloadId),
    goOn: (tab, btn) => goOnFrom(btn, state.jobId, tab),
    openJob: async (jid) => {
      draftBecameJob((getDraft() || {}).downloadId);
      projects.renderHistory().catch(() => {});
      await resumeJob(jid);
      leftTabs.show("captions");
    },
  },
});
// The erased video under the voice it was held from, on Voice maker's page, followed to the work screen as a video
// put on there is: the lines stay where they were (owner, 2026-12-12).
async function backToVoice(eraseJid) {
  const voiceJid = voiceOf(eraseJid);
  if (!voiceJid) throw new Error(t("Could not open the result."));
  await openVoicePage(voiceJid);
  await voiceScreen.putOn(eraseJid);
}
// The voice's video with the voice on it, and the script it lays on with it (app/voice_maker.py lay), made a
// burn-in project: the press's own words say it is opening, and why it could not.
async function burnVoiceScript(jid) {
  const btn = $("leftTabs").querySelector('[data-tab="captions"]');
  const words = [...btn.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
  if (btn.disabled) return;
  const label = words.textContent;
  btn.disabled = true;
  words.textContent = t("Opening…");
  try {
    // The burn-in project made since the voice last changed (its words, its voices, its video: /script/stamp, in
    // nanoseconds) is opened again, so a press makes a new one only for a changed voice (owner, 2026-12-17).
    const [stamp, list] = await Promise.all([`/api/dub/jobs/${jid}/script/stamp`, "/api/dub/jobs"].map((u) => fetch(u).then((r) => r.json())));
    const changed = Number(BigInt(stamp.stamp || 0) / 1000000n);
    const made = (list.jobs || []).find((j) => j.kind === "captions" && j.project_id === jid && new Date(j.created) > changed);
    let cjid = made && made.id;
    if (!cjid) {
      const [held, srt] = await Promise.all([continueFrom(jid), fetch(`/api/dub/result/${jid}/srt`).then((r) => {
        if (!r.ok) throw new Error(t("Could not open the result."));
        return r.text();
      })]);
      cjid = await importCaptions({ downloadId: held.download_id, file: new File([srt], `${held.title}.srt`), projectId: held.project_id });
      projects.renderHistory().catch(() => {});
    }
    await resumeJob(cjid);
    leftTabs.show("captions");
    words.textContent = label;
  } catch (e) {
    words.textContent = t("Could not open");
    // Why, under the button itself (static/css/app.css .left-tab[data-note]): a title is read only by a mouse held over it.
    btn.dataset.note = errorText(e);
    setTimeout(() => { words.textContent = label; delete btn.dataset.note; }, 4000);
  } finally {
    btn.disabled = false;
  }
}
// A video with the user's own subtitles, on its Dubbing tab: the same video
// held again (POST /api/dub/jobs/{id}/again) and opened as a new project to dub.
$("dubbingCaptionsBtn").addEventListener("click", async () => {
  $("dubbingCaptionsError").textContent = "";
  try {
    await continueTo(state.jobId, "dubbing");
  } catch (e) {
    $("dubbingCaptionsError").textContent = errorText(e);
  }
});
// Come to with no project open, the tab draws its own way in.
// The row is in the top bar and its bodies in the left panel: a tool pressed
// with that panel hidden opens it.
$("leftTabs").addEventListener("click", () => {
  subtitles.paintCaptions();
  paintKind();
});

// ---------------- Ratio and Preview ----------------
// The two buttons at the right of the player's foot (ui/src/ratio.mjs): the
// video inside a black canvas of another shape, and the video as a phone app
// would show it, that app's interface drawn over it. The subtitles keep following the picture, which only moves.
const ratioUi = initRatioUi({
  video: doneVideo, wrap: $("videoWrap"), canvas: $("ratioCanvas"), preview: $("ratioPreview"),
  ratioBtn: $("ratioBtn"), ratioMenu: $("ratioMenu"),
  previewBtn: $("previewBtn"), previewMenu: $("previewMenu"),
  getProject: () => {
    if (state.jobId) return { kind: "job", id: state.jobId, media: (openProject() || {}).media };
    const d = getDraft();
    return d ? { kind: "draft", id: d.downloadId, ratio: d.ratio, media: d.media } : null;
  },
  saveDraftRatio: setDraftRatio,
  onLayout: subtitles.syncVideoChrome,
});
onDraftChange(() => ratioUi.refresh());
// And whenever the player's own box changes without the window moving: layout G
// sizes the video pane off the row it is in, so opening the Dub Agent or
// dragging the divider moves the picture and the subtitles have to follow it.
//
// The WRAP is watched as well as the video, and it is the one that matters
// while a divider is dragged: a portrait clip is as tall as the pane allows,
// so widening the pane does not change the video's SIZE at all -- only where
// it sits inside a wider box. The video's own observer never fired, and the
// subtitle stayed at the old left edge, out on the dark beside the picture
// (user, 2026-09-09).
new ResizeObserver(subtitles.syncVideoChrome).observe(doneVideo);
new ResizeObserver(subtitles.syncVideoChrome).observe(doneVideo.parentElement);
// A brought-in video's picture takes its size when its file opens.
new ResizeObserver(subtitles.syncVideoChrome).observe($("joinVideo"));

// ---------------- Done: the timeline ----------------
// The strip under the script table -- the ruler, the three lanes over it, the
// subtitle lane and its trim handles, the fold, the playhead, and the finished
// screen's keyboard -- lives in ui/src/timeline.mjs, tested there. The four
// pane grips went with it: the timeline's own ceiling is read off what the
// other three leave, so the four sizes are one agreement and belong in one
// file. The zoom controls in its head and the subtitle lane's eye toggle are
// written by that file now; this page keeps only the empty #timeline box they
// are drawn into.
// What it needs from here: the pair of language names (shared with the table),
// the player and the clock it was last painted with, the subtitle style object
// the overlay on the picture shares with the lane, and the projects list's
// re-measure for the sidebar grip.
// On the Erase tab the same strip scrubs, plays and counts that tab's own
// video: every "the player" below asks which screen is up.
const onEraseTab = () => document.body.dataset.screen === "erase";
function paintErasePlayhead() {
  if (!onEraseTab()) return;
  const v = $("eraseVideo");
  timeline.paintTimeline(v.currentTime || 0, Number.isFinite(v.duration) ? v.duration : 0, clockLine(v));
}
function toggleErasePlay() {
  const v = $("eraseVideo");
  if (!v.getAttribute("src")) return;
  if (v.paused || v.ended) v.play().catch(() => {}); else v.pause();
}
const timeline = initTimelineUi({
  $,
  getVideo: () => (onEraseTab() ? $("eraseVideo") : doneVideo),
  getClock: () => (onEraseTab() ? clockLine($("eraseVideo")) : donePlayer.getDoneClock()),
  getPlayerClock: () => $(onEraseTab() ? "eraseTime" : "videoTime"),
  videos: () => [doneVideo, $("eraseVideo")],
  // The waveform: the sound the player is on, the original or the dub.
  // A Burn in project has no dub: its own sound. `media` is "audio" for an audio project.
  getMedia: () => (state.job ? { kind: state.job.kind === "captions" || donePlayer.getDoneSource() === "original" ? "job" : "dubbed",
                                 id: state.job.id, name: jobLabel(state.job), media: state.job.media } : null),
  getSubStyle: subtitles.getSubStyle,
  subCueOf: subtitles.subCueOf,
  saveSubStyle: subtitles.saveSubStyle,
  updateSubtitleNow: subtitles.updateSubtitleNow,
  isNowLine: donePlayer.isNowLine,
  showVideoSource: donePlayer.showVideoSource,
  playRange,
  cancelRange,
  paintPlayhead: () => (onEraseTab() ? paintErasePlayhead() : donePlayer.paintPlayhead()),
  toggleDonePlay: () => (onEraseTab() ? toggleErasePlay() : donePlayer.toggleDonePlay()),
  markClippedNames: projects.markClippedNames,
  ownSubtitles: () => !!state.job && state.job.id === state.jobId && state.job.kind === "captions",
  // A video brought into this audio project: its lanes, cuts and speed.
  getJoin: () => joinPlayer.getJoin(),
  changeJoinVideo: () => joinPlayer.change(),
  getMoveLine: () => (state.job && state.job.id === state.jobId && state.job.kind === "voice" ? moveVoiceLine : null),
});
// A voice's line dragged on the timeline, whole ({start}) or by its end ({seconds}): the app keeps its
// second or its length and lays the voice onto the video again (app/api/voice.py), then the lines and
// the video are read afresh. A refusal puts the block back.
async function moveVoiceLine(n, change) {
  const jid = state.jobId;
  const r = await fetch(`/api/voice/${jid}/${"speed" in change ? "speed" : `lines/${n}/${"start" in change ? "start" : "length"}`}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }).catch(() => null);
  if (jid !== state.jobId) return;
  if (r && r.ok) donePlayer.reloadDoneVideo();
  await scriptTable.renderScript(jid);
}
// The keyboard, the observer that re-measures the track and the window resize
// that puts the remembered pane sizes back -- everything that listens outside
// the strip, attached in one step the page asks for rather than at import.
timeline.attach();
leaveEraseTimeline = () => timeline.showErase(null);
fitWorkLayout = () => timeline.fitLayout();
// After the player row's own listeners, so the clock under the erase video
// ends up counting kept time the way the strip does.
for (const e of ["play", "playing", "pause", "ended", "emptied", "timeupdate", "loadedmetadata", "seeked"]) {
  $("eraseVideo").addEventListener(e, paintErasePlayhead);
}

// The assistant rewrites lines through its own tools; when it does, the panel
// says so and the table reloads itself. Waiting for the user to refresh made an
// edit that had already happened look like nothing had.
window.addEventListener("persodub:script-changed", () => {
  const jobId = scriptTable.getJobId();
  if (!jobId) return;
  // Redrawing the table while a cell is being typed in would throw the typing
  // away. The turn-end redraw catches it a moment later either way.
  if (document.activeElement?.classList?.contains("sc-dst")) return;
  scriptTable.renderScript(jobId);
});

// The assistant can also make the changed voices again. It does that in place:
// the lines it re-speaks go back into THIS job's video, so there is no new job
// to follow -- the screen fetches the script again and reloads the player.
// Fired when the assistant's turn is over, which is the first moment the
// rebuilt video file is certainly finished being written.
// The conversation's Download button started a model: the top bar and Settings
// follow it from here.
window.addEventListener("persodub:models-changed", () => { models.refreshModels().catch(() => {}); });
// So does coming back to the window: a model folder put back (or taken away)
// in the file window was read again only when Settings opened, and the "Needs …"
// line under a choice stayed after the model was back (Windows, 2026-10-10).
window.addEventListener("focus", () => { models.refreshModels().catch(() => {}); });
window.addEventListener("persodub:jobs-changed", () => {
  projects.renderHistory().catch(() => {});
  projects.renderQueueCard().catch(() => {});
});
window.addEventListener("persodub:voices-remade", async () => {
  const jobId = scriptTable.getJobId();
  if (!jobId) return;
  // How many lines were waiting for a new voice, counted off the table that is
  // on screen right now. The marks that are gone after the redraw are the ones
  // that were remade -- no second way of deciding which lines those are.
  const before = scriptTable.countStale();
  await scriptTable.refreshAfterVoices(jobId);
  const remade = before - scriptTable.countStale();
  if (remade < 1) return;
  scriptTable.setSaving(remade === 1 ? t("1 line remade") : t("{n} lines remade", { n: remade }));
  setTimeout(() => scriptTable.setSaving(""), 2000);
});

// Whatever changed the script somewhere else -- the agent's remake on Perso,
// another window -- is drawn here inside three seconds (ui/src/scriptWatch.mjs).
// Never while a line is being typed in, nor while the table's own work is
// under way: its status line, or the one under Apply changes, ends in "…"
// until that work is over.
const lookAtScript = scriptChecker({
  getJobId: () => scriptTable.getJobId(),
  getStamp: () => scriptTable.getStamp(),
  refresh: (jobId) => scriptTable.refreshAfterVoices(jobId),
  active: () => document.body.dataset.screen === "done"
    && !document.activeElement?.classList?.contains("sc-dst")
    && !$("scriptSaving").textContent.endsWith("…")
    && !$("applyStatus").textContent.endsWith("…"),
});
(async function watchScript() {
  await lookAtScript().catch(() => {});
  setTimeout(watchScript, LOOK_EVERY_MS);
})();

projects.renderHistory().catch(() => {});
import { initTour } from "./tour.mjs";
// The feature tour (ui/src/tour.mjs), once the first screen is up: once per
// computer, never over a dialog.
const tour = initTour({
  $, storage: localStorage,
  blocked: () => !!document.querySelector(".modal-overlay.open"),
});
openLastScreen();
tour.maybeOpenOnce();
