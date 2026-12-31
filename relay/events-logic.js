// The button presses and screens the app records (desktop/src/events.js), as
// decisions only: what a valid batch is, which computers are left out, and
// what GA4 and Amplitude are each sent. report-worker.js does the sending.
//
// A batch is one computer's, and every event in it is a name and a screen the
// app made from its own markup -- an element's id, never what a person typed
// or opened -- or one of the app's steps (STEPS) with its few properties, so
// the relay checks each against the shape the app writes and drops one that
// does not fit, rather than passing on whatever arrived.
//
// Web APIs only, like report-logic.js: the same code runs inside a Worker.

export const MAX_EVENTS_BYTES = 128 * 1024;
export const MAX_EVENTS = 500;
export const OSES = ["mac", "windows", "linux"];
export const EDITIONS = ["opensource", "production"];
// The page's own word for "the screen changed" (ui/src/events.mjs); every
// other name is a button, link, tab or menu item that was pressed, unless it
// is one of the steps below.
export const SCREEN_EVENT = "app_screen";
export const PRESS_EVENT = "button_press";

// The steps of a person's way through the app (0.9.2): the launch, the
// sign-in, a video brought in, a dubbing and its stages, the tools, credits
// and keys, support, updates and the quit. Each arrives with `props` and goes
// to GA4 and Amplitude under its own name, with exactly the properties listed
// here: true or false (B), a whole number (N), a screen's name (S), a version
// (V), a two- or three-letter language (L), one word of the app's own making
// (WORD: a model, a file's type, a pack), or one word of a list. Anything else
// in `props` is dropped, so a title, a file name, a link or an address has no
// way through.
const B = "bool", N = "count", S = "screen", V = "version", L = "lang", WORD = "word";
const METHODS = ["window", "browser"];
const MODES = ["local", "perso"];
const OUTCOMES = ["done", "failed", "cancelled"];
// Why an inquiry did not go (desktop/src/reporting.js inquiryFailure).
const INQUIRY_REASONS = ["need_reply_to", "failed", "offline", "dns", "proxy", "cert", "connection", "timeout", "blocked_page",
  "http", "bad_answer", "refused"];
// A dubbing's stages by the engine's own names (app/stages.py), and a Perso
// API dubbing's three (app/perso_client.py).
const STAGES = ["separate", "transcribe", "translate", "synthesize", "check", "build",
  "upload", "perso-dubbing", "download"];
// The one word for why a job or an install stopped: desktop/src/analytics.js
// ERROR_CODES, word for word (desktop/src/events.test.mjs keeps them together).
export const REASONS = ["path-too-long", "disk-full", "network", "permission", "engine-start",
  "out-of-memory", "timeout", "unsupported-format", "engine-crash", "step-failed", "cloud-refused",
  "perso-busy", "perso-credits", "perso-key", "perso-failed", "perso-length", "perso-plan",
  "gemini-busy", "gemini-quota", "model-download", "engine-500", "perso-bad-request",
  "translate-parse", "interrupted", "certificate", "no-subtitle-file",
  "no-speech", "chatgpt-signed-out", "chatgpt-limit", "chatgpt-busy", "window-closed", "unknown"];
// The popups ui/src/runningScreen.mjs opens, by the notice that opened them.
const NOTICES = ["perso_credit_exhausted", "perso_duration_limit", "perso_plan_required",
  "perso_invalid_key", "perso_unavailable", "gemini_quota_exhausted", "chatgpt_signed_out",
  "chatgpt_limit", "gemini_unavailable"];
// proofread: Perso's "All at once" on a finished Perso dubbing (ui/src/scriptTable.mjs).
const TOOLS = ["erase", "burn", "export", "voice", "proofread"];
// The tools a person's own Claude can ask the window about (app/api/outside.py TOOLS).
const OUTSIDE_TOOLS = ["queue_dub", "proofread_dub", "change_speaker", "extract_subtitles", "set_default", "download_model"];
// Why a link could not be fetched: app/source_fetch.py FetchError reasons.
const LINK_REASONS = ["network", "login", "geo", "gone", "unsupported", "unknown"];
// Which models a dubbing ran on, each one short word the app makes of the
// name (ui/src/dubTrack.mjs modelWord): the shape is checked, not a list, so
// a new model needs no relay deploy.
const W = S;
const MODELS = { stt: W, translator: W, voice: W, separation: W, quality: N };
// What ran, and how whole the dubbing is (desktop/src/usageIpc.js).
const MADE = { translator_model: W, separation_model: W, lines: N, lines_silent: N, lines_untranslated: N, lines_clipped: N };
// Which Claude called the app from outside (app/mcp_server.py); outside_connect below takes only the two it can connect.
const CLIENTS = ["claude_code", "claude_desktop", "claude_desktop_code", "other"];
export const STEPS = {
  app_screen: { previous_screen: S, seconds_on_previous: N },
  // after_unclean_exit: the run before this one ended without a normal quit (desktop/main.js).
  app_launch: { first_run: B, after_unclean_exit: B },
  // A part of the app that died or hung (desktop/src/crashWatch.js): main, page, gpu, utility, window, boot; and why,
  // in Electron's own word (oom, crashed, killed, exception, unresponsive).
  app_crashed: { where: W, reason: WORD },
  // An engine (the backend, a pack) that died under the app, not stopped by it (desktop/src/orchestrator.js diedWord):
  // "sigkill", "exit_1", "could_not_run".
  engine_died: { engine: WORD, how: WORD },
  app_quit: { last_screen: S, signed_in: B, session_seconds: N },
  kit_install_started: { mode: ["install", "update"], gigabytes: N },
  kit_install_finished: { outcome: OUTCOMES, reason: REASONS, seconds: N },
  error_shown: { code: REASONS, where: ["install", "start"] },
  sign_in_shown: { face: ["start", "wait", "nokey"] },
  sign_in_started: { method: METHODS },
  sign_in_handoff: { provider: ["google", "microsoft", "other"] },
  sign_in_succeeded: { method: METHODS, new_account: B, has_key: B },
  sign_in_cancelled: { method: METHODS },
  sign_in_failed: { method: METHODS, reason: ["timeout", "window", "port", "denied", "token", "network"] },
  sign_out: { reason: ["user", "refresh_refused"] },
  key_fetched: { present: B, ok: B },
  key_page_opened: {},
  key_saved: { ok: B, kind: ["perso", "gemini"] },
  media_added: { source: ["file", "link", "drop"], kind: ["video", "audio"] },
  // A link fetched or not, and on which screen (ui/src/dubTrack.mjs linkFetchedProps).
  link_fetched: { outcome: OUTCOMES, reason: LINK_REASONS, video_seconds: N, where: ["dub", "erase", "captions", "save"] },
  draft_opened: {},
  // tts: the voice model of a dubbing made on the computer, in the app's own word for it ("qwen3", "moss").
  // agent: the Dub Agent started it, not a press of Start (ui/src/agentStrip.mjs).
  dub_started: { mode: MODES, target_lang: L, minutes: N, video_seconds: N, speakers: N, again: B, resumed: B, tts: S,
    agent: B, client: CLIENTS, ...MODELS, source_lang: L },
  // A pressed Start the app's engine refused, before any dubbing existed (ui/src/dubTrack.mjs refusedProps).
  dub_not_started: { reason: ["models", "chatgpt_sign_in", "perso_workspace", "voice_engine", "disk", "other", "no_answer", "same_language", "already_dubbed"],
    status: N, resumed: B },
  // What came in front of someone without a press (ui/src/tour.mjs, keyWindow.mjs).
  tour_shown: { auto: B },
  key_window_shown: { kind: ["perso", "gemini"], space_only: B },
  // A message to the Dub Agent however it was sent (never its words), a file turned away at the door, how a ChatGPT
  // sign-in ended, a model's download from the app's own list, and a tool whose Start did not start.
  agent_asked: { agent: WORD, model: WORD },
  media_refused: { reason: ["type", "size"], file_ext: WORD, file_mb: N },
  chatgpt_sign_in: { outcome: ["done", "failed"], from: ["dub", "agent", "settings"] },
  model_download: { model: WORD, outcome: ["started", "done", "failed", "cancelled", "not_started"] },
  // reason: the tool's pack was missing, or the words of dub_not_started that fit a tool's Start.
  tool_not_started: { tool: TOOLS, reason: ["pack", "other", "models", "perso_workspace", "voice_engine", "disk", "no_answer"], from: ["erase", "voice"] },
  // Whether Settings' Save saved.
  settings_saved: { ok: B },
  dub_stage: { stage: STAGES, state: ["start", "done", "failed"], seconds: N, mode: MODES, client: CLIENTS },
  dub_cancelled: { stage: STAGES, mode: MODES },
  // on_perso: a free-plan workspace's Perso dubbing, made and seen on Perso's
  // site (desktop/src/usageIpc.js dubFinishedProps). What kind of video it
  // was, never its name, the project's or a link.
  dub_finished: { outcome: [...OUTCOMES, "on_perso"], stage: STAGES, reason: REASONS, mode: MODES, minutes: N,
    video_seconds: N, seconds: N, credits: N, resumed: B, client: CLIENTS, ...MODELS, ...MADE, file_ext: WORD, source_lang: L,
    target_lang: L, video_width: N, video_height: N, video_mb: N, speakers_found: N },
  // A finished dubbing's lines made again: their voices, or their words
  // translated again (ui/src/scriptTable.mjs).
  lines_remade: { what: ["voice", "translate"], mode: MODES, lines: N, outcome: OUTCOMES, reason: REASONS, credits: N,
    voice: W, translator: W },
  // from outside: a person's own Claude started it, and client says which.
  // Text to speech (tool voice) also says what it ran: mode, voice (the model's word), target_lang, and lines in
  // the script; its end the one word for why (reason) and, for Perso's, the credits (ui/src/jobWatch.mjs voiceProps).
  tool_started: { tool: TOOLS, from: ["draft", "dub", "erase", "captions", "voice", "agent", "outside"], files: N, client: CLIENTS,
    mode: MODES, voice: W, target_lang: L, lines: N },
  tool_finished: { tool: TOOLS, outcome: OUTCOMES, files: N, client: CLIENTS, credits: N, mode: MODES, voice: W, target_lang: L, lines: N,
    reason: REASONS },
  // A job's end said beyond its own screen, and pressed (ui/src/notice.mjs): a banner in the app, or the system's
  // notification. outside_ask / asked: a person's own Claude is waiting for an answer in the window
  // (ui/src/outsideAsks.mjs); chat: work approved by a yes in the Claude chat instead.
  notice_shown: { what: ["dub", "erase", "burn", "download", "outside_ask"], outcome: [...OUTCOMES, "asked", "chat"], where: ["app", "system"] },
  notice_opened: { what: ["dub", "erase", "burn", "download", "outside_ask"], where: ["app", "system"] },
  // The card for that ask, shown once, and answered by a press (approve or not), by tool only: never the
  // video's name, the plan or the price. `by`: a press in the window, or a yes taken from the Claude chat.
  outside_ask_shown: { tool: OUTSIDE_TOOLS, client: CLIENTS },
  outside_ask_answered: { tool: OUTSIDE_TOOLS, approve: B, by: ["window", "chat"], client: CLIENTS },
  // The Settings switch for that, turned on or off (ui/src/settingsDialog.mjs).
  outside_chat_approval: { on: B },
  // Each tool call a person's own Claude made (ui/src/outsideAsks.mjs): which tool, which Claude, whether it
  // worked, and which fixed choice it named, if any. The tool and the choice are checked by shape.
  outside_tool: { tool: W, client: CLIENTS, ok: B, what: WORD },
  // A press on a Connect button in Settings, and how it ended: which Claude, never a path or the CLI's words.
  outside_connect: { client: ["claude_code", "claude_desktop"], outcome: ["ok", "failed", "not_installed"] },
  // A start pressed while the engines were still coming up, waited for and
  // carried on (ui/src/engineWait.mjs): how long, and whether they came up.
  engine_waited: { outcome: OUTCOMES, seconds: N },
  credit_popup_shown: { reason: NOTICES },
  recharge_opened: { from: ["draft", "settings", "popup"] },
  signup_link_opened: { from: ["settings", "key_window"] },
  inquiry_sent: { kind: ["problem", "bug", "payment", "other"], queued: B },
  inquiry_failed: { reason: INQUIRY_REASONS },
  update_available: { version: V },
  update_installed: { version: V },
  // An optional pack's install, as each press ended (desktop/src/packIpc.js): which pack, how, the word for why
  // (an install failure's code, or the refusal's: disk-full, out-of-memory, vc_runtime, busy), and how long.
  pack_install: { pack: WORD, outcome: OUTCOMES, reason: WORD, seconds: N },
  // How far an update got after update_available (desktop/src/updateFlow.js): downloaded, failed (which part, and
  // the one word for why), and Restart to update pressed.
  update_ready: { version: V },
  update_failed: { phase: ["check", "download", "other"], reason: REASONS },
  update_restart: { version: V },
};
// A whole number this large is a clock or a bug, not a count of anything.
const MAX_COUNT = 10_000_000;

// GA4 takes 25 events a request and nothing older than 72 hours.
const GA4_PER_REQUEST = 25;
const GA4_MAX_AGE_MS = 72 * 60 * 60 * 1000;
// An event dated further out than this is a clock that is wrong, not an event.
const MAX_AGE_MS = 8 * 24 * 60 * 60 * 1000;
const MAX_AHEAD_MS = 24 * 60 * 60 * 1000;

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const SCREEN = /^[a-z0-9_]{0,32}$/;
const INSTALL = /^[0-9a-f]{32}$/;
const VERSION = /^\d+\.\d+\.\d+[\w.-]{0,16}$/;
const OS_VERSION = /^[\w. -]{0,32}$/;
// An account's id. The app has no account and sends it empty.
const USER = /^[\w.-]{0,64}$/;
const LANG = /^[a-z]{2,3}$/;
// The app's own word shape (desktop/src/events.js PROP_WORD): dots and dashes allowed.
const WORD_SHAPE = /^[a-z0-9][a-z0-9_.-]{0,31}$/;

/** One value against its kind in STEPS: the value, or undefined. */
function propValue(kind, v) {
  if (Array.isArray(kind)) return kind.includes(v) ? v : undefined;
  if (kind === B) return typeof v === "boolean" ? v : undefined;
  if (kind === N) return Number.isInteger(v) && v >= 0 && v <= MAX_COUNT ? v : undefined;
  if (kind === S) return typeof v === "string" && SCREEN.test(v) ? v : undefined;
  if (kind === WORD) return typeof v === "string" && WORD_SHAPE.test(v) ? v : undefined;
  if (kind === V) return typeof v === "string" && VERSION.test(v) ? v : undefined;
  return typeof v === "string" && LANG.test(v) ? v : undefined;
}

/** A step's properties as STEPS lists them: the rest, and a value of the
 *  wrong kind, left out. */
export function stepProps(name, props) {
  const out = {};
  for (const [key, kind] of Object.entries(STEPS[name])) {
    const v = propValue(kind, props[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

// A step is a name in STEPS that came with its props; anything else is a
// press, or the screen as an app before 0.9.2 sends it.
const isStep = (e) => Object.hasOwn(STEPS, e.name) && !!e.props && typeof e.props === "object" && !Array.isArray(e.props);
// The name GA4 and Amplitude chart an event under: a step's own, the screen's,
// or one name for every press.
const chartName = (e) => (e.props ? e.name : e.name === SCREEN_EVENT ? SCREEN_EVENT : PRESS_EVENT);
const isPress = (e) => chartName(e) === PRESS_EVENT;

/**
 * The batch rebuilt field by field, or why it was refused. The envelope must
 * be whole; an event that does not fit is dropped and the rest kept, so one
 * odd name never costs a computer everything it sent.
 */
export function validateEvents(raw, { now = Date.now() } = {}) {
  let given;
  try { given = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return { ok: false, reason: "not json" }; }
  if (!given || typeof given !== "object") return { ok: false, reason: "not an object" };
  const { installId, userId = "", version, edition, os, osVersion = "", sessionId, events } = given;
  if (!INSTALL.test(String(installId))) return { ok: false, reason: "installId" };
  if (typeof userId !== "string" || !USER.test(userId)) return { ok: false, reason: "userId" };
  if (!VERSION.test(String(version))) return { ok: false, reason: "version" };
  if (!EDITIONS.includes(edition)) return { ok: false, reason: "edition" };
  if (!OSES.includes(os)) return { ok: false, reason: "os" };
  if (typeof osVersion !== "string" || !OS_VERSION.test(osVersion)) return { ok: false, reason: "osVersion" };
  if (!Number.isInteger(sessionId) || sessionId <= 0) return { ok: false, reason: "sessionId" };
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_EVENTS) return { ok: false, reason: "events" };
  const kept = events
    .filter((e) => e && NAME.test(String(e.name)) && SCREEN.test(String(e.screen ?? ""))
      && Number.isInteger(e.t) && e.t > now - MAX_AGE_MS && e.t < now + MAX_AHEAD_MS)
    .map((e) => ({ name: e.name, screen: e.screen || "", t: e.t, ...(isStep(e) ? { props: stepProps(e.name, e.props) } : {}) }));
  return { ok: true, batch: { installId, userId, version, edition, os, osVersion, sessionId, events: kept } };
}

/** The usable entries of EXCLUDED_DEVICES: install ids or their first twelve
 *  characters, comma separated, as the dashboard reads the same secret. */
export function excludedPrefixes(value) {
  return String(value ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => /^[0-9a-f]{12,32}$/.test(s));
}

/** One of the owner's own computers? Its batch is dropped whole. */
export const isExcluded = (installId, value) => excludedPrefixes(value).some((p) => installId.startsWith(p));

// The app's userId is the sha256 of the Perso member number, and member
// numbers count up from 1: hashing 1..N gives every one of them back. So the
// relay never passes it on as it came. GA4 and Amplitude get the HMAC-SHA256
// of it under EVENTS_USER_KEY, a secret only the relay holds (its first 32 hex
// characters), and without that secret no user id at all: the install id
// still counts the computer.
const USER_ID_HEX = 32;

/** The user id GA4 and Amplitude may see: keyed by the secret, or "" when
 *  there is no secret or nobody is signed in. Web Crypto, as in a Worker. */
export async function keyedUserId(userId, key) {
  if (!userId || !key) return "";
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(userId)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, USER_ID_HEX);
}

/**
 * GA4 Measurement Protocol bodies, 25 events each: the install id is the
 * client, `userId` (keyedUserId's, never the batch's own) the user when there
 * is one. A press is one event name
 * with the button in a parameter, so the property's 500 event names are never
 * spent on buttons; a step goes under its own name with its props as
 * parameters, true and false as the words (GA4 takes no booleans). `debug`
 * marks them for DebugView.
 */
export function toGa4(batch, { now = Date.now(), debug = false, userId = "" } = {}) {
  const events = batch.events.filter((e) => e.t > now - GA4_MAX_AGE_MS).map((e) => ({
    name: chartName(e),
    timestamp_micros: e.t * 1000,
    params: {
      ...Object.fromEntries(Object.entries(e.props || {}).map(([k, v]) => [k, typeof v === "boolean" ? String(v) : v])),
      ...(isPress(e) ? { button: e.name } : {}),
      screen: e.screen,
      app_version: batch.version,
      edition: batch.edition,
      os: batch.os,
      os_version: batch.osVersion,
      session_id: String(Math.floor(batch.sessionId / 1000)),
      engagement_time_msec: 1,
      ...(debug ? { debug_mode: 1 } : {}),
    },
  }));
  const bodies = [];
  for (let i = 0; i < events.length; i += GA4_PER_REQUEST) {
    bodies.push({
      client_id: batch.installId,
      ...(userId ? { user_id: userId } : {}),
      events: events.slice(i, i + GA4_PER_REQUEST),
    });
  }
  return bodies;
}

/** Amplitude's HTTP API events, the 2026-10-12 trial's shape (persodub-analytics
 *  src/amplitude.js): the same event names and the same facts as GA4's, and
 *  the same keyed `userId`. */
export function toAmplitude(batch, { userId = "" } = {}) {
  return batch.events.map((e) => ({
    event_type: chartName(e),
    device_id: batch.installId,
    ...(userId ? { user_id: userId } : {}),
    session_id: batch.sessionId,
    time: e.t,
    platform: batch.os,
    os_name: batch.os,
    os_version: batch.osVersion,
    app_version: batch.version,
    event_properties: {
      ...e.props,
      ...(isPress(e) ? { button: e.name } : {}),
      screen: e.screen,
      edition: batch.edition,
    },
  }));
}
