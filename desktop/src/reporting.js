import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { freeSpaceAt } from "./config.js";
import { readKitVersion } from "./engineCheck.js";
import { packInstalled, torchVariantFor, PACKS } from "./installSpec.js";
import { analyticsFile, loadState, savedDevice, saveState } from "./analytics.js";
import { probesFor, runProbes } from "./diagnostics.js";
import { buildInquiry, buildReport, collectEnvironment, describeDevice, maskText, MAX_DETAILS_CHARS, resolveReportMode, withoutEncodedNames } from "./report.js";
import { buildLogArchive } from "./reportLogs.js";
import { ARCHIVE_EXT, REPORT_EXT, partitionQueue, pendingWork, queueBase } from "./reportQueue.js";
import { envWithKit } from "./kitEnv.js";
import { EDITION } from "./edition.js";
import { readFileEnd } from "./fileEnd.js";

// Automatic failure reports. The usage count (usageIpc.js) says a dub failed;
// this says why -- the machine, the step, the error, and the logs -- and it
// becomes a GitHub issue without the user needing an account or knowing what
// an issue is. What may leave is decided in report.js (an allow-list,
// masked); this is the wiring: write the failure down, gather, send, and keep
// whatever did not land for the next launch.
//
// A job that finished goes the same way under the same switch, as a record
// (code "ok", report.js): its logs and how long it took, to the relay's
// /record, which keeps them for the private dashboard and never opens an
// issue (owner, 2026-10-22).
//
// Send feedback's inquiry never goes to the relay: Cloudflare
// is not among the processors Perso's privacy policy lists (owner,
// 2026-10-27). It goes straight to the support web app the build names
// (PERSODUB_INQUIRY_URL, edition.js BUILD_KEYS), which mails it to the support
// inbox, a bug report with the same masked logs a failure sends (sendInquiry
// below). It waits in the same queue, and goes whatever the switch says: the
// person pressed Send, after agreeing to it on the form.
export const REPORT_ENDPOINT = "https://persodub-report.persodub.workers.dev";
// Reports wait here rather than in userData: a report belongs to the kit that
// produced it, and a user who deletes a kit is done with its failures too.
const reportsDir = (kitDir) => join(kitDir, "reports");

// The engines' console logs, beside shell.log (orchestrator.js): where a voice
// engine or Ollama that crashed says why. Their last 2 MB is plenty of history.
const ENGINE_LOGS = { backend: "backend.log", sidecar: "sidecar.log", omnivoice: "omnivoice.log", ollama: "ollama.log" };
const ENGINE_LOG_BYTES = 2 * 1024 * 1024;

// A bug inquiry's logs ride inside it as base64. Past 20 MB they are left out
// and its details say so, so the inquiry itself still lands.
const MAX_INQUIRY_LOGS = 20 * 1024 * 1024;
const LOGS_LEFT_OUT = "\n\n(logs too large, not attached)";

/** Write a queue entry (and its archive) into the kit's queue, under its base name. */
function queueReport(kitDir, base, entry, archive) {
  try {
    const dir = reportsDir(kitDir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${base}${REPORT_EXT}`), JSON.stringify(entry));
    if (archive) writeFileSync(join(dir, `${base}${ARCHIVE_EXT}`), archive);
  } catch { /* a report that cannot be saved is a report that is lost, nothing more */ }
}

/** Take a queue entry, and its archive, out of the kit's queue. */
function unqueue(kitDir, base) {
  for (const ext of [REPORT_EXT, ARCHIVE_EXT]) rmSync(join(reportsDir(kitDir), `${base}${ext}`), { force: true });
}

// Why an inquiry did not go: whose side it is on, one word for the usage
// counts (relay/events-logic.js STEPS inquiry_failed), and the line for the
// log, which never holds the address or anything the person wrote. An answer
// from a site that is not Google's is a page an office network or a security
// program put in the web app's place.
const WEB_APP_HOST = /(^|\.)google(usercontent)?\.com$/;
export function inquiryFailure({ err, status, notJson, answeredBy, refused } = {}) {
  // The web app's own word for its refusal, as letters only: nothing it might
  // echo of what the person wrote reaches the log.
  if (refused !== undefined) {
    return { side: "server", reason: "refused", text: `answered ${String(refused || "").toLowerCase().replace(/[^a-z ]/g, "").slice(0, 40).trim() || "no id"}` };
  }
  if (err !== undefined) {
    // A rejection that is no Error (postJson gives null for one) still gets a line.
    if (!err || typeof err !== "object") err = new Error("rejected with no error");
    const text = `${err.name}: ${err.message}${err.cause && err.cause.code ? ` (${err.cause.code})` : ""}`.slice(0, 160);
    // No answer in the minute given: the web app may be slow, and may have
    // mailed it already, so this is not laid at the network's door.
    if (/Timeout|Abort/.test(err.name) || /TIMED_OUT/.test(text)) return { side: "server", reason: "timeout", text };
    const reason = /INTERNET_DISCONNECTED|NETWORK_CHANGED/.test(text) ? "offline"
      : /NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/.test(text) ? "dns"
      : /PROXY|TUNNEL/.test(text) ? "proxy"
      : /CERT|SSL|certificate/i.test(text) ? "cert" : "connection";
    return { side: "network", reason, text };
  }
  let webApp = true;
  try { if (answeredBy) webApp = WEB_APP_HOST.test(new URL(answeredBy).hostname); } catch { /* an address that cannot be read says nothing */ }
  const what = notJson ? "a page, not JSON" : `http ${status}`;
  if (!webApp) return { side: "network", reason: "blocked_page", text: `${what}, from another site than the web app` };
  if (status === 407) return { side: "network", reason: "proxy", text: what };
  return { side: "server", reason: notJson ? "bad_answer" : "http", text: what };
}

/**
 * The shell's failure reports, for this app. `ctx.engines` is read each time a
 * report is gathered: the backend's half of a report comes from engines that
 * may not be up yet, or never came up. `inquiryUrl` is the support web app
 * Send feedback's inquiries go to, "" when the build names none.
 * `fetchImpl` is the real fetch, and `probeImpl` the real probes, everywhere
 * but the tests. `outFetch` is what leaves for the internet by (an inquiry, a
 * report, its logs): main.js gives the app's net.fetch, which takes the
 * system's proxy and certificates, with the plain fetch behind it, so an
 * office network or a security program that inspects HTTPS lets these
 * through. The backend on this computer is always asked by the plain fetch.
 */
export function createReporter({ app, BrowserWindow, ctx, shellLog, inquiryUrl = "",
                                 fetchImpl = fetch, outFetch = fetchImpl, probeImpl = runProbes }) {
  // The report's install id, which the relay's daily limit counts by, lives in
  // its own file and is minted only by a run that really reports. The id the
  // dashboard knows a computer by is analytics.json's, which the launch makes
  // (analytics.js keepDevice).
  const REPORT_STATE = () => join(app.getPath("userData"), "reports.json");
  // What the page shows once a report has gone out ("Report sent - #142").
  let lastReport = null;
  // The queue entries being worked on right now, by sendReport or a flush, by
  // base name. Flushes overlap -- the one as a launch starts, the one after an
  // install stopped, the one once the app is up -- and a report sent twice is
  // counted twice, and spends two of the five a day the relay takes from one
  // machine. An entry in here is left to whoever has it.
  const inHand = new Set();
  // When this run last sent each failure, by fingerprint. Try again pressed six
  // times in four seconds was six reports, and the relay, asked them all at
  // once, opened five issues for one failure (#204-#208, 2026-10-29).
  const SAME_FAILURE_MS = 10 * 60 * 1000;
  const lastSent = new Map();
  function sentJustNow(print, now = Date.now()) {
    if (now - (lastSent.get(print) ?? -Infinity) < SAME_FAILURE_MS) return true;
    lastSent.set(print, now);
    return false;
  }

  function reportMode(kitDir) {
    return resolveReportMode({ isPackaged: app.isPackaged, env: envWithKit(kitDir) });
  }

  // The backend's half: the failed job's stage and engines, and the two logs
  // only it knows where to find. A dead engine (the boot failures, which are
  // most of what this exists for) simply means the shell reports what it has.
  async function fetchBundle(jobId) {
    if (!ctx.engines || !ctx.engines.url) return null;
    try {
      const q = jobId ? `?job=${encodeURIComponent(jobId)}` : "";
      const res = await fetchImpl(`${ctx.engines.url}/api/report/bundle${q}`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) shellLog(`[persodub-report] the backend's report bundle was not read: HTTP ${res.status}`, "WARN");
      return res.ok ? await res.json() : null;
    } catch (err) {
      shellLog(`[persodub-report] the backend's report bundle was not read: ${err?.name}${err?.code ? ` ${err.code}` : ""}`, "WARN");
      return null;
    }
  }

  // The newest job, for a bug inquiry's logs: the one the person most likely
  // means. None when the engines are not up or there is no job yet.
  async function latestJobId() {
    if (!ctx.engines || !ctx.engines.url) return "";
    try {
      const res = await fetchImpl(`${ctx.engines.url}/api/dub/jobs`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) shellLog(`[persodub-report] the newest job was not looked up: HTTP ${res.status}`, "WARN");
      return res.ok ? (((await res.json()).jobs || [])[0] || {}).id || "" : "";
    } catch (err) {
      shellLog(`[persodub-report] the newest job was not looked up: ${err?.name}${err?.code ? ` ${err.code}` : ""}`, "WARN");
      return "";
    }
  }

  // `why`, when given, is filled with what went wrong (inquiryFailure).
  async function postJson(url, body, timeoutMs = 8000, why = null) {
    try {
      const res = await outFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        if (why) Object.assign(why, inquiryFailure({ status: res.status, answeredBy: res.url }));
        return null;
      }
      try { return await res.json(); } catch {
        if (why) Object.assign(why, inquiryFailure({ notJson: true, answeredBy: res.url }));
        return null;
      }
    } catch (err) {
      if (why) Object.assign(why, inquiryFailure({ err: err ?? null }));
      return null;
    }
  }

  // The archive of full logs, sent after the report so the issue exists even
  // when this half fails. Its own request, its own retry.
  //
  // Three answers, not two. "gone" is the one that matters: the relay only
  // remembers a report id for a week, and a refusal that says the id is unknown
  // (or the archive is malformed) will say the same thing on every future
  // launch. Retrying that forever would be a request a day for nothing, so it is
  // treated as an answer and the queued copy is dropped.
  async function postLogs(id, archive, timeoutMs = 30000) {
    try {
      const res = await outFetch(`${REPORT_ENDPOINT}/report/${encodeURIComponent(id)}/logs`, {
        method: "POST",
        headers: { "content-type": "application/gzip" },
        body: archive,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return "ok";
      // 404 the id is forgotten, 413 the archive is too big, 410 gone, 501 the
      // relay has nowhere to put logs: all final, and none of them get better by
      // being asked again tomorrow.
      return [404, 410, 413, 501].includes(res.status) ? "gone" : "retry";
    } catch {
      return "retry";
    }
  }

  /** Everything about one failure, masked, in the shape the relay accepts. */
  async function collectReport({ kind, kitDir, step, code, message, jobId, timing, client }) {
    const home = app.getPath("home");
    const bundle = await fetchBundle(jobId);
    const job = (bundle && bundle.job) || {};
    const logsDir = join(app.getPath("userData"), "logs");
    const shellLogText = maskText(readFileEnd(join(logsDir, "shell.log")), { home, kit: kitDir });
    // The encoded names out first, so that the masks see every path in them.
    const engineLogs = Object.fromEntries(Object.entries(ENGINE_LOGS)
      .map(([key, file]) => [key, withoutEncodedNames(readFileEnd(join(logsDir, file), ENGINE_LOG_BYTES))]));
    const packs = (bundle && bundle.packs)
      || Object.fromEntries(PACKS.map((p) => [p.id, packInstalled(kitDir, p.id) ? "ready" : "missing"]));
    // What this machine can say about this kind of failure (diagnostics.js):
    // who signed the certificate pip refused, whether the runtime files are
    // there. Four seconds at most, and a probe that fails is a line in the
    // report, never a lost report.
    const names = probesFor(code, message || job.error);
    if (names.length) shellLog(`PERSODUB_REPORT diagnostics ${names.join(", ")}`);
    const diagnostics = names.length ? await probeImpl(names, { kitDir }) : {};
    const report = buildReport({
      kind,
      step,
      stage: job.stage,
      stageMarker: job.stageMarker,
      code,
      // The job's own sentence when there is one: it is the line the user saw.
      message: message || job.error || "",
      home,
      // The kit's own paths survive masking -- which model, which venv, which
      // folder a step died in is the diagnosis. Everything else under home does not.
      kit: kitDir,
      version: app.getVersion(),
      installId: loadState(REPORT_STATE()).device,
      // The computer's id, read and never minted (the launch makes it), counts
      // on or off: the one number the dashboard tells computers apart by
      // (owner, 2026-10-22).
      device: savedDevice(analyticsFile(app)).slice(0, 12),
      env: collectEnvironment({
        appVersion: app.getVersion(),
        kitVersion: readKitVersion(kitDir) || "",
        torchVariant: torchVariantFor(kitDir),
        packs,
        freeDiskBytes: await freeSpaceAt(kitDir),
        edition: EDITION,
        installed: app.isPackaged,
      }),
      timing,
      client,
      logTails: {
        shell: shellLogText,
        app: (bundle && bundle.logTails && bundle.logTails.app) || "",
        // The job's whole log when the backend sent it, not its tail: the
        // report keeps the log's first lines too (report.js maskTail).
        job: (bundle && bundle.logs && bundle.logs.job) || (bundle && bundle.logTails && bundle.logTails.job) || "",
        ...engineLogs,
      },
      diagnostics,
    });
    const archive = buildLogArchive({
      shell: shellLogText,
      app: (bundle && bundle.logs && bundle.logs.app) || "",
      job: (bundle && bundle.logs && bundle.logs.job) || "",
      ...Object.fromEntries(Object.entries(engineLogs).map(([key, text]) => [key, maskText(text, { home, kit: kitDir })])),
      // The probes' answers in full, for the dashboard: the issue body keeps
      // only the first report of a fingerprint, so the second machine's
      // security product or certificate signer would otherwise be lost.
      diagnostics: names.length ? maskText(JSON.stringify(diagnostics, null, 2), { home, kit: kitDir }) : "",
    });
    return { report, archive };
  }

  function announceReport(sent) {
    lastReport = sent;
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send("shell:report-sent", sent);
    }
  }

  /**
   * Send one report, then its logs. Says what landed and leaves the keeping to
   * the caller -- a first attempt keeps it in the entry its failure was written
   * to, a retry updates the one it already has, and the difference matters:
   * re-queueing under a new name would restart the week a report is allowed to
   * keep trying for.
   */
  async function deliver(report, archive) {
    // A finished job's record has a door of its own, which never reaches
    // GitHub, and nothing to announce: nothing broke.
    const record = report.outcome === "ok";
    // A report or record that did not go, and an archive that did not, are said in shell.log with why: before, a
    // user whose reports never arrived left no trace of it (owner, 2026-12-08). A queued one tries again later.
    const why = {};
    const answer = await postJson(REPORT_ENDPOINT + (record ? "/record" : "/report"), report, 8000, why);
    if (!answer || !answer.id) {
      shellLog(`[persodub-report] ${record ? "record" : "report"} not sent: ${why.reason || "no id in the answer"}${why.text ? ` (${why.text})` : ""}`, "WARN");
      return { sent: false, id: null, logsSent: false };
    }
    const logs = archive ? await postLogs(answer.id, archive) : "ok";
    if (logs !== "ok") shellLog(`[persodub-report] logs ${logs === "gone" ? "refused for good" : "not sent, kept to try again"} for id ${answer.id}`, "WARN");
    if (report.userSide) shellLog(`[persodub-report] sent (no issue: the user's own situation) id ${answer.id}`);
    else if (!record) {
      shellLog(`[persodub-report] sent id ${answer.id} issue #${answer.issue ?? "?"}${answer.url ? ` (${answer.url})` : ""}`);
      announceReport({ id: answer.id, issue: answer.issue ?? null, url: answer.url ?? null, dedup: !!answer.dedup });
    }
    return { sent: true, id: answer.id, logsSent: logs !== "retry" };
  }

  /**
   * One inquiry, whole, to the support web app: its fields, and a bug's
   * masked logs as base64 under `logs`. The web app answers through a
   * redirect, which fetch follows, with {ok, id} once the mail has gone and
   * {error} when it has not. Answers {id}, or {failure} (inquiryFailure): the
   * log says which, why and how long it took, since one person's inquiry never
   * left their computer and the log said only "queued" (2026-11-10).
   */
  async function postInquiry(inquiry, archive) {
    let body = inquiry;
    if (inquiry.type === "bug" && archive) {
      const logs = archive.toString("base64");
      body = logs.length <= MAX_INQUIRY_LOGS ? { ...inquiry, logs }
        : { ...inquiry, details: inquiry.details.slice(0, MAX_DETAILS_CHARS - LOGS_LEFT_OUT.length) + LOGS_LEFT_OUT };
    }
    // A minute: the web app mails it before it answers, and a bug's logs can
    // be megabytes up an office uplink.
    const why = {};
    const started = Date.now();
    const answer = await postJson(inquiryUrl, body, 60000, why);
    const took = `after ${Date.now() - started} ms`;
    const id = answer && answer.ok === true && answer.id ? String(answer.id) : null;
    if (id) {
      shellLog(`[persodub-report] inquiry ${inquiry.type} sent ${id} ${took}`);
      return { id };
    }
    const failure = why.reason ? why : inquiryFailure({ refused: (answer && answer.error) || "" });
    shellLog(`[persodub-report] inquiry ${inquiry.type} not sent: ${failure.reason} (${failure.text}) ${took}`, "WARN");
    return { failure };
  }

  // Fire and forget: the caller goes on at once and nothing it does waits on
  // the network. The promise is returned for the tests; it never rejects.
  function sendReport(opts) {
    return (async () => {
      let base = null;
      try {
        const kitDir = opts.kitDir;
        if (!kitDir) return;
        const mode = reportMode(kitDir);
        if (mode === "off") return;
        // Every failure is sent; only the ones somebody here could act on
        // become an issue. A full disk and a refused cloud key are the user's
        // own situation (report.js userSide) -- told on screen, kept for the
        // private dashboard, and never one more issue for a person to read and
        // close (user, 2026-09-11; owner, 2026-10-28).
        // The install id is minted (and written) only on a run that really
        // reports -- the same rule the counts follow, so a machine that never
        // reports never gets one, and no file appears claiming otherwise. It has
        // to happen BEFORE the report is built, or the id in the report and the
        // id on disk would be two different ids.
        if (mode === "on") {
          saveState(REPORT_STATE(), loadState(REPORT_STATE()));
          // The failure goes on disk before anything is gathered, and before the
          // first await. Gathering and sending take seconds -- the backend, the
          // probes, the relay -- and a person who closes the error screen at
          // once quits the app before they are done: an install that ran out of
          // memory on 2026-10-20 was counted and never reported. The next
          // launch's flush builds the report from this entry.
          const at = Date.now();
          base = queueBase(randomBytes(6).toString("hex"), at);
          inHand.add(base);
          // A finished job's record is written down the same way, its timing
          // with it: the job's record forgets it at the next restart.
          const { kind, code, step, message, jobId, timing, client } = opts;
          queueReport(kitDir, base, { failure: { kind, code, step, message, jobId, timing, client }, at });
        }
        const { report, archive } = await collectReport(opts);
        // A finished job's record is never one of these: each is its own job.
        if (report.outcome !== "ok" && report.fingerprint && sentJustNow(report.fingerprint)) {
          shellLog(`[persodub-report] same failure ${report.fingerprint} as one sent in the last 10 minutes, not sent again`);
          if (base) unqueue(kitDir, base);
          return;
        }
        if (mode === "debug") {
          shellLog(`[persodub-report] would send: ${JSON.stringify(report)}`);
          shellLog(`[persodub-report] would attach ${archive ? archive.length : 0} bytes of logs`);
          return;
        }
        const { sent, id, logsSent } = await deliver(report, archive);
        // Landed whole: off the queue. Otherwise the entry becomes the report
        // itself (id null until the relay has taken it), under the failure's
        // own name, so the week it may keep trying in counts from the failure.
        // At least once rather than at most: a launch that ends between the
        // relay's answer and this line sends it again, and a sighting counted
        // twice is better than a failure nobody hears of.
        if (sent && logsSent) unqueue(kitDir, base);
        else queueReport(kitDir, base, { report, id }, archive);
      } catch (err) {   // a failure to report a failure stops here, with a line in shell.log to say so
        shellLog(`[persodub-report] a report could not be built or sent: ${err?.name}${err?.code ? ` ${err.code}` : ""}`, "WARN");
      } finally {
        if (base) inHand.delete(base);
      }
    })();
  }

  /**
   * Send feedback's inquiry, from the page, to the support web app
   * (postInquiry). Written into the queue first, a bug's logs beside it as a
   * failure's are, so one that cannot land now goes with the next launch's
   * flush. Answers {id} once the web app has it, {queued: true} when it waits
   * -- with `failed`, whose side it is on ("network": this computer's way
   * out; "server": the web app's), and `reason`, the word the usage counts
   * keep -- {needReplyTo: true}, sending nothing, when no one could be answered (no
   * Reply-to), and null when it could not even be built or the build names
   * nowhere to send it.
   */
  async function sendInquiry(form, { kitDir, os, osVersion }) {
    if (!kitDir) return null;
    if (!inquiryUrl) {
      shellLog("[persodub-report] inquiry no destination");
      return null;
    }
    const inquiry = buildInquiry({
      ...form, os, osVersion, version: app.getVersion(), edition: EDITION,
      device: describeDevice({ installed: app.isPackaged, edition: EDITION }),
      // The computer's id, the one the dashboard knows it by and hides the
      // owner's own computers by (EXCLUDED_DEVICES).
      installId: savedDevice(analyticsFile(app)) || loadState(REPORT_STATE()).device,
    });
    if (!inquiry) return null;
    if (!inquiry.replyTo) return { needReplyTo: true };
    const base = queueBase(randomBytes(6).toString("hex"), Date.now());
    inHand.add(base);
    try {
      const archive = inquiry.type === "bug"
        ? (await collectReport({ kind: "unknown", kitDir, code: "unknown", jobId: await latestJobId() })).archive : null;
      queueReport(kitDir, base, { inquiry, id: null }, archive);
      const { id, failure } = await postInquiry(inquiry, archive);
      if (id) unqueue(kitDir, base);
      return id ? { id } : { queued: true, failed: failure.side, reason: failure.reason };
    } catch (err) {
      shellLog(`[persodub-report] an inquiry could not be built or sent: ${err?.name}${err?.code ? ` ${err.code}` : ""}`, "WARN");
      return null;
    } finally {
      inHand.delete(base);
    }
  }

  /**
   * Reports that could not be sent when they happened, and failures a launch
   * wrote down but did not live to report. Runs as a launch starts, after an
   * install that stopped, and once the app is up (bootFlow.js), and never
   * blocks any of them: the network is the reason they are here.
   */
  async function flushReports(kitDir) {
    const dir = reportsDir(kitDir);
    if (!kitDir || !existsSync(dir)) return;
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    const { retry, expired } = partitionQueue(names);
    const remove = (base) => unqueue(kitDir, base);
    for (const base of expired) remove(base);
    // Off or debug: nothing leaves and nothing is deleted, but an inquiry,
    // which the person sent themselves, once the build names where it goes.
    const reporting = reportMode(kitDir) === "on";
    for (const base of retry) {
      if (inHand.has(base)) continue;
      inHand.add(base);
      try { await flushOne(base); } finally { inHand.delete(base); }
    }

    // One entry: whatever its json says is still to do.
    async function flushOne(base) {
      let entry = null;
      try { entry = JSON.parse(readFileSync(join(dir, `${base}${REPORT_EXT}`), "utf8")); } catch { entry = null; }
      if (entry && entry.inquiry ? !inquiryUrl : !reporting) return;
      const archivePath = join(dir, `${base}${ARCHIVE_EXT}`);
      const hasArchive = existsSync(archivePath);
      let work = pendingWork(entry, { hasArchive });
      if (work === "done") { remove(base); return; }
      let archive = hasArchive ? readFileSync(archivePath) : null;
      // An inquiry goes whole, its logs inside it, to the web app.
      if (entry.inquiry) {
        if ((await postInquiry(entry.inquiry, archive)).id) remove(base);
        return;
      }
      if (work === "collect") {
        // A dub's or an erase's report is half the backend's -- its stage and
        // its job's log, which only the engines can give -- and built without
        // them it would fingerprint as a failure nobody has seen. One that
        // names a job waits for a flush with the engines up.
        if (entry.failure.jobId && !(ctx.engines && ctx.engines.url)) return;
        // Only the failure was written down: the launch that met it ended
        // before its report was built (sendReport). It is built now, from logs
        // that still hold that launch's lines, and kept as an ordinary unsent
        // report before it goes -- the install id minted first, as there.
        saveState(REPORT_STATE(), loadState(REPORT_STATE()));
        const built = await collectReport({ ...entry.failure, kitDir });
        entry = { report: built.report, id: null };
        archive = built.archive;
        queueReport(kitDir, base, entry, archive);
        work = "send";
      }
      if (work === "send") {
        const { sent, id, logsSent } = await deliver(entry.report, archive);
        if (sent && logsSent) remove(base);
        // Sent, but its logs did not follow: keep the pair under the same name
        // (so the week it has to try in keeps running) with the id written in,
        // and only the upload is retried next launch.
        else if (sent) writeFileSync(join(dir, `${base}${REPORT_EXT}`), JSON.stringify({ report: entry.report, id }));
        return;
      }
      if (await postLogs(entry.id, archive) !== "retry") remove(base);
    }
  }

  return { sendReport, sendInquiry, flushReports, reportMode, lastReport: () => lastReport };
}
