// dubApi.mjs
//
// Framework-agnostic "plumbing" layer for the PersoDub UI: builds the
// multipart/form-data contract for POST /api/dub/start, polls job status,
// and parses the "N/6 ..." progress log lines the backend pipeline emits
// (see app/pipeline.py) into a friendly stage/percent for the UI.
//
// No DOM code and no styling here on purpose -- this module stays usable
// no matter which frontend framework (or no framework) the approved visual
// design ends up using.
import { modelLabel } from "./persoModels.mjs";
import { t } from "./i18n.mjs";
import { formatBytes } from "./format.mjs";

// The 10 languages the bundled Qwen3-TTS model supports -- read from the
// model's own config.json (codec_language_id). English/Korean first (product
// order), the rest alphabetical.
export const LANGUAGES = [
  { code: "en", name: "English" },
  { code: "ko", name: "Korean" },
  { code: "zh", name: "Chinese" },
  { code: "fr", name: "French" },
  { code: "de", name: "German" },
  { code: "it", name: "Italian" },
  { code: "ja", name: "Japanese" },
  { code: "pt", name: "Portuguese" },
  { code: "ru", name: "Russian" },
  { code: "es", name: "Spanish" },
];

// Legacy direction -> the (language, language_code) pair the API expects
// (both name the TARGET language; see app/api/dub.py dub_start / run_dub).
// Not exported: buildDubFormData below is the only caller, and its own tests
// cover both mappings through the form it builds.
function directionToLanguage(direction) {
  if (direction === "ko_to_en") return { language: "English", language_code: "en" };
  if (direction === "en_to_ko") return { language: "Korean", language_code: "ko" };
  throw new Error(`Unknown dubbing direction: ${direction}`);
}

// Friendly quality mode -> n_takes (Qwen3-TTS best-of-N selection count).
// Not exported, for the same reason as directionToLanguage above.
function qualityModeToNTakes(qualityMode) {
  if (qualityMode === "fast") return 1;
  if (qualityMode === "high") return 4;
  throw new Error(`Unknown quality mode: ${qualityMode}`);
}

/**
 * Build the multipart/form-data body for POST /api/dub/start from friendly
 * UI option values. This is the single source of truth for the field names
 * the backend expects (app/api/dub.py:dub_start).
 *
 * @param {Object} opts
 * @param {File|Blob} opts.video - required video file
 * @param {string} [opts.downloadId] - a video the app is already holding
 *        (a fetched link or a copied file); sent instead of the file or the link
 * @param {string} [opts.sourceLang] - source language code (with targetLang, the preferred path)
 * @param {string} [opts.targetLang] - target language code from LANGUAGES
 * @param {"ko_to_en"|"en_to_ko"} [opts.direction] - legacy dubbing direction (fallback)
 * @param {"auto"|"perso"|"local"} [opts.sttEngine="auto"] - transcription engine choice
 * @param {"fast"|"high"} [opts.qualityMode="fast"] - fast = 1 take, high = 4 takes
 * @param {string} [opts.persoModel] - the Perso voice model of a Perso dubbing (ui/src/persoModels.mjs)
 * @param {number} [opts.nTakesOverride] - advanced: explicit take count, overrides qualityMode
 * @param {number} [opts.numSpeakers] - advanced: known speaker count (omit = auto-detect)
 * @param {"auto"|"gemma"|"gemini"} [opts.translateEngine] - advanced: translation engine
 * @param {File|Blob} [opts.srt] - advanced: pre-translated subtitles (used as-is)
 * @param {File|Blob} [opts.sourceSrt] - advanced: source-language script (translated instead of STT)
 * @param {{start: number, end: number}} [opts.trim] - dub only this part of the video, in seconds
 * @param {number[][]} [opts.ranges] - dub only these parts, [[start, end], ...] in seconds,
 *        joined end to end (the timeline's cut tools); sent as one JSON field
 * @returns {FormData}
 */
/**
 * The languages each dubbing path offers, from GET /api/languages:
 * {local: [{id, code, name, tag, voices, no_translators}], perso: [{..., models}]}.
 * Perso's list is the one it publishes (111 entries, 2026-10-02), each entry
 * with the voice models that language has; the local one is what Qwen3-TTS
 * and MOSS-TTS-Nano speak. `omnivoice` is what the OmniVoice voice engine
 * speaks (646, the ten first): the dialog joins it to the local list
 * (ui/src/newProject.mjs). When the app cannot answer, local and perso fall
 * back to LANGUAGES so the dialog still works, and OmniVoice's own to none.
 */
export async function fetchLanguages({ baseUrl = "" } = {}) {
  const fallback = LANGUAGES.map((l) => ({ id: l.code, code: l.code, name: l.name, tag: null }));
  try {
    const r = await fetch(`${baseUrl}/api/languages`);
    if (!r.ok) return { local: fallback, perso: fallback, omnivoice: [] };
    const d = await r.json();
    const ok = (xs) => Array.isArray(xs) && xs.length ? xs : fallback;
    return { local: ok(d.local), perso: ok(d.perso), omnivoice: Array.isArray(d.omnivoice) ? d.omnivoice : [] };
  } catch {
    return { local: fallback, perso: fallback, omnivoice: [] };
  }
}

/**
 * The Perso workspace a dubbing spends from, as Settings > API keys lists it
 * (GET /api/perso/spaces: seq, name, tier, credits): the workspace picked
 * there, or the key's only one -- the engine's own rule
 * (app/perso_client.py _resolve_space_seq). null when that is not known: no
 * key, several workspaces and none picked, Perso not answering.
 */
export async function fetchPersoSpace({ baseUrl = "" } = {}) {
  try {
    const [spaces, settings] = await Promise.all([fetch(`${baseUrl}/api/perso/spaces`), fetch(`${baseUrl}/api/settings`)]);
    if (!spaces.ok || !settings.ok) return null;
    const list = (await spaces.json()).spaces || [];
    const picked = String((await settings.json()).perso_space_seq || "");
    return (picked ? list.find((s) => String(s.seq) === picked) : list.length === 1 ? list[0] : null) || null;
  } catch {
    return null;
  }
}

/** The credits left in that workspace (fetchPersoSpace), or null. */
export async function fetchCreditsLeft(opts) {
  const space = await fetchPersoSpace(opts);
  return space && typeof space.credits === "number" ? space.credits : null;
}

/**
 * One form per file of a batch (several files started at once), on the same
 * choices: each its own file, whole, under its own name.
 */
export function buildBatchForms(opts, files) {
  return files.map((f) => buildDubFormData({ ...opts, video: f, sourceUrl: null, downloadId: null,
                                             project: undefined, trim: null }));
}

export function buildDubFormData(opts) {
  if (!opts || (!opts.video && !opts.sourceUrl && !opts.downloadId)) {
    throw new Error(t("A video file or a link is required."));
  }
  let language, language_code, sourceCode = null;
  if (opts.targetLang) {
    // New source/target pair path (the Direction dropdown was split 2026-08-04).
    // sourceLang is optional -- "" means auto-detect, so only targetLang is required here.
    if (opts.sourceLang === opts.targetLang) {
      throw Object.assign(new Error(t("Source and target languages must be different.")), { sameLanguage: true });
    }
    // opts.languages is the list the dialog is showing for the chosen path
    // (Perso's own, OmniVoice's, or the model's ten); an entry's id is what the server
    // takes as language_code -- a region tag such as en-GB, else the code.
    const list = opts.languages || LANGUAGES;
    const target = list.find((l) => (l.id || l.code) === opts.targetLang);
    if (!target) throw new Error(t("Unsupported target language: {code}", { code: opts.targetLang }));
    language = target.name;
    language_code = target.id || target.code;
    sourceCode = opts.sourceLang;
  } else {
    ({ language, language_code } = directionToLanguage(opts.direction));
  }
  const nTakes = opts.nTakesOverride ?? qualityModeToNTakes(opts.qualityMode ?? "fast");

  const fd = new FormData();
  // Exactly one source -- the server rejects two (app/api/dub.py:dub_start).
  // The held file wins whenever there is one: the link is already fetched and
  // the dropped file already copied, so sending either again would fetch or
  // upload the same video a second time.
  if (opts.downloadId) fd.append("download_id", opts.downloadId);
  else if (opts.video) fd.append("video", opts.video);
  else fd.append("source_url", opts.sourceUrl);
  fd.append("language", language);
  fd.append("language_code", language_code);
  if (sourceCode) fd.append("source_language_code", sourceCode);
  fd.append("n_takes", String(nTakes));

  const stt = opts.sttEngine ?? "auto";
  if (stt !== "auto") fd.append("stt_engine", stt);

  // Voice/background separation and whole-job cloud dubbing always travel:
  // a blank no longer means "local" on the server -- it means "the saved
  // default" (app/setup.py), which the user may have set to Perso. The
  // dialog's own choice must never be overridden by that (2026-09-04).
  fd.append("sep_engine", ["perso", "roformer"].includes(opts.sepEngine) ? opts.sepEngine : "local");
  fd.append("dub_mode", opts.dubMode === "perso" ? "perso" : "local");
  // The Perso voice model of a Perso dubbing; a blank lets the server pick.
  if (opts.dubMode === "perso" && opts.persoModel) fd.append("perso_model", opts.persoModel);
  // The voice engine, when the caller has a choice to send; a blank keeps
  // the saved default (app/setup.py "voice").
  if (opts.ttsEngine) fd.append("tts_engine", opts.ttsEngine);

  if (opts.numSpeakers != null) fd.append("num_speakers", String(opts.numSpeakers));
  if (opts.translateEngine && opts.translateEngine !== "auto") {
    fd.append("translate_engine", opts.translateEngine);
  }
  if (opts.srt) fd.append("srt", opts.srt);
  if (opts.sourceSrt) fd.append("source_srt", opts.sourceSrt);
  // Names the job's folder and the download folder. Sent from here because the
  // screen already knows a link's title from its own probe, while the server
  // only learns it after the download (app/source_fetch.py's fetch returns
  // nothing). Omitted, the server falls back to the filename or the URL.
  if (opts.project) fd.append("project", opts.project);
  // A chosen part of the video, in seconds. Both ends or neither: the server
  // rejects one alone, because half a range has no meaning.
  if (opts.trim) {
    fd.append("trim_start", String(opts.trim.start));
    fd.append("trim_end", String(opts.trim.end));
  }
  // The parts kept on the timeline. One JSON field, because a form has no
  // list of pairs; the server checks them and joins them before dubbing.
  if (opts.ranges) fd.append("ranges", JSON.stringify(opts.ranges));
  // Add language: the first dubbing of the project this one joins.
  if (opts.projectId) fd.append("project_id", opts.projectId);
  // A next language: the first one's dubbing, whose transcript it takes over.
  if (opts.transcriptFrom) fd.append("transcript_from", opts.transcriptFrom);

  return fd;
}

// The translators that run in the translation runtime (Ollama) on this
// computer, by the names the warning gives them.
const RUNTIME_TRANSLATORS = { hunyuan: "Hunyuan", gemma: "Gemma 3" };

/**
 * Progressive-enhancement decision logic for GET /api/engines: given the
 * engine-availability payload and the Upload form's current translate/STT
 * selections, decides what to grey out. Local models (Gemma, Hunyuan) are
 * never disabled and never switched away from -- a missing one shows its
 * Download line under the dropdown (the model catalog), and Start dubbing
 * explains the rest through the 409 dialog. Only key-gated cloud engines
 * grey out.
 *
 * The warning is the voice engine's, when it failed to start and the dub is
 * to run on this computer: said before Start dubbing, not only after it
 * (issue #187: the reason came at the very end, after every choice was made).
 * The translation runtime's the same way when Hunyuan or Gemma 3 is to
 * translate, and a computer whose memory makes the dub slow (app/room.py
 * ram_warning, GET /api/engines ram_slow): one line each.
 *
 * @param {Object} av - GET /api/engines JSON: {gemma_available, qwen_available, hunyuan_available, gemini_available, perso_available, local_engines, ram_gb, ram_slow}
 * @param {Object} current - {translate, stt, dubMode, voice} the Upload form's current select values
 * @returns {{disable: {gemma: boolean, gemini: boolean, perso: boolean}, translate: string, warning: (string|null)}}
 */
export function applyEngineAvailability(av, current) {
  // gemini belongs here as much as gemma does: without it, "Gemini (cloud,
  // needs API key)" stayed selectable with no key saved and the user only
  // learned otherwise from dub_start's 422 after pressing Start dubbing.
  const disable = {
    gemma: false,
    gemini: !av.gemini_available,
    perso: !av.perso_available,
  };
  const local = current.dubMode !== "perso";
  // Its message is the engine's sentence of why and what to do
  // (app/engines_status.py), kept in English there and said in the page's
  // language here, on its own: a line above it said the same thing again.
  // OmniVoice's engine is its own process (local_engines.omnivoice); "voice" is Qwen3-TTS.
  const voice = (av.local_engines || {})[current.voice === "omnivoice" ? "omnivoice" : "voice"] || {};
  const voiceOff = local && voice.state === "failed" ? t(voice.message) : null;
  const runtime = (av.local_engines || {}).translation || {};
  const name = RUNTIME_TRANSLATORS[current.translate];
  const translatorOff = local && name && runtime.state === "failed"
    ? t("The translation engine could not start, so {name} cannot translate. Choose another translator, or quit and reopen {app}.", { name })
    : null;
  const slow = local && av.ram_gb && (av.ram_slow || []).includes(current.translate)
    ? t("This computer has {n} GB of memory, so dubbing may take a while. Dubbing with the All-in-one dubbing model uses almost no memory.", { n: av.ram_gb })
    : null;
  const warning = [voiceOff, translatorOff, slow].filter(Boolean).join("\n") || null;
  return { disable, translate: current.translate, warning };
}

// The size Perso takes a video up to. A dubbing on this computer has no limit (owner, 2026-12-20).
const PERSO_MAX_VIDEO_MB = 2048;

/**
 * Why a Perso dubbing's video is too big to start, or null. The video is the
 * file on the form or, when the app already holds it, the size its record says.
 * One part of a video (trim, ranges) is smaller than the video it is cut from, so it is not judged by it.
 */
export async function persoSizeProblem(formData, { baseUrl = "", fetchHeld = (id) => fetchDownload(id, { baseUrl }) } = {}) {
  if (formData.get("dub_mode") !== "perso" || formData.get("trim_start") != null || formData.get("ranges") != null) return null;
  let bytes = (formData.get("video") || {}).size;
  const id = formData.get("download_id");
  // A record that cannot be read is no word on the video: the start says what is wrong with it.
  if (id) bytes = (await fetchHeld(id).catch(() => ({}))).size;
  if (!(bytes > PERSO_MAX_VIDEO_MB * 1024 * 1024)) return null;
  return t("This video is {size}. The limit is {limit}. Please use a shorter or smaller file.",
    { size: formatBytes(bytes), limit: `${PERSO_MAX_VIDEO_MB / 1024} GB` });
}

/** POST /api/dub/start and return the new job id. */
export async function startDubJob(formData, { baseUrl = "" } = {}) {
  const tooBig = await persoSizeProblem(formData, { baseUrl });
  if (tooBig) throw Object.assign(new Error(tooBig), { status: 413 });
  const res = await fetch(`${baseUrl}/api/dub/start`, { method: "POST", body: formData });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const err = new Error(text || t("Could not start dubbing (HTTP {status})", { status: res.status }));
    // The missing-models 409 carries a structured detail the caller renders
    // as the download dialog -- hand it over parsed, beside the status.
    err.status = res.status;
    try { err.detail = JSON.parse(text).detail; } catch { /* plain text error */ }
    throw err;
  }
  const data = await res.json();
  return data.job_id;
}

/** GET /api/dub/jobs/{jobId}: raw job status object. */
export async function fetchJob(jobId, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/dub/jobs/${jobId}`);
  if (!res.ok) {
    const err = new Error(t("Could not check the project (HTTP {status})", { status: res.status }));
    // Carried so a caller can tell an answer from no answer: a server that is
    // not there throws before this, with no status on it at all.
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * URL for GET /api/dub/result/{jobId} -- stable, so a caller can tell whether
 * the player is already showing this job. A finished video only changes when a
 * line is remade, and the caller adds its own marker at that moment.
 */
export function resultUrl(jobId, { baseUrl = "" } = {}) {
  return `${baseUrl}/api/dub/result/${jobId}`;
}

/**
 * POST /api/source/probe -- read a link's title/duration/thumbnail without
 * downloading it. On failure the thrown Error carries a `.reason` (login /
 * geo / gone / network / unsupported / unknown) so the caller can steer the
 * user toward the upload tab with a sentence that fits.
 */
export async function probeSource(url, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/source/probe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => ({}))).detail || {};
    const err = new Error(detail.message || t("Could not fetch the video from this link. Paste it again in a moment, or drag the video file in."));
    err.reason = detail.reason || "unknown";
    throw err;
  }
  return res.json();
}

// ---- The holding area behind the New project dialog ------------------------
// A pasted link is fetched into the app's own folder, and a dropped file is
// copied into it, before anything else happens (app/api/downloads.py). From
// then on there is one file on this computer, and the dialog plays it, cuts a
// clip out of it and hands it to a dub by id -- never fetching or uploading
// the same video a second time.

/** The message an /api/downloads or /api/erase error carries, whichever shape
 * it came in -- and the `reason` beside it, which is how a 409 that only wants
 * a pack downloaded is told from a failure. */
async function downloadError(res, fallback) {
  const body = await res.json().catch(() => ({}));
  const detail = body.detail;
  const message = typeof detail === "string" ? detail : (detail || {}).message;
  const err = new Error(message || fallback);
  err.reason = (detail || {}).reason || "unknown";
  err.status = res.status;
  return err;
}

/** POST /api/downloads -- start fetching a link; answers with the id to poll. */
export async function startDownload(url, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/downloads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  if (!res.ok) throw await downloadError(res, t("Could not fetch the video from this link. Paste it again in a moment, or drag the video file in."));
  return (await res.json()).id;
}

/**
 * GET /api/downloads/{id} -- the held video's record:
 * {status: probing|downloading|ready|failed, percent, title, duration_sec, error}.
 */
export async function fetchDownload(id, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/downloads/${id}`);
  if (!res.ok) throw await downloadError(res, t("Lost track of the download."));
  return res.json();
}

/** Where the held video plays from, once its record says ready. */
export function downloadVideoUrl(id, { baseUrl = "" } = {}) {
  return `${baseUrl}/api/downloads/${id}/video`;
}

/**
 * POST /api/downloads/{id}/hold -- hold a kept draft's video again under the
 * id it had (the app forgets what it holds when it restarts; the file stays).
 * Throws when the file itself is gone.
 */
export async function holdDownload(id, { title = "", duration = 0 } = {}, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/downloads/${id}/hold`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, duration_sec: duration }),
  });
  if (!res.ok) throw await downloadError(res, t("This video is no longer on this computer."));
  return res.json();
}

/**
 * POST /api/downloads/upload -- put a dropped file in the holding area too, so
 * the three buttons under it work the same whichever way the video arrived.
 * Returns the record.
 */
export async function uploadDownload(file, durationSec, { baseUrl = "" } = {}) {
  const fd = new FormData();
  fd.append("video", file);
  if (durationSec) fd.append("duration_sec", String(durationSec));
  const res = await fetch(`${baseUrl}/api/downloads/upload`, { method: "POST", body: fd });
  if (!res.ok) throw await downloadError(res, t("Could not hold on to this file."));
  return res.json();
}

/**
 * POST /api/downloads/{id}/save -- write the held video out as a file of its
 * own: the chosen stretch, or all of it when there is no trim. Returns
 * {path, seconds}.
 */
export async function saveDownloadClip(id, trim, { baseUrl = "", ratio = null } = {}) {
  const body = trim ? { start: trim.start, end: trim.end } : {};
  // A canvas to save it in (app/ratio.py); left out, the file is as it was.
  if (ratio && ratio !== "original") body.ratio = ratio;
  const res = await fetch(`${baseUrl}/api/downloads/${id}/save`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await downloadError(res, t("Could not save the clip."));
  return res.json();
}

/**
 * POST /api/downloads/{id}/save -- what the Export dialog saves of a draft:
 * the timeline's kept parts (`ranges`, [[start, end], ...], or null for the
 * whole video) joined into one video, in the canvas of `ratio` when one is
 * picked, or their sound alone when `audio` is "mp3", "wav", "flac" or "m4a".
 * Returns {path, seconds}.
 */
export async function saveDownloadParts(id, { ranges = null, audio = "", ratio = null } = {}, { baseUrl = "" } = {}) {
  const body = {};
  if (ranges) body.ranges = ranges;
  if (audio) body.audio = audio;
  // A canvas to save the video in (app/ratio.py); left out, the file is as it
  // was. The sound alone has no picture to put in one.
  else if (ratio && ratio !== "original") body.ratio = ratio;
  const res = await fetch(`${baseUrl}/api/downloads/${id}/save`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await downloadError(res, audio ? t("Could not save the audio.") : t("Could not save the video."));
  return res.json();
}

// ---- Erasing the subtitles burned into a video -----------------------------
// app/api/erase.py, all of it working on a video the holding area above is
// already keeping, so nothing here uploads one. Every route can answer 409
// {reason: "pack_missing"} -- the eraser is not part of the base install --
// and downloadError puts that reason on the thrown error, which is how
// ui/src/eraseScreen.mjs knows to offer the download instead of the failure.

/** POST /api/erase/suggest -- where this video's subtitles look to be. */
export async function suggestEraseArea(downloadId, { baseUrl = "" } = {}) {
  const fd = new FormData();
  fd.append("download_id", downloadId);
  const res = await fetch(`${baseUrl}/api/erase/suggest`, { method: "POST", body: fd });
  if (!res.ok) throw await downloadError(res, t("Could not look for the subtitles."));
  return res.json();
}

/**
 * POST /api/erase -- queue the erase; answers with the job id to follow.
 * `trim` is {start, end} in seconds, or null for the whole video: the app cuts
 * the video down first and the cut IS the job, exactly as it is for a dub.
 * `ranges` is several kept parts, [[start, end], ...], joined the same way.
 */
export async function startErase({ downloadId, area, project, projectId = null, trim = null, ranges = null },
                                 { baseUrl = "" } = {}) {
  const fd = new FormData();
  fd.append("download_id", downloadId);
  fd.append("area", Array.isArray(area) ? JSON.stringify(area) : String(area || "whole"));
  if (project) fd.append("project", project);
  if (projectId) fd.append("project_id", projectId);
  // Both or neither: the route refuses one without the other.
  if (trim) {
    fd.append("trim_start", String(trim.start));
    fd.append("trim_end", String(trim.end));
  }
  if (ranges) fd.append("ranges", JSON.stringify(ranges));
  const res = await fetch(`${baseUrl}/api/erase`, { method: "POST", body: fd });
  if (!res.ok) throw await downloadError(res, t("Could not start erasing."));
  return (await res.json()).job_id;
}

/**
 * POST /api/erase/{jid}/retry -- run the same erase again, on the video and
 * in the band the failed job already has. Answers with the new job's id.
 */
export async function retryErase(jid, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/erase/${jid}/retry`, { method: "POST" });
  if (!res.ok) throw await downloadError(res, t("Could not start it again."));
  return (await res.json()).job_id;
}

/** GET /api/erase/{jid} -- the record, plus `percent` and `done`. */
export async function fetchErase(jid, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/erase/${jid}`);
  if (!res.ok) throw await downloadError(res, t("Lost track of the erase."));
  return res.json();
}

/** Where the two videos play from: the cleaned one, and the one that came in. */
export function eraseVideoUrl(jid, which = "erased", { baseUrl = "" } = {}) {
  return `${baseUrl}/api/erase/${jid}${which === "original" ? "/original" : "/video"}`;
}

/** POST /api/erase/{jid}/save -- write the cleaned video into Downloads
    (inside the canvas of `ratio` when one is picked), or its sound alone when
    `audio` is "mp3", "wav", "flac" or "m4a". */
export async function saveErased(jid, { baseUrl = "", audio = "", ratio = null } = {}) {
  const body = {};
  if (audio) body.audio = audio;
  // The sound alone has no picture to put in a canvas.
  else if (ratio && ratio !== "original") body.ratio = ratio;
  const res = await fetch(`${baseUrl}/api/erase/${jid}/save`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await downloadError(res, audio ? t("Could not save the audio.") : t("Could not save the video."));
  return res.json();
}

/**
 * POST /api/erase/{jid}/dub -- hand the cleaned video back to the holding area
 * so a new project can be started on it. Returns {download_id, title,
 * duration_sec}; no dub is started here.
 */
export async function eraseToDub(jid, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/erase/${jid}/dub`, { method: "POST" });
  if (!res.ok) throw await downloadError(res, t("Could not open the erased video."));
  return res.json();
}

/**
 * POST /api/jobs/{jid}/continue -- a finished result's video (erased, dubbed,
 * or with its subtitles laid on) held for the next tool. Answers with
 * {download_id, title, duration_sec, project_id}: project_id is the Home card
 * whatever comes of it joins (app/api/chain.py).
 */
export async function continueFrom(jid, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/jobs/${jid}/continue`, { method: "POST" });
  if (!res.ok) throw await downloadError(res, t("Could not open the result."));
  return res.json();
}

// ---- A separation's video, and a burn-in project (app/api/separate.py, captions.py) ----

async function separateError(res, fallback) {
  const body = await res.json().catch(() => ({}));
  const err = new Error(typeof body.detail === "string" ? body.detail : fallback);
  err.status = res.status;
  err.detail = body.detail;
  return err;
}

/**
 * POST /api/captions/import -- a held video and the user's own .srt, made a
 * finished project of kind "captions" for the Burn in subtitles tab; answers
 * with its job id. A refusal is thrown with the server's sentence (a file
 * with no lines, a video that is not held).
 */
export async function importCaptions({ downloadId, file, projectId = null }, { baseUrl = "" } = {}) {
  const fd = new FormData();
  fd.append("download_id", downloadId);
  if (projectId) fd.append("project_id", projectId);
  fd.append("srt", file);
  const res = await fetch(`${baseUrl}/api/captions/import`, { method: "POST", body: fd });
  if (!res.ok) throw await separateError(res, t("Could not import the subtitle file."));
  return (await res.json()).job_id;
}

/** POST /api/separate/{jid}/open -- the job's video, held again for a draft:
    {download_id, title, duration_sec, ranges}. */
export async function openSeparated(jid, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/separate/${jid}/open`, { method: "POST" });
  if (!res.ok) throw await separateError(res, t("Could not open this video."));
  return res.json();
}

/**
 * Add language: the video a dub was made from, held once more for a new draft
 * (POST /api/dub/jobs/{id}/again). Resolves to {download_id, title,
 * duration_sec, ranges}: ranges are the parts that dub kept, or null for all.
 */
export async function dubAgainSource(jid, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/dub/jobs/${jid}/again`, { method: "POST" });
  if (!res.ok) throw await downloadError(res, t("Could not open this video."));
  return res.json();
}

// ---- A video brought into a finished audio project -------------------------
// The audio project keeps its dubbed sound; the video is kept beside it with
// each lane's kept parts and the sound's speed (app/api/join.py). The joined
// file is built only when it is downloaded: the page plays the two together.

/**
 * GET /api/dub/jobs/{jid}/join -- {video: null}, or {video: {name, seconds},
 * audio_seconds, ranges: {video, audio}, tempo, stamp}. `stamp` changes with
 * every change.
 */
export async function fetchJoin(jid, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/dub/jobs/${jid}/join`);
  if (!res.ok) throw await downloadError(res, t("Could not open this video."));
  return res.json();
}

/** PUT /api/dub/jobs/{jid}/join -- each lane's kept ranges and the sound's speed. */
export async function saveJoin(jid, { video, audio, tempo }, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/dub/jobs/${jid}/join`, {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ video, audio, tempo }),
  });
  if (!res.ok) throw await downloadError(res, t("Not saved"));
}

/** POST /api/dub/jobs/{jid}/join/video -- bring the video in; one already in is replaced. */
export async function uploadJoinVideo(jid, file, { baseUrl = "" } = {}) {
  const fd = new FormData();
  fd.append("video", file);
  const res = await fetch(`${baseUrl}/api/dub/jobs/${jid}/join/video`, { method: "POST", body: fd });
  if (!res.ok) throw await downloadError(res, t("Could not bring the video in."));
}

/** Where the brought-in picture plays from. `stamp` makes a replaced video a new address. */
export function joinVideoUrl(jid, stamp = "", { baseUrl = "" } = {}) {
  return `${baseUrl}/api/dub/jobs/${jid}/join/video${stamp ? `?v=${encodeURIComponent(stamp)}` : ""}`;
}

/**
 * The pipeline's progress stages, in the order it logs them -- the twin of
 * app/pipeline.py's own STAGES table (tests/test_stage_tables_match.py fails
 * if the two ever drift apart). This array is the only place the stage count
 * lives on this side: the "N/6" marker pattern, the bar's steps and their
 * weights are all derived from it below, so a seventh pipeline stage needs one
 * row here and nothing else.
 *
 * label  - what the user is told. Neighbouring stages that share a label are
 *          one step of the bar, which is why the pipeline's six stages show as
 *          four: synthesis, the leakage check and file-building all read as
 *          "Dubbing".
 * weight - the step's share of the 100 percent. Summed per label, so only the
 *          stage that opens a step carries it and the ones folded into it add 0.
 * kind   - "synthesis" marks the stage whose per-line "line N: chose take"
 *          logs drive the fine-grained progress inside its step.
 * floor  - a percent this stage's arrival guarantees. The stages after
 *          synthesis land when every voice line is already done, so they nudge
 *          the bar up rather than ever snapping it back down.
 */
export const STAGES = [
  { name: "separate",   label: "Separating background", weight: 10 },
  { name: "transcribe", label: "Transcribing",     weight: 25 },
  { name: "translate",  label: "Translating",      weight: 20 },
  { name: "synthesize", label: "Dubbing",          weight: 45, kind: "synthesis" },
  { name: "check",      label: "Dubbing",          weight: 0, floor: 96 },
  { name: "build",      label: "Dubbing",          weight: 0, floor: 97 },
];

/**
 * The "N/<count>" log-marker pattern for a stage table of this size, with the
 * stage number captured. Takes the table (not a count) so a caller cannot pass
 * a length that disagrees with the stages it is parsing for. Single-digit stage
 * numbers only -- fine for any table the pipeline could plausibly grow to.
 */
export function stagePattern(stages) {
  return new RegExp(`^(\\d)\\/${stages.length}\\s`);
}

/**
 * The bar's steps for a stage table: its labels in order, with neighbouring
 * stages that share one folded into a single step. Takes the table (not the
 * module's own STAGES) so the running screen draws the same steps this file
 * counts, and so a seventh stage can be tried in a test without editing the
 * table. The progress card imports this -- a second hardcoded list of names is
 * how the card and the percentages drift apart.
 */
export function stepLabels(stages) {
  // In the language of the moment (t(), ui/src/i18n.mjs). The table keeps its
  // labels in English, as the key: tests/test_stage_tables_match.py reads them
  // out of this file, and the counting below folds stages by them.
  return stepNames(stages).map((label) => t(label));
}

// The same steps by their English labels.
function stepNames(stages) {
  return stages.map((s) => s.label).filter((label, i, all) => label !== all[i - 1]);
}

// The bar's steps for the table this file parses for.
const STEP_LABELS = stepNames(STAGES);
// Which step (1-based) each stage belongs to, by stage index.
const STEP_OF = STAGES.map((s) => STEP_LABELS.indexOf(s.label) + 1);
// Each step's share of the 100 percent, its stages' weights added up.
const STEP_WEIGHT = STEP_LABELS.map((label) => STAGES
  .filter((s) => s.label === label)
  .reduce((sum, s) => sum + (s.weight || 0), 0));
// The step the per-line voice math runs inside. Exported for the running
// screen, whose voice counter sits on the same step.
export const SYNTH_STEP = STEP_OF[STAGES.findIndex((s) => s.kind === "synthesis")];
// The voice-line math only ever fills 40 of Dubbing's 45 points (not the full
// 45) so that the stages carrying a `floor` above -- which land after every
// voice line is already done -- still have room to nudge percent up (96, then
// 97) instead of ever having to snap it back down. 100 is reserved for the UI
// to set once the job's status is actually "done".
const VOICE_CAP = 40;

/**
 * Parse a job's log lines and find the furthest "N/6 ..." stage reached,
 * folded into the four stages the UI shows. Returns
 * { stage, total: 4, label, percent, voiceDone, voiceTotal }. stage=0 means
 * nothing logged yet. percent never decreases as logs grow -- callers can
 * feed it a job's logs on every poll and just render whatever comes back.
 *
 * During stage 4 (voice synthesis), percent also tracks per-line progress
 * from the "line N: chose take" log lines (app/qwen_pipeline.py:472) against
 * voiceTotal -- opts.lineCount if the caller has it, else read from the
 * pipeline's own "N dialogue lines prepared" log line (app/pipeline.py:512),
 * since a running job's script can't be fetched (the script API 409s until
 * the job finishes). An explicit lineCount wins when both are available.
 */
export function parseProgress(logs, { lineCount = null } = {}) {
  // A Perso cloud dub logs three phases of its own instead of the six local
  // stages -- map them to a moving bar so the run never looks frozen.
  let cloud = 0;
  for (const line of logs || []) {
    const l = String(line);
    if (/Uploading the video to Perso/.test(l)) cloud = Math.max(cloud, 1);
    if (/Perso is dubbing/.test(l)) cloud = Math.max(cloud, 2);
    if (/Downloading the finished video/.test(l)) cloud = Math.max(cloud, 3);
  }
  if (cloud > 0) {
    const label = cloud === 1 ? t("Uploading to Perso") : cloud === 2 ? t("Dubbing at Perso") : t("Delivering");
    const percent = cloud === 1 ? 15 : cloud === 2 ? 55 : 90;
    return { stage: cloud, total: 3, label, percent, voiceDone: 0, voiceTotal: null, raw: 0 };
  }
  let raw = 0, voiceDone = 0, loggedTotal = null;
  const marker = stagePattern(STAGES);
  for (const line of logs || []) {
    const m = marker.exec(String(line).trim());
    if (m) raw = Math.max(raw, parseInt(m[1], 10));
    if (/^\s*line \d+: chose take/.test(line)) voiceDone += 1;
    const t = /^\s*(\d+) dialogue lines prepared/.exec(line);
    if (t) loggedTotal = parseInt(t[1], 10);
  }
  const stage = STEP_OF[raw - 1] || 0;
  const voiceTotal = lineCount ?? loggedTotal;
  let percent = 0;
  for (let s = 1; s < stage; s++) percent += STEP_WEIGHT[s - 1];
  if (stage === SYNTH_STEP && voiceTotal) percent += Math.round(VOICE_CAP * Math.min(voiceDone, voiceTotal) / voiceTotal);
  else if (stage >= 1) percent += Math.round(STEP_WEIGHT[stage - 1] * 0.3);
  for (let i = 0; i < Math.min(raw, STAGES.length); i++) {
    if (STAGES[i].floor) percent = Math.max(percent, STAGES[i].floor);
  }
  return { stage, total: STEP_LABELS.length, label: stage ? t(STEP_LABELS[stage - 1]) : t("Waiting to start"),
    percent, voiceDone, voiceTotal, raw };
}

/**
 * Poll a job until it settles into a final state (done/error/cancelled),
 * calling onUpdate(job, progress) on every poll. Resolves with the final job
 * object. "cancelling" (see cancelDubJob below) is still in-progress -- the
 * pipeline stops at its next stage boundary, not immediately -- so polling
 * continues through it just like "running".
 *
 * A failed request does NOT end the loop. The server going quiet for a while
 * -- a sleeping laptop, a restarting engine -- says nothing about the dub,
 * which carries on behind it; giving up there froze the running screen at its
 * last percent with no way back. So a failure only slows the asking down
 * (intervalMs, doubling up to maxIntervalMs) and tells the caller through
 * onUnreachable, and the next answer picks the job straight back up. The only
 * things that end the loop are the job finishing and shouldStop().
 *
 * @param {string} jobId
 * @param {Object} [options]
 * @param {string} [options.baseUrl]
 * @param {number} [options.intervalMs=3000]
 * @param {number} [options.maxIntervalMs=10000] - the slowest it backs off to
 * @param {(job: object, progress: object) => void} [options.onUpdate]
 * @param {(error: Error) => void} [options.onUnreachable] - a request failed; still trying
 * @param {() => boolean} [options.shouldStop] - return true to abort polling early
 */
export async function pollDubJob(jobId, {
  baseUrl = "", intervalMs = 3000, maxIntervalMs = 10000,
  onUpdate, onUnreachable, shouldStop,
} = {}) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let wait = intervalMs;
  for (;;) {
    let job;
    try {
      job = await fetchJob(jobId, { baseUrl });
    } catch (e) {
      if (shouldStop && shouldStop()) return null;
      // A 404 is an answer, not an outage: the server is right there and says it
      // has no such job (its workspace was cleared, or the app was pointed at a
      // different one). Asking again every ten seconds would never bring it
      // back, and "still trying" would not be true.
      if (e.status === 404) {
        throw new Error(t("This project is no longer here. It may have been deleted."));
      }
      if (onUnreachable) onUnreachable(e);
      await sleep(wait);
      wait = Math.min(wait * 2, maxIntervalMs);
      continue;
    }
    wait = intervalMs;   // back in touch -- ask at the normal pace again
    const progress = parseProgress(job.logs);
    if (onUpdate) onUpdate(job, progress);
    // "queued" is a live job too: it will start by itself, and the watcher
    // has to still be looking when it does.
    if (!["running", "cancelling", "queued"].includes(job.status)) return job;
    if (shouldStop && shouldStop()) return job;
    await sleep(wait);
  }
}

/**
 * POST /api/dub/jobs/{jobId}/cancel -- ask the backend to stop a running job
 * at its next stage boundary (app/pipeline.py's cooperative cancel_check).
 * Returns the job's status right after the call (normally "cancelling").
 * Throws on 404 (unknown job) or 409 (job already finished -- nothing left
 * to cancel), using the server's error detail when available.
 */
export async function cancelDubJob(jobId, { baseUrl = "" } = {}) {
  const res = await fetch(`${baseUrl}/api/dub/jobs/${jobId}/cancel`, { method: "POST" });
  if (!res.ok) {
    let detail = "";
    try { detail = (await res.json()).detail || ""; } catch { /* ignore -- use the fallback message below */ }
    // The status rides along: 409 means the job was already over, which the
    // running screen does not call a failure.
    throw Object.assign(new Error(detail || t("Could not stop it (HTTP {status})", { status: res.status })), { status: res.status });
  }
  const data = await res.json();
  return data.status;
}

// ---- What a finished job was made with -------------------------------------
// The server saves the four choices a job was started with on the job record
// (app/jobs.py SAVED_FIELDS). These turn them into the short human labels the
// finished screen and the Projects rows show. A job saved before those fields
// existed has none of them, and gets an empty list -- which is what makes the
// whole row disappear rather than showing half a sentence.
// The engine's own name only. Which job it did is said by the role word beside
// it, which comes from the field the id was read out of -- so "Perso STT" is
// now the role "STT" and the name "Perso", rather than one run-on label.
const ENGINE_LABELS = {
  whisper: { label: "Whisper", api: false },
  perso: { label: "Perso", api: true },
  gemma: { label: "Gemma 3", api: false },
  qwen: { label: "Qwen", api: false },
  hunyuan: { label: "Hunyuan 1.8B", api: false },
  gemini: { label: "Gemini API", api: true },
  chatgpt: { label: "ChatGPT", api: false },
  vertex: { label: "Vertex", api: true },
  qwen3: { label: "Qwen3-TTS", api: false },
  omnivoice: { label: "OmniVoice", api: false },
  moss: { label: "MOSS-TTS-Nano", api: false },
};

/**
 * What translated a job's script, as the screens name it: "ChatGPT
 * (gpt-5.6-luna)", "Gemini API (Flash)", "Hunyuan 1.8B", "Gemma 3", "Perso".
 * The model in brackets is the one the job kept (translator_model, app/api/dub.py)
 * for a translator whose name does not say it; a job from before it was kept
 * names the translator alone, since today's model may not be the one that
 * made it. "" when the job names none.
 */
export function translatorLabel(job) {
  const j = job || {};
  if (j.dub_mode === "perso") return ENGINE_LABELS.perso.label;
  const id = String(j.translator || "").toLowerCase();
  const known = ENGINE_LABELS[id];
  if (!known) return "";
  const model = String(j.translator_model || "");
  const words = !model ? "" : id === "chatgpt" ? model : id === "gemini" ? (/flash/i.test(model) ? "Flash" : model) : "";
  return words ? `${known.label} (${words})` : known.label;
}

/**
 * A voice engine's name with the model behind it, from GET /api/engines'
 * voice_models: "Qwen3-TTS · 1.7B" for the dropdown, and short for a job's
 * engine line, "Qwen3-TTS 1.7B". The name alone when the model is not known
 * (Qwen3-TTS not downloaded yet).
 */
export function voiceLabel(engine, voiceModels = {}, short = false) {
  const name = (ENGINE_LABELS[engine] || {}).label || engine;
  const model = (voiceModels || {})[engine];
  if (!model) return name;
  return short ? `${name} ${model}` : `${name} · ${model}`;
}

// 1 take is the fast path; anything more is the best-of-N selection. The words
// are the New project dialog's own ("Fast" / "High quality"): a chip that
// renamed the choice to "Standard" left the user looking for a setting by that
// name and not finding one. No role word -- "mode" is what this chip is about.
function qualityChip(quality) {
  if (quality == null) return null;
  const takes = Number(quality);
  if (!Number.isFinite(takes)) return null;
  return { role: "", label: takes <= 1 ? t("Fast mode") : t("High quality mode"), api: false };
}

/**
 * The chips for one job: the quality mode it was run at, then the engine that
 * did each of the three jobs. Every chip carries the role it played (""
 * for the quality one) so both screens can print the role in the muted grey
 * and the engine's own name in the reading colour, inside the one pill.
 * `api: true` marks a chip that cost money (a cloud engine), which both screens
 * colour differently. Unknown fields are left out; a record with no engine
 * fields at all returns [].
 *
 * @param {Object} job - a job record (or list row) from the API
 * @param {{withQuality?: boolean, withTts?: boolean, voiceModels?: Object}} [opts]
 *   What a sidebar row leaves out: the quality chip is long enough to wrap a
 *   130px column on its own, and it is the finished screen that is about how
 *   the job was made. voiceModels is GET /api/engines' voice_models, which
 *   puts the model beside the voice engine ("Qwen3-TTS 1.7B"). A job does not
 *   record its model; each engine has only ever had the one it has now.
 */
export function engineChips(job, { withQuality = true, withTts = true, voiceModels = {} } = {}) {
  const j = job || {};
  const chips = [];
  // The role is the field the id was read out of, which is the only place it
  // can be known from: "qwen" translates and "qwen3" speaks.
  for (const [role, key] of [["Dubbing", j.dub_mode], ["Separation", j.separation], ["STT", j.stt_engine],
                             ["Translation", j.translator], ["TTS", withTts ? j.tts : null]]) {
    const known = key ? ENGINE_LABELS[String(key).toLowerCase()] : null;
    if (known) chips.push({ role, ...known });
  }
  const tts = chips.find((c) => c.role === "TTS");
  if (tts) tts.label = voiceLabel(String(j.tts).toLowerCase(), voiceModels, true);
  const translation = chips.find((c) => c.role === "Translation");
  if (translation) translation.label = translatorLabel(j);
  // A Perso dubbing names the voice model it was made with: "Perso Oriole".
  const dubbing = chips.find((c) => c.role === "Dubbing");
  if (dubbing && modelLabel(j.perso_model)) dubbing.label += ` ${modelLabel(j.perso_model)}`;
  if (chips.length === 0) return [];   // nothing known -- say nothing at all
  const quality = withQuality ? qualityChip(j.quality) : null;
  // Quality leads the row: it is the one choice the user made by hand, where
  // the three engines below it are mostly whatever the app had installed.
  if (quality) chips.unshift(quality);
  return chips;
}

// The role words as a person reads them, in the language of the moment. The
// chips keep the short ones, which the code compares.
const ROLE_WORDS = {
  get Dubbing() { return t("Dubbing"); }, get Separation() { return t("Background separation"); },
  get STT() { return t("Transcription"); }, get Translation() { return t("Translation"); },
  get TTS() { return t("Voice"); },
};

/**
 * One line naming what did each part of a dub: "Fast mode · Separation Perso ·
 * Transcription Perso · Translation ChatGPT · Voice Qwen3-TTS 1.7B". A row of
 * bare names ("Perso · Perso · ChatGPT") did not say which was which.
 */
export function engineLine(job, opts) {
  return engineChips(job, opts)
    .map((c) => [ROLE_WORDS[c.role] || c.role, c.label].filter(Boolean).join(" ")).join(" · ");
}

/** A job's start time as "YYYY-MM-DD HH:MM" in the user's own timezone. */
export function startedLabel(created) {
  if (!created) return "";
  const d = new Date(created);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
