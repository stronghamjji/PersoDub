// Home's pages in Perso's workspace layout (owner, 2026-11-24): Home itself,
// Dubbing, Erase subtitles, Burn in subtitles and Download video, one panel
// each (#homePageHome, #homePageDub, #homePageErase, #homePageCap,
// #homePageSave) under the header's name (#homePageTitle), each with its item
// in the menu lit (#homeNavHome and the four after it).
//
// Home (owner, 2026-11-27) is where a job is started from: its cards
// (#homeCardDub, #homeCardErase, #homeCardCaptions, #homeCardSave) open the
// other pages; the dubbing card picks no model, which is done where the
// dubbing is set up (owner, 2026-12-23). It shows the last four
// projects (#screen-home.recent, #projectsTitle) until #projectsSeeAll.
//
// The Dubbing page holds the video put in (#homeVideoCard) until Next, which
// hands it on; the File and URL tabs (#homeTabFile, #homeTabUrl) pick the way
// in (#uploadZone or #homeUrlBox).
//
// Given onTool (the app, 2026-12-22), the four tools are not pages here: each
// opens where its work is done, and a video put in on Home goes straight on.
import { t } from "./i18n.mjs";
import { fmtLength } from "./format.mjs";
import { isLink, NOT_A_LINK } from "./linkField.mjs";
import { keyPress, press } from "./events.mjs";
import { NOT_SRT } from "./captionsTab.mjs";

const PANELS = { home: "homePageHome", dub: "homePageDub", erase: "homePageErase", cap: "homePageCap", save: "homePageSave", voice: "homePageVoice" };
const TITLES = { home: "Home", dub: "Dubbing", erase: "Erase subtitles", cap: "Burn in subtitles", save: "Download video", voice: "Text to Speech" };
const NAVS = { home: "homeNavHome", dub: "homeNavDub", erase: "homeNavErase", cap: "homeNavCaptions", save: "homeNavSave", voice: "homeNavVoice" };

/** The header's name for a page: its English key. */
export function pageTitle(name) { return TITLES[name]; }

/**
 * @param {object} deps
 * @param {(id: string) => any} deps.$
 * @param {(video: object) => void} deps.onNext   the held video ({file} or {link}, with name and seconds)
 * @param {(video: object) => void} [deps.onErase]  Erase subtitles' video ({file} or {link})
 * @param {(video: object, srt: File) => void} [deps.onCaptions]  Burn in's video and its .srt
 * @param {(url: string) => void} [deps.onSave]  Save video's link
 * @param {(url: string) => Promise<unknown>} [deps.probe]  reads a link (ui/src/dubApi.mjs probeSource): rejects, with
 *   the reason as its message, when the link gives no video
 * @param {((name: "dub"|"erase"|"cap"|"save") => void) | null} [deps.onTool]  opens a tool where its work is done,
 *   in place of its page here
 */
export function initHomePages({ $, onNext, onErase = () => {}, onCaptions = () => {}, onSave = () => {}, probe = async () => {},
                                onTool = null }) {
  let page = "home";
  let video = null;
  let tab = "file";

  function paint() {
    $("homeVideoCard").hidden = !video;
    $("uploadZone").hidden = !!video || tab !== "file";
    $("homeUrlBox").hidden = !!video || tab !== "url";
    $("homeTabFile").classList.toggle("on", tab === "file");
    $("homeTabUrl").classList.toggle("on", tab === "url");
    $("homeNextBtn").disabled = !video;
    if (video) {
      $("homeVideoName").textContent = video.name || "";
      $("homeVideoMeta").textContent = video.seconds ? fmtLength(video.seconds) : "";
    }
  }

  // The menu's one lit item: a page, by its name or its title (the work screen's kind is one of the titles).
  function light(name) {
    const lit = NAVS[name] ? name : Object.keys(TITLES).find((n) => TITLES[n] === name);
    for (const [n, id] of Object.entries(NAVS)) $(id).classList.toggle("on", n === lit);
  }
  function show(name) {
    if (onTool && name !== "home" && name !== "voice") { onTool(name); return; }
    page = name;
    for (const [n, id] of Object.entries(PANELS)) $(id).hidden = n !== name;
    light(name);
    $("homePageTitle").textContent = t(pageTitle(name));
    recent(name === "home");
  }
  // Home lists the last four projects; See all, or any other page, lists them all.
  function recent(on) {
    $("screen-home").classList.toggle("recent", on);
    $("projectsTitle").textContent = t(on ? "Recent projects" : "Projects");
  }
  $("projectsSeeAll").addEventListener("click", () => recent(false));
  // The Dubbing page with the free ("local") or the paid ("perso") model picked,
  // as its own two halves pick it (ui/src/newProject.mjs).
  function pickMode(mode) {
    const sel = $("dubModeSelect");
    if (sel.value !== mode) { sel.value = mode; sel.dispatchEvent(new Event("change")); }
  }
  function dubWith(mode, way = tab) {
    pickMode(mode);
    tab = way;
    show("dub");
    paint();
  }
  for (const [id, name] of [["homeCardDub", "dub"], ["homeCardErase", "erase"], ["homeCardCaptions", "cap"], ["homeCardSave", "save"]]) {
    $(id).addEventListener("click", () => show(name));
  }

  $("homeTabFile").addEventListener("click", () => { tab = "file"; paint(); });
  $("homeTabUrl").addEventListener("click", () => { tab = "url"; paint(); });
  $("homeVideoRemove").addEventListener("click", () => { video = null; paint(); });
  $("homeNextBtn").addEventListener("click", () => { if (video) onNext(video); });

  // Erase subtitles and Burn in subtitles: a file picked (or dropped) on the
  // page, else a link typed beside it; Burn in also wants its .srt.
  const files = { erase: null, cap: null, srt: null };
  const videoOf = (page, linkId) => (files[page] ? { file: files[page] }
    : isLink($(linkId).value) ? { link: $(linkId).value.trim() } : null);
  function paintPages() {
    $("homeEraseNext").disabled = !videoOf("erase", "homeEraseLink");
    $("homeCapNext").disabled = !(videoOf("cap", "homeCapLink") && files.srt);
    $("homeEraseFile").textContent = files.erase ? files.erase.name : "";
    $("homeCapFile").textContent = files.cap ? files.cap.name : "";
    $("homeCapSrtFile").textContent = files.srt ? files.srt.name : "";
  }
  function takeFile(slot, file) {
    if (!file) return;
    // Not an .srt: said in red, as the editor's own box says it, and not taken (2026-11-29).
    if (slot === "srt") {
      const bad = !/\.srt$/i.test(file.name || "");
      $("homeCapSrtError").textContent = bad ? t(NOT_SRT) : "";
      if (bad) return;
    }
    files[slot] = file;
    paintPages();
  }
  for (const [slot, zone, input] of [["erase", "homeEraseZone", "homeEraseInput"], ["cap", "homeCapZone", "homeCapInput"],
                                     ["srt", "homeCapSrtZone", "homeCapSrtInput"]]) {
    $(zone).addEventListener("click", (e) => { if (e.target !== $(input)) $(input).click(); });
    // Enter or Space on the box itself presses it, as on a button.
    $(zone).addEventListener("keydown", (e) => {
      if (e.target === $(zone) && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); keyPress($(zone)); $(zone).click(); }
    });
    $(zone).addEventListener("dragover", (e) => { e.preventDefault(); $(zone).classList.toggle("drag-over", true); });
    $(zone).addEventListener("dragleave", () => $(zone).classList.toggle("drag-over", false));
    $(zone).addEventListener("drop", (e) => {
      e.preventDefault();
      $(zone).classList.toggle("drag-over", false);
      takeFile(slot, (e.dataTransfer && e.dataTransfer.files || [])[0]);
    });
    // Emptied once read: picking the same file again fires no change otherwise.
    $(input).addEventListener("change", () => { const file = ($(input).files || [])[0]; $(input).value = ""; takeFile(slot, file); });
  }
  // The line under a link field (owner, 2026-11-25: a wrong link is told it
  // is wrong): what was typed is no link, or it is one that gives no video.
  const LINES = { homeEraseLink: "homeEraseLinkError", homeCapLink: "homeCapLinkError", homeSaveLink: "homeSaveLinkError" };
  const typed = (linkId) => ($(linkId).value || "").trim();
  function say(linkId, text, quiet = false) {
    $(LINES[linkId]).textContent = text;
    $(LINES[linkId]).classList.toggle("quiet", quiet);
  }
  function notLink(linkId) {
    const bad = !!typed(linkId) && !isLink(typed(linkId));
    if (bad) say(linkId, t(NOT_A_LINK));
    return bad;
  }
  for (const linkId of Object.keys(LINES)) {
    // Not while it is being typed: once the field is left, or its button pressed.
    $(linkId).addEventListener("input", () => { say(linkId, ""); paintPages(); });
    $(linkId).addEventListener("change", () => notLink(linkId));
  }
  // A link is read on its own page before the page is left: one that gives
  // no video went on to an empty screen and failed there (review, 2026-11-25).
  async function readLink(linkId, btnId, go) {
    const url = typed(linkId);
    $(btnId).disabled = true;
    say(linkId, t("Reading the link…"), true);
    let why = null;
    try { await probe(url); } catch (e) { why = e; }
    $(btnId).disabled = false;
    if (typed(linkId) !== url) return;   // typed over while it was read: that link is not this one
    // No internet is not the link's fault: the reason alone.
    if (why) say(linkId, why.reason === "network" ? why.message : t("The link is wrong. {why}", { why: why.message }));
    else { say(linkId, ""); go(url); }
  }
  $("homeEraseNext").addEventListener("click", () => {
    const v = videoOf("erase", "homeEraseLink");
    if (!v) return;
    const go = () => { onErase(v); files.erase = null; $("homeEraseLink").value = ""; paintPages(); };
    if (v.link) readLink("homeEraseLink", "homeEraseNext", go); else go();
  });
  $("homeCapNext").addEventListener("click", () => {
    const v = videoOf("cap", "homeCapLink");
    const srt = files.srt;
    if (!v || !srt) return;
    const go = () => { onCaptions(v, srt); files.cap = files.srt = null; $("homeCapLink").value = ""; paintPages(); };
    if (v.link) readLink("homeCapLink", "homeCapNext", go); else go();
  });
  $("homeSaveGo").addEventListener("click", () => {
    if (!typed("homeSaveLink") || notLink("homeSaveLink")) return;
    readLink("homeSaveLink", "homeSaveGo", (url) => { onSave(url); $("homeSaveLink").value = ""; });
  });
  $("homeSaveLink").addEventListener("keydown", (e) => { if (e.key === "Enter") { keyPress($("homeSaveGo")); $("homeSaveGo").click(); } });
  // Pasted, it starts, as its line says and the Dubbing page's field does
  // (2026-11-29); typed, it waits for Save or Enter.
  $("homeSaveLink").addEventListener("input", (e) => {
    // The paste is the user's start: charted under its own name, as Save's click() by code is not.
    if (e && e.inputType === "insertFromPaste" && isLink(typed("homeSaveLink"))) { press("home_save_paste"); $("homeSaveGo").click(); }
  });

  show("home");
  paint();
  paintPages();
  return {
    show,
    light,
    current: () => page,
    dubWith,
    /** Hold a video on the Dubbing page until Next; one put in on Home goes there, on the free model.
        With the tools opened elsewhere (onTool) nothing waits: it goes on at once, on the free model. */
    hold(v) {
      if (onTool) { pickMode("local"); onNext(v); return; }
      video = v;
      if (page === "home") dubWith("local"); else paint();
    },
    held: () => video,
    clear() { video = null; paint(); },
  };
}
