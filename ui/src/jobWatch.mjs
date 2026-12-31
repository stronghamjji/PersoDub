// Which jobs ended since the last look at the list, whatever screen is open
// (owner, 2026-11-27: a finished dubbing or erase says so). Home's own poll
// stops off Home, so app.mjs reads the list for this on its own clock.
import { langWord, modelWord } from "./dubTrack.mjs";

const LIVE = new Set(["queued", "running", "cancelling"]);

/** What a Text to speech job's steps say of it, off its record (the list's entry or the page's own): how it ran
 *  (mode: the Perso model is "perso", as in lines_remade), the model's word, the language and, where the record has
 *  them, the lines in the script. Whatever is not known is left out. */
export function voiceProps(job) {
  return {
    ...(job.voice_model ? { mode: job.voice_model === "perso" ? "perso" : "local", voice: modelWord(job.voice_model) } : {}),
    ...(langWord(job.language_code) ? { target_lang: langWord(job.language_code) } : {}),
    ...(Array.isArray(job.lines) && job.lines.length ? { lines: job.lines.length } : {}),
  };
}

/** How a Text to speech job ended, as a step, once per job and ending (the guard the list watch and the voice page
 *  share, so a job nobody has open is told too, and one on screen is not told twice). A failure asks the shell for
 *  its one word (shell:count-voice, which also reports it); `credits` is what Perso quoted for it. Never throws. */
export async function voiceEnded(job, { shell, countedOnce, record, credits }) {
  try {
    if (!job || countedOnce(job.id, job.status)) return;
    const outcome = job.status === "done" || job.status === "cancelled" ? job.status : "failed";
    let reason = {};
    if (outcome === "failed") {
      let word = "";
      try { word = await shell?.countVoice?.(job.error || "", job.id, ...(job.client ? [job.client] : [])); } catch { /* the step goes without */ }
      reason = { reason: word || "unknown" };
    }
    record("tool_finished", { tool: "voice", outcome, ...reason, ...voiceProps(job),
      ...(outcome === "done" && credits > 0 ? { credits: Math.round(credits) } : {}), ...(job.client ? { client: job.client } : {}) });
  } catch { /* counting must never break the tick */ }
}

/** `see(jobs)` with each fresh list; `onEnd(job)` for a job that was live
 *  last time and has one of `ends` now (done or failed unless told otherwise:
 *  a stop pressed is not news for the notice); a job absent last time is news
 *  too when its ending is in `fresh` (one that failed inside a single tick). */
export function createJobWatch(onEnd, ends = ["done", "error"], fresh = []) {
  let last = null;   // id -> status, after the first look
  return function see(jobs) {
    const now = new Map((jobs || []).map((j) => [j.id, j.status]));
    if (last) {
      for (const j of jobs || []) {
        const was = last.get(j.id);
        if (ends.includes(j.status) && (LIVE.has(was) || (was === undefined && fresh.includes(j.status)))) onEnd(j);
      }
    }
    last = now;
  };
}

/** `onChange()` when the list's ids or statuses differ from the last look
 *  (not on the first look: the page load draws that one). The server's order
 *  counts too; a reorder alone costs one harmless redraw. */
export function createListWatch(onChange) {
  let last = null;
  return function see(jobs) {
    const key = (jobs || []).map((j) => `${j.id}:${j.status}`).join(",");
    if (last !== null && key !== last) onChange();
    last = key;
  };
}

/** Says, once, that a job a user's own Claude started has started (its
 *  list entry carries `client`; a job started in the app has none). Whatever
 *  its status at this look: a job that failed inside one tick still started.
 *  Once per job through `countedOnce`, which survives a reload; the 24-hour
 *  window keeps a reload from saying old history as new starts. `said` is this
 *  page's own memory of ids: the stored one fails open when it cannot write, and
 *  the list is read every 3 seconds. */
export function sayOutsideStarts(jobs, { record, startedFromJob, countedOnce, said, now = Date.now }) {
  for (const job of jobs || []) {
    const kind = job.kind || "dub";
    if (!job.client || (kind !== "dub" && kind !== "erase" && kind !== "voice") || !(now() - Date.parse(job.created) < 24 * 3600 * 1000)) continue;
    if (said.has(job.id)) continue;
    said.add(job.id);
    if (countedOnce(job.id, "started")) continue;
    if (kind !== "dub") record("tool_started", { tool: kind, from: "outside", client: job.client, ...(kind === "voice" ? voiceProps(job) : {}) });
    else record("dub_started", { ...startedFromJob(job), client: job.client });
  }
}

/** Tells the shell how a job ended, for the job nobody opened (one a user's
 *  own Claude started): the screens count only what they draw. Once per job
 *  and ending, the same guard the screens use. Never throws. */
export async function countEnded(job, { shell, fetch, countedOnce, record }) {
  try {
    if (!shell) return;
    const kind = job.kind || "dub";
    if (kind === "erase") {
      const cancelled = job.status === "cancelled";
      if ((cancelled && !job.client) || countedOnce(job.id, job.status)) return;
      // The shell counts a stop as nothing, but which Claude's erase ended, and how, is still told apart.
      if (!cancelled) shell.countErase?.(job.status === "done" ? "done" : "error", job.error || "", job.id, ...(job.client ? [job.client] : []));
      if (job.client) record?.("tool_finished", { tool: "erase", outcome: job.status === "done" || cancelled ? job.status : "failed", client: job.client });
    } else if (kind === "voice") {
      await voiceEnded(job, { shell, countedOnce, record });
    } else if (kind === "dub" && !countedOnce(job.id, job.status)) {
      // The list carries no logs. Never the first line: it holds the video's name.
      let detail = job.error || "";
      try {
        const r = await fetch(`/api/dub/jobs/${job.id}`);
        if (r.ok) detail = ((await r.json()).logs || []).slice(1).slice(-6).join("\n");
      } catch { /* a count with less detail beats a failure nobody hears of */ }
      shell.countDub?.(job.status, detail, job.id);
    }
  } catch { /* counting must never break the tick */ }
}
