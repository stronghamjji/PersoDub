import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { watchCrashes } from "./crashWatch.js";

function setup() {
  const app = new EventEmitter(), proc = new EventEmitter(), w = new EventEmitter();
  const lines = [], steps = [];
  const watch = watchCrashes({ app, proc, shellLog: (l, level) => lines.push([level, l]), track: (n, p) => steps.push([n, p]) });
  watch.watchWindow(w);
  return { app, proc, w, lines, steps };
}

test("a crash of the main process, the page, the GPU or a helper is a log line and an app_crashed step", () => {
  const s = setup();
  s.proc.emit("uncaughtExceptionMonitor", new TypeError("x is not a function"));
  s.proc.emit("unhandledRejection", new Error("fetch failed"));
  s.app.emit("render-process-gone", {}, {}, { reason: "oom", exitCode: -536870904 });
  s.app.emit("child-process-gone", {}, { type: "GPU", reason: "crashed", exitCode: 5 });
  s.app.emit("child-process-gone", {}, { type: "Utility", reason: "killed", exitCode: 9, name: "Network Service" });
  s.w.emit("unresponsive");
  s.w.emit("responsive");
  assert.deepEqual(s.steps, [
    ["app_crashed", { where: "main", reason: "exception" }],
    ["app_crashed", { where: "main", reason: "rejection" }],
    ["app_crashed", { where: "page", reason: "oom" }],
    ["app_crashed", { where: "gpu", reason: "crashed" }],
    ["app_crashed", { where: "utility", reason: "killed" }],
    ["app_crashed", { where: "window", reason: "unresponsive" }],
  ]);
  assert.match(s.lines[0][1], /^CRASH main: exception \(.*x is not a function/);
  assert.equal(s.lines[0][0], "ERROR");
  assert.match(s.lines[4][1], /exit 9, Network Service/);
  assert.deepEqual(s.lines.at(-1), [undefined, "WINDOW responsive again"]);
});

test("a page or a process that ended on purpose is not a crash", () => {
  const s = setup();
  s.app.emit("render-process-gone", {}, {}, { reason: "clean-exit", exitCode: 0 });
  s.app.emit("child-process-gone", {}, { type: "Utility", reason: "clean-exit", exitCode: 0 });
  assert.deepEqual([s.steps, s.lines], [[], []]);
});
