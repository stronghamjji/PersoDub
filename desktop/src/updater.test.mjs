// Decision logic for the auto-updater: when to check at all, and which feed
// to read. Kept pure so it tests without Electron.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveUpdateMode, resolveFeed, INSTALL_ON_QUIT, updateErrorText } from "./updater.js";

test("packaged app with no overrides updates automatically", () => {
  assert.equal(resolveUpdateMode({ isPackaged: true, env: {} }), "auto");
});

test("PERSODUB_DISABLE_UPDATE_CHECK=1 turns the check fully off", () => {
  // The README promises no phoning home beyond what it discloses; this switch
  // is the documented way back to fully-silent behaviour.
  assert.equal(
    resolveUpdateMode({ isPackaged: true, env: { PERSODUB_DISABLE_UPDATE_CHECK: "1" } }),
    "off",
  );
});

test("dev / from-source runs never update themselves", () => {
  // npm start runs a working tree; replacing it from a feed would clobber
  // uncommitted work. Decision 2026-08-11: packaged channel only, for now.
  assert.equal(resolveUpdateMode({ isPackaged: false, env: {} }), "off");
});

test("the feed is the repository's GitHub Releases", () => {
  assert.deepEqual(resolveFeed({}), { provider: "github", owner: "stronghamjji", repo: "PersoDub" });
});

test("PERSODUB_UPDATE_URL points the updater at a test feed", () => {
  // End-to-end testing serves latest-mac.yml + zip from a local HTTP server,
  // so the flow is provable without publishing anything to GitHub.
  assert.deepEqual(resolveFeed({ PERSODUB_UPDATE_URL: "http://127.0.0.1:8099" }), {
    provider: "generic",
    url: "http://127.0.0.1:8099",
  });
});

// The shell now announces an update in two steps -- "found, downloading" and
// "ready" -- and re-announces the current step whenever the page (re)loads.
// The bookkeeping between electron-updater's events and what the page shows
// is this pure reducer.
import { nextUpdateState } from "./updater.js";

test("update-available starts a downloading state with the version", () => {
  assert.deepEqual(nextUpdateState(null, "update-available", { version: "0.5.2" }),
    { version: "0.5.2", phase: "downloading", pct: 0 });
});

test("download-progress keeps the version and rounds the percent", () => {
  const s = nextUpdateState({ version: "0.5.2", phase: "downloading", pct: 0 },
    "download-progress", { percent: 41.6 });
  assert.deepEqual(s, { version: "0.5.2", phase: "downloading", pct: 42 });
});

test("update-downloaded becomes ready at 100 even if progress never fired", () => {
  const s = nextUpdateState(null, "update-downloaded", { version: "0.5.2" });
  assert.deepEqual(s, { version: "0.5.2", phase: "ready", pct: 100 });
});

test("unknown events and a missing version leave the state alone", () => {
  const prev = { version: "0.5.2", phase: "downloading", pct: 10 };
  assert.equal(nextUpdateState(prev, "update-not-available", {}), prev);
  assert.equal(nextUpdateState(null, "download-progress", { percent: 5 }), null,
    "progress before a version is known is noise");
});

test("a check that found no answer is its own state; a download that failed after it began is not", () => {
  // The window said "up to date" after a failed check (2026-10-20).
  assert.deepEqual(nextUpdateState(null, "check-failed"), { phase: "check-failed" });
  const downloading = { version: "0.5.2", phase: "downloading", pct: 10 };
  assert.equal(nextUpdateState(downloading, "check-failed"), downloading);
});

test("a download that broke keeps its version and says so, but never undoes one on disk", () => {
  // The button sat at its last percent with nothing said (A29).
  const downloading = { version: "0.5.2", phase: "downloading", pct: 37 };
  assert.deepEqual(nextUpdateState(downloading, "download-failed"), { version: "0.5.2", phase: "download-failed", pct: 37 });
  const ready = { version: "0.5.2", phase: "ready", pct: 100 };
  assert.equal(nextUpdateState(ready, "download-failed"), ready);
  assert.equal(nextUpdateState(null, "download-failed"), null);
});

test("progress that rounds to the same percent is not a new state", () => {
  const prev = { version: "0.5.2", phase: "downloading", pct: 42 };
  assert.equal(nextUpdateState(prev, "download-progress", { percent: 42.4 }), prev);
});

test("the release's date and notes ride along for the update window", () => {
  const info = { version: "0.7.1", releaseDate: "2026-09-30T12:00:00.000Z", releaseNotes: "<p>New</p>" };
  const found = nextUpdateState(null, "update-available", info);
  assert.deepEqual(found, { version: "0.7.1", phase: "downloading", pct: 0,
    releaseDate: "2026-09-30T12:00:00.000Z", releaseNotes: "<p>New</p>" });
  const moved = nextUpdateState(found, "download-progress", { percent: 50 });
  assert.equal(moved.releaseNotes, "<p>New</p>");
  // "update-downloaded" without the notes keeps the ones already known.
  const ready = nextUpdateState(moved, "update-downloaded", { version: "0.7.1" });
  assert.deepEqual(ready, { version: "0.7.1", phase: "ready", pct: 100,
    releaseDate: "2026-09-30T12:00:00.000Z", releaseNotes: "<p>New</p>" });
});

// shell.log names where an update comes from: the feed it checks, then the
// release file's full address, built the way electron-updater builds it.
import { feedText, updateFileUrl } from "./updater.js";

test("the update check names its feed, and the download the release file's full address", () => {
  const github = { provider: "github", owner: "stronghamjji", repo: "PersoDub" };
  assert.equal(feedText(github), "https://github.com/stronghamjji/PersoDub/releases (provider github)");
  const info = { version: "0.8.6", tag: "v0.8.6", files: [{ url: "PersoDub-0.8.6-arm64-mac.zip", size: 98_400_000 }] };
  assert.equal(updateFileUrl(github, info),
    "https://github.com/stronghamjji/PersoDub/releases/download/v0.8.6/PersoDub-0.8.6-arm64-mac.zip");
  // No tag in the info: the release's own naming, v<version>.
  assert.equal(updateFileUrl(github, { ...info, tag: undefined }),
    "https://github.com/stronghamjji/PersoDub/releases/download/v0.8.6/PersoDub-0.8.6-arm64-mac.zip");
  // A test feed (PERSODUB_UPDATE_URL), with or without its last slash.
  const local = { provider: "generic", url: "http://127.0.0.1:8099" };
  assert.equal(feedText(local), "http://127.0.0.1:8099 (provider generic)");
  assert.equal(updateFileUrl(local, info), "http://127.0.0.1:8099/PersoDub-0.8.6-arm64-mac.zip");
});

test("a downloaded update waits for Restart to update on every platform, quitting does not install it", () => {
  // The owner's rule (2026-10-06): the user chooses when the app changes. Mac
  // used to install on a plain quit while Windows waited for the button.
  assert.equal(INSTALL_ON_QUIT, false);
});

test("an update failure is one line: no response headers, no query, its code kept", () => {
  // electron-updater's HttpError puts the whole response's headers in its
  // message (cookies, a company network's own headers) -- none of it belongs
  // in shell.log, which a failure report carries out.
  const err = Object.assign(new Error('HttpError: 404 \n"method: GET url: https://github.com/o/r/releases.atom?token=abc"\n\nHeaders: {\n  "set-cookie": ["_gh_sess=secret"],\n  "x-proxy-id": "corp-7"\n}'), { code: "HTTP_ERROR_404" });
  assert.equal(updateErrorText(err), "HttpError: 404 [HTTP_ERROR_404]");
  const first = Object.assign(new Error("Cannot find latest-mac.yml in the latest release artifacts (https://github.com/o/r/releases/download/v1/latest-mac.yml?sig=x): HttpError: 404\nHeaders: {}"), { code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
  assert.equal(updateErrorText(first), "Cannot find latest-mac.yml in the latest release artifacts (https://github.com/o/r/releases/download/v1/latest-mac.yml?…): HttpError: 404 [ERR_UPDATER_CHANNEL_FILE_NOT_FOUND]");
  assert.equal(updateErrorText(new Error("net::ERR_INTERNET_DISCONNECTED")), "net::ERR_INTERNET_DISCONNECTED");
  assert.equal(updateErrorText(new Error("\n\n")), "unknown error");
  assert.equal(updateErrorText("plain words"), "plain words");
  assert.ok(updateErrorText(new Error("x".repeat(900))).length <= 300);
});

// The update check itself (updateFlow.js startUpdater), with electron-updater
// and electron played by stand-ins handed in through its `load`.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUpdater } from "./updateFlow.js";

test("a prerelease build (1.0.0-rc.1) still looks for stable releases: prereleases are off before the feed is set", async () => {
  const kitDir = mkdtempSync(join(tmpdir(), "pd-update-"));
  writeFileSync(join(kitDir, "kit.env"), "PERSODUB_DISABLE_UPDATE_CHECK=0\n");   // whatever this shell has
  const seen = {};
  // On, as electron-updater sets it for a version with a prerelease part.
  const autoUpdater = {
    allowPrerelease: true,
    on() {},
    setFeedURL() { seen.atFeed = this.allowPrerelease; },
    async checkForUpdates() { seen.atCheck = this.allowPrerelease; },
  };
  const webRequest = { onResponseStarted() {}, onBeforeRedirect() {}, onErrorOccurred() {} };
  const modules = {
    "electron-updater": { default: { autoUpdater } },
    electron: { session: { fromPartition: () => ({ webRequest }) } },
  };
  const lines = [];
  const updater = createUpdater({
    app: { isPackaged: true, getVersion: () => "1.0.0-rc.1" }, dialog: {}, ctx: {},
    shellLog: (line) => lines.push(line), load: async (name) => modules[name],
  });
  await updater.startUpdater({ isDestroyed: () => false, webContents: { send() {} } }, kitDir);
  assert.deepEqual(seen, { atFeed: false, atCheck: false }, lines.join("\n"));
  assert.equal(autoUpdater.allowPrerelease, false);
});

// The update window's notes in one language (owner, 2026-12-04): the new
// version's app/whats_new.json at its release tag, or a copy beside a test
// feed, and only what a window may show comes out of that file.
test("an update's notes file is the version's whats_new.json at its tag, and only its lists of lines are kept", async () => {
  const { releaseNotesUrl, notesByLanguage, nextUpdateState } = await import("./updater.js");
  const github = { provider: "github", owner: "stronghamjji", repo: "PersoDub" };
  const atTag = "https://raw.githubusercontent.com/stronghamjji/PersoDub/v0.8.7/app/whats_new.json";
  assert.equal(releaseNotesUrl(github, "0.8.7"), atTag, "no tag in the info: v<version>");
  assert.equal(releaseNotesUrl(github, "0.8.7", "v0.8.7"), atTag);
  assert.equal(releaseNotesUrl({ url: "https://example.com/app/desktop/" }, "1.3.0"), "https://example.com/app/desktop/release-notes-1.3.0.json");
  assert.equal(releaseNotesUrl({ url: "https://example.com/app/desktop" }, "1.3.0"), "https://example.com/app/desktop/release-notes-1.3.0.json");
  assert.deepEqual(notesByLanguage({ version: "1.3.0", notes: ["One.", " ", 7, "Two."], notes_ko: ["하나."], "notes_es-MX": ["Uno."],
                                     notes_x: "not a list", other: ["no"], notes_pt: [] }),
    { notes: ["One.", "Two."], notes_ko: ["하나."], "notes_es-MX": ["Uno."] });
  assert.equal(notesByLanguage({ version: "1.3.0" }), null);
  assert.equal(notesByLanguage("<html>not found</html>"), null);
  assert.equal(notesByLanguage({ notes: Array(50).fill("x".repeat(900)) }).notes.length, 20);
  assert.equal(notesByLanguage({ notes: ["x".repeat(900)] }).notes[0].length, 500);
  // Folded into the state only for the version it was read for.
  const found = nextUpdateState(null, "update-available", { version: "1.3.0", releaseNotes: "English\n한국어" });
  const withNotes = nextUpdateState(found, "release-notes", { version: "1.3.0", notes: { notes: ["One."] } });
  assert.deepEqual(withNotes.notesByLanguage, { notes: ["One."] });
  assert.equal(nextUpdateState(found, "release-notes", { version: "1.2.9", notes: { notes: ["Old."] } }), found);
  assert.equal(nextUpdateState(null, "release-notes", { version: "1.3.0", notes: { notes: ["One."] } }), null);
  // The download finishing keeps them.
  assert.deepEqual(nextUpdateState(withNotes, "update-downloaded", { version: "1.3.0" }).notesByLanguage, { notes: ["One."] });
});
