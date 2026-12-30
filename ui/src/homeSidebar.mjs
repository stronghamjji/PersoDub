// The Home screen's left sidebar and header, in Perso's workspace layout
// (owner, 2026-11-24).
//
// Owns the sidebar's buttons (#sideFold, #homeBrand, #homePerso, Home #homeNavHome, the four pages #homeNavDub,
// #homeNavErase, #homeNavCaptions, #homeNavSave, Bangul #homeNavAgent,
// #homeTour, #homeHelp, #homeFeedback, #homeNavSettings,
// #homeWhatsNew/#homeWhatsNewTitle), the header's #homeAgentBtn and sun and
// moon (#themeLight, #themeDark), and the agent's example chips
// (#homeAgentChips [data-prompt]). Every one of them opens something the page
// already has; this file only decides which.
//
// The Dub Agent column is hidden on Home until something here opens it: the
// stylesheet hides .agent while body[data-screen="home"] lacks the
// "home-agent" class, and showHome() takes that class off again.
import { t, currentLanguage, LANGUAGE_NAMES, LANGUAGE_SHORT } from "./i18n.mjs";

/** True while the Dub Agent column is held back on the Home screen. */
export function homeAgentHidden(body) {
  return body.dataset.screen === "home" && !body.classList.contains("home-agent");
}

/**
 * Show the Dub Agent column (on Home too) and, given a sentence, put it in the
 * input without sending it.
 */
export function openHomeAgent($, body, text) {
  body.classList.add("home-agent");
  if (!body.classList.contains("agent-open")) $("assistantFold").click();
  const input = $("assistantInput");
  if (text) {
    input.value = text;
    // The strip sizes the box and lights its send button off this event.
    input.dispatchEvent(new Event("input"));
  }
  input.focus();
}

/** "What's new in 0.7.1"; a build with no real version number says less. */
export function whatsNewTitle(version) {
  return version && version !== "0.0.0" ? t("What’s new in {version}", { version }) : t("What’s new");
}

/**
 * @param {object} deps
 * @param {(id: string) => any} deps.$
 * @param {object} deps.body            document.body
 * @param {string} deps.repoUrl         the project's GitHub page
 * @param {() => string} deps.persoUrl  Perso's price page, UTM-tagged once the settings have loaded
 * @param {(url: string) => void} deps.openUrl   opens in the system browser
 * @param {(name: "home"|"dub"|"erase"|"cap"|"save") => void} deps.showHomePage  a page of Home (ui/src/homePages.mjs, which lights its item)
 * @param {() => void} deps.onTour        the feature tour
 * @param {(name: "light"|"dark") => void} deps.onTheme
 * @param {"light"|"dark"} [deps.theme]   the one on now
 * @param {() => void} deps.onSettings
 * @param {() => void} deps.onHelp        Help: Bangul's Help window (ui/src/helpSheet.mjs)
 * @param {() => Promise<{version?: string}>} deps.loadWhatsNew
 * @param {(() => void) | null} [deps.onFeedback]  Send feedback's inquiry form; null when the build has no address
 * @param {() => string} [deps.language]  the language on now
 * @param {(code: string) => void} deps.onLanguage  another one picked in the header
 */
export function initHomeSidebar({ $, body, repoUrl, persoUrl, openUrl, showHomePage, onTour, onTheme,
                                  theme = "light", onSettings, onHelp, loadWhatsNew,
                                  onFeedback = null, language = currentLanguage, onLanguage }) {
  const on = (id, fn) => $(id).addEventListener("click", fn);
  // Beside a job the menu is an icon rail; this opens and folds it (owner, 2026-11-26).
  const setOpen = (open) => {
    body.classList.toggle("side-open", open);
    $("sideFold").setAttribute("aria-expanded", String(open));
  };
  on("sideFold", () => { setOpen(!body.classList.contains("side-open")); drawer = floats(); });
  // Lying over the job (the stylesheet's --side-floats), it is a drawer: a press beside it, a row chosen in it or
  // Escape folds it, and the keys go back to its fold button. Ahead of the rows' own handlers, which may change the
  // screen, and with it whether the menu floats (the review, 2026-12-31).
  const floats = () => body.classList.contains("side-open")
    && globalThis.getComputedStyle?.($("sideFold")).getPropertyValue("--side-floats").trim() === "1";
  const fold = () => { setOpen(false); $("sideFold").focus(); };
  // Opened to push the job aside, it folds the moment it would lie over it instead (a job opened from Home, the agent
  // opened, the window narrowed): the drawer and its veil come from a press on the fold button alone (Windows, 2026-12-31).
  let drawer = false;
  const settle = () => { if (floats() && !drawer) setOpen(false); drawer = floats(); };
  if (globalThis.MutationObserver) new MutationObserver(settle).observe(body, { attributes: true, attributeFilter: ["class", "data-screen"] });
  globalThis.addEventListener?.("resize", settle);
  on("sideScrim", fold);
  for (const id of ["homeBrand", "homeNavHome", "homeNavDub", "homeNavVoice", "homeNavErase", "homeNavCaptions", "homeNavSave",
    "homeNavAgent", "homeTour", "homeHelp", "homeFeedback", "homeNavSettings", "homeWhatsNew", "homePerso"]) {
    on(id, () => { if (floats()) setOpen(false); });
  }
  globalThis.document?.addEventListener("keydown", (e) => { if (e.key === "Escape" && floats()) fold(); });
  const pages = { homeNavHome: "home", homeNavDub: "dub", homeNavErase: "erase", homeNavCaptions: "cap", homeNavSave: "save", homeNavVoice: "voice" };
  for (const id in pages) on(id, () => showHomePage(pages[id]));
  const markTheme = (name) => {
    $("themeLight").classList.toggle("on", name !== "dark");
    $("themeDark").classList.toggle("on", name === "dark");
  };
  markTheme(theme);
  for (const name of ["light", "dark"]) {
    on(name === "dark" ? "themeDark" : "themeLight", () => { markTheme(name); onTheme(name); });
  }
  // A press opens the agent and the next one closes it (owner, 2026-11-26).
  const toggleAgent = () => (body.classList.contains("agent-open") && !homeAgentHidden(body)
    ? $("assistantFold").click() : openHomeAgent($, body, ""));
  on("homeNavAgent", toggleAgent);
  on("homeAgentBtn", toggleAgent);
  on("homeTour", onTour);
  // The language button opens its menu; a press anywhere else or Escape closes it.
  const menu = $("homeLangMenu");
  $("homeLangCode").textContent = LANGUAGE_SHORT[language()] || language().toUpperCase();
  menu.innerHTML = Object.entries(LANGUAGE_NAMES)
    .map(([code, name]) => `<button type="button" role="menuitemradio" id="homeLang-${code}" data-lang="${code}">${name}</button>`).join("");
  // The screen's language is marked in it, as the ratio menu marks its ratio.
  const openMenu = (open) => {
    menu.hidden = !open; $("homeLangBtn").setAttribute("aria-expanded", String(open));
    for (const b of menu.children || []) { const on = b.dataset.lang === language(); b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); }
  };
  openMenu(false);
  on("homeLangBtn", (e) => { e.stopPropagation(); openMenu(menu.hidden); });
  menu.addEventListener("click", (e) => {
    const lang = e.target.closest("[data-lang]")?.dataset.lang;
    if (!lang) return;
    openMenu(false);
    if (lang !== language()) onLanguage(lang);
  });
  globalThis.document?.addEventListener("click", () => openMenu(false));
  globalThis.document?.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) openMenu(false); });

  on("homeBrand", () => openUrl(repoUrl));
  // Send feedback is an inquiry form, so a person without a GitHub
  // account can write too (owner, 2026-11-03); a build with no address to
  // send it to opens the issues page instead.
  on("homeFeedback", onFeedback || (() => openUrl(`${repoUrl}/issues`)));
  on("homePerso", () => openUrl(persoUrl()));
  on("homeNavSettings", () => onSettings());
  on("homeHelp", onHelp);
  // The update module listens for this event and opens its window: the
  // running version's list, or the update on offer (ui/src/updateWindow.mjs,
  // which also marks this card while one downloads or waits).
  on("homeWhatsNew", () => window.dispatchEvent(new CustomEvent("persodub:open-update")));

  // A chip opens the agent with its sentence in the box; a press beside the
  // chips opens it as it is. The sentence goes in in the page's language: its
  // key is the chip's own words.
  on("homeAgentChips", (e) => {
    const chip = e.target.closest("[data-prompt]");
    openHomeAgent($, body, chip ? t(chip.dataset.prompt) : "");
  });

  // Not over an update's "ready" title, should that have come in first.
  loadWhatsNew()
    .then((info) => {
      if (!$("homeWhatsNew").classList.contains("ready")) $("homeWhatsNewTitle").textContent = whatsNewTitle(info && info.version);
    })
    .catch(() => { /* the card keeps its plain title */ });
}
