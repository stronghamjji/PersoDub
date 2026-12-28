import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { getFreePort } from "./freePort.js";
import { resolveAnalyticsMode, shouldReport, buildPayload, dubFacts, report, ACCESS_REFUSED } from "./analytics.js";
import { ansiCodePage } from "./windowsText.js";

// A server that records what it was posted. Real HTTP, no mocks -- the point of
// these tests is that a request actually leaves (or actually does not).
function collector(port) {
  const seen = [];
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method, body: JSON.parse(body || "{}") });
      res.writeHead(204).end();
    });
  });
  return new Promise((resolve) =>
    srv.listen(port, "127.0.0.1", () => resolve({ srv, seen })),
  );
}

// ---- resolveAnalyticsMode: the off switches must actually be off ----

test("a from-source run never reports", () => {
  assert.equal(resolveAnalyticsMode({ isPackaged: false, env: {} }), "off");
});

test("PERSODUB_NO_ANALYTICS=1 turns reporting off", () => {
  const mode = resolveAnalyticsMode({ isPackaged: true, env: { PERSODUB_NO_ANALYTICS: "1" } });
  assert.equal(mode, "off");
});

test("the settings switch turns reporting off", () => {
  assert.equal(resolveAnalyticsMode({ isPackaged: true, env: {}, settingOff: true }), "off");
});

test("PERSODUB_ANALYTICS_DEBUG=1 prints instead of sending", () => {
  const mode = resolveAnalyticsMode({ isPackaged: true, env: { PERSODUB_ANALYTICS_DEBUG: "1" } });
  assert.equal(mode, "debug");
});

test("an off switch beats debug mode", () => {
  const env = { PERSODUB_ANALYTICS_DEBUG: "1", PERSODUB_NO_ANALYTICS: "1" };
  assert.equal(resolveAnalyticsMode({ isPackaged: true, env }), "off");
});

test("a packaged run with nothing set reports", () => {
  assert.equal(resolveAnalyticsMode({ isPackaged: true, env: {} }), "on");
});

// ---- shouldReport: launches are daily, dubs are every time ----

test("a second launch on the same day is not reported", () => {
  assert.equal(shouldReport({ event: "app_launch", lastDay: "2026-08-19", today: "2026-08-19" }), false);
});

test("a launch on a new day is reported", () => {
  assert.equal(shouldReport({ event: "app_launch", lastDay: "2026-08-19", today: "2026-08-20" }), true);
});

test("the first launch ever is reported", () => {
  assert.equal(shouldReport({ event: "app_launch", lastDay: null, today: "2026-08-19" }), true);
});

test("every dub is reported, however many land on one day", () => {
  const same = { lastDay: "2026-08-19", today: "2026-08-19" };
  assert.equal(shouldReport({ event: "dub_success", ...same }), true);
  assert.equal(shouldReport({ event: "dub_failure", ...same }), true);
  assert.equal(shouldReport({ event: "install_failure", ...same }), true);
});

// ---- buildPayload: nothing but the agreed fields may leave ----

// The day's launch says what the computer is (owner, 2026-11-23): eight facts, each only in its own shape.
test("a launch carries the computer's specs, and no other count does", () => {
  const base = { os: "windows", version: "1.2.0", device: "a".repeat(32), edition: "opensource" };
  const specs = { cpu: "Intel(R) Core(TM) i9-13900K", cores: 32, ram_gb: 64, disk_gb: 380, arch: "x64", platform: "win-gpu",
                  gpu_name: "NVIDIA GeForce RTX 3080", gpu_vram_gb: 10 };
  const sent = buildPayload({ ...base, event: "app_launch", specs });
  for (const [field, value] of Object.entries(specs)) assert.equal(sent[field], value, field);
  // What could not be read, or is not in its shape, is left out rather than sent empty or as it came.
  const bad = buildPayload({ ...base, event: "app_launch",
                             specs: { cpu: "", cores: NaN, ram_gb: null, disk_gb: -1, arch: "/Users/someone", platform: "linux", gpu_name: "x".repeat(101), gpu_vram_gb: 1.5, home: "/Users/someone" } });
  assert.deepEqual(Object.keys(bad).sort(), ["device", "edition", "event", "os", "version"]);
  assert.equal("cpu" in buildPayload({ ...base, event: "dub_success", specs }), false, "not on a dub");
  assert.equal("cpu" in buildPayload({ ...base, event: "app_launch", edition: "other", specs }), false, "this build only");
});

test("a count names the build it came from, and nothing else in that field", () => {
  const base = { event: "app_launch", os: "mac", version: "1.0.1", device: "a".repeat(32) };
  assert.equal(buildPayload({ ...base, edition: "opensource" }).edition, "opensource");
  assert.equal("edition" in buildPayload({ ...base, edition: "/Users/someone" }), false);
  assert.equal("edition" in buildPayload(base), false);
});

test("an unlisted error code leaves as unknown", () => {
  const p = buildPayload({
    event: "dub_failure", os: "mac", version: "0.3.2", device: "a".repeat(32),
    errorCode: "/Users/someone/private video.mp4",
  });
  assert.equal(p.error_code, "unknown");
});

test("a listed error code leaves as itself", () => {
  const p = buildPayload({
    event: "install_failure", os: "windows", version: "0.3.2", device: "a".repeat(32),
    errorCode: "path-too-long",
  });
  assert.equal(p.error_code, "path-too-long");
});

test("an install step that merely exited nonzero is not called an engine crash", () => {
  // "engine-crash" means a running engine died, which is a dub-time event. A
  // pip install or an hf download that exits 1 is not that -- and calling it
  // that is what made the first four real install failures unreadable.
  assert.equal(classifyError("Command failed: pip install ... exit 1", { install: true }), "step-failed");
});

test("a dub-time engine death keeps the name it was made for", () => {
  assert.equal(classifyError("worker exit 1"), "engine-crash");
  assert.equal(classifyError("No subtitle file to lay on. Extract subtitles first, or name an .srt file."), "no-subtitle-file");
  assert.equal(classifyError("자막 파일을 찾지 못했어요."), "no-subtitle-file");
  assert.equal(classifyError("입힐 자막 파일이 없어요. 먼저 자막을 추출하거나 .srt 파일을 알려 주세요."), "no-subtitle-file");
  // A video longer than the Perso plan allows (F4008): its own word.
  assert.equal(classifyError("This video is longer than your Perso plan allows. Upgrade your plan, or switch "
    + "Dubbing to Local model. Perso said: 영상 길이가 60000ms를 초과했습니다 (F4008)"), "perso-length");
  // A voice model the plan does not cover (VT40314): its own word too.
  assert.equal(classifyError("This dubbing model needs a higher Perso plan. Upgrade your plan, or choose "
    + "another dubbing model. Perso said: Pro plan required (VT40314)"), "perso-plan");
  assert.equal(classifyError("sidecar did not become ready"), "engine-crash");
});

test("every other cause reads the same during an install", () => {
  // Only the catch-all changes. A real disk-full or permission error is
  // already named correctly and must not be relabelled.
  for (const [msg, code] of [["ENOSPC", "disk-full"], ["EACCES", "permission"],
                             ["ETIMEDOUT", "network"], ["ENOMEM", "out-of-memory"]]) {
    assert.equal(classifyError(msg, { install: true }), code, msg);
  }
});

// A Brazilian Windows machine failed the payload step 33 times with the
// refusal in its own language behind an odd code, and every one read as
// "unknown" (2026-10-29). The words name it now, and so does the step: the
// payload step only copies the app's own files, so anything it cannot read
// there is the folder being blocked.
test("a refusal in the computer's own language, or any payload-step failure, is a permission problem", () => {
  const said = "EIO, Acesso negado. '\\\\?\\C:\\Users\\x\\AppData\\Local\\PersoDub\\app'";
  assert.equal(classifyError(said), "permission");
  // Accents the computer dropped on the way do not hide the word.
  for (const words of ["Acces refuse", "Pristup bol odmietnuty", "Erisim engellendi", "Juurdepaas on keelatud"]) {
    assert.equal(classifyError(`EIO, ${words}.`, { install: true, step: "models" }), "permission", words);
  }
  // A language the table does not know (Swahili is not a Windows display
  // language) is still a blocked folder at the payload step, and only there.
  assert.equal(classifyError("EIO, Ufikiaji umekataliwa.", { install: true, step: "payload" }), "permission");
  assert.equal(classifyError("EIO, Ufikiaji umekataliwa.", { install: true, step: "models" }), "unknown");
  assert.equal(classifyError("EIO, something nobody knows", { install: true, step: "payload" }), "permission");
  // The step tells nothing about the other steps, and a known cause keeps its name.
  assert.equal(classifyError("EIO, something nobody knows", { install: true, step: "models" }), "unknown");
  assert.equal(classifyError("EIO, something nobody knows", { install: true }), "unknown");
  assert.equal(classifyError("ENOSPC", { install: true, step: "payload" }), "disk-full");
  assert.equal(classifyError("ENOENT: no such file or directory, mkdir 'C:\\k\\models\\campplus'", { install: true, step: "payload" }), "unknown");
});

// A Windows writes its messages in its own code page, and classifyError reads
// them back in it (windowsText.js): on a Korean Windows (949) the Estonian
// "ää" is two bytes of one Korean character, which a Korean Windows would
// never have written. So the words are checked where no code page is in the
// way: off Windows, or on a Western-European (1252) one.
const codePage = ansiCodePage();
test("every language Windows can refuse access in, as Windows capitalises it, is a permission problem",
  { skip: codePage && codePage !== 1252 ? `a Windows in code page ${codePage}: Latin accents read as its own characters` : false },
  () => {
    for (const words of ACCESS_REFUSED) {
      const shown = words.charAt(0).toUpperCase() + words.slice(1) + ".";
      assert.equal(classifyError(`EIO, ${shown} '\\\\?\\C:\\k\\app'`), "permission", shown);
      assert.equal(classifyError(`EIO, ${shown}`, { install: true, step: "models" }), "permission", shown);
    }
  });

test("step-failed is on the published list and travels as itself", () => {
  const p = buildPayload({
    event: "install_failure", os: "windows", version: "0.3.6", device: "a".repeat(32),
    errorCode: "step-failed", step: "models",
  });
  assert.equal(p.error_code, "step-failed");
});

test("an install failure records which step it died in", () => {
  // "engine-crash" on its own means "somewhere in ten steps" -- four real
  // failures arrived that way and none of them could be acted on. The step is
  // what turns a count into something fixable.
  const p = buildPayload({
    event: "install_failure", os: "windows", version: "0.3.5", device: "a".repeat(32),
    errorCode: "disk-full", step: "ollama-runtime",
  });
  assert.equal(p.step, "ollama-runtime");
});

test("an unlisted step leaves as unknown", () => {
  // Same rule as error codes: only the published list travels, so a path or a
  // message can never reach the table through this field.
  const p = buildPayload({
    event: "install_failure", os: "mac", version: "0.3.5", device: "a".repeat(32),
    errorCode: "disk-full", step: "C:\\Users\\someone\\video.mp4",
  });
  assert.equal(p.step, "unknown");
});

test("only install failures carry a step", () => {
  for (const event of ["app_launch", "dub_success", "dub_failure"]) {
    const p = buildPayload({
      event, os: "mac", version: "0.3.5", device: "a".repeat(32),
      errorCode: "out-of-memory", step: "ollama-runtime",
    });
    assert.equal(p.step, undefined, event);
  }
});

test("a success carries no error code and no extra fields", () => {
  const p = buildPayload({
    event: "dub_success", os: "mac", version: "0.3.2", device: "a".repeat(32),
    errorCode: "out-of-memory",
  });
  assert.equal(p.error_code, undefined);
  assert.deepEqual(Object.keys(p).sort(), ["device", "event", "os", "version"]);
});

// ---- report: delivers, and never takes the app down with it ----

test("delivers the payload to the endpoint", async () => {
  const port = await getFreePort();
  const { srv, seen } = await collector(port);
  const payload = buildPayload({ event: "app_launch", os: "mac", version: "0.3.2", device: "b".repeat(32) });

  const delivered = await report(payload, { url: `http://127.0.0.1:${port}/`, timeoutMs: 2000 });

  assert.equal(delivered, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].body.event, "app_launch");
  srv.close();
});

test("resolves false instead of throwing when the endpoint is unreachable", async () => {
  const port = await getFreePort(); // nothing listening
  const payload = buildPayload({ event: "app_launch", os: "mac", version: "0.3.2", device: "c".repeat(32) });

  const delivered = await report(payload, { url: `http://127.0.0.1:${port}/`, timeoutMs: 2000 });

  assert.equal(delivered, false);
});

test("gives up on a hung endpoint instead of waiting forever", async () => {
  const port = await getFreePort();
  const srv = createServer(() => {}); // accepts, never answers
  await new Promise((r) => srv.listen(port, "127.0.0.1", r));
  const payload = buildPayload({ event: "app_launch", os: "mac", version: "0.3.2", device: "d".repeat(32) });

  const started = Date.now();
  const delivered = await report(payload, { url: `http://127.0.0.1:${port}/`, timeoutMs: 300 });
  const waited = Date.now() - started;

  assert.equal(delivered, false);
  assert.ok(waited < 2000, `gave up after ${waited}ms -- the timeout did not fire`);
  srv.close();
});

test("a server error is not treated as delivery", async () => {
  const port = await getFreePort();
  const srv = createServer((req, res) => res.writeHead(400).end());
  await new Promise((r) => srv.listen(port, "127.0.0.1", r));
  const payload = buildPayload({ event: "app_launch", os: "mac", version: "0.3.2", device: "e".repeat(32) });

  assert.equal(await report(payload, { url: `http://127.0.0.1:${port}/`, timeoutMs: 2000 }), false);
  srv.close();
});

// ---- state: the install id and the last day reported ----

import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepDevice, loadState, savedDevice, saveState } from "./analytics.js";

function tempStateFile() {
  return join(mkdtempSync(join(tmpdir(), "persodub-analytics-")), "analytics.json");
}

test("a fresh install gets an id of the shape the endpoint accepts", () => {
  const { device } = loadState(tempStateFile());
  assert.match(device, /^[0-9a-f]{32}$/);
});

test("two fresh installs do not share an id", () => {
  assert.notEqual(loadState(tempStateFile()).device, loadState(tempStateFile()).device);
});

test("the id survives a restart once saved", () => {
  const file = tempStateFile();
  const first = loadState(file);
  saveState(file, first);
  assert.equal(loadState(file).device, first.device);
});

test("the last reported day is remembered", () => {
  const file = tempStateFile();
  saveState(file, { ...loadState(file), lastDay: "2026-08-19" });
  assert.equal(loadState(file).lastDay, "2026-08-19");
});

test("a fresh install has no last day yet", () => {
  assert.equal(loadState(tempStateFile()).lastDay, null);
});

test("a corrupt state file is replaced, not crashed on", () => {
  const file = tempStateFile();
  writeFileSync(file, "{ this is not json");
  const { device, lastDay } = loadState(file);
  assert.match(device, /^[0-9a-f]{32}$/);
  assert.equal(lastDay, null);
});

test("reading state does not create a file -- silence leaves no trace", () => {
  const file = tempStateFile();
  loadState(file);
  assert.equal(existsSync(file), false);
});

// A failure report reads the counts' id this way (reporting.js): what is
// saved, as it is, and for a computer with none, none.
test("the saved id is read as it is, and a computer without one is given none", () => {
  const file = tempStateFile();
  assert.equal(savedDevice(file), "");
  assert.equal(existsSync(file), false, "reading it mints nothing and writes nothing");
  const { device } = loadState(file);
  saveState(file, { device });
  assert.equal(savedDevice(file), device);
  writeFileSync(file, JSON.stringify({ device: "not-an-id" }));
  assert.equal(savedDevice(file), "");
  writeFileSync(file, "{ this is not json");
  assert.equal(savedDevice(file), "");
});

// ---- countEvent: the one call the app makes, and the switches it must obey ----

import { countEvent } from "./analytics.js";

function recorder() {
  const sent = [];
  return {
    sent,
    fetchImpl: async (url, init) => {
      sent.push(JSON.parse(init.body));
      return { ok: true };
    },
  };
}

const BASE = { os: "mac", version: "0.3.2", url: "http://127.0.0.1:1/", today: "2026-08-19", timeoutMs: 500 };

test("reporting off sends nothing and leaves no file behind", async () => {
  const file = tempStateFile();
  const { sent, fetchImpl } = recorder();

  await countEvent("app_launch", { ...BASE, mode: "off", stateFile: file, fetchImpl });

  assert.deepEqual(sent, []);
  assert.equal(existsSync(file), false, "a count that is off writes nothing; the id is the launch's to make");
});

test("debug mode shows the payload and still sends nothing", async () => {
  const file = tempStateFile();
  const { sent, fetchImpl } = recorder();
  const printed = [];

  await countEvent("app_launch", { ...BASE, mode: "debug", stateFile: file, fetchImpl, log: (m) => printed.push(m) });

  assert.deepEqual(sent, []);
  assert.equal(printed.length, 1);
  assert.match(printed[0], /app_launch/);
});

test("a dub's languages reach the payload through countEvent, not only buildPayload", async () => {
  const file = tempStateFile();
  const { sent, fetchImpl } = recorder();
  const printed = [];

  await countEvent("dub_success", { ...BASE, version: "1.0.4", mode: "debug", stateFile: file, fetchImpl,
                                     ...dubFacts({ language_code: "en", source_lang: "ko", duration: 12 }),
                                     log: (m) => printed.push(m) });

  assert.deepEqual(sent, []);
  const payload = JSON.parse(printed[0].replace(/^.*would send: /, ""));
  assert.equal(payload.source_lang, "ko");
  assert.equal(payload.target_lang, "en");
});

test("a launch is sent once and the day is remembered", async () => {
  const file = tempStateFile();
  const { sent, fetchImpl } = recorder();

  await countEvent("app_launch", { ...BASE, mode: "on", stateFile: file, fetchImpl });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].event, "app_launch");
  assert.equal(loadState(file).lastDay, "2026-08-19");
});

test("a second launch the same day sends nothing", async () => {
  const file = tempStateFile();
  const { sent, fetchImpl } = recorder();
  const opts = { ...BASE, mode: "on", stateFile: file, fetchImpl };

  await countEvent("app_launch", opts);
  await countEvent("app_launch", opts);

  assert.equal(sent.length, 1);
});

test("every dub is sent even when several land on one day", async () => {
  const file = tempStateFile();
  const { sent, fetchImpl } = recorder();
  const opts = { ...BASE, mode: "on", stateFile: file, fetchImpl };

  await countEvent("dub_success", opts);
  await countEvent("dub_success", opts);
  await countEvent("dub_failure", { ...opts, errorCode: "out-of-memory" });

  assert.equal(sent.length, 3);
});

test("an undelivered launch is retried next time rather than silently lost", async () => {
  const file = tempStateFile();
  const offline = async () => { throw new Error("offline"); };

  await countEvent("app_launch", { ...BASE, mode: "on", stateFile: file, fetchImpl: offline });
  assert.equal(loadState(file).lastDay, null, "a launch that never arrived must not count as sent");

  const { sent, fetchImpl } = recorder();
  await countEvent("app_launch", { ...BASE, mode: "on", stateFile: file, fetchImpl });
  assert.equal(sent.length, 1);
});

test("the install id survives a failed send, so one machine stays one machine", async () => {
  const file = tempStateFile();
  const offline = async () => { throw new Error("offline"); };

  await countEvent("app_launch", { ...BASE, mode: "on", stateFile: file, fetchImpl: offline });
  const first = loadState(file).device;
  await countEvent("app_launch", { ...BASE, mode: "on", stateFile: file, fetchImpl: offline });

  assert.equal(loadState(file).device, first);
});

// The id is the launch's to make (main.js), counts on or off: every report and
// job record names the computer by it (owner, 2026-10-22).
test("the computer's id is made on the first launch and is the same on the next, counts on or off", async () => {
  const file = tempStateFile();
  const first = keepDevice(file);
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.equal(savedDevice(file), first, "on disk from the first launch");
  const { sent, fetchImpl } = recorder();
  await countEvent("app_launch", { ...BASE, mode: "off", stateFile: file, fetchImpl });
  assert.deepEqual(sent, [], "with the counts off nothing is sent");
  assert.equal(keepDevice(file), first, "the next launch keeps it");
  await countEvent("app_launch", { ...BASE, mode: "on", stateFile: file, fetchImpl });
  assert.equal(sent[0].device, first, "and the counts, once on, send the same id");
});

test("making the id keeps the day a launch was last counted", () => {
  const file = tempStateFile();
  writeFileSync(file, JSON.stringify({ lastDay: "2026-10-21" }));
  const device = keepDevice(file);
  assert.deepEqual(loadState(file), { device, lastDay: "2026-10-21" });
});

test("countEvent never throws, whatever the network does", async () => {
  const explode = async () => { throw new Error("boom"); };
  await countEvent("app_launch", { ...BASE, mode: "on", stateFile: tempStateFile(), fetchImpl: explode });
});

// ---- classifyError: real error text in, one published word out ----

import { classifyError, ERROR_CODES } from "./analytics.js";

test("a full disk is recognised", () => {
  assert.equal(classifyError("ENOSPC: no space left on device, write '/Users/x/kit/model.pth'"), "disk-full");
  // A dub the app stopped between stages (app/room.py): the user's disk, not a bug.
  assert.equal(classifyError("Not enough space. Needs 8.2 GB, 1.1 GB free."), "disk-full");
});

test("a dropped download is recognised", () => {
  assert.equal(classifyError("download failed 503: https://huggingface.co/some/model.onnx"), "network");
  assert.equal(classifyError("getaddrinfo ENOTFOUND huggingface.co"), "network");
  assert.equal(classifyError("connect ETIMEDOUT 1.2.3.4:443"), "network");
});

// Issue #250: the app's own download could not reach github.com, and fetch
// says only "fetch failed" -- the install was counted as "unknown". The cause
// it carries still decides first when it names something the table knows.
test("the app's own download that could not connect is the network", () => {
  assert.equal(classifyError("fetch failed", { install: true, step: "python" }), "network");
  assert.equal(classifyError("fetch failed: Connect Timeout Error (attempted address: github.com:443, timeout: 10000ms)",
    { install: true, step: "python" }), "network");
  assert.equal(classifyError("fetch failed: unable to get local issuer certificate", { install: true, step: "python" }), "certificate");
});

// The twenty reports of 2026-09-11..15 that arrived as "unknown". Both
// sentences are real: the first is app/run_errors.py's, the second is what
// torch says when the machine has no room left to allocate in.
test("a stage that ran out of time is its own word, not a crash", () => {
  assert.equal(classifyError("local separation timed out after 900 seconds"), "timeout");
  assert.equal(classifyError("local STT timed out after 900 seconds"), "timeout");
  // A connection that timed out is still the network's business, because that
  // rule is tried first.
  assert.equal(classifyError("connect ETIMEDOUT 1.2.3.4:443"), "network");
});

// Issue #187: the voice engine's last line on a Windows PC out of paging
// file, the system's words mojibake around the code.
test("Windows' paging file that is too small is a machine out of memory", () => {
  assert.equal(classifyError("OSError: �� �۾��� �Ϸ��ϱ� ���� ����¡ ������ �ʹ� �۽��ϴ�. (os error 1455)"), "out-of-memory");
  assert.equal(classifyError("OSError: The paging file is too small for this operation to complete."), "out-of-memory");
});

test("torch's own wording for a machine with no memory left is recognised", () => {
  assert.equal(
    classifyError("DefaultCPUAllocator: not enough memory: you tried to allocate 2147483648 bytes"),
    "out-of-memory",
  );
});

// The cloud saying no is not the machine failing. These sentences are the
// app's own (app/pipeline.py's _NOTICE_ERRORS), and the first is what a real
// failed dub carried on 2026-09-09 -- counted as "unknown" until now, so an
// outage on Perso's side looked exactly like a broken install. One word each,
// because the counts are read a day at a time and an outage and a used-up
// wallet are not the same news (user, 2026-09-11).
test("a cloud service that refused is named by service and reason", () => {
  assert.equal(classifyError("Perso's server is temporarily unavailable. Wait a few minutes, then run this job again. Ask Perso if it keeps happening."), "perso-busy");
  assert.equal(classifyError("Perso credits are used up. Recharge to continue."), "perso-credits");
  assert.equal(classifyError("Perso rejected the API key. Open Settings and check the key."), "perso-key");
  assert.equal(classifyError("Perso could not finish this job. Try again, or check the project on Perso. Perso said: FAILED (E_TTS_TIMEOUT) Ask Perso if it keeps happening."), "perso-failed");
  assert.equal(classifyError("Google's Gemini server is temporarily overloaded. Wait a few minutes, then run this job again. Ask Google if it keeps happening."), "gemini-busy");
  assert.equal(classifyError("Gemini quota is used up. Upgrade the key's plan, or try again after the daily reset."), "gemini-quota");
  // A machine-side rule still wins: those are tried first, in order.
  assert.equal(classifyError("ENOSPC: no space left while the service was temporarily unavailable"), "disk-full");
});

test("a refused connection is recognised in either spelling", () => {
  // The engines fail through Python, which writes the sentence rather than the
  // errno. The first line here is what a real dub left behind on 2026-08-26
  // when the voice engine was not running -- the commonest local failure of
  // all, and it used to count as "unknown".
  assert.equal(classifyError("ConnectError: [Errno 61] Connection refused"), "network");
  assert.equal(classifyError("ConnectionResetError(54, 'Connection reset by peer')"), "network");
  assert.equal(classifyError("connect ECONNREFUSED 127.0.0.1:51801"), "network");
});

// The sentence pip printed on two Windows laptops whose security software
// signs HTTPS itself. Both reports said "step-failed" (2026-10-15).
test("a refused certificate is its own word, ahead of the network", () => {
  const pip = "[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: self-signed certificate in certificate chain";
  assert.equal(classifyError(pip), "certificate");
  assert.equal(classifyError(`pip exit 1\n${pip} (_ssl.c:1006)`, { install: true }), "certificate");
  assert.equal(classifyError("getaddrinfo ENOTFOUND huggingface.co"), "network");
});

test("a blocked write is recognised", () => {
  assert.equal(classifyError("EACCES: permission denied, mkdir '/Users/x/Library/PersoDub'"), "permission");
});

test("the Windows path-length message is recognised", () => {
  const real = "This folder's path is too long to install into (281 characters). "
    + "Windows cannot open files deeper than 260 characters, and the kit adds 175.";
  assert.equal(classifyError(real), "path-too-long");
});

test("a model that did not fit in memory is recognised", () => {
  assert.equal(classifyError("RuntimeError: CUDA out of memory. Tried to allocate 2.20 GiB"), "out-of-memory");
});

test("an unreadable video is recognised", () => {
  assert.equal(classifyError("Unsupported codec for '/Users/x/Movies/family trip.mov'"), "unsupported-format");
});

test("anything unrecognised is unknown, never passed through", () => {
  assert.equal(classifyError("some brand new failure nobody has seen"), "unknown");
});

test("a missing or empty message is unknown, not a crash", () => {
  assert.equal(classifyError(undefined), "unknown");
  assert.equal(classifyError(null), "unknown");
  assert.equal(classifyError(""), "unknown");
  assert.equal(classifyError({ not: "a string" }), "unknown");
});

test("no error text can ever survive classification", () => {
  // The whole point of the function: whatever goes in, what comes out is one of
  // the published words and nothing else. A username, a path or a URL in the
  // message must not be able to ride along.
  const messages = [
    "ENOSPC: no space left on device, write '/Users/hong.gildong/secret project.mp4'",
    "python exit 1\n  File \"/Users/hong.gildong/PersoDub/kit/venv/lib/whisper.py\", line 42",
    "download failed 404: https://example.com/token=abcd1234",
    "totally unrecognised",
    "",
  ];
  for (const m of messages) {
    const code = classifyError(m);
    assert.ok(ERROR_CODES.has(code), `${code} is not a published code`);
    assert.ok(!/[/\\]|hong|token|http/i.test(code), `"${code}" carried text out of the message`);
  }
});

test("an install that finished but whose engines never started is its own code", () => {
  // Not derived from the message: this code says WHERE it failed, which is the
  // whole reason it exists. Such a machine fires no other event -- install
  // succeeded, so install_failure's other codes do not apply, and it never
  // reaches PERSODUB_READY, so app_launch never fires. Without this it is
  // invisible.
  const p = buildPayload({
    event: "install_failure", os: "mac", version: "0.3.2",
    device: "f".repeat(32), errorCode: "engine-start",
  });
  assert.equal(p.error_code, "engine-start");
});


test("the failing step travels all the way to the wire", async () => {
  const { sent, fetchImpl } = recorder();
  await countEvent("install_failure", {
    ...BASE, mode: "on", stateFile: tempStateFile(), fetchImpl,
    errorCode: "disk-full", step: "ollama-runtime",
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].step, "ollama-runtime");
  assert.equal(sent[0].error_code, "disk-full");
});

// ---- the four families that used to arrive as "unknown" ----------------
// Every sentence below is real text from an issue filed between 2026-09-11
// and 2026-09-15, when thirty of thirty-two reports were classified
// "unknown" and the dashboard could say nothing about any of them.

test("model files that never arrived are named", () => {
  assert.equal(classifyError(
    "RuntimeError: hf download exited 1: huggingface_hub.errors.LocalEntryNotFoundError: An error " +
    "happened while trying to locate the files on the Hub"), "model-download");
});

test("the voice engine's own 500 is ours; a cloud 500 is not", () => {
  assert.equal(classifyError(
    "HTTPStatusError: Server error '500 Internal Server Error' for url 'http://127.0.0.1:8731/clone'"),
    "engine-500");
  // Same status from somewhere that is not this machine stays unclassified
  // rather than being blamed on the local engine.
  assert.equal(classifyError("Server error '500 Internal Server Error' for url 'https://api.perso.ai/x'"),
    "unknown");
});

test("Perso refusing the request is not Perso being out of credit", () => {
  assert.equal(classifyError("RuntimeError: Perso STT failed (Client error '400 Bad Request')"),
    "perso-bad-request");
  assert.equal(classifyError("Perso credits are used up. Recharge to continue."), "perso-credits");
});

test("a translation that came back as something other than JSON is named", () => {
  assert.equal(classifyError(
    "Translation failed (Ollama (local LLM) - hy-mt2:1.8b): Could not find a JSON array in the response"),
    "translate-parse");
  assert.equal(classifyError("Translated line count mismatch: got 0, need 1"), "translate-parse");
  // But a translation that failed because the cloud said no is news about the
  // cloud: those rules are tried first.
  assert.equal(classifyError("Translation failed: Gemini's quota is used up"), "gemini-quota");
});


// ---- the Perso columns (0.6.2; length in seconds from 0.6.4) ----

test("a dub names which parts went through Perso, in two words only", () => {
  const p = buildPayload({
    event: "dub_success", os: "mac", version: "0.6.2", device: "a".repeat(32),
    engines: { stt_engine: "perso", separation: "demucs", dub_mode: "local" },
    credits: 12, seconds: 150,
  });
  assert.equal(p.stt, "perso");
  assert.equal(p.separation, "local");   // never "demucs": the engine's name stays home
  assert.equal(p.mode, "local");
  assert.equal(p.credits, 12);
  assert.equal(p.seconds, 150);
});

test("a dub the shell could not look up says nothing, not local", () => {
  const p = buildPayload({ event: "dub_success", os: "mac", version: "0.6.2", device: "a".repeat(32) });
  assert.equal("stt" in p, false);
  assert.equal("mode" in p, false);
  assert.equal("credits" in p, false);
});

test("a count that is not a whole non-negative number is left out", () => {
  const base = { event: "dub_success", os: "mac", version: "0.6.2", device: "a".repeat(32) };
  assert.equal("credits" in buildPayload({ ...base, credits: -1 }), false);
  assert.equal("credits" in buildPayload({ ...base, credits: 1.5 }), false);
  assert.equal("seconds" in buildPayload({ ...base, seconds: "150" }), false);
  assert.equal(buildPayload({ ...base, seconds: 0 }).seconds, 0);
});

test("a launch says whether a Perso key is set, as yes or no, and nothing else does", () => {
  const base = { os: "mac", version: "0.6.2", device: "a".repeat(32) };
  assert.equal(buildPayload({ ...base, event: "app_launch", persoKey: true }).perso_key, "yes");
  assert.equal(buildPayload({ ...base, event: "app_launch", persoKey: false }).perso_key, "no");
  assert.equal("perso_key" in buildPayload({ ...base, event: "app_launch" }), false);
  assert.equal("perso_key" in buildPayload({ ...base, event: "dub_success", persoKey: true }), false);
  // An erase carries none of the Perso columns whatever it is handed.
  const e = buildPayload({ ...base, event: "erase_success", engines: { stt_engine: "perso" }, credits: 5 });
  assert.deepEqual(Object.keys(e).sort(), ["device", "event", "os", "version"]);
});

test("dubFacts reads a job's record and gives its length in seconds", () => {
  const f = dubFacts({ stt_engine: "whisper", separation: "perso", dub_mode: "local",
                       perso_credits: 7, duration: 150.2, title: "my private video" });
  assert.deepEqual(f.engines, { stt_engine: "whisper", separation: "perso", dub_mode: "local" });
  assert.equal(f.credits, 7);
  assert.equal(f.seconds, 150);
  assert.equal("title" in f, false);
  assert.deepEqual(dubFacts(null), {});
  assert.equal(dubFacts({ stt_engine: "perso" }).seconds, undefined);
});

test("dubFacts sends the credits as a whole number, because the count worker takes only whole numbers", () => {
  assert.equal(dubFacts({ perso_credits: 2.4 }).credits, 2);
  assert.equal(dubFacts({ perso_credits: 16.8 }).credits, 17);
  assert.equal(dubFacts({ perso_credits: 0.4 }).credits, 0);
  assert.equal(dubFacts({ perso_credits: 12 }).credits, 12);
  // No record of a cost stays absent, exactly as before.
  assert.equal(dubFacts({ perso_credits: null }).credits, undefined);
  assert.equal(dubFacts({}).credits, undefined);
  assert.equal(dubFacts({ perso_credits: -1 }).credits, undefined);
  // A job that cost 2.4 still reaches the count, as 2.
  const p = buildPayload({ event: "dub_success", os: "mac", version: "1.2.0", device: "a".repeat(32),
                           ...dubFacts({ stt_engine: "perso", perso_credits: 2.4 }) });
  assert.equal(p.credits, 2);
});

test("a video under thirty seconds keeps its length instead of rounding to nothing", () => {
  // The whole reason this is seconds. Rounded to minutes anything under thirty
  // seconds reported 0, and two thirds of everything 0.6.2 and 0.6.3 sent reads 0.
  assert.equal(dubFacts({ duration: 20 }).seconds, 20);
  assert.equal(dubFacts({ duration: 7.4 }).seconds, 7);
  // A video that really is a blink still says so, and 0 is a count.
  assert.equal(dubFacts({ duration: 0 }).seconds, 0);
});


// ---- how long a dub ran (0.8.6) ----

test("a dub says its starting hour, how long it ran and each step's seconds, by those names only", () => {
  const job = { stt_engine: "whisper", separation: "local", dub_mode: "local", duration: 60,
                started_hour: 14, elapsed_seconds: 701,
                stage_seconds: { separate: 40, transcribe: 55, translate: 30, synthesize: 520, build: 9 },
                title: "my private video" };
  for (const event of ["dub_success", "dub_failure"]) {
    const p = buildPayload({ event, os: "mac", version: "0.8.6", device: "a".repeat(32), ...dubFacts(job) });
    assert.equal(p.started_hour, 14);
    assert.equal(p.elapsed_seconds, 701);
    assert.equal(p.sep_seconds, 40);
    assert.equal(p.stt_seconds, 55);
    assert.equal(p.translate_seconds, 30);
    assert.equal(p.voice_seconds, 520);
    // A step not on the list (build) and anything with a name stay home.
    assert.equal(JSON.stringify(p).includes("build"), false);
    assert.equal(JSON.stringify(p).includes("private"), false);
  }
});

test("a step that did not run is left out, and a time that is not a whole number never leaves", () => {
  const base = { event: "dub_success", os: "mac", version: "0.8.6", device: "a".repeat(32) };
  const p = buildPayload({ ...base, ...dubFacts({ started_hour: 0, elapsed_seconds: 0,
                                                  stage_seconds: { transcribe: 0, synthesize: 12.5 } }) });
  assert.equal(p.started_hour, 0);
  assert.equal(p.elapsed_seconds, 0);
  assert.equal(p.stt_seconds, 0);
  for (const field of ["sep_seconds", "translate_seconds", "voice_seconds"]) assert.equal(field in p, false);
  const odd = buildPayload({ ...base, timing: { started_hour: 24, elapsed_seconds: -3, stage_seconds: "x" } });
  for (const field of ["started_hour", "elapsed_seconds", "stt_seconds"]) assert.equal(field in odd, false);
  // A record the shell could not fetch, or an older app's, says nothing.
  assert.equal("elapsed_seconds" in buildPayload({ ...base, ...dubFacts(null) }), false);
  assert.equal("started_hour" in buildPayload({ ...base, ...dubFacts({ duration: 5 }) }), false);
  // An erase carries none of it.
  const e = buildPayload({ ...base, event: "erase_success", timing: { started_hour: 3, elapsed_seconds: 9 } });
  assert.deepEqual(Object.keys(e).sort(), ["device", "event", "os", "version"]);
});

// ---- a dub's two languages, and the burn (1.0.4) ----

test("a dub sends its two languages as codes, and leaves out a missing or odd one", () => {
  const base = { os: "mac", version: "1.0.4", device: "a".repeat(32) };
  for (const event of ["dub_success", "dub_failure"]) {
    const p = buildPayload({ ...base, event, ...dubFacts({ source_lang: "en", language_code: "pt-BR" }) });
    assert.equal(p.source_lang, "en");
    assert.equal(p.target_lang, "pt-BR");
  }
  const missing = buildPayload({ ...base, event: "dub_success", ...dubFacts({ language_code: "ko" }) });
  assert.equal("source_lang" in missing, false);
  assert.equal(missing.target_lang, "ko");
  for (const odd of ["/Users/me/clip.mp4", "EN", "English", "en-", "", 7]) {
    const p = buildPayload({ ...base, event: "dub_success", languages: { source: odd, target: odd } });
    assert.equal("source_lang" in p, false, String(odd));
    assert.equal("target_lang" in p, false, String(odd));
  }
  const launch = buildPayload({ ...base, event: "app_launch", languages: { source: "en", target: "ko" } });
  assert.equal("source_lang" in launch, false);
  assert.equal("target_lang" in launch, false);
});

test("a failed burn carries an error code off the list; a finished one carries nothing more", () => {
  const base = { os: "mac", version: "1.0.4", device: "a".repeat(32) };
  assert.equal(buildPayload({ ...base, event: "burn_failure", errorCode: "disk-full" }).error_code, "disk-full");
  assert.equal(buildPayload({ ...base, event: "burn_failure", errorCode: "/a/path" }).error_code, "unknown");
  const ok = buildPayload({ ...base, event: "burn_success", languages: { source: "en", target: "ko" } });
  assert.deepEqual(Object.keys(ok).sort(), ["device", "event", "os", "version"]);
});

// ---- which Claude started a job ----

test("a dub's or an erase's count says which Claude started it, as one of three words and only then", () => {
  const base = { os: "mac", version: "1.2.1", device: "a".repeat(32) };
  for (const event of ["dub_success", "dub_failure", "erase_success", "erase_failure"]) {
    assert.equal(buildPayload({ ...base, event, client: "claude_code" }).client, "claude_code", event);
    assert.equal("client" in buildPayload({ ...base, event, client: "x" }), false, event);
    assert.equal(buildPayload({ ...base, event, client: "claude_desktop_code" }).client, "claude_desktop_code", event);
    assert.equal("client" in buildPayload({ ...base, event, client: "claude_desktop_codex" }), false, event);
    assert.equal("client" in buildPayload({ ...base, event }), false, event);
  }
  assert.equal("client" in buildPayload({ ...base, event: "app_launch", client: "claude_code" }), false);
  assert.equal(dubFacts({ client: "claude_desktop" }).client, "claude_desktop");
  assert.equal(dubFacts({ client: "claude_desktop_code" }).client, "claude_desktop_code");
  assert.equal("client" in dubFacts({ client: "claude_desktop_codex" }), false);
  assert.equal("client" in dubFacts({ dub_mode: "local" }), false);
  assert.equal("client" in dubFacts({ client: "x" }), false);
});

// Four that were counted under the wrong word (owner, 2026-12-08).
test("Perso's own wait running out is perso-failed, a 429 is perso-busy, and Chromium's network and certificate errors have their words", () => {
  assert.equal(classifyError("RuntimeError: Perso dubbing timed out after 3600s (last said: Processing)"), "perso-failed");
  assert.equal(classifyError("Separation timed out after 900s"), "timeout", "this computer's own stages are still timeout");
  assert.equal(classifyError("HTTPStatusError: Perso upload Client error '429 Too Many Requests' for url 'https://api.perso.ai/x'"), "perso-busy");
  assert.equal(classifyError("HTTPStatusError: Perso upload Client error '400 Bad Request' for url 'https://api.perso.ai/x'"), "perso-bad-request");
  assert.equal(classifyError("Error: net::ERR_INTERNET_DISCONNECTED"), "network");
  assert.equal(classifyError("Error: net::ERR_NAME_NOT_RESOLVED"), "network");
  assert.equal(classifyError("Error: net::ERR_CERT_AUTHORITY_INVALID"), "certificate");
});

// The sentences real reports carried as "unknown".
test("classifyError: the app's own sentences that used to be unknown", () => {
  const said = [
    ["Error: RuntimeError: This video has no speech.", "no-speech"],
    ["Error: RuntimeError: ChatGPT is not signed in. Sign in with ChatGPT in Settings, then Resume. Or continue with another translator.", "chatgpt-signed-out"],
    ["ChatGPT usage limit reached for now. Wait for it to reset, then Resume.", "chatgpt-limit"],
    ["RuntimeError: ChatGPT did not answer within 300s", "chatgpt-busy"],
    ["Error: RuntimeError: The voice engine stopped responding. Quit and reopen PersoDub, then Resume.", "engine-crash"],
    ["Error: RuntimeError: the voice engine did not come back after a restart", "engine-crash"],
    ["Perso STT failed. Check Settings, or switch to Whisper (free, offline). (Reason: Perso does not let a free-plan workspace download the result (HTTP 500, VT5003…)", "perso-plan"],
    ["Perso dubbing failed. Check Settings, or use this computer for dubbing.", "perso-failed"],
    ["RuntimeError: The voice engine is not running. Quit and reopen PersoDub.", "engine-crash"],
    // The job's last lines, as the engine's own line sits among them (a lost line is the engine's, not the network).
    ["Making 2 of 3 lines (Qwen3, sohee, ko)\nvoice engine connection lost (RemoteProtocolError)", "engine-crash"],
    ["RuntimeError: Whisper heard no speech in this video.", "no-speech"],
    ["RuntimeError: Perso heard no speech in this video.", "no-speech"],
    // The same cut line is the network's on either system, whichever host it was (Mac: "Connection refused").
    ["httpx.RemoteProtocolError: Server disconnected without sending a response.", "network"],
    ["ConnectError: [WinError 10061] No connection could be made because the target machine actively refused it", "network"],
    ["ConnectError: [Errno 61] Connection refused", "network"],
    // The engine's own lines win when they sit beside a general one in the job's last lines.
    ["RemoteProtocolError: Server disconnected\nvoice engine connection lost (RemoteProtocolError)", "engine-crash"],
    ["[WinError 10061] actively refused it\nRuntimeError: The voice engine stopped responding. Quit and reopen PersoDub.", "engine-crash"],
  ];
  for (const [message, word] of said) assert.equal(classifyError(message), word, message);
  assert.equal(classifyError("Object has been destroyed", { install: true }), "window-closed");
  assert.equal(classifyError("ffmpeg could not cut this video: it took too long."), "timeout");
  for (const [, word] of said) assert.ok(ERROR_CODES.has(word), word);
});
