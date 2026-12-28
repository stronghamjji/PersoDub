import { app, BrowserWindow, dialog, ipcMain, net, Notification, screen, session, shell } from "electron";
import { join, dirname } from "node:path";
import { appendFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { killStalePids } from "./src/orchestrator.js";
import { markCleanExit, takeCleanExit } from "./src/cleanExit.js";
import { willQuit } from "./src/willQuit.js";
import { makeOutFetch } from "./src/outFetch.js";
import { createReporter } from "./src/reporting.js";
import { analyticsFile, keepDevice, savedDevice } from "./src/analytics.js";
import { usageCounter, registerUsageIpc } from "./src/usageIpc.js";
import { createEvents, osName } from "./src/events.js";
import { watchCrashes } from "./src/crashWatch.js";
import { createUpdater } from "./src/updateFlow.js";
import { createBoot } from "./src/bootFlow.js";
import { registerDownloadIpc } from "./src/downloadsIpc.js";
import { registerPackIpc } from "./src/packIpc.js";
import { registerNoticeIpc } from "./src/noticeIpc.js";
import { createWindow, paintFrame, placeWindowButtons } from "./src/windowFactory.js";
import { readTheme, writeTheme } from "./src/theme.js";
import { EDITION, PRODUCT, REPO, readBuildEnv, findPayloadDir } from "./src/edition.js";
import { setAppName, useLanguage, systemLocale } from "./src/i18n.js";
import { logLine } from "./src/logLine.js";
import { writeTimeline } from "./src/timeline.js";

// Two launches must never both start backends: the second would overwrite
// pids.json with its own PIDs, and killStalePids on the NEXT boot (whichever
// happens first) then reads and kills the OTHER instance's engines -- the
// double-launch race that took down a running instance's uvicorns within 12 s
// (Windows, 2026-09-18). The lock makes a second launch a no-op before it
// touches pids.json, an engine, or a window; the first instance's window
// comes to the front instead. Must run before anything else in the app.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
// Read before anything can quit again: did the last run end with a normal quit?
const lastRunClosedByUser = gotLock && takeCleanExit(join(app.getPath("userData"), "logs"));

const HERE = dirname(fileURLToPath(import.meta.url));
// What the build was given when it was made: its support web app
// (src/edition.js readBuildEnv). Read once, from the same payload the boot
// installs from; the window is made before the boot runs.
const built = readBuildEnv({ payloadDir: findPayloadDir(HERE), env: process.env });
// Every sentence that names the app says its name (src/edition.js).
setAppName(PRODUCT.name);
// What the shell's parts share. Set as the app comes up, and read by each part
// at the moment it needs it -- none of it exists when the parts are made.
const ctx = {
  engines: null,
  win: null, // the app's one window; a second launch focuses it instead of opening another
  // The boot's install context (kit, bundled payload, downloader), kept so the
  // pack IPC can run a pack's steps from the same table later.
  installCtx: null,
  bootedKitDir: null,   // for the dub counts, which arrive long after boot
  // The update as last announced -- re-sent to the page on every load, so a
  // page that arrives after the check (boot) or reloads mid-download still
  // shows the right pill. Null until an update is found.
  updateState: null,
};

// Fired on the FIRST instance when a second launch is attempted; bring the
// existing window forward instead. Registered even before app.whenReady(), as
// Electron docs ask -- but win does not exist until the app is ready, so a
// second launch before then is simply dropped (nothing to focus yet).
function focusWindow() {
  const { win } = ctx;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
app.on("second-instance", () => focusWindow());

// The shell's own lines go to a file as well as the console: a packaged app
// has no console, and the one question a support log could not answer on
// Windows (2026-09-07) was why a pack's process did not start.
function shellLog(line, level = "INFO") {
  console.log(line);
  try {
    const dir = join(app.getPath("userData"), "logs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "shell.log"), `${logLine("shell", level, line)}\n`);
  } catch { /* logging never breaks the app */ }
}

// The page's buttons and screens, and the steps of a person's way through the
// app (src/events.js): made first, since the boot and the
// updater each record theirs.
// What leaves for the internet (events, usage counts, reports, inquiries):
// the system's network first (src/outFetch.js).
const outFetch = makeOutFetch((url, init) => net.fetch(url, init));
const events = createEvents({ app, ctx, shellLog, fetchImpl: outFetch });
const crashes = watchCrashes({ app, shellLog, track: events.track });

const reporter = createReporter({ app, BrowserWindow, ctx, shellLog, inquiryUrl: built.PERSODUB_INQUIRY_URL || "", outFetch });
const countUsage = usageCounter(app, outFetch);
// The last batch of events, sent once as the app goes (src/events.js quit):
// before Restart to update quits, or at the first will-quit, which waits for it.
let eventsSent = false;
function sendLastEvents() {
  eventsSent = true;
  return events.quit({ signed_in: false });
}
const updater = createUpdater({ app, dialog, ctx, shellLog, track: events.track, beforeQuit: sendLastEvents });
const boot = createBoot({
  app, ctx, appDir: HERE, shellLog, countUsage, track: events.track,
  sendReport: reporter.sendReport, flushReports: reporter.flushReports, startUpdater: updater.startUpdater,
});

// The page's remember-job, reveal and download folder are answered from the
// first moment; the download naming they feed is attached once the app is
// ready, below.
const downloads = registerDownloadIpc({ app, ipcMain, shell, dialog, ctx, shellLog });
registerNoticeIpc({ ipcMain, Notification, ctx, focusWindow, shellLog });
// Windows shows a notification only for an app it can name: the same id the
// installer gives the Start menu shortcut (electron-builder appId).
if (process.platform === "win32") app.setAppUserModelId(PRODUCT.appId);

app.whenReady().then(() => {
  // A second launch already quit above; nothing here may run for it -- there
  // is no guarantee 'ready' fires only for the instance that holds the lock.
  if (!gotLock) return;

  // One greppable line naming the running version -- the e2e update test (and
  // any future bug report) reads it instead of guessing from filenames.
  shellLog(`PERSODUB_VERSION ${app.getVersion()}`);
  // ...and the edition, so a support log says which repository this build updates from.
  shellLog(`PERSODUB_EDITION ${EDITION} ${REPO}`);

  // This computer's random id, made on the first launch and kept: every report
  // and job record names the computer by it (src/analytics.js keepDevice).
  // None saved yet is this computer's first launch.
  const firstRun = !savedDevice(analyticsFile(app));
  keepDevice(analyticsFile(app));
  // A run that ended without a normal quit (a crash, a kill, the computer shut down under it) is said at the next
  // launch, so "interrupted" dubbings can be told from closed ones (owner, 2026-12-08).
  const unclean = !firstRun && !lastRunClosedByUser;
  if (unclean) shellLog("LAUNCH: the last run did not end with a normal quit", "WARN");
  events.track("app_launch", { first_run: firstRun, ...(unclean ? { after_unclean_exit: true } : {}) });

  // The computer's language, read once it can be (app.getLocale needs the app
  // ready); the kit's own setting is laid over it when the boot finds the kit.
  // The computer's languages in its order of preference (owner, 2026-11-26:
  // the system's language setting, not where it is), the first the app speaks.
  useLanguage({ osLocale: app.getPreferredSystemLanguages() });

  session.defaultSession.on("will-download", downloads.willDownload);
  // Light or dark, as the page last picked (src/theme.js): the window and the
  // waiting screens open in it before the page can say.
  ctx.theme = readTheme(app.getPath("userData"));
  ctx.win = createWindow({ app, BrowserWindow, screen, shell, ctx, appDir: HERE, repo: REPO, locale: systemLocale(),
                          inquiry: Boolean(built.PERSODUB_INQUIRY_URL) });
  crashes.watchWindow(ctx.win);
  // Never an app that seems not to have opened: a window still hidden 15 s in
  // (a start that is stuck) is shown, and said.
  setTimeout(() => {
    const { win } = ctx;
    if (!win || win.isDestroyed() || win.isVisible()) return;
    shellLog("WINDOW still hidden 15s after launch, shown anyway", "WARN");
    win.show();
  }, 15000);
  // Re-entrancy guard: mashing "Try again" on the error screen used to run
  // overlapping boots, whose duplicate engines then fought over the fixed
  // sidecar port and blocked the next clean launch.
  let bootInFlight = false;
  const guardedBoot = async () => {
    if (bootInFlight) return;
    bootInFlight = true;
    // A boot that throws past its own handling was a silent rejection with the window still hidden (owner, 2026-12-08).
    try { await boot(ctx.win); } catch (err) { shellLog(`BOOT FAILED: ${err?.stack || err}`, "ERROR"); events.track("app_crashed", { where: "boot", reason: "exception" }); } finally { bootInFlight = false; }
  };
  registerUsageIpc({ ipcMain, ctx, countUsage, sendReport: reporter.sendReport, shellLog, lastRunClosedByUser, track: events.track });
  registerPackIpc({ ipcMain, dialog, shell, ctx, shellLog, track: events.track });

  // What the page needs to say "Report sent - #142": whether reports are on at
  // all, and the last one that went out. A page that loads after the report
  // was sent (the error screen's own reload) reads it back rather than missing
  // the announcement.
  // The update as last announced (src/updateFlow.js), for a page that started
  // listening after the announcement went out.
  ipcMain.handle("shell:last-update-state", () => ctx.updateState);
  // The page's buttons and screens, every 30 seconds (src/events.js). The
  // answer says whether recording is on, so the page knows whether to record.
  ipcMain.handle("shell:events", (_e, list) => events.take(list));
  // Send feedback's inquiry, straight to the support web app (src/reporting.js sendInquiry).
  ipcMain.handle("shell:send-inquiry", (_e, form) => reporter.sendInquiry(form || {}, {
    kitDir: ctx.bootedKitDir, os: osName(), osVersion: process.getSystemVersion(),
  }));
  ipcMain.handle("shell:last-report", async () => ({
    mode: ctx.bootedKitDir ? reporter.reportMode(ctx.bootedKitDir) : "off",
    last: reporter.lastReport(),
  }));

  ipcMain.on("shell:retry", guardedBoot);
  // The page's sun/moon switch (ui/src/theme.mjs): kept for the next launch,
  // and the frame and Windows' title bar repainted now.
  ipcMain.on("shell:set-theme", (_e, name) => {
    ctx.theme = name === "dark" ? "dark" : "light";
    writeTheme(app.getPath("userData"), ctx.theme);
    paintFrame(ctx.win, ctx.theme);
  });
  // The page's bar, 36 on Home and 68 on a work screen: the window's buttons
  // stand centred in it (src/windowFactory.js).
  ipcMain.on("shell:set-bar-height", (_e, height) => placeWindowButtons(ctx.win, height));
  // app.quit() (not app.exit()) so will-quit still runs and stops the child
  // engines before the fresh instance starts -- exit() would orphan them.
  ipcMain.on("shell:relaunch", () => { app.relaunch(); app.quit(); });
  ipcMain.on("shell:restart-to-update", updater.restartToUpdate);
  guardedBoot();
});

app.on("window-all-closed", () => app.quit());
app.on("will-quit", (e) => {
  // A second launch quits without ever starting an engine of its own; the
  // pids.json here is the FIRST instance's, not a stale leftover, so this
  // must not touch it -- that was the double-launch bug (2026-09-18).
  if (!gotLock) return;
  // The last batch first: app_quit, and what the page and the shell still
  // hold, three seconds at most (src/events.js quit); then the quit again,
  // which comes back here and goes on (src/willQuit.js).
  willQuit(e, { lastSent: () => eventsSent, sendLast: sendLastEvents, quit: () => app.quit(), stop: () => {
    markCleanExit(join(app.getPath("userData"), "logs"));
    shellLog("QUIT: stopping engines");
    // The merged timeline.log, with the line above in it, before the engines go.
    writeTimeline(join(app.getPath("userData"), "logs"), shellLog);
    if (ctx.engines) {
      ctx.engines.stopAll();
    } else {
      // Quitting while the engines are still starting up (the 2-minute health
      // wait) orphans them: `ctx.engines` is only assigned after startEngines
      // resolves. pids.json records what was spawned -- kill those instead of
      // leaving uvicorns behind until the next launch cleans them.
      killStalePids(join(app.getPath("userData"), "logs"));
    }
  } });
});
