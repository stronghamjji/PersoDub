// Run with: node --test desktop/src/windowFactory.test.mjs
// BrowserWindow, the screen and the system browser are stand-ins.
import test from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createWindow, openExternally, paintFrame, placeWindowButtons } from "./windowFactory.js";
import { currentLanguage, useLanguage } from "./i18n.js";

const DESKTOP = join(dirname(fileURLToPath(import.meta.url)), "..");

function setup({ workArea = { width: 1440, height: 900 }, ctx = {}, platform = "darwin", inquiry } = {}) {
  const opened = [];
  const on = {};
  class BrowserWindow {
    constructor(options) {
      this.options = options;
      this.url = "";
      this.zooms = [];
      this.sent = [];
      this.historyCleared = 0;
      this.webContents = {
        on: (event, fn) => { on[event] = fn; },
        send: (channel, value) => this.sent.push([channel, value]),
        setWindowOpenHandler: (fn) => { on.windowOpen = fn; },
        getURL: () => this.url,
        setZoomLevel: (z) => this.zooms.push(z),
        navigationHistory: { clear: () => { this.historyCleared += 1; } },
      };
    }
    isDestroyed() { return false; }
    setWindowButtonPosition(at) { this.lights = at; }
    on(event, fn) { on[`win:${event}`] = fn; }
  }
  const win = createWindow({
    app: { isPackaged: true }, BrowserWindow, ctx, appDir: "/app", repo: "owner/PersoDub", locale: "ko", platform,
    inquiry,
    screen: { getPrimaryDisplay: () => ({ workAreaSize: workArea }) },
    shell: { openExternal: (url) => opened.push(url) },
  });
  // true when the window was kept from going to `url`
  const blocked = (url) => {
    let prevented = false;
    on["will-navigate"]({ preventDefault: () => { prevented = true; } }, url);
    return prevented;
  };
  return { win, on, opened, blocked };
}

test("the window opens at 1280 by 800, or at the screen's size when that is smaller", () => {
  const big = setup().win.options;
  assert.deepEqual([big.width, big.height, big.minWidth, big.minHeight], [1280, 800, 960, 640]);
  assert.equal(big.autoHideMenuBar, true, "no English File/Edit/View bar on Windows");
  const small = setup({ workArea: { width: 1100, height: 600 } }).win.options;
  assert.deepEqual([small.width, small.height, small.minWidth, small.minHeight], [1100, 600, 960, 600]);
  assert.deepEqual(big.webPreferences, { preload: join("/app", "preload.cjs"), contextIsolation: true, nodeIntegration: false,
    // A covered window's clocks are not slowed: a job's end is said on time.
    backgroundThrottling: false,
    // The page's GitHub links follow the app's repository (preload.cjs repo).
    // ...and Auto's language follows the computer's (preload.cjs locale).
    // ...and the page is told which system it is on (preload.cjs platform).
    // ...and the name the app shows (preload.cjs name).
    additionalArguments: ["--persodub-repo=owner/PersoDub", "--persodub-locale=ko", "--persodub-platform=darwin",
      "--persodub-name=PersoDub"] });
  assert.equal(big.title, "PersoDub", "the window's title is the app's, not each page's");
});

test("the window is PersoDub whatever its page is called, and tells the page its name", () => {
  const { win, on } = setup({ platform: "win32" });
  assert.equal(win.options.title, "PersoDub");
  let kept = false;
  on["win:page-title-updated"]({ preventDefault: () => { kept = true; } });
  assert.ok(kept, "a page's own title does not replace it");
  const args = win.options.webPreferences.additionalArguments;
  assert.ok(args.includes("--persodub-name=PersoDub"));
});

// Send feedback is the inquiry form only when the build has somewhere to
// send an inquiry (main.js, src/edition.js BUILD_KEYS); the page is told so.
test("the page is told when the build can send an inquiry, and not otherwise", () => {
  assert.ok(setup({ inquiry: true }).win.options.webPreferences.additionalArguments.includes("--persodub-inquiry=1"));
  assert.ok(!setup().win.options.webPreferences.additionalArguments.some((a) => a.startsWith("--persodub-inquiry")));
});

// Windows hung its white system title bar over the dark app, with the app's own
// 36px bar right under it (W26, 2026-10-14). There the system bar is hidden and
// the window's three buttons are drawn over the page's bar in the app's colours.
// The Mac's system bar went too (2026-10-21): its lights sit in the page's 36px
// bar, centred in its height. Linux keeps the system's.
test("Windows draws its buttons over the page's bar, the Mac's lights sit centred in it, Linux keeps the system's", () => {
  const win = setup({ platform: "win32" }).win.options;
  assert.equal(win.titleBarStyle, "hidden");
  // Light by default (owner, 2026-11-24), dark when the page last picked it.
  assert.deepEqual(win.titleBarOverlay, { color: "#ffffff", symbolColor: "#0f131d", height: 36 });
  assert.equal(setup({ platform: "win32" }).win.options.backgroundColor, "#ffffff");
  const dark = setup({ platform: "win32", ctx: { theme: "dark" } }).win.options;
  assert.deepEqual(dark.titleBarOverlay, { color: "#16191f", symbolColor: "#ededf0", height: 36 });
  assert.equal(dark.backgroundColor, "#16191f");
  assert.equal(win.trafficLightPosition, undefined);
  assert.ok(win.webPreferences.additionalArguments.includes("--persodub-platform=win32"));
  const mac = setup({ platform: "darwin" }).win.options;
  assert.equal(mac.titleBarStyle, "hiddenInset");
  assert.deepEqual(mac.trafficLightPosition, { x: 12, y: 10 });
  assert.equal(mac.titleBarOverlay, undefined);
  assert.ok(mac.webPreferences.additionalArguments.includes("--persodub-platform=darwin"));
  const linux = setup({ platform: "linux" }).win.options;
  assert.equal(linux.titleBarStyle, undefined);
  assert.equal(linux.trafficLightPosition, undefined);
});

// With the system bar gone on Windows and the Mac, the page has to say what the
// window is moved by. The app's page marks its top bar (static/css/app.css, by the
// data-platform the preload stamps on the page); the bundled screens, which
// have no bar, take a strip along their top edge.
test("the preload stamps the system on the page, and the bundled screens can be dragged by their top edge", () => {
  const preload = readFileSync(join(DESKTOP, "preload.cjs"), "utf8");
  assert.match(preload, /const PLATFORM_ARG = "--persodub-platform=";/);
  assert.match(preload, /document\.documentElement\.dataset\.platform = platform;/);
  for (const name of ["loading", "installing", "not-installed", "error"]) {
    const html = readFileSync(join(DESKTOP, "screens", `${name}.html`), "utf8");
    assert.match(html, /\.drag \{ position: fixed; top: 0; left: 0; right: 0; height: 36px; -webkit-app-region: drag; \}/, name);
    assert.match(html, /<div class="drag"><\/div>/, name);
  }
});

test("each page load starts at 100% once per place, and hears the update's state again", () => {
  const ctx = { updateState: null };
  const { win, on } = setup({ ctx });
  win.url = "file:///app/screens/loading.html";
  on["did-finish-load"]();
  assert.deepEqual(win.zooms, [0]);
  assert.deepEqual(win.sent, [], "no update known yet");
  ctx.updateState = { version: "0.7.2", phase: "downloading", pct: 10 };
  win.url = "http://127.0.0.1:5001/";
  on["did-finish-load"]();
  on["did-finish-load"]();   // the same page again: the zoom the person chose stays
  assert.deepEqual(win.zooms, [0, 0]);
  assert.deepEqual(win.sent, [["shell:update-state", ctx.updateState], ["shell:update-state", ctx.updateState]]);
});

test("a page never opens a window of its own; an http(s) link goes to the user's browser instead", () => {
  const { on, opened } = setup();
  for (const url of ["https://perso.ai/pricing", "http://example.com/", "file:///etc/hosts", "persodub://x"]) {
    assert.deepEqual(on.windowOpen({ url }), { action: "deny" });
  }
  assert.deepEqual(opened, ["https://perso.ai/pricing", "http://example.com/"]);
});

test("the window moves only between the app's own pages; anything else goes to the browser", () => {
  const ctx = { engines: null };
  const { win, opened, blocked } = setup({ ctx });
  // Before the engines are up, only the bundled screens are the app's own.
  assert.equal(blocked("http://127.0.0.1:5001/"), true);
  ctx.engines = { url: "http://127.0.0.1:5001" };
  win.url = "http://127.0.0.1:5001/";
  assert.equal(blocked("http://127.0.0.1:5001/"), false, "the same page");
  assert.equal(blocked("http://127.0.0.1:5001/?project=1"), false, "the app's own origin");
  assert.equal(blocked("file:///app/screens/error.html"), false, "a bundled screen");
  assert.equal(blocked("http://127.0.0.1:5001@evil.com/"), true, "another host behind the app's address");
  assert.equal(blocked("https://example.com/"), true);
  assert.equal(blocked("not a url"), true);
  assert.deepEqual(opened, ["http://127.0.0.1:5001/", "http://127.0.0.1:5001@evil.com/", "https://example.com/"]);
});

test("only http(s) is ever handed to the system", () => {
  const opened = [];
  for (const url of ["https://a.example/", "HTTP://b.example/", "mailto:team@example.com?subject=x", "file:///x", "ftp://c.example/", "javascript:alert(1)"]) {
    openExternally({ openExternal: (u) => opened.push(u) }, url);
  }
  assert.deepEqual(opened, ["https://a.example/", "HTTP://b.example/"]);
});

test("each page load reads the language off kit.env again, so a language saved in Settings reaches the shell's dialogs at once", () => {
  const kitDir = mkdtempSync(join(tmpdir(), "persodub-lang-"));
  writeFileSync(join(kitDir, "kit.env"), "PERSODUB_LANG=ko\n");
  useLanguage({ osLocale: "en-US", kitDir });
  assert.equal(currentLanguage(), "ko");
  const { on } = setup({ ctx: { kitDir } });
  writeFileSync(join(kitDir, "kit.env"), "PERSODUB_LANG=en\n");   // Settings saved English; the page starts again
  on["did-finish-load"]();
  assert.equal(currentLanguage(), "en");
  writeFileSync(join(kitDir, "kit.env"), "PERSODUB_LANG=auto\n");
  on["did-finish-load"]();
  assert.equal(currentLanguage(), "en", "auto on an English computer");
  // No kit known yet (the loading screen before boot): nothing to read, nothing changes.
  useLanguage({ kitDir });
  setup({ ctx: {} }).on["did-finish-load"]();
  assert.equal(currentLanguage(), "en");
});

// The window has no chrome, and the keys a browser's chrome answers did their
// work here all the same: Cmd/Ctrl+W quit the app with no warning (2026-11-05).
test("the close, reload, tools and zoom keys are swallowed before the page or a menu sees them", () => {
  for (const platform of ["darwin", "win32"]) {
    const { on } = setup({ platform });
    const press = (input) => { let prevented = false; on["before-input-event"]({ preventDefault: () => { prevented = true; } }, { type: "keyDown", ...input }); return prevented; };
    const mod = platform === "darwin" ? { meta: true } : { control: true };
    assert.equal(press({ key: "w", ...mod }), true, `${platform}: close`);
    assert.equal(press({ key: "r", ...mod }), true, `${platform}: reload`);
    assert.equal(press({ key: "-", ...mod }), true, `${platform}: zoom out`);
    assert.equal(press({ key: "c", ...mod }), false, `${platform}: copy still types`);
  }
});

// A Back of any kind returned to the loading screen with the boot long
// finished, and nothing moved the user on again (2026-11-05).
test("each page that lands clears the history behind it, so there is nothing to go back to", () => {
  const { win, on } = setup();
  on["did-navigate"]();
  on["did-navigate"]();
  assert.equal(win.historyCleared, 2);
});

// The sun/moon switch repaints the frame now; on Windows the title bar's
// buttons too, on the Mac there is no overlay to repaint.
test("paintFrame repaints the frame, and the Windows title bar only on Windows", () => {
  const calls = [];
  const win = { isDestroyed: () => false, setBackgroundColor: (c) => calls.push(["bg", c]),
                setTitleBarOverlay: (o) => calls.push(["bar", o]) };
  paintFrame(win, "dark", "win32");
  assert.deepEqual(calls, [["bg", "#16191f"], ["bar", { color: "#16191f", symbolColor: "#ededf0" }]]);
  calls.length = 0;
  paintFrame(win, "light", "darwin");
  assert.deepEqual(calls, [["bg", "#ffffff"]]);
  paintFrame(null, "dark", "win32");
});

// The work screens' bar is Perso's 68 and Home's is 36. Windows' buttons are
// drawn the height of the bar the page says it shows. The Mac's three lights
// stood centred in the tall bar for a morning (2026-11-26) and the back arrow
// beside them read as pointing at Close: they keep a row of their own at the
// top now, and the page puts its bar under it (owner, 2026-11-26).
test("placeWindowButtons draws Windows' buttons the height of the bar the page shows, and leaves the Mac's lights in their row", () => {
  const calls = [];
  const win = { isDestroyed: () => false, setWindowButtonPosition: (at) => calls.push(["lights", at]),
                setTitleBarOverlay: (o) => calls.push(["bar", o]) };
  placeWindowButtons(win, 68, "darwin");
  placeWindowButtons(win, 36, "darwin");
  placeWindowButtons(win, 68, "win32");
  // Only the two bars there are, whatever a page sends.
  placeWindowButtons(win, 9999, "win32");
  placeWindowButtons(win, "68", "darwin");
  placeWindowButtons(win, 68, "linux");
  placeWindowButtons(null, 68, "darwin");
  assert.deepEqual(calls, [["bar", { height: 68 }], ["bar", { height: 36 }]]);
});

// The boot screens have the short bar and say nothing: a page that
// lands starts from it, so a tall bar's place is never left behind.
test("each page that lands starts with Windows' buttons the short bar's height", () => {
  const { win, on } = setup({ platform: "win32" });
  const bars = [];
  win.setTitleBarOverlay = (o) => bars.push(o);
  placeWindowButtons(win, 68, "win32");
  on["did-navigate"]();
  assert.deepEqual(bars, [{ height: 68 }, { height: 36 }]);
});
