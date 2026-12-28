import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, DEFAULTS, defaultKitDir, kitPathTooLong, kitFolderProblem, notEnoughSpace, freeSpaceAt, inEnglish } from "./config.js";
import { checkKit, readKitVersion } from "./engineCheck.js";
import { startEngines } from "./orchestrator.js";
import { readRuntime, writeRuntime, clearRuntime } from "./runtimeFile.js";
import { EDITION, PRODUCT, findPayloadDir } from "./edition.js";
import { buildSteps, bytesStillNeeded, bootSteps, packInstallingMarker, PACKS } from "./installSpec.js";
import { runInstall, openSteps, downloadInterrupted } from "./installer.js";
import { classifyError } from "./analytics.js";
import { download } from "./download.js";
import { extractTarGz } from "./extract.js";
import { run } from "./exec.js";
import { KIT_ENV, migrateKitEnv } from "./kitEnv.js";
import { errorText } from "./errorText.js";
import { hasPersoKey } from "./usageIpc.js";
import { useLanguage, systemLocale, t, currentLanguage } from "./i18n.js";
import { screenFile } from "./screenText.js";
import { detailLines, secondsSince } from "./logLine.js";
import { memoryLine } from "./memoryLine.js";
import { writeTimeline } from "./timeline.js";

// The hosts a first install downloads from (installSpec.js): pip's index and
// the files it serves, PyTorch's index, the models and the release files. A
// company network that refuses their certificates can be asked to open them.
const INSTALL_HOSTS = ["pypi.org", "files.pythonhosted.org", "download.pytorch.org", "huggingface.co", "github.com"];

/**
 * What an install that stopped says under its title: the cause, as the report
 * sorts it (analytics.js classifyError), and what to press -- never a cause
 * nobody found. [sentence, note]; the note, smaller, only for a certificate.
 * The tool's own words go under Details on the screen, and into shell.log.
 * `step` is the install step that stopped, which sorts a refusal the table
 * cannot read (analytics.js classifyError).
 */
export function installStopText(message, step = "") {
  const code = classifyError(message, { install: true, step });
  if (code === "certificate") {
    return [t("A company network or security program blocked the download. Connect to another Wi-Fi or a hotspot, then press Try again."),
      `${t("You can also ask your company's IT team to open these addresses.")}\n${INSTALL_HOSTS.join(" · ")}`];
  }
  if (code === "disk-full") return [t("There is not enough storage space. Free some up, then press Try again to pick up where it stopped."), ""];
  // A folder the app could not write: a security program holding it is as
  // common as another program using it, so the sentence names both.
  // The app's venv held open is Claude's tool server more than any antivirus (Windows, 2026-12-08).
  if (code === "permission" && step === "venv-app") return [t("Claude or another program is using {app}'s folder. Quit Claude completely (closing its window is not enough), then press Try again. If it stops again, restart your computer."), ""];
  if (code === "permission") return [t("A security program or another program is blocking {app}'s folder. Allow {app} in your antivirus or restart your computer, then press Try again."), ""];
  if (code === "network" || downloadInterrupted(message)) {
    return [t("The internet connection dropped. Check it, then press Try again to pick up where it stopped."), ""];
  }
  return [t("Press Try again to go on from where it stopped. If it stops again, restart your computer, then open {app}."), ""];
}

/** What a start that failed says under its title: the backend gave no answer
 * in time (health.js), or it stopped on the way up. */
export function startStopText(message) {
  return /^Health check timed out/.test(message)
    ? t("Getting ready took too long. Restart your computer, then open {app}. If it keeps happening, security software may be blocking it.")
    : t("It stopped while starting. Press Try again. If it stops again, restart your computer, then open {app}.");
}

/**
 * The launch: find the kit (installing what it is missing), start the
 * engines, load the app page. Returns boot(win), which the error screen's
 * Retry runs again. Boot sets ctx.installCtx, for the pack IPC, and
 * ctx.engines and ctx.bootedKitDir once the engines are up. `track` records
 * the install and the error screens as steps (events.js track).
 */
/** An install's steps as the boot runs them: `front` before the page opens,
 *  `behind` after it, and whether `front` needs no screen (`quiet`). */
export function splitInstall(steps, firstRun) {
  const behind = firstRun ? [] : steps.filter((s) => s.pack !== undefined || s.id === "cleanup");
  const front = steps.filter((s) => !behind.includes(s));
  return { front, behind, quiet: !firstRun && front.every((s) => s.bundled || !s.bytes) };
}

export function createBoot({ app, ctx, appDir, shellLog, countUsage, sendReport, flushReports, startUpdater,
                             track = () => {} }) {
  // The old-path kit boot walked away from (issue #6); the cleanup step
  // removes it once its models are carried over.
  let abandonedKitDir = null;
  // <userData>/ports.json -- {"backend": 51799}: the port the backend listened
  // on last time. Reused when free so the page's origin (and its localStorage:
  // the seen "What's new" version, timeline state, pane sizes) survives a
  // relaunch. Unreadable or missing just means "pick a free port", as before.
  const PORTS_FILE = () => join(app.getPath("userData"), "ports.json");
  function readRememberedPorts() {
    try { return JSON.parse(readFileSync(PORTS_FILE(), "utf8")) || {}; } catch { return {}; }
  }
  function rememberPorts(ports) {
    try { writeFileSync(PORTS_FILE(), JSON.stringify(ports)); } catch { /* a forgotten port costs one blank launch, never the boot */ }
  }

  function fakeOverrides() {
    return {
      sidecarPort: 0,
      sidecarCmd: [process.execPath, join(appDir, "fake", "fake_sidecar.mjs"), "{port}"],
      backendCmd: [process.execPath, join(appDir, "fake", "fake_backend.mjs"), "{port}"],
      backendCwd: appDir,
    };
  }

  // One of the bundled screens (screens/), with the version on its query string
  // so the screen can name the build the user is on -- in the user's language,
  // through a translated copy in userData when there is one (screenText.js).
  // The window is made hidden (windowFactory.js) and shown with its first
  // screen: an ordinary launch has none, and opens on the page (startApp).
  async function showScreen(win, name, query = {}) {
    const file = screenFile(join(appDir, "screens"), name, join(app.getPath("userData"), "screens"));
    await win.loadFile(file, { query: { v: app.getVersion(), name: PRODUCT.name, theme: ctx.theme || "light", lang: currentLanguage(), ...query } });
    win.show();
  }

  // One line of memory figures in shell.log (memoryLine.js): once the engines
  // are up, every five minutes after, and whenever one of their processes ends.
  // timeline.log is rewritten right after it (timeline.js), and no more often.
  function logMemory() {
    return memoryLine(ctx.engines ? ctx.engines.processes() : [])
      .then((line) => shellLog(line), () => { /* a missed figure never breaks the app */ })
      .then(() => writeTimeline(join(app.getPath("userData"), "logs"), shellLog));
  }

  // Prefer an existing kit (e.g. a mac_kit install); otherwise install into
  // the app's own data dir. An explicit PERSODUB_KIT_DIR is honored as-is.
  // A kit whose KIT_VERSION doesn't match this app's own bundled payload
  // fails the check below. What happens next depends on which kit it was:
  // the DEFAULT (legacy setup_mac.sh) kit is abandoned outright -- cfg.kitDir
  // is redirected to a fresh per-user kit folder just below (defaultKitDir),
  // which starts out with none of
  // buildSteps' .ok markers, so runInstall does a full install there (Python,
  // venvs, models -- everything), not a cheap one. An explicit non-default
  // kitDir is never redirected this way; if its venvs/models are already
  // present and only the app code is stale, runInstall only re-runs
  // installSpec's payload step -- that path really is a cheap app-code-only
  // refresh.
  function abandonStaleDefaultKit(cfg, kitVersion) {
    if (!checkKit(cfg.kitDir, kitVersion).ok && cfg.kitDir === DEFAULTS.kitDir) {
      // Not userData: that is the Roaming half of AppData on Windows, which a
      // domain profile syncs to a server -- somewhere a 30+ GB kit must never
      // go. defaultKitDir picks the per-user LOCAL application-data directory
      // each platform defines; ignoreLegacy keeps the replacement out of the
      // very folder this branch exists to abandon.
      const freshKitDir = defaultKitDir({ ignoreLegacy: true });
      // models/: version-independent weights, up to ~15 GB, and pure data --
      // safe to move. engines_venv/ is NOT: a venv records its own absolute
      // path in every console script's shebang (bin/pip, bin/uvicorn), and
      // `python -m venv` over a moved directory repairs bin/python but leaves
      // those shebangs pointing at the path we just renamed away. The kit
      // would fail at `pip install` and, past that, at the sidecar's uvicorn.
      try {
        const oldModels = join(cfg.kitDir, "models");
        const newModels = join(freshKitDir, "models");
        if (freshKitDir !== cfg.kitDir && existsSync(oldModels) && !existsSync(newModels)) {
          mkdirSync(freshKitDir, { recursive: true });
          renameSync(oldModels, newModels);
          shellLog(`PERSODUB_KIT moved models from ${oldModels} to ${newModels}`);
        }
      } catch (err) {
        shellLog(`PERSODUB_KIT could not carry models over: ${errorText(err)}`);
      }
      abandonedKitDir = cfg.kitDir;
      cfg = { ...cfg, kitDir: freshKitDir };
    }
    return cfg;
  }

  // The packs' steps an update runs behind the open page, while they run.
  let behindInstall = Promise.resolve();

  // Runs whatever the kit still needs from the bundled payload. True when the
  // kit is ready to start; false when a screen now says why it is not, and
  // boot goes no further.
  async function prepareKit(win, cfg, payload, kitVersion) {
    // checkKit sees files and a version, not whether the steps that produce
    // them finished: the payload step writes KIT_VERSION first, so an install
    // closed during the venv step looked "installed", the engines then failed
    // to start, and Try again could never get back in (Windows, 2026-09-04).
    // The installer's own step markers are the truth -- any open step reopens
    // it, and it skips everything already done.
    // A boot tried again while the last one's packs are still being put right
    // behind the page: that work first, never two pips in one venv.
    await behindInstall;
    const kitOk = checkKit(cfg.kitDir, kitVersion).ok;
    let unfinished = false;
    // The boot install: the base steps every launch needs, plus only the
    // packs already on this kit's disk. An existing user's engine/
    // ollama-runtime keep being refreshed the way they always were; a pack
    // that was never installed is left alone here -- the page installs one on
    // demand through src/packIpc.js.
    // log: every file the steps download, or have a tool download, gets its
    // DOWNLOAD lines in shell.log (installSpec.js) -- a pack's too, since the
    // pack IPC builds its steps from this same context.
    ctx.installCtx = payload ? { kitDir: cfg.kitDir, payloadDir: payload, download, extract: extractTarGz, run, log: shellLog, abandonedKitDir } : null;
    // A pack's "installing" stamp left by a crash would read as downloading forever.
    for (const p of PACKS) rmSync(packInstallingMarker(cfg.kitDir, p.id), { force: true });
    // The same for "the packs are being put right" left by a quit in the middle.
    if (readRuntime(cfg.kitDir).parts_state) clearRuntime(cfg.kitDir, ["parts_state"]);
    const all = ctx.installCtx ? buildSteps(ctx.installCtx) : null;
    const toRun = all && bootSteps(all, cfg.kitDir);
    if (kitOk && payload) {
      const open = await openSteps(toRun);
      unfinished = open.length > 0;
      if (unfinished) shellLog(`PERSODUB_KIT resuming an unfinished install: ${open.map((s) => s.id).join(", ")}`);
    }
    if (!kitOk || unfinished) {
      if (!payload) {
        await showScreen(win, "not-installed.html", { kitDir: cfg.kitDir, missing: checkKit(cfg.kitDir, kitVersion).missing.join(",") });
        return false;
      }
      // Before the first byte: a path Windows cannot reach the bottom of would
      // otherwise fail tens of gigabytes later, deep inside a venv, as a
      // file-not-found nobody can act on.
      const tooLong = kitPathTooLong(cfg.kitDir);
      if (tooLong) {
        countUsage("install_failure", cfg.kitDir, "path-too-long");
        track("error_shown", { code: "path-too-long", where: "install" });
        // The report in English, whatever the screen says it in.
        sendReport({ kind: "install", kitDir: cfg.kitDir, code: "path-too-long", message: kitPathTooLong(cfg.kitDir, process.platform, inEnglish) });
        // No logDir: this stopped before a byte was written, so there is no
        // log to point at.
        await showScreen(win, "error.html", { title: t("Choose a shorter install location"), message: tooLong });
        return false;
      }
      // A kit folder that will not take a file: said here, before the payload
      // step stops at 0.0s on it. A broken link is cleared inside the check.
      const refused = kitFolderProblem(cfg.kitDir, shellLog);
      if (refused) {
        const said = errorText(refused.error);
        shellLog(`PERSODUB_KIT cannot write to ${refused.dir}: ${said}`, "ERROR");
        countUsage("install_failure", cfg.kitDir, "permission");
        track("error_shown", { code: "permission", where: "install" });
        sendReport({ kind: "install", kitDir: cfg.kitDir, code: "permission", message: `${refused.dir}: ${said}` });
        await showScreen(win, "error.html", {
          title: t("Can't write to the install folder"),
          where: refused.dir,
          message: t("Another program is using or blocking this folder. Close every {app} window, then press Try again."),
          note: t("If antivirus software is blocking it, add {app} to its allowed list."),
          details: said,
        });
        return false;
      }
      // The other preflight, and for the same reason: five machines reported a
      // disk-full from deep inside a step, after gigabytes had already been
      // downloaded. Only the steps still missing are counted, so a half-done
      // install asks for the remainder rather than the whole kit again.
      const stillNeeded = await bytesStillNeeded(toRun);
      // Of that, what comes over the network: the steps that read the app's
      // own copy (installSpec.js, bundled) are left out, so a first install
      // off a full bundle says no "to download" at all.
      const toDownload = await bytesStillNeeded(toRun.filter((s) => !s.bundled));
      const free = await freeSpaceAt(cfg.kitDir);
      const noRoom = notEnoughSpace(stillNeeded, free);
      if (noRoom) {
        countUsage("install_failure", cfg.kitDir, "disk-full");
        track("error_shown", { code: "disk-full", where: "install" });
        sendReport({ kind: "install", kitDir: cfg.kitDir, code: "disk-full", message: notEnoughSpace(stillNeeded, free, inEnglish) });
        await showScreen(win, "error.html", { title: t("Not enough space to install"), message: noRoom });
        return false;
      }
      // Same kit again (an update) or a first install: the screen's title.
      const mode = existsSync(join(cfg.kitDir, KIT_ENV)) ? "update" : "install";
      const firstRun = mode === "install";
      // An update does not hold the window (owner, 2026-11-30: the
      // pinned packages kept "Updating" up for 18 s on a Mac and 48 s on
      // Windows). The base steps, which the page runs on, go now: seconds,
      // off the app's own copy. The packs' steps go behind the open page; the
      // engines start after them (orchestrator.js beforePacks) and a job
      // waits for them (app/runtime.py wait_for_parts). The screen is kept
      // for the one update it is true of: a base step that may download
      // (which steps reopen is only known once the payload step has run).
      // Cleaning up goes behind too: it follows venv-engines, as it always did.
      const { front, behind, quiet } = splitInstall(toRun, firstRun);
      if (!quiet) await showScreen(win, "installing.html", {
        mode,
        // What the steps still to run add up to -- the figure the title shows,
        // called a download only when some of it is one.
        bytes: String(stillNeeded),
        download: String(toDownload),
      });
      // What this run was given, before its steps' own lines (installer.js).
      shellLog(`INSTALL START (${mode}): ${toRun.length} steps, ${(stillNeeded / 1024 ** 3).toFixed(1)} GB, ${(toDownload / 1024 ** 3).toFixed(1)} GB of it to download`);
      track("kit_install_started", { mode, gigabytes: Math.round(stillNeeded / 1024 ** 3) });
      shellLog(`Inputs: ${JSON.stringify({
        kitDir: cfg.kitDir, edition: EDITION, appVersion: app.getVersion(), kitVersion,
        platform: `${process.platform}-${process.arch}`, steps: toRun.map((s) => s.id),
      })}`);
      // runInstall already reports which step failed; without keeping it the
      // count says only "somewhere in ten steps", which is what made the first
      // four real install failures unactionable. Its title names it on screen.
      let failedStep, failedTitle;
      const from = Date.now();
      const blocked = (detail, stepId) => classifyError(detail, { install: true, step: stepId }) === "permission";
      // What a failed step leaves in the log, the count and the report,
      // whichever side of the page it ran on. What it said and its code back.
      const failed = (err) => {
        const message = errorText(err);
        // A download's fetch says only "fetch failed"; its reason (a refused
        // certificate, a full disk) is the cause it carries, so both are sorted.
        const said = [message, err?.cause?.message].filter(Boolean).join(": ");
        const code = classifyError(said, { install: true, step: failedStep });
        const place = toRun.findIndex((s) => s.id === failedStep) + 1;
        shellLog(`INSTALL FAILED at step ${place}/${toRun.length} ${failedStep} (${secondsSince(from)}s): ${code}`, "ERROR");
        // ...and under it what the tool said: its own last lines (exec.js), or the download's error.
        for (const line of detailLines(message)) shellLog(line, "ERROR");
        countUsage("install_failure", cfg.kitDir, code, failedStep);
        sendReport({ kind: "install", kitDir: cfg.kitDir, code, step: failedStep, message });
        track("kit_install_finished", { outcome: "failed", reason: code, seconds: Math.round((Date.now() - from) / 1000) });
        return [said, code];
      };
      const finished = () => {
        shellLog(`INSTALL ALL DONE (${secondsSince(from)}s)`);
        track("kit_install_finished", { outcome: "done", seconds: Math.round((Date.now() - from) / 1000) });
      };
      try {
        await runInstall(front, {
          log: shellLog,
          blocked,
          onProgress: (p) => {
            if (p.state === "error") { failedStep = p.stepId; failedTitle = p.title; }
            if (!quiet) win.webContents.send("shell:install-progress", p);
          },
        });
      } catch (err) {
        const [said, code] = failed(err);
        track("error_shown", { code, where: "install" });
        // The title says it stopped, the line under it where, and the sentence
        // why and what to press; the tool's own words fold under Details.
        const [sentence, note] = installStopText(said, failedStep);
        await showScreen(win, "error.html", {
          title: t("The install stopped"),
          ...(failedTitle ? { where: t("Where it stopped · {step}", { step: failedTitle }) } : {}),
          message: sentence,
          ...(note ? { note } : {}),
          details: said,
          // The folder shell.log is in: the kit holds no log of its install.
          logDir: join(app.getPath("userData"), "logs"),
        });
        // The queue again, now the screen is up: an install can run for an
        // hour, and a network that was not there as the launch started may be
        // by now. Not awaited -- a person who closes the screen at once loses
        // nothing, since every report is on disk before it goes (reporting.js).
        void flushReports(cfg.kitDir).catch(() => {});
        return false;
      }
      if (behind.length) {
        // Not awaited: the page opens over it. A step that fails here costs a
        // log line, a count and a report, never a screen over the open app;
        // it stays open and the next launch runs it again.
        shellLog(`INSTALL BEHIND THE PAGE: ${behind.map((s) => s.id).join(", ")}`);
        writeRuntime(cfg.kitDir, { parts_state: "updating" });
        behindInstall = runInstall(behind, {
          log: shellLog,
          blocked,
          onProgress: (p) => { if (p.state === "error") failedStep = p.stepId; },
        }).then(finished, failed).finally(() => clearRuntime(cfg.kitDir, ["parts_state"]));
      } else finished();
    }
    return true;
  }

  // The backend, then the app page in the window: straight to the page, no
  // screen between (owner, 2026-11-24). The backend is up in about a second
  // and the packs start behind the page.
  async function startApp(win, cfg) {
    try {
      const from = Date.now();
      ctx.engines = await startEngines(cfg, {
        logDir: join(app.getPath("userData"), "logs"),
        appVersion: app.getVersion(), // desktop/package.json -- the one place the version lives
        appPath: app.isPackaged ? process.execPath : "", // a development run has no app to open
        locale: systemLocale(),
        appName: PRODUCT.name, // the name its sentences call the app (app/i18n.py)
        preferredBackendPort: readRememberedPorts().backend,
        log: shellLog,
        onExit: logMemory,
        // An engine that died under the app, not stopped by it (owner, 2026-12-08).
        onDied: (engine, how) => track("engine_died", { engine, how }),
        beforePacks: behindInstall,
      });
      // The backend is up: the page can open. The packs start behind it.
      shellLog(`ENGINES READY (${secondsSince(from)}s): the page opens, the packs start behind it`);
      // A memory line now and every five minutes until quit (one timer a run,
      // however often the boot is retried): a leak shows as a figure that only grows.
      void logMemory();
      ctx.memoryTimer ??= setInterval(logMemory, 5 * 60 * 1000).unref();
      rememberPorts({ backend: ctx.engines.port });
      // An engine that did not start no longer stops the app (orchestrator.js):
      // the page tells the user through GET /api/engines. Counted and reported
      // as the whole boot's failure was, with the pack's first step saying which.
      // One that ran out of memory is counted as that: the answer is closing
      // other apps, not a broken install (issue #187).
      const engines = ctx.engines;
      void (engines.packsReady || Promise.resolve()).then(() => {
        const failedPacks = engines.failed.map((f) => f.pack);
        if (failedPacks.length) shellLog(`PACKS READY WITH FAILURES (${secondsSince(from)}s): ${failedPacks.join(", ")}`, "ERROR");
        else shellLog(`PACKS ALL READY (${secondsSince(from)}s)`);
        for (const f of engines.failed) {
          shellLog(`PERSODUB_PACK ${f.pack} did not start: ${f.message}`);
          const step = PACKS.find((p) => p.id === f.pack)?.steps[0];
          const code = f.outOfMemory ? "out-of-memory" : "engine-start";
          countUsage("install_failure", cfg.kitDir, code, step);
          sendReport({ kind: "install", kitDir: cfg.kitDir, code, step, message: f.message });
        }
        void logMemory();
      });
      ctx.bootedKitDir = cfg.kitDir;
      countUsage("app_launch", cfg.kitDir, undefined, undefined, { persoKey: hasPersoKey(cfg.kitDir) });
      await win.loadURL(ctx.engines.url);
      win.show();
      // Back (e.g. a mouse button) must not return to the install screen.
      win.webContents.navigationHistory.clear();
      shellLog(`PERSODUB_READY ${ctx.engines.url}`);
      // Reports from earlier launches that had no network -- what the flush as
      // the launch started could not send, and the failures that name a job,
      // which wait for the engines (reporting.js). Deliberately not awaited,
      // and after the page is up: the queue is never the reason a launch is slow.
      void flushReports(cfg.kitDir).catch(() => {});
    } catch (err) {
      // The kit installed fine and the app still cannot run. Such a machine fires
      // no other event -- install_failure's other codes do not apply and
      // PERSODUB_READY was never reached -- so without this it is invisible.
      countUsage("install_failure", cfg.kitDir, "engine-start");
      sendReport({ kind: "install", kitDir: cfg.kitDir, code: "engine-start", message: errorText(err) });
      track("error_shown", { code: "engine-start", where: "start" });
      // The screen's own title (PersoDub could not start), the sentence for
      // what happened, and the health check's words under Details.
      await showScreen(win, "error.html", { message: startStopText(errorText(err)), details: errorText(err),
                                            logDir: String((err && err.logDir) || "") });
    }
  }

  return async function boot(win) {
    let cfg = loadConfig();
    if (process.env.PERSODUB_FAKE === "1") cfg = { ...cfg, ...fakeOverrides() };
    const usingOverrides = cfg.sidecarCmd != null && cfg.backendCmd != null;

    if (!usingOverrides) {
      const payload = findPayloadDir(appDir);
      const kitVersion = payload ? readKitVersion(payload) : null;
      if (kitVersion == null) {
        // No bundled payload (typical dev `npm start`, or -- rarely -- a
        // payload whose KIT_VERSION is unreadable) means there's nothing to
        // compare a kit's version against: checkKit falls back to its
        // pre-versioning 4-file-only check so the dev loop still works.
        shellLog("PERSODUB_KIT no bundled payload KIT_VERSION found -- version enforcement skipped, falling back to file-presence check");
      }

      // A kit installed before the settings file was renamed still calls it
      // mac.env, which is on checkKit's required list under its new name -- so
      // this runs first, or an installed kit reads as missing and the whole
      // 30+ GB is downloaded again. Both candidate directories are tried
      // because the redirect below may still move the target.
      for (const dir of new Set([cfg.kitDir, defaultKitDir({ ignoreLegacy: true })])) {
        if (migrateKitEnv(dir)) shellLog(`PERSODUB_KIT migrated mac.env -> kit.env in ${dir}`);
      }
      cfg = abandonStaleDefaultKit(cfg, kitVersion);

      // The kit is known now, and its kit.env may name a language (Settings >
      // About) over the computer's: the install screens already speak it.
      useLanguage({ kitDir: cfg.kitDir });
      // ...and every page load after this reads it again (windowFactory.js),
      // so a language saved in Settings reaches the shell's dialogs at once.
      ctx.kitDir = cfg.kitDir;
      // Reports earlier launches left in the kit's queue, before the install
      // starts: the flush after the page is up (startApp) is never reached by
      // a computer whose install keeps failing, so its reports -- the ones
      // most worth reading -- used to wait there until they expired. Not
      // awaited: the queue is never the reason a launch is slow.
      void flushReports(cfg.kitDir).catch(() => {});
      if (!(await prepareKit(win, cfg, payload, kitVersion))) return;
      shellLog(`PERSODUB_KIT kitDir=${cfg.kitDir} version=${kitVersion ?? "unknown"}`);
    }

    // The update check starts here -- before the engines, which take up to a
    // minute to come up and which the check used to wait on before even asking.
    // On the install path it starts once the install above has succeeded, since
    // that is what this line sits after. Whatever it learns is re-sent on every
    // page load below, so the app page gets it the moment it appears.
    startUpdater(win, cfg.kitDir); // deliberately not awaited: boot never waits on the network
    await startApp(win, cfg);
  };
}
