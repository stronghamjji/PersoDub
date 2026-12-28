import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { envWithKit } from "./kitEnv.js";

// The shell's own words (its dialogs, the bundled screens) in the user's
// language. The English sentence in the code IS the key, as on the page
// (ui/src/i18n.mjs) and in the engine (app/i18n.py): t("Restart to update")
// looks it up in desktop/i18n/desktop.<code>.json and answers the English
// itself when there is no entry.
//
// Which language: kit.env's PERSODUB_LANG ("auto", "en" or "ko", written by
// Settings > About), and for "auto" the computer's own, from app.getLocale().
// The computer's is also what the shell hands on -- to the backend as
// PERSODUB_LOCALE and to the page as persodubShell.locale -- so all three read
// "auto" the same way.

// The five the app shows; four more tables are kept beside them:
// Japanese, Chinese (Traditional), French and German. ui/src/i18n.mjs and
// app/i18n.py list the same.
export const LANGUAGES = ["en", "ko", "pt", "es", "es-MX"];
export const LANG_KEY = "PERSODUB_LANG";

const TABLE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "i18n");
const tables = {};
let language = "en";
let systemLanguage = "en";

// The first of the computer's languages (a tag, a list of tags, or a
// browser's Accept-Language line) that the app speaks; English when none is.
// Spanish as Spain's (es, es-ES) or Latin America's (every other es-*, said as
// Mexico's). The app shows these five (owner, 2026-11-27); the tables
// of four more (ja, zh-Hant, fr, de) are kept beside the others.
export function localeLanguage(tags) {
  const list = Array.isArray(tags) ? tags : String(tags || "").split(",");
  for (const raw of list) {
    const tag = String(raw || "").split(";")[0].trim().toLowerCase().replace(/_/g, "-");
    const [base, ...rest] = tag.split("-");
    if (base === "es") {
      return !rest.length || rest[0] === "es" ? "es" : "es-MX";
    } else if (["en", "ko", "pt"].includes(base)) {
      return base;
    }
  }
  return "en";
}

/** What a PERSODUB_LANG setting means on a computer whose own language is `system`. */
export function resolveLanguage(setting, system) {
  const s = String(setting || "").trim().toLowerCase();
  return LANGUAGES.find((code) => code.toLowerCase() === s) || system;
}

/** Read desktop/i18n/desktop.<code>.json. A table that will not read leaves
 * that language on English rather than failing what was about to be said. */
export function loadTable(code, dir = TABLE_DIR) {
  try {
    tables[code] = JSON.parse(readFileSync(join(dir, `desktop.${code}.json`), "utf8"));
  } catch {
    tables[code] ??= {};
  }
  return tables[code];
}

export function setLanguage(code) {
  language = LANGUAGES.includes(code) ? code : "en";
  if (language !== "en" && !tables[language]) loadTable(language);
}

export function currentLanguage() {
  return language;
}

/** The computer's own language, as the backend and the page are told it. */
export function systemLocale() {
  return systemLanguage;
}

/**
 * Decide the language. At launch (main.js), before any kit is known, with the
 * system locale alone; again once the boot has found the kit (bootFlow.js),
 * whose kit.env may name one; and again on every page load (windowFactory.js),
 * so a change in Settings, which starts the page again, reaches the shell's
 * words at once.
 */
export function useLanguage({ osLocale, kitDir } = {}) {
  if (osLocale !== undefined) systemLanguage = localeLanguage(osLocale);
  setLanguage(resolveLanguage(envWithKit(kitDir)[LANG_KEY], systemLanguage));
  return language;
}

/** The sentence `key` in the current language, `{name}` filled from `vars`. */
// The product's name in every sentence that says {app}: set once at launch
// (main.js, src/edition.js PRODUCT), "PersoDub" until then.
let appName = "PersoDub";
export function setAppName(name) { appName = name || "PersoDub"; }

export function t(key, vars) {
  const table = tables[language];
  const text0 = table && Object.hasOwn(table, key) ? table[key] : key;
  const text = text0.replace(/\{app\}/g, appName);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name) => (Object.hasOwn(vars, name) ? String(vars[name]) : m));
}
