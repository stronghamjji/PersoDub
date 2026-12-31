import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { run, cancelCurrent } from "./exec.js";

test("captures lines and resolves on success", async () => {
  const lines = [];
  await run([process.execPath, "-e", "console.log('a');console.error('b')"], { onLine: (l) => lines.push(l) });
  assert.ok(lines.includes("a") && lines.includes("b"));
});

test("terminal control codes never reach the caller", async () => {
  // `ollama pull` draws its progress bar with erase-line and cursor codes. A
  // terminal consumes them; the installer screen printed them as text, so the
  // last line of the setup screen read "2h13m[K[?25h[?2026l".
  const lines = [];
  await run(
    [process.execPath, "-e",
     "process.stdout.write('153 MB/8.1 GB 999 KB/s 2h13m\\u001b[K\\u001b[?25h\\u001b[?2026l\\n')"],
    { onLine: (l) => lines.push(l) },
  );
  assert.deepEqual(lines, ["153 MB/8.1 GB 999 KB/s 2h13m"]);
});

test("a carriage-return progress redraw is one line per update", async () => {
  // Ollama rewrites the same line with \r. Splitting on \n alone glued every
  // update into one ever-growing line.
  const lines = [];
  await run(
    [process.execPath, "-e", "process.stdout.write('pulling: 1%\\rpulling: 2%\\rpulling: 3%\\n')"],
    { onLine: (l) => lines.push(l) },
  );
  assert.deepEqual(lines, ["pulling: 1%", "pulling: 2%", "pulling: 3%"]);
});

test("rejects with code and recent output on failure", async () => {
  await assert.rejects(
    run([process.execPath, "-e", "console.log('boom');process.exit(3)"], {}),
    (err) => err.message.includes("exit 3") && err.message.includes("boom"),
  );
});

test("cancelCurrent kills the process run() is driving, and run() rejects", async () => {
  // The page's Cancel on a pack install: the installer is mid-step, and the
  // only way to stop it is to kill the step's process.
  const p = run([process.execPath, "-e", "setTimeout(() => {}, 10000)"]);
  await new Promise((r) => setTimeout(r, 200));
  cancelCurrent();
  await assert.rejects(p);
});

test("a program the system refuses to start is named in the failure", async () => {
  // Node says only "spawn UNKNOWN" for a refusal it has no name for, with no
  // program in it: two Windows machines failed every install at venv-app and
  // nothing in their reports said which program had been refused (2026-11-09).
  // A path through a plain file is refused the same
  // way on every system: "spawn ENOTDIR" on a Mac, and on Windows node puts
  // the program in the message itself ("spawn <path> ENOENT", seen on the
  // Windows test PC 2026-11-13). Either way the failure carries the program.
  const refused = join(fileURLToPath(import.meta.url), "python");
  await assert.rejects(run([refused, "-V"]), (err) => /^spawn .*\w+$/.test(err.message) && err.path === refused);
});
