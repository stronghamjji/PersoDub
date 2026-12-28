import { analyticsFile, CLIENTS, classifyError, countEvent, dubFacts, resolveAnalyticsMode } from "./analytics.js";
import { envWithKit } from "./kitEnv.js";
import { EDITION } from "./edition.js";
import { IS_WIN } from "./platform.js";
import { collectEnvironment } from "./report.js";
import { torchVariantFor } from "./installSpec.js";
import { freeSpaceAt } from "./config.js";
import { runProbes } from "./diagnostics.js";

// Usage counts. What leaves, and the switches that stop it, are decided in
// analytics.js; this is only the wiring. Every call is fire-and-forget:
// a count must never delay a launch, and countEvent never rejects, so a dead
// endpoint or a full disk costs a number and nothing else.
const COUNT_ENDPOINT = "https://persodub-count.persodub.workers.dev";

// Whether a Perso key is set -- decided here so the key itself never comes
// near the count; what travels is yes or no.
export const hasPersoKey = (kitDir) => (envWithKit(kitDir).PERSO_API_KEY || "").trim() !== "";

/** What the computer is, for the day's launch (owner, 2026-11-23): the facts a failure report reads (report.js)
 *  and, on Windows, the NVIDIA card's name and memory. Never rejects; what could not be read is left out. */
export async function launchSpecs(kitDir, { win = IS_WIN, probes = runProbes } = {}) {
  try {
    const env = collectEnvironment({ torchVariant: torchVariantFor(kitDir), freeDiskBytes: await freeSpaceAt(kitDir) });
    // shortcut: nvidia-smi alone, so an AMD or Intel card has no name here; read Win32_VideoController when those cards matter.
    const [gpuName = "", , memory = ""] = win ? String((await probes(["gpu"], { kitDir })).gpu?.nvidia || "").split(",") : [];
    return {
      cpu: env.cpu.slice(0, 100), cores: env.cores, ram_gb: env.ramGb, disk_gb: env.freeDiskGb, arch: env.arch, platform: env.platformKey,
      gpu_name: gpuName.trim().slice(0, 100), gpu_vram_gb: Math.round(parseInt(memory, 10) / 1024),   // "10240 MiB"
    };
  } catch { return {}; }
}

// The shape a job id has. An id the page hands over is checked against it
// before it goes anywhere near a URL: the page is a web page.
export const isJobId = (id) => /^[0-9a-f]{6,32}$/.test(String(id || ""));

/** countUsage(event, kitDir, errorCode, step, facts), for this app. */
export function usageCounter(app, fetchImpl = fetch) {
  function analyticsMode(kitDir) {
    return resolveAnalyticsMode({ isPackaged: app.isPackaged, env: envWithKit(kitDir) });
  }

  return function countUsage(event, kitDir, errorCode, step, facts = {}) {
    try {
      const mode = analyticsMode(kitDir);
      if (mode === "off") return;
      void (async () => countEvent(event, {
        mode,
        stateFile: analyticsFile(app),
        url: COUNT_ENDPOINT,
        // main.js gives the system's network first (its outFetch).
        fetchImpl,
        os: IS_WIN ? "windows" : "mac",
        version: app.getVersion(),
        edition: EDITION,
        errorCode,
        step,
        // A dub's Perso facts (dubFacts) or a launch's key flag; analytics.js
        // decides which of them may leave and in what words.
        ...facts,
        ...(event === "app_launch" ? { specs: await launchSpecs(kitDir) } : {}),
      }))();
    } catch { /* a count is never worth interrupting a launch for */ }
  };
}

/** How a dub ended, as the dub_finished step carries it (events.js track):
 *  done, on_perso (a free-plan workspace's Perso dubbing, seen on Perso's
 *  site), failed or cancelled; where a failure stopped (the last stage the
 *  job's record timed) and the one word for why; how it ran, how long the
 *  video was and how long the job took -- off the job's own record, and
 *  whatever it lacks left out. */
// A model's name as one short word for the charts (ui/src/dubTrack.mjs modelWord).
const modelWord = (v) => String(v).toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 32);

export function dubFinishedProps(status, code, job) {
  const outcome = status === "done" || status === "on_perso" ? status : status === "error" ? "failed" : "cancelled";
  const facts = dubFacts(job);
  const stage = Object.keys((job && job.stage_seconds) || {}).at(-1);
  return {
    outcome,
    ...(outcome === "failed" && stage ? { stage } : {}),
    ...(code ? { reason: code } : {}),
    ...(facts.engines ? { mode: facts.engines.dub_mode === "perso" ? "perso" : "local" } : {}),
    ...(Number.isInteger(facts.seconds) ? { minutes: Math.round(facts.seconds / 60), video_seconds: facts.seconds } : {}),
    ...(Number.isInteger(job && job.elapsed_seconds) ? { seconds: job.elapsed_seconds } : {}),
    // What it spent on Perso, a failed or cancelled one too (app/perso_client.py end_credit_watch).
    ...(Number.isInteger(facts.credits) ? { credits: facts.credits } : {}),
    // Which models it ran on, free or paid (owner, 2026-11-27).
    ...Object.fromEntries([["stt", "stt_engine"], ["translator", "translator"],
      ["voice", job && job.dub_mode === "perso" ? "perso_model" : "tts"], ["separation", "separation"]]
      .filter(([, k]) => job && job[k]).map(([name, k]) => [name, modelWord(job[k])])),
    ...(Number.isInteger(job && job.quality) && job.quality > 0 ? { quality: job.quality } : {}),
    // What ran, beside what was chosen: the model the translator answered with ("gpt-5.6-luna") and what separated
    // the voice (app/jobs.py translator_model, separation_model).
    ...Object.fromEntries(["translator_model", "separation_model"].filter((k) => job && job[k]).map((k) => [k, modelWord(job[k])])),
    ...linesProps(job && job.result),
    // Carried on with Resume at least once: not a first run's end.
    ...(job && job.resumed === true ? { resumed: true } : {}),
    // Which Claude started it, if one did: the dub_finished step tells the two apart.
    ...(facts.client ? { client: facts.client } : {}),
    ...videoProps(job),
  };
}

/** How whole a dubbing made on this computer is (app/pipeline.py _result_of): its lines, and how many of them have
 *  no voice, got no translation, or were cut short. A result with no lines (a Perso dubbing) says nothing. */
function linesProps(result) {
  if (!result || !(result.num_segments > 0)) return {};
  const count = (v) => Number.isInteger(v) && v >= 0;
  return Object.fromEntries([["lines", "num_segments"], ["lines_silent", "lines_silent"],
    ["lines_untranslated", "lines_untranslated"], ["lines_clipped", "clipped_count"]]
    .filter(([, k]) => count(result[k])).map(([name, k]) => [name, result[k]]));
}

/** What kind of video it was: the languages, the file's type, pixels and megabytes, and the speakers the app told
 *  apart (app/dub_launch.py _note_video). Never its name, the project's or a link: what a person named or typed
 *  does not leave the computer. Whatever is missing is left out. */
function videoProps(job) {
  if (!job) return {};
  // The first part of the code, two or three letters (ui/src/dubTrack.mjs langWord): "fil" and "yue" are not "fi" and "yu".
  const lang = (v) => { const m = /^([a-z]{2,3})(?:[-_]|$)/i.exec(String(v ?? "")); return m ? { v: m[1].toLowerCase() } : null; };
  const count = (v) => Number.isInteger(v) && v >= 0;
  return {
    ...(lang(job.language_code) ? { target_lang: lang(job.language_code).v } : {}),
    ...(lang(job.source_lang) ? { source_lang: lang(job.source_lang).v } : {}),
    ...(/^[a-z0-9]{1,8}$/i.test(job.file_ext ?? "") ? { file_ext: String(job.file_ext).toLowerCase() } : {}),
    ...Object.fromEntries(["video_width", "video_height", "video_mb", "speakers_found"]
      .filter((k) => count(job[k])).map((k) => [k, job[k]])),
  };
}

/** The page's word that a dub, an erase, a burn or a separation ended: counted, a
 *  failure reported, and a finished job's record sent. A dub's end is also
 *  the dub_finished step (`track`), a cancel's too. */
export function registerUsageIpc({ ipcMain, ctx, countUsage, sendReport, shellLog, lastRunClosedByUser, track = () => {} }) {
  // A finished job's own record: which engines it ran, what it spent on Perso
  // and how long the video was, for the usage count -- which must not take the
  // page's word for any of it. A backend that will not answer costs the facts,
  // never the count.
  async function fetchJob(jobId) {
    if (!jobId || !ctx.engines || !ctx.engines.url) return null;
    try {
      const res = await fetch(`${ctx.engines.url}/api/dub/jobs/${jobId}`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) shellLog(`[persodub-usage] the finished job's record was not read: HTTP ${res.status}`, "WARN");
      return res.ok ? await res.json() : null;
    } catch (err) {
      shellLog(`[persodub-usage] the finished job's record was not read: ${err?.name}${err?.code ? ` ${err.code}` : ""}`, "WARN");
      return null;
    }
  }

  // Where a job the app died under had got to. Its record never got one (stage_seconds lands with the ending),
  // so the engine reads it off the job's own file, as it does for a failure report (app/api/report.py).
  async function fetchStage(jobId) {
    try {
      const res = await fetch(`${ctx.engines.url}/api/report/bundle?job=${jobId}`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) shellLog(`[persodub-usage] the stage a job stopped in was not read: HTTP ${res.status}`, "WARN");
      return res.ok ? (await res.json()).job.stage : undefined;
    } catch (err) {
      shellLog(`[persodub-usage] the stage a job stopped in was not read: ${err?.name}${err?.code ? ` ${err.code}` : ""}`, "WARN");
      return undefined;
    }
  }

  // A job that finished sends its record (src/reporting.js, code "ok"): the
  // logs a failure would send, and how long the job took, off its own record
  // (`job` when the caller already has it). A job the page could not name has
  // no log to send, so it sends nothing.
  async function sendRecord(kind, jobId, job) {
    if (!jobId) return;
    const { timing, client } = dubFacts(job || await fetchJob(jobId));
    sendReport({ kind, kitDir: ctx.bootedKitDir, code: "ok", jobId, timing, ...(client ? { client } : {}) });
  }

  // A dub finished. The page cannot be trusted to name the outcome or the
  // reason -- it is a web page served over http -- so the status is checked
  // against the two that count and the detail is reduced to one published
  // word here. A cancel is not a failure and is deliberately not counted.
  // A job is counted and reported once. The page calls this every time it
  // draws a finished job -- opening it from the list, walking back to it, the
  // last screen being restored at launch -- and nothing remembered that the
  // job had already been sent. Nine pairs of duplicate issues came of it, and
  // the second of each pair arrived empty: a job's log is deliberately not
  // saved to disk (app/jobs.py SAVED_FIELDS), so after a restart the page has
  // nothing to send, an empty message fingerprints differently from the real
  // one, and the relay files it as a failure nobody had seen (2026-09-18).
  const countedJobs = new Set();
  ipcMain.on("shell:count-dub", async (_e, msg) => {
    const status = msg && msg.status;
    if (status !== "done" && status !== "on_perso" && status !== "error" && status !== "cancelled") return;
    const detail = String((msg && msg.detail) || "");
    // Only the shell may name the job: the page is a web page, so its id is
    // checked against the shape a job id has before it is put in a URL.
    const jobId = isJobId(msg && msg.job) ? msg.job : undefined;
    // By job and how it ended: "이어서 하기" carries a failed or stopped job
    // on under the same id, and its new end is a new record (owner, 2026-11-27).
    // shortcut: a job that fails, is carried on and fails again in one run is
    // counted once; the run-count the engine would need for it is not kept.
    if (jobId) {
      if (countedJobs.has(`${jobId}:${status}`)) return;
      countedJobs.add(`${jobId}:${status}`);
    }
    // Which parts went through Perso, what it cost and how long the video
    // was -- off the job's own record, not the page's message.
    const job = await fetchJob(jobId);
    // A dub the app was killed under is not a failure of the dub. The engine
    // marks it on restore (app/jobs.py: a job still "running" becomes an error
    // reading "interrupted"), and the page's log tail is empty by then, so
    // without this the report went out as "unknown" -- indistinguishable from
    // a crash. It is still reported, under its own name, because an engine
    // that keeps taking the app down with it looks exactly like this from here
    // (user, 2026-09-18).
    const code = status === "error"
      ? (job && job.error === "interrupted" ? "interrupted" : classifyError(detail))
      : undefined;
    // Only a dubbing: a job of another kind the page drew here is not one.
    if (!job || !job.kind || job.kind === "dub") {
      const stage = code === "interrupted" ? await fetchStage(jobId) : undefined;
      track("dub_finished", { ...dubFinishedProps(status, code, job), ...(stage ? { stage } : {}) });
    }
    // A cancel is a step in the charts, never a count or a report.
    if (status === "cancelled") return;
    // Done on Perso is a dubbing made: only the file stayed on Perso's site.
    const made = status === "done" || status === "on_perso";
    const facts = dubFacts(job);
    const { client } = facts;
    countUsage(made ? "dub_success" : "dub_failure", ctx.bootedKitDir, code, undefined, facts);
    if (made) return sendRecord("dub", jobId, job);
    // The user closed the app on it: not a fault, so no issue (user,
    // 2026-09-28). Still counted above, as "interrupted".
    if (status === "error" && code === "interrupted" && lastRunClosedByUser) {
      shellLog("[persodub-report] not sent (interrupted): the app was closed normally");
      return;
    }
    // Only a failure is worth a report.
    if (status === "error") {
      // An interrupted job has no log left to send, and an empty body reads as
      // "(no message)" in the issue. Say what happened instead.
      const message = code === "interrupted"
        ? "The app stopped without a normal quit while this job was still running."
        : detail;
      sendReport({ kind: "dub", kitDir: ctx.bootedKitDir, code, message, jobId, ...(client ? { client } : {}) });
    }
  });

  // An erase that ended. Same rules as a dub's: a failure is reported and a
  // finished one sends its record, a cancel is neither, and the job id is
  // checked against the shape an id has before it goes anywhere near a URL.
  // Erasing subtitles is the new thing in 0.5.5 and so the likeliest of the
  // three to fail on a machine nobody here has seen -- and it was the only
  // kind that sent nothing at all (user, 2026-09-11).
  ipcMain.on("shell:count-erase", (_e, msg) => {
    const status = msg && msg.status;
    if (status !== "done" && status !== "error") return;
    const detail = String((msg && msg.detail) || "");
    const code = status === "error" ? classifyError(detail) : undefined;
    // The page says which Claude started it (it has the job's list entry); a web page's word, so it is held to the three.
    const client = CLIENTS.has(msg && msg.client) ? msg.client : undefined;
    countUsage(status === "done" ? "erase_success" : "erase_failure", ctx.bootedKitDir, code, ...(client ? [undefined, { client }] : []));
    const jobId = isJobId(msg && msg.job) ? msg.job : undefined;
    if (status === "done") return sendRecord("erase", jobId);
    // No job in hand here (a failed erase's record is not read), so the page's checked word is what the report carries.
    sendReport({ kind: "erase", kitDir: ctx.bootedKitDir, code, message: detail, jobId, ...(client ? { client } : {}) });
  });

  // A Text to speech job that stopped with an error (a stop pressed is not one): the one word for why goes back to the
  // page for its tool_finished step, and a failure is reported as an erase's is -- but with a sentence of the report's
  // own for that word, and with no job id, so neither the engine's error (which may quote a typed line) nor the job's
  // log (its folder is named for the script's first words, its lines name the voice) goes. A job once.
  ipcMain.handle("shell:count-voice", (_e, msg) => {
    const detail = String((msg && msg.detail) || "");
    const code = detail === "interrupted" ? "interrupted" : classifyError(detail);
    const jobId = isJobId(msg && msg.job) ? msg.job : undefined;
    if (jobId) {
      if (countedJobs.has(`${jobId}:voice`)) return code;
      countedJobs.add(`${jobId}:voice`);
    }
    if (code === "interrupted" && lastRunClosedByUser) return code;
    const client = CLIENTS.has(msg && msg.client) ? msg.client : undefined;
    sendReport({ kind: "voice", kitDir: ctx.bootedKitDir, code, message: `The voice job stopped: ${code}`, ...(client ? { client } : {}) });
    return code;
  });

  // A burn that ended (Burn in subtitles: a captions project's download). A
  // count and nothing more -- no report, no record: whether it finished, and
  // a failure's one word for why (1.0.4).
  ipcMain.on("shell:count-burn", (_e, msg) => {
    const status = msg && msg.status;
    if (status !== "done" && status !== "error") return;
    if (status === "done") return countUsage("burn_success", ctx.bootedKitDir);
    countUsage("burn_failure", ctx.bootedKitDir, classifyError(String((msg && msg.detail) || "")));
  });
}
