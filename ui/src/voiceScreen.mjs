// Voice maker, on the screen "Text to Speech" as the web service names it (owner, 2026-12-17). Before there are lines:
// the words (#voiceText), and under them one row of what says them (#voiceLang, #voiceModel, #voiceVoiceBtn opening
// #voiceVoices) beside Make; the mood is behind Advanced (#voiceAdv). Once made (owner, 2026-12-08, layout A): the
// lines on the left (#voiceLines), the voice that says them on the right. Make all (#voiceMake) speaks every
// line that is not made from its words in that voice; a line is heard, changed
// and made again by itself; the whole is saved as wav or mp3.
//
// Three models (owner, 2026-12-18): two on this computer, free, and Perso's own, paid with credits, whose voices
// are Perso's list for the language and which acts audio tags ("[laughs]", "[whispers]") written in a sentence.
// What Perso's takes is asked of Perso and said on the button that makes, before it is pressed.
//
// The server keeps the job (app/api/voice.py, kind "voice"); this page asks it
// once a second while lines are being made.
import { languageName, t } from "./i18n.mjs";
import { errorText, escapeHtml, fmtLength, serverText } from "./format.mjs";
import { perso } from "./icons.mjs";
import { refusedProps, modelWord } from "./dubTrack.mjs";
import { voiceEnded, voiceProps } from "./jobWatch.mjs";
import { countedOnce } from "./reportedOnce.mjs";

// The work screen's own play mark (scriptTable.mjs), not a letter: a "▶" is drawn by whatever font the computer has.
const PLAY_ICON = perso("play", 14);
// How many times as fast a line is heard, to press: a block's end dragged line by line is many hands (owner, 2026-12-09).
export const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
// One of Perso's voices is its number: the name after it is Perso's to change, and a script made under an older
// name still shows which voice it has ("19:Jessica" and "19:Jessica - Playful, Bright, Warm").
const sameVoice = (a, b) => a === b || (/^\d+:/.test(a || "") && /^\d+:/.test(b || "") && parseInt(a, 10) === parseInt(b, 10));

/** A voice's name on the screen: Supertonic's F1..M5 as "Female 1", a Qwen
 *  voice by its name and the language it grew up in. */
export function voiceLabel(model, voice) {
  if (!voice) return "";
  // One of Perso's: "19:Jessica Anne Bogart", and whether it is a woman's or a man's when its list is read.
  const p = /^\d+:(.+)$/.exec(voice);
  const gender = p && ((model.people || {})[voice] || {}).gender;
  if (p) return gender ? `${p[1]} · ${t(gender === "female" ? "Female" : "Male")}` : p[1];
  const m = /^([FM])(\d)$/.exec(voice);
  if (m) return t(m[1] === "F" ? "Female {n}" : "Male {n}", { n: m[2] });
  const name = voice.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  const native = (model.native || {})[voice];
  // The model's own English name for it: languageName gives back what it was handed on an English screen ("Ryan · en").
  const english = ((model.languages || []).find((l) => l.code === native) || {}).name || native;
  return native ? `${name} · ${languageName(native, english)}` : name;
}

/** The voice a model starts on for a language: one that grew up in it, else its first. */
export function firstVoice(model, language) {
  return model.voices.find((v) => (model.native || {})[v] === language) || model.voices[0] || "";
}

/** A saved file as the words under the script: its name and the folder it went to. */
export function savedWords(path) {
  const parts = path.split(/[\\/]/), name = parts.pop(), at = parts.lastIndexOf("Downloads");
  // Inside Downloads the folder reads as the download window writes it ("Downloads / day"), not as a path with the person's own name in it.
  return t("Saved {name} to {folder}", { name, folder: at < 0 ? path.slice(0, -name.length - 1) : parts.slice(at).join(" / ") });
}

const RUNNING = ["queued", "running", "cancelling"];
// What a free model is like, not its name or a grade: "High quality" beside the paid "High quality" was one too many (owner, 2026-12-18).
const MODEL_WORD = { supertonic: "Fast model", custom: "Natural model" };
// The audio tags Perso's own examples use (its /tts/examples, 2026-12-18), with the word the screen says for each.
export const TAGS = [["[laughs]", "Laughs"], ["[whispers]", "Whispers"], ["[excited]", "Excited"], ["[applause]", "Applause"], ["[short pause]", "Short pause"]];
const letters = (text) => [...text].length;   // as the server counts them
// A mood as the screen names it; the model is told in English by the server (app/voice_maker.py MOODS).
const MOOD_WORD = { "": "None", bright: "Bright", lively: "Lively", whisper: "Whisper", playful: "Playful", sad: "Sad" };

/**
 * @param {object} deps
 * @param {(id: string) => any} deps.$
 * @param {(detail: object, retry: () => void) => void} deps.needModels  the download dialog, then `retry`
 * @param {((path: string) => void) | null} deps.reveal  show a saved file in its folder
 * @param {(name: string, props?: object) => void} deps.record
 * @param {(jobId: string) => void} [deps.onTimeline]  open a voice that has a video on the work screen, its lines on the timeline
 * @param {typeof fetch} [deps.fetch]
 * @param {(fn: () => void, ms: number) => unknown} [deps.later]
 * @param {{src: string, play: () => unknown} | null} [deps.player]  what plays a line and a voice's sample; an Audio when none is given
 * @param {() => number} [deps.now]
 * @param {{getItem: (k: string) => string | null, setItem: (k: string, v: string) => void} | null} [deps.store]  where this computer's pace is kept
 */
export function initVoiceScreen({ $, needModels, reveal, record, onTimeline = () => {}, fetch = globalThis.fetch, later = setTimeout, player = null,
  now = Date.now, store = globalThis.window ? globalThis.localStorage : null }) {
  let models = [];
  let model = null, language = "", voice = "";
  let job = null;
  let saved = "";
  let at = 0;      // the line whose mood the side shows and sets; 0: no script made yet
  let mood = "";   // every line's mood in a script not made yet
  let adv = false; // Advanced is open: the mood of a script not made yet is seen (the web service keeps it folded)
  // Perso's model: the credits Perso said a number of characters takes (null: it did not say), and what it said
  // the words in the box take. Asked again for each number; never worked out here (owner, 2026-12-18).
  const prices = new Map();
  let boxPrice = null, asked = 0;
  let quoted = null;        // what Perso quoted for the run begun by Make all, said on its end
  let toTimeline = false;   // a video was just added: the work screen opens when its speech is taken out
  // The review of 2026-12-12: answers were drawn whatever script was on the page by then, and nothing held a second press.
  let shownId = null;       // the job the page follows: an answer for another one is not drawn over it
  let asking = false;       // Make is out: a second press is not a second project
  const out = new Map();    // the changes not answered yet, each with the words said while it is out (act)
  const doc = globalThis.document;
  const shown = () => !$("homePageVoice").hidden && (!doc || doc.body.dataset.screen === "home");
  // A press under way lands on the button it began on: an answer that draws the list again between its down and its up
  // took the button from under it. Changing a line's words and pressing its Make again did nothing (Mac, 2026-12-12).
  let down = false;
  if (doc) for (const [name, is] of [["pointerdown", true], ["pointerup", false], ["pointercancel", false]]) doc.addEventListener(name, () => { down = is; }, true);
  // Or its cancel, or 0.6 s: a dropdown's list takes the pointerup, and the answer to its choice waited for the next press.
  const lifted = () => (down ? new Promise((done) => {
    const go = () => { down = false; later(done, 0); };
    for (const name of ["pointerup", "pointercancel"]) doc.addEventListener(name, go, { once: true, capture: true });
    later(go, 600);
  }) : null);
  // The wait is told (owner, 2026-12-09: a user has to know it is slow). Seconds a letter, as this computer made them
  // last time with this model in this language: the high-quality model is a minute a long line on a Mac and far more on a CPU.
  // {at, letters, done, pace, first}: when the last line was made (or the run begun), the letters there were to make and
  // those made, and seconds a letter: this computer's the last time, then each line's own as it is made.
  let run = null;
  const paceKey = () => `voicePace:${job.voice_model}:${job.language_code}`;
  const unmade = () => job.lines.filter((r) => !r.made).reduce((n, r) => n + r.text.length, 0);
  const wait = (letters, pace) => (pace && letters ? " · " + t("about {time} left", { time: fmtLength(Math.ceil(pace * letters)) }) : "");
  const keptPace = () => Number(store && store.getItem(paceKey())) || 0;
  // The letters still to make at the pace of the line made last (before the first, the pace kept from the last run), less
  // the time gone since: it counts down while a line is made. Nothing once the guess is used up, rather than a second left for a minute.
  const timeLeft = () => { const s = run && run.pace ? run.pace * (run.letters - run.done) - (now() - run.at) / 1000 : 0; return s >= 1 ? wait(1, Math.ceil(s)) : ""; };
  // Made at its first sound: the page's start has no need of it. One sound at a time: a line (or a
  // voice's sample) stops the whole, and the whole stops a line (owner, 2026-12-09).
  // The button that sounds now ("line:2" or "voice:sohee") is the primary colour with a white play mark: without a
  // sign nothing said it was playing (owner, 2026-12-09).
  let playing = "";
  const playMark = (key) => `class="voice-play${playing === key ? " playing" : ""}" data-key="${escapeHtml(key)}" aria-pressed="${playing === key}"`;
  // Its button alone: a list drawn again would take the place from the box being typed in.
  function mark(key) {
    playing = key;
    for (const box of ["voiceLines", "voiceVoices"]) for (const b of $(box).querySelectorAll?.(".voice-play") || []) {
      const on = b.dataset.key === key;
      b.classList.toggle("playing", on); b.setAttribute("aria-pressed", String(on));
    }
  }
  const stop = () => { if (player) player.pause(); mark(""); };
  const sound = (src, key) => {
    player = player || new Audio();
    player.onended = () => mark("");
    // A pause that comes late, from the sound this one took the place of, is not this one's.
    player.onpause = () => { if (player.paused) mark(""); };
    $("voiceAudio").pause(); player.src = src; player.play(); mark(key);
  };
  // Leaving the page leaves no sound behind: it went on under the work screen's video (measured 2026-12-09).
  const quiet = () => { stop(); $("voiceAudio").pause(); };
  if (globalThis.MutationObserver && globalThis.document) {
    const gone = new MutationObserver(() => { if ($("homePageVoice").hidden || document.body.dataset.screen !== "home") quiet(); });
    gone.observe($("homePageVoice"), { attributes: true, attributeFilter: ["hidden"] });
    gone.observe(document.body, { attributes: true, attributeFilter: ["data-screen"] });
  }

  async function call(path, method = "GET", body) {
    const res = await fetch(path, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    if (res.ok) return res;
    const detail = (await res.json().catch(() => ({}))).detail;
    const e = new Error(typeof detail === "string" ? detail : t("Could not make the voice."));
    throw Object.assign(e, { status: res.status, detail });
  }
  // What went wrong goes through errorText: a request that never reached the app read "Failed to fetch" here,
  // the browser's own words (Windows, 2026-12-17).
  const say = (words) => { $("voiceError").textContent = words || ""; };
  // A model that is not on this computer yet: the download dialog, and the same press again after it.
  const refused = (e, again) => (e.status === 409 && e.detail && e.detail.missing ? needModels(e.detail, again) : say(errorText(e)));
  const setting = () => ({ model: model.id, voice, language });
  // The steps in the charts (events.mjs): a run begun, a Start the app turned away (why, never its words), a line made
  // inside its request, a file saved. The end of a run is ui/src/jobWatch.mjs voiceEnded, shared with the list's watch.
  const started = () => record("tool_started", { tool: "voice", from: "voice", ...voiceProps(job || {}) });
  const notStarted = (e) => record("tool_not_started", { tool: "voice", from: "voice", reason: refusedProps(e, serverText(e)).reason });
  const reasonOf = (e) => (e && e.status >= 500 ? "engine-500" : e instanceof TypeError ? "network" : "unknown");
  const lineMade = (n, failed) => {
    const words = (((job && job.lines) || [])[n - 1] || {}).text || "", spent = model.paid ? prices.get(letters(words)) : null;
    record("lines_remade", { what: "voice", mode: model.paid ? "perso" : "local", lines: 1, outcome: failed ? "failed" : "done",
      ...(failed ? { reason: reasonOf(failed) } : {}), voice: modelWord(model.id), ...(!failed && spent > 0 ? { credits: Math.round(spent) } : {}) });
  };
  const running = () => !!job && RUNNING.includes(job.status);
  const changed = () => !!job && (job.voice_model !== model.id || job.voice_name !== voice || job.language_code !== language);
  // A script made with the model on screen: a voice pressed is the voice of the line last touched (up to five in a
  // script, owner 2026-12-09). Before there are lines, or under another model, it is the voice of the whole script.
  const byLine = () => !!job && job.voice_model === model.id;
  const voiceNow = () => (byLine() ? (job.lines[at - 1] || {}).voice || job.voice_name : voice);

  const owedLetters = () => (model.paid && job ? job.lines.filter((row) => !row.made || changed()).reduce((n, row) => n + letters(row.text), 0) : 0);
  // What the lines to make take, for Perso's model: every number not asked yet in one request, then drawn.
  async function quote(body) {
    try {
      const answer = await (await call("/api/voice/perso/quote", "POST", body)).json();
      for (const [n, credits] of Object.entries(answer.credits)) prices.set(Number(n), credits);
      return answer;
    } catch (e) {
      for (const n of body.chars || []) prices.set(n, null);   // not asked over and over
      say(errorText(e));
      return null;
    }
  }
  const credits = (n) => (n != null ? ` (${t("{n} credits", { n })})` : "");
  // The words in the box, as the lines they would become: asked when they or the model change.
  async function price() {
    const mine = ++asked;
    boxPrice = null;
    const text = $("voiceText").value;
    const answer = model.paid && !job && text.trim() ? await quote({ text }) : null;
    if (mine !== asked) return;
    boxPrice = answer ? answer.credits[answer.chars] ?? null : null;
    paint();
  }
  // Perso's voices for the language on screen: read from Perso when the model or the language is chosen.
  async function fill() {
    const lang = language;
    try {
      const list = (await (await call(`/api/voice/perso/voices?language=${lang}`)).json()).voices;
      if (!model.paid || language !== lang) return;
      model.voices = list.map((v) => v.id);
      model.people = Object.fromEntries(list.map((v) => [v.id, v]));
      // A script's own voice stays (it may be of another language's list); another model's is not one of Perso's. With
      // no script yet the voice is one this language has: Thai kept Hindi's first, which its nine do not have (Mac, 2026-12-18).
      if (!/^\d+:/.test(voice) || (!job && !model.voices.some((v) => sameVoice(v, voice)))) voice = model.voices[0] || "";
    } catch (e) { say(errorText(e)); }
    paintSide();
    paint();
  }

  function paintSide() {
    // Every model in the one list, Perso's by its name (owner, 2026-12-23).
    $("voiceModel").innerHTML = models.map((m) =>
      `<option value="${m.id}"${m === model ? " selected" : ""}>${escapeHtml(t(MODEL_WORD[m.id] || m.name))}</option>`).join("");
    $("voiceTags").innerHTML = `<span>${escapeHtml(t("Audio tags"))}</span>` + TAGS.map(([tag, word]) =>
      `<button type="button" data-tag="${tag}" data-press="voice_tag_${tag.replace(/\W+/g, "")}">${escapeHtml(t(word))} <code>${tag}</code></button>`).join("");
    $("voiceLang").innerHTML = model.languages.map((l) =>
      `<option value="${l.code}"${l.code === language ? " selected" : ""}>${escapeHtml(languageName(l.code, l.name))}</option>`).join("");
    // A list as long as Perso's (316 for Korean) is looked through by name.
    $("voiceFind").hidden = model.voices.length <= 20;
    $("voiceFind").value = "";
    $("voiceVoices").innerHTML = model.voices.map((v) =>
      `<div class="voice-voice${sameVoice(v, voiceNow()) ? " on" : ""}" data-voice="${escapeHtml(v)}" data-press="voice_pick" role="button" tabindex="0">`
      + `<button type="button" ${playMark("voice:" + v)} data-sample="${escapeHtml(v)}" data-press="voice_sample" aria-label="${escapeHtml(t("Play"))}">${PLAY_ICON}</button>${escapeHtml(voiceLabel(model, v))}</div>`).join("");
    $("voiceVoiceBtn").textContent = voiceLabel(model, voice);
    // Said where the model is chosen (owner, 2026-12-18): Perso's acts audio tags, the ones on this computer leave them out.
    $("voiceNote").textContent = model.paid
      ? t("Made by Perso, with credits.") + " " + t("Put an audio tag such as [laughs] or [whispers] in a sentence, and it is read laughing or whispering.")
      : t("Made on this computer, free.") + (model.id === "custom" ? " " + t("The natural model takes much longer than the fast one.") : "")
        + (model.ready ? "" : " " + t("The model ({size} GB) is downloaded once.", { size: (model.bytes / 1e9).toFixed(1) }))
        + " " + t("Laughing and whispering with audio tags is only in {model}. Here the tags are left out.", { model: (models.find((m) => m.paid) || {}).name || "Perso" });
  }

  // The mood of the line that was last touched (Perso's TTS plan: per sentence, or all at once), for a model that has moods.
  function paintMood() {
    const moods = model.moods || [];
    const now = job ? (job.lines[at - 1] || {}).mood || "" : mood;
    $("voiceMoodBox").hidden = !moods.length || (!job && !adv);
    $("voiceAdv").hidden = !!job || !moods.length;
    $("voiceAdv").setAttribute("aria-expanded", String(adv));
    $("voiceMoodAt").textContent = job && moods.length ? t("Line {n}", { n: at }) : "";
    $("voiceMoods").innerHTML = ["", ...moods].map((m) =>
      `<button type="button" class="${m === now ? "on" : ""}" data-mood="${m}" data-press="voice_mood_${m || "none"}"${running() ? " disabled" : ""}>${escapeHtml(t(MOOD_WORD[m] || m))}</button>`).join("");
    $("voiceMoodAll").hidden = !job || running();
    // The speed of that same line: of a take, so only once there are lines, and with either model.
    const speed = (job && (job.lines[at - 1] || {}).speed) || 1;
    $("voiceSpeedBox").hidden = !job;
    $("voiceSpeedAt").textContent = job ? t("Line {n}", { n: at }) : "";
    $("voiceSpeeds").innerHTML = SPEEDS.map((s) =>
      `<button type="button" class="${s === speed ? "on" : ""}" data-speed="${s}" data-press="voice_speed_${s}"${running() ? " disabled" : ""}>${s}×</button>`).join("");
    $("voiceSpeedAll").hidden = running();
    for (const row of $("voiceLines").querySelectorAll?.("[data-n]") || []) row.classList.toggle("at", Number(row.dataset.n) === at);
    // And its voice.
    $("voiceVoiceAt").textContent = byLine() ? t("Line {n}", { n: at }) : "";
    $("voiceVoiceAll").hidden = !byLine() || running();
    for (const v of $("voiceVoices").querySelectorAll?.("[data-voice]") || []) v.classList.toggle("on", sameVoice(v.dataset.voice, voiceNow()));
  }

  // typed: the words in the box the caret is in are kept (not after a refusal: the box shows what the app has).
  function paint(typed = true) {
    const lines = job ? job.lines : [];
    const busy = running();
    // The box the caret is in keeps it, and what is typed there, through the list drawn again.
    const box = doc && doc.activeElement && doc.activeElement.matches("#voiceLines input") ? doc.activeElement : null;
    const held = box && { n: box.closest("[data-n]").dataset.n, value: box.value, at: box.selectionStart };
    at = job ? Math.min(Math.max(at, 1), lines.length) : 0;
    $("voiceText").hidden = !!job;
    $("voiceTags").hidden = !!job || !model.paid;
    // Perso's model: what each button that makes takes, asked once for the numbers not known yet.
    const owed = owedLetters();
    const unknown = model.paid && job && !busy ? [...new Set([owed, ...lines.map((row) => letters(row.text))])].filter((n) => n && !prices.has(n)) : [];
    if (unknown.length) { for (const n of unknown) prices.set(n, null); quote({ chars: unknown }).then(() => paint()); }
    $("voiceMake").textContent = t("Make all") + credits(model.paid ? (job ? prices.get(owed) : boxPrice) : null);
    // The voices open over their button before there are lines, and are the side's own list after.
    if (job) $("voiceVoicePop").removeAttribute("popover"); else $("voiceVoicePop").setAttribute("popover", "");
    $("voiceLines").hidden = !job;
    $("voiceNew").hidden = !job || busy;
    $("voiceOpenLabel").hidden = !!job;
    $("voiceCount").textContent = job ? t("{n} lines", { n: lines.length }) + (job.seconds ? " · " + fmtLength(job.seconds) : "") : "";
    // Who says each line, once more than one does.
    const several = byLine() && new Set(lines.map((row) => row.voice)).size > 1;
    $("voiceLines").innerHTML = lines.map((row) => {
      const stale = !busy && (row.stale || (row.made && changed()));
      return `<div class="voice-row${stale ? " stale" : ""}" data-n="${row.n}">`
        + `<button type="button" ${playMark("line:" + row.n)} data-press="voice_line_play" aria-label="${escapeHtml(t("Play"))}"${row.made ? "" : " disabled"}>${PLAY_ICON}</button>`
        + `<input type="text" maxlength="200" value="${escapeHtml(row.text)}" aria-label="${escapeHtml(t("Script"))}" data-press="voice_line_text"${busy ? " disabled" : ""}>`
        + `<span class="voice-len">${row.seconds ? fmtLength(row.seconds) : ""}</span>`
        + `<button type="button" class="home-sbtn" data-make data-press="voice_line_make"${busy ? " disabled" : ""}>${escapeHtml(t(row.made || row.stale ? "Make again" : "Make") + credits(model.paid ? prices.get(letters(row.text)) : null))}</button>`
        + (stale || several || (row.speed || 1) !== 1 || (row.mood && (model.moods || []).includes(row.mood)) ? `<small>${escapeHtml([several && voiceLabel(model, row.voice), row.mood && (model.moods || []).includes(row.mood) && t(MOOD_WORD[row.mood]),
          (row.speed || 1) !== 1 && `${row.speed}×`, stale && t("The words or the voice changed. Make it again to hear it.")].filter(Boolean).join(" · "))}</small>` : "")
        + "</div>";
    }).join("");
    const again = held && $("voiceLines").querySelector(`[data-n="${held.n}"] input:not([disabled])`);
    if (again) { if (typed) again.value = held.value; again.focus(); again.setSelectionRange(held.at, held.at); }
    const done = lines.filter((row) => row.made).length;
    // Every line made and still busy: the video's speech is being taken out, then the voice laid onto it.
    // The words of a change still out on this script (a line being made inside its request), not on another one's page.
    const told = job ? ([...out].find(([key, words]) => words && key.startsWith(`/api/voice/${job.id}/`)) || [])[1] : "";
    // The Save buttons are not there while a line or the voice has changed: said where they were (checklist K62).
    const changedLines = !busy && lines.some((row) => row.stale || (row.made && changed()));
    $("voiceState").textContent = !busy ? told || (changedLines ? t("Make it again to save it.") : "") : done < lines.length || !job.video_name ? `${t("Making…")} ${done}/${lines.length}${timeLeft()}`
      : t(job.separating ? "Taking the speech out of the video…" : "Adding the video…");
    $("voiceMake").hidden = busy;
    $("voiceStop").hidden = !busy;
    const whole = !!job && !busy && !!job.seconds && !changed();
    $("voiceAudio").hidden = !whole;
    // The length in the address: a whole made again is another sound under the same name.
    const src = whole ? `/api/voice/${job.id}/audio?s=${job.seconds}` : "";
    if ($("voiceAudio").getAttribute("src") !== src) { if (src) $("voiceAudio").setAttribute("src", src); else $("voiceAudio").removeAttribute("src"); }
    for (const [id, fmt] of [["voiceSaveWav", "wav"], ["voiceSaveMp3", "mp3"]]) {
      $(id).hidden = !whole;
      $(id).textContent = `${t("Save")} ${fmt}`;
    }
    // A whole voice goes onto a video; one that has a video is moved on the timeline (the work screen).
    $("voiceVideoLabel").hidden = !whole;
    $("voiceVideoWord").textContent = t(job && job.video_name ? "Change the video" : "Put on a video");
    $("voiceTimeline").hidden = $("voiceSoundRow").hidden = !whole || !job.video_name;
    $("voiceSound").value = (job && job.video_sound) || "background";
    $("voiceSaved").hidden = !saved;
    $("voiceSaved").textContent = saved ? savedWords(saved) : "";
    // "interrupted" is the record's word for the app closing on a running job (app/jobs.py): the page showed the word itself.
    if (job && job.status === "error") say(job.error === "interrupted" ? t("The app was closed before this finished. Press again to go on.") : job.error_shown || job.error || t("Could not make the voice."));
    paintMood();
  }

  // The job as the server has it now; asked again in a second while its lines are being made.
  async function load(jid) {
    const was = running() && job.id === jid;
    const answer = await (await call(`/api/voice/${jid}`)).json();
    if (shownId !== jid) return;
    job = answer;
    if (!was && running()) run = { at: now(), letters: unmade(), done: 0, pace: keptPace() };
    const done = run ? run.letters - unmade() : 0;
    // The first line carries the model's loading (36 s said for 9 on Windows, 2026-12-11): it is the pace only when
    // nothing else is known, and never the one kept.
    if (run && done > run.done) {
      run.first = !run.done;
      if (run.done || !run.pace) run.pace = (now() - run.at) / 1000 / (done - run.done);
      run.done = done; run.at = now();
    }
    // Kept when the last line is made, not when the job ends: taking the speech out of a video is not making a voice.
    if (run && run.letters && !unmade()) { if (store && run.pace && !run.first) store.setItem(paceKey(), String(run.pace)); run = null; }
    if (!running()) run = null;
    // The same end the list's watch tells (ui/src/jobWatch.mjs countEnded): whichever sees it first says it, once.
    if (was && !running()) { void voiceEnded(job, { shell: globalThis.window?.persodubShell, countedOnce, record, credits: quoted }); quoted = null; }
    paint();
    if (running()) later(() => { if (shownId === jid) load(jid).catch((e) => say(errorText(e))); }, 1000);
    // Not from another screen: the work screen opening by itself minutes later cleared a draft being set up there.
    else if (was && toTimeline) { toTimeline = false; if (job.status === "done" && shown()) onTimeline(jid); }
  }

  async function make() {
    if (asking) return;
    asking = true;
    say("");
    saved = "";
    try {
      let jid;
      try {
        // Shown while the app's own server was not answering, the screen has no model yet: asked for again here,
        // so the press is turned away in the page's words and leaves its step (Windows, 2026-12-20: a bare
        // "Cannot read properties of null (reading 'paid')" under the button, and no step).
        if (!model) await start();
        quoted = model.paid ? (job ? prices.get(owedLetters()) : boxPrice) : null;
        if (job) await call(`/api/voice/${job.id}/make`, "POST", setting());
        jid = job ? job.id : (await (await call("/api/voice", "POST", { text: $("voiceText").value, ...setting(), ...(mood ? { mood } : {}) })).json()).job_id;
      } catch (e) { notStarted(e); throw e; }
      shownId = jid;
      // Said once the script is read back: its lines are counted there, and the run's own end comes a poll later.
      try { await load(jid); } finally { started(); }
      start();   // the model may have been downloaded on the way: the note under the voices says so no longer
    } catch (e) { refused(e, make); } finally { asking = false; }
  }

  // The changes not answered yet (the same one pressed twice goes once), each with the words said while it is out.
  // True when it was answered.
  async function act(path, method, body, again, words = "", ends = {}) {
    const key = path + JSON.stringify(body), id = job.id;
    if (out.has(key)) return false;
    out.set(key, words);
    say("");
    if (words) $("voiceState").textContent = words;
    try {
      const answer = await (await call(path, method, body)).json();
      ends.ok?.();
      await lifted();
      out.delete(key);
      if (shownId !== id) return false;
      job = answer;
      paint();
      // The video's speech is being taken out: followed as lines being made are, and counted as a run begun.
      if (running()) { started(); await load(id); }
      return true;
    } catch (e) {
      ends.fail?.(e);
      out.delete(key);
      if (shownId !== id) return false;
      // Drawn as the app has it: "Making…" did not stay beside the refusal, nor words that were refused in their box.
      toTimeline = false;
      paint(false);
      refused(e, again);
      return false;
    }
  }
  // One line is made inside its request: nothing on the screen moved meanwhile, a minute for a long line.
  // Said until it is answered: the answer to words changed a moment before is drawn meanwhile, and wiped it.
  // Under another model or voice than the script's, the one on screen goes with it: the line came back in the old
  // model and still read "changed" (checklist K61, 2026-12-19).
  const makeLine = (n) => act(`/api/voice/${job.id}/lines/${n}/make`, "POST", changed() ? setting() : undefined, () => makeLine(n), t("Making…") + wait(job.lines[n - 1].text.length, keptPace()),
    { ok: () => lineMade(n), fail: (e) => lineMade(n, e) });

  async function sample(v) {
    say("");
    // One of Perso's is heard by Perso's own sample: a few words in it would take credits.
    const kept = ((model.people || {})[v] || {}).sample;
    if (model.paid) { if (kept) sound(kept, "voice:" + v); return; }
    const text = job ? job.lines[0].text : $("voiceText").value.trim();
    if (!text) { say(t("Write something to make a voice from.")); return; }
    try {
      const blob = await (await call("/api/voice/preview", "POST", { text, model: model.id, voice: v, language })).blob();
      if (shown()) sound(URL.createObjectURL(blob), "voice:" + v);   // not over the screen gone to meanwhile
    } catch (e) { refused(e, () => sample(v)); }
  }

  async function save(audio) {
    say("");
    record("tool_started", { tool: "export", from: "voice", files: 1 });
    try {
      saved = (await (await call(`/api/voice/${job.id}/save`, "POST", { audio })).json()).path;
      record("tool_finished", { tool: "export", outcome: "done", files: 1 });
      paint();
    } catch (e) { record("tool_finished", { tool: "export", outcome: "failed", files: 0 }); say(errorText(e)); }
  }

  function pick(next) {
    // The run goes on as it was asked: the page said the fast model while the high-quality one made every line (Windows, 2026-12-12).
    if (running()) { paintSide(); return; }
    if (next.model) {
      model = models.find((m) => m.id === next.model) || model;
      if (!model.languages.some((l) => l.code === language)) language = model.languages[0].code;
      // Back on the script's own model: its voice and language, not the model's first (every line read "changed").
      if (job && job.voice_model === model.id) { voice = job.voice_name; language = job.language_code; } else voice = firstVoice(model, language);
    }
    if (next.language) { language = next.language; if (!job) voice = firstVoice(model, language); }
    if (next.voice) voice = next.voice;
    paintSide();
    paint();
    if (model.paid && (next.model || next.language)) fill();
    if (next.model) price();
  }

  $("voiceMake").addEventListener("click", make);
  $("voiceStop").addEventListener("click", () => call(`/api/dub/jobs/${job.id}/cancel`, "POST").catch((e) => say(errorText(e))));
  $("voiceSaveWav").addEventListener("click", () => save("wav"));
  $("voiceSaveMp3").addEventListener("click", () => save("mp3"));
  $("voiceSaved").addEventListener("click", () => { if (reveal && saved) reveal(saved); });
  // Put on a video (owner, 2026-12-21): the video is brought in as on the Dubbing page (a file, or a link) and
  // shown, and what stays of its own sound is chosen, before anything begins. The file picker opened bare and
  // the video's speech was taken out without a word.
  let picked = null;        // { file } or { url }: the video the window shows
  let probe = 0;            // which reading of the link field is the current one
  const putLinkCard = (words, bad) => {
    $("voicePutLinkCard").hidden = !words;
    $("voicePutLinkCard").classList.toggle("error", !!bad);
    $("voicePutLinkCard").textContent = words || "";
  };
  function showPicked(next) {
    const video = $("voicePutVideo");
    if (picked && picked.src) URL.revokeObjectURL(picked.src);
    picked = next;
    probe += 1;
    $("voicePutPick").hidden = !!picked;
    $("voicePutChosen").hidden = !picked;
    $("voicePutGo").disabled = !picked;
    $("voicePutDur").textContent = picked && picked.seconds ? fmtLength(picked.seconds) : "";
    $("voicePutName").textContent = picked ? picked.name : "";
    video.hidden = !picked || !picked.src;
    $("voicePutThumb").hidden = !picked || !picked.thumb;
    if (picked && picked.src) video.setAttribute("src", picked.src); else video.removeAttribute("src");
    if (picked && picked.thumb) $("voicePutThumb").setAttribute("src", picked.thumb); else $("voicePutThumb").removeAttribute("src");
    if (!picked) { $("voicePutLink").value = ""; putLinkCard(""); }
  }
  const putTab = (url) => {
    $("voicePutTabFile").classList.toggle("on", !url);
    $("voicePutTabUrl").classList.toggle("on", url);
    $("voicePutZone").hidden = url;
    $("voicePutUrlBox").hidden = !url;
  };
  const closePut = () => { $("voicePutOverlay").classList.remove("open"); showPicked(null); };
  const pickFile = (file) => { if (file) showPicked({ file, name: file.name || "video.mp4", src: URL.createObjectURL(file) }); };
  $("voiceVideoLabel").addEventListener("click", () => {
    if (!job) return;
    showPicked(null);
    putTab(false);
    $("voicePutTitle").textContent = $("voicePutGo").textContent = $("voiceVideoWord").textContent;   // "Put on a video", or "Change the video"
    $(job.video_sound === "none" ? "voicePutNone" : "voicePutBg").checked = true;
    $("voicePutOverlay").classList.add("open");
  });
  $("voicePutTabFile").addEventListener("click", () => putTab(false));
  $("voicePutTabUrl").addEventListener("click", () => putTab(true));
  $("voicePutZone").addEventListener("click", (e) => { if (e.target !== $("voiceVideo")) $("voiceVideo").click(); });
  $("voicePutZone").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("voiceVideo").click(); } });
  for (const evt of ["dragenter", "dragover", "dragleave", "drop"]) {
    $("voicePutZone").addEventListener(evt, (e) => {
      e.preventDefault();
      $("voicePutZone").classList.toggle("drag-over", evt === "dragenter" || evt === "dragover");
      if (evt === "drop") pickFile(e.dataTransfer.files[0]);
    });
  }
  $("voiceVideo").addEventListener("change", (e) => { const file = e.target.files[0]; e.target.value = ""; pickFile(file); });
  // A file's length is the player's to say; one it cannot play (some mkv) is still put on, shown by its name.
  $("voicePutVideo").addEventListener("loadedmetadata", (e) => { if (Number.isFinite(e.target.duration)) $("voicePutDur").textContent = fmtLength(e.target.duration); });
  $("voicePutVideo").addEventListener("error", (e) => { e.target.hidden = true; });
  // The link is read as the Dubbing page reads one (seconds, nothing fetched); the video comes when it is put on.
  $("voicePutLink").addEventListener("input", () => {
    const url = $("voicePutLink").value.trim(), mine = ++probe;
    putLinkCard("");
    if (!/^https?:\/\/\S+$/.test(url)) return;
    putLinkCard(t("Reading the link…"));
    later(async () => {
      if (mine !== probe) return;
      try {
        const info = await (await call("/api/source/probe", "POST", { url })).json();
        if (mine === probe) showPicked({ url, name: info.title || url, seconds: info.duration_sec, thumb: info.thumbnail_url });
      } catch (e) { if (mine === probe) putLinkCard((e.detail && e.detail.message) || errorText(e), true); }
    }, 400);
  });
  $("voicePutLink").addEventListener("keydown", (e) => {
    const typed = $("voicePutLink").value.trim();
    if (e.key === "Enter" && typed && !/^https?:\/\/\S+$/.test(typed)) putLinkCard(t("That is not a link. Paste one that starts with https://"), true);
  });
  $("voicePutReplace").addEventListener("click", () => showPicked(null));
  // The corner X, Escape and a press outside all press Cancel (ui/src/escapeKey.mjs).
  $("voicePutCancel").addEventListener("click", closePut);
  $("voicePutGo").addEventListener("click", () => {
    const { file, url } = picked || {}, sound = $("voicePutNone").checked ? "none" : "background";
    if (!job || (!file && !url)) return;
    closePut();
    if (file) putFile(file, sound); else putLink(url, sound);
  });
  async function putFile(file, sound) {
    say("");
    $("voiceState").textContent = t("Adding the video…");
    try {
      const body = new FormData();
      body.append("video", file);
      body.append("sound", sound);
      const res = await fetch(`/api/voice/${job.id}/video`, { method: "POST", body });
      const answer = await res.json().catch(() => ({}));
      if (!res.ok) {
        const e = Object.assign(new Error(typeof answer.detail === "string" ? answer.detail : t("Could not make the voice.")), { status: res.status });
        notStarted(e);
        throw e;
      }
      if (shownId !== answer.id) return;
      job = answer;
      paint();
      if (!running()) { if (shown()) onTimeline(job.id); return; }
      // Its speech is being taken out first, minutes for a long video: followed here, then the work screen.
      toTimeline = true;
      started();
      await load(job.id);
    } catch (err) { toTimeline = false; paint(); say(errorText(err)); }
  }
  // A link's video comes to this computer first (app/api/downloads.py), said in the foot as it comes.
  async function putLink(url, sound) {
    const id = job.id, key = `/api/voice/${id}/link`;
    if (out.has(key)) return;
    const tell = (pct) => { out.set(key, t("Fetching the video · {pct}%", { pct })); if (shownId === id) paint(); };
    say("");
    tell(0);
    try {
      const { id: did } = await (await call("/api/downloads", "POST", { url })).json();
      for (;;) {
        const d = await (await call(`/api/downloads/${did}`)).json();
        if (d.status === "ready") { out.delete(key); if (shownId === id) await putThere({ video_path: d.path, sound }); return; }
        if (d.status === "failed") throw new Error(d.error || t("Could not fetch the video from this link. Paste it again in a moment, or drag the video file in."));
        tell(Math.round(d.percent || 0));
        await new Promise((r) => later(r, 1000));
      }
    } catch (e) {
      out.delete(key);
      notStarted(e);
      if (shownId === id) { paint(); say((e.detail && e.detail.message) || errorText(e)); }
    }
  }
  // Stopped (or failed) while its video's speech was taken out, the voice is not on the video yet: that is begun
  // again and followed to the work screen, as when the video was put on. The button did nothing (Windows, 2026-12-11).
  $("voiceTimeline").addEventListener("click", async () => {
    if (job.status === "done") { onTimeline(job.id); return; }
    putThere({ sound: $("voiceSound").value });
  });
  // On its video (or its sound changed), then to the work screen once the speech is out of the video's sound.
  async function putThere(body) {
    toTimeline = true;
    // Nothing was left to take out: the answer is the finished job, with no run to follow to its end. (A second
    // press while the first is out is not answered, and leaves the first to open the work screen.)
    if (await act(`/api/voice/${job.id}/place`, "POST", body, undefined, "", { fail: notStarted }) && toTimeline && !running()) {
      toTimeline = false;
      if (job && job.status === "done" && shown()) onTimeline(job.id);
    }
  }
  // What of the video's own sound stays under the voice: its background (the speech taken out), or none.
  $("voiceSound").addEventListener("change", (e) => act(`/api/voice/${job.id}/place`, "POST", { sound: e.target.value }, undefined, "", { fail: notStarted }));
  $("voiceAudio").addEventListener("play", stop);
  $("voiceNew").addEventListener("click", () => { job = null; shownId = null; toTimeline = false; saved = ""; $("voiceText").value = ""; say(""); paint(); });
  // A script file's words into the box. The app reads the file (srt, txt, md, docx: app/voice_maker.py script_text).
  $("voiceTxt").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    say("");
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/api/voice/script-file", { method: "POST", body });
      const answer = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof answer.detail === "string" ? answer.detail : t("Could not make the voice."));
      $("voiceText").value = answer.text;
      if (model.paid) price();   // Make says what these words take
    } catch (err) { say(errorText(err)); }
  });
  $("voiceLang").addEventListener("change", (e) => pick({ language: e.target.value }));
  $("voiceModel").addEventListener("change", (e) => pick({ model: e.target.value }));
  $("voiceVoices").addEventListener("click", (e) => {
    const s = e.target.closest("[data-sample]");
    if (s) { if (playing === s.dataset.key) stop(); else sample(s.dataset.sample); return; }
    const v = e.target.closest("[data-voice]");
    if (v && running()) return;   // the run's own voice: "still running" stayed under a run that was fine
    // The voice the line has already is not asked for again, nor its pace below: pressed twice, the second went
    // out once the first was answered (checklist K32, 2026-12-19).
    if (v && byLine()) { if (v.dataset.voice !== voiceNow()) act(`/api/voice/${job.id}/voice`, "PUT", { voice: v.dataset.voice, line: at }); }
    else if (v) { pick({ voice: v.dataset.voice }); if (!job) $("voiceVoicePop").hidePopover?.(); }
  });
  $("voiceAdv").addEventListener("click", () => { adv = !adv; paintMood(); });
  // A tag pressed goes into the words where the caret is.
  $("voiceTags").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tag]");
    if (!b) return;
    const box = $("voiceText");
    box.setRangeText(b.dataset.tag + " ", box.selectionStart, box.selectionEnd, "end");
    box.focus();
    price();
  });
  // Asked of Perso once the typing rests, not at every letter.
  $("voiceText").addEventListener("input", () => { const mine = ++asked; if (model.paid) later(() => { if (mine === asked) price(); }, 400); });
  $("voiceFind").addEventListener("input", (e) => {
    const word = e.target.value.trim().toLowerCase();
    for (const row of $("voiceVoices").querySelectorAll("[data-voice]")) row.hidden = !row.textContent.toLowerCase().includes(word);
  });
  $("voiceVoices").addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-voice]")) { e.preventDefault(); e.target.click(); } });
  $("voiceMoods").addEventListener("click", (e) => {
    const b = e.target.closest("[data-mood]");
    if (!b) return;
    if (job) act(`/api/voice/${job.id}/mood`, "PUT", { mood: b.dataset.mood || null, line: at });
    else { mood = b.dataset.mood; paintMood(); }
  });
  $("voiceMoodAll").addEventListener("click", () => act(`/api/voice/${job.id}/mood`, "PUT", { mood: job.lines[at - 1].mood || null }));
  $("voiceVoiceAll").addEventListener("click", () => act(`/api/voice/${job.id}/voice`, "PUT", { voice: voiceNow() }));
  $("voiceSpeeds").addEventListener("click", (e) => { const b = e.target.closest("[data-speed]"); if (b && Number(b.dataset.speed) !== ((job.lines[at - 1] || {}).speed || 1)) act(`/api/voice/${job.id}/speed`, "PUT", { speed: Number(b.dataset.speed), line: at }); });
  $("voiceSpeedAll").addEventListener("click", () => act(`/api/voice/${job.id}/speed`, "PUT", { speed: job.lines[at - 1].speed || 1 }));
  // The line last touched is the one the mood is of. Not painted whole: the box being typed in would lose its place.
  $("voiceLines").addEventListener("focusin", (e) => { const row = e.target.closest("[data-n]"); if (row) { at = Number(row.dataset.n); paintMood(); } });
  $("voiceLines").addEventListener("click", (e) => {
    const row = e.target.closest("[data-n]");
    if (!row || e.target.disabled) return;
    if (e.target.closest("[data-make]")) makeLine(Number(row.dataset.n));
    // Pressed while it sounds: it stops.
    else if (e.target.closest(".voice-play")) { const key = "line:" + row.dataset.n; if (playing === key) stop(); else sound(`/api/voice/${job.id}/lines/${row.dataset.n}/audio?t=${Date.now()}`, key); }
  });
  // A line's words are kept when its box is left (or Enter); its sound waits for Make again.
  // On leaving the box too: the list drawn again puts the typed words into a new box, and that box says no change
  // when it is left (the browser counts from the words a script put there), so they were never kept.
  for (const name of ["change", "focusout"]) $("voiceLines").addEventListener(name, (e) => {
    const row = e.target.closest("[data-n]");
    if (row && e.target.matches("input") && job && (job.lines[row.dataset.n - 1] || {}).text !== e.target.value) act(`/api/voice/${job.id}/lines/${row.dataset.n}`, "PUT", { text: e.target.value });
  });

  async function start(preferred = "en") {
    const first = !models.length;
    // Read at every showing: a model downloaded meanwhile no longer says it will be.
    models = (await (await call("/api/voice/models")).json()).models;
    model = (!first && models.find((m) => m.id === model.id)) || models[0];
    if (first) {
      language = model.languages.some((l) => l.code === preferred) ? preferred : model.languages[0].code;
      voice = firstVoice(model, language);
    }
    paintSide();
    paint();
    if (model.paid) await fill();
  }

  return {
    /** Every sound of the page stops. */
    quiet,
    /** The page is shown: its models are read once. `preferred` is the language to start on. */
    start,
    /** The open voice onto what job `from` made (an erase's erased video), its lines where they were, then the work screen. */
    putOn: (from) => putThere({ from_job: from }),
    /** A voice job opened from Projects: its script, and its voice on the right. */
    async open(jid) {
      await start();
      say("");
      saved = "";
      shownId = jid;
      toTimeline = false;   // the video being followed was another script's
      await load(jid);
      model = models.find((m) => m.id === job.voice_model) || model;
      language = job.language_code;
      voice = job.voice_name;
      paintSide();
      paint();
      if (model.paid) await fill();
    },
  };
}
