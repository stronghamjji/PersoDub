import { errorText } from "./errorText.js";

// What leaves a trace when part of the app dies or hangs (owner, 2026-12-08): before, a crash of the main process,
// the page, the GPU or a helper process wrote nothing, and a failed dubbing after it read only "interrupted". Each
// one is a shell.log line and an app_crashed step (relay/events-logic.js STEPS); nothing here changes what the app
// does next. The main process's own errors are watched with uncaughtExceptionMonitor, which leaves Electron's
// handling as it was.

const slug = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 32);

/** Wires the watchers; watchWindow adds the window's once it exists. */
export function watchCrashes({ app, proc = process, shellLog, track }) {
  const crashed = (where, reason, detail) => {
    shellLog(`CRASH ${where}: ${reason}${detail ? ` (${detail})` : ""}`, "ERROR");
    track("app_crashed", { where, reason: slug(reason) || "unknown" });
  };
  proc.on("uncaughtExceptionMonitor", (err) => crashed("main", "exception", errorText(err)));
  proc.on("unhandledRejection", (err) => crashed("main", "rejection", errorText(err)));
  // "clean-exit" is a page or a process that ended on purpose, not a crash.
  app.on("render-process-gone", (_e, _wc, d) => { if (d.reason !== "clean-exit") crashed("page", d.reason, `exit ${d.exitCode}`); });
  app.on("child-process-gone", (_e, d) => {
    if (d.reason !== "clean-exit") crashed(slug(d.type) || "child", d.reason, `exit ${d.exitCode}${d.name ? `, ${d.name}` : ""}`);
  });
  return {
    /** The window's own hang and recovery: a line each, and a step for the hang. */
    watchWindow(w) {
      w.on("unresponsive", () => crashed("window", "unresponsive"));
      w.on("responsive", () => shellLog("WINDOW responsive again"));
    },
  };
}
