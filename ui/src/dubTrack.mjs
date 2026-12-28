// A dubbing's way through its stages, as the page sees it, for the product's
// charts (ui/src/events.mjs record): dub_stage as a stage starts and as it
// ends, done or failed, with the seconds in between, read off every job record
// the page gets -- the open dubbing's every poll, and Home's Up next card,
// which asks after the one running. A stage the page did not see start has no
// seconds. Stop dubbing is dub_cancelled, on the stage it was on. How a
// dubbing ended is the shell's dub_finished (desktop/src/usageIpc.js).
import { STAGES } from "./dubApi.mjs";
import { record as recordStep } from "./events.mjs";

// A Perso API dubbing's three stages, by the engine's names (app/perso_client.py).
const CLOUD = ["upload", "perso-dubbing", "download"];
const LIVE = new Set(["queued", "running", "cancelling"]);
const isDub = (job) => !job.kind || job.kind === "dub";
const modeOf = (job) => (job.dub_mode === "perso" ? "perso" : "local");

/** The stage a parseProgress reading is on, by the engine's name, or "". */
export function stageName(progress) {
  if (!progress || !progress.stage) return "";
  if (progress.raw) return (STAGES[progress.raw - 1] || {}).name || "";
  return CLOUD[progress.stage - 1] || "";
}

/** A language code as the charts hold it: its first part, two or three letters ("zh-CN" -> "zh", "fil" and "yue" whole,
 *  where the first two letters made them Finnish and nothing). "" when it has none. */
export const langWord = (v) => (/^([a-z]{2,3})(?:[-_]|$)/i.exec(String(v ?? "")) || [])[1]?.toLowerCase() || "";

/** dub_started's props: how it runs, the language it goes into (two
 *  or three letters), how long the video is, and the speakers asked for (0: found by
 *  the app), and the voice model of one made on this computer. Whatever is
 *  not known is left out. */
export function dubStartedProps({ mode, lang, speakers, seconds, tts }) {
  return {
    mode: mode === "perso" ? "perso" : "local",
    ...(langWord(lang) ? { target_lang: langWord(lang) } : {}),
    ...(Number.isFinite(seconds) && seconds > 0 ? { minutes: Math.round(seconds / 60), video_seconds: Math.round(seconds) } : {}),
    speakers: Number.isInteger(speakers) && speakers > 0 ? speakers : 0,
    ...(mode !== "perso" && tts ? { tts: modelWord(tts) } : {}),
  };
}

/** link_fetched's props off a download record (GET /api/downloads/{id}), or
 *  off the error startDownload threw: how it ended, why not, the video's
 *  length, and which screen took the link. Never its address or title. */
export function linkFetchedProps(rec, where) {
  if (rec && rec.status === "ready") {
    const s = Number(rec.duration_sec);
    return { outcome: "done", ...(s > 0 ? { video_seconds: Math.round(s) } : {}), where };
  }
  return { outcome: "failed", reason: (rec && rec.reason) || "unknown", where };
}

/** A model's name as one short word for the charts: "LINNET_4_LITE" ->
 *  "linnet_4_lite". */
export const modelWord = (v) => String(v).toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 32);

/** Which models a dubbing runs on, free or paid (owner, 2026-11-27: every
 *  use leaves a record, the free models' too). Whatever is not known is left out. */
export function modelProps({ stt, translator, voice, separation, quality }) {
  const out = {};
  for (const [k, v] of Object.entries({ stt, translator, voice, separation })) if (v) out[k] = modelWord(v);
  if (Number.isInteger(quality) && quality > 0) out.quality = quality;
  return out;
}

/** What a dubbing's form says of its video beyond dubStartedProps: the source language when one was chosen
 *  rather than left to be found. Never the file's name, the project's or the link. */
function sourceProps(fd) {
  const source = fd.get("source_language_code");
  return langWord(source) ? { source_lang: langWord(source) } : {};
}

/** The same, off a dubbing's form (dubApi.mjs buildDubFormData); `seconds`
 *  is the video's length when the page knows it, a trim's own length wins. */
export function startedFromForm(fd, seconds) {
  const start = Number(fd.get("trim_start")), end = Number(fd.get("trim_end"));
  return { ...dubStartedProps({
    mode: fd.get("dub_mode"), lang: fd.get("language_code"), speakers: Number(fd.get("num_speakers")), tts: fd.get("tts_engine"),
    seconds: fd.get("trim_end") !== null && end > start ? end - start : seconds,
  // A Perso dubbing's form carries the computer's choices too, and none of them runs (as its record, app/api/dub.py _start_record).
  }), ...modelProps(fd.get("dub_mode") === "perso" ? { voice: fd.get("perso_model") } : {
    stt: fd.get("stt_engine"), translator: fd.get("translate_engine"),
    voice: fd.get("tts_engine"), separation: fd.get("sep_engine"),
    quality: Number(fd.get("n_takes")) || 0,
  }), ...sourceProps(fd) };
}

/** The same, off a dubbing's record: Start over dubs it again. */
export const startedFromJob = (job) => ({ ...dubStartedProps({
  mode: job.dub_mode, lang: job.language_code, speakers: job.num_speakers, seconds: job.duration, tts: job.tts,
}), ...modelProps({ stt: job.stt_engine, translator: job.translator, voice: job.dub_mode === "perso" ? job.perso_model : job.tts,
  separation: job.separation, quality: job.quality }) });

// The server's sentences the page tells apart by their words (ui/src/app.mjs submitDubStart).
const REFUSALS = [[/ChatGPT sign-in/, "chatgpt_sign_in"], [/Select a Perso workspace/, "perso_workspace"], [/voice engine is not running/, "voice_engine"]];

/** dub_not_started's props (dub_refused before 2026-12-09, which read as the person turned away): why a pressed Start did not start (an earlier retrospective could not say, 2026-11-23).
 *  `text` is the server's sentence (format.mjs serverText). */
export function refusedProps(e, text) {
  const status = e && e.status;
  // The page's own refusal before any request (dubApi.mjs): not a server that did not answer (2026-12-08).
  if (!status) return { reason: e && e.sameLanguage ? "same_language" : e && e.alreadyDubbed ? "already_dubbed" : "no_answer" };
  // shortcut: every other refusal is "other" beside its status, the server words them in the user's language; give them codes when "other" is the biggest.
  const reason = status === 409 && e.detail && e.detail.missing ? "models" : status === 507 ? "disk"
    : (REFUSALS.find(([words]) => words.test(text)) || [0, "other"])[1];
  return { reason, status };
}

/**
 * @param {object} deps
 * @param {(logs: string[]) => object} deps.parse  dubApi.mjs parseProgress
 * @param {(name: string, props: object) => void} [deps.record]
 * @param {() => number} [deps.now]
 */
export function createDubTracker({ parse, record = recordStep, now = Date.now }) {
  const jobs = new Map();   // job id -> {stage, since, timed, mode}
  const seconds = (at) => (at.timed ? { seconds: Math.round((now() - at.since) / 1000) } : {});

  /** A dubbing this page just started or resumed: its stages are timed from here. */
  function started(id, mode = "local") {
    if (id) jobs.set(id, { stage: "", since: now(), timed: true, mode });
  }

  /** A job record, from a poll (with its log) or a list (without). */
  function see(job) {
    if (!job || !job.id || !isDub(job)) return;
    const at = jobs.get(job.id);
    const mode = job.dub_mode ? modeOf(job) : (at ? at.mode : "local");
    const who = job.client ? { client: job.client } : {};   // a Claude's dubbing says which Claude
    if (LIVE.has(job.status)) {
      if (!Array.isArray(job.logs)) return;   // a list's row says no stage
      const stage = stageName(parse(job.logs));
      if (!at) { jobs.set(job.id, { stage, since: now(), timed: false, mode }); return; }
      if (!stage || stage === at.stage) return;
      if (at.stage) record("dub_stage", { stage: at.stage, state: "done", ...seconds(at), mode, ...who });
      record("dub_stage", { stage, state: "start", mode, ...who });
      jobs.set(job.id, { stage, since: now(), timed: true, mode });
      return;
    }
    if (!at) return;   // over before this page saw it run
    jobs.delete(job.id);
    const state = job.status === "done" ? "done" : job.status === "error" ? "failed" : "";
    if (at.stage && state) record("dub_stage", { stage: at.stage, state, ...seconds(at), mode, ...who });
  }

  /** Stop dubbing, confirmed: on the stage it was on, when that is known. */
  function cancelled(job) {
    if (!job || !job.id || !isDub(job)) return;
    const at = jobs.get(job.id);
    const stage = (at && at.stage) || (Array.isArray(job.logs) ? stageName(parse(job.logs)) : "");
    record("dub_cancelled", { ...(stage ? { stage } : {}), mode: job.dub_mode ? modeOf(job) : (at ? at.mode : "local") });
  }

  return { started, see, cancelled };
}
