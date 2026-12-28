// The markup's own words that cannot carry data-i18n, written in the page's
// language here instead. ui/src/indexHtml.test.mjs pins these elements to the
// character -- a tab's word right after its icon, a dialog's exact lines, a
// button's whole tag -- so an added attribute or a <span> round the word
// would break the contract it checks. Every other word of the markup is
// marked data-i18n and changes with applyTranslations (ui/src/i18n.mjs).
//
// The page paints these once its language is known (ui/src/app.mjs) and again
// when Settings changes it (ui/src/settingsDialog.mjs). Nothing else writes
// into these elements.
import { t } from "./i18n.mjs";

// Which element, and what it says. The element's last run of text is the one
// rewritten, so an icon in front of the word stays where it is.
const words = () => [
  ["#homeHelp", t("Help")],
  ['#leftTabs [data-tab="dubbing"]', t("Dubbing")],
  ['#leftTabs [data-tab="captions"]', t("Burn in subtitles")],
  ['#leftTabs [data-tab="erase"]', t("Erase")],
  ['#leftTabs [data-tab="save"]', t("Save video")],
  // Home and New project move between the tab row and the top bar.
  ["#homeBtn span", t("Home")],
  ["#newProjectBtn span", t("New project")],
  ["#retranslateBtn", t("Retranslate unfit lines")],
  ["#remakeVoicesBtn", t("Apply changes")],
  ["#allAtOnceBtn", t("All at once")],
  ["#runPane .vtab:nth-child(1)", t("Original")],
  ["#runPane .vtab:nth-child(2)", t("Dubbed")],
  ['#eraseTabs [data-erase="erased"]', t("Erased")],
  ["#runTimeline .tl-wait", t("The timeline appears when dubbing is done")],
  ["#projectClose", t("Cancel")],
  ["#exportCloseBtn", t("Cancel")],
  ["#exportGoBtn", t("Download")],
  ["#newProjClose", t("Cancel")],
  ["#mediaReplaceOverlay h2", t("Replace this video?")],
  ["#mediaReplaceOverlay .modal-body p", t("Cuts are reset.")],
  // Help's links to the public guide and FAQ.
  ["#helpGuide", t("User guide")],
  ["#helpFaq", t("FAQ")],
];

// The run pane's Dubbed tab is off until there is a dubbing to show.
const titles = () => [
  ["#runPane .vtab:nth-child(2)", t("After dubbing")],
];

// The last piece of text directly inside `el` that is more than white space.
function lastWords(el) {
  return [...el.childNodes].reverse().find((n) => n.nodeType === 3 && n.textContent.trim());
}

/** Write each element's words (and the one title) in the current language. */
export function paintMarkupWords(doc = document) {
  for (const [selector, text] of words()) {
    for (const el of doc.querySelectorAll(selector)) {
      const node = lastWords(el);
      // The white space before the word is the markup's indent; it stays.
      if (node) node.textContent = node.textContent.replace(/\S[^]*$/, () => text);
    }
  }
  for (const [selector, text] of titles()) {
    for (const el of doc.querySelectorAll(selector)) el.title = text;
  }
}
