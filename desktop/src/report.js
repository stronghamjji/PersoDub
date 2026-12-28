import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { arch as osArch, cpus, platform as osPlatform, release, totalmem } from "node:os";
import { CLIENTS, ERROR_CODES, INSTALL_STEPS, timingSeconds } from "./analytics.js";
import { PROBE_NAMES } from "./diagnostics.js";

// Automatic failure reports. A usage count (analytics.js) says a dub failed;
// this says WHY -- the machine, the step, the error, and the tail of the three
// logs -- so a crash on someone else's computer arrives as a GitHub issue
// instead of as "it didn't work".
//
// Same shape of file as analytics.js, and for the same reason: every decision
// about what may leave is a pure function here, reporting.js is only the wiring.
// The rule it inherits is the important one -- buildReport below is an
// ALLOW-LIST. A field nobody named cannot travel, however it arrives.
//
// The switch is PERSODUB_NO_REPORTS=1 in kit.env (Settings writes it, the
// shell re-reads it before every report), and it is separate from the usage
// counts' switch: turning one off leaves the other alone.

export const REPORT_KINDS = new Set(["install", "dub", "erase", "agent", "voice"]);
// A job that finished sends a record instead (code "ok", buildReport): the
// three kinds of job there are, for the private dashboard's list of what ran
// (owner, 2026-10-22). A record never becomes an issue.
export const RECORD_KINDS = new Set(["dub", "erase", "separate"]);

// One report, whole, must fit in a GitHub issue body with room to spare.
// Everything above this is cut out of the log tails (trimToSize below).
export const MAX_BYTES = 64 * 1024;
// A log tail is the end of the story, never the whole of it.
export const MAX_LOG_LINES = 200;
// ...though a job's log keeps its opening as well: JOB START and the Inputs
// line (app/jobs.py), which the last lines of a long job no longer reach.
export const JOB_HEAD_LINES = 25;
// An engine's console log (backend.log, sidecar.log, ollama.log) its last 80:
// where a voice engine or Ollama that crashed says why.
export const ENGINE_LOG_LINES = 80;
// The error sentence. Longer than this is a transcript, and the tails are
// where a transcript belongs.
export const MAX_MESSAGE_CHARS = 500;

// Send feedback's inquiry (ui/src/feedbackSheet.mjs), which reporting.js
// sends to the support web app: its three kinds by the value the form's
// select sends, and the lengths the form and the web app allow.
export const INQUIRY_TYPES = new Set(["bug", "problem", "other"]);
export const MAX_SUBJECT_CHARS = 120;
export const MAX_DETAILS_CHARS = 4000;

/**
 * The inquiry the support web app will be sent, field by field from what the
 * page gave and what the shell knows, or null when the page gave no kind,
 * subject or details the form allows. What the person typed is sent as typed:
 * they wrote it to us, and agreed on the form to its collection. The app has
 * no account, so the web app's two account fields are always empty.
 */
export function buildInquiry({ type, subject, details, replyTo, locale, installId, version, edition, os, osVersion, device } = {}) {
  const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const inquiry = {
    type, subject: text(subject, MAX_SUBJECT_CHARS), details: text(details, MAX_DETAILS_CHARS), replyTo: text(replyTo, 254),
    accountEmail: "", accountId: "",
    installId, version, edition, os, osVersion: text(osVersion, 32), device: text(device, 200), locale: text(locale, 5),
  };
  return INQUIRY_TYPES.has(type) && inquiry.subject && inquiry.details ? inquiry : null;
}

/**
 * Should this run send reports?
 *  - "off":   never. A from-source run is always off (a developer's own
 *             failures are not news), and a packaged build is silenced by
 *             PERSODUB_NO_REPORTS=1 -- the Settings switch writes it.
 *  - "debug": print the bundle instead of sending it, so anyone can see
 *             exactly what would leave. PERSODUB_REPORTS_DEBUG=1.
 *  - "on":    send.
 * An off switch beats debug, the same way it does for the counts.
 */
// Failures that are the user's own situation rather than something anyone
// here can fix. They are still classified, still counted, and still shown on
// screen -- they just do not become an issue, because an issue is a thing
// somebody has to read and close and there is nothing to change in the code
// (user, 2026-09-11).
//
// Deliberately short. "network" is not on it: a download that will not come
// is as often our URL or our checksum as it is their wifi. Neither is
// "unknown", which is the whole reason this exists -- a failure nobody has
// seen before is exactly the one worth hearing about. Nor is "perso-failed":
// a project Perso accepted and then gave up on may well be the shape of what
// we sent it, which is ours to look at.
export const USER_SIDE_CODES = new Set([
  "disk-full", "cloud-refused",
  "perso-busy", "perso-credits", "perso-key", "perso-length", "perso-plan", "gemini-busy", "gemini-quota",
]);

/** Is this failure worth an issue, or is it the user's own machine saying no? */
export function worthReporting(code) {
  return !USER_SIDE_CODES.has(code);
}

export function resolveReportMode({ isPackaged, env }) {
  if (!isPackaged) return "off";
  if ((env.PERSODUB_NO_REPORTS || "") === "1") return "off";
  if ((env.PERSODUB_REPORTS_DEBUG || "") === "1") return "debug";
  return "on";
}

// --- Masking -----------------------------------------------------------

// The four key shapes a log or an error message really does carry, plus the
// catch-all: a long unbroken run of token characters is a key, a hash or a
// session id, and none of them is worth the risk of publishing.
const KEY_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,          // OpenAI-style
  /\bAIza[A-Za-z0-9_-]{10,}/g,        // Google API keys
  /\bghp_[A-Za-z0-9_-]{8,}/g,         // GitHub personal access tokens
  /\bhf_[A-Za-z0-9_-]{8,}/g,          // Hugging Face tokens
];

// Anything else long enough to be a secret -- but only OUTSIDE a path. The
// guards on either side are the path characters: a run touching a slash, a
// backslash or a dot is part of a filename or a directory, and redacting those
// used to swallow whole model folders and leave a report nobody could read.
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
const LONG_TOKEN = /(?<![A-Za-z0-9_\-/\\.])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_\-/\\.])/g;

const URL_PATTERN = /\bhttps?:\/\/[^\s"'<>)\]}]+/gi;

// A report's own device field, as its debug print (PERSODUB_REPORTS_DEBUG=1)
// writes it into shell.log, whose tail a later report sends. That field is for
// the private dashboard, and a log tail goes into the public issue.
const DEVICE_FIELD = /("device":")[0-9a-f]{12}"/g;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// The same path written the three ways a log can spell it. Windows libraries
// disagree with each other about the separator inside one process.
// A command logged as a Python list doubles every backslash, so that is a
// fourth spelling (Windows full test 2026-09-25).
function separatorForms(p) {
  const win = p.replace(/\//g, "\\");
  return [p, p.replace(/\\/g, "/"), win, win.replace(/\\/g, "\\\\")];
}

function startsWithCI(text, prefix) {
  return text.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase();
}

/**
 * What is left of a path once its home half is gone: the folders and the file
 * name under a home directory are the user's own business -- a project name, a
 * client's name, what they were watching -- so only the extension survives.
 */
// A file name with spaces in it survives the collapse above, because a path
// stops at whitespace -- and it has to, or "could not open /Users/x/kit
// because the disk is full" would swallow the sentence. What gives such a
// name away is that it ends in an extension, so this second pass folds
// "~/... Q3 board review.mp4" into "~/.../*.mp4" and leaves prose alone.
const SPACED_FILENAME = /(~[\\/]\u2026)((?: [^\s\\/"']+)*\.[A-Za-z0-9]{1,8})(?=[\s"':,;)]|$)/g;

function collapseUnderHome(rest) {
  if (!rest) return "~";
  const sep = rest[0];
  const segments = rest.split(/[\\/]/).filter(Boolean);
  const last = segments[segments.length - 1] || "";
  const dot = last.lastIndexOf(".");
  const ext = dot > 0 && /^[A-Za-z0-9]{1,8}$/.test(last.slice(dot + 1)) ? last.slice(dot) : "";
  return ext ? `~${sep}\u2026${sep}*${ext}` : `~${sep}\u2026`;
}

/**
 * Everything a report or a log tail passes through before it leaves.
 *
 * Five rules, in this order because each depends on the one before:
 *  1. A URL becomes its own scheme and host. A download link can carry a
 *     signed token, and a YouTube link is the user's viewing history.
 *  2. The kit's own path keeps everything but the user's name. Which model,
 *     which venv, which folder a step died in is the diagnosis itself, so this
 *     runs first and takes those paths out of rule 3's way.
 *  3. Every other path under the home directory collapses to "~/.../*.ext".
 *     That is where the real name lives (/Users/<name>/, C:\Users\<name>\) and
 *     also where the video titles and project names live.
 *  4. The four key shapes go.
 *  5. What is left that is 32+ token characters, and is not part of a path, is
 *     redacted.
 * The paths are settled before the keys on purpose: done the other way round,
 * rule 5 ate the path segments rules 2 and 3 exist to keep readable.
 */
// A Windows path inside a Python error comes with every backslash doubled
// (repr does that), and a doubled path matched none of the forms below: the
// user's account name went out in C:\\Users\\<name>\\... on four reports
// (2026-09-15). Halved first, so the rest of this sees one path shape.
const DOUBLED_SEP = /\\\\/g;
// The Perso workspace is the user's account. The backend masks it in the
// log tails; the error message the page hands over is the raw log, so it is
// masked here as well.
// Name and number both: the number names one account as surely as the name
// does, and in a public issue it ties that account's reports together
// (user decision, 2026-09-15).
const WORKSPACE_RE = /(Perso workspace: )[^\n]*?\(#\d+\)/g;
// perso_client's own lines name the workspace by its number alone --
// "project 12 (workspace 34)" -- which the line above never matched (2026-09-17).
const WORKSPACE_NUMBER_RE = /\b(workspace )\d+/gi;
// The kit's own paths are kept readable below, and one folder under them is
// not the app's but the user's: workspace/<day>/<project>, and a project is
// named after the video it was made from. The backend's masker knows this
// (app/report_mask.py); this one did not, and the error message the page
// hands over never passes the backend. Two passes, the same as there: a name
// with spaces runs to the next separator, a bare one to the next space.
const WS_HEAD = "(workspace(?:\\\\\\\\|[\\\\/])\\d{4}-\\d{2}-\\d{2}(?:\\\\\\\\|[\\\\/]))";
const WORKSPACE_PROJECT = [
  new RegExp(WS_HEAD + "[^\\\\/\\n]+?(?=[\\\\/])", "g"),
  new RegExp(WS_HEAD + "[^\\\\/\\s\"']+", "g"),
];

export function maskText(text, { home = "", kit = "" } = {}) {
  let out = String(text ?? "").replace(DOUBLED_SEP, "\\").replace(WORKSPACE_RE, "$1*")
    .replace(WORKSPACE_NUMBER_RE, "$1*");
  for (const re of WORKSPACE_PROJECT) out = out.replace(re, "$1*");
  out = out.replace(URL_PATTERN, (url) => {
    try {
      const u = new URL(url);
      return `${u.protocol}//${u.host}/...`;
    } catch {
      return "[URL]";
    }
  });
  if (kit) {
    // Both lists are built by the same transformation, so a kit path spelled
    // with one separator is replaced by a mask spelled with that separator.
    const forms = separatorForms(kit);
    const masks = home && startsWithCI(kit, home)
      ? separatorForms("~" + kit.slice(home.length))
      : forms;
    forms.forEach((form, i) => {
      out = out.replace(new RegExp(escapeRegExp(form), "gi"), () => masks[i]);
    });
  }
  if (home) {
    for (const form of new Set(separatorForms(home))) {
      const re = new RegExp(`${escapeRegExp(form)}((?:[\\\\/]{1,2}[^\\\\/\\s"']+)*)`, "gi");
      out = out.replace(re, (_match, rest) => collapseUnderHome(rest));
    }
    out = out.replace(SPACED_FILENAME, (_m, head, tail) =>
      `${head}${head[1]}*${tail.slice(tail.lastIndexOf("."))}`);
  }
  for (const p of KEY_PATTERNS) out = out.replace(p, "[REDACTED]");
  // A sign-in token and an e-mail address (review 2026-09-23).
  out = out.replace(JWT, "[REDACTED]").replace(EMAIL, "[REDACTED]");
  out = out.replace(DEVICE_FIELD, '$1[REDACTED]"');
  return out.replace(LONG_TOKEN, "[REDACTED]");
}

/** The last MAX_LOG_LINES lines of a log, masked, and with headLines its first
 *  ones too, one "..." line standing for those left out between. Empty in,
 *  empty out. */
export function maskTail(text, { home = "", kit = "", maxLines = MAX_LOG_LINES, headLines = 0 } = {}) {
  const body = String(text ?? "");
  if (!body.trim()) return "";
  const lines = body.split(/\r?\n/);
  const kept = lines.length > headLines + maxLines
    ? [...lines.slice(0, headLines), ...(headLines ? ["..."] : []), ...lines.slice(-maxLines)]
    : lines;
  return maskText(kept.join("\n"), { home, kit }).trim();
}

// An engine's console log carries its web requests, and a request's query or
// a percent-encoded path segment holds a video's path where the masks cannot
// see it ("GET /api/subtitles?video_path=%2FUsers%2F..."). Both go before the
// masks run; the request's path is what a reader needs.
export function withoutEncodedNames(text) {
  return String(text ?? "")
    .replace(/(\/[^\s"?]*)\?[^\s"]*/g, "$1?…")
    .replace(/[^\s/"]*%[0-9A-Fa-f]{2}[^\s/"]*/g, "…");
}

/**
 * The message a report carries, cut to fit without losing the reason.
 *
 * What arrives is the tail of a job log: a few progress lines, then the line
 * that says what went wrong. Cutting the first MAX_MESSAGE_CHARS of that kept
 * the progress and threw away the reason -- five translation failures in four
 * days all arrived reading "Error: Translation failed (Oll" and stopped there
 * (2026-09-15). So the failing line goes first, and the lines above it follow
 * for as long as there is room.
 */
export function messageForReport(text, { max = MAX_MESSAGE_CHARS } = {}) {
  const body = String(text ?? "").trim();
  if (body.length <= max) return body;
  const lines = body.split(/\r?\n/);
  // The last line that announces a failure, whatever wrote it: the job log's
  // own "Error:", a Python exception, or a stage saying it failed.
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/\b(error|failed|exception|traceback)\b/i.test(lines[i])) { at = i; break; }
  }
  if (at < 0) return body.slice(-max).trim();   // no reason to find: keep the end
  const kept = [lines[at].slice(0, max)];
  let used = kept[0].length;
  for (let i = at - 1; i >= 0; i -= 1) {
    const room = max - used - 1;
    if (room <= 0 || lines[i].length > room) break;
    kept.unshift(lines[i]);
    used += lines[i].length + 1;
  }
  return kept.join("\n").trim();
}

// --- Fingerprint -------------------------------------------------------

/**
 * The error line with everything machine-specific taken out: paths, numbers,
 * case. What is left is the shape of the failure, which is what makes two
 * users' crashes the same crash.
 */
export function normalizeLine(line) {
  return String(line ?? "")
    .replace(/[A-Za-z]:\\[^\s"']*/g, " ")        // C:\Users\...\thing
    .replace(/(?:\/[^\s"':/]+)+\/?/g, " ")       // /Users/.../thing
    .replace(/\d+/g, "")                          // ports, sizes, line numbers, times
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * The sentence a fingerprint is made of: the job log's own "Error:" line, up
 * to the bracket where a helper's own words begin. Those words are the last
 * 400 characters of what it printed (app/run_errors.py), often over several
 * lines, so where they start moves with the length of the path inside them --
 * the same broken file, sent twice, came out as two fingerprints (0.6.2 full
 * test, 2026-09-17). They still go out in the message; they just do not decide
 * which issue this is. A message with no "Error:" line falls back to its last
 * line that announces a failure.
 */
export function failureLine(message) {
  const lines = String(message ?? "").split(/\r?\n/).filter((l) => l.trim());
  const failing = lines.filter((l) => /\b(error|failed|exception|traceback)\b/i.test(l));
  const line = lines.find((l) => l.startsWith("Error:"))
    || failing[failing.length - 1] || lines[lines.length - 1] || "";
  const detail = line.indexOf(" (");
  return detail > 0 ? line.slice(0, detail) : line;
}

/**
 * Twelve hex characters that name one failure. Two machines that broke the
 * same way produce the same twelve, which is what lets the relay put a hundred
 * users on one issue instead of opening a hundred issues.
 */
export function fingerprint({ platformKey = "", step = "", code = "", lastLine = "" } = {}) {
  const parts = [platformKey, step, code, normalizeLine(lastLine)].join("\n");
  return createHash("sha256").update(parts).digest("hex").slice(0, 12);
}

// --- The environment ---------------------------------------------------

// The system's own version, read once: a Mac's from sw_vers (Node gives the Darwin kernel's), a Linux's pretty name.
let product = null;
function osProduct() {
  if (product !== null) return product;
  product = "";
  try {
    if (osPlatform() === "darwin") product = execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8", timeout: 3000 }).trim();
    else if (osPlatform() === "linux") product = (/^PRETTY_NAME="?([^"\n]*)"?$/m.exec(readFileSync("/etc/os-release", "utf8")) || [])[1] || "";
  } catch { /* the line then names the kernel */ }
  return product;
}

/** What node knows about this machine. Separated so collectEnvironment stays
 *  a pure function the tests can hand any machine they like. */
export function systemFacts() {
  const list = cpus() || [];
  return {
    platform: osPlatform(),
    release: release(),
    product: osProduct(),
    arch: osArch(),
    cpuModel: (list[0] && list[0].model) || "",
    cores: list.length,
    totalMemBytes: totalmem(),
  };
}

const GB = 1024 * 1024 * 1024;
function gb(bytes) {
  return typeof bytes === "number" && bytes >= 0 ? Math.round(bytes / GB) : null;
}

// Windows by its build number, as Microsoft names it; 26200 and later is 25H2.
const WINDOWS_BUILDS = { 26100: "11 24H2", 22631: "11 23H2", 22621: "11 22H2", 22000: "11 21H2", 19045: "10 22H2", 19044: "10 21H2" };
const MACOS_NAMES = { 26: "Tahoe", 15: "Sequoia", 14: "Sonoma", 13: "Ventura", 12: "Monterey", 11: "Big Sur" };

// The system as a person names it: "Windows 11 25H2 (build 26200)", "macOS 26.5.2 (Tahoe)", "Linux Ubuntu 24.04 LTS".
function systemName(sys) {
  const platform = String(sys.platform || "");
  if (platform.startsWith("win")) {
    const build = Number(String(sys.release || "").split(".")[2]) || 0;
    const name = build >= 26200 ? "11 25H2" : WINDOWS_BUILDS[build] || "10/11";
    return `Windows ${name} (build ${build || "?"})`;
  }
  if (platform === "darwin") {
    if (!sys.product) return `macOS (Darwin ${sys.release || "?"})`;
    const name = MACOS_NAMES[Number(sys.product.split(".")[0])];
    return `macOS ${sys.product}${name ? ` (${name})` : ""}`;
  }
  return `${platform === "linux" ? "Linux" : platform} ${sys.product || sys.release || ""}`.trim();
}

/** One line a support person can read: the system, a Mac's chip, the CPU,
 *  the memory, and how the app runs: installed or from source, and its edition. */
export function describeDevice({ sys = systemFacts(), installed = false, edition = "" } = {}) {
  const chip = sys.platform === "darwin" ? (sys.arch === "arm64" ? "Apple Silicon" : "Intel") : "";
  const ram = gb(sys.totalMemBytes);
  return [
    systemName(sys), chip, `${sys.cpuModel || "?"} (${sys.cores || "?"} cores)`, `${ram ?? "?"} GB RAM`,
    installed ? "installed" : "from source", edition,
  ].filter(Boolean).join(" · ");
}

/**
 * The machine, in the words the rest of the app already uses.
 *
 * platformKey is the same three-way answer app/models.py's platform_key gives
 * ("mac", "win-gpu", "win-cpu"), derived the same way from the torch variant,
 * because it is what the pack sizes, the labels and the issue title are all
 * keyed on -- one machine must not be two names.
 */
export function collectEnvironment({
  appVersion = "",
  kitVersion = "",
  torchVariant = "",
  packs = {},
  freeDiskBytes = null,
  edition = "",
  installed = false,
  sys = systemFacts(),
} = {}) {
  const isWin = String(sys.platform || "").startsWith("win");
  return {
    platformKey: isWin ? (torchVariant === "cpu" ? "win-cpu" : "win-gpu") : "mac",
    os: `${isWin ? "windows" : sys.platform === "darwin" ? "mac" : sys.platform} ${sys.release || ""}`.trim(),
    device: describeDevice({ sys, installed, edition }),
    arch: sys.arch || "",
    cpu: sys.cpuModel || "",
    cores: sys.cores || 0,
    ramGb: gb(sys.totalMemBytes),
    freeDiskGb: gb(freeDiskBytes),
    appVersion,
    kitVersion,
    torch: torchVariant,
    // Which build this is (desktop/src/edition.js EDITION).
    edition,
    packs,
  };
}

// --- The bundle --------------------------------------------------------

// A stage or a step id is a label on a public issue, so it is held to the
// shape ids in this app have rather than passed through.
function safeId(value) {
  const s = String(value ?? "").trim();
  return /^[a-z0-9][a-z0-9-]{0,29}$/.test(s) ? s : "";
}

// What the probes found (diagnostics.js), held to the shape a fact has: a
// key that is a word or a host name, a string masked and short, a list of
// ten at most, a number, a yes or no. Anything else is dropped on the way.
const DIAG_KEY = /^[A-Za-z0-9._-]{1,40}$/;
function cleanDiagnostic(value, mask) {
  if (typeof value === "string") return mask(value).slice(0, 200);
  if (typeof value === "boolean" || value === null) return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.slice(0, 10).map((v) => cleanDiagnostic(v, mask));
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([k]) => DIAG_KEY.test(k))
      .map(([k, v]) => [k, cleanDiagnostic(v, mask)]));
  }
  return null;
}

/**
 * The whole message, and the only thing that can become one.
 *
 * Every field is named here. That is the point: a caller that grows a new
 * property -- a filename, a URL, a whole job record -- cannot make it travel
 * by accident, because nothing reads the caller's object except this list.
 *
 * `packs` is lifted out of env rather than repeated: collectEnvironment
 * gathers it with the rest of the machine, and the report carries it once, at
 * the top, where the labels and the issue table both look for it.
 */
export function buildReport({
  kind,
  env = {},
  step,
  stage,
  stageMarker = "",
  code,
  message = "",
  packs,
  logTails = {},
  diagnostics = {},
  version = "",
  installId = "",
  device = "",
  home = "",
  kit = "",
  // A finished job's timing off its record (analytics.js dubFacts), read only
  // when code is "ok".
  timing,
  // Which Claude started the job, when one did (analytics.js CLIENTS).
  client,
} = {}, { maxBytes = MAX_BYTES } = {}) {
  const { packs: envPacks, ...machine } = env;
  const isInstall = kind === "install";
  const report = {
    kind: REPORT_KINDS.has(kind) ? kind : "unknown",
    version: String(version || ""),
    installId: String(installId || ""),
    // The computer's id (analytics.js keepDevice), its first twelve characters
    // and nothing longer, for the private dashboard only.
    device: /^[0-9a-f]{12}$/.test(String(device || "")) ? String(device) : "",
    // Install failures name a step out of installSpec's twelve; everything
    // else names a stage out of app/stages.py. Both are held to the published
    // shape for the same reason error codes are (analytics.js).
    step: isInstall ? (INSTALL_STEPS.has(step) ? step : "") : "",
    stage: isInstall ? "" : safeId(stage),
    stageMarker: /^\d{1,2}\/\d{1,2}$/.test(String(stageMarker || "")) ? String(stageMarker) : "",
    code: ERROR_CODES.has(code) ? code : "unknown",
    message: messageForReport(maskText(message, { home, kit })),
    env: machine,
    packs: packs ?? envPacks ?? {},
    // Only the published probe names. Built before trimToSize, so the size
    // cap counts it.
    diagnostics: Object.fromEntries(PROBE_NAMES.filter((n) => Object.hasOwn(diagnostics || {}, n))
      .map((n) => [n, cleanDiagnostic(diagnostics[n], (s) => maskText(s, { home, kit }))])),
    logTails: {
      shell: maskTail(logTails.shell, { home, kit }),
      app: maskTail(logTails.app, { home, kit }),
      job: maskTail(logTails.job, { home, kit, headLines: JOB_HEAD_LINES }),
      backend: maskTail(withoutEncodedNames(logTails.backend), { home, kit, maxLines: ENGINE_LOG_LINES }),
      sidecar: maskTail(withoutEncodedNames(logTails.sidecar), { home, kit, maxLines: ENGINE_LOG_LINES }),
      ollama: maskTail(withoutEncodedNames(logTails.ollama), { home, kit, maxLines: ENGINE_LOG_LINES }),
    },
  };
  if (CLIENTS.has(client)) report.client = client;
  // A job that finished: its record says what ran, on what machine, and for
  // how long. No error, no stage it stopped at, no tails and no probes: it
  // never becomes an issue, and its logs travel in the archive.
  if (code === "ok") {
    Object.assign(report, {
      kind: RECORD_KINDS.has(kind) ? kind : "unknown",
      stage: "done", stageMarker: "", code: "ok", message: "", diagnostics: {}, logTails: {},
      outcome: "ok", timing: timingSeconds(timing),
    });
  }
  // The user's own situation goes to the dashboard and never to an issue (relay/report-worker.js).
  if (!worthReporting(report.code)) report.userSide = true;
  report.fingerprint = fingerprint({
    platformKey: machine.platformKey || "",
    step: report.step || report.stage,
    code: report.code,
    lastLine: failureLine(report.message),
  });
  return trimToSize(report, maxBytes);
}

/** Serialized size in bytes -- what the relay's limit is measured in. */
export function reportBytes(report) {
  return Buffer.byteLength(JSON.stringify(report), "utf8");
}

/**
 * Cut the report down to the size limit, taking it out of the log tails --
 * the longest one first, oldest lines first, since the end of a log is the
 * part that says what happened. The message is only touched when dropping
 * every log line was not enough, which no real report has managed.
 */
export function trimToSize(report, maxBytes = MAX_BYTES) {
  const tails = report.logTails;
  while (reportBytes(report) > maxBytes) {
    const longest = ["job", "shell", "app", "backend", "sidecar", "ollama"]
      .map((k) => [k, (tails[k] ? tails[k].split("\n") : [])])
      .filter(([, lines]) => lines.length > 0)
      .sort((a, b) => b[1].length - a[1].length)[0];
    if (!longest) break;
    const [key, lines] = longest;
    tails[key] = lines.slice(Math.max(1, Math.ceil(lines.length * 0.2))).join("\n");
  }
  if (reportBytes(report) > maxBytes) {
    report.message = report.message.slice(0, 200);
  }
  return report;
}

// --- How it reads as an issue ------------------------------------------

/** Where the failure happened, in one phrase: "4/6 synthesize", "venv-engines". */
export function whereFailed(report) {
  if (report.step) return report.step;
  return [report.stageMarker, report.stage].filter(Boolean).join(" ") || "unknown";
}

/** e.g. "[win-gpu] dub 4/6 synthesize: engine-crash (0.5.5)" */
export function issueTitle(report) {
  const key = (report.env && report.env.platformKey) || "unknown";
  const where = whereFailed(report);
  // The kind is always known ("dub", "install", "erase"); the stage often is
  // not. Without it a cloud failure came out as "[mac] unknown: unknown",
  // which cannot be told apart from the next one in a list of issues (user,
  // 2026-09-09).
  const what = where === "unknown" ? report.kind : `${report.kind} ${where}`;
  return `[${key}] ${what}: ${report.code} (${report.version || "?"})`;
}

/** The one-line summary the relay repeats on a duplicate: "win-gpu · windows 10.0.26100 · cu128". */
export function envLine(report) {
  const e = report.env || {};
  return [e.platformKey, e.os, e.torch].filter(Boolean).join(" \u00b7 ");
}

function packLine(packs) {
  const entries = Object.entries(packs || {});
  return entries.length ? entries.map(([id, state]) => `${id}=${state}`).join(", ") : "none";
}

function details(title, body) {
  if (!body) return "";
  return `<details><summary>${title}</summary>\n\n\`\`\`\n${body}\n\`\`\`\n\n</details>\n`;
}

/** The issue body: what broke, on what machine, with the ends of the logs. */
export function issueBody(report) {
  const e = report.env || {};
  const rows = [
    ["OS", `${e.os || "?"} (${e.arch || "?"})`],
    ["CPU", `${e.cpu || "?"} \u00b7 ${e.cores || "?"} cores`],
    ["RAM", e.ramGb == null ? "?" : `${e.ramGb} GB`],
    ["Free disk", e.freeDiskGb == null ? "?" : `${e.freeDiskGb} GB`],
    ["App / kit", `${e.appVersion || "?"} / ${e.kitVersion || "?"}`],
    ["Torch", e.torch || "?"],
    ["Packs", packLine(report.packs)],
  ];
  return [
    `A ${report.kind} failed on PersoDub ${report.version || "?"}.`,
    "",
    "### Environment",
    "",
    "| | |",
    "|---|---|",
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
    "",
    "### Where it failed",
    "",
    whereFailed(report),
    "",
    "### Error",
    "",
    "```",
    report.message || "(no message)",
    "```",
    "",
    details("shell.log (tail)", report.logTails.shell),
    details("persodub.log (tail)", report.logTails.app),
    details("job log (tail)", report.logTails.job),
    "",
    `Fingerprint: \`${report.fingerprint}\` \u00b7 sent automatically by PersoDub.`,
    "",
  ].join("\n");
}
