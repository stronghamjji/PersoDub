import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { STEP_IDS } from "./installSpec.js";
import { EDITION } from "./edition.js";
import { readWindowsText } from "./windowsText.js";

// Usage counts. The decisions live here as pure functions so they can be tested
// without Electron; usageIpc.js and the renderer do the wiring. What a payload is
// allowed to contain is fixed by buildPayload below and repeated in
// docs/privacy.md's "Usage counts" -- the two must not drift. The count worker
// (not in this repository) accepts exactly these names; a dub's are stt,
// separation, mode, credits, seconds and, from 0.8.6, started_hour,
// elapsed_seconds, sep_seconds, stt_seconds, translate_seconds, voice_seconds,
// and from 1.0.4 source_lang and target_lang. A burn (Burn in subtitles, 1.0.4)
// sends burn_success or burn_failure and, on a failure, its error_code.

const DAILY_EVENTS = new Set(["app_launch"]);
const FAILURE_EVENTS = new Set(["dub_failure", "install_failure", "erase_failure", "burn_failure"]);

// The published list. An error code that is not on it becomes "unknown" rather
// than travelling verbatim -- that is what keeps a stray path or message, which
// is what real error text is full of, out of the request.
// The install steps, imported from the one place they live (installSpec.js,
// same main process) -- a copy here once drifted on a rename and the failing
// step travelled as "unknown".
export const INSTALL_STEPS = new Set(STEP_IDS);

export const ERROR_CODES = new Set([
  "path-too-long", "disk-full", "network", "permission", "engine-start",
  "out-of-memory", "timeout", "unsupported-format", "engine-crash", "step-failed",
  // One per service and reason. "cloud-refused" is what 0.5.4 and earlier send
  // and stays on the list for as long as they are running -- dropping it would
  // turn every one of their refusals into "unknown".
  "cloud-refused", "perso-busy", "perso-credits", "perso-key", "perso-failed",
  // A video longer than the Perso plan allows (F4008; the free plan stops at
  // one minute). The user's plan, not our code (2026-10-19).
  "perso-length",
  // A voice model the Perso plan does not cover (VT40314; FINCH and NIGHTINGALE
  // need Pro). The user's plan, not our code (2026-10-19).
  "perso-plan",
  "gemini-busy", "gemini-quota",
  // Four families that were all "unknown" until 0.6.1. Every one of them was
  // a real, repeated failure nobody could see (2026-09-15).
  "model-download", "engine-500", "perso-bad-request", "translate-parse",
  // The app was closed while the job was still running (app/jobs.py marks it
  // on restore). Its own word so it reads apart from a real crash (2026-09-18).
  "interrupted",
  // A certificate the computer's Python refused: something on the machine or
  // the company network signing HTTPS itself (2026-10-15).
  "certificate",
  // Burn in subtitles asked for a subtitle file that is not there (app/api/
  // results.py, 404). The user's files, not our code (2026-11-05).
  "no-subtitle-file",
  // Sentences real reports carried as "unknown" (issues of 2026-11-09..29): the
  // user's video or ChatGPT account, and the window closed during an install.
  "no-speech", "chatgpt-signed-out", "chatgpt-limit", "chatgpt-busy", "window-closed",
  "unknown",
]);

/**
 * Should this run report at all?
 *  - "off":   never touch the network. A from-source run is always off (its
 *             counts would be the developer's own), and a packaged build is
 *             silenced by either the Settings switch or PERSODUB_NO_ANALYTICS=1.
 *  - "debug": print the payload instead of sending it, so anyone can see
 *             exactly what would leave. PERSODUB_ANALYTICS_DEBUG=1.
 *  - "on":    send.
 * An off switch wins over debug: someone who asked for silence gets silence,
 * not a printed copy of the thing they turned off.
 */
export function resolveAnalyticsMode({ isPackaged, env, settingOff = false }) {
  if (!isPackaged) return "off";
  if (settingOff) return "off";
  if ((env.PERSODUB_NO_ANALYTICS || "") === "1") return "off";
  if ((env.PERSODUB_ANALYTICS_DEBUG || "") === "1") return "debug";
  return "on";
}

/**
 * A launch counts once a day, so the number tracks machines rather than how
 * often someone restarts. A dub counts every time, because "how many did they
 * actually finish" is the question those events exist to answer.
 */
export function shouldReport({ event, lastDay, today }) {
  if (!DAILY_EVENTS.has(event)) return true;
  return lastDay !== today;
}

const DUB_EVENTS = new Set(["dub_success", "dub_failure"]);

// Which Claude started a job from outside the app (app/mcp_server.py): the four words the engine and the record
// server (relay/events-logic.js) also know. Any other value, from a page or a job record, never leaves.
export const CLIENTS = new Set(["claude_code", "claude_desktop", "claude_desktop_code", "other"]);
const COUNT_CLIENT_EVENTS = new Set([...DUB_EVENTS, "erase_success", "erase_failure"]);

// Which side a stage ran on, off the job's own engine field. "perso" is the
// one word that means Perso; any other engine the job could name is this
// machine, and the engine's name itself never travels.
const persoOrLocal = (v) => (v === "perso" ? "perso" : "local");
// A count that is a count: a whole, non-negative number. Anything else is left
// out of the message, and the table stores NULL for it.
const isCount = (n) => Number.isInteger(n) && n >= 0;
// What a launch may say of the computer, and the shape each must have to leave (owner, 2026-11-23).
const specText = (v) => typeof v === "string" && v.length > 0 && v.length <= 100;
const SPECS = {
  cpu: specText, cores: isCount, ram_gb: isCount, disk_gb: isCount, gpu_name: specText, gpu_vram_gb: isCount,
  arch: (v) => v === "arm64" || v === "x64", platform: (v) => ["mac", "win-gpu", "win-cpu"].includes(v),
};
// A language as a code (en, ko, pt-BR, zh-Hans) and nothing else: a name, a
// path or any other text is left out, and the dashboard decides what a
// missing one reads as.
const isLangCode = (v) => typeof v === "string" && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(v);

// A step's seconds by the name the job's record keeps it under (app/jobs.py
// timed_step, app/stages.py) -> the name it travels as. Only these four leave.
const STAGE_FIELDS = [["separate", "sep_seconds"], ["transcribe", "stt_seconds"],
                      ["translate", "translate_seconds"], ["synthesize", "voice_seconds"]];

/** How long a job ran, off its record (dubFacts' timing), by the names the
 *  count sends it under: its whole seconds and each of the four steps'. Whole
 *  numbers only, and a step that did not run is left out rather than sent as
 *  0. A finished job's record (report.js) carries the same. */
export function timingSeconds(timing) {
  const out = {};
  if (!timing) return out;
  if (isCount(timing.elapsed_seconds)) out.elapsed_seconds = timing.elapsed_seconds;
  for (const [stage, field] of STAGE_FIELDS) {
    const n = (timing.stage_seconds || {})[stage];
    if (isCount(n)) out[field] = n;
  }
  return out;
}

/** The whole message. A field not named here cannot leave. */
export function buildPayload({ event, os, version, device, edition, errorCode, step,
                               engines, credits, seconds, timing, languages, persoKey, specs, client }) {
  const payload = { event, os, version, device };
  // Which build sent it (1.0.1), which the dashboard counts by: this build's
  // name (edition.js EDITION), or nothing.
  if (edition === EDITION) payload.edition = edition;
  if (FAILURE_EVENTS.has(event)) {
    payload.error_code = ERROR_CODES.has(errorCode) ? errorCode : "unknown";
  }
  // Which of the twelve steps died. Only install failures have one, and only a
  // published id travels -- the same rule as error codes, for the same reason.
  // A failure before any step has run (a path or space preflight) carries none.
  if (event === "install_failure" && step !== undefined) {
    payload.step = INSTALL_STEPS.has(step) ? step : "unknown";
  }
  // Which Claude started the job: it must be told apart from a job started in the app, so only these words.
  if (COUNT_CLIENT_EVENTS.has(event) && CLIENTS.has(client)) payload.client = client;
  // Which parts of a dub went through Perso, what that one job cost, and how
  // long the video was in seconds (0.6.4; 0.6.2 and 0.6.3 sent minutes) -- read
  // off the job's record (dubFacts), so a dub the shell could not look up says
  // nothing rather than "local". Two words for the stages and two whole
  // numbers: no engine name, no balance, no title.
  if (DUB_EVENTS.has(event)) {
    if (engines) {
      payload.stt = persoOrLocal(engines.stt_engine);
      payload.separation = persoOrLocal(engines.separation);
      payload.mode = persoOrLocal(engines.dub_mode);
    }
    if (isCount(credits)) payload.credits = credits;
    if (isCount(seconds)) payload.seconds = seconds;
    // When it started (the computer's hour, 0-23), how long it ran, and each
    // step's seconds (0.8.6): whole numbers only, and a step that did not run
    // is left out rather than sent as 0.
    if (timing) {
      if (isCount(timing.started_hour) && timing.started_hour < 24) payload.started_hour = timing.started_hour;
      Object.assign(payload, timingSeconds(timing));
    }
    // The original's language and the dubbing's (1.0.4), as codes only. An
    // original not known yet is left out.
    if (languages) {
      if (isLangCode(languages.source)) payload.source_lang = languages.source;
      if (isLangCode(languages.target)) payload.target_lang = languages.target;
    }
  }
  // Whether a Perso key is set when the app starts -- yes or no, never the key.
  if (event === "app_launch" && typeof persoKey === "boolean") {
    payload.perso_key = persoKey ? "yes" : "no";
  }
  if (event === "app_launch" && edition === EDITION) {
    for (const [field, ok] of Object.entries(SPECS)) if (ok(specs?.[field])) payload[field] = specs[field];
  }
  return payload;
}

/**
 * What a job's own record tells the count: its engine fields, the Perso
 * credits it spent, its length in seconds, how long it ran (the record's
 * started_hour, elapsed_seconds and stage_seconds, app/jobs.py), and its two
 * languages (source_lang, language_code). A record the
 * shell could not fetch gives nothing, and buildPayload then sends nothing for it.
 *
 * Seconds, not minutes. 0.6.2 and 0.6.3 sent whole minutes and two thirds of
 * what they sent read 0, because most of the videos people put in are under
 * thirty seconds and a rounded minute is 0 for all of them -- the length was
 * there and the rounding threw it away.
 *
 * Credits go out rounded to the nearest whole number: a Perso job's
 * cost can be a fraction now (0.24 a second), the count worker, which is not
 * in this repository, takes only whole numbers for it and stores anything else
 * as NULL, and buildPayload drops a fraction too. The job's own record keeps
 * the exact cost.
 */
export function dubFacts(job) {
  if (!job || typeof job !== "object") return {};
  const { stt_engine, separation, dub_mode } = job;
  return {
    engines: { stt_engine, separation, dub_mode },
    credits: Number.isFinite(job.perso_credits) && job.perso_credits >= 0
      ? Math.round(job.perso_credits) : undefined,
    seconds: Number.isFinite(job.duration) ? Math.round(job.duration) : undefined,
    timing: { started_hour: job.started_hour, elapsed_seconds: job.elapsed_seconds,
              stage_seconds: job.stage_seconds },
    languages: { source: job.source_lang, target: job.language_code },
    ...(CLIENTS.has(job.client) ? { client: job.client } : {}),
  };
}

/**
 * Post one payload. Resolves true only on a delivered 2xx; offline, DNS
 * failure, a hung endpoint and a rejected payload all resolve false. It never
 * rejects and never retries -- a usage count is not worth a second of the
 * user's time, and certainly not an error dialog.
 */
export async function report(payload, { url, timeoutMs = 3000, fetchImpl = fetch }) {
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The two things that have to outlive a restart: the install id, and the day a
 * launch was last counted.
 *
 * A missing id is minted here but NOT written -- saveState is the only thing
 * that touches disk, and the launch keeps one from the first run on
 * (keepDevice), counts on or off.
 *
 * A state file that cannot be parsed is treated as absent rather than fatal.
 * Losing a count is nothing; refusing to launch over a corrupt counter file
 * would be absurd.
 */
export function loadState(file) {
  let saved = {};
  try {
    saved = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    saved = {};
  }
  const device = /^[0-9a-f]{32}$/.test(saved?.device)
    ? saved.device
    : randomBytes(16).toString("hex");
  const lastDay = typeof saved?.lastDay === "string" ? saved.lastDay : null;
  return { device, lastDay };
}

/** Persist state. Like everything else here, a failure is not worth a word. */
export function saveState(file, { device, lastDay = null }) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ device, lastDay }));
  } catch {
    // A read-only or full disk costs a count, not a launch.
  }
}

/**
 * The computer's id as saved, or "" -- never a new one. Every report and job
 * record names the computer by it (reporting.js), and only the launch makes
 * one (keepDevice).
 */
export function savedDevice(file) {
  try {
    const { device } = JSON.parse(readFileSync(file, "utf8"));
    return /^[0-9a-f]{32}$/.test(device) ? device : "";
  } catch {
    return "";
  }
}

/** Where the id and the last counted day live: userData, which outlives every
 *  kit and every update. */
export const analyticsFile = (app) => join(app.getPath("userData"), "analytics.json");

/**
 * This computer's id, made on its first launch and kept from then on (main.js
 * asks on every launch). It is the one number the private dashboard tells
 * computers apart by, so every report and job record carries it, counts on or
 * off (owner, 2026-10-22). Making it sends nothing: the counts still leave
 * only while their switch is on.
 */
export function keepDevice(file) {
  const saved = savedDevice(file);
  if (saved) return saved;
  const state = loadState(file);
  saveState(file, state);
  return state.device;
}

/**
 * The single call the app makes. Everything a caller could get wrong -- the off
 * switches, the once-a-day rule, persistence, timeouts, failure -- is settled
 * here so a call site is one line that cannot misbehave.
 *
 * Resolves to whether anything was delivered. Callers ignore it; the tests do
 * not. It never throws: a count must never be able to break a launch or a dub.
 */
export async function countEvent(event, {
  mode, stateFile, url, os, version, edition, errorCode, step,
  engines, credits, seconds, timing, languages, persoKey, specs, client,
  today = new Date().toISOString().slice(0, 10),
  timeoutMs, fetchImpl, log = console.log,
}) {
  // Before anything reads or writes disk: off sends nothing and writes
  // nothing. The id is the launch's to make (keepDevice), counts on or off.
  if (mode === "off") return false;

  const state = loadState(stateFile);
  if (!shouldReport({ event, lastDay: state.lastDay, today })) return false;

  const payload = buildPayload({ event, os, version, device: state.device, edition, errorCode, step,
                                 engines, credits, seconds, timing, languages, persoKey, specs, client });

  if (mode === "debug") {
    log(`[persodub-analytics] would send: ${JSON.stringify(payload)}`);
    return false;
  }

  const delivered = await report(payload, { url, timeoutMs, fetchImpl });

  // The day advances only on a delivered launch. An offline machine therefore
  // tries again next launch instead of quietly dropping itself from the count.
  // The id is written either way, so one machine keeps being one machine.
  saveState(stateFile, {
    device: state.device,
    lastDay: delivered && DAILY_EVENTS.has(event) ? today : state.lastDay,
  });
  return delivered;
}

// Real failure text is full of things that must not travel: home directories,
// project filenames, download URLs, sometimes a signed URL's token. Each rule
// matches on the machine-readable part -- an errno, a status word -- and throws
// the rest away. A message nobody has taught this table about becomes
// "unknown", which is the safe answer, not a reason to send the text instead.
// "Access is denied" (Windows error 5) in every language Windows can show
// itself in, lower-cased, without the final full stop. Exported for the test
// that tries each one.
export const ACCESS_REFUSED = [
  "access is denied",             // English
  "acesso negado",                // Portuguese (Brazil, Portugal)
  "acceso denegado",              // Spanish
  "accès refusé",                 // French
  "zugriff verweigert",           // German
  "accesso negato",               // Italian
  "toegang geweigerd",            // Dutch
  "adgang nægtet",                // Danish
  "åtkomst nekad",                // Swedish
  "ingen tilgang",                // Norwegian
  "käyttö estetty",               // Finnish
  "odmowa dostępu",               // Polish
  "přístup byl odepřen",          // Czech
  "prístup bol odmietnutý",       // Slovak
  "a hozzáférés megtagadva",      // Hungarian
  "acces refuzat",                // Romanian
  "достъпът е отказан",           // Bulgarian
  "pristup je odbijen",           // Croatian, Serbian (Latin)
  "приступ је одбијен",           // Serbian (Cyrillic)
  "dostop je zavrnjen",           // Slovenian
  "отказано в доступе",           // Russian
  "доступ запрещ",                // Russian, the other wording
  "доступ заборонено",            // Ukrainian
  "δεν επιτρέπεται η πρόσβαση",   // Greek
  "erişim engellendi",            // Turkish
  "juurdepääs on keelatud",       // Estonian
  "piekļuve liegta",              // Latvian
  "prieiga uždrausta",            // Lithuanian
  "הגישה נדחתה",                  // Hebrew
  "تم رفض الوصول",                // Arabic
  "การเข้าถึงถูกปฏิเสธ",           // Thai
  "truy cập bị từ chối",          // Vietnamese
  "akses ditolak",                // Indonesian
  "akses dinafikan",              // Malay
  "액세스가 거부",                 // Korean
  "アクセスが拒否",                // Japanese
  "拒绝访问",                      // Chinese (Simplified)
  "存取被拒",                      // Chinese (Traditional)
];

// A word without its accents, so "Accès refusé" and "Acces refuse" are the
// same word: a Windows whose display language is not its system language
// drops the accents its code page lacks before the message reaches the app
// (a Korean Windows showing Portuguese said "Nao e possivel", 2026-11-04).
// Both the table and the message go through this; the English patterns
// have no accents to lose.
const unaccented = (s) => s.normalize("NFD").replace(/\p{M}/gu, "");

const ERROR_PATTERNS = [
  [/ENOSPC|no space left|not enough space/i,         "disk-full"],
  [/EACCES|EPERM|permission denied/i,                "permission"],
  // Windows says the same refusal in the computer's own language, behind a
  // code that need not be EACCES: a Brazilian machine failed 33 times with
  // "EIO, Acesso negado." and every one counted as "unknown" (2026-10-29).
  [new RegExp(ACCESS_REFUSED.map(unaccented).join("|"), "i"), "permission"],
  [/path is too long|too long to install/i,          "path-too-long"],
  // pip and Python's ssl refusing a certificate. Ahead of "network" because
  // the answer is the machine's security software, not its connection: two
  // Windows laptops failed pip with "self-signed certificate in certificate
  // chain" and both reports said only "step-failed" (2026-10-15).
  // Chromium's own spelling (the update check and download, 2026-12-08): net::ERR_CERT_AUTHORITY_INVALID and kin.
  [/CERTIFICATE_VERIFY_FAILED|SSLCertVerificationError|self.signed certificate|unable to get local issuer certificate|net::ERR_CERT_/i, "certificate"],
  // The local voice engine's own sentences (the dubbing's "stopped responding", Text to speech's "is not running" and
  // the job log's "connection lost"), ahead of the general network rules so they win beside one in the last lines.
  [/voice engine (stopped responding|did not come back|is not running|connection lost)/i, "engine-crash"],
  // Both spellings of a connection that went away: node and curl print the
  // errno (ECONNREFUSED), Python prints the sentence ("[Errno 61] Connection
  // refused"). Only the errno was listed, so the commonest local failure of all
  // -- a dub reaching a voice engine that is not running -- was counted as
  // "unknown". Found by rebuilding a real failed job as a report, 2026-09-09.
  // Widening a rule can only move a message from "unknown" to "network"; no
  // message that already had a code can change, because every rule above this
  // one is tried first.
  // "fetch failed" is all the app's own download says when it cannot reach
  // the server; its reason rides in the error's cause (issue #250).
  // net::ERR_INTERNET_DISCONNECTED and kin are Chromium's (the update check, 2026-12-08); its certificate ones are above.
  [/ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|connection refused|connection reset|download failed|fetch failed|sha256 mismatch|net::ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|CONNECTION_\w+|NETWORK_\w+|TIMED_OUT|ADDRESS_UNREACHABLE|PROXY_\w+)/i, "network"],
  // A stage the machine could not finish in the time it was given. Its own
  // word, because the answer is a faster machine or a shorter video, and
  // lumping it in with a crash hid the commonest failure of all: twenty of
  // the thirty-two reports in the four days after 0.6.0 were this, every one
  // of them counted as "unknown" (2026-09-15).
  // Perso's own wait for its project running out (app/perso_client.py, "... timed out after 3600s (last said: ...)"):
  // Perso did not finish, not this computer being slow (2026-12-08).
  [/timed out after \d+s \(last said:/i,            "perso-failed"],
  // "it took too long" is ffmpeg's own time limit here (app/media.py run_new_file).
  [/timed out after|timed out|TimeoutExpired|it took too long/i, "timeout"],
  // "not enough memory" is torch's own wording (DefaultCPUAllocator), which
  // the /allocate/ rule below never matched -- it says "Allocator". Windows'
  // "paging file is too small" is os error 1455, in the computer's own
  // language around the number (issue #187).
  [/out of memory|not enough memory|ENOMEM|allocate|os error 1455|paging file/i, "out-of-memory"],
  [/unsupported|unrecognized codec|invalid data found/i, "unsupported-format"],
  [/did not become ready|exit \d+/i,                 "engine-crash"],
  // The two sentences results.py answers a burn with when the .srt is gone,
  // in both of the languages the app speaks (app/i18n).
  [new RegExp(["no subtitle file", "subtitle file not found", "입힐 자막 파일이 없어요", "자막 파일을 찾지 못했어요"]
    .map(unaccented).join("|"), "i"), "no-subtitle-file"],
  // The cloud service saying no. These sentences are the app's own published
  // words (app/pipeline.py's _NOTICE_ERRORS), and none of them is a fact about
  // the user's machine -- counting them as "unknown" made a service outage look
  // like a broken install (found rebuilding a real failed job as a report,
  // 2026-09-09).
  //
  // One word each, not a shared "cloud-refused": the counts are read a day at a
  // time, and "Perso was overloaded on the 11th" is the sentence they have to be
  // able to say. Lumped together, an outage and a used-up wallet were the same
  // word (user, 2026-09-11).
  //
  // Last in the table on purpose: every machine-side rule above is tried first.
  [/temporarily unavailable/i,        "perso-busy"],
  [/credits are used up/i,            "perso-credits"],
  [/rejected the api key/i,           "perso-key"],
  [/longer than your perso plan allows/i, "perso-length"],
  [/needs a higher perso plan/i,     "perso-plan"],
  [/could not finish this job/i,      "perso-failed"],
  [/temporarily overloaded/i,         "gemini-busy"],
  [/quota is used up/i,               "gemini-quota"],

  // Last of all, and deliberately so. Each of these is a family that arrived
  // as "unknown" through the four days after 0.6.0; with "timeout" above they
  // account for every unclassified report of 2026-09-11..15. They sit below
  // the cloud rules because a translation that failed because Gemini's quota
  // ran out is news about Gemini, not about our parser.
  //
  // Model files that never arrived: huggingface_hub says "cannot find the
  // appropriate snapshot folder" and asks the reader to check their internet
  // connection, which matched none of the network spellings above (5 reports).
  [/huggingface|hf download|snapshot folder|LocalEntryNotFound/i, "model-download"],
  // The voice engine answering 500 on this machine's own port. Pinned to the
  // loopback address so a cloud service's 500 cannot be read as ours.
  [/(server error '5\d\d|http 5\d\d)[\s\S]{0,120}(127\.0\.0\.1|localhost)/i, "engine-500"],
  // Perso refusing the request itself, as opposed to being out of credit or
  // overloaded -- both of which have their own words above.
  // A 429 is Perso asking to slow down after its retries ran out: busy, not a bad request (2026-12-08).
  [/perso[^\n]{0,80}client error '429/i, "perso-busy"],
  [/perso[^\n]{0,80}client error '4\d\d/i, "perso-bad-request"],
  // A 1.8B model asked for JSON and answering with something else.
  [/translation failed|could not find a json array|line count mismatch/i, "translate-parse"],
  // What real reports still carried as "unknown"
  // (2026-11), each the app's own sentence (app/pipeline.py). Below every
  // rule above, so no message that already had a word changes.
  [/video has no speech|heard no speech/i,           "no-speech"],
  [/chatgpt is not signed in/i,                      "chatgpt-signed-out"],
  [/chatgpt usage limit/i,                           "chatgpt-limit"],
  [/chatgpt did not answer/i,                        "chatgpt-busy"],
  // The line cut, from the side of the call that found it: the same words as a refused connection (macOS says
  // "Connection refused", Windows "[WinError 10061] ... actively refused it", httpx "Server disconnected"), so the
  // two systems count one failure under one word. None of them names the host. The local engine's own lines, which
  // do, are the engine-crash rules above (2026-12-20).
  [/RemoteProtocolError|server disconnected|WinError 10061|actively refused/i, "network"],
  // A free-plan workspace's result Perso will not hand over (VT5003).
  [/free-plan workspace/i,                           "perso-plan"],
  // A Perso part failing on an error nothing named (_PERSO_FAILED).
  [/perso (separation|stt|dubbing) failed/i,         "perso-failed"],
  // Electron's words for sending to a window the user already closed (bootFlow.js install progress).
  [/object has been destroyed/i,                     "window-closed"],
];

/** One published word for a whole error message. Never the message itself.
 *
 * `install` splits the catch-all in two. "engine-crash" was written for a
 * running engine dying mid-dub, but its pattern (a nonzero exit) also matches
 * every pip install and model download that fails during setup -- so install
 * failures arrived claiming an engine had crashed when none had started yet.
 *
 * `step` is the install step that failed (installSpec.js). The payload step
 * copies the app's own files into the kit folder: nothing is downloaded and
 * nothing runs, so a message the table does not know can only mean the folder
 * is blocked -- by a security program, another program, or its permissions --
 * whatever language and code the system wrapped it in. A missing file (ENOENT)
 * is the one other thing it can say, and that is not a blocked folder.
 */
export function classifyError(message, { install = false, step = "" } = {}) {
  if (typeof message !== "string" || message === "") return "unknown";
  message = unaccented(readWindowsText(message));
  for (const [pattern, code] of ERROR_PATTERNS) {
    if (pattern.test(message)) {
      return install && code === "engine-crash" ? "step-failed" : code;
    }
  }
  return install && step === "payload" && !/ENOENT/i.test(message) ? "permission" : "unknown";
}
