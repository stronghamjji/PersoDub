// The New project dialog: what opens the moment a video or a link is ready,
// and the only place a job can be started from. Everything the first screen
// stopped asking for lives in here -- the thumbnail and its trim bar, the two
// language dropdowns, Advanced options, and the Start button.
//
// What is NOT here: the two ways IN (the upload zone's drag-and-drop and the
// link field) stay on the home screen with the rest of index.html and call
// openNewProject(); startDubbing stays there too, because it drives the
// running screen and the top bar -- this file only hands it the form through
// readOptions() and wires it to the Start button. The repaint passes that
// reach across sections (the hints under the dropdowns, the cloud-mode
// greying, the key-gated greying) are passed in rather than moved, and so is
// playRange/cancelRange, which the finished screen plays its lines with. The
// trim bar itself moved out to ui/src/trimBar.mjs, because the Erase subtitles
// screen draws the same one.
//
// Everything this file touches is #projectOverlay and its children.
import { LANGUAGES, fetchLanguages, startDownload, fetchDownload,
         downloadVideoUrl, uploadDownload, saveDownloadClip } from "./dubApi.mjs";
import { fmtLength } from "./format.mjs";
import { record } from "./events.mjs";
import { linkFetchedProps } from "./dubTrack.mjs";
import { initTrimBar } from "./trimBar.mjs";
import { downloadsLabel, errorText } from "./format.mjs";
import { DEFAULT_MODEL, defaultLanguages, defaultModelFor, languagesFor, modelCaption, modelHint, modelInfo,
         modelsIn, planDefault } from "./persoModels.mjs";
import { readRemembered, rememberChoice, forgetChoice, choicesToPutBack } from "./rememberedChoices.mjs";
import { voiceFor, qwenOffer } from "./voiceForLanguage.mjs";
import { stateWord } from "./stagePicker.mjs";
import { gb, stageNeeds } from "./modelsUi.mjs";
import { basicChoices, startPreset } from "./presetChoice.mjs";
import { lucide } from "./icons.mjs";
import { placeList, listKeys, arrowsOpen, typeToFind } from "./pickList.mjs";
import { languageName, t } from "./i18n.mjs";
import { fileKind } from "./mediaKind.mjs";
import { quickLanguages, toggleTarget } from "./langChips.mjs";

// The flags are the app's one deliberate use of emoji, beside the two
// languages on the script's head (flagOf). The language lists are names only.
// One flag per language the app can dub into, keyed by the language's id
// (a region tag such as en-GB where Perso tells variants apart, else the
// code). A language spoken in many countries gets the country it is most
// associated with (Arabic: Saudi Arabia, Swahili: Kenya, the Indian
// languages: India); Welsh gets the Union Jack -- the Welsh flag is a tag
// sequence that Windows draws as a bare black flag, unlike the two-letter
// codes it draws for every other flag here (its emoji font has none), which
// is how the original ten already looked there.
// The local list says plainly "Portuguese" and "Spanish": those keep the
// flags they always had. Perso's default regions for the same codes are
// Brazil and Mexico, which is what the Perso list shows.
const LOCAL_FLAGS = { pt: "🇵🇹", es: "🇪🇸" };
const LANG_FLAGS = {
  "af": "🇿🇦", "ar": "🇸🇦", "as": "🇮🇳", "az": "🇦🇿", "be": "🇧🇾", "bg": "🇧🇬", "bn": "🇧🇩", "bs": "🇧🇦",
  "ca": "🇪🇸", "ceb": "🇵🇭", "cs": "🇨🇿", "cy": "🇬🇧", "da": "🇩🇰", "de": "🇩🇪", "el": "🇬🇷", "en": "🇺🇸",
  "en-GB": "🇬🇧", "es": "🇲🇽", "es-ES": "🇪🇸", "et": "🇪🇪", "fa": "🇮🇷", "fi": "🇫🇮", "fil": "🇵🇭", "fr": "🇫🇷",
  "ga": "🇮🇪", "gl": "🇪🇸", "gu": "🇮🇳", "ha": "🇳🇬", "he": "🇮🇱", "hi": "🇮🇳", "hr": "🇭🇷", "hu": "🇭🇺",
  "hy": "🇦🇲", "id": "🇮🇩", "is": "🇮🇸", "it": "🇮🇹", "ja": "🇯🇵", "jv": "🇮🇩", "ka": "🇬🇪", "kk": "🇰🇿",
  "kn": "🇮🇳", "ko": "🇰🇷", "ky": "🇰🇬", "lb": "🇱🇺", "ln": "🇨🇩", "lt": "🇱🇹", "lv": "🇱🇻", "mk": "🇲🇰",
  "ml": "🇮🇳", "mr": "🇮🇳", "ms": "🇲🇾", "ne": "🇳🇵", "nl": "🇳🇱", "no": "🇳🇴", "ny": "🇲🇼", "pa": "🇮🇳",
  "pl": "🇵🇱", "ps": "🇦🇫", "pt": "🇧🇷", "pt-PT": "🇵🇹", "ro": "🇷🇴", "ru": "🇷🇺", "sd": "🇵🇰", "sk": "🇸🇰",
  "sl": "🇸🇮", "so": "🇸🇴", "sr": "🇷🇸", "sv": "🇸🇪", "sw": "🇰🇪", "ta": "🇮🇳", "te": "🇮🇳", "th": "🇹🇭",
  "tr": "🇹🇷", "uk": "🇺🇦", "ur": "🇵🇰", "vi": "🇻🇳", "zh": "🇨🇳",
  // The languages only Perso's Nightingale model has (its list, 2026-10-02).
  // Tibetan, Uyghur, Cantonese and Chinese (Taiwan) carry no flag on purpose:
  // any one country's flag on them is a statement to someone (user, 2026-10-03).
  "ak": "🇬🇭", "am": "🇪🇹", "ar-EG": "🇪🇬", "dgo": "🇮🇳", "en-AU": "🇦🇺", "en-CA": "🇨🇦", "es-AR": "🇦🇷",
  "es-CL": "🇨🇱", "eu": "🇪🇸", "fr-CA": "🇨🇦", "ki": "🇰🇪", "lg": "🇺🇬", "mn": "🇲🇳", "my": "🇲🇲", "nso": "🇿🇦",
  "rn": "🇧🇮", "rw": "🇷🇼", "sq": "🇦🇱", "ss": "🇸🇿", "st": "🇱🇸", "su": "🇮🇩", "tg": "🇹🇯", "tn": "🇧🇼",
  "ts": "🇿🇦", "uz": "🇺🇿", "ve": "🇿🇦", "war": "🇵🇭", "wo": "🇸🇳", "yo": "🇳🇬", "zu": "🇿🇦",
  // In Perso's list by 2026-10-19: Asturian and Occitan under the country
  // they are spoken in, as Basque is.
  "ast": "🇪🇸", "mi": "🇳🇿", "mt": "🇲🇹", "oc": "🇫🇷", "or": "🇮🇳",
};
/** One language's flag by its code ("" where none is drawn); `local` for the local list's pt and es. */
export const flagOf = (code, local) => (local && LOCAL_FLAGS[code]) || LANG_FLAGS[code] || "";

// The voices of a language the server has not listed yet: the ten are every local model's.
const LOCAL_VOICES = ["qwen3", "moss", "omnivoice"];

// How often the dialog asks how far along a link's download is. A second is
// what the progress row is worth: the percent moves in visible steps and the
// question costs one small answer.
const DOWNLOAD_POLL_MS = 1000;

/** The dialog's bottom line: how long the video is and, once the handles
    have cut into it, how much of it is kept. Nothing for an unknown length. */
export function lengthLine(seconds, trim) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const length = fmtLength(seconds);
  if (!trim || trim.start == null || trim.end == null) return t("Duration: {length}", { length });
  return t("Duration: {length} · {kept} kept", { length, kept: fmtLength(trim.end - trim.start) });
}

/**
 * Wire the New project dialog to a page.
 *
 * @param {object} deps
 * @param {(id: string) => any} deps.$   the page's getElementById helper
 * @param {object} deps.state            the page's shared state object; this file
 *        reads and writes state.newProject and nothing else on it
 * @param {() => void} deps.onStart      what the Start button does (startDubbing)
 * @param {() => void} deps.applyEngineAvailability  re-grey the key-gated options
 * @param {() => void} deps.updateEngineHints  repaint the hint under each dropdown
 * @param {() => void} deps.paintDubMode  grey the per-stage dropdowns in cloud mode
 * @param {(video, start, end) => Promise} deps.playRange  play only [start, end]
 * @param {(video) => void} deps.cancelRange  forget a range never played out
 * @param {() => number} deps.labelPx    how much room a clock label needs on a
 *        ruler -- the timeline's own TL_LABEL_PX, read late because the page
 *        declares it further down than this dialog is wired up
 * @param {() => void} deps.onClosed     forget the source the dialog was holding:
 *        the home screen's error line, the file input and the link field
 * @param {() => void} deps.onPickFile   open the file picker (Replace)
 * @param {(path: string) => void} [deps.reveal]  show a saved file in the
 *        computer's own file window, or null outside the desktop app
 * @param {() => Promise<string>} [deps.pickedFolder]  the folder the Download
 *        dialog's Change picked, "" for Downloads, so the saved line names it
 * @param {(source: {downloadId, title, duration_sec, trim}) => void} deps.onErase
 *        hand the held video to the subtitle-erasing screen
 * @param {Storage} [deps.storage]  the browser's localStorage, where the last
 *        project's choices are kept for the next (ui/src/rememberedChoices.mjs)
 * @param {() => object|null} [deps.persoSpace]  the Perso workspace as last
 *        read (ui/src/dubApi.mjs fetchPersoSpace), null while it is not known
 * @returns the operations the rest of the page calls.
 */
export function initNewProjectUi({ $, state, onStart, applyEngineAvailability,
                                   updateEngineHints, paintDubMode,
                                   playRange, cancelRange, labelPx,
                                   onClosed, onPickFile, onErase, reveal = null, storage = null,
                                   pickedFolder = async () => "",
                                   persoSpace = () => null, modelRow = () => null,
                                   getVoiceModel = () => {}, cancelVoiceModel = () => {},
                                   askChatgptSignIn = () => {} }) {
  // Populated from dubApi.LANGUAGES (the model's own supported-language table).
  // sourceLangSelect's default is the literal "Auto-detect" <option> written into
  // its markup -- defCode null never matches a real LANGUAGES code, so no
  // appended option overwrites that selection with a specific language.
  // targetLangSelect defaults to English: the app's own use is Korean source
  // material dubbed outward, until a target is chosen: that one is remembered
  // (startOnDefaults).
  function fillLanguageSelects() {
    for (const [selId, defCode] of [["sourceLangSelect", null], ["targetLangSelect", "en"]]) {
      const sel = $(selId);
      if (!sel) continue;
      for (const l of LANGUAGES) {
        const o = document.createElement("option");
        o.value = l.code;
        o.textContent = languageName(l.code, l.name);
        if (l.code === defCode) o.selected = true;
        sel.appendChild(o);
      }
    }
  }
  fillLanguageSelects();

  // The target list follows the dubbing path: when the cloud dubs, the
  // languages the chosen Perso voice model has (of Perso's 111 on 2026-10-02,
  // with regional variants such as English (UK)); the model's ten when this
  // local voice models speak when this computer does: MOSS-TTS-Nano's
  // nineteen and OmniVoice's 646 in one list. Until GET /api/languages
  // answers, both paths show the ten. The source dropdown stays as it is:
  // "Auto-detect" covers the cloud, and the ten are what Whisper is asked for.
  const asEntries = (xs) => xs.map((l) => ({ id: l.id || l.code, code: l.code, name: l.name, tag: l.tag || null,
                                             // Perso's entries: the voice models the language has.
                                             ...(l.models ? { models: l.models } : {}),
                                             // Local ones: the local voice models that speak it.
                                             ...(l.voices ? { voices: l.voices } : {}),
                                             // ...and the translators that cannot translate into it.
                                             ...(l.no_translators ? { no_translators: l.no_translators } : {}) }));
  // One local list for the three voice models: a language OmniVoice shares
  // with the others gains it as a voice, and the rest of its 646 follow as
  // OmniVoice's alone.
  function withOmniVoice(local, omni) {
    const shared = new Set(local.map((l) => l.id));
    const spoken = new Set(omni.map((l) => l.id));
    const also = (l) => (spoken.has(l.id) && l.voices && !l.voices.includes("omnivoice")
      ? { ...l, voices: [...l.voices, "omnivoice"] } : l);
    return [...local.map(also), ...omni.filter((l) => !shared.has(l.id)).map((l) => ({ ...l, voices: ["omnivoice"] }))];
  }
  let languageLists = { local: asEntries(LANGUAGES), perso: asEntries(LANGUAGES) };
  let persoModel = DEFAULT_MODEL;
  // Whether the model is one the person chose (or a choice put back). Until
  // then it is the target language's own default, Linnet 4 Lite, Linnet 4 or
  // Oriole (ui/src/persoModels.mjs defaultModelFor), and the target list
  // offers every language any of the three has.
  let modelChosen = false;
  // A Free plan workspace (Perso refuses it Lite): its default model is
  // Linnet 4, so the row, its badge and the price follow the plan. Not read
  // yet is any other plan; the page repaints when it comes (ui/src/app.mjs).
  const freePlan = () => String((persoSpace() || {}).tier || "").toLowerCase() === "free";
  // A remembered target the list on screen does not have yet: a Perso one
  // while GET /api/languages has not answered, or while this computer dubs.
  // Picked as soon as a list has it; forgotten once the person picks another.
  let wantedTarget = null;
  // The others picked with it: a kept draft's several languages (checklist B21, 2026-12-01).
  let wantedOthers = [];
  // The languages picked (owner, 2026-11-24): one dubbing for each. The first
  // is #targetLangSelect's value, so what reads one language reads that.
  let targets = ["en"];
  function currentLanguages() {
    const mode = $("dubModeSelect") ? $("dubModeSelect").value : "local";
    if (mode !== "perso") return languageLists.local;
    return modelChosen ? languagesFor(languageLists.perso, persoModel) : defaultLanguages(languageLists.perso, freePlan());
  }
  function refillTargetLanguages() {
    const sel = $("targetLangSelect");
    if (!sel) return;
    // A remembered model Perso no longer names (once its list has answered)
    // gives way to the default rather than starting a dubbing Perso refuses.
    if (languageLists.perso.some((l) => l.models) && !modelsIn(languageLists.perso).includes(persoModel)) {
      modelChosen = false;
    }
    const list = currentLanguages();
    const want = wantedTarget && list.some((l) => l.id === wantedTarget) ? wantedTarget : null;
    if (want) wantedTarget = null;
    const keep = want || sel.value || "en";
    const stillThere = targets[0] === sel.value ? targets.filter((id) => list.some((l) => l.id === id)) : [];
    // The browser can give two of OmniVoice's languages one name (Yiddish and
    // Eastern Yiddish in Korean): those keep the English names that tell them apart.
    const names = list.map((l) => languageName(l.id, l.name));
    sel.innerHTML = "";
    for (const [i, l] of list.entries()) {
      const o = document.createElement("option");
      o.value = l.id;
      // Names only, no country flags, in every list: most of OmniVoice's 646
      // languages cannot have one, and a half-flagged list looks broken.
      o.textContent = names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : l.name;
      o.dataset.name = l.name;   // English, for the list's search
      sel.appendChild(o);
    }
    sel.value = list.some((l) => l.id === keep) ? keep : "en";
    targets = stillThere[0] === sel.value ? stillThere : [sel.value];
    if (want && sel.value === want) {
      targets = [want, ...wantedOthers.filter((id) => id !== want && list.some((l) => l.id === id))];
      wantedOthers = [];
    }
    paintPersoModel();
    paintTargetPick();
    followVoice();
  }

  // The voice follows the dubbing language (ui/src/voiceForLanguage.mjs): one
  // the person picked stays while the language has it, a voice that cannot
  // speak it is greyed with why, and under the language a computer with MOSS
  // alone is offered Qwen3-TTS for the nine it reads better (owner, 2026-11-24).
  let pickedVoice = null;   // the voice the person picked, or null
  // The translator too: one that cannot translate the language (Hunyuan has no
  // Greek, Danish, Hungarian or Swedish) is greyed with why, and the dubbing
  // goes to Gemma when it is downloaded, else ChatGPT; a language it can
  // translate brings it back (owner, 2026-11-24).
  let ownTranslator = null;        // the translator in use before the language moved it
  let followedTranslator = null;   // the one the language put there, or null
  const localEntry = () => ($("dubModeSelect") && $("dubModeSelect").value === "perso" ? null
    : languageLists.local.find((l) => l.id === $("targetLangSelect").value));
  function followVoice() {
    const sel = $("voiceSelect");
    const entry = sel && localEntry();
    if (entry) {
      const voices = entry.voices || LOCAL_VOICES;
      for (const o of sel.options) {
        o.disabled = !voices.includes(o.value);
        o.title = o.disabled ? t("Cannot dub into {language}", { language: languageName(entry.id, entry.name) }) : "";
      }
      const want = voiceFor({ code: entry.code, voices, picked: pickedVoice, rowOf: modelRow });
      if (want !== sel.value && sel.querySelector(`option[value="${want}"]`)) {
        sel.value = want;
        const e = new Event("change");
        e.follow = true;   // not the person's pick: nothing is remembered
        sel.dispatchEvent(e);
      }
    }
    const tr = $("translateSelect");
    if (entry && tr) {
      const no = entry.no_translators || [];
      if (tr.value !== followedTranslator) ownTranslator = tr.value;
      for (const o of tr.options) {
        o.disabled = no.includes(o.value);
        o.title = o.disabled ? t("Cannot translate into {language}", { language: languageName(entry.id, entry.name) }) : "";
      }
      const want = !no.includes(ownTranslator) ? ownTranslator
        : (modelRow("gemma") || {}).state === "ready" ? "gemma" : "chatgpt";
      followedTranslator = want === ownTranslator ? null : want;
      if (want !== tr.value) {
        tr.value = want;
        const e = new Event("change");
        e.follow = true;
        tr.dispatchEvent(e);
      }
    }
    paintVoiceOffer();
  }
  // The voice and translator a dubbing into `id` is sent with: what followVoice
  // would put on screen were `id` the language picked. The languages after the
  // first get their own, not the first's (checklist C104, 2026-11-29).
  function choicesFor(id) {
    const entry = $("dubModeSelect") && $("dubModeSelect").value === "perso" ? null
      : languageLists.local.find((l) => l.id === id);
    if (!entry) return {};
    const tr = $("translateSelect");
    const own = tr.value === followedTranslator ? ownTranslator : tr.value;
    const no = entry.no_translators || [];
    return {
      ttsEngine: voiceFor({ code: entry.code, voices: entry.voices || LOCAL_VOICES, picked: pickedVoice, rowOf: modelRow }),
      translateEngine: !no.includes(own) ? own : (modelRow("gemma") || {}).state === "ready" ? "gemma" : "chatgpt",
    };
  }
  // Changed in place while the download runs: the 2 s poll repaints it, and a
  // button drawn anew would take a press with it.
  function paintVoiceOffer() {
    const box = $("voiceOffer");
    if (!box) return;
    const entry = localEntry();
    const offer = entry ? qwenOffer(entry.code, modelRow) : null;
    box.hidden = !offer;
    if (!offer) { box.dataset.mode = ""; return; }
    // A paused download (Cancel pauses it) is offered as at first; Get resumes it (owner, 2026-11-24).
    const mode = offer.state === "downloading" ? "busy" : "offer";
    const words = mode === "offer" ? t("For more natural-sounding voices") : `Qwen3-TTS ${stateWord(offer).text}`;
    if (box.dataset.mode === mode) { box.children[0].textContent = words; return; }
    box.dataset.mode = mode;
    box.innerHTML = "";
    const text = document.createElement("span");
    text.textContent = words;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "voice-offer-btn";
    if (mode === "busy") {
      btn.id = "voiceOfferCancel";
      btn.textContent = t("Cancel");
      btn.addEventListener("click", () => cancelVoiceModel());
    } else {
      btn.id = "voiceOfferGet";
      btn.innerHTML = lucide("download", 15);
      const name = document.createElement("span");
      name.className = "voice-offer-name";
      name.textContent = t("Get Qwen3-TTS");
      const size = document.createElement("span");
      size.className = "voice-offer-size";
      size.textContent = `(${gb(offer.bytes)} GB)`;
      btn.append(name, size);
      // The voice goes to Qwen as its download starts (voiceForLanguage.mjs:
      // on its way, it is the nine's own), and a MOSS once picked is forgotten.
      btn.addEventListener("click", () => {
        pickedVoice = null;
        forgetChoice(storage, "voice");
        getVoiceModel();
      });
    }
    box.append(text, btn);
  }

  // The Dubbing model: a button naming the chosen model and, pressed, a list
  // of every model Perso's language list names (ui/src/persoModels.mjs), each
  // with a line of what it is under its name -- an Apple menu item's subtitle
  // -- since "Oriole, Linnet 4, Wren" say nothing by their names alone (owner,
  // 2026-10-19). Choosing one refills the target languages with its own.
  let pickOpen = false;
  let pickBtn = null;
  function paintPersoModel() {
    $("persoModelRow").hidden = $("dubModeSelect").value !== "perso";
    if ($("persoModelRow").hidden) pickOpen = false;
    const box = $("persoModelPick");
    box.innerHTML = "";
    // A model without the chosen target language cannot be chosen: choosing
    // it used to swap the language for English without a word, and a Start
    // then dubbed into the wrong language for credits (Windows C11, 2026-10-07).
    const target = $("targetLangSelect") ? $("targetLangSelect").value : "";
    const entry = languageLists.perso.find((l) => l.id === target);
    const targetName = (entry || {}).name || target;
    // Nobody chose one: the language's own, so it follows the language.
    if (!modelChosen) persoModel = defaultModelFor(entry, freePlan());
    const chosen = modelInfo(persoModel);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "persoModelBtn";
    btn.className = "model-pick-btn";
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", String(pickOpen));
    btn.setAttribute("aria-labelledby", "persoModelLabel persoModelBtn");
    const name = document.createElement("span");
    name.className = "model-name";
    name.textContent = chosen.label;
    btn.appendChild(name);
    if (chosen.pro) btn.appendChild(proBadge());
    btn.addEventListener("click", () => {
      pickOpen = !pickOpen;
      paintPersoModel();
    });
    arrowsOpen(btn, () => pickOpen);
    pickBtn = btn;
    box.appendChild(btn);
    if (pickOpen) {
      const list = modelList(target, targetName);
      box.appendChild(list);
      placeList(list, btn);
    }
    $("persoModelHint").textContent = modelHint(chosen, languagesFor(languageLists.perso, persoModel).length);
  }
  function proBadge() {
    const badge = document.createElement("span");
    badge.className = "model-pro";
    badge.textContent = t("Pro and up");
    return badge;
  }
  // The model a dubbing into language `id` gets: the one picked, else that
  // language's own default (no id: the row's).
  const modelFor = (id) => (modelChosen || !id ? persoModel
    : defaultModelFor(languageLists.perso.find((l) => l.id === id), freePlan()));
  // Beside the model Perso itself makes a dubbing with when nobody chose.
  function defaultBadge() {
    const badge = document.createElement("span");
    badge.className = "model-pro";
    badge.textContent = t("Perso default");
    return badge;
  }
  function modelList(target, targetName) {
    const list = document.createElement("div");
    list.id = "persoModelList";
    list.className = "model-pick-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-labelledby", "persoModelLabel");
    for (const id of modelsIn(languageLists.perso)) {
      const info = modelInfo(id);
      // Every language picked, not the first alone: one the model lacked was
      // dropped without a word (checklist C11, 2026-11-29).
      const missing = !target || id === persoModel ? null
        : targets.find((x) => !languagesFor(languageLists.perso, id).some((l) => l.id === x));
      const lacks = !!missing;
      const opt = document.createElement("button");
      opt.type = "button";
      opt.className = id === persoModel ? "model-opt on" : "model-opt";
      opt.setAttribute("role", "option");
      opt.setAttribute("aria-selected", String(id === persoModel));
      opt.dataset.model = id;
      opt.dataset.press = `perso_model_${id}`;
      opt.disabled = lacks;
      const missingName = missing === target ? targetName : languageName(missing, (languageLists.perso.find((l) => l.id === missing) || {}).name);
      opt.title = lacks ? t("{model} has no {language}", { model: info.label, language: missingName }) : "";
      const text = document.createElement("span");
      text.className = "model-text";
      const label = document.createElement("span");
      label.className = "model-name";
      label.textContent = info.label;
      const caption = document.createElement("span");
      caption.className = "model-caption";
      caption.textContent = modelCaption(info, languagesFor(languageLists.perso, id).length);
      text.append(label, caption);
      opt.appendChild(text);
      if (id === planDefault(freePlan())) opt.appendChild(defaultBadge());
      if (info.pro) opt.appendChild(proBadge());
      opt.addEventListener("click", () => {
        if (lacks) return;
        persoModel = id;
        modelChosen = true;
        pickOpen = false;
        rememberChoice(storage, "persoModel", id, savedDefaults);
        refillTargetLanguages();
        // Said like a dropdown's choice: the Before dubbing card prices the
        // dubbing by the model (ui/src/draftSetup.mjs).
        $("persoModelPick").dispatchEvent(new Event("change"));
        pickBtn?.focus?.();
      });
      list.appendChild(opt);
    }
    listKeys(list, () => {
      pickOpen = false;
      paintPersoModel();
      pickBtn?.focus?.();
    });
    return list;
  }
  function closePick() {
    if (!pickOpen) return;
    pickOpen = false;
    paintPersoModel();
  }
  // Scrolling or resizing would leave the list where the button was.
  globalThis.addEventListener?.("resize", closePick);
  document.addEventListener("scroll", (e) => {
    if (e.target && typeof e.target.closest === "function" && e.target.closest("#persoModelList")) return;
    closePick();
  }, true);
  typeToFind($("persoModelPick"), () => (pickOpen ? $("persoModelList") : null), () => { pickOpen = true; paintPersoModel(); });
  // A press anywhere else closes the list.
  document.addEventListener("pointerdown", (e) => {
    if (!pickOpen || !e.target || typeof e.target.closest !== "function") return;
    if (e.target.closest("#persoModelPick")) return;
    pickOpen = false;
    paintPersoModel();
  });
  // The Target language: a button naming the chosen language and, pressed,
  // the list in the Dubbing model's dress with a search field at its top --
  // Oriole has 77 languages, found by scrolling until now (owner, 2026-10-22).
  // Choosing one sets #targetLangSelect, kept hidden, and fires its change,
  // so everything that reads the language goes on reading it there.
  let langOpen = false;
  let langQuery = "";
  let langBtn = null;
  function paintTargetPick() {
    const box = $("targetLangPick");
    box.innerHTML = "";
    const sel = $("targetLangSelect");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "targetLangBtn";
    btn.className = "model-pick-btn";
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", String(langOpen));
    btn.setAttribute("aria-labelledby", "targetLangLabel targetLangBtn");
    const name = document.createElement("span");
    name.className = "model-name";
    name.textContent = targets.map((id) => ([...sel.options].find((o) => o.value === id) || {}).textContent || "").join(", ");
    btn.appendChild(name);
    btn.addEventListener("click", () => {
      langOpen = !langOpen;
      langQuery = "";
      paintTargetPick();
    });
    arrowsOpen(btn, () => langOpen);
    langBtn = btn;
    box.appendChild(btn);
    if (langOpen) {
      const list = languageList();
      box.appendChild(list);
      placeList(list, btn);
    }
    paintLangChips();
  }
  // The quick languages as buttons that switch a language on or off, beside
  // the list; a language picked in the list that is not one of them gets a
  // button too, so it can be switched off there.
  function paintLangChips() {
    const box = $("langChips");
    box.innerHTML = "";
    const options = [...$("targetLangSelect").options];
    const quick = quickLanguages(options.map((o) => o.value), $("dubModeSelect").value === "perso" ? "perso" : "local");
    for (const id of [...quick, ...targets.filter((x) => !quick.includes(x))]) {
      const o = options.find((x) => x.value === id);
      if (!o) continue;
      const chip = document.createElement("button");
      chip.type = "button";
      chip.id = `langChip-${id}`;
      chip.className = "lang-chip";
      chip.setAttribute("aria-pressed", String(targets.includes(id)));
      chip.textContent = o.textContent;
      chip.addEventListener("click", () => setTargets(toggleTarget(targets, id)));
      box.appendChild(chip);
    }
  }
  // Picked from outside this file the dropdown holds one language and that is
  // the only one; picked here, its change event is only the news.
  function setTargets(next) {
    targets = next;
    const sel = $("targetLangSelect");
    sel.value = targets[0];
    sel.dispatchEvent(new Event("change"));
  }
  // The search narrows the list to the languages with the typed words in
  // the name shown, the English name or the code -- "eng" finds English in a
  // Korean window (owner, 2026-10-22) -- and says how many of how many are
  // left ("77개 중 2개").
  const searched = (o) => `${o.textContent} ${o.dataset.name || ""} ${o.value}`.toLowerCase();
  function languageList() {
    const list = document.createElement("div");
    list.id = "targetLangList";
    list.className = "model-pick-list lang-pick-list";
    const search = document.createElement("div");
    search.className = "lang-search";
    search.innerHTML = lucide("search", 14);
    const field = document.createElement("input");
    field.type = "search";
    field.value = langQuery;
    field.placeholder = t("Search languages");
    field.setAttribute("aria-label", t("Search languages"));
    search.appendChild(field);
    const opts = document.createElement("div");
    opts.className = "lang-opts";
    opts.setAttribute("role", "listbox");
    opts.setAttribute("aria-labelledby", "targetLangLabel");
    const count = document.createElement("div");
    count.className = "lang-count";
    function fill() {
      const all = [...$("targetLangSelect").options];
      const words = langQuery.trim().toLowerCase();
      const found = words ? all.filter((o) => searched(o).includes(words)) : all;
      opts.innerHTML = "";
      for (const o of found) opts.appendChild(languageRow(o));
      count.textContent = words ? t("{shown} of {all}", { shown: found.length, all: all.length }) : "";
      count.hidden = !words;
    }
    fill();
    field.addEventListener("input", () => { langQuery = field.value; fill(); });
    // Enter in the field takes the first one left; up and down move between
    // the field and the languages; Escape closes the list and not the dialog
    // under it.
    list.addEventListener("keydown", (e) => {
      if (e.key === "Escape" || e.key === "Tab") {   // Tab: out in one press, on from the button (pickList.mjs listKeys)
        if (e.key === "Escape") e.stopPropagation();
        closeLanguages();
        langBtn?.focus?.();
        return;
      }
      const rows = [...opts.children];
      if (e.key === "Enter" && e.target === field) {
        e.preventDefault();
        if (rows[0]) chooseLanguage(rows[0].dataset.lang);
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const at = rows.indexOf(document.activeElement);   // -1: the field
      const next = e.key === "ArrowDown" ? rows[Math.min(at + 1, rows.length - 1)] : at > 0 ? rows[at - 1] : field;
      next?.focus?.();
    });
    list.append(search, opts, count);
    setTimeout(() => {
      field.focus?.({ preventScroll: true });
      const on = opts.querySelector(".model-opt.on");
      if (on) opts.scrollTop = on.offsetTop - (opts.clientHeight - on.offsetHeight) / 2;
    }, 0);
    return list;
  }
  function languageRow(o) {
    const on = targets.includes(o.value);
    const opt = document.createElement("button");
    opt.type = "button";
    opt.className = on ? "model-opt on" : "model-opt";
    opt.setAttribute("role", "option");
    opt.setAttribute("aria-selected", String(on));
    opt.dataset.lang = o.value;
    opt.dataset.press = `target_lang_${o.value}`;
    const text = document.createElement("span");
    text.className = "model-text";
    const name = document.createElement("span");
    name.className = "model-name";
    name.textContent = o.textContent;
    text.appendChild(name);
    opt.appendChild(text);
    opt.addEventListener("click", () => chooseLanguage(o.value));
    return opt;
  }
  function chooseLanguage(id) {
    langOpen = false;
    setTargets(toggleTarget(targets, id));
    langBtn?.focus?.();
  }
  function closeLanguages() {
    if (!langOpen) return;
    langOpen = false;
    paintTargetPick();
  }
  // Scrolling (but not in the list), resizing or a press anywhere else closes it.
  globalThis.addEventListener?.("resize", closeLanguages);
  document.addEventListener("scroll", (e) => {
    if (e.target && typeof e.target.closest === "function" && e.target.closest("#targetLangList")) return;
    closeLanguages();
  }, true);
  document.addEventListener("pointerdown", (e) => {
    if (!langOpen || !e.target || typeof e.target.closest !== "function") return;
    if (e.target.closest("#targetLangPick")) return;
    closeLanguages();
  });
  $("targetLangSelect").addEventListener("change", () => {
    if ($("targetLangSelect").value !== targets[0]) targets = [$("targetLangSelect").value];
    paintTargetPick();
  });
  $("targetLangSelect").addEventListener("change", followVoice);
  paintTargetPick();
  followVoice();   // from the first paint, not only once the server's list answers

  fetchLanguages().then((lists) => {
    languageLists = { local: withOmniVoice(asEntries(lists.local), asEntries(lists.omnivoice || [])), perso: asEntries(lists.perso) };
    refillTargetLanguages();
  });
  if ($("dubModeSelect")) $("dubModeSelect").addEventListener("change", refillTargetLanguages);

  // Processing: the two halves above the languages (owner, 2026-10-22) set
  // #dubModeSelect, kept hidden, and fire its change, so everything that
  // follows the choice -- the languages, the model row, the hints, the
  // greying, what is remembered -- follows it as it always has.
  // paintModeSwitch lights the half the select is on, whoever set it.
  const MODE_HALVES = { dubModeLocal: "local", dubModePerso: "perso" };
  function paintModeSwitch() {
    for (const [id, mode] of Object.entries(MODE_HALVES)) {
      $(id).setAttribute("aria-checked", String($("dubModeSelect").value === mode));
    }
  }
  for (const [id, mode] of Object.entries(MODE_HALVES)) {
    $(id).addEventListener("click", () => {
      const sel = $("dubModeSelect");
      if (sel.value === mode) return;
      sel.value = mode;
      sel.dispatchEvent(new Event("change"));
    });
  }
  $("dubModeSelect").addEventListener("change", paintModeSwitch);
  paintModeSwitch();
  // A new target language changes which models can be pressed.
  if ($("targetLangSelect")) $("targetLangSelect").addEventListener("change", paintPersoModel);

  // The dropdowns start on the app's saved defaults (GET /api/setup: kit.env,
  // written by Settings or the Dub Agent's set_default), so what the agent
  // changed is what the dialog shows, and a choice survives a relaunch.
  // Resolves to the whole answer (keys and models too), or null without one.
  let savedDefaults = null;
  async function loadSavedDefaults() {
    let setup;
    try {
      const r = await fetch("/api/setup");
      if (!r.ok) return null;
      setup = await r.json();
    } catch { return null; }
    const d = setup.defaults || {};
    savedDefaults = d;
    // The way to dub only when one was saved: the engine's unsaved default
    // lit All-in-one dubbing model until startOnDefaults put Step models
    // over it (final review M1, 2026-11-18).
    const dubMode = (setup.saved || []).includes("dub_mode") ? d.dub_mode : undefined;
    // The voice too: an unsaved one is no pick, and the language's own goes over it.
    const voice = (setup.saved || []).includes("voice") ? d.voice : undefined;
    putChoices({ dubMode, sep: d.separation, stt: d.stt,
                 translator: d.translator, quality: d.voice_quality, voice });
    return setup;
  }

  // The five choices under Advanced options, read and put back as one. A value
  // the dropdown does not offer is left alone.
  function putChoices(c) {
    const pick = (id, value) => {
      const sel = $(id);
      if (sel && value && sel.querySelector(`option[value="${value}"]`)) sel.value = value;
    };
    pick("dubModeSelect", c.dubMode);
    paintModeSwitch();
    // The Perso voice model has no saved default: without one handed in, the
    // row starts on the target language's default again.
    persoModel = c.persoModel || DEFAULT_MODEL;
    modelChosen = !!c.persoModel;
    refillTargetLanguages();
    pick("sepSelect", c.sep);
    pick("sttSelect", c.stt);
    pick("translateSelect", c.translator);
    pick("qualitySelect", c.quality);
    pick("voiceSelect", c.voice);
    pickedVoice = c.voice && $("voiceSelect").value === c.voice ? c.voice : null;
    followedTranslator = null;
    // Add language also starts on the dubbing's own source language ("" is
    // Auto-detect) and speaker count (ui/src/languageRow.mjs choicesOf).
    const src = $("sourceLangSelect");
    if (c.source !== undefined && src) src.value = src.querySelector(`option[value="${c.source}"]`) ? c.source : "";
    if (c.speakers !== undefined && $("numSpeakers")) $("numSpeakers").value = c.speakers;
    // The remembered target, once the list has it (refillTargetLanguages).
    if (c.target !== undefined) {
      wantedTarget = c.target;
      wantedOthers = c.targets ? c.targets.split(",") : [];
      refillTargetLanguages();
    }
    followVoice();
  }
  // What the person picks is remembered for the next project, control by
  // control (ui/src/rememberedChoices.mjs). Only a change event counts: the
  // values this file puts back by itself fire none, so a default or a
  // fallback never overwrites a choice.
  for (const [id, name] of [["sepSelect", "sep"], ["sttSelect", "stt"],
                            ["translateSelect", "translator"], ["qualitySelect", "quality"],
                            ["voiceSelect", "voice"], ["numSpeakers", "speakers"],
                            ["targetLangSelect", "target"]]) {
    const el = $(id);
    if (!el) continue;
    el.addEventListener("change", (e) => {
      if (e && e.follow) return;   // the voice or translator the language brought, not a pick
      if (name === "target") { wantedTarget = null; wantedOthers = []; }
      if (name === "voice") pickedVoice = el.value;
      if (name === "translator") followedTranslator = null;
      if (name === "stt") sttByHand = true;
      rememberChoice(storage, name, el.value, savedDefaults);
    });
  }
  function takeChoices() {
    return { dubMode: $("dubModeSelect").value, sep: $("sepSelect").value,
             stt: $("sttSelect").value, translator: $("translateSelect").value,
             quality: $("qualitySelect").value, voice: $("voiceSelect").value,
             persoModel: modelChosen ? persoModel : undefined };
  }

  // Step models has two faces (design 5.2, ui/src/presetChoice.mjs), set by
  // the Advanced options toggle under the languages (owner, 2026-11-18):
  // closed is Default, the voice quality Fast and no speaker count sent; open
  // is Advanced, with those and the original language in sight. The four step
  // models stand under the switch on both faces (owner, 2026-12-23): a new
  // project starts them on `basic` under what the person picked before, and
  // neither face puts anything over a pick. The all-in-one way has none of
  // this: Perso does every step, and its web page shows no step either
  // (owner, 2026-12-01). startOnDefaults decides the face.
  let preset = "basic";
  // The free way's Default face is on: no speaker count is sent.
  const onDefault = () => $("dubModeSelect").value !== "perso" && preset === "basic";
  // Unknown (null) until /api/setup has answered: only it says whether
  // Hunyuan is on this computer, so Default has nothing to put before then.
  let basic = null;
  // The remembered step choices, which
  // Advanced pressed after Default puts back: read at the press, so a pick
  // made since this project started is among them.
  let rememberedSteps = () => ({});
  // Whether this computer is signed in to ChatGPT, read with each new project:
  // Default translates with it then, else with Hunyuan (owner, 2026-11-24).
  let gptSignedIn = false;
  // Whether the speech-to-text is one the person picked (or one handed in).
  let sttByHand = false;
  function paintPreset() {
    const installed = $("dubModeSelect").value !== "perso";
    $("stepModels").hidden = !installed;
    $("advancedToggle").hidden = !installed;
    $("advancedToggle").setAttribute("aria-expanded", String(preset === "advanced"));
    // ChatGPT's free sign-in, offered while Hunyuan stands in for it or a
    // language Hunyuan cannot translate has put ChatGPT there (mockup v14,
    // owner, 2026-11-24). Signed in, the Translation field says the rest.
    $("basicSummary").hidden = !installed || gptSignedIn || !["hunyuan", "chatgpt"].includes($("translateSelect").value);
    $("advancedBody").hidden = !installed || preset === "basic";
    $("basicTranslateText").textContent = t("Sign in with a free ChatGPT account to translate fast and well, with no download.");
  }
  // Opening or closing is for this project only (owner, 2026-12-01); neither
  // counts as choosing a step model, so nothing is remembered and no change
  // event fires. Closing (Default) with `basic` unknown does nothing at all: it
  // would put a translator nobody saw (ChatGPT on a computer that has Hunyuan).
  function pressPreset(which) {
    if (which === "basic" && !basic) return;
    if (preset === which) return;
    preset = which;
    if (!defaultsReady) openedEarly = which === "advanced";
    // The quality alone: the step models are the person's on both faces.
    const quality = (which === "basic" ? basic : rememberedSteps()).quality;
    const steps = quality ? { quality } : {};
    const picked = pickedVoice;
    putChoices({ ...takeChoices(), ...steps });
    // The voice on screen went back in as it was: no pick, so the next
    // language still brings its own (checklist C103, 2026-11-28).
    if (!steps.voice) pickedVoice = picked;
    updateEngineHints();
    paintDubMode();
    applyEngineAvailability();
    paintPreset();
  }
  // A real button, so Enter and Space press it and focus stays on it.
  $("advancedToggle").addEventListener("click", () => pressPreset(preset === "advanced" ? "basic" : "advanced"));
  for (const id of ["dubModeSelect", "sttSelect", "translateSelect", "targetLangSelect"]) $(id).addEventListener("change", paintPreset);
  // A finished sign-in puts ChatGPT where Hunyuan stood in for it, as a new project would.
  $("basicGptSignIn").addEventListener("click", () => askChatgptSignIn(() => {
    gptSignedIn = true;
    if (basic) basic = { ...basic, translator: "chatgpt" };
    const tr = $("translateSelect");
    if (tr.value === "hunyuan") {
      tr.value = "chatgpt";
      const e = new Event("change");
      e.follow = true;   // not the person's pick: nothing is remembered
      tr.dispatchEvent(e);
    }
    // Default's own now, not the language's stand-in: the next language keeps it.
    if (tr.value === "chatgpt") followedTranslator = null;
    paintPreset();
  }));
  paintPreset();

  // What the dialog was set to when it sent its video to the erase screen. The
  // way back reopens the dialog, and reopening starts the dropdowns on the
  // saved defaults: Whisper, chosen a moment ago, came back as Perso API, and
  // the dub that followed spent credits nobody chose to spend (2026-09-29).
  let choicesBeforeErase = null;

  // The play button's purple-while-playing state is driven by the video, whose
  // listeners outlive the box; kept here so re-drawing swaps them rather than
  // piling a second set on.
  // The trim bar is its own module (ui/src/trimBar.mjs): the Erase subtitles
  // screen draws the same control, and one question asked twice is how the two
  // would come to answer it differently. What is this dialog's own goes in
  // here -- the player it scrubs, the badge it writes the position into, and
  // where the chosen part is kept.
  // The length under the picture, and the one warning that rides with it:
  // over 30 minutes is not refused, but said plainly, with the way out
  // (trim into parts). The length itself takes hours on a slow machine.
  const LONG_VIDEO_SECONDS = 30 * 60;
  function paintLength(seconds) {
    $("projectDur").textContent = fmtLength(seconds);
    $("projectLength").textContent = lengthLine(seconds, state.newProject && state.newProject.trim);
    $("projectLongHint").hidden = !(Number.isFinite(seconds) && seconds > LONG_VIDEO_SECONDS);
  }
  function clearLength(text = "") {
    $("projectDur").textContent = text;
    $("projectLength").textContent = text;
    $("projectLongHint").hidden = true;
  }

  const trimBar = initTrimBar({
    $, getVideo: () => $("projectVideo"), getClock: () => $("projectDur"),
    playRange, cancelRange, labelPx,
    onChange: (trim) => {
      if (state.newProject) state.newProject.trim = trim;
      // The note speaks of what will be dubbed: a cut under 30 minutes of a
      // longer video needs no warning (user, 2026-09-24).
      const v = $("projectVideo");
      const full = Number.isFinite(v.duration) ? v.duration : 0;
      const kept = trim && trim.end != null && trim.start != null ? trim.end - trim.start : full;
      $("projectLongHint").hidden = !(kept > LONG_VIDEO_SECONDS);
      if (full) $("projectLength").textContent = lengthLine(full, trim);
    },
  });


  // A dropped file is played straight from memory, which costs an object URL --
  // released whenever the dialog lets go of that file.
  let projectObjectUrl = null;
  function releaseProjectVideo() {
    const v = $("projectVideo");
    cancelRange(v);
    // The trim bar goes with the video, so its play/pause listener goes too --
    // otherwise it keeps toggling a class on a button that has left the page.
    trimBar.release();
    v.removeAttribute("src");
    v.load();
    if (projectObjectUrl) { URL.revokeObjectURL(projectObjectUrl); projectObjectUrl = null; }
  }

  // ---- The held video ------------------------------------------------------
  // A link is fetched into the app's holding area the moment this dialog opens,
  // so by the time the user has looked at it there is a real file on this
  // computer: it plays and scrubs like a dropped one, a clip can be cut out of
  // it, and the dub is handed its id instead of the link.

  // The 1s timer while a link is coming down, and the last link that finished:
  // pasting the same address again plays the file that is already here.
  let downloadTimer = null;
  let lastLink = null;

  function stopWatching() {
    clearInterval(downloadTimer);
    downloadTimer = null;
  }

  function showDownloaded(percent) {
    $("dlRow").hidden = false;
    $("dlFill").style.width = `${percent}%`;
    $("dlPercent").textContent = `${percent}%`;
  }

  // Which of the three buttons can be pressed. Saving a clip and erasing
  // subtitles are done to the held file, so they wait for it; Start needs it
  // only for a link -- a dropped file is startable the moment it lands, while
  // its copy is still being made.
  function paintActions() {
    const np = state.newProject || {};
    $("saveClipBtn").disabled = !np.downloadId;
    $("eraseBtn").disabled = !np.downloadId;
    $("startBtn").disabled = !defaultsReady || (!np.downloadId && !np.file);
    // Why the two are dim: with several videos they never light up, and
    // nothing said so (2026-09-30).
    const why = np.downloadId ? "" : np.files ? t("One video at a time") : t("The video is still coming in");
    $("saveClipBtn").title = why;
    $("eraseBtn").title = why;
  }

  // The file is here. The progress row goes, the still gives way to the video
  // itself, and its length draws the trim bar -- the same path a dropped file
  // takes once its metadata has loaded.
  function playHeldVideo(d) {
    $("dlRow").hidden = true;
    if (!state.newProject) return;
    state.newProject.downloadId = d.id;
    // Only a video that came from a link can be recognised by one: a held file
    // handed straight in has no address to remember it by.
    if (d.url) lastLink = { url: d.url, id: d.id };
    paintActions();
    const v = $("projectVideo");
    v.hidden = false;
    // The still was there to be looked at while the fetch ran; leaving it
    // behind the video shows it again down both sides of a letterboxed frame.
    $("projectThumb").style.backgroundImage = "";
    v.src = downloadVideoUrl(d.id);
    v.addEventListener("loadedmetadata", () => {
      paintLength(v.duration);
      // With the handles where they were, when this dialog is being put back.
      trimBar.render(v.duration, state.newProject && state.newProject.trim);
    }, { once: true });
  }

  // Ask how far along, once a second, until the record settles. A question
  // that fails to arrive is left alone: the next second asks again, and the
  // download itself carries on regardless of who is watching.
  function watchDownload(id) {
    stopWatching();
    downloadTimer = setInterval(async () => {
      let d;
      try {
        d = await fetchDownload(id);
      } catch { return; }
      if (d.status === "failed" || d.status === "ready") record("link_fetched", linkFetchedProps(d, "dub"));
      if (!state.newProject) { stopWatching(); return; }
      if (d.status === "failed") {
        stopWatching();
        $("dlRow").hidden = true;
        $("projectError").textContent = d.error || t("Could not fetch the video from this link. Paste it again in a moment, or drag the video file in.");
        return;
      }
      if (d.status === "ready") { stopWatching(); playHeldVideo(d); return; }
      showDownloaded(d.percent || 0);
    }, DOWNLOAD_POLL_MS);
  }

  // A dropped file is copied into the holding area too, and quietly: the video
  // is already playing from memory, so nothing on screen waits for the copy.
  // What it buys is the same three buttons a link gets -- and a dub that reads
  // the copy instead of uploading the file a second time. A copy that fails
  // leaves the dialog exactly as it was before this existed.
  async function holdFile(file, durationSec) {
    let d;
    try {
      d = await uploadDownload(file, durationSec);
    } catch { return; }
    const np = state.newProject;
    // The dialog may have moved on to another video while this was uploading.
    if (!np || np.file !== file) return;
    np.downloadId = d.id;
    paintActions();
  }

  async function beginDownload(url) {
    if (lastLink && lastLink.url === url) {
      // The same link, still in the holding area: play it rather than fetch a
      // second copy. If it has been cleared away, fall through and fetch it.
      const d = await fetchDownload(lastLink.id).catch(() => null);
      if (d && d.status === "ready") { playHeldVideo(d); return; }
      lastLink = null;
    }
    showDownloaded(0);
    let id;
    try {
      id = await startDownload(url);
    } catch (e) {
      record("link_fetched", linkFetchedProps(e, "dub"));
      $("dlRow").hidden = true;
      $("projectError").textContent = errorText(e);
      return;
    }
    record("media_added", { source: "link", kind: "video" });
    if (!state.newProject) return;   // closed while the fetch was being started
    watchDownload(id);
  }

  // The language dropdowns and Advanced options are one shared block (a
  // draft's Dubbing tab borrows it too -- ui/src/draftSetup.mjs); moveInto
  // puts it back home, into the one box of the dialog that scrolls
  // (#projectOptions), whenever this dialog opens. The ids inside never
  // change, so every listener wired to them above keeps working no matter
  // which panel currently holds the block.
  function restoreOptionsHome() {
    moveOptionsInto($("projectOptions"));
  }

  /** Lets a draft's Dubbing tab borrow the block while there is no dialog to
      show it in (ui/src/draftSetup.mjs). Order: languages, the voice
      engine's warning, the Advanced options toggle, then the stage rows
      under their heading, and in their place under Default, its sentences. */
  function moveOptionsInto(container) {
    // Put in again, the block is taken out of the page for a moment, and whatever in it had the keyboard loses
    // it: Free | High quality picked with an arrow or Space left the next key on nothing (checklist B83,
    // 2026-12-20). The keyboard goes back where it was.
    const held = document.activeElement;
    container.appendChild($("langGrid"));
    container.appendChild($("engineWarning"));
    container.appendChild($("basicSummary"));
    container.appendChild($("advancedToggle"));
    container.appendChild($("advancedBody"));
    if (held && held !== document.activeElement && container.contains(held)) held.focus();
  }

  // Start waits for the starting choices (review, 2026-11-18): pressed before /api/setup
  // had answered, a dubbing went out with what the last project
  // left -- ChatGPT on a computer with Hunyuan.
  // Only the latest call counts, and it settles answer or not (each fetch
  // under it gives up to null on a failure), so Start always comes back.
  // Default pressed meanwhile has no answer to put: `basic` is the new one.
  let defaultsReady = true;
  let settling = null;
  // Advanced options opened before the starting choices are in: once they are,
  // it is opened again as a press then does, instead of being left closed (Windows, 2026-12-01).
  let openedEarly = false;
  /** The choices under Advanced options back on the saved ones, then on the
      ones the person last picked (ui/src/rememberedChoices.mjs) -- or on
      `kept` instead, when the dialog is being put back as it was or a
      dubbing's own are handed in (Add language). Also what a new draft
      starts on (ui/src/draftSetup.mjs). */
  // The status may not know yet (null) just after the app starts: asked again
  // for a few seconds, then taken as not signed in.
  async function chatgptSignedIn() {
    for (let i = 0; i < 8; i++) {
      let a;
      try {
        const r = await fetch("/api/agent/status?login=1");
        a = ((await r.json()).agents || []).find((x) => x.id === "chatgpt");
      } catch { return false; }
      if (!a || a.logged_in !== null) return !!a && a.logged_in === true;
      await new Promise((r) => setTimeout(r, 600));
    }
    return false;
  }
  function startOnDefaults(kept = null) {
    // A new project starts on one language.
    targets = [$("targetLangSelect").value || "en"];
    // And on Auto-detect: the source language Add language set stayed for
    // the next new project, which then refused that language as its target (Windows, 2026-11-30).
    if (!kept && $("sourceLangSelect")) $("sourceLangSelect").value = "";
    basic = null;
    defaultsReady = false;
    openedEarly = false;
    // A speech-to-text handed in (a draft's own, Add language's) is as good as picked.
    sttByHand = !!(kept && kept.stt);
    paintActions();
    const mine = Promise.all([loadSavedDefaults(), chatgptSignedIn()]).then(([setup, gpt]) => {
      if (settling !== mine) return;
      gptSignedIn = gpt;
      // Choices handed in are kept as they are;
      // the speech-to-text one a Perso API dubbing never recorded
      // (ui/src/languageRow.mjs choicesOf) is the one a new project starts on,
      // so Back from Out of credits shows what was there before Start, not
      // the saved default alone (owner, 2026-11-13).
      // And a fresh start, where /api/setup answered and no way to dub was ever
      // saved, starts on Step models: people arrive through ads that say
      // free, and the paid way was only the unsaved default. Only the screen:
      // the saved default stays Perso for the Dub Agent (design 5.2a). Choices
      // handed in keep their own mode; with no answer nothing is put over it.
      const firstTime = !kept && setup && !(setup.saved || []).includes("dub_mode");
      // A step default saved in kit.env (`saved`: the Dub Agent's set_default;
      // a fresh install saves none) is a pick too, under the remembered one.
      const SAVED_STEPS = { sep: "separation", stt: "stt", translator: "translator",
                            quality: "voice_quality", voice: "voice" };
      const saved = Object.fromEntries(Object.entries(SAVED_STEPS)
        .filter(([, stage]) => ((setup && setup.saved) || []).includes(stage) && (setup.defaults || {})[stage])
        .map(([name, stage]) => [name, setup.defaults[stage]]));
      const picks = () => ({ ...saved, ...choicesToPutBack(readRemembered(storage), setup) });
      const remembered = picks();
      const fresh = { ...remembered, ...(firstTime ? { dubMode: "local" } : {}) };
      // Default or Advanced (design 5.2). A fresh start is always Default,
      // whatever was open before (owner, 2026-12-01): the quality is
      // `basic`'s, and the step models are `basic`'s under what the person
      // picked before, since they are in sight and theirs to pick (owner,
      // 2026-12-23; the target language, the speaker count and Perso's model
      // come back as before; numSpeakers below sends no count under
      // Default). Choices handed in win as they always did, and the face is
      // the one their quality matches (Back from Out of credits). The steps
      // choices handed in leave out are `basic`'s under Default. And with no
      // answer from /api/setup no step is put under or over: it alone says
      // whether Hunyuan is in, and no script goes to ChatGPT from a computer
      // that has it unasked. The face is then Advanced, and the fields show
      // the models left from before, which are what is sent.
      basic = setup ? basicChoices({ chatgptSignedIn: gpt }) : null;
      rememberedSteps = () => {
        const back = picks();
        return Object.fromEntries(Object.keys(SAVED_STEPS).filter((k) => back[k] !== undefined).map((k) => [k, back[k]]));
      };
      const handed = kept && { ...(fresh.stt ? { stt: fresh.stt } : {}), ...kept };
      // A job's own speaker count handed in (Add language; "" is auto-detect)
      // is a choice Default does not make: Advanced, with it in sight (R21).
      const keptCount = !!kept && /^[1-9]\d*$/.test(String(kept.speakers ?? ""));
      preset = !basic || keptCount ? "advanced"
        : kept ? startPreset({ remembered: handed, basic }) : "basic";
      const steps = preset === "basic" ? basic : {};
      putChoices(kept ? { ...steps, ...handed }
        : { ...steps, ...fresh, ...(steps.quality ? { quality: steps.quality } : {}) });
      // Setting a select's value fires no change event, so the hints under the
      // dropdowns and the cloud-mode greying must be repainted by hand.
      updateEngineHints();
      paintDubMode();
      applyEngineAvailability();
      paintPreset();
      if (openedEarly && preset === "basic") pressPreset("advanced");
    }).finally(() => {
      if (settling !== mine) return;
      defaultsReady = true;
      paintActions();
    });
    settling = mine;
    return mine;
  }

  function openNewProject(source) {
    restoreOptionsHome();
    // Several files come in as `files`; the dialog is then asked once and the
    // same choices start them all, one after another (the queue's job).
    const files = source.files && source.files.length > 1 ? source.files : null;
    const file = source.file || (files ? files[0] : null);
    // The trim the dialog was left with, when it is being reopened -- the way
    // back from the erase screen (user, 2026-09-09). Null everywhere else,
    // which is the whole video.
    state.newProject = { file, files, probe: source.probe || null,
                         trim: source.trim || null,
                         // The third way in: a video the app is ALREADY holding,
                         // which is how the erase screen hands its result on.
                         // There is nothing to fetch and nothing to upload --
                         // the id, the name and the length are known already.
                         downloadId: source.downloadId || null,
                         title: source.title || "" };
    stopWatching();
    releaseProjectVideo();
    const v = $("projectVideo");
    // A local file can be played and scrubbed; a link only ever has a still.
    v.hidden = !file;
    // What the box shows of a batch: its first video, or with no video in it
    // the sound sign and the word (the stylesheet's .project-thumb.audio).
    const shown = (files && files.find((f) => fileKind(f.name) === "video")) || file;
    $("projectThumb").classList.toggle("audio", !!shown && fileKind(shown.name) === "audio");
    // How many, said once: here and nowhere else in the window. "Videos"
    // while every one is; a batch may hold audio files too (ui/src/mediaKind.mjs).
    $("projectTitle").textContent = !files ? t("New project")
      : files.every((f) => fileKind(f.name) === "video") ? t("New project · {n} videos", { n: files.length })
      : t("New project · {n} files", { n: files.length });
    // Replace picks ONE file, which would silently drop the rest of the batch.
    $("projectReplace").hidden = !!files;
    $("projectThumb").style.backgroundImage = "";
    // The previous video's bar would otherwise sit there until this one's
    // length is known -- and stay for good behind a link, which has no bar.
    trimBar.clear();
    // Likewise the last download's row: beginDownload puts it back up when
    // this link actually has to be fetched.
    $("dlRow").hidden = true;
    if (file) {
      projectObjectUrl = URL.createObjectURL(shown);
      v.src = projectObjectUrl;
      // Only a real file ever fires this, so only a real file may register it --
      // a once-listener that never fires never detaches, and one per link would
      // pile up until the next file opened them all at once.
      v.addEventListener("loadedmetadata", () => {
        if (files) {
          // The first video stands for the batch. No trim: a cut made on this
          // one would mean nothing to the others. The title says how many.
          clearLength();
        } else {
          paintLength(v.duration);
          trimBar.render(v.duration);
          // Its length is known now, so the copy can be filed with one.
          holdFile(file, v.duration);
        }
      }, { once: true });
    } else if (source.probe) {
      if (source.probe.thumbnail_url) {
        $("projectThumb").style.backgroundImage = `url(${source.probe.thumbnail_url})`;
      }
      // The still is what there is to look at while the link comes down.
      beginDownload(source.probe.url);
    } else if (source.downloadId) {
      // Already here: it plays and scrubs at once, the way a link's file does
      // the moment its download finishes.
      playHeldVideo({ id: source.downloadId });
    }
    if (source.probe) paintLength(source.probe.duration_sec); else clearLength();
    $("projectError").textContent = "";
    $("projectSaved").textContent = "";
    $("projectShowWrap").hidden = true;
    paintActions();
    // The dropdowns start on the saved defaults every time the dialog opens
    // (the Dub Agent may have changed them a moment ago), then the key-gated
    // options are greyed out. Not on a Settings save: that path must leave a
    // choice the user is in the middle of making alone.
    // Only for the dialog the erase screen puts back (`fromErase`). A link
    // opened later carries a held video too, and must start on the defaults.
    const kept = source.fromErase ? choicesBeforeErase : null;
    choicesBeforeErase = null;
    startOnDefaults(kept);
    $("projectOverlay").classList.add("open");
  }

  // Closing throws the pending video away: the dialog IS the confirmation that a
  // video was accepted, so leaving one half-chosen behind would be a lie.
  function closeNewProject() {
    $("projectOverlay").classList.remove("open");
    // Nobody is watching the download any more. The fetch itself carries on in
    // the app -- pasting the same link again finds the file waiting.
    stopWatching();
    releaseProjectVideo();
    state.newProject = null;
    // The home screen forgets the source too: its error line, the file input
    // (otherwise re-picking the same file fires no change event) and the link
    // field with its card (the probe only runs on an `input` event, so a URL
    // left sitting there could never open the dialog again).
    onClosed();
  }
  $("projectOverlay").addEventListener("dismiss", closeNewProject);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("projectOverlay").classList.contains("open")) closeNewProject();
  });
  $("projectReplace").addEventListener("click", () => { closeNewProject(); onPickFile(); });

  // Start is wired here so the dialog owns every button inside it; what the
  // button does -- the job, the running screen, the top bar -- stays on the page.
  $("startBtn").addEventListener("click", () => { if (defaultsReady) onStart(); });

  // The file the last Save clip wrote, for the Show button beside its line.
  let savedClipPath = "";
  $("projectShow").addEventListener("click", () => { if (reveal && savedClipPath) reveal(savedClipPath); });

  // Save clip writes the part the handles have chosen (or the whole video)
  // into the Downloads folder as a file of its own. The dub is not involved:
  // for whoever came to cut a piece out of a link, this is the whole errand,
  // and the dialog stays open so they can cut another.
  $("saveClipBtn").addEventListener("click", async () => {
    const np = state.newProject || {};
    if (!np.downloadId) return;
    const btn = $("saveClipBtn");
    btn.textContent = t("Saving…");
    btn.disabled = true;
    $("projectError").textContent = "";
    $("projectSaved").textContent = "";
    $("projectShowWrap").hidden = true;
    try {
      const saved = await saveDownloadClip(np.downloadId, np.trim);
      const folder = downloadsLabel(saved.path, await pickedFolder()) || t("Downloads");
      $("projectSaved").textContent = t("Saved to {folder}", { folder });
      // Where it went, for the Show beside that line. Only the desktop app can
      // open a folder; in a browser the line says where and stops there.
      savedClipPath = saved.path || "";
      $("projectShowWrap").hidden = !reveal || !savedClipPath;
    } catch (e) {
      $("projectError").textContent = errorText(e);
    } finally {
      btn.textContent = t("Save clip");
      paintActions();
    }
  });

  // Erase subtitles hands the held video over by id -- the erasing screen
  // reads the same file, so nothing is fetched or copied again -- and this
  // dialog gets out of the way.
  $("eraseBtn").addEventListener("click", () => {
    const np = state.newProject || {};
    if (!np.downloadId) return;
    const v = $("projectVideo");
    choicesBeforeErase = takeChoices();
    onErase({
      downloadId: np.downloadId,
      title: np.probe ? np.probe.title : (np.file ? np.file.name : ""),
      duration_sec: Number.isFinite(v.duration) && v.duration
        ? v.duration : (np.probe ? np.probe.duration_sec : 0),
      // The part the handles kept goes with it. Without this a 10-second cut
      // of a 60-second video was erased in full -- six times the minutes, and
      // six times the video handed back.
      trim: np.trim || null,
    });
    closeNewProject();
  });

  // Default on the free way and every Perso dubbing go with auto-detect
  // speakers (design 5.2; owner, 2026-12-01): the field is out of sight
  // there, so a count kept in it for Advanced is not sent. Every Start reads
  // it here (readOptions, a draft's Start in ui/src/draftSetup.mjs; the
  // models dialog's restart is either).
  function numSpeakers() {
    if (preset === "basic" || $("dubModeSelect").value === "perso") return undefined;
    return $("numSpeakers").value ? Number($("numSpeakers").value) : undefined;
  }

  function readOptions() {
    // The dialog owns the source now: either a dropped file or a probed link.
    const np = state.newProject || {};
    return {
      video: np.file || null,
      sourceUrl: np.probe ? np.probe.url : null,
      // What the app is already holding, which the dub takes in place of both:
      // the link is fetched and the file copied by the time Start can be pressed.
      downloadId: np.downloadId || null,
      sourceLang: $("sourceLangSelect").value,
      targetLang: $("targetLangSelect").value,
      languages: currentLanguages(),
      sttEngine: $("sttSelect").value,
      sepEngine: $("sepSelect").value,
      dubMode: $("dubModeSelect").value,
      persoModel,
      qualityMode: $("qualitySelect").value,
      numSpeakers: numSpeakers(),
      translateEngine: $("translateSelect").value,
      ttsEngine: $("voiceSelect").value,
      // A link's title is only known here -- the probe already fetched it, while
      // the server learns nothing from downloading the video. Names the job's
      // folder, so send it along with the job. A held video brings its own name
      // the same way (the erase screen's result).
      project: np.probe ? np.probe.title : (np.title || undefined),
      // Subtitles the user supplied for the source language: the dub translates
      // these instead of transcribing the audio.
      // The part of the video the trim bar has selected, or null for all of it.
      trim: np.trim || null,
    };
  }

  return { openNewProject, closeNewProject, readOptions, loadSavedDefaults,
           releaseProjectVideo,
           // Borrowed by a draft's Dubbing tab (ui/src/draftSetup.mjs): the
           // language list its own Start button must resolve targetLangSelect's
           // value against, and the block of controls itself.
           // ...and the Perso voice model its row has selected.
           currentLanguages, persoModel: (id) => modelFor(id), moveOptionsInto, startOnDefaults,
           // ...and the languages picked, the first the dropdown's.
           selectedTargets: () => [...targets],
           // ...and the voice and translator each of them is sent with.
           choicesFor,
           // ...and the choices on screen, which a kept draft keeps as its own (ui/src/app.mjs rememberDraft).
           takeChoices, sttPicked: () => sttByHand, voicePicked: () => !!pickedVoice,
           // ...and the voice following the language again once the model rows change.
           followVoice: () => { followVoice(); paintPreset(); },
           // ...and the model a Start sends: the one picked, or the plan's
           // default once the plan is known; else none, and the server picks
           // from its own read of the plan (app/dub_launch.py run_cloud_dub),
           // since Lite sent to a Free plan as if picked is refused.
           sentModel: (id) => (modelChosen || persoSpace() ? modelFor(id) : null),
           // ...and the repaint of the model row and targets once the workspace's plan is read.
           refillTargetLanguages,
           // ...and the speaker count a Start sends (auto-detect under Default).
           numSpeakers,
           // ...and whether the starting choices have settled: a draft's Start waits for them too.
           defaultsReady: () => defaultsReady,
           // ...and whether Default is on, with the repaint of its sentences.
           onDefault, paintPreset };
}
