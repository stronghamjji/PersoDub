import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, openSync, fstatSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";
import { parseEnvFile, KIT_ENV } from "./kitEnv.js";
import { getFreePort, getPreferredPort } from "./freePort.js";
import { waitForHealth } from "./health.js";
import { IS_WIN, venvBin, exeName, PATH_SEP } from "./platform.js";
import { readRuntime, writeRuntime, clearRuntime } from "./runtimeFile.js";
import { PACKS, packInstalled } from "./installSpec.js";
import { maskTail } from "./report.js";
import { errorText } from "./errorText.js";
import { BANNER, detailLines, secondsSince } from "./logLine.js";
import { EDITION } from "./edition.js";

const PIDS_FILE = "pids.json";

// Force-kill a spawned engine and its descendants. POSIX kills the process
// group (the child is a group leader via detached); Windows has no process
// groups, so taskkill /T walks the process tree by PID.
function forceKillTree(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return;
  if (IS_WIN) {
    // windowsHide: taskkill is a console program launched from a GUI process,
    // so without it every kill flashed a console window on screen -- three per
    // launch (stale engines) and three more per quit.
    try { spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch { /* gone */ }
    return;
  }
  try { process.kill(-pid, "SIGKILL"); } catch { /* group gone */ }
  try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
}

// kit.env's PERSODUB_BIN_DIR (kit/bin: ffmpeg, ffprobe) must be visible to the
// backend's subprocesses; GUI apps start with a minimal PATH.
export function applyBinDir(env) {
  if (!env.PERSODUB_BIN_DIR) return env;
  // Windows env names are case-insensitive and the real key is usually "Path",
  // so prepend to whatever spelling already exists rather than a stray "PATH".
  const key = IS_WIN ? (Object.keys(env).find((k) => k.toLowerCase() === "path") || "Path") : "PATH";
  env[key] = `${env.PERSODUB_BIN_DIR}${PATH_SEP}${env[key] || ""}`;
  return env;
}

export async function killStalePids(logDir) {
  const path = join(logDir, PIDS_FILE);
  if (!existsSync(path)) return;
  let pids = [];
  try { pids = JSON.parse(readFileSync(path, "utf8")); } catch { /* corrupt file: just remove */ }
  for (const pid of pids) {
    // A failed spawn records pid null, and kill(-null) === kill(-0) SIGKILLs
    // OUR OWN process group -- the app would kill itself on every launch.
    forceKillTree(pid);
  }
  rmSync(path, { force: true });
}

function substitute(argv, port) {
  return argv.map((a) => a.replaceAll("{port}", String(port)));
}

// name is the process's name in shell.log ("backend" or the pack's id).
function launch(argv, { cwd, env, logPath, name, log, onExit, onDied = () => {} }) {
  const fd = openSync(logPath, "a");
  // POSIX detaches so the engine leads a process group stopChild can signal.
  // Windows must NOT detach: DETACHED_PROCESS strips the console entirely and
  // makes Windows ignore windowsHide, so every console child an engine spawns
  // (ollama's gpu probes, ffmpeg) opened its own visible window. windowsHide
  // alone gives the engine a hidden console the whole tree inherits, and
  // taskkill /T reaps by PID without needing a process group anyway.
  const child = spawn(argv[0], argv.slice(1), { cwd, env, detached: !IS_WIN, windowsHide: true, stdio: ["ignore", fd, fd] });
  // Where this launch's lines begin in a log earlier launches also wrote: a
  // start that fails is told with its own last lines (engineTail).
  child.logPath = logPath;
  child.logFrom = fstatSync(fd).size;
  // A program that is not there never runs, and never exits either: without
  // this it counted as alive, and the unhandled event took the shell down.
  child.on("error", (err) => { child.launchError = err; });
  child.name = name;
  // Every end goes in shell.log, a memory line after it (bootFlow.js): an
  // engine the system killed mid-session left no trace there. 75 is the voice
  // engine asking to be started again (watchRestart below).
  // One the app did not stop and that did not ask to restart died under it (the system's memory killer, an
  // antivirus, a crash): an ERROR line, and onDied, so the shell can record it (owner, 2026-12-08).
  child.once("exit", () => {
    const meant = child.stopping || child.exitCode === RESTART_EXIT_CODE;
    log(`${name} EXITED (${howItEnded(child)})${child.exitCode === RESTART_EXIT_CODE ? ", restarting" : ""}`, meant ? undefined : "ERROR");
    if (!meant) onDied(name, diedWord(child));
    onExit();
  });
  return child;
}

// This launch's last lines of an engine's log, masked the way a failure
// report is (report.js): the user's home folder and keys never go further.
// Read at boot only, before any dub ran, so no line of dialogue is in it.
function engineTail(child, kitDir, maxLines = 8) {
  try {
    const text = readFileSync(child.logPath).subarray(child.logFrom).toString("utf8");
    return maskTail(text, { home: homedir(), kit: kitDir, maxLines });
  } catch {
    return "";
  }
}

function howItEnded(child) {
  if (child.launchError) return `could not run: ${child.launchError.code || child.launchError.message}`;
  if (child.signalCode) return `killed by ${child.signalCode}`;
  return `exit code ${child.exitCode}`;
}

/** How an engine died, as one word for the records: "could_not_run", the signal ("sigkill") or "exit_<code>". */
export function diedWord(child) {
  if (child.launchError) return "could_not_run";
  if (child.signalCode) return String(child.signalCode).toLowerCase();
  return `exit_${child.exitCode}`;
}

function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.stopping = true;
  if (IS_WIN) { forceKillTree(child.pid); return; }
  try { process.kill(-child.pid, "SIGTERM"); } catch { /* group gone */ }
  const killTimer = setTimeout(() => forceKillTree(child.pid), 3000);
  killTimer.unref();
}

// The engines' launch lines. Exported so the path each boots from is testable
// without spawning anything: the sidecar must run from the engines venv (the
// voice packages merged into it in 0.5.1), never the retired qwen_venv.
//
// uvicorn runs as a module of the venv's own interpreter, never as the venv's
// bin/uvicorn (Scripts\uvicorn.exe) shim: a shim's first line -- the .exe's
// embedded path on Windows -- names the interpreter of the computer where the
// venv was made, in its folder. The app venv comes unpacked from the
// installer's archive (installSpec.js), made on the build machine: its shim
// started the backend only there, and "bad interpreter" everywhere else
// (found in review, 2026-11-08). A kit moved to another folder would stop the
// same way.
export function sidecarArgv(kitDir, port) {
  return [venvBin(join(kitDir, "engines_venv"), "python"), "-m", "uvicorn",
          "server:app", "--host", "127.0.0.1", "--port", String(port)];
}
export function backendArgv(kitDir, port) {
  return [venvBin(join(kitDir, "app_venv"), "python"), "-m", "uvicorn",
          "app.main:app", "--host", "127.0.0.1", "--port", String(port)];
}

// The second voice engine's launch line: its own venv (its transformers pin
// and qwen-tts's cannot share one) and its own app in the same sidecar folder.
export function omnivoiceArgv(kitDir, port) {
  return [venvBin(join(kitDir, "omnivoice_venv"), "uvicorn"),
          "omnivoice_server:app", "--host", "127.0.0.1", "--port", String(port)];
}

// The address a pack announces in runtime.json, if it has one. A pack that is
// only files (subtitle-eraser: a source tree and a venv the backend runs on
// demand) has none -- and must not withdraw another pack's address when it is
// installed or removed.
export const PACK_RUNTIME_KEY = { engine: "tts_url", "ollama-runtime": "ollama_url", omnivoice: "omnivoice_url" };
// ...and its process id beside the address, written and withdrawn with it, so
// the backend can measure that process's memory (app/runtime.py).
export const PACK_PID_KEY = { engine: "tts_pid", "ollama-runtime": "ollama_pid", omnivoice: "omnivoice_pid" };

// One pack's process: started at boot for every pack already on disk, and
// again by the install-pack IPC the moment a pack finishes downloading -- the
// same function both times, so a pack installed mid-session behaves exactly
// like one that was there at launch. Each process announces where it listens
// through <kit>/runtime.json (runtimeFile.js), which the backend reads at use
// time (app/runtime.py) -- never through the backend's environment, which is
// fixed at its launch. Returns the children it started (for stopPack).
// Whether a pack's process is still up. A process the system killed (out of
// memory, a crash) ends with a signal, not an exit code: exitCode stays null
// and signalCode says which. Counting only exitCode read a killed voice
// engine as alive, so Start dubbing "restarted" it without starting anything
// and the dub stayed refused (2026-09-29).
export const RESTART_EXIT_CODE = 75;

export function packAlive(children) {
  return (children || []).some((c) => c && c.exitCode == null && c.signalCode == null && !c.killed && !c.launchError);
}

// What the page is told about a pack that is not up yet, next to its address
// in runtime.json: "starting" while it comes up, "failed" when it did not,
// gone once it answers. The backend words it (app/runtime.py, GET /api/engines)
// and its preflight refuses a local dub that needs it with that sentence.
export const PACK_STATE_KEY = { engine: "tts_state", "ollama-runtime": "ollama_state", omnivoice: "omnivoice_state" };
// ...and beside "failed", why, when the engine's last lines say: "memory"
// when the computer ran out of it, "" otherwise. The voice engine then says
// so (app/engines_status.py) instead of "PersoDub could not start it".
export const PACK_FAILURE_KEY = { engine: "tts_failure", "ollama-runtime": "ollama_failure", omnivoice: "omnivoice_failure" };
// What an engine that ran out of memory leaves as its last words: Windows'
// "paging file is too small" (os error 1455, the only part that is not in the
// computer's own language -- issue #187's log is mojibake around it), Python's
// MemoryError, torch's DefaultCPUAllocator "not enough memory".
export const OUT_OF_MEMORY = /os error 1455|paging file|out of memory|not enough memory|MemoryError|DefaultCPUAllocator/i;

// log and onExit as startEngines takes them. place is the pack's number in
// shell.log's "[Engine i/N]" at boot; a pack started on its own later (after
// its install, or a restart) is logged by its name alone, since a number
// would repeat the boot's.
export async function startPackProcesses(cfg, packId, { logDir, env, children, record, healthTimeoutMs,
                                                        log = () => {}, onExit = () => {}, onDied, place = "" }) {
  const tag = place ? `[Engine ${place}] ${packId}` : packId;
  if (packId === "ollama-runtime") {
    // Local translation runs through an Ollama server owned by this app:
    // kit-contained binary and models dir, free port (never fights a user's
    // own Ollama on 11434), killed with the other engines.
    const ollamaBin = join(cfg.kitDir, "ollama", exeName("ollama"));
    if (!existsSync(ollamaBin)) return [];
    const port = await getFreePort();
    writeRuntime(cfg.kitDir, { ollama_state: "starting" });
    const child = launch([ollamaBin, "serve"], {
      cwd: cfg.kitDir,
      env: { ...env, OLLAMA_HOST: `127.0.0.1:${port}`, OLLAMA_MODELS: join(cfg.kitDir, "models", "ollama") },
      logPath: join(logDir, "ollama.log"), name: packId, log, onExit, onDied,
    });
    children.push(child);
    record();
    // Announced only once it answers: right after an on-demand install the
    // page pulls a model within the second, and a server still binding its
    // port turned that first pull into a refused connection.
    await announceWhenUp(port, `http://127.0.0.1:${port}/api/tags`, (b) => Array.isArray(b.models),
                         () => writeRuntime(cfg.kitDir, { ollama_url: `http://127.0.0.1:${port}`, ollama_pid: child.pid }));
    return [child];
  }
  if (packId === "engine") {
    // Dev and tests: the fake sidecar (cfg.sidecarCmd) stands in for the
    // engine pack, and goes through everything below the same way.
    const fake = cfg.sidecarCmd != null;
    const port = fake && cfg.sidecarPort !== 0 ? cfg.sidecarPort : await getFreePort();
    writeRuntime(cfg.kitDir, { tts_state: "starting" });
    const child = launch(fake ? substitute(cfg.sidecarCmd, port) : sidecarArgv(cfg.kitDir, port), {
      cwd: fake ? process.cwd() : join(cfg.kitDir, "sidecar"), env, logPath: join(logDir, "sidecar.log"),
      name: packId, log, onExit, onDied,
    });
    children.push(child);
    record();
    // Status ok is enough: the voice model may not be downloaded yet (it is
    // optional, fetched through the in-app catalog), and the sidecar
    // lazy-loads it when the weights appear (vendor/sidecar/server.py) --
    // /synthesize answers 503 until then. Waiting on model_loaded here made
    // every model-less boot a 2-minute timeout and an error screen. A model
    // that IS on disk loads after the port opens, and "loading" is progress.
    await announceWhenUp(port, `http://127.0.0.1:${port}/health`, (b) => b.status === "ok",
                         () => writeRuntime(cfg.kitDir, { tts_url: `http://127.0.0.1:${port}`, tts_pid: child.pid }),
                         (b) => b.status === "loading");
    return [child];
  }
  if (packId === "omnivoice") {
    // The engine pack's shape, with no fake: dev and tests that stand a fake
    // sidecar in for the engine pack simply have no OmniVoice.
    const port = await getFreePort();
    writeRuntime(cfg.kitDir, { omnivoice_state: "starting" });
    const child = launch(omnivoiceArgv(cfg.kitDir, port), {
      cwd: join(cfg.kitDir, "sidecar"), env, logPath: join(logDir, "omnivoice.log"), name: packId, log, onExit, onDied,
    });
    children.push(child);
    record();
    // Status ok without the model, as the engine pack: the model comes
    // through the in-app catalog, and "loading" is progress.
    await announceWhenUp(port, `http://127.0.0.1:${port}/health`, (b) => b.status === "ok",
                         () => writeRuntime(cfg.kitDir, { omnivoice_url: `http://127.0.0.1:${port}`, omnivoice_pid: child.pid }),
                         (b) => b.status === "loading");
    return [child];
  }
  return [];

  // Waits for the process just launched to answer, then announces it. A
  // process that never answers is stopped and forgotten before the error goes
  // up, so a retry does not leave a second copy running. One that exits
  // stops the wait at once: waiting two minutes on a dead engine told nobody
  // anything. Either way the pack is marked failed for the page, and the
  // error carries the engine's own last lines for the log and the report.
  async function announceWhenUp(port, url, predicate, announce, busy) {
    const child = children[children.length - 1];
    const from = Date.now();
    log(BANNER);
    log(`${tag} START (port ${port})`);
    try {
      await waitForHealth(url, {
        timeoutMs: healthTimeoutMs ?? cfg.sidecarHealthTimeoutMs, predicate, busy,
        maxMs: cfg.engineLoadTimeoutMs, alive: () => packAlive([child]),
      });
    } catch (err) {
      if (err.exited) err.message = `${packId} stopped while starting (${howItEnded(child)})`;
      stopChild(child);
      children.pop();
      record();
      const tail = engineTail(child, cfg.kitDir);
      err.outOfMemory = OUT_OF_MEMORY.test(tail);
      writeRuntime(cfg.kitDir, { [PACK_STATE_KEY[packId]]: "failed",
                                 [PACK_FAILURE_KEY[packId]]: err.outOfMemory ? "memory" : "" });
      if (tail) err.message += `\nLast lines of ${basename(child.logPath)}:\n${tail}`;
      log(`${tag} FAILED (${secondsSince(from)}s): ${err.message.split("\n")[0]}`, "ERROR");
      // ...and under it the engine's own last lines, the ones appended above.
      for (const line of detailLines(err.message.split("\n").slice(1).join("\n"))) log(line, "ERROR");
      throw err;
    }
    announce();
    clearRuntime(cfg.kitDir, [PACK_STATE_KEY[packId], PACK_FAILURE_KEY[packId]]);
    log(`${tag} READY (${secondsSince(from)}s)`);
  }
}

// log(line, level) gets shell.log's engine lines, the level left out for INFO
// and "ERROR" for a failure; onExit() runs after any of the processes ends.
export async function startEngines(cfg, { logDir, appVersion, appPath, locale, appName, preferredBackendPort,
                                          log = () => {}, onExit = () => {}, onDied,
                                          beforePacks = Promise.resolve() }) {
  mkdirSync(logDir, { recursive: true });
  await killStalePids(logDir);

  const overrideMode = cfg.sidecarCmd != null && cfg.backendCmd != null;
  let env = process.env;
  let backendCwd = cfg.backendCwd ?? process.cwd();
  if (!overrideMode) {
    const kitEnv = parseEnvFile(readFileSync(join(cfg.kitDir, KIT_ENV), "utf8"));
    env = applyBinDir({ ...process.env, ...kitEnv });
    backendCwd = kitEnv.PERSODUB_APP_REPO_DIR;
  }
  // Tells the backend it is the desktop app rather than a plain server run, and which
  // version it is -- the two facts it reports to Perso (see app/perso_client.py). Set here,
  // after the kit env, so a stale kit.env can never override what this build actually is.
  // The computer's language goes the same way: what a language setting of "auto" means to
  // the backend (app/i18n.py), a fact of this computer and not a setting. And the
  // log folder: the backend's persodub.log and job-<id>.log go beside shell.log and the
  // engines' console logs, so everything a support request needs is in one folder.
  // PERSODUB_APP_PATH: the installed app, which Claude's tool server opens when it is closed (app/mcp_server.py).
  env = { ...env, PERSODUB_CLIENT: "desktop", PERSODUB_APP_VERSION: appVersion ?? "", PERSODUB_APP_PATH: appPath ?? "",
          PERSODUB_LOCALE: locale ?? "en", PERSODUB_APP_NAME: appName ?? "PersoDub", PERSODUB_LOG_DIR: logDir };

  const children = [];
  const packChildren = new Map();   // pack id -> the processes it owns
  const pids = () => children.map((c) => c.pid);
  let stopped = false;   // a quit while the packs still start behind the page: start no more
  const stopAll = () => { stopped = true; children.forEach(stopChild); };
  // Every launch is recorded the moment it starts: one that starts after a quit
  // is stopped right there, or it outlives the app.
  const record = () => {
    if (stopped) children.forEach(stopChild);
    writeFileSync(join(logDir, PIDS_FILE), JSON.stringify(pids()));
  };
  const packOpts = { logDir, env, children, record, log, onExit, onDied };

  const failed = [];   // {pack, message, outOfMemory}: packs that did not start, for bootFlow.js to log and report

  // Every pack already on this kit's disk starts now; a pack installed
  // later in the session starts through startPack below, the same way.
  // A kit with no engine pack simply has no sidecar yet: the backend
  // answers that the voice engine is not installed, and its preflight
  // asks for the pack before a local dub. Dev and tests start the fake
  // sidecar in the engine pack's place.
  const bootPacks = overrideMode ? ["engine"] : PACKS.filter((p) => packInstalled(cfg.kitDir, p.id)).map((p) => p.id);
  // shell.log numbers the engines: each pack with a process of its own (the
  // eraser has none, and no line), then the backend, last.
  const enginePacks = bootPacks.filter((id) => PACK_RUNTIME_KEY[id]);
  const total = enginePacks.length + 1;
  const backendTag = `[Engine ${total}/${total}] backend`;
  log(`ENGINES START: kit=${cfg.kitDir} edition=${EDITION} locale=${locale} version=${appVersion} packs=${enginePacks.join(",") || "none"}`);
  let backendFrom = Date.now();   // reset at the backend's launch: its READY and FAILED count from there

  try {
    // Addresses (and states) from the last launch must not outlive it: a
    // pack that was removed since would otherwise still be announced.
    clearRuntime(cfg.kitDir, ["ollama_url", "tts_url", "omnivoice_url", "backend_url", "app_updating_at", ...Object.values(PACK_PID_KEY), ...Object.values(PACK_STATE_KEY),
                              ...Object.values(PACK_FAILURE_KEY)]);
    // The page opens on the backend alone and the packs start behind it (owner,
    // 2026-11-24: no "Getting ready" screen while the voice engine loads), so
    // each is marked starting now, before the page can ask about it.
    for (const id of bootPacks) if (PACK_STATE_KEY[id]) writeRuntime(cfg.kitDir, { [PACK_STATE_KEY[id]]: "starting" });

    // Last launch's port when free (bootFlow.js remembers it), so the page keeps
    // the same origin -- and its localStorage -- from one launch to the next.
    const backendPort = await getPreferredPort(preferredBackendPort);
    const backendLine = overrideMode
      ? substitute(cfg.backendCmd, backendPort)
      : backendArgv(cfg.kitDir, backendPort);
    children.push(launch(backendLine, { cwd: backendCwd, env, logPath: join(logDir, "backend.log"), name: "backend", log, onExit, onDied }));
    record();
    backendFrom = Date.now();
    log(BANNER);
    log(`${backendTag} START (port ${backendPort})`);
    await waitForHealth(`http://127.0.0.1:${backendPort}/health`, {
      timeoutMs: cfg.backendHealthTimeoutMs,
    });
    log(`${backendTag} READY (${secondsSince(backendFrom)}s)`);
    // A tool server started outside the app (a user's own Claude) finds the backend here.
    // Only Claude's tool server needs it, so a failed write must not fail the start.
    try {
      writeRuntime(cfg.kitDir, { backend_url: `http://127.0.0.1:${backendPort}` });
    } catch (e) {
      log(`${backendTag} backend_url could not be written (${e?.code || "error"}); a tool server outside the app will not find the app`);
    }

    // The install-pack IPC (packIpc.js) starts a pack's process the moment its
    // files are down; remove-pack stops it and withdraws its address.
    const startPack = async (id) => {
      if (overrideMode) return;
      await packsReady;   // the boot's own start of this pack comes first, never a second copy
      // Started already and still announced: nothing to do. A pack whose
      // start failed earlier left no address behind, so it is tried again.
      const key = PACK_RUNTIME_KEY[id];
      if (packAlive(packChildren.get(id)) && (!key || readRuntime(cfg.kitDir)[key])) return;
      // Not running (never started, or it died after announcing itself): its
      // stale address goes first, so nothing reads it while the new one comes up.
      await startAgain(id);
    };
    const startAgain = async (id) => {
      for (const c of packChildren.get(id) || []) {
        const i = children.indexOf(c);
        if (i >= 0) children.splice(i, 1);
      }
      packChildren.delete(id);
      if (PACK_RUNTIME_KEY[id]) clearRuntime(cfg.kitDir, [PACK_RUNTIME_KEY[id], PACK_PID_KEY[id], PACK_STATE_KEY[id]]);
      // A pack started right after its install imports torch cold, on a disk
      // that just wrote gigabytes: the boot's two minutes were not enough on
      // Windows (2026-09-07), and a start that gives up leaves the dub refused.
      packChildren.set(id, await startPackProcesses(cfg, id, { ...packOpts, healthTimeoutMs: 5 * 60 * 1000 }));
      watchRestart(id);
    };
    // The voice engine asks to be started again by exiting with
    // RESTART_EXIT_CODE (vendor/sidecar/server.py POST /restart): the one way
    // it can give back the memory it leaks, about 8-12 GB per 50 lines
    // (2026-10-07). Any other end is left alone, as before: Start dubbing
    // restarts a dead engine when it needs it. A start that fails leaves the
    // pack marked failed in runtime.json, which the page already reads.
    const watchRestart = (id) => {
      for (const c of packChildren.get(id) || []) {
        c.once("exit", (code) => { if (code === RESTART_EXIT_CODE) startAgain(id).catch(() => {}); });
      }
    };
    const stopPack = (id) => {
      for (const c of packChildren.get(id) || []) {
        stopChild(c);
        const i = children.indexOf(c);
        if (i >= 0) children.splice(i, 1);
      }
      packChildren.delete(id);
      record();
      if (PACK_RUNTIME_KEY[id]) clearRuntime(cfg.kitDir, [PACK_RUNTIME_KEY[id], PACK_PID_KEY[id], PACK_STATE_KEY[id]]);
    };

    // The packs, one after another, behind the open page. A local dub that
    // reaches its voices before the voice engine is up waits for it there
    // (app/engines_status.py wait_for_voice_engine).
    const packsReady = (async () => {
      // An update's pack steps run behind the page (bootFlow.js): no engine
      // starts out of a venv pip is still writing. They stay "starting".
      await beforePacks;
      for (const id of bootPacks) {
        if (stopped) break;
        try {
          packChildren.set(id, await startPackProcesses(cfg, id, { ...packOpts, place: `${enginePacks.indexOf(id) + 1}/${total}` }));
        } catch (err) {
          if (stopped) break;   // stopped by the quit, not a failed start: nothing to report
          // One engine that will not start costs only the work that needs it:
          // Perso dubs, erasing, exporting and finished projects need neither.
          // The page learns it through runtime.json and the retry is the
          // install-pack IPC, which starts it again.
          failed.push({ pack: id, message: errorText(err), outOfMemory: !!err.outOfMemory });
        }
      }
      for (const id of packChildren.keys()) watchRestart(id);
    })();

    // The live processes, for bootFlow.js's memory line: the backend, then the
    // packs in PACKS order, so one line reads against the next.
    const order = ["backend", ...PACKS.map((p) => p.id)];
    const processes = () => children.filter((c) => c.pid && packAlive([c]))
      .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
      .map((c) => ({ name: c.name, pid: c.pid }));

    return { url: `http://127.0.0.1:${backendPort}`, port: backendPort, get pids() { return pids(); }, stopAll,
             startPack, stopPack, failed, processes, packsReady };
  } catch (err) {
    log(`${backendTag} FAILED (${secondsSince(backendFrom)}s): ${errorText(err).split("\n")[0]}`, "ERROR");
    stopAll();
    err.logDir = logDir;
    throw err;
  }
}
