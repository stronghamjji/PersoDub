// The update check's wiring before it reaches electron-updater.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUpdater } from "./updateFlow.js";
import { readRuntime } from "./runtimeFile.js";

test("a packaged app checks the public repository's releases for updates", async (t) => {
  // A test feed in this shell's environment (updater.js resolveFeed) would
  // replace the build's own address.
  const was = process.env.PERSODUB_UPDATE_URL;
  delete process.env.PERSODUB_UPDATE_URL;
  t.after(() => { if (was !== undefined) process.env.PERSODUB_UPDATE_URL = was; });
  const lines = [];
  const feeds = [];
  const autoUpdater = { on: () => {}, setFeedURL: (f) => feeds.push(f), checkForUpdates: async () => {} };
  const web = { onResponseStarted: () => {}, onBeforeRedirect: () => {}, onErrorOccurred: () => {} };
  const load = async (name) => (name === "electron-updater"
    ? { default: { autoUpdater } }
    : { session: { fromPartition: () => ({ webRequest: web }) } });
  const { startUpdater } = createUpdater({ app: { isPackaged: true, getVersion: () => "0.9.1" }, ctx: {}, shellLog: (l) => lines.push(l),
                                           load });
  await startUpdater({ isDestroyed: () => false, webContents: { send: () => {} } }, null);
  assert.deepEqual(feeds, [{ provider: "github", owner: "stronghamjji", repo: "PersoDub" }]);
  assert.ok(!lines.some((l) => l.startsWith("UPDATE CHECK OFF")), lines.join("\n"));
});

// An update found is a step in the charts (events.js track): its version.
test("an update found is recorded with its version", async (t) => {
  const was = process.env.PERSODUB_UPDATE_URL;
  process.env.PERSODUB_UPDATE_URL = "http://127.0.0.1:9/feed";
  t.after(() => { if (was === undefined) delete process.env.PERSODUB_UPDATE_URL; else process.env.PERSODUB_UPDATE_URL = was; });
  const handlers = {};
  const autoUpdater = {
    on: (ev, fn) => { handlers[ev] = fn; },
    setFeedURL: () => {},
    checkForUpdates: async () => { await handlers["update-available"]({ version: "0.9.2", files: [] }); },
  };
  const web = { onResponseStarted: () => {}, onBeforeRedirect: () => {}, onErrorOccurred: () => {} };
  const load = async (name) => (name === "electron-updater"
    ? { default: { autoUpdater } }
    : { session: { fromPartition: () => ({ webRequest: web }) } });
  const steps = [];
  const { startUpdater } = createUpdater({ app: { isPackaged: true, getVersion: () => "0.9.1" }, ctx: {}, shellLog: () => {},
                                           load, track: (name, props) => steps.push([name, props]) });
  await startUpdater({ isDestroyed: () => false, webContents: { send: () => {} } }, null);
  assert.deepEqual(steps, [["update_available", { version: "0.9.2" }]]);
});

// The window's notes in the app's own language: the shell reads the release's
// notes file beside the feed once an update is found, and hands the page its lists.
test("an update found has its notes file read from beside the feed and sent to the page", async (t) => {
  const was = process.env.PERSODUB_UPDATE_URL;
  process.env.PERSODUB_UPDATE_URL = "http://127.0.0.1:9/feed";
  t.after(() => { if (was === undefined) delete process.env.PERSODUB_UPDATE_URL; else process.env.PERSODUB_UPDATE_URL = was; });
  const handlers = {};
  const autoUpdater = {
    on: (ev, fn) => { handlers[ev] = fn; },
    setFeedURL: () => {},
    checkForUpdates: async () => { await handlers["update-available"]({ version: "0.9.2", files: [], releaseNotes: "One.\n하나." }); },
  };
  const web = { onResponseStarted: () => {}, onBeforeRedirect: () => {}, onErrorOccurred: () => {} };
  const asked = [];
  const answers = [{ ok: true, json: async () => ({ version: "0.9.2", notes: ["One."], notes_ko: ["하나."] }) }, { ok: false, status: 404 }];
  const net = { fetch: async (url) => { asked.push(url); return answers.shift(); } };
  const load = async (name) => (name === "electron-updater"
    ? { default: { autoUpdater } }
    : { session: { fromPartition: () => ({ webRequest: web }) }, net });
  const sent = [];
  const lines = [];
  const ctx = {};
  const { startUpdater } = createUpdater({ app: { isPackaged: true, getVersion: () => "0.9.1" }, ctx, shellLog: (l) => lines.push(l), load });
  const win = { isDestroyed: () => false, webContents: { send: (channel, state) => sent.push(state) } };
  await startUpdater(win, null);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(asked, ["http://127.0.0.1:9/feed/release-notes-0.9.2.json"]);
  assert.deepEqual(sent.at(-1).notesByLanguage, { notes: ["One."], notes_ko: ["하나."] });
  assert.equal(sent.at(-1).releaseNotes, "One.\n하나.", "the feed's own text stays, for a file that is not there");
  assert.ok(lines.includes("UPDATE NOTES 0.9.2: notes, notes_ko"), lines.join("\n"));
  // A release without the file: a line, and the state as the feed gave it.
  ctx.updateState = null;
  await handlers["update-available"]({ version: "0.9.3", files: [], releaseNotes: "Two." });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.at(-1).notesByLanguage, undefined);
  assert.ok(lines.some((l) => l.startsWith("UPDATE NOTES 0.9.3: not read (HTTP 404)")), lines.join("\n"));
});

// Claude's tool server opens a closed app by itself (app/mcp_server.py): while the
// installer replaces the app it must not, so the kit's runtime.json says an update
// is under way before the engines stop -- the backend's address refusing is what
// makes the tool server try to open the app. The next boot clears it (orchestrator.js).
test("Restart to update marks the update in runtime.json before the engines stop and the app quits", async (t) => {
  const was = process.env.PERSODUB_UPDATE_URL;
  process.env.PERSODUB_UPDATE_URL = "http://127.0.0.1:9/feed";
  t.after(() => { if (was === undefined) delete process.env.PERSODUB_UPDATE_URL; else process.env.PERSODUB_UPDATE_URL = was; });
  const kitDir = mkdtempSync(join(tmpdir(), "upkit-"));
  const seen = {};
  const handlers = {};
  const autoUpdater = {
    on: (ev, fn) => { handlers[ev] = fn; },
    setFeedURL: () => {},
    checkForUpdates: async () => { handlers["update-downloaded"]({ version: "0.9.2", files: [] }); },
    quitAndInstall: () => { seen.atQuit = readRuntime(kitDir).app_updating_at; },
  };
  const web = { onResponseStarted: () => {}, onBeforeRedirect: () => {}, onErrorOccurred: () => {} };
  const load = async (name) => (name === "electron-updater"
    ? { default: { autoUpdater } }
    : { session: { fromPartition: () => ({ webRequest: web }) } });
  const ctx = { bootedKitDir: kitDir, engines: { stopAll: () => { seen.atStop = readRuntime(kitDir).app_updating_at; } } };
  const app = { isPackaged: true, getVersion: () => "0.9.1", getPath: () => mkdtempSync(join(tmpdir(), "updata-")) };
  // No other program holds the install folder: on Windows the real check reads the test machine's Node folder.
  const { startUpdater, restartToUpdate } = createUpdater({ app, ctx, shellLog: () => {}, load, findLockers: async () => [] });
  await startUpdater({ isDestroyed: () => false, webContents: { send: () => {} } }, kitDir);
  const before = Date.now();
  await restartToUpdate();
  assert.ok(seen.atStop >= before && seen.atStop <= Date.now(), `marked at ${seen.atStop}`);
  assert.equal(seen.atQuit, seen.atStop);
});

// How far an update got, and why one failed, are steps too (owner, 2026-12-08): before, only update_available left
// the computer, and a check or a download that failed was a shell.log line nobody saw.
test("an update downloaded, a failed check or download, and the restart pressed are recorded", async (t) => {
  const was = process.env.PERSODUB_UPDATE_URL;
  process.env.PERSODUB_UPDATE_URL = "http://127.0.0.1:9/feed";
  t.after(() => { if (was === undefined) delete process.env.PERSODUB_UPDATE_URL; else process.env.PERSODUB_UPDATE_URL = was; });
  const handlers = {};
  const autoUpdater = { on: (ev, fn) => { handlers[ev] = fn; }, setFeedURL: () => {}, checkForUpdates: async () => {}, quitAndInstall: () => {} };
  const web = { onResponseStarted: () => {}, onBeforeRedirect: () => {}, onErrorOccurred: () => {} };
  const load = async (name) => (name === "electron-updater" ? { default: { autoUpdater } } : { session: { fromPartition: () => ({ webRequest: web }) } });
  const steps = [];
  const lines = [];
  const kit = mkdtempSync(join(tmpdir(), "odupd-"));
  const { startUpdater, restartToUpdate } = createUpdater({
    app: { isPackaged: true, getVersion: () => "1.2.0", getPath: () => kit }, ctx: { bootedKitDir: kit, engines: null },
    shellLog: (l) => lines.push(l), load, track: (name, props) => steps.push([name, props]), beforeQuit: async () => {},
    findLockers: async () => [],
  });
  await startUpdater({ isDestroyed: () => false, webContents: { send: () => {} } }, null);
  handlers.error(new Error("net::ERR_INTERNET_DISCONNECTED"));   // the check, before any answer
  handlers["update-available"]({ version: "1.3.0", files: [{ url: "x.zip", size: 1 }] });
  handlers.error(new Error("ENOSPC: no space left on device"));   // the download, once it began
  handlers["update-downloaded"]({ version: "1.3.0", files: [] });
  await restartToUpdate();
  assert.deepEqual(steps.filter(([n]) => n !== "update_available"), [
    ["update_failed", { phase: "check", reason: "network" }],
    ["update_failed", { phase: "download", reason: "disk-full" }],
    ["update_ready", { version: "1.3.0" }],
    ["update_restart", { version: "1.3.0" }],
  ]);
  assert.ok(lines.includes("PERSODUB_UPDATE restarting to install 1.3.0"), lines.join("\n"));
});
