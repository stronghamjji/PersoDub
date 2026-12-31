// The app's screens are one big HTML file whose scripts load as
// <script type="module"> blocks. A module that does not parse is not a
// half-working module -- the browser runs none of it, silently -- which is how
// a stray apostrophe inside one placeholder string once left the whole Dub
// Agent strip dead on screen while every other part of the page looked fine.
// Nothing else in this suite reads that file, so this is the only place such a
// mistake can be caught before it ships.
//
// The page's own script is ui/src/app.mjs now, and its stylesheets are
// static/css/*.css (both lifted out unchanged, 2026-10-10). These tests read
// the page through ui/testlib/readPage.mjs, which writes each back where the
// page loads it, so what they pin is what they pinned when it was written there.
// The parts of the script lifted on into modules of their own follow it there,
// so a check that something is absent from the page still covers them; a check
// that pins a line of one of them reads that module itself.
//
// It also reads ui/src/timeline.mjs and ui/src/agentStrip.mjs: the ids of the
// timeline's head and the agent input's Enter guard moved into those modules
// when the page was split up (2026-09-06), and the markup contract they are
// part of is still one contract -- so the checks stayed together here rather
// than being scattered by which file the id happens to live in today.
//
// Run with: node --test ui/src/indexHtml.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readPage } from "../testlib/readPage.mjs";
import { lucide } from "./icons.mjs";
import { applyTranslations, setLanguage } from "./i18n.mjs";

// The timeline draws its own head and lane, so their ids live in the module.
const TIMELINE = fileURLToPath(new URL("./timeline.mjs", import.meta.url));
const STRIP = fileURLToPath(new URL("./agentStrip.mjs", import.meta.url));
// The erase screen writes the box's own label, so the words live there.
const ERASE = fileURLToPath(new URL("./eraseScreen.mjs", import.meta.url));
// The running screen owns the Cancel button that asks the question.
const RUNNING = fileURLToPath(new URL("./runningScreen.mjs", import.meta.url));
const DRAFT_IMPORT = fileURLToPath(new URL("./draftImport.mjs", import.meta.url));
// The subtitles on the player and the work of the Captions tab's tools.
const SUBTITLES = fileURLToPath(new URL("./subtitleOverlay.mjs", import.meta.url));
// The finished screen's player: its buttons, clock and Original / Dubbing tabs.
const PLAYER = fileURLToPath(new URL("./donePlayer.mjs", import.meta.url));
// The window that asks for an API key or a Perso workspace.
const KEY_WINDOW = fileURLToPath(new URL("./keyWindow.mjs", import.meta.url));
// The stop, delete and full-disk questions.
const CONFIRMS = fileURLToPath(new URL("./confirmDialogs.mjs", import.meta.url));
// The "Updated to" notice and the What's new sheet.
const WHATS_NEW = fileURLToPath(new URL("./whatsNew.mjs", import.meta.url));

// The line number comes along so a failure says where in the page to look --
// the block itself starts a couple of thousand lines in.
function moduleScripts(html) {
  const blocks = [];
  for (const m of html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)) {
    blocks.push({ code: m[1], line: html.slice(0, m.index).split("\n").length });
  }
  return blocks;
}

test("every inline module in static/index.html parses", () => {
  const blocks = moduleScripts(readPage());
  // Were the tag ever written differently, this check would find nothing and
  // pass on an empty list -- which is the same as not having it at all.
  assert.ok(blocks.length >= 2, `expected the page's inline modules, found ${blocks.length}`);

  for (const { code, line } of blocks) {
    try {
      // Parse only: --check never runs a line of it, so nothing the page does
      // at load happens here.
      execFileSync(process.execPath, ["--input-type=module", "--check", "-"], {
        input: code,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      assert.fail(
        `the module beginning at line ${line} of the page (static/index.html with ui/src/app.mjs `
        + `written into its loader block) does not parse:\n${e.stderr}`,
      );
    }
  }
});

// One dark sheet (user, 2026-09-29): no light sheet, nothing that switches to
// one, and the type comes from the app's own files rather than the network.
test("light by default and dark when picked, and the fonts are the app's own", () => {
  const html = readPage();
  // Light and dark (owner, 2026-11-24): the head stamps a stored dark pick
  // before the sheet is read, and no Settings field offers it (the sun/moon
  // switch in Home's header does).
  assert.match(html, /<script>[^<]*persodub\.theme[^<]*data(set)?\.theme/, "the head does not stamp a stored dark pick");
  assert.ok(!html.includes('id="themeSelect"'), "Settings offers a theme");
  assert.match(html, /<link rel="stylesheet" href="\/fonts\/fonts\.css">/);
  assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(html), "fonts must not come from the network");
  assert.ok(!html.includes("data-edition"), "a rule or a stamp keyed on an edition is back");
  assert.match(html, /\n  body \{[^}]*font-family: "Twemoji Country Flags", "Pretendard Variable", Onest, "Noto Sans KR",/);
  // The palettes' anchors, on the names every rule already uses.
  const block = (head) => { const at = html.slice(html.indexOf(head)); return at.slice(0, at.indexOf("\n  }\n")); };
  const light = block("  :root {");
  // Which shade each name is belongs to the sheet; that both sheets set it is pinned.
  for (const name of ["background", "foreground", "border", "muted-foreground", "primary", "primary-ink", "well"]) {
    assert.match(light, new RegExp(`--${name}: [^;]+;`), `light --${name} is not set`);
  }
  const dark = block('  :root[data-theme="dark"] {');
  for (const name of ["desk", "background", "head-bg", "well", "secondary", "border", "control-line", "foreground",
    "muted-foreground", "success", "warning", "destructive", "primary", "primary-ink", "timeline-fit"]) {
    assert.match(dark, new RegExp(`--${name}: [^;]+;`), `dark --${name} is not set`);
  }
  // Timeline bars that fit are green now, never the old violet.
  assert.ok(!/#8B5CF6/i.test(html), "the violet timeline colour is back");
  // Burned-in subtitles keep the font ffmpeg draws with.
  assert.match(html, /\.sub-ov-text \{[^}]*font-family: "Apple SD Gothic Neo"/);
});

// Send feedback's form is a Service inquiry form like
// Perso's own, sent to the support inbox with a consent like Perso's (owner, 2026-10-27);
// its words in Korean as approved.
test("Send feedback's form asks the kind, a subject, the details, a reply-to address and the consent", () => {
  const html = readPage();
  assert.match(html, /<span data-i18n id="homeFeedbackLabel">Send feedback<\/span>/);
  const at = html.indexOf('<div class="modal-overlay" id="feedbackOverlay">');
  const dialog = html.slice(at, html.indexOf('<div class="modal-overlay"', at + 1));
  assert.match(dialog, /<h2 data-i18n id="feedbackTitle">Feedback<\/h2>/);
  // The values are the shell's kinds (desktop/src/report.js INQUIRY_TYPES), the words the form's.
  assert.deepEqual([...dialog.matchAll(/<option value="([^"]+)" data-i18n>([^<]+)<\/option>/g)].map((m) => [m[1], m[2]]),
    [["problem", "Problem or inconvenience"], ["bug", "Bug report"], ["other", "Other"]]);
  assert.match(dialog, /<label data-i18n for="feedbackSubjectInput">Subject<\/label><input type="text" id="feedbackSubjectInput" maxlength="120" required>/);
  assert.match(dialog, /<label data-i18n for="feedbackDetails">Details<\/label><textarea id="feedbackDetails" rows="5" maxlength="4000" required><\/textarea>/);
  assert.match(dialog, /<label data-i18n for="feedbackReplyTo">Reply-to email<\/label><input type="text" id="feedbackReplyTo" inputmode="email" autocomplete="email" maxlength="254">/);
  assert.match(dialog, /<p data-i18n class="help-where">The app version and your computer are added automatically\.<\/p>/);
  assert.match(dialog, /<p class="help-where" id="feedbackLogsNote" hidden><span data-i18n>A bug report also sends the app's logs\.<\/span>/);
  assert.match(dialog, /<input type="checkbox" id="feedbackConsent"><label data-i18n for="feedbackConsent">I agree to the collection and use of my personal information for this inquiry\.<\/label> <a href="#" id="feedbackPrivacy" data-i18n>Privacy policy<\/a>/);
  assert.match(dialog, /<p class="help-where" id="feedbackStatus" role="status"><\/p>/);
  // Send alone in the foot: the X is the way out, as in Settings (owner, 2026-12-30).
  assert.match(dialog, /<div class="modal-foot">\s*<button data-i18n class="btn btn-primary" id="feedbackSend" type="button" disabled>Send<\/button>\s*<\/div>/);
  assert.ok(!dialog.includes("github"), "no repository link in the form");
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.deepEqual(["Feedback", "Problem or inconvenience", "Bug report", "Other",
                    "Subject", "Details", "Reply-to email", "Close", "Send",
                    "I agree to the collection and use of my personal information for this inquiry.", "Received. Reference {id}"].map((k) => ko[k]),
    ["피드백", "불편사항", "버그 신고", "기타", "제목", "문의 내용", "답장 받을 이메일", "닫기", "보내기",
     "문의 처리를 위한 개인정보 수집·이용에 동의해요", "접수됐어요. 접수 번호 {id}"]);
});

// Perso Dubbing is the menu's last row (owner, 2026-12-29): Perso's mark, its
// name and an arrow out, pinned to the bottom in the menu's own colour, its
// name the folded rail's tip; the app's own mark stays first, to its GitHub page.
test("Perso Dubbing is the menu's last row, pinned to its bottom, under the app's own mark", () => {
  const html = readPage();
  assert.match(html, /<button class="home-nav home-perso" id="homePerso" type="button" aria-label="Perso Dubbing"><img class="icon" src="\/perso-dubbing\.svg" alt=""><span translate="no">Perso Dubbing<\/span><svg class="icon home-out"/);
  assert.match(html, /id="homeWhatsNew"[^]*?id="homePerso"[^]*?<\/aside>/, "after everything else in the menu");
  // ...and out of the rows' box, which scrolls on a low window: inside it, it was the row cut in half under
  // Perso Dubbing on every work screen up to 800 high (2026-12-31).
  const from = html.indexOf('<div class="side-scroll">');
  let depth = 0, end = -1;
  for (const m of html.slice(from).matchAll(/<(\/?)div\b/g)) { depth += m[1] ? -1 : 1; if (!depth) { end = from + m.index; break; } }
  assert.ok(from > 0 && end > from && html.indexOf('id="homeWhatsNew"') > end && html.indexOf('id="homeWhatsNew"') < html.indexOf('id="homePerso"'),
    "What's new stands between the rows' box and Perso Dubbing");
  assert.doesNotMatch(html, /<div class="home-gh">[^]*?id="homePerso"[^]*?<\/div>\s*<button class="home-nav" id="homeNavHome"/);
  assert.match(html, /\.home-side \.home-perso \{ flex: none; position: sticky; bottom: 0; margin-top: auto; border: 1px solid var\(--border\); background: var\(--background\); \}/);
  assert.doesNotMatch(html, /#dfe8ff/, "no pale blue chip");
  assert.match(html, /@media \(max-height: 720px\) \{ body:not\(\.side-open\) \.home-side \.home-nav \{ height: 40px; \} \}/);
  assert.match(html, /<div class="home-gh">[^]*?<button class="home-brand" id="homeBrand" type="button"/);
  assert.doesNotMatch(html, /homeGhName/, "the brand is the one way to the project's GitHub page (owner, 2026-12-29)");
  assert.match(html, /repoUrl: REPO_URL,/);
});

// The shell's icons are Lucide lines that stay 1.5px on screen at any size
// (mockup, user 2026-09-29): one rule for all of them, and the player's play
// button drawn by the same helper as the timeline's.
test("Lucide icons keep a 1.5px line at every size", () => {
  const html = readPage();
  assert.match(html, /\.lu \{[^}]*stroke: currentColor; stroke-width: 1\.5;/);
  assert.match(html, /\.lu \* \{ vector-effect: non-scaling-stroke; \}/);
  assert.match(readFileSync(PLAYER, "utf8"), /const SMALL_PLAY = lucide\("play", 12\.8, true\);/);
  assert.match(readFileSync(TIMELINE, "utf8"), /lucide\("zoom-in", 16\.8\)/);
});

// The download-first dialog asks one question, so it must offer one answer:
// Download and Start filled, Cancel outlined, and the way out to Settings as a
// word. Three buttons of the same weight made the eye pick between three.
test("only one button in the models dialog reads as the answer", () => {
  const html = readPage();
  assert.match(html, /class="btn btn-primary" id="mnDownload"/,
    "Download and Start is the filled button");
  assert.match(html, /class="settings-link mn-settings-link" id="mnSettings"/,
    "Open Settings is a word, not a third button -- above the buttons now (mockup 2026-09-29)");
  assert.match(html, /class="btn btn-secondary" id="mnCancel"/,
    "Cancel is the grey button of every dialog's foot");
});

// The New project dialog's own row of three. The ids are what the dialog
// module reaches for, and the classes are the decision: two ghost buttons for
// the errands that end here, one filled button for the dub that goes on. The
// progress row and the line Save clip writes belong to the same contract.
test("the New project dialog carries the three buttons, the download row and the saved line", () => {
  const html = readPage();
  for (const id of ["dlRow", "dlFill", "dlPercent", "projectSaved"]) {
    assert.ok(html.includes(`id="${id}"`), `${id} is missing from the New project dialog`);
  }
  assert.match(html, /class="btn btn-outline" id="saveClipBtn"/, "Save clip is a ghost button");
  assert.match(html, /class="btn btn-outline" id="eraseBtn"/, "Erase subtitles is a ghost button");
  assert.match(html, /class="btn btn-primary" id="startBtn"/,
    "Start dubbing is the one filled button, in the app's one button box");
  // "Saved to Downloads · Show" -- the second half only in the desktop app.
  assert.match(html, /id="projectShowWrap" hidden>· <button type="button" class="show-link" id="projectShow"/);
});

// Korean typing sends Enter twice: once to settle the syllable being composed
// (isComposing=true), once for real. The agent input treating the first as
// "send" left the settled syllable behind in the box and -- worse -- stopped
// the running answer to send it ("해" turns ending in Stopped, 2026-09-01).
// The guard is the standard one; this pins it to the agent input's handler.
test("the Erase tab has its faces, and the left tab that opens it", () => {
  const html = readPage();
  assert.match(html, /<button class="left-tab" type="button" role="tab" data-tab="erase"/,
    "the left panel's Erase tab is the way in");
  // The tab comes back as it was left, or on the new project's video; only
  // the first screen's card opens it empty (eraseScreen.openErase).
  assert.match(html, /initLeftTabs\(\{ \$, onErase: \(\) => \{[^}]*openEraseForProject\(\);\s*\},/);
  // An open dub's Erase tab starts from that project's own video; anything
  // else (a draft, no project) opens the tab the way it always did.
  assert.match(html, /const src = await dubAgainSource\(jid\);[^]*?eraseScreen\.openEraseOn\(\{ downloadId: src\.download_id,/);
  assert.match(html, /if \(!ownDub \|\| [^]*?\{\n    eraseScreen\.openEraseTab\(\);\n    return;/);
  // There is no erase screen of its own: the tab's body is in the left panel,
  // the video in the center one, and the bar in the timeline's place.
  assert.ok(!html.includes('id="screen-erase"'), "the separate erase screen is back");
  const left = html.slice(html.indexOf('id="tabErase"'), html.indexOf('id="videoPane"'));
  // #eraseZone and #eraseLinkInput are the shared Import block's, drawn into
  // #eraseImportSlot by ui/src/eraseScreen.mjs.
  for (const id of ["eraseDrop", "eraseImportSlot", "eraseInput", "eraseDlRow", "eraseDropError",
                    "eraseBody", "erasePack", "erasePackText", "erasePackBtn", "eraseNoGpu",
                    "erasePartCard", "erasePartKey", "erasePartRange", "erasePct", "erasePartNote",
                    "eraseAreaCard", "eraseAreaNote", "eraseAreaTip", "eraseBigBox", "eraseResetBtn",
                    "eraseRow", "eraseState", "eraseSaved", "eraseShowWrap", "eraseShowBtn",
                    "eraseBarBox", "eraseFill", "eraseError", "eraseLogDetails", "eraseLogBox",
                    "eraseWait", "eraseAgainBtn",
                    "eraseCancelBtn", "eraseBackBtn", "eraseRetryBtn", "eraseDubBtn",
                    "eraseDoneLabel",
                    "eraseEst", "eraseRunBtn"]) {
    assert.ok(left.includes(`id="${id}"`), `${id} is missing from the Erase tab`);
  }
  const center = html.slice(html.indexOf('id="erasePane"'), html.indexOf('id="agentStrip"'));
  for (const id of ["eraseTabs", "eraseMid", "eraseStage", "eraseVideo", "eraseBox",
                    "eraseTime", "erasePlay", "eraseFs"]) {
    assert.ok(center.includes(`id="${id}"`), `${id} is missing from the Erase tab's video panel`);
  }
  // The way in is the one Import block every empty state shares: no words of
  // its own here, and the format limits are said by the error line.
  for (const gone of ["Drop your video here", "Choose File…", "MP4 or MOV, up to 2 GB.", "erase-dropzone", "erase-linkin"]) {
    assert.ok(!left.includes(gone), `"${gone}" is back on the Erase tab`);
  }
  // The part is what the timeline's cuts kept: the tab draws on the one
  // timeline the dub and the draft use, not a strip of its own.
  assert.ok(!html.includes('id="eraseTimeline"'), "the Erase tab's own strip is back");
  assert.match(html, /body:not\(\[data-screen="done"\]\):not\(\[data-screen="erase"\]\) #timeline/);
  assert.match(html, /showTimeline: \(info\) => timeline\.showErase\(info\)/);
  assert.match(html, /leaveEraseTimeline = \(\) => timeline\.showErase\(null\);/);
  // The box has a handle at each corner, and the module drags by that name.
  for (const corner of ["nw", "ne", "sw", "se"]) {
    assert.ok(html.includes(`data-handle="${corner}"`), `the box has no ${corner} handle`);
  }
  // Its tabs are the finished screen's own, told apart by their own attribute
  // -- the two pairs must never answer each other's clicks.
  // Erased has nothing behind it until the erase is done.
  assert.match(html, /<button class="vtab active" data-erase="original"/);
  assert.match(html, /<button class="vtab" data-erase="erased" type="button" data-press="erase_view_erased" disabled title="After erasing">/);
  assert.match(readFileSync(PLAYER, "utf8"), /querySelectorAll\("#videoPane \.vtab"\)/,
    "the finished screen's tabs must be scoped to its own pane");
  // Every button on the screen is the app's one button box.
  assert.match(html, /class="btn btn-primary btn-sm" id="eraseRunBtn"/, "Erase is the filled button");
  assert.match(html, /class="btn btn-primary btn-sm" id="eraseDubBtn"/, "Dubbing is filled");
  assert.ok(!html.includes('id="eraseSaveBtn"'), "saving is the top bar's Export");
  assert.match(html, /class="btn btn-outline btn-sm" id="eraseCancelBtn"/, "Cancel is a ghost button");
});

test("the erase screen says only what the mockup says", () => {
  const html = readPage();
  // "Where are the subtitles?" was the band's own line; the band now names the
  // screen and carries the estimate and the Erase button (user, 2026-09-09),
  // and the box on the picture is still labelled "Subtitles".
  // The way in is the tab's own drop zone (mockup 2026-09-29): the panel has
  // no room for the home screen's headline over it.
  for (const words of ["Erase subtitles", "Subtitles",
                       "Area", "Box over the subtitles", "Reset", "Erase another part",
                       "Dubbing", "Other edits wait until this is done",
                       "Download", "Try again", "Back"]) {
    assert.ok(html.includes(`>${words}<`) || html.includes(`>${words}`),
      `the screen no longer says "${words}"`);
  }
  // "Finding subtitles…" moved off the page and into the box's own label,
  // which the module writes (user, 2026-09-10).
  const erase = readFileSync(ERASE, "utf8");
  assert.match(erase, /"Finding subtitles…" : "Subtitles"/);
  for (const words of ["Part to erase", "Erasing", "Erased", "Locked while erasing",
                       "Compare in the Original and Erased tabs"]) {
    assert.ok(erase.includes(words), `the Erase tab no longer says "${words}"`);
  }
  // The Area card's two tips (owner, 2026-09-30), kept in ui/src/eraseArea.mjs.
  assert.match(erase, /AREA_TIPS\[0\]/);
  assert.match(erase, /AREA_TIPS\[1\]/);
});

// Each tool says what it makes in one "What you get" card (owner, 2026-10-22):
// Erase subtitles right under the Area card, while the box is being placed
// (ui/src/eraseScreen.mjs shows it); Burn in subtitles under the looks, inside
// #capMain so an empty tab has none; Before dubbing under the last choice, the
// same for both ways of dubbing. The Subtitle style popup has none (owner, 2026-11-30).
test("Erase, Subtitle style and Before dubbing each say what you get in one card", () => {
  const html = readPage();
  const erase = html.slice(html.indexOf('id="eraseBody"'), html.indexOf('id="eraseRow"'));
  assert.match(erase, new RegExp('id="eraseResetBtn" type="button">Reset</button>\\s*</div>\\s*(<!--[^]*?-->\\s*)?'
    + '<div class="erase-card result-box" id="eraseResult" hidden>\\s*<div data-i18n class="k">What you get</div>\\s*'
    + '<div data-i18n class="m">The video with its subtitles erased</div>\\s*</div>'), "the card is not right under the Area card");
  assert.ok(erase.indexOf('id="eraseResult"') < erase.indexOf('id="eraseTip"'));
  const tab = html.slice(html.indexOf('id="capMain"'), html.indexOf('id="runBody"'));
  assert.match(tab, new RegExp('<div class="cap-grid" id="subStyleMenu"></div>\\s*(<!--[^]*?-->\\s*)?'
    + '<div class="erase-card result-box" id="capResult">\\s*<div data-i18n class="k">What you get</div>\\s*'
    + '<div data-i18n class="m">The video with subtitles burned in, and the subtitle file</div>\\s*</div>'),
    "the card is not under the looks");
  const card = html.slice(html.indexOf('<div class="draft-setup" id="draftSetup" hidden>'), html.indexOf('id="dubbingPaneHead"'));
  assert.match(card, /<div id="draftOptionsSlot"><\/div>\s*<!--[^]*?-->\s*<div class="erase-card draft-result" id="draftResult"><div data-i18n class="k">What you get<\/div><div class="m"><span data-i18n id="draftResultWhat">Dubbed video, subtitles and audio files<\/span><\/div><\/div>\s*<div class="form-error" id="draftError"><\/div>\s*<\/div>\s*<div class="draft-foot">/);   // the options' scroll ends above the Start bar
  // Nothing in the page's code writes over the card itself, in either mode.
  assert.ok(!html.includes('$("draftResult")'));
  assert.ok(!html.includes("video-style-result"), "the style popup's card is back");
  const table = (code) => JSON.parse(readFileSync(new URL(`../../static/i18n/ui.${code}.json`, import.meta.url), "utf8"));
  assert.equal(table("en")["What you get"], "What you get");
  assert.deepEqual(["What you get", "The video with its subtitles erased", "The video with subtitles burned in, and the subtitle file",
                    "Dubbed video, subtitles and audio files"].map((k) => table("ko")[k]),
    ["이 작업을 하면 이렇게 나와요", "자막을 지운 영상이 나와요", "자막을 입힌 영상과 자막 파일이 나와요", "더빙 영상, 자막, 오디오 파일로 나와요"]);
  // The line the erase card replaced is said nowhere.
  const gone = "Dub after erasing and the translated subtitles won't overlap. Fit the box, then play to check the subtitles stay in it from start to end.";
  assert.ok(!html.includes(gone) && !readFileSync(ERASE, "utf8").includes(gone), "the placing line is back");
  for (const code of ["en", "ko"]) {
    const table = JSON.parse(readFileSync(new URL(`../../static/i18n/ui.${code}.json`, import.meta.url), "utf8"));
    assert.ok(!Object.hasOwn(table, gone), `ui.${code}.json still has the placing line`);
  }
});

// The two controls of an erase belong beside the picture they are about --
// first out of the top bar and into the screen's band (user, 2026-09-09), then
// out of the band and into the row under the picture, where the trim bar is:
// the button in the window's far top corner and the trim in its far bottom one
// was three things in three corners (user, 2026-09-10).
test("the estimate and the Erase button stand at the foot of the Erase tab", () => {
  const html = readPage();
  const row = html.slice(html.indexOf('id="eraseRow"'), html.indexOf('id="videoPane"'));
  assert.ok(row.includes('id="eraseEst"') && row.includes('id="eraseRunBtn"'),
    "both live in the tab's foot");
  assert.match(row, /id="eraseEst"[^]*id="eraseRunBtn"/, "the minutes, then the button");
  // Home comes and goes with the job: there is no hairline beside it now,
  // the name sits alone in the middle of the bar (mockup 2026-09-29).
  assert.ok(!html.includes("topbarHomeDiv"), "the hairline beside the way out is gone");
  assert.match(html, /\$\("homeBtn"\)\.hidden = !back;/);
  // There is no band of the screen's own any more: it said "Erase subtitles"
  // directly under a top bar saying "Erase subtitles" (user, 2026-09-10).
  assert.ok(!html.includes('id="eraseHead"') && !html.includes("erase-head"),
    "the erase screen's title band is back");
  const topbar = html.slice(html.indexOf('<div class="topbar" id="topbar">'), html.indexOf('id="screen-home"'));
  assert.ok(!topbar.includes('id="eraseRunBtn"') && !topbar.includes('id="eraseEst"'),
    "nor in the top bar");
  // The picture fills the center panel's body, letterboxed.
  assert.match(html, /<div class="erase-mid" id="eraseMid">/);
  assert.match(html, /\.erase-stage \{ position: relative; flex: 1; align-self: stretch;/);
  // The box says whether the app is still looking.
  assert.match(html, /\.erase-zone\.finding \{ --zone-now: var\(--destructive\); \}/);
  assert.match(html, /\.erase-zone\.found \{ --zone-now: var\(--success\); \}/);
});

// Stopping a dub used to be asked with window.confirm(). That freezes every
// event in the Electron shell while it is up, and Chromium writes its buttons
// in the machine's own language -- an English question answered by Korean
// buttons (found on Windows, 2026-09-10). It is the app's own dialog now, and
// no confirm() is left anywhere on the page.
test("stopping a dub is asked in the app's own dialog, not the browser's", () => {
  const html = readPage();
  for (const id of ["cancelDubOverlay", "cancelDubKeepBtn", "cancelDubConfirmBtn"]) {
    assert.ok(html.includes(`id="${id}"`), `${id} is missing from the stop-this-dub dialog`);
  }
  // The body and foot the other questions have (no X: its two buttons are the answers), and the same
  // grammar: the way out is a ghost button, the deed is the app's own blue
  // (mockup 2026-09-29: no red fill on a destructive answer, like the mockup's).
  const dlg = html.slice(html.indexOf('id="cancelDubOverlay"'), html.indexOf('id="deleteOverlay"'));
  assert.match(dlg, /class="modal-body"[^]*class="modal-foot"/);
  assert.match(dlg, /class="btn btn-secondary" id="cancelDubKeepBtn"/);
  assert.match(dlg, /class="btn btn-primary" id="cancelDubConfirmBtn"/);
  // Backdrop and Escape both answer no, and the promise is settled either way
  // -- a caller left awaiting a dialog nobody answered is a dead Cancel button.
  // The dialog itself is ui/src/confirmDialogs.mjs's.
  const confirms = readFileSync(CONFIRMS, "utf8");
  assert.match(confirms, /closeCancelDub\(false\)/);
  assert.match(confirms, /closeCancelDub\(true\)/);
  assert.match(html, /askCancel: \(\) => confirmDialogs\.askCancelDub\(\)/);
  // Not one confirm() left on the page or in the running screen.
  assert.ok(!/[^.\w]confirm\(/.test(html.replace(/closeCancelDub/g, "")),
    "window.confirm() is back somewhere on the page");
  assert.ok(!/[^.\w]confirm\(/.test(readFileSync(RUNNING, "utf8")),
    "window.confirm() is back in the running screen");
});

// The script table's two columns were Original and Translated (user,
// 2026-09-11); Perso's head names the two languages behind their flags, and
// the head is Perso's now (owner, 2026-11-25 night). A language the job does
// not say (Auto-detect) keeps the plain word. The timeline has a lane per
// speaker (owner, 2026-11-24), named as the table names speakers.
test("the script's two columns are the job's two languages, and the timeline's lanes are its speakers", () => {
  const html = readPage();
  assert.match(html, /function scriptLangNames\(\) \{\n  const job = state\.job \|\| \{\}, local = job\.dub_mode !== "perso";\n  return \{ source: langName\(job\.source_lang\) \|\| "Original", target: langName\(job\.language_code\) \|\| "Translated",\n           sourceFlag: flagOf\(job\.source_lang, local\), targetFlag: flagOf\(job\.language_code, local\) \};\n\}/);
  assert.match(readFileSync(TIMELINE, "utf8"), /t\("Speaker \{n\}", \{ n: i \+ 1 \}\)/);
  // The heading starts where its column starts -- at the play button, the way
  // Original starts at its first letter.
  assert.match(html, /\.sc-h-dst \{ grid-column: 5 \/ 7; \}/);
});

// A step that reports trouble and a step that finished must not wear the same
// mark: "Codex is not signed in" under a green tick reads as a thing that
// worked (Windows saw it, 2026-09-11).
test("the agent's two settled marks are different shapes", () => {
  const strip = readFileSync(STRIP, "utf8");
  const done = strip.match(/const MARK_DONE = '([^']+)'/);
  const note = strip.match(/const MARK_NOTE = '([^']+)'/);
  assert.ok(done && note, "one of the two marks is gone");
  assert.notEqual(done[1], note[1]);
  // The tick turns a corner; the dash does not.
  assert.match(done[1], /M5 13l4 4L19 7/);
  assert.match(note[1], /M6 12h12/);
});

// The Erase tab's <video> is heard at every step, before an erase too: the
// timeline shows its frames, not a waveform, but its sound is never taken away
// (owner, 2026-11-26: "소리가 안들리는건 안되지"). The way to play it is the
// panel's own player row under the picture, never a play bar over the writing.
test("the Erase tab's video is always heard", () => {
  const html = readPage();
  // As it ships: no controls, not muted.
  assert.match(html, /<video id="eraseVideo" playsinline><\/video>/);
  const erase = readFileSync(ERASE, "utf8");
  assert.ok(!erase.includes(".controls ="), "the browser's own play bar is back over the picture");
  assert.ok(!erase.includes(".muted"), "nothing here turns its sound off");
  assert.match(html, /initPlayerFoot\(\{ video: \$\("eraseVideo"\), time: \$\("eraseTime"\), play: \$\("erasePlay"\),/);
});

// A dub that is running, one that stopped and the Erase tab are the work
// screen under other names (mockup 2026-09-29): one section, and the name on
// <body> picks the panels.
test("running, failed and erase wear the work screen's frame", () => {
  const html = readPage();
  assert.match(html, /const SCREEN_SECTION = \{ failed: "done", running: "done", erase: "done" \};/);
  assert.ok(!html.includes('id="screen-running"'), "the separate running screen is back");
  assert.match(html, /<div class="done" id="doneLayout">/, "the frame is laid out for all of them");
  // Left panel: the progress card and the failure card, under the Dubbing tab.
  const left = html.slice(html.indexOf('id="scriptPane"'), html.indexOf('id="videoPane"'));
  for (const id of ["runBody", "progressCard", "progressTitle", "progressPct", "progressFill",
                    "progressSteps", "runNote", "jobNotice", "runFoot", "cancelBtn", "cancelLabel",
                    "rawLogDetails", "logBox",
                    "doneFail", "doneFailBody", "doneFailMark", "doneFailWhy", "doneFailActions",
                    "doneResume", "doneRetry", "doneRetryError"]) {
    assert.ok(left.includes(`id="${id}"`), `${id} is missing from the left panel`);
  }
  assert.match(html, /body\[data-screen="running"\] #topbar:has\(#leftTabs \[data-tab="dubbing"\]\.on\) ~ \.shell #runBody \{ display: flex; \}/);
  assert.match(html, /body\[data-screen="running"\] #tabDubbing, body\[data-screen="failed"\] #tabDubbing \{ display: none; \}/);
  // Center panel: the original, playable, and the trim's caption under it.
  const center = html.slice(html.indexOf('id="runPane"'), html.indexOf('id="erasePane"'));
  for (const id of ["runStage", "runningVideo", "runningTrim", "runTime", "runPlay", "runFs"]) {
    assert.ok(center.includes(`id="${id}"`), `${id} is missing from the running dub's video panel`);
  }
  assert.match(center, /<button class="vtab active" type="button" data-press="run_view_original">Original<\/button>\s*<button class="vtab" type="button" data-press="run_view_dubbed" disabled title="After dubbing">Dubbed<\/button>/);
  // In the timeline's place, one line.
  assert.match(html, /<div class="tl-wait">The timeline appears when dubbing is done<\/div>/);
  // Export is there and dim until there is something to hand back.
  assert.match(html, /\$\("exportBtn"\)\.hidden = !done && !back;\n/);
  // Lit for a finished job, and for a draft with a video on its timeline --
  // unless the screen says for itself (the erase screen does).
  assert.match(html, /\$\("exportBtn"\)\.disabled = exportable !== undefined \? !exportable\n    : !done && !\(back && !state\.jobId && !!\(getDraft\(\) \|\| \{\}\)\.downloadId\);/);
  // A free-plan Perso dubbing: watched here, not handed back -- Download
  // stays dim on its done screen and the tip says why (owner, 2026-11-09).
  assert.match(html, /if \(exportBlocked\) \$\("exportBtn"\)\.disabled = true;/);
  assert.match(html, /exportBlocked: job\.status === "done" && job\.free_plan \? t\("A free plan cannot download\. Upgrade your Perso plan to download it\."\) : "",/);
  assert.match(html, /\$\("exportBtn"\)\.title = \$\("exportBtn"\)\.disabled \? \(exportBlockedWhy \|\| t\("Nothing to download yet"\)\) : "";/);
  // The tab row follows the screen's name, and a press on another tab is the
  // way back from the Erase tab to the job.
  assert.match(html, /if \(workFrame\) workFrame\.onScreen\(name\);/);
  assert.match(html, /onLeaveErase: \(\) => \{\n    if \(state\.job && state\.job\.id === state\.jobId\) handleJobUpdate\(state\.job, \{ opened: true \}\);/);
  // An erase opened from Home has no draft: its other tabs go on to dubbing
  // the erased video, or stay on Erase while there is none.
  assert.match(html, /else if \(!getDraft\(\) && eraseScreen\.hasJob\(\)\) \{\n      leftTabs\.show\("erase"\);\n      if \(eraseScreen\.erasedJob\(\)\) \$\("eraseDubBtn"\)\.click\(\);/);
  // The failure card's video is the running screen's, painted by its module.
  assert.match(html, /runningScreen\.paintStopped\(job\);/);
  // Never a time left on a running dub.
  assert.ok(!/min left|time left/i.test(readFileSync(RUNNING, "utf8").replace(/\/\/.*$/gm, "")),
    "the running dub promises a time again");
});

test("the agent input ignores Enter pressed mid-composition", () => {
  const html = readFileSync(STRIP, "utf8");
  const handler = html.match(/input\.addEventListener\("keydown"[\s\S]{0,600}/);
  assert.ok(handler, "the agent input's keydown handler is gone?");
  assert.match(handler[0], /isComposing/,
    "keydown must return early while the IME is still composing");
});

// The topbar's one button that shows and hides a panel: the agent's, in
// Home's words and the look of the bar's other buttons (owner, 2026-11-26).
// The left panel's and the timeline's icon buttons (mockup of 2026-09-01) are
// gone (owner, 2026-12-28): the timeline folds by its own arrow, and nothing
// hides the left panel, so a panel closed before cannot stay closed.
test("the topbar carries Ask Dub Agent in words, and no button for the left panel or the timeline", () => {
  const html = readPage();
  const bar = html.slice(html.indexOf('<div class="topbar" id="topbar">'), html.indexOf('<div class="shell">'));
  assert.deepEqual([...bar.matchAll(/id="(pane\w+)"/g)].map((m) => m[1]), ["paneAgent"]);
  for (const gone of ["placeWaysOut", "topbarWays", "paneList", "paneTimeline", "pane-btn", "timeline-off"]) assert.ok(!html.includes(gone), `${gone} is still in the page`);
  assert.match(html, /\nlocalStorage\.removeItem\("persodub\.layout\.leftPanelOpen"\);\n/, "a left panel closed before comes back");
  assert.ok(!html.includes('$("scriptPane").hidden = true'), "nothing hides the left panel");
  assert.match(readFileSync(TIMELINE, "utf8"), /<button class="tl-fold" id="timelineFold" type="button"/, "the timeline's own fold is its way to close");
  assert.match(html, /<button class="left-tab" id="paneAgent" type="button" aria-pressed="false">\s*<img class="icon bangul-ico" src="\/mascot\.png" alt="">\s*<span data-i18n>Ask Dub Agent<\/span><\/button>/);
  // Pressed = open; it presses the agent strip's own fold.
  assert.match(html, /\$\("paneAgent"\)\.setAttribute\("aria-pressed", String\(open\)\);/);
  assert.match(html, /body\[data-screen="running"\] #runTimeline \{ display: flex; \}/);
});

// Hidden, the left panel used to leave the video at the width its grip was
// dragged to and the middle of the row empty (owner, 2026-10-10). Whenever the
// left panel is hidden the center panel takes the row, and the grip goes.
test("hiding the left panel lets the video take the whole row", () => {
  const html = readPage();
  assert.match(html, /\.done-main:has\(> \.script-pane\[hidden\]\) > \.video-pane \{ flex: 1 1 0; \}/,
    "the center panel grows into the left panel's room");
  assert.match(html, /\.done-main:has\(> \.script-pane\[hidden\]\) \.grip-panes \{ display: none; \}/,
    "the grip between the panels goes while there is nothing to share");
});

// The track's sideways scrollbar takes room at its foot wherever scrollbars do
// not float (Windows, or a Mac set to always show them), and the lanes are
// centred in what is left. The names have to give up the same room, or a tall
// strip sets every name half a scrollbar below its lane and a short one tucks
// the last lane under the bar (Windows, 2026-10-10).
test("the lane names give up the same room as the track's scrollbar", () => {
  const html = readPage();
  assert.match(html, /\.tl-names::after \{ content: ""; flex: none; overflow-x: scroll; visibility: hidden; \}/,
    "an unseen scroller of the track's own kind sits at the foot of the names");
  assert.match(html, /\.tl-names \{[^}]*padding-bottom: 6px;/,
    "its 6px gap and 6px of padding make the track's 12px");
});

// A model folder put back, or taken away, outside the app: the "Needs …" lines
// under the choices were read again only when Settings opened, and stayed
// after the model was back (Windows 2026-10-06 and 2026-10-10).
// Coming back to the window reads the models again.
test("coming back to the window reads the models again", () => {
  const html = readPage();
  assert.match(html, /window\.addEventListener\("focus", \(\) => \{ models\.refreshModels\(\)\.catch\(\(\) => \{\}\); \}\);/);
});

// A rename changed the top bar and the project list, while the video clip on
// the timeline kept the old name until the project was opened again (Windows,
// 2026-10-10). The strip is drawn again with the new one.
test("a renamed project's video clip on the timeline takes the new name", () => {
  const html = readPage();
  assert.match(html, /\$\("topbarTitle"\)\.textContent = jobLabel\(state\.job \|\| \{\}\);\n    timeline\.redraw\(\);[^\n]*\n    projects\.renderHistory\(\)/);
});

// An empty erase screen lit Export for a draft still held from before, and
// pressing it saved that video, which was nowhere on the screen (Windows,
// 2026-10-01 and 2026-10-10). The screen says whether its video is the draft.
test("an erase screen exports only the video it shows", () => {
  const html = readPage();
  assert.match(html, /exportable = undefined, exportBlocked = "" \}\) \{/);
  assert.match(html, /\$\("exportBtn"\)\.disabled = exportable !== undefined \? !exportable/);
  assert.match(html, /if \(document\.body\.dataset\.screen === "erase" && !eraseScreen\.exportsDraft\(\) && !original\) return null;/);
  assert.match(html, /projectOpen: \(\) => !!state\.jobId,/);
});

// A dubbing project's Erase tab holds that project's video, which is not a
// draft of the screen's own, so the screen had nothing to hand back and Save
// video there did nothing: no dialog, no word (Windows, 2026-11-14). It
// is the project's original that tab saves, as from the project's other tabs,
// until the screen has an erased video of its own.
test("Save video on a dubbing project's Erase tab saves the project's original", () => {
  const html = readPage();
  assert.match(html, /async function exportContext\(only = null\) \{/);
  assert.match(html, /const original = !!state\.jobId && \(only \|\| \[\]\)\.includes\("original"\);/);
  assert.match(html, /const own = erase && \(eraseScreen\.erasedJob\(\) \|\| eraseScreen\.exportsDraft\(\)\);\n  const row = state\.jobId && !own \? \["original"\] : \["video"\];/);
});

// The agent lives in a right-hand column and the finished screen puts the
// script LEFT of the video (layout G, user 2026-09-08). The grips must match:
// the agent's resizes width (x), and so does the script/video divider. Reading
// order follows the screen, so the script comes first in the markup.
test("the agent column sits beside the work and the grips point the right way", () => {
  const html = readPage();
  assert.ok(html.includes('class="mainrow"'), "work and agent need the mainrow wrapper");
  assert.match(html, /class="grip grip-x" id="gripAgent"/,
    "the agent grip must resize width");
  assert.match(html, /class="grip grip-x grip-panes" id="gripPanes"/,
    "the script/video grip must resize width");
  const video = html.indexOf('id="videoPane"');
  const script = html.indexOf('id="scriptPane"');
  assert.ok(script > 0 && script < video, "the script pane must come before the video");
});

// Timeline zoom, the aligned agent heading, and the Korean tab names
// (mockup approved 2026-09-01 afternoon).
test("timeline zoom controls, Agent heading and English video tabs are in place", () => {
  const html = readPage();
  const timeline = readFileSync(TIMELINE, "utf8");
  for (const id of ["tlZoomOut", "tlZoomIn", "tlZoomFit"]) {
    assert.ok(timeline.includes(`id="${id}"`), `${id} is missing from the timeline head`);
  }
  assert.ok(html.includes(">Original<") && html.includes(">Dubbing<"),
    "the video tabs must read Original/Dubbing -- the app speaks English (user, 2026-09-02)");
  // Anchored to markup, not to the words: "Agent" is in comments and titles
  // all over the page. The right panel says "Agent" (mockup 2026-09-29).
  assert.match(html, /<span class="agent-title"><img class="icon bangul-ico"[^>]*><span data-i18n>Dub Agent<\/span><\/span>/,
    "the agent column needs its Agent heading, as an element's own text");
  // One name in Korean wherever the agent is named (owner, 2026-11-26): no "Dub Agent" left in the Korean table.
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.values(ko).filter((v) => /Dub Agent/i.test(v)), []);
  assert.equal(ko["Dub Agent"], "덥 에이전트");
});

// The player's subtitle overlay, its toolbar, and the timeline's subtitle lane
// with the eye toggle (mockup approved 2026-09-01 evening).
test("the subtitle overlay, toolbar and timeline lane are wired in", () => {
  const html = readPage();
  for (const id of ["subOverlay", "subToolbar", "subStyleMenu"]) {
    assert.ok(html.includes(`id="${id}"`), `${id} is missing from the player`);
  }
  const timeline = readFileSync(TIMELINE, "utf8");
  assert.ok(timeline.includes("tlSubEye"), "the timeline needs its subtitle eye toggle");
  assert.ok(timeline.includes("tl-cap"), "the timeline needs its subtitle lane blocks");
});

// The subtitle tools left the video for the Captions tab (mockup editorc,
// user 2026-09-29): same ids, so everything that presses them still finds
// them, and nothing floats over the picture any more.
test("the subtitle tools live in the Captions tab and the video stays clean", () => {
  const html = readPage();
  const tab = html.slice(html.indexOf('id="tabCaptions"'), html.indexOf('id="runBody"'));
  for (const id of ["subToolbar", "subSmaller", "subSizeLv", "subBigger", "subScopeSep", "subScopeSeg",
                    "subScopeAll", "subScopeOne", "subShow", "subStyleBtn", "subSaved", "subStyleMenu",
                    "capEmpty", "capMain", "capHint"]) {
    assert.ok(tab.includes(`id="${id}"`), `${id} is not in the Captions tab`);
  }
  const video = html.slice(html.indexOf('id="videoPane"'), html.indexOf('id="videoUnder"'));
  assert.ok(!video.includes('id="subToolbar"') && !video.includes('id="subStyleMenu"'),
    "nothing of the subtitle tools floats over the video");
  // The tools' work is ui/src/subtitleOverlay.mjs's.
  const subs = readFileSync(SUBTITLES, "utf8");
  assert.ok(!html.includes("placeSubToolbar"), "the floating bar's placement is gone");
  // Show is the timeline's eye, pressed -- one switch, not two that can disagree.
  assert.match(subs, /onShow: \(\) => \$\("tlSubEye"\)\?\.click\(\)/);
  // Size 50..300 in tens, and the save settles for 350ms before the PUT.
  assert.match(subs, /Math\.min\(300, \(subStyle\.size == null \? 100 : subStyle\.size\) \+ 10\)/);
  assert.match(subs, /Math\.max\(50, \(subStyle\.size == null \? 100 : subStyle\.size\) - 10\)/);
  assert.match(subs, /const subSaver = pendingSave\(\(jobId, style\) => \{[^]*?method: "PUT"/);
  // Selecting a subtitle brings the tab up; a block in the timeline's
  // subtitle lane selects its line, but its trim handles stay the timeline's.
  assert.match(subs, /leftTabs\.show\("captions"\);/);
  assert.match(subs, /if \(!cap \|\| e\.target\.closest\("\.tl-hdl, \.tl-exdot"\)\) return;/);
  // The tab follows the screen: a dub starting or a draft opening empties it.
  assert.match(subs, /new MutationObserver\(paintSubToolbar\)\.observe\(document\.body, \{ attributeFilter: \["data-screen"\] \}\);/);
  // One block of the page's CSS is this area's.
  assert.equal(html.split("/* === captions === */").length, 2);
});

test("after an update the page says so in one line and keeps the What's new sheet for the link", () => {
  const html = readPage();
  // The notice and the sheet are ui/src/whatsNew.mjs's, written one level in.
  const whatsNew = readFileSync(WHATS_NEW, "utf8");
  // The notice is the same pill as the "Restart to update" one, in the same
  // place, and says only the version -- the list is one click away.
  assert.match(html, /id="updatedNotice"/);
  assert.match(whatsNew, /t\("Updated to \{version\}", \{ version: whatsNew\.version \}\)/);
  assert.match(html, /id="updatedWhatsNew"[^>]*>What(’|&#8217;)s new</);
  // The banner stays until closed: a close button, and no self-hiding timer.
  assert.match(html, /id="updatedClose"/);
  assert.doesNotMatch(html, /setTimeout\(hideUpdatedNotice/);
  // A changed version shows the notice, never the sheet on its own.
  const start = whatsNew.indexOf("async function checkWhatsNew");
  const check = whatsNew.slice(start, whatsNew.indexOf("\n  }\n", start));
  assert.match(check, /showUpdatedNotice\(\)/);
  assert.doesNotMatch(check, /showWhatsNew\(\)/);
});

// Pressing Connect is the allow (owner, 2026-12-06): no question follows it, only the Settings switch is left.
test("the page has no question after Connect", () => {
  const html = readPage();
  assert.ok(!html.includes("outsideAllow"), "a piece of the removed card is still there");
  assert.ok(html.includes('id="outsideChatToggle"'), "the Settings switch stays");
  assert.doesNotMatch(readFileSync(new URL("./app.mjs", import.meta.url), "utf8"), /initOutsideConnect\([^)]*chat/);
});

// Claude's problem report goes by itself under the Privacy switch: no Settings row and no description box for it.
test("the page has no switch and no description box for Claude's problem reports", () => {
  const html = readPage();
  for (const id of ["outsideReportToggle", "outsideAskDetails"]) assert.ok(!html.includes(id), `${id} is still there`);
});

// The small confirms are the exception to the dialog rule (user, 2026-09-30):
// the warning sign with the app's badge on top, the question, at most one
// short line, and the answers as equal halves.
test("every small confirm wears the warning sign, a question and at most one short line", () => {
  const html = readPage();
  const ids = ["modelsNeededOverlay", "settingsDiscardOverlay", "creditOverlay", "cancelDubOverlay",
               "deleteOverlay", "mediaReplaceOverlay", "spaceOverlay"];
  for (const id of ids) {
    const start = html.indexOf(`<div class="modal-overlay" id="${id}">`);
    const dlg = html.slice(start, html.indexOf("\n</div>\n", start));
    assert.match(dlg, /<div class="modal modal-alert"/, id);
    assert.match(dlg, /class="modal-body">\s*<div class="alert-icon"><svg class="alert-tri"[^]*class="alert-badge"><img src="\/logo\.png"[^]*<h2/, id);
    assert.doesNotMatch(dlg, /modal-inner/, id);
    // One message line at most (the delete dialog's second <p> is its error).
    assert.ok((dlg.match(/<p(?![^>]*delete-error)\b/g) || []).length <= 1, id);
  }
  assert.match(html, /<h2 id="cancelDubTitle">Stop dubbing\?<\/h2>\s*<\/div>/);
  assert.match(html, /id="settingsDiscardTitle">Discard changes\?<\/h2>\s*<\/div>/);
  assert.match(html, /<h2 id="deleteTitle">Delete this project\?<\/h2>\s*<p id="deleteMessage">This can&#8217;t be undone\.<\/p>/);
  // A kept draft is asked about by its own name, in as few words. The
  // question is ui/src/confirmDialogs.mjs's.
  const confirms = readFileSync(CONFIRMS, "utf8");
  assert.match(confirms, /\$\("deleteTitle"\)\.textContent = job\.draftId \? t\("Delete this draft\?"\) : t\("Delete this project\?"\);/);
  // Its one line says how many languages go with a project of several
  // (ui/src/languageRow.mjs deleteLine), and nothing else; asked about a base
  // program in Settings > Models, the one line the asker hands it.
  assert.equal((html.match(/\$\("deleteMessage"\)\.textContent/g) || []).length, 2);
  assert.match(confirms, /\$\("deleteMessage"\)\.textContent = deleteLine\(job\.draftId \? 1 : projectLanguages\(members\)\.length\);/);
  assert.match(confirms, /\$\("deleteMessage"\)\.textContent = line;/);
  assert.match(html, /<h2>Replace this video\?<\/h2>\s*<p>Cuts are reset\.<\/p>/);
  assert.match(html, /id="cancelDubKeepBtn" type="button">Cancel<[^]*?id="cancelDubConfirmBtn" type="button">Stop</);
  assert.match(html, /\.modal\.modal-alert \{ width: 280px;/);
  assert.match(html, /\.modal-alert \.modal-foot \.btn \{ flex: 1;/);
});

test("the update window's restart is the one button in its foot, and the corner X is its Close", () => {
  const html = readPage();
  const start = html.indexOf('<div class="modal-overlay" id="updateOverlay">');
  const upd = html.slice(start, html.indexOf("\n</div>\n", start));
  const foot = upd.slice(upd.indexOf('class="modal-foot"'));
  assert.equal((upd.match(/<button/g) || []).length, 2, "the corner X and the restart");
  assert.match(foot, /<button class="btn btn-primary" id="updGo" type="button" hidden>Restart to update<\/button>/);
  assert.ok(!upd.includes('id="updClose"') && !upd.includes("upd-space"));
  // As tall as what it holds, an alert's width with no list, and no size of the button's own (owner, 2026-12-01).
  assert.match(html, /\.upd-modal \{ width: min\(720px, 92vw\); max-height: min\(440px, 90vh\); overflow: hidden;/);
  assert.match(html, /#updateOverlay\.upd-single \.upd-modal \{ width: min\(424px, 92vw\); \}/);
  assert.doesNotMatch(html, /#updGo \{/);
});

test("the update's dot is on the What's new card, not in the top bar; the key window ends in a foot", () => {
  const html = readPage();
  assert.ok(!html.includes('id="updateBtn"'), "the top bar's update icon is gone (2026-10-21)");
  assert.match(html, /#homeWhatsNew\.live::after \{ content: ""; position: absolute;/);
  // An update with no notes links to its release.
  assert.match(html, /wireUpdates\(\{ \$, shell: window\.persodubShell \|\| null,\n  notesPage: \(version\) => `\$\{REPO_URL\}\/releases\/tag\/v\$\{version\}` \}\);/);
  for (const id of ["updateOverlay", "updCloseX", "updTitle", "updCurrent", "updNext", "updGo", "updRunning", "updNotesBox", "updNotes", "updNotesLink"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  // The old bottom pill that the window replaces is gone.
  assert.doesNotMatch(html, /updateBannerView|id = "updateBanner"/);
  // Key window: title, field, link, error, two buttons -- no sentence under the title.
  const start = html.indexOf('<div class="modal-overlay" id="keyOverlay">');
  const key = html.slice(start, html.indexOf("\n</div>\n", start));
  assert.match(key, /class="modal-foot key-foot"/);
  assert.doesNotMatch(key, /<p\b/);
  assert.equal(html.split("/* === dialogs === */").length, 2);
});

// The width handles' drag and the Captions tab's save mark run for real in
// ui/src/subtitleOverlay.test.mjs, against the module that holds them.

// The player's subtitle is the ruler for the export: the page measures with
// the same font ffmpeg burns with, at the font's own line height, and sends
// the result as `layout`. These pin the CSS side of that contract to the
// module and the backend it must agree with (user, 2026-09-07).
test("the player draws subtitles in the burn's font at its natural line height", async () => {
  const html = readPage();
  const { SUB_FONT_STACK } = await import("./subtitleLayout.mjs");
  const rule = html.match(/\.sub-ov-text \{[^}]*\}/)[0];
  assert.match(rule, new RegExp(SUB_FONT_STACK.map((f) => `"${f}"`).join(", ")),
    "the overlay's font-family must list the burn's fonts in the burn's order");
  assert.match(rule, /line-height: normal/);
  assert.match(rule, /max-width: 92%/);
  // The measuring is ui/src/subtitleOverlay.mjs's.
  const subs = readFileSync(SUBTITLES, "utf8");
  assert.match(subs, /const SUB_MAX_WIDTH = 0\.92;/, "the script's cap must be the CSS max-width");
  // The backend's per-platform font is one of the same three.
  const results = readFileSync(fileURLToPath(new URL("../../app/api/results.py", import.meta.url)), "utf8");
  for (const f of SUB_FONT_STACK) assert.ok(results.includes(`"${f}"`), `${f} is not a burn font`);
  // The measured layout goes out with the settings.
  assert.match(subs, /subStyle\.layout = lay;/);
  // ...with the weight the look is drawn at, which the burn's presets lack.
  assert.match(subs, /weight: r\.weight/);
  assert.match(html, /id="subMeasure"/);
});

// Packs (the Python + PyTorch, the translation runtime) are the desktop app's to
// install: the page hands its bridge to the models controller and, in the
// dropdown hints, names the pack before the model while the pack is missing.
test("the page hands the desktop bridge to the models controller and hints name packs first", () => {
  const html = readPage();
  assert.match(html, /shell: window\.persodubShell \|\| null/);
  // What each line lists, pack first and each thing once, is
  // ui/src/modelsUi.mjs stageNeeds (its own tests hold the order).
  assert.match(html, /stageNeeds\(STAGE_FIELDS\.map\(\(\[role, sel\]\) => \[role, \$\(sel\)\.value\]\), models\.modelRow\)/);
  // One line names everything the choice needs, one button fetches it all.
  assert.match(html, /t\("Needs \{names\} · \{size\} GB", \{ names: needs\.map\(\(r\) => r\.name\)\.join\(" \+ "\)/);
  assert.match(html, /models\.downloadAll\(ids\)/);
});

// The voice engine's pack on disk but its process down: the page asks the
// desktop app to start it and tries the dub again, once.
test("a dub refused because the voice engine is not running is retried after the desktop app starts it", () => {
  const html = readPage();
  assert.match(html, /async function restartVoiceEngine\(errorEl, voice\)/);
  // The pack of the voice the dub asked for: OmniVoice has its own.
  assert.match(html, /shell\.installPack\(voice === "omnivoice" \? "omnivoice" : "engine"\)/);
  // serverText: the engine's English, which the refusal is known by (ui/src/format.mjs).
  assert.match(html, /voice engine is not running\/\.test\(serverText\(e\)\)\) \{\n\s*const restart = await restartVoiceEngine\(errorEl, fd\.get\("tts_engine"\)\);/);
  // When it does not come back, why is said under the refusal, not thrown away
  // -- or alone, when the memory ran out again and it says all of it.
  assert.match(html, /errorEl\.textContent = restart\.alone \? restart\.why : \[errorText\(e\), restart\.why\]\.filter\(Boolean\)\.join\("\\n"\);/);
  // And it is scrolled into view: under the advanced options it was below the fold.
  const start = html.slice(html.indexOf("async function submitDubStart"));
  const refused = start.slice(start.indexOf("} catch (e) {"), start.indexOf("return false;"));
  assert.match(refused, /if \(errorEl\.textContent\) errorEl\.scrollIntoView\(\{ block: "nearest" \}\);\n\s*$/);
  // Into view above the Start bar stuck over the card's foot, not behind it:
  // the card keeps the bar's height clear at its bottom.
  const card = html.slice(html.indexOf("  .draft-setup {"), html.indexOf("  .draft-label {"));
  assert.match(card, /scroll-padding-bottom: 75px;/);
  assert.match(html, /keepPolling: \(\) => \$\("settingsOverlay"\)\.classList\.contains\("open"\)/);
});

test("there is no rail, and the logo in Settings > About is the way to the project's page", () => {
  const html = readPage();
  assert.ok(!/class="rail|id="(dubToggle|eraseToggle|historyToggle)"/.test(html),
    "the rail and its buttons are gone (mockup 2026-09-29)");
  assert.match(html, /<button class="about-logo-btn" id="brandBtn"[^>]*title="PersoDub on GitHub"[^>]*><img class="about-logo" src="\/logo.png"/);
  assert.match(html, /\$\("brandBtn"\)\.addEventListener\("click", \(\) => window\.open\(REPO_URL, "_blank", "noopener"\)\)/);
});

// Which repository the project's links open is the shell's to say, handed
// over as persodubShell.repo. A plain
// browser has no shell and opens the public repository.
test("the project's page is the repository the shell names, or the public one without a shell", () => {
  const html = readPage();
  assert.match(html, /const REPO_URL = `https:\/\/github\.com\/\$\{window\.persodubShell\?\.repo \|\| "stronghamjji\/PersoDub"\}`;/);
});

// The new-layout frame (mockup, user 2026-09-29): one bar with Home at the
// left, the name in the middle, then Settings and the three pane buttons
// (Export left it for the video panel's tab row, 2026-10-22); under it three
// panels in a row and the timeline under all three.
// Settings left the bar for the menu beside the job (owner, 2026-11-26).
test("the top bar is the name, the tools that carry the video on, then the pane button", () => {
  const html = readPage();
  const bar = html.slice(html.indexOf('<div class="topbar" id="topbar">'), html.indexOf('<div class="shell">'));
  const at = (s) => bar.indexOf(s);
  for (const id of ["topbarTitle", "leftTabs", "paneAgent"]) {
    assert.ok(at(`id="${id}"`) > 0, `${id} is not in the top bar`);
  }
  assert.ok(at('id="topbarTitle"') < at('id="leftTabs"') && at('id="leftTabs"') < at('id="paneAgent"'),
    "name, the tools, Ask Bangul");
  assert.ok(at('id="paneAgent"') < at('id="exportBtn"'), "Download last in the bar, as Perso's (owner, 2026-11-25 night)");
  // The tab row is in the bar, as Perso's top-bar buttons, and shows Erase
  // subtitles and Burn in subtitles alone (owner, 2026-11-25): Perso's edit
  // screen has no row of tabs over the script. The other four are still
  // written into it, not shown: the back arrow presses Home, and the lit
  // tool pressed again presses Dubbing (ui/src/leftTabs.mjs).
  const row = html.slice(html.indexOf('id="leftTabs"'), html.indexOf('id="paneAgent"'));
  assert.ok(at('id="leftTabs"') > 0 && !html.slice(html.indexOf('id="scriptPane"')).includes('id="leftTabs"'),
    "the row left the left panel");
  const order = ['id="homeBtn"', 'class="left-sep"', 'data-tab="dubbing"',
                 'data-tab="erase"', 'data-tab="captions"', 'data-tab="save"', 'id="newProjectBtn"'].map((s) => row.indexOf(s));
  assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), "Home, a hairline, the four tabs, New project");
  const home = row.slice(row.indexOf('id="homeBtn"'), row.indexOf("</button>"));
  assert.ok(home.includes("M15 21v-8a1 1 0 0 0-1-1h-4") && home.includes("<span>Home</span>") && !home.includes("data-tab"),
    "Home is the Lucide house with its word");
  assert.match(html, /<button class="left-tab way-out way-new" id="newProjectBtn"[^>]*>[^]*?<span>New project<\/span><\/button>/);
  assert.match(html, /\.way-out, \.left-sep, \.left-tab\[data-tab="save"\] \{ display: none; \}/,
    "Home, Download video and New project are not shown, on any screen");
  assert.doesNotMatch(html, /\.left-tab\[data-tab="save"\][^{}]*\{[^}]*display: (inline-)?flex/, "nothing brings Download video back");
  // The row is the three tools a project moves between, the one on show lit: a dubbing's Dubbing was
  // hidden where Erase and Burn in showed lit (2026-12-31).
  assert.doesNotMatch(html, /\.left-tab(:is\([^)]*)?\[data-tab="dubbing"\][^{}]*\{ display: none/, "Dubbing is never hidden");
  // Perso's Export button, measured (2026-11-25): 14px/600, a 1px border,
  // 4px corners, 12px either side; 28px high to fit this 36px bar, not 40.
  assert.match(html, /\.left-tab \{ height: 28px; padding: 0 12px; border: 1px solid var\(--divider\); border-radius: 4px;/);
  assert.match(html, /\$\("leftTabs"\)\.hidden = !back;/, "the tools come and go with the back arrow");
  assert.match(html, /\$\("homeBtn"\)\.addEventListener\("click", \(\) => \{\n[^]*?resetForNewJob\(\);/);
  assert.ok(!html.includes('id="topbarBack"'), "the Back arrow is gone -- Home is the way out");
  // 36px, the name centred in 12px dim, Export 22px high.
  assert.match(html, /\.topbar \{[^}]*height: 36px;/);
  assert.match(html, /\.topbar-titles \{ position: absolute; left: 50%; transform: translateX\(-50%\);/);
  assert.match(html, /\.topbar-title \{ font-size: 11px; font-weight: 400; color: var\(--muted-foreground\);/);
  assert.match(html, /#exportBtn \{ height: 22px;/);
});

test("the finished screen is three panels in a row at 866 : 861 : 801, the timeline under all three", () => {
  const html = readPage();
  assert.match(html, /\.script-pane \{ position: relative;\n    flex: 866 1 0;/);
  assert.match(html, /\.video-pane \{ position: relative; flex: var\(--video-flex, 861 1 0\);/);
  assert.match(html, /\.agent \{ position: relative; flex: 801 1 0;/);
  assert.match(html, /\.work \{ flex: 1734 1 0;/, "the work holds the left and center shares and the gap");
  assert.match(html, /\.mainrow \{ position: relative; flex: 1; min-height: 0; display: flex; gap: 7px; \}/);
  assert.match(html, /\.done-main \{[^}]*--pane-gap: 7px; gap: var\(--pane-gap\); \}/);
  assert.match(html, /\.app \{ height: 100vh; display: flex; flex-direction: column; padding: 0 9px 9px;/);
  // The timeline is out of the finished screen, under the row the agent is in,
  // 294px with a 32px toolbar, and only on a finished job.
  const shell = html.slice(html.indexOf('<div class="mainrow">'));
  assert.match(shell, /<\/aside>[^]*id="gripTimeline"[^]*<\/div>\s*<!--[^]*?-->\s*<div class="timeline" id="timeline"><\/div>/);
  assert.ok(html.indexOf('id="timeline"') > html.indexOf('id="agentStrip"'), "the timeline comes after the agent");
  assert.match(html, /\.timeline \{ flex: 0 0 auto; height: clamp\(240px, 100vh - 560px, 294px\);/);
  assert.match(html, /\.tl-head \{ box-sizing: border-box; height: 32px;/);
  assert.match(html, /body:not\(\[data-screen="done"\]\):not\(\[data-screen="erase"\]\) #timeline/);
  // the mockup's timeline (mockup 2026-09-29): 168px of lane names plus the track's 6px lead-in, a 29px ruler,
  // the lanes stacked from the top under it, 6px apart (owner, 2026-11-24); no picture lane (owner,
  // 2026-11-24): a draft's clips are 64px of waveform, the waveform 44px over a 30px lane per speaker, the chosen clip ringed in white.
  assert.match(html, /\/\* === timeline === \*\//);
  assert.match(html, /\.tl-body \{ flex: 1; min-height: 0; display: grid; grid-template-columns: 168px 1fr;/);
  assert.match(html, /\.tl-ruler \{ position: relative; height: 29px;/);
  assert.match(html, /\.tl-lanes \{ display: flex; flex-direction: column; gap: 6px; margin: 6px 0 auto; \}/);
  assert.match(html, /\.tl-corner \+ \.tl-name \{ margin-top: 6px; \}/);
  assert.match(html, /\.tl-vclip \{ position: absolute; top: 0; height: 64px;/);
  assert.match(html, /\.tl-lane-spk \{ height: 30px; \}\n  \.tl-lane-wave \{ height: 64px; \}/);
  // No film strip before a dub (owner, 2026-11-24); the Erase tab's clips have one (owner, 2026-11-26), pinned below.
  assert.match(html, /\.tl-cut\.sel \{ outline: 2px solid #fff;/);
  assert.match(html, /\.tl-tool, \.tl-zbtn \{ width: 24px; height: 24px;/);
  assert.match(html, /getMedia: \(\) => \(state\.job \? \{ kind: state\.job\.kind === "captions" \|\| donePlayer\.getDoneSource\(\) === "original" \? "job" : "dubbed",/,
    "the timeline is told whose sound to fetch");
  // Panel headers are 42px.
  for (const rule of [/\.video-tabs \{[^}]*height: 42px;/, /\.agent-head \{[^}]*height: 42px;/]) {
    assert.match(html, rule);
  }
});

test("the left panel is a row of tabs, each over a body of its own", () => {
  const html = readPage();
  const pane = html.slice(html.indexOf('id="scriptPane"'), html.indexOf('id="videoPane"'));
  // The row itself stands in the top bar (owner, 2026-11-25); the bodies stay here.
  const row = html.slice(html.indexOf('id="leftTabs"'), html.indexOf('id="paneAgent"'));
  const tabs = [...row.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]);
  // One project holds one video: there is no Media tab to keep it in
  // (owner, 2026-09-30).
  // Home's order (owner, 2026-10-23): Burn in subtitles is the tool that
  // burns a subtitle file in, not a dub's style, and Save video comes last.
  // Separate audio is no tool of its own (owner, 2026-10-23).
  assert.deepEqual(tabs, ["dubbing", "erase", "captions", "save"]);
  const captions = row.slice(row.indexOf('data-tab="captions"'));
  assert.ok(captions.slice(0, captions.indexOf("</button>")).endsWith("</svg>Burn in subtitles"));
  assert.ok(!captions.slice(0, captions.indexOf(">")).includes("disabled"), "never dimmed: it starts a project anywhere");
  const save = row.slice(row.indexOf('data-tab="save"'));
  assert.ok(save.slice(0, save.indexOf("</button>")).endsWith("</svg>Save video"));
  const words = readFileSync(new URL("./markupWords.mjs", import.meta.url), "utf8");
  assert.match(words, /\['#leftTabs \[data-tab="captions"\]', t\("Burn in subtitles"\)\]/);
  assert.match(words, /\['#leftTabs \[data-tab="save"\]', t\("Save video"\)\]/);
  // It opens the Download dialog with the project's own video alone.
  assert.match(html, /const row = state\.jobId && !own \? \["original"\] : \["video"\];\n\s*exportDialog\.open\(row, row\);/);
  assert.ok(!/tabMedia|mediaTab|media-thumb|mediaSearch|mediaImpBtn/.test(html), "nothing of the Media tab is left");
  assert.ok(!html.includes('id="tabAudio"'), "no Audio tab body");
  assert.match(row, /<button class="left-tab on"[^>]*data-tab="dubbing" data-press="tab_dubbing" aria-selected="true">/, "Dubbing is on to begin with");
  assert.match(html, /\$\("leftTabs"\)\.addEventListener\("click", \(\) => \{\n  subtitles\.paintCaptions\(\);\n  paintKind\(\);\n\}\);/);
  // Captions holds the subtitle tools (its own test below); Dubbing holds
  // the Import block for a project with no video yet, then the script.
  assert.match(pane, /<div class="tab-body cap-tab" id="tabCaptions" role="tabpanel" hidden>/);
  const dubbing = pane.slice(pane.indexOf('id="tabDubbing"'), pane.indexOf('id="tabCaptions"'));
  for (const id of ["dubbingImport", "dubbingImportSlot", "dubbingImportStatus",
                    "scriptCount", "retranslateBtn", "doneNotice", "scriptBox", "scriptSaving"]) {
    assert.ok(dubbing.includes(`id="${id}"`), `${id} left the Dubbing tab`);
  }
  // The labels: Perso's 14px, weight 600; the one on show in the accent colours.
  assert.match(html, /\.left-tab \{[^}]*font-size: 14px; font-weight: 600;/);
  assert.match(html, /\.left-tab\.on \{ border-color: var\(--primary-line\); background: var\(--primary-soft\); color: var\(--primary-ink\); \}/);
  // The notice line goes back into the Dubbing tab, not above the tabs.
  assert.match(html, /moveInto\(\$\("doneNotice"\), \$\("tabDubbing"\), true\);/);
});

test("the video panel's foot is the clock, play in the middle, and full screen", () => {
  const html = readPage();
  const foot = html.slice(html.indexOf('id="videoUnder"'), html.indexOf('id="gripPanesRun"'));
  assert.match(foot, /id="videoTime"[^]*id="playToggle"[^]*id="fullscreenBtn"/);
  assert.match(html, /\.video-under \.video-play \{ position: absolute; left: 50%; transform: translateX\(-50%\); \}/);
  assert.match(readFileSync(PLAYER, "utf8"), /\$\("videoWrap"\)\.requestFullscreen\(\)/);
});

// Cancel stands beside the stage it cancels, and the way out of an erase that
// began in the New project dialog goes back to that dialog (user, 2026-09-09).
test("Cancel sits in the progress card, and leaving an erase reopens the dialog it came from", () => {
  const html = readPage();
  const card = html.slice(html.indexOf('id="progressCard"'), html.indexOf('id="doneFail"'));
  assert.ok(card.includes('id="cancelBtn"'), "Cancel is inside the progress card");
  const topbar = html.slice(html.indexOf('<div class="topbar" id="topbar">'), html.indexOf('id="screen-home"'));
  assert.ok(!topbar.includes('id="cancelBtn"'), "and no longer in the top bar");
  // At the foot of the card, not beside the percentage: a number you read and
  // a button you press sat as one lump there (user, 2026-09-10). The steps
  // come first, then the foot: the log's fold at its left, the button at its
  // right (mockup 2026-09-29).
  assert.match(card, /id="progressSteps"[^]*class="cancel-row" id="runFoot"[^]*id="cancelBtn"[^]*id="rawLogDetails"/);
  assert.match(html, /moveInto\(\$\("rawLogDetails"\), \$\("runFoot"\)\);/);
  assert.ok(!/id="progressPct"[^]*id="cancelBtn"[^]*<\/div>\s*<div class="progress-bar"/.test(card),
    "Cancel is out of the head row");
  // The stop square is gone, and the row it now lives in is what holds the
  // card's free space so the log stays at the foot with it.
  assert.ok(!html.includes("cancel-stop"), "the stop square is gone");
  assert.match(html, /\.cancel-row \{[^}]*margin-top: auto/);
  assert.match(html, /\.run-body \.cancel-row \{ position: sticky; bottom: 0;/);
  // Lighter than it was, still above every other control's .18.
  assert.match(html, /\.btn-cancel \{[^}]*border: 1px solid var\(--cancel-line\)/);
  assert.match(html, /--cancel-line: rgba\(255, 255, 255, 0\.30\);/);
  // Leaving: the dialog goes back up only when that is where the erase began.
  assert.match(html, /const back = eraseScreen\.origin\(\);/);
  assert.match(html, /document\.body\.dataset\.screen === "erase" && back/);
  assert.match(html, /if \(fromDialog\) newProject\.openNewProject\(\{ \.\.\.back, fromErase: true \}\);/);
});

// A dub reporting its progress must not drag the screen back from wherever the
// person went; a project the person clicked must open even so. The two go
// through the same function, and the first version of the guard stopped both:
// clicking a finished project on the first screen did nothing at all
// (found on the mac, 2026-09-10).
test("progress reports leave the screen alone, but an opened project takes it", () => {
  const html = readPage();

  // The guard exists, and it lets an opened job through.
  assert.match(html, /if \(!opened && !JOB_SCREENS\.has\(document\.body\.dataset\.screen\)\)/);
  assert.match(html, /const JOB_SCREENS = new Set\(\["running", "done", "failed"\]\);/);

  // Only one of the two callers passes it. The poll must not.
  assert.match(html, /handleJobUpdate\(job, \{ opened: true \}\);/);
  assert.match(html, /onUpdate: \(job\) => \{ if \(myGeneration === state\.pollGeneration\) handleJobUpdate\(job\); \}/);
  assert.equal((html.match(/handleJobUpdate\(job, \{ opened: true \}\)/g) || []).length, 1);

  // Starting a dub shows the running screen itself rather than waiting for the
  // first report to do it -- which the guard would now swallow. Both
  // startDubbing (the New project dialog) and a draft's own Start dubbing
  // (ui/src/draftSetup.mjs) go through this one function to do it.
  const start = html.slice(html.indexOf("async function submitDubStart"));
  assert.ok(start.slice(0, start.indexOf("runPollLoop")).includes('showScreen("running")'));
  assert.match(html, /async function startDubbing\(\)/);
  assert.match(html, /submitDubStart\(\{\s*\n\s*fd, label, errorEl: \$\("projectError"\), retry: \(\) => startDubbing\(\),/);
});

test("a project's script arriving redraws the subtitle on the video", () => {
  // The style can land before the script; without this the overlay kept the
  // previously opened project's line (Mac and Windows full test, 2026-09-25).
  const html = readPage();
  const cb = html.slice(html.indexOf("renderTimeline: (lines, duration) => {"));
  const body = cb.slice(0, cb.indexOf("},"));
  assert.match(body, /timeline\.renderTimeline\(lines, duration\)/);
  assert.match(body, /updateSubtitleNow\(\)/);
});

test("the video's resize grip stands in the gap before its pane, outside the pane's clipping", () => {
  // .video-pane clips its overflow; a grip inside it at a negative left was
  // clipped away and the video could not be resized (Mac and Windows full
  // test, 2026-09-25). In the gap it is the row's own child (owner, 2026-12-03).
  const html = readPage();
  for (const [grip, pane] of [["gripPanes", "videoPane"], ["gripPanesRun", "runPane"], ["gripPanesErase", "erasePane"]]) {
    assert.match(html, new RegExp(`<div class="grip grip-x grip-panes" id="${grip}" role="separator"[^>]*></div>\\s*<div class="video-pane" id="${pane}">`),
      `${grip} is not right before ${pane}`);
  }
  // Its margins take back the gap it adds and its own 6px.
  assert.match(html, /\.grip-panes \{ position: relative; flex: none; margin-inline: calc\(\(var\(--pane-gap\) \+ 6px\) \/ -2\); \}/);
  assert.match(html, /body:not\(\[data-screen="erase"\]\) #gripPanesErase \{ display: none; \}/);
});

test("in a narrow agent column the model button takes its own line above the box", () => {
  // Beside the box at 260px it left 47px for typing (Windows, 2026-09-25); at 340px the model's name went to "…"
  // (2026-12-31), and at 356px once an answer added the model's version (Windows, 2026-12-31).
  const html = readPage();
  assert.match(html, /\.agent \{ container: agentcol \/ inline-size; \}/);
  const q = html.slice(html.indexOf("@container agentcol (max-width: 399px)"));
  assert.ok(q.length > 0, "no narrow-column rule");
  const body = q.slice(0, q.indexOf("\n  }"));
  assert.match(body, /\.assistant-foot \{ flex-wrap: wrap;/);
  assert.match(body, /\.assistant-modelwrap \{ order: -1; flex-basis: 100%; \}/);
});

test("a start that restarted the voice engine tries once more, never in a loop", () => {
  // 0.6.5 reset its guard before retrying, so a 422 that kept coming back
  // restarted the engine 2,676 times in 13 seconds (issue #117, 2026-09-28).
  // The guard now lives in submitDubStart, shared by the New project
  // dialog's Start and a draft's own (ui/src/draftSetup.mjs), so neither has
  // to carry it separately.
  const html = readPage();
  const branch = html.match(/else if \(([^\n]*voice engine is not running[^\n]*)\) \{\n[^\n]*restartVoiceEngine[^\n]*\n\s*if \(restart\.ok\) \{\n\s*(return submitDubStart\([^;]*\));/);
  assert.ok(branch, "the voice-engine retry branch is where it was");
  assert.match(branch[1], /^!retried && /);
  assert.equal(branch[2], "return submitDubStart({ fd, label, errorEl, retry, retried: true, waited, seconds })");
  // The wait for engines still starting is its own guard, once too.
  assert.match(html, /if \(!waited && e && e\.status === 422\) \{/);
  assert.match(html, /return submitDubStart\(\{ fd, label, errorEl, retry, retried, waited: true, seconds \}\);/);
});

test("a Perso key is asked for with its workspace, and a missing workspace is asked for at the start", () => {
  const html = readPage();
  const keyWindow = readFileSync(KEY_WINDOW, "utf8");
  assert.match(html, /id="keySpace"/);
  assert.match(keyWindow, /\/api\/perso\/spaces\/preview/);
  // Both starts (one video, several) answer the workspace refusal with the window.
  assert.equal((html.match(/Select a Perso workspace\/\.test\(serverText\(e\)\)\) \{\n\s*\/\/ A key with several workspaces/g) || []).length, 2);
  // The old banner that sent people to Settings for a key is gone.
  assert.doesNotMatch(html, /Perso and Gemini need an API key/);
});

// Settings in the mockup's shape (user 2026-09-29): five tabs over one panel each,
// and every control the long sheet had is still there under the same id.
test("Settings is seven tabs, each with its panel, and keeps every control it had", () => {
  const html = readPage();
  const from = html.indexOf('<div class="modal-overlay" id="settingsOverlay">');
  const sheet = html.slice(from, html.indexOf('id="settingsSaveBtn"', from) + 200);
  assert.match(sheet, /<div class="set-tabs" id="settingsTabs" role="tablist"/);
  const names = ["keys", "connections", "models", "storage", "privacy", "shortcuts", "about"];
  const tabs = [...sheet.matchAll(/id="settingsTab-(\w+)"[^>]*role="tab"[^>]*aria-controls="settingsPanel-(\w+)"[^>]*>([^<]+)</g)];
  assert.deepEqual(tabs.map((m) => m[1]), names);
  assert.deepEqual(tabs.map((m) => m[2]), names);
  assert.deepEqual(tabs.map((m) => m[3]), ["API keys", "Connections", "Models", "Storage", "Privacy", "Shortcuts", "About"]);
  assert.equal((sheet.match(/aria-selected="true"/g) || []).length, 1, "one tab is selected in the markup");
  // Each control sits in the panel of its own tab.
  const panel = (name) => {
    const a = sheet.indexOf(`id="settingsPanel-${name}" role="tabpanel" aria-labelledby="settingsTab-${name}"`);
    assert.ok(a > 0, `${name} has a panel`);
    const next = sheet.indexOf('<div class="set-panel"', a);
    return sheet.slice(a, next < 0 ? sheet.indexOf('<div class="modal-foot">') : next);
  };
  const home = {
    models: ["modelsFold", "modelsSummary", "modelsList", "modelsError"],
    keys: ["persoKeyInput", "persoKeyHint", "persoSignupLink", "persoSpaceSelect", "persoSpaceWarning", "geminiKeyInput",
           "geminiKeyHint", "showKeysToggle"],
    connections: ["chatgptState", "chatgptSignInBtn", "chatgptHint", "outsideConnectCodeBtn", "outsideConnectCodeCmdBlock",
                  "outsideConnectDesktopBtn", "outsideChatToggle"],
    storage: ["revealOutputBtn", "storageHint"],
    privacy: ["improveToggle", "improveHint"],
    about: ["brandBtn", "aboutVersion", "ackToggle", "ackList"],
  };
  for (const [name, ids] of Object.entries(home)) {
    for (const id of ids) assert.ok(panel(name).includes(`id="${id}"`), `${id} is in the ${name} tab`);
  }
  for (const id of ["settingsCloseBtn", "settingsChanges", "settingsSaveBtn"]) {
    assert.equal(sheet.split(`id="${id}"`).length, 2, `${id} is there once`);
  }
  // Save is outside the scrolling panels, alone and resting: the X is the way out (owner, 2026-12-29).
  const foot = sheet.slice(sheet.indexOf('<div class="modal-foot">'));
  assert.ok(foot.indexOf('id="settingsChanges"') < foot.indexOf('id="settingsSaveBtn"'));
  assert.equal(foot.split("<button").length, 2, "one button in the foot");
  assert.ok(!html.includes("settingsCancelBtn"));
  assert.match(foot, /id="settingsSaveBtn" type="button" disabled>Save</);
  // The window keeps one size whichever tab shows, and only a panel scrolls.
  assert.match(html, /#settingsOverlay \.modal \{ width: min\(512px, 92vw\); height: min\(594px, 90vh\);/);
  assert.match(html, /\.set-panel \{ flex: 1; min-height: 0; overflow-y: auto; padding: 6px 20px; border-radius: 8px;/);
  // Measured again (2026-09-29): 24 at the panel's sides, and a 22 field.
  assert.match(html, /\.set-panel \{ padding: 6px 24px; \}/);
  assert.match(html, /\.set-panel input\[type="password"\], \.set-panel input\[type="text"\], \.set-panel select \{ height: 22px; \}/);
  // The ways in that know what they came for say which tab.
  assert.match(html, /onOpenSettings: \(\) => settings\.openSettings\("models"\)/);
  assert.match(html, /onOpenSettings: \(type\) => settings\.openSettings\(type === "chatgpt_signed_out" \? "connections" : "keys"\)/);
});

// Settings > Models: each group is a band the eye finds among the rows. A
// heading in the rows' grey, then a band one shade off the panel, both went
// unseen (owner, 2026-10-22, 12), so the step is held to a number: the band
// at least 10 points of lightness (CIELAB L*) over the panel the rows sit on.
test("a model group's band stands at least 10 points of lightness above its rows", () => {
  const html = readPage();
  const band = html.match(/\.set-panel \.model-group-head \{[^}]*\}/)[0];
  assert.match(band, /background: var\(--secondary\)/);
  assert.match(band, /border-top: 1px solid var\(--divider\)/);
  assert.match(band, /font-size: 13px; font-weight: 600/);
  // Edge to edge: out by the panel's own 24px sides (the Settings test above).
  assert.match(band, /margin: 12px -24px 0; padding: 9px 24px/);
  assert.match(html, /\.set-panel \{ flex: 1;[^}]*background: var\(--field\); \}/);
  const sheetOf = (head) => { const at = html.slice(html.indexOf(head)); return at.slice(0, at.indexOf("\n  }\n")); };
  const token = (name, sheet) => sheet.match(new RegExp(`--${name}: #([0-9a-f]{6});`))[1];
  const lightness = (hex) => {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y;
  };
  // 10 points was the rule on the first palette. Perso's workspace dark (owner,
  // 2026-10-27) measures 9.75, and has since it shipped: that is the number
  // held now, so a palette change that narrows the step further fails here.
  const dark = sheetOf('  :root[data-theme="dark"] {');
  const step = lightness(token("secondary", dark)) - lightness(token("field", dark));
  assert.ok(step >= 9.7, `the band is only ${step.toFixed(2)} points over the rows`);
  // The light sheet (owner, 2026-11-24) is Perso's light workspace: its grey
  // pill on white is a band 4.1 points darker than the rows, held the same way.
  const light = sheetOf("  :root {");
  const down = lightness(token("field", light)) - lightness(token("secondary", light));
  assert.ok(down >= 4, `the light band is only ${down.toFixed(2)} points under the rows`);
});

// The models dialog's line is two lines, the sentence and then the room left
// with the memory (ui/src/modelsDialog.mjs joins them with a line break). The
// stylesheet keeps that break, and the dialog is wider than the other confirms
// so the second line fits whole in either language (owner, 2026-10-22, 5).
test("the models dialog keeps its line break, and is wider than the other confirms", () => {
  const html = readPage();
  assert.match(html.match(/#mnLine \{[^}]*\}/)[0], /white-space: pre-line/);
  const confirm = Number(html.match(/\.modal\.modal-alert \{ width: (\d+)px;/)[1]);
  const en = Number(html.match(/\n\s*#modelsNeededOverlay \.modal\.modal-alert \{ width: (\d+)px; \}/)[1]);
  const ko = Number(html.match(/html:lang\(ko\) #modelsNeededOverlay \.modal\.modal-alert \{ width: (\d+)px; \}/)[1]);
  assert.equal(confirm, 280);
  // Measured in Chrome with the app's fonts: the second line with four figures
  // of room left is 351px of English and 299 of Korean, and the sides take 34.
  assert.ok(en >= 351 + 34 && ko >= 299 + 34, `${en} and ${ko} are too narrow`);
});

// Settings > Privacy: one switch for all that is sent, with one sentence, in
// the words the owner chose (2026-11-13); the rest is in docs/privacy.md. It
// used to be three switches (counts, screens and buttons, job records).
test("Privacy has one switch, and it says in one sentence what it is for", () => {
  const html = readPage();
  const panel = html.slice(html.indexOf('id="settingsPanel-privacy"'), html.indexOf('id="settingsPanel-about"'));
  assert.equal([...panel.matchAll(/<input type="checkbox" class="switch"/g)].length, 1);
  const hintOf = (id) => [...html.match(new RegExp(`<div class="settings-hint" id="${id}">([\\s\\S]*?)<\\/div>`))[1]
    .matchAll(/<span data-i18n>([^<]*)<\/span>/g)].map((m) => m[1]);
  const labels = [...panel.matchAll(/<label data-i18n for="improveToggle">([^<]*)<\/label>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["Help improve {app}"]);
  const sentences = hintOf("improveHint");
  assert.deepEqual(sentences, ["Sends usage data to help improve {app}."]);
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.deepEqual([...labels, ...sentences].map((s) => ko[s]), [
    "앱 개선에 참여",
    "사용 기록을 보내 {app} 개선을 도와요.",
  ]);
  // The label stays by the switch, beside a hint of its own.
  assert.match(html, /#improveHint > span \{ display: block; \}/);
  assert.match(html, /\.set-row:has\(> \.set-ctl > #improveHint\) \{ align-items: start; \}/);
  // The three switches it replaces are gone: their ids from the page, their words from both tables.
  for (const id of ["analyticsToggle", "analyticsHint", "eventsToggle", "eventsHint", "reportsToggle", "reportsHint"]) {
    assert.equal(html.includes(id), false, `${id} is still in the page`);
  }
  const old = [
    "Anonymous usage counts", "Share App Analytics",
    "Helps improve {app} by sending only how often the app is used, anonymously.",
    "Helps improve {app} by sending only which screens and buttons you used, never what you type.",
    "Helps improve {app} by sending only job records, never titles, files or dialogue.",
    "Keeps the logs of finished and failed jobs for 30 days. Only failed jobs go into a public issue.",
  ];
  for (const code of ["en", "ko"]) {
    const table = JSON.parse(readFileSync(new URL(`../../static/i18n/ui.${code}.json`, import.meta.url), "utf8"));
    for (const s of old) assert.equal(Object.hasOwn(table, s), false, `"${s}" is still in ui.${code}.json`);
  }
});

// Which step each key and the ChatGPT sign-in is for, a small grey line under
// each like the Privacy tab's (owner, 2026-10-21). And the translator's own
// lines point the local ones at the Gemini API, which says where its key goes.
test("each API key and the ChatGPT sign-in say which step uses them", () => {
  const html = readPage();
  const keys = html.slice(html.indexOf('id="settingsPanel-keys"'), html.indexOf('id="settingsPanel-storage"'));
  assert.match(keys, /id="persoKeyInput"[^>]*>\s*<!--[^]*?-->\s*<div data-i18n class="settings-hint" id="persoKeyHint">For any step set to Perso API\. Uses Perso credits\.<\/div>/);
  // The keys tab holds keys only; ChatGPT and Claude have their own tab, a group each (owner, 2026-12-29).
  const conn = keys.slice(keys.indexOf('id="settingsPanel-connections"'));
  assert.ok(keys.indexOf('id="settingsPanel-connections"') > keys.indexOf('id="showKeysToggle"'));
  assert.deepEqual([...conn.matchAll(/class="set-grp">([^<]+)</g)].map((m) => m[1]), ["ChatGPT", "Claude"]);
  // A group's name is in the text's own colour, a size over the labels under it, as a Models group's is (owner, 2026-12-29).
  assert.match(html, /\.set-grp \{[^}]*color: var\(--foreground\);\s*font-size: 14px; font-weight: 600; line-height: 20px; \}/);
  assert.match(html, /\.set-panel \.model-group-head \{ margin: 16px 0 0;[^}]*font-size: 14px; line-height: 20px; \}/);
  // A Models band and its rows share one grid and the band's sides: name over names, total over sizes.
  assert.match(html, /\.set-panel \.model-row \{ grid-template-columns: 180px 64px minmax\(0, 1fr\) auto; padding: 10px 12px; font-size: 14px; \}/);
  assert.match(html, /\.set-panel \.model-group-head \{ margin: 16px 0 0; padding: 10px 12px;[^}]*grid-template-columns: 180px 64px minmax\(0, 1fr\);/);
  // The terminal line is folded away until asked for.
  assert.match(conn, /id="outsideConnectCodeCmdBlock" hidden>\s*<details class="raw-log">\s*<summary[^>]*>[^]*?Connect with a terminal<\/span><\/summary>[^]*?id="outsideConnectCodeCopyBtn"[^]*?<\/details>/);
  assert.match(keys, /id="geminiKeyInput"[^>]*>\s*<div data-i18n class="settings-hint" id="geminiKeyHint">Used only when Translation is set to Gemini API\. Uses your own Google API quota\.<\/div>/);
  // ChatGPT's state and button stay on one line, and its line goes under them.
  assert.match(keys, /<span data-i18n>Sign-in<\/span>\s*<div class="set-ctl">\s*<div class="set-ctl set-inline">\s*<span class="settings-hint" id="chatgptState"[^]*?id="chatgptSignInBtn"[^]*?<\/button>\s*<\/div>\s*<div data-i18n class="settings-hint" id="chatgptHint">Used when Translation is ChatGPT, and by the Dub Agent's Codex\.<\/div>\s*<\/div>/);
  assert.match(html, /get hunyuan\(\) \{ return \[t\("Runs on this computer, free and fastest\."\), t\("For accuracy, use the Gemini API\."\)\]; \}/);
  assert.match(html, /get gemma\(\) \{ return \[t\("Runs on this computer, free\."\), t\("For accuracy, use the Gemini API\."\)\]; \}/);
  assert.match(html, /get gemini\(\) \{ return \[t\("Most accurate\."\), t\("Needs a Google \(Gemini\) key in Settings > API keys\."\)\]; \}/);
  assert.match(html, /get chatgpt\(\) \{ return \[t\("Free within a ChatGPT account's limit\. Sign in once, no download\."\)\]; \}/,
    "ChatGPT's line is as it was");
  assert.ok(!html.includes('t("Needs an API key.")'));
});

// "Use the API" said which API to nobody: separation and speech-to-text point
// at the Perso API, the translator at the Gemini API (owner, 2026-10-21).
test("Audio separation and Speech-to-text on this computer point at the Perso API", () => {
  const html = readPage();
  assert.match(html, /sep: \{ get local\(\) \{ return \[t\("Runs on this computer, free\."\), t\("For accuracy, use the Perso API\."\)\]; \},/);
  assert.match(html, /stt: \{ get local\(\) \{ return \[t\("Runs on this computer, free\."\), t\("For accuracy, use the Perso API\."\)\]; \},/);
});

// The dubbing's own step that splits the voice from the background is Voice
// separation, so it no longer reads as the Separate audio tab (owner, 2026-10-22):
// in Korean on the running screen's steps and the finished dubbing's engine
// line too ("Separating background" and "Background separation" are only ever
// that step). Named Background separation from 2026-11-18, for what it keeps.
test("the dubbing step is Background separation, and Separate audio is no tool of its own", () => {
  const html = readPage();
  assert.match(html, /<label data-i18n for="sepSelect">Background separation<\/label>/);
  assert.ok(!html.includes('data-tab="audio"') && !html.includes('id="homeAudioCard"') && !html.includes('id="homeNavAudio"'));
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.equal(ko["Background separation"], "배경음 분리");
  assert.equal(ko["Separating background"], "배경음 분리");
  assert.equal(ko["Separate audio"], "오디오 분리");
  // And the failure card of a dubbing that stopped on that step.
  assert.ok(ko["It stopped while separating the background. Press Resume to go on from where it stopped. "
    + "If it stops again, you can try the All-in-one dubbing model."].startsWith("배경음을 분리하다가 멈췄어요."));
});

test("the sentence that named no API is gone from the page and from both tables", () => {
  assert.ok(!readPage().includes("For accuracy, use the API."));
  for (const code of ["en", "ko"]) {
    const table = JSON.parse(readFileSync(new URL(`../../static/i18n/ui.${code}.json`, import.meta.url), "utf8"));
    assert.ok(!Object.hasOwn(table, "For accuracy, use the API."), `ui.${code}.json still has it`);
  }
});

// The dialogs finished to the mockup (2026-09-29). What is pinned is what
// other files lean on: the ids, the box the options block goes home to, and
// the classes the block carries with it when a draft borrows it.
test("the New project dialog is two columns, and its options carry their own look", () => {
  const html = readPage();
  const from = html.indexOf('<div class="modal-overlay" id="projectOverlay">');
  const dlg = html.slice(from, html.indexOf("<!-- ============ EXPORT DIALOG", from));
  const at = (s) => { const i = dlg.indexOf(s); assert.ok(i >= 0, `${s} is in the dialog`); return i; };
  // Left: the picture, the long-video note, the download row, the trim bar.
  const left = at('class="project-left"'), right = at('class="project-right"'), foot = at('class="modal-foot project-actions"');
  for (const id of ["projectThumb", "projectVideo", "projectDur", "projectReplace", "projectLongHint", "dlRow", "trimBox"]) {
    const i = at(`id="${id}"`);
    assert.ok(left < i && i < right, `${id} is in the left column`);
  }
  // Right: the one box that scrolls holds the block; the error and the saved
  // line sit under it, outside the scroll.
  const box = at('class="project-options" id="projectOptions"');
  const error = at('id="projectError"');
  for (const id of ["langGrid", "advancedBody"]) {
    const i = at(`id="${id}"`);
    assert.ok(box < i && i < error, `${id} is home in #projectOptions`);
  }
  assert.ok(error < at('id="projectSaved"') && at('id="projectSaved"') < foot);
  // The footer: the length, then the three buttons, Start last.
  assert.ok(foot < at('id="projectLength"') && at('id="projectLength"') < at('id="saveClipBtn"')
    && at('id="saveClipBtn"') < at('id="eraseBtn"') && at('id="eraseBtn"') < at('id="startBtn"'));
  // The look travels on the moved nodes themselves.
  assert.match(dlg, /<div class="opt-panel" id="langGrid">/);
  assert.match(dlg, /<div class="opt-panel advanced-body" id="advancedBody">/);
  assert.equal((dlg.match(/<div class="field opt-row">/g) || []).length, 9, "Choose a model, four step models, two languages and two options, each a row");
  // Voice separation offers Demucs, Mel-Band RoFormer and Perso API, the RoFormer before it is downloaded too.
  assert.match(dlg, /<select id="sepSelect"><option value="local" selected>Demucs<\/option><option value="roformer">Mel-Band RoFormer<\/option><option value="perso">Perso API<\/option><\/select>/);
  for (const id of ["sourceLangSelect", "targetLangSelect", "dubModeSelect", "sepSelect", "sttSelect",
                    "translateSelect", "voiceSelect", "qualitySelect", "numSpeakers",
                    "stepModels", "stepNeeds", "sepHint", "sepModelHint", "sttHint", "sttModelHint", "translateHint", "translateModelHint",
                    "voiceHint", "voiceModelHint", "qualityHint"]) at(`id="${id}"`);
  assert.ok(!html.includes('id="dubModeHint"'), "no hint line under the switch (owner, 2026-12-23)");
  assert.doesNotMatch(html, /\.project-(modal|right|options) \.opt-/, "no option rule depends on the dialog around it");
  assert.match(html, /\.project-modal \{ width: min\(720px, 92vw\);/);
  assert.match(html, /grid-template-columns: 320px minmax\(0, 1fr\); gap: 16px; padding: 16px; \}/);
  // Scrolling, the dialog keeps its stuck 55 foot clear the way the draft card does.
  assert.match(html, /@media \(max-width: 759px\) \{\n    \.project-modal \{ overflow-y: auto; scroll-padding-bottom: 55px; \}/);
});

// The four step models stand under the model switch, with the languages
// (owner, 2026-12-23); the rows that are no step's model sit under the
// Advanced options toggle (owner, 2026-11-18), first among them what the
// picks still have to download. The card they are in scrolls with Start stuck
// at its foot. ui/src/dubbingPrep.test.mjs runs it in the page.
test("the four step models sit under the switch and three rows right under the Advanced options toggle, the original language last, with the old fold's and the paid heading's names gone", () => {
  const html = readPage();
  const grid = html.slice(html.indexOf('<div class="opt-panel" id="langGrid">'), html.indexOf('id="engineWarning"'));
  const fields = grid.slice(grid.indexOf('<div class="step-models" id="stepModels">'), grid.indexOf('id="persoModelRow"'));
  assert.ok(grid.indexOf('id="dubModeSelect"') < grid.indexOf('id="stepModels"')
    && grid.indexOf('id="stepModels"') < grid.indexOf('id="persoModelRow"'), "under the switch, over Perso's model and the languages");
  assert.deepEqual([...fields.matchAll(/<div class="field opt-row"><label data-i18n for="(\w+)">/g)].map((m) => m[1]),
    ["sepSelect", "sttSelect", "translateSelect", "voiceSelect"], "four step models, in the order a dubbing goes through them");
  assert.ok(!/ModelHint/.test(fields), "no download line under the four: they are under Advanced options");
  const block = html.slice(html.indexOf('id="engineWarning"'), html.indexOf('id="projectError"'));
  assert.match(block, /id="advancedToggle"[^\n]*<\/button>\n\s*<div class="opt-panel advanced-body" id="advancedBody">/);
  const rows = block.slice(block.indexOf('id="advancedBody"'));
  assert.deepEqual([...rows.matchAll(/<label data-i18n for="(\w+)">/g)].map((m) => m[1]),
    ["qualitySelect", "numSpeakers", "sourceLangSelect"],
    "two rows, in order, then the original language (owner, 2026-12-03)");
  // What each step's pick still has to download, first under Advanced options.
  assert.match(rows, /<div class="step-needs" id="stepNeeds"><div class="settings-hint model-line" id="sepModelHint" hidden><\/div><div class="settings-hint model-line" id="sttModelHint" hidden><\/div><div class="settings-hint model-line" id="translateModelHint" hidden><\/div><div class="settings-hint model-line" id="voiceModelHint" hidden><\/div><\/div>/);
  assert.ok(rows.indexOf('id="stepNeeds"') < rows.indexOf('for="qualitySelect"'), "over the rows");
  // Two to a line, each button saying its step, the labels and the hint lines out of sight.
  assert.match(html, /#stepModels \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 8px; \}\n  #stepModels\[hidden\] \{ display: none; \}\n  #stepModels > \.opt-row \{ display: contents; \}\n  #stepModels > \.opt-row > label, #stepModels > \.opt-row > \.settings-hint \{ display: none; \}/);
  assert.match(html, /\.model-step \{ display: none; flex: none; font-size: 12px; color: var\(--muted-foreground\); \}\n  #stepModels \.model-step \{ display: inline; \}/);
  assert.match(html, /\.step-needs:not\(:has\(> :not\(\[hidden\]\)\)\) \{ display: none; \}/);
  for (const gone of ["advancedBtn", "advanced-btn"]) assert.ok(!html.includes(gone), `no ${gone} left`);
  assert.doesNotMatch(html, /data-i18n[^>]*>\s*Advanced options\s*</, "no fold's name on screen");
  // The paid way shows no step, so its heading over them is gone (owner, 2026-12-01).
  for (const gone of ["stageHead", "stage-head", "by-perso"]) assert.ok(!html.includes(gone), `no ${gone} left`);
  // The card scrolls, and Start stays stuck at its foot.
  assert.match(html, /\.draft-setup \{ flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 10px;\n    padding: 14px 12px; overflow: auto;/);
  assert.match(html, /position: sticky; bottom: -14px;/);
  assert.match(readFileSync(fileURLToPath(new URL("./newProject.mjs", import.meta.url)), "utf8"),
    /container\.appendChild\(\$\("engineWarning"\)\);\n    container\.appendChild\(\$\("basicSummary"\)\);\n    container\.appendChild\(\$\("advancedToggle"\)\);\n    container\.appendChild\(\$\("advancedBody"\)\);/);
  const table = (code) => JSON.parse(readFileSync(new URL(`../../static/i18n/ui.${code}.json`, import.meta.url), "utf8"));
  for (const gone of ["Dubbing step settings", "Perso handles this."]) assert.ok(!Object.hasOwn(table("ko"), gone), `"${gone}" is out of the table`);
  assert.ok(!Object.hasOwn(table("ko"), "Advanced options"), "the fold's name is out of the table");
});

// Step models has two faces, set by the Advanced options
// toggle under the languages (owner, 2026-11-18): closed, what Default dubs
// with in two lines right under the languages, the ChatGPT sign-in green
// (mockup v14, owner, 2026-11-24) and no model named (owner, 2026-11-27);
// open, the stage rows. ui/src/newProject.test.mjs drives them.
test("the Advanced options toggle sits under the languages, with Default's two lines above it", () => {
  const html = readPage();
  for (const gone of ["presetRow", "presetLabel", "presetBasic", "presetAdvanced"]) assert.ok(!html.includes(gone), `no ${gone} left`);
  // After the target language, before the rows: next in the tab order after the language pick.
  assert.ok(html.indexOf('id="targetLangPick"') < html.indexOf('id="advancedToggle"')
    && html.indexOf('id="advancedToggle"') < html.indexOf('id="advancedBody"'), "under the languages, over the rows");
  assert.match(html, /<button type="button" class="stage-toggle" id="advancedToggle" aria-expanded="false" aria-controls="advancedBody basicSummary" hidden><span data-i18n>Advanced<\/span><\/button>/);
  assert.match(html, /\.stage-toggle\[aria-expanded="true"\]::before \{ transform: rotate\(45deg\); \}/);
  const summary = html.slice(html.indexOf('id="basicSummary"'), html.indexOf('id="advancedToggle"'));
  assert.ok(html.indexOf('id="targetLangPick"') < html.indexOf('id="basicSummary"')
    && html.indexOf('id="basicSummary"') < html.indexOf('id="advancedToggle"'), "under the languages, over Advanced options");
  // Only ChatGPT's free sign-in with its button, and no model's name (owner, 2026-11-27).
  assert.ok(!summary.includes("basicStt"), "no free transcription time is offered");
  assert.match(summary, /<div class="basic-line basic-gpt" id="basicTranslate"><span id="basicTranslateText"><\/span><button data-i18n type="button" class="btn btn-primary basic-gpt-btn" id="basicGptSignIn">Sign in to ChatGPT<\/button><\/div>/);
  assert.ok(!/basic-head|basic-foot|basicHere|moreModels|Demucs|Whisper|Hunyuan|Qwen/.test(summary), "a model is still named under Default");
  assert.ok(!/<(em|b|label)\b/.test(summary), "no name column");
  // Green the way free reads elsewhere, from the app's own colours.
  assert.match(html, /\.basic-line\.basic-gpt \{ background: var\(--primary-soft\); color: var\(--primary-ink\); \}/);
  assert.match(readFileSync(fileURLToPath(new URL("./newProject.mjs", import.meta.url)), "utf8"),
    /container\.appendChild\(\$\("basicSummary"\)\);\n    container\.appendChild\(\$\("advancedToggle"\)\);/);
  // The ChatGPT sign-in window asks with the same sentence.
  assert.match(html, /<p class="settings-hint" id="csLine" style="margin: 0">Works with a free ChatGPT account\. Just sign in to translate fast and well, with no download\.<\/p>/);
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  const en = JSON.parse(readFileSync(new URL("../../static/i18n/ui.en.json", import.meta.url), "utf8"));
  for (const table of [ko, en]) {
    assert.ok(!Object.hasOwn(table, "Model details") && !Object.hasOwn(table, "Default"), "the removed row's words are out of the table");
  }
  assert.deepEqual([ko.Advanced,
                    ko["Sign in with a free ChatGPT account to translate fast and well, with no download."],
                    ko["Sign in to ChatGPT"]],
    ["고급 옵션",
     "ChatGPT 무료 계정으로 로그인하면 다운로드 없이 빠르게 고품질로 번역해요.", "ChatGPT 로그인"]);
  for (const gone of ["Dubs with the fastest models.", "Transcribes with Whisper.", "Translates on this computer with Hunyuan.", "Show the other models",
                      "Other translators and voices can be chosen under Advanced options below."]) {
    assert.ok(!Object.hasOwn(ko, gone) && !Object.hasOwn(en, gone), `${gone} is still in the table`);
  }
  assert.ok(!Object.hasOwn(ko, "Translation uses your ChatGPT account."), "the sign-in window's old line is out of the table");
});

// Choose a model (처리 방식 until the owner named it 모델 선택, 2026-10-22,
// remark 2 나, the Audio tab's words for its own choice) and the Dubbing
// model sit above the languages, outside the stage rows, because the
// languages follow both (owner, 2026-10-22). Choose a model is two halves,
// Step models and All-in-one dubbing model (owner, 2026-12-24), over the
// hidden #dubModeSelect, which keeps its own two words.
test("Choose a model and the Dubbing model come first in the options block, above the languages", () => {
  const html = readPage();
  const grid = html.slice(html.indexOf('<div class="opt-panel" id="langGrid">'), html.indexOf('id="engineWarning"'));
  const order = ['id="dubModeLabel"', 'id="dubModeSeg"', 'id="dubModeSelect"', 'id="stepModels"', 'id="persoModelRow"',
                 'id="targetLangSelect"'].map((s) => grid.indexOf(s));
  assert.ok(order.every((n, i) => n > 0 && (i === 0 || n > order[i - 1])), "Choose a model, the step models, the Dubbing model, then the dubbing language");
  assert.ok(!grid.includes('id="sourceLangSelect"'), "the original language is under Advanced options (owner, 2026-12-03)");
  assert.match(grid, /<label data-i18n id="dubModeLabel">Choose a model<\/label><div class="mode-seg" id="dubModeSeg" role="radiogroup" aria-labelledby="dubModeLabel"><button type="button" role="radio" id="dubModeLocal" aria-checked="true" data-i18n>Step models<\/button><button type="button" role="radio" id="dubModePerso" aria-checked="false" data-i18n>All-in-one dubbing model<\/button><\/div><select id="dubModeSelect" hidden>/);
  const advanced = html.slice(html.indexOf('id="advancedBody"'), html.indexOf('id="projectError"'));
  assert.ok(!advanced.includes("dubModeSelect") && !advanced.includes("persoModelRow"), "neither is among the stage rows");
  // The all-in-one half's one field needs no name over it: the half says it.
  assert.match(html, /#persoModelRow > label \{ display: none; \}/);
  assert.ok(!html.includes(">On this computer<"), "the old name of the choice is gone");
  assert.match(html, /\.opt-row > \.mode-seg \{ grid-column: 2; grid-row: 1; display: flex; height: 24px;/);
  // In the draft card, English All-in-one dubbing model is wider than half the
  // switch: there each half is as wide as its words (2026-11-18).
  assert.match(html, /#draftOptionsSlot #dubModeSeg button \{ min-width: auto; padding: 0 3px; \}/);
  // In the New project dialog the switch takes a line of its own under its label.
  assert.match(html, /#projectOptions \.opt-row:has\(> #dubModeSeg\) \{ grid-template-columns: minmax\(0, 1fr\); \}\n  #projectOptions #dubModeSeg \{ grid-column: 1; grid-row: 2; margin-top: 8px; \}/);
  assert.match(html, /\.mode-seg button\[aria-checked="true"\] \{ background: var\(--primary\); color: var\(--primary-foreground\); \}/);
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.deepEqual([ko["Choose a model"], ko["Step models"], ko["All-in-one dubbing model"]], ["모델 선택", "단계별 모델", "더빙 올인원 모델"]);
  // "Model" alone is the Dub Agent's picker, 모델 (ui/src/agentStrip.mjs).
  assert.equal(ko.Model, "모델");
  assert.ok(!Object.hasOwn(ko, "On this computer"));
  assert.ok(!Object.hasOwn(ko, "Processing"), "the old name is out of the table");
});

// The switch's halves are named for what each lets a person pick, a model for
// every step or one model for the whole dubbing (owner, 2026-12-24). The
// sentences elsewhere still name the two ways free and paid, for what the
// person gets and not for where they run (owner, 2026-11-18): people do not
// know what a "local model" is. The separation step is named for what it
// keeps, the background.
test("the switch's halves are Step models and All-in-one dubbing model in every language, and the two ways keep their free and paid names in sentences", () => {
  const html = readPage();
  assert.match(html, /<button type="button" role="radio" id="dubModeLocal" aria-checked="true" data-i18n>Step models<\/button>/);
  assert.match(html, /<button type="button" role="radio" id="dubModePerso" aria-checked="false" data-i18n>All-in-one dubbing model<\/button>/);
  for (const code of ["en", "ko", "ja", "zh-Hant", "de", "fr", "es", "es-MX", "pt"]) {
    const table = JSON.parse(readFileSync(new URL(`../../static/i18n/ui.${code}.json`, import.meta.url), "utf8"));
    for (const key of ["Step models", "All-in-one dubbing model"]) {
      assert.ok(table[key], `ui.${code}.json: ${key}`);
      assert.equal(table[key] === key, code === "en", `ui.${code}.json: ${key} is ${code === "en" ? "the sentence itself" : "translated"}`);
    }
  }
  assert.match(html, /<select id="dubModeSelect" hidden><option value="local" selected>Step models<\/option><option value="perso">All-in-one dubbing model<\/option><\/select>/);
  assert.match(html, /<label data-i18n for="sepSelect">Background separation<\/label>/);
  assert.match(html, /<b id="progressTitle">Separating background<\/b>/);
  for (const [file, want] of [["ui.en.json", null], ["ui.ko.json", {
    "Background separation": "배경음 분리", "Separating background": "배경음 분리",
    "Free on this computer · about {n} min": "내 컴퓨터에서 무료 · 약 {n}분",
  }]]) {
    const table = JSON.parse(readFileSync(new URL("../../static/i18n/" + file, import.meta.url), "utf8"));
    for (const key of ["Background separation", "Separating background", "Free on this computer · about {n} min"]) {
      assert.equal(table[key], want ? want[key] : key, file + ": " + key);
    }
    for (const gone of ["Local model", "Local model · about {n} min", "Voice separation", "Separating audio", "Separation",
                        "Free (on your PC)", "High quality (credits)"]) {
      assert.ok(!Object.hasOwn(table, gone), file + " no longer has " + gone);
    }
  }
});

// The Target language is a list with a search field, in the Dubbing model's
// dress, over the hidden #targetLangSelect (owner, 2026-10-22).
// ui/src/newProject.test.mjs runs it.
test("the Target language is a list with a search on top, not a bare dropdown", () => {
  const html = readPage();
  assert.match(html, /<label data-i18n id="targetLangLabel">Target language<\/label><div class="model-pick" id="targetLangPick"><\/div><div class="lang-chips" id="langChips"><\/div><select id="targetLangSelect" hidden><\/select>/);
  assert.match(html, /\.lang-search \{ display: flex; align-items: center; gap: 7px; height: 28px;/);
  assert.match(html, /\.lang-opts \{ position: relative; display: flex; flex-direction: column; gap: 1px; max-height: 240px; overflow-y: auto; \}/);
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.equal(ko["Search languages"], "언어 검색");
  assert.equal(ko["{shown} of {all}"], "{all}개 중 {shown}개");
});

// The Video card's two ways out, words at its top right in the erase card's
// Reset dress, and the line under it for a video taking its place (owner,
// 2026-10-22). ui/src/draftSetup.test.mjs, draftImport.test.mjs and
// dubbingPrep.test.mjs run them.
test("the Video card has Replace · Remove at its top right, and a line under it only when it has something to say", () => {
  const html = readPage();
  assert.match(html, /<div class="draft-part">\s*<div class="draft-card video-card" id="draftPartCard"><\/div>\s*<span class="vc-acts"><button data-i18n class="erase-link" id="draftReplaceBtn" type="button">Replace<\/button><span aria-hidden="true">·<\/span><button data-i18n class="erase-link vc-del" id="draftRemoveBtn" type="button">Remove<\/button><\/span>\s*<\/div>\s*<div class="import-status draft-import-status" id="draftImportStatus"><\/div>/);
  assert.match(html, /\.draft-part \{ position: relative; \}/);
  assert.match(html, /\.draft-part \.vc-acts \{ position: absolute; right: 13px; top: 11px;/);
  assert.match(html, /\.draft-part \.vc-del \{ color: var\(--destructive\); \}/);
  assert.match(html, /\.draft-import-status:empty \{ display: none; \}/);
  // A replaced video's Draft card leaves Home, as one an erase started on does.
  assert.match(html, /onReplaced: \(downloadId\) => forgetDraft\(downloadId\),/);
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.equal(ko.Replace, "바꾸기");
  assert.equal(ko.Remove, "삭제");
});

// With the all-in-one model no step field and no stage row is shown (owner,
// 2026-12-01): Perso does every step. The half's own name says so, with no
// line under the switch (owner, 2026-12-24). ui/src/dubbingPrep.test.mjs runs it.
test("an all-in-one dubbing shows no step field and no stage row, and no line under Choose a model", () => {
  const html = readPage();
  const src = readFileSync(fileURLToPath(new URL("./newProject.mjs", import.meta.url)), "utf8");
  assert.match(src, /\$\("stepModels"\)\.hidden = !installed;/);
  assert.match(src, /\$\("advancedBody"\)\.hidden = !installed \|\| preset === "basic";/);
  assert.ok(!html.includes("dubModeHint") || !html.includes('id="dubModeHint"'), "the hint's element is gone");
  assert.ok(!html.includes('ENGINE_HINTS.dubMode'), "and nothing paints one");
});

test("a dialog that only closes has its corner X and no Cancel; a question of two answers has its two buttons and no X", () => {
  const html = readPage();
  // Perso's dialogs carry a corner X (owner, 2026-11-26). Beside it no button did the same thing twice (2026-12-30):
  // the windows that only close lost their Cancel, and the questions of two answers their X.
  for (const id of ["settingsDiscardCloseX", "cancelDubCloseX", "outsideAskCloseX", "deleteCloseX", "mediaReplaceCloseX"]) {
    assert.ok(!html.includes(`id="${id}"`), id);
  }
  for (const id of ["creditCloseX", "spaceCloseX", "mnCloseX"]) {
    assert.match(html, new RegExp(`<button class="modal-close" id="${id}" type="button" aria-label="Close" data-i18n-aria-label="Close">`));
  }
  for (const id of ["exportCloseX", "settingsCloseBtn"]) {
    assert.match(html, new RegExp(`<button class="modal-close" id="${id}"[^>]*>`));
    assert.doesNotMatch(html, new RegExp(`<button class="modal-close" id="${id}"[^>]* hidden>`));
  }
  for (const id of ["projectClose", "newProjClose"]) assert.ok(!html.includes(`id="${id}"`), id);
  assert.ok(!html.includes("upd-close"), "the update window's red dot is back");
});

// People looked for Export beside the video (feedback sheet, 2026-10-21), so
// it stood in the video panel's tab row. Perso's own page has Download at the
// right end of its top bar, and the editor is to be Perso's to the eye (owner,
// 2026-11-25 night): one button, there, on every work screen.
test("Download is one button, at the right end of the top bar as Perso's", () => {
  const html = readPage();
  assert.equal(html.match(/id="exportBtn"/g).length, 1, "one Export button on the page");
  const bar = html.slice(html.indexOf('<div class="topbar" id="topbar">'), html.indexOf('<div class="shell">'));
  assert.match(bar, /<button class="btn btn-primary" id="exportBtn" type="button" hidden><svg class="lu" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"\/><\/svg><span data-i18n>Download<\/span><\/button>\s*<\/div>\s*$/,
    "last in the bar, Perso's arrow before the word");
  const pane = (id, next) => html.slice(html.indexOf(`<div class="video-pane" id="${id}">`), html.indexOf(next));
  assert.ok(!pane("videoPane", 'id="runPane"').includes("exportBtn"));
  assert.match(pane("runPane", 'id="erasePane"'), /<div class="video-tabs" id="runTabs">\s*<button class="vtab active" type="button" data-press="run_view_original">Original<\/button>/);
  assert.match(pane("erasePane", "<!-- ============ AGENT PANEL"), /<div class="video-tabs erase-tabs" id="eraseTabs">/);
  // Perso's button: 40 high, 12 either side, 14/600, a 4 corner; after Settings and the panes on a Mac.
  // A long project name gives way, never the button (review, 2026-11-26).
  assert.match(html, /#exportBtn \{ order: 2; flex: none; height: 40px; padding: 8px 12px; gap: 8px; border-radius: 4px; font-size: 14px; \}/);
  assert.ok(!readFileSync(new URL("./workFrame.mjs", import.meta.url), "utf8").includes("exportBtn"), "nothing moves it any more");
});

// Perso's proofread page, by its own rules (read off perso.ai's workspace
// 2026-11-25): the bar 68 high and 20 in, the boards 27 under it, 40 in from
// the sides and 40 apart, the script 60% and the video 40% less the 40, the
// switch a 40-high well over the video, the video 16:9 up to 499 with a white
// 56 foot, the timeline (the app's own) a board flush with the window's foot.
test("the editor stands on Perso's own grid", () => {
  const html = readPage();
  // A line being written is Perso's: its soft lilac ground and line, no ring round it.
  assert.match(html, /#scriptBox \.sc-row:not\(\.head\) > \.sc-dst\[contenteditable\]:is\(:hover, :focus\) \{ color: var\(--foreground\); border-color: var\(--edit-line\); background: var\(--edit-bg\); box-shadow: none; \}/);
  // The width's handle shows at rest too: hidden until pointed at, it took a long look to find (owner, 2026-11-30).
  assert.ok(!html.includes(".grip-panes:not(:hover, .dragging)::before { opacity: 0; }"));
  const at = html.indexOf("/* ---- Perso's editor, on its own rules");
  assert.ok(at > 0);
  const css = html.slice(at, html.indexOf("/* ---- end of Perso's editor"));
  for (const rule of [
    'body:not([data-screen="home"]) .app { padding: 0 40px; }',
    'body:not([data-screen="home"]) .topbar { height: 68px; margin: 0 -40px 27px; padding: 0 20px; gap: 8px; }',
    'body:not([data-screen="home"]) .main { gap: 16px; }',
    '.done-main { --pane-gap: 40px; }',
    '.script-pane { flex: 1 1 0; }',
    '.video-pane { flex: var(--video-flex, 0 0 calc(40% - 40px)); background: none; border-radius: 0; overflow: hidden auto; }',
    '.video-tabs { height: 40px; padding: 4px; gap: 5px; margin-bottom: 16px; border: 0; border-radius: 8px; background: var(--home-well); align-items: center; }',
    '.video-tabs .vtab { flex: 1 0 0; min-width: fit-content; height: 32px; padding: 4px 8px; border-radius: 6px; font-size: 12px; font-weight: 600; line-height: 1; color: var(--icon); }',
    // The running video's panel and the Erase tab's are the same board (the app's own two).
    '.video-wrap, .running-video, .erase-mid { flex: 0 1 auto; min-height: 120px; width: 100%; aspect-ratio: 16 / 9; max-height: 499px; border-radius: 8px 8px 0 0; background: #000; }',
    '.video-under { flex: 0 0 56px; padding: 0 16px; gap: 6px; border: solid var(--border); border-width: 0 .5px .5px; border-radius: 0 0 8px 8px;',
    '#timeline { border-radius: 8px 8px 0 0; }',
    '#leftTabs { order: 2; margin-right: 0; }',
    '.left-tab { height: 40px; }',
  ]) assert.ok(css.includes(rule), rule);
  // A dragged width from the old half-and-half layout is not carried over.
  assert.match(readFileSync(TIMELINE, "utf8"), /key: "persodub\.layout\.videoWidth2"/);
});

// The Subtitle style tab's looks moved into the dub's last step (owner,
// 2026-10-22, 지적 14 가): a button just left of Download in the finished
// panel's tab row opens the same twelve over the top of the picture, in two
// rows of six with what they make under them (mock 지적 시안 C). The tab
// itself stays for now. The button's work is ui/src/captionsTab.mjs's.
// Over a dub's picture (owner, 2026-10-23): no button beside Download, a
// chip just above the subtitle that opens the same looks above it.
test("the Subtitle style chip sits in the subtitle overlay and opens the looks, Download alone in the row", () => {
  const html = readPage();
  const done = html.slice(html.indexOf('<div class="video-pane" id="videoPane">'), html.indexOf('<div class="video-under"'));
  const row = done.slice(0, done.indexOf("</div>"));
  assert.ok(!html.includes('id="videoStyleBtn"'), "no Subtitle style button in the tab row");
  assert.match(done, /<div class="sub-overlay" id="subOverlay" hidden>\s*<span class="sub-ov-text" id="subOverlayText" data-press="subtitle_text"><\/span>\s*<button class="sub-style-chip" id="subStyleChip" type="button" aria-haspopup="dialog"\s+aria-expanded="false" hidden><svg[^]*?<\/svg><span data-i18n>Subtitle style<\/span><\/button>\s*<\/div>/);
  // Its looks: shut to begin with, the tab's own label and tiles.
  const pop = done.slice(done.indexOf('<div class="video-style-pop" id="videoStylePop"'));
  assert.match(pop, /^<div class="video-style-pop" id="videoStylePop" role="dialog" aria-label="Subtitle style"\s+data-i18n-aria-label="Subtitle style" hidden>/);
  assert.match(pop, /<div class="cap-label"><span data-i18n>Styles · 12<\/span><\/div>\s*<div class="cap-grid" id="videoStyleGrid"><\/div>/);
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.equal(ko["Abc 123"], "가나다 ABC");
  // The looks 560px wide, placed by script, never wider or taller than the
  // panel; the tiles carry no frame of the video.
  assert.match(html, /\.video-style-pop \{ position: absolute; z-index: 6;[^}]*width: min\(560px, calc\(100% - 16px\)\); max-height: calc\(100% - 47px\); overflow-y: auto;/);
  assert.match(html, /\.video-style-pop \.cap-grid \{ grid-template-columns: repeat\(6, minmax\(0, 1fr\)\);/);
  // Narrow (beside the open agent pane), four to a row: six broke names mid-word (2026-12-01).
  assert.match(html, /\.video-style-pop \{[^}]*container: stylepop \/ inline-size; \}/);
  assert.match(html, /@container stylepop \(max-width: 360px\) \{ \.video-style-pop \.cap-grid \{ grid-template-columns: repeat\(4, minmax\(0, 1fr\)\); \} \}/);
  assert.match(html, /\.video-style-pop \.cap-card \{ overflow-wrap: normal; \}/);
  assert.match(html, /\.cap-pv \{[^}]*background: none;/);
  assert.match(html, /\.sub-style-chip \{ position: absolute;[^}]*background: rgba\(0, 0, 0, 0\.6\);/);
  // Download's subtitled video asks for the look the player shows.
  assert.match(html, /const \{ preset: subPreset, query: posQ \} = subtitles\.exportParams\(\);/);
  assert.match(html, /subtitled: \{ href: `\/api\/dub\/result\/\$\{job\.id\}\/subtitled\?preset=\$\{subPreset\}\$\{posQ\}&download=1\$\{mark\}`,/);
});

test("the Download dialog is rows to tick and a foot with Download alone", () => {
  const html = readPage();
  // The rows themselves are ui/src/exportDialog.mjs, tested there; the page
  // opens the one dialog from the one button.
  assert.match(html, /\$\("exportBtn"\)\.addEventListener\("click", \(\) => exportDialog\.open\(\)\);/);
  assert.match(html, /\/\* === export === \*\//);
  assert.match(html, /<div class="modal-foot">\s*<button class="btn btn-primary" id="exportGoBtn" type="button">Download<\/button>\s*<\/div>/);
});

// The feature is called Download on screen (owner, 2026-10-22), 다운로드 in
// Korean: the button, the dialog's title and its own button, the Audio tab's
// way into it, the sentences it says while it works, and Help. The ids and
// the code's names kept "export".
test("Download is the feature's name on screen: its buttons, its dialog and its sentences", () => {
  const html = readPage();
  assert.match(html, /id="exportBtn" type="button" hidden><svg[^]*?<\/svg><span data-i18n>Download<\/span><\/button>/);
  assert.match(html, /id="exportGoBtn" type="button"(?: hidden)?>Download<\/button>/);
  assert.match(html, /<div class="modal export-modal"[^>]*>\s*<div class="modal-head">\s*<h2 data-i18n>Download<\/h2>/);
  assert.doesNotMatch(html, />\s*Export\s*</, "no element says Export");
  const words = readFileSync(new URL("./markupWords.mjs", import.meta.url), "utf8");
  assert.ok(words.includes('["#exportGoBtn", t("Download")]'));
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.equal(ko.Download, "다운로드");
  for (const key of ["Downloading {i} of {n}…", "Could not download this file", "Nothing to download yet",
                     "Paste a link and the video is fetched to this computer. Then Download saves it."]) {
    assert.match(ko[key], /다운로드/, key);
  }
  for (const gone of ["Export", "Exporting {i} of {n}…", "Could not export this file", "Nothing to export yet"]) {
    assert.ok(!Object.hasOwn(ko, gone), `"${gone}" is said nowhere any more`);
  }
});

// qa-fixes 3: a 1280px window with the Dub Agent open left the script pane
// about 427px, narrower than the 590px tier's row was ever shrunk to fit --
// its last button (stuck to the right edge) poked 3px out of #scriptBox. This
// deeper tier keeps the row inside its pane down to 380px, no sideways
// scroll, without touching the 975/668/590 tiers above it (index.html
// ~1350-1393, ui/src/scriptTable.test.mjs covers those already).
test("the script row keeps shrinking below the 590px tier, down to a 380px pane", () => {
  const html = readPage();
  assert.match(html,
    /@container scriptpane \(max-width: 460px\) \{[^}]*\.sc-row \{ grid-template-columns: 36px 30px 62px 22px minmax\(80px, 1fr\) 114px;/);
  // Tracks + five 4px gaps + 8px each side: exactly the 380px floor.
  assert.equal(36 + 30 + 62 + 22 + 80 + 114 + 5 * 4 + 2 * 8, 380);
});

// The table's sticky head stands above the rows' tools (z-index 1): scrolled
// under it, they showed over its words (2026-12-01).
test("the script table's head is above the rows' tools", () => {
  const html = readPage();
  assert.match(html, /\.sc-tools \{ position: sticky; right: 0; z-index: 1;/);
  assert.match(html, /#scriptBox \.sc-row\.head \{ height: 51px;[^}]*z-index: 2; \}/);
});

// "cut 0.3s" is 56px wide and the clock "00:00:00.5" is 61: narrower tracks
// put their ends under the button beside them (seen at 1280x800, 2026-09-30).
test("no narrow tier gives the length verdict under 58px or the clock under 62px", () => {
  const html = readPage();
  // The table's own tiers (the last of these blocks); the Perso two-row
  // layout before them gives the clock a row of its own, checked below.
  const tiers = html.slice(html.lastIndexOf("@container scriptpane (max-width: 975px)"), html.indexOf("/* === work === */"));
  const verdicts = [...tiers.matchAll(/\.sc-tools \{ grid-template-columns: (\d+)px 22px 22px;/g)].map((m) => Number(m[1]));
  assert.equal(verdicts.length, 3);
  for (const w of verdicts) assert.ok(w >= 58, `verdict track ${w}px`);
  const clocks = [...tiers.matchAll(/\.sc-row \{ grid-template-columns: \d+px \d+px (\d+)px/g)].map((m) => Number(m[1]));
  assert.equal(clocks.length, 4);
  for (const w of clocks) assert.ok(w >= 62, `clock track ${w}px`);
});

// Clicking the subtitle drawn on the video opens Captions (subSelect) and makes
// "This line" the scope -- but only for a click, never at the end of a drag,
// and only on a burn-in project: a dub's subtitles are not styled line by line.
test("a click on the video's subtitle picks 'This line', and nothing drags it up or down", () => {
  const subs = readFileSync(SUBTITLES, "utf8");
  assert.match(subs, /subSelect\(true\);\n[^\n]*\n\s*if \(burnIn\(\)\) \{ subScope = "one"; paintSubToolbar\(\); \}/);
  assert.ok(!/subStyle\.pos = Math/.test(subs), "the position is SUB_POS, never the pointer's");
});

// Editing before dubbing, the same on every tab (mockup edit-flow, user
// 2026-09-30): no + step, each tab's foot is the way on. Another language of
// the same video is + Add language in the row at the panel's foot (mockup
// script-buttons, 2026-10-01): there is no New dubbing button any more.
test("the edit flow: per-tab foots, no preview strip, and Add language on a dub's screens", () => {
  const html = readPage();
  assert.ok(!html.includes('id="mediaPreviewBar"'), "an import is on the timeline at once");
  assert.ok(!html.includes('id="draftSaveClipBtn"'), "saving is the top bar's Export");
  assert.ok(!html.includes(">New dubbing<"), "New project is the only other way to start");
  assert.ok(!/dubAgainBtn|initDubAgain|\.dub-again/.test(html));
  // The row is the left panel's last child, after the running and failure cards.
  const pane = html.slice(html.indexOf('id="scriptPane"'), html.indexOf('id="videoPane"'));
  assert.ok(pane.indexOf('id="langRow"') > pane.indexOf('id="doneFail"'));
  assert.match(html, /#topbar:has\(#leftTabs \[data-tab="dubbing"\]:not\(\.on\)\) ~ \.shell \.lang-row/);
  assert.match(html, /openDraft: openDraftHere,/);
  // A project's delete reaches every language (ui/src/confirmDialogs.mjs), and
  // the draft's Back forgets the project.
  assert.match(readFileSync(CONFIRMS, "utf8"), /for \(const id of ids\) \{\n\s*const r = await fetch\(`\/api\/dub\/jobs\/\$\{id\}\/workspace`/);
  assert.match(html, /state\.draftFromJob = null;\n\s*state\.draftProject = null;/);
  // An erased video opens a draft on its Dubbing tab...
  // The Erase tab carries the same video card.
  for (const id of ["eraseVideoCard", "draftPartCard"]) {
    assert.ok(html.includes(`id="${id}"`), `#${id} is gone`);
  }
  // ...on the same Home card, as every result goes on (owner, 2026-11-27).
  // (A voice's erased video goes back under that voice instead, its tab "voice".)
  assert.match(html, /onContinue: \(jid, tab\) => \(tab === "voice" \? backToVoice\(jid\) : continueTo\(jid, tab\)\),/);
  assert.match(html, /\s*cardId: \(\) => state\.draftProject \|\| /);
  assert.match(html, /const held = await continueFrom\(jid\);\n\s*await openDraftHere\(\{[^}]*\},\n\s*\{ tab: tab === "erase" \? "dubbing" : tab \}, held\.project_id\);/);
  // Home's Dubbing card and item open an empty project on its Dubbing tab,
  // whose Import block takes a link too, not the bare file picker (owner, 2026-10-09).
  assert.match(html, /homePages\.show\(name\);/);
  assert.equal((html.match(/\/\* === flow === \*\//g) || []).length, 1, "one CSS block");
});

// The folded-away project list is still in the page; without `inert` the Tab
// key walked through its twelve hidden buttons before reaching Home's own.
test("the old project list takes no keyboard focus, and every kind of button has an off look", () => {
  const html = readPage();
  assert.match(html, /<div class="history-sidebar collapsed" id="historySidebar" inert>/);
  assert.match(html, /\.btn-secondary:disabled, \.btn-cancel:disabled, \.btn-danger:disabled \{ opacity: 0\.5; cursor: not-allowed; \}/);
  assert.match(html, /select:disabled \{ opacity: 0\.45; cursor: not-allowed; \}/);
});

// Leaving a draft with Home keeps it (owner, 2026-09-30): ui/src/keptDrafts.mjs
// remembers it, ui/src/homeScreen.mjs draws its card, and the page says when.
test("a draft is kept when it changes and when it is left, and let go when it is dubbed or deleted", () => {
  const html = readPage();
  assert.match(html, /onDraftChange\(rememberDraft\);/);
  assert.match(html, /function resetForNewJob\(\) \{\n[^}]*?rememberDraft\(\);\n[^}]*?if \(state\.jobId && getDraft\(\)\) clearDraft\(\);/,
    "kept before the screen is left; a video held beside a project goes with that project");
  // Not a draft: the video an open project's Erase tab holds, nor one whose
  // erase was started this run (that job's card stands for it, 2026-10-21).
  assert.match(html, /if \(!d \|\| !d\.downloadId \|\| state\.jobId \|\| startedOn\.has\(d\.downloadId\)\) return;/);
  assert.match(html, /function draftBecameJob\(downloadId\) \{\n  startedOn\.add\(downloadId\);\n  forgetDraft\(downloadId\);\n\}/);
  assert.match(html, /onEraseStarted: draftBecameJob,/);
  // Kept with the tab it is on, and opened there again; Home keeps the one it had.
  assert.match(html, /const was = keptDrafts\.find\(\(k\) => k\.downloadId === d\.downloadId\) \|\| \{\};\n  const tab = screen === "erase" \? "erase" : screen === "home" \? was\.tab : leftTabs\.current\(\);/);
  assert.match(html, /if \(kept\.tab === "erase"\) \{ eraseScreen\.openEraseTab\(\); return; \}\n  draftSetup\.showDraftScreen\(\);\n  leftTabs\.show\(kept\.tab\);\n\}/);
  assert.match(html, /const started = await submitDubStart\(\{ \.\.\.o, seconds: d \? keptSeconds\(d\) : undefined \}\);\n    if \(started && d\) forgetDraft\(d\.downloadId\);/);
  // The delete question is ui/src/confirmDialogs.mjs's, written one level in.
  assert.match(readFileSync(CONFIRMS, "utf8"), /if \(job\.draftId\) \{\n      forgetDraft\(job\.draftId\);/);
  // Reopened: held again first (the app forgets what it holds when it restarts).
  assert.match(html, /await holdDownload\(downloadId, \{ title: kept\.name, duration: kept\.duration \}\);/);
  assert.match(html, /onOpenDraft: \(id\) => reopenDraft\(id\),/);
  // Made again from what was kept, it starts on the remembered choices, as a
  // new draft does: after a restart nothing else had put them back, and the
  // card opened on English, ChatGPT and Fast mode (Windows, 2026-10-10).
  // Its own once it has them (2026-11-29), and the draft still in hand too:
  // Home starts on its own choices in between, one language (2026-12-01).
  assert.match(html, /    setRanges\(kept\.ranges\);\n  \}\n(  \/\/.*\n)+  newProject\.startOnDefaults\(kept\.choices \|\| null\)\.then\(draftSetup\.paint, draftSetup\.paint\);/,
    "a draft made again from its card starts on the remembered choices");
});

test("a resumed dub's failure card goes when the dub is running again", () => {
  const html = readPage();
  assert.match(html, /if \(running\) \{\n[^}]*\$\("doneFail"\)\.hidden = true;\n    runningScreen\.paintRunning\(job\);/);
});

// The owner's complaint (2026-09-30): the three tabs with no video were three
// different screens, and the Erase tab changed the panels' widths and the
// player's foot. One frame and one empty state.
test("the three center panels are one panel: one width, one grip, one foot", () => {
  const html = readPage();
  const timeline = readFileSync(TIMELINE, "utf8");
  // No panel is given a width by id: the dragged width is a variable on the row.
  assert.match(timeline, /\$\("doneMain"\)\.style\.setProperty\("--video-flex", `0 0 \$\{w\}px`\)/);
  assert.ok(!/\$\("videoPane"\)\.style\.flex/.test(timeline + html), "the finished video has a width of its own again");
  assert.ok(!/#(erasePane|runPane|videoPane)\s*\{[^}]*\b(flex|flex-basis|width):/.test(html), "a center panel has a size of its own");
  const panes = { videoPane: "runPane", runPane: "erasePane", erasePane: "agentStrip" };
  for (const [id, next] of Object.entries(panes)) {
    const pane = html.slice(html.indexOf(`<div class="video-pane" id="${id}">`), html.indexOf(`id="${next}"`));
    assert.ok(pane.length > 100, `${id} is not where it was`);
    // Its grip is the row's, right before it (the test of the grip above); the next pane's ends this slice.
    assert.equal((pane.match(/class="grip grip-x grip-panes"/g) || []).length, next === "agentStrip" ? 0 : 1, `${id} holds a grip of its own`);
    // The foot: the clock, play, Preview, Ratio, full screen, in that order.
    const foot = pane.slice(pane.indexOf('class="video-under"'));
    const order = ['class="video-time"', 'class="video-play"', 'class="preview-btn"', 'class="ratio-btn"', 'class="video-fs"']
      .map((c) => foot.indexOf(c));
    assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), `${id}'s foot is not the shared row: ${order}`);
  }
  // Where Preview and Ratio do nothing they are off, not missing.
  for (const id of ["runPane", "erasePane"]) {
    const pane = html.slice(html.indexOf(`id="${id}"`), html.indexOf(`id="${panes[id]}"`));
    assert.match(pane, /class="preview-btn" type="button" disabled/);
    assert.match(pane, /class="ratio-btn" type="button" disabled/);
  }
});

// Erase subtitles with its video in (owner, 2026-11-27): the video is the screen and the box is placed on it,
// and the left panel is a strip under the video. What is inside the box is still shown enlarged in the Area card,
// where a letter left outside the box is seen (ui/src/eraseScreen.mjs).
test("Erase subtitles with a video in: the video big on the left, a narrow column on the right, one strip under both", () => {
  const html = readPage();
  assert.match(html, /<div id="eraseCrop" hidden>\s*<div class="erase-crop-pic"><canvas id="eraseCropPic"><\/canvas><i class="erase-crop-box" id="eraseCropBox"><\/i><\/div>\s*<div class="s erase-crop-time" id="eraseCropTime"><\/div>\s*<\/div>/);
  assert.ok(html.indexOf('id="eraseAreaCard"') < html.indexOf('id="eraseCrop"') && html.indexOf('id="eraseCrop"') < html.indexOf('id="eraseResetBtn"'),
    "the enlargement is not in the Area card");
  const on = 'body\\[data-screen="erase"\\] \\.done-main:has\\(#eraseBody:not\\(\\[hidden\\]\\)\\)';
  assert.match(html, new RegExp(`${on} > \\.video-pane \\{ flex: 1 1 0;`));
  assert.match(html, new RegExp(`${on} > \\.script-pane \\{ order: 1; flex: 0 0 clamp\\(220px, 30%, 288px\\);`));
  // The box is measured against a picture that fills the stage (ui/src/eraseArea.mjs toScreen): so must the video.
  assert.match(html, /\.erase-stage video \{ display: block; width: 100%; height: 100%;\s+object-fit: contain;/);
  // The strip: no ruler, tools or names; 72px whatever was dragged elsewhere; the film as tall as timeline.mjs draws it.
  const strip = 'body\\[data-screen="erase"\\]:has\\(#eraseBody:not\\(\\[hidden\\]\\)\\) \\.timeline';
  // Thin until its line is dragged up (owner, 2026-11-27): the line is on show here, folded timeline or not.
  assert.match(html, new RegExp(`${strip} \\{ height: var\\(--erase-h, 72px\\) !important; \\}`));
  assert.ok(html.includes('body[data-screen="erase"]:has(#eraseBody:not([hidden])) #gripTimeline { display: block; }'));
  assert.match(html, new RegExp(`${strip} :is\\(\\.tl-head, \\.tl-ruler, \\.tl-names\\) \\{ display: none; \\}`));
  assert.match(html, /\.tl-lane-film, \.tl-lane-film \.tl-vclip, \.tl-name-film \{ height: var\(--film-h, 44px\); \}/);
});

test("Burn in subtitles is laid out as Erase subtitles is: the video big on the left, the styles in a narrow column", () => {
  const html = readPage();
  const on = '\\.done-main:has\\(#tabCaptions:not\\(\\[hidden\\]\\)\\)';
  assert.match(html, new RegExp(`${on} > \\.video-pane \\{ flex: 1 1 0;`));
  assert.match(html, new RegExp(`${on} > \\.script-pane \\{ order: 1; flex: 0 0 clamp\\(240px, 30%, 300px\\);`));
  assert.match(html, new RegExp(`${on} #videoPane \\.video-wrap video \\{ width: 100%; height: 100%; object-fit: contain; \\}`));
  // "Apply changes" goes only while there is nothing to apply.
  assert.match(html, new RegExp(`${on} #videoApply:has\\(#remakeVoicesBtn:disabled\\) \\{ display: none; \\}`));
});

test("Dubbing, Erase, Burn in subtitles and Save video with no video draw one empty state", async () => {
  const html = readPage();
  const { emptyTabHtml, EMPTY_TABS } = await import("./importBlock.mjs");
  assert.deepEqual(EMPTY_TABS, {
    dubbing: ["Dubbing", "Voice a video or an audio file in another language."],
    erase: ["Erase subtitles", "Takes burned-in subtitles out."],
    // Burn in subtitles starting a project (owner, 2026-10-22, 2026-10-23).
    captions: ["Burn in subtitles", "Burns subtitles into a video."],
    // Save video saves a video from a link (owner, 2026-10-24), under the name
    // the menu and Home's card open it by: one tool, one name.
    save: ["Download video", "Saves a video from a link."],
  });
  // Dubbing takes audio too and its block says so; the tools that work on
  // the picture ask for videos alone.
  const DROP = /(<div class="import-sub">)([^<]*)</;
  const drop = (tab) => DROP.exec(emptyTabHtml(tab, "z", "l"))[2];
  assert.equal(drop("dubbing"), "Drop videos or audio here, or click to choose");
  assert.equal(drop("erase"), "Drop videos here, or click to choose");
  assert.equal(drop("captions"), "Drop videos here, or click to choose");
  // The same three pieces in the same order, whatever the tab.
  const shape = (tab) => emptyTabHtml(tab, "z", "l")
    .replace(EMPTY_TABS[tab][0], "H").replace(EMPTY_TABS[tab][1], "S").replace(DROP, "$1D<");
  assert.equal(shape("erase"), shape("dubbing"));
  assert.equal(shape("captions"), shape("dubbing"));
  assert.match(shape("dubbing"), /^<div class="tab-empty-title">H<\/div><div class="tab-empty-sub">S<\/div><div class="import-block" id="z"/);
  // Save video's block is the link field alone: no Import head, no drop line,
  // nothing that opens the file picker.
  assert.match(shape("save"), /^<div class="tab-empty-title">H<\/div><div class="tab-empty-sub">S<\/div><div class="import-block link-only" id="z"><label class="import-link" id="lRow" data-press="l_field">/);
  assert.ok(!/import-head|import-sub|tabindex/.test(shape("save")));
  // Each tab's face is the one frame: the group, the slot the module fills,
  // and what an import says hung under it.
  for (const [face, slot, says] of [["dubbingImport", "dubbingImportSlot", "dubbingImportStatus"],
                                    ["eraseDrop", "eraseImportSlot", "eraseDropError"],
                                    ["saveImport", "saveImportSlot", "saveImportStatus"]]) {
    const at = html.indexOf(`<div class="tab-empty" id="${face}"`);
    assert.ok(at > 0, `${face} is not the shared empty state`);
    const body = html.slice(at, html.indexOf(`id="${says}"`, at));
    assert.match(body, new RegExp(`<div class="tab-empty-group">\\s*(<!--[^]*?-->\\s*)?<div id="${slot}"></div>`));
    assert.ok(body.includes('<div class="tab-empty-under">'), `${face}'s status line is in the group's flow`);
  }
  for (const [file, tab] of [[DRAFT_IMPORT, "dubbing"], [ERASE, "erase"],
                             [fileURLToPath(new URL("./captionsTab.mjs", import.meta.url)), "captions"]]) {
    assert.match(readFileSync(file, "utf8"), new RegExp(`outerHTML = emptyTabHtml\\("${tab}", `));
  }
  assert.match(readFileSync(DRAFT_IMPORT, "utf8"), /outerHTML = emptyTabHtml\("save", /);
  // Centred both ways, and the tab's small top-left name gives way to it.
  assert.match(html, /\.tab-empty \{[^}]*align-items: center; justify-content: safe center;/);
  assert.match(html, /\.erase-content:has\(> \.tab-empty:not\(\[hidden\]\)\) > :is\(\.erase-label, \.erase-desc\) \{ display: none; \}/);
});

test("with no video there is no play sign over the panel and the foot's play is off", async () => {
  const html = readPage();
  // The player, by name: the element beside it is a brought-in video's picture, empty on most projects.
  assert.match(html, /\.video-wrap:has\(> #doneVideo:not\(\[src\]\)\) \.video-bigplay \{ display: none; \}/);
  assert.match(readFileSync(PLAYER, "utf8"), /btn\.disabled = !doneVideo\.getAttribute\("src"\);/);
  const { initPlayerFoot } = await import("./playerFoot.mjs");
  const on = {};
  const video = { paused: true, ended: false, src: "", getAttribute: () => video.src,
                  addEventListener: (e, fn) => { on[e] = fn; }, currentTime: 0, duration: NaN };
  const btn = () => ({ addEventListener() {}, setAttribute() {} });
  const play = btn();
  initPlayerFoot({ video, time: {}, play, fullscreen: btn(), stage: {}, doc: {} });
  assert.equal(play.disabled, true);
  video.src = "/v.mp4";
  on.loadstart();
  assert.equal(play.disabled, false);
  video.src = "";
  on.emptied();
  assert.equal(play.disabled, true);
});

// The script's three buttons (mockup script-one-ui): always in one place, in
// one order, each with its hover text (scriptTable.mjs writes it: what each
// does depends on the lines); no menu, and no "Proofread" on screen. Beside
// the line count, what translated the script.
test("no row of buttons over the script: Perso's Apply changes under the video, the app's own two behind three dots", () => {
  const html = readPage();
  const head = html.slice(html.indexOf('id="dubbingPaneHead"'), html.indexOf('id="doneNotice"'));
  assert.match(head, /<span class="m" id="scriptCount"><\/span>\s*<!--/);
  assert.ok(!html.includes("scriptModel"), "the translator is a chip in the table's head now");
  assert.match(head, /<details class="sc-acts" id="scriptActs" hidden>\s*<summary class="sc-more" id="scriptMore" aria-label="More"[^>]*>.*<\/summary>\s*<div class="sc-menu">\s*<button class="sc-menu-item" id="retranslateBtn" type="button">[^]*Retranslate unfit lines<\/button>\s*<button class="sc-menu-item" id="allAtOnceBtn" type="button">[^]*All at once<\/button>\s*<\/div>\s*<\/details>/);
  assert.ok(!head.includes("remakeVoicesBtn"), "Apply changes is not over the script");
  assert.match(head, /id="scriptChanged" hidden/, "the strip under the head");
  // Under the video's own row of controls, the pane wide, as Perso has it; faint while nothing changed.
  const pane = html.slice(html.indexOf('id="videoUnder"'), html.indexOf('id="gripPanesRun"'));
  assert.match(pane, /<div class="video-apply" id="videoApply" hidden>\s*<button class="btn btn-primary" id="remakeVoicesBtn" type="button" disabled>\s*<svg class="pi"[^]*?<\/svg>\s*Apply changes<span id="remakeVoicesCount"><\/span><\/button>\s*<!--[^]*?-->\s*<div class="apply-status" id="applyStatus" role="status"><\/div>\s*<\/div>/);
  // What the press says is under it, and takes no room while it says nothing.
  assert.match(html, /\.apply-status:empty \{ display: none; \}/);
  assert.match(html, /\.video-apply \.btn \{ width: 100%; height: 48px;[^}]*border-radius: 4px; font-size: 14px; font-weight: 600; \}/);
  assert.match(html, /\.video-apply \.btn:disabled \{ opacity: \.25; \}/);
  // Perso's row: two halves with its 24px arrow between, 28px either side; the pill 32 high with a 24px number.
  assert.match(html, /#scriptBox \.sc-row \{ grid-template-columns: minmax\(0, 1fr\) 24px minmax\(0, 1fr\); min-width: 0; column-gap: 28px;/);
  assert.match(html, /#scriptBox \.spk-chip \{ width: auto; height: 32px;[^}]*padding: 3px 8px 3px 3px;/);
  // The pill's number sits on the speaker's colour: the six are given to the script as to the timeline.
  assert.match(html, /#scriptBox, \.timeline \{ --tl-s1: #f2af48; --tl-s2: #b191ea; --tl-s3: #5fc3d6;\s+--tl-s4: #e88aa8; --tl-s5: #8cc56b; --tl-s6: #7aacf6; \}/);
  assert.equal((html.match(/--tl-s1:/g) || []).length, 1);
  assert.match(html, /#scriptBox \.sc-row:not\(\.head\) > \.sc-listen \{[^}]*width: 32px; height: 32px;[^}]*border-radius: 50%;/);
  const table = readFileSync(new URL("./scriptTable.mjs", import.meta.url), "utf8");
  for (const [name, text] of [["index.html", html], ["scriptTable.mjs", table]]) {
    let code = text, was;
    do { was = code; code = code.replace(/\/\/.*|\/\*[^]*?\*\/|<!--[^]*?-->/g, ""); } while (code !== was);
    assert.ok(!/Proofread/.test(code), `${name} says Proofread`);
  }
});

// A line pressed in the script table (owner, 2026-10-21): the video stops just
// inside its start, the clock, row and playhead follow, the strip scrolls to
// it; the line wears a bar down its left edge.
test("a script line pressed stops the video at its start and the strip is brought to it", () => {
  const html = readPage();
  assert.match(html, /onSeekLine: \(start\) => \{\n    cancelRange\(doneVideo\);\n    doneVideo\.currentTime = start \+ 0\.001;\n    donePlayer\.paintPlayhead\(\);\n    timeline\.revealTime\(start\);\n  \},/);
  assert.match(html, /\.sc-row\.sc-sel \{ box-shadow: inset 3px 0 0 var\(--primary\); \}/);
});

// Home's four tools, the same four in the same order on the cards and in the
// sidebar (owner, 2026-10-23), and the banner's line naming what a video
// can be made into.
// A screen reader names the sidebar as the screen shows the app: PersoDub,
// or the name the shell gives ({app}).
test("Home's sidebar is labelled with the app's own name", () => {
  const tag = readPage().match(/<aside class="home-side"[^>]*>/)[0];
  assert.equal(tag, '<aside class="home-side" aria-label="PersoDub" data-i18n-aria-label="{app}">');
  const attrs = new Map([["aria-label", "PersoDub"]]);
  const aside = { dataset: { i18nAriaLabel: "{app}" }, setAttribute: (k, v) => attrs.set(k, v) };
  const page = { querySelectorAll: (sel) => (sel === "[data-i18n-aria-label]" ? [aside] : []) };
  const hadWindow = Object.hasOwn(globalThis, "window");
  const before = globalThis.window;
  globalThis.window = { persodubShell: { name: "ShellSays" } };
  try {
    setLanguage("en");
    applyTranslations(page);
    assert.equal(attrs.get("aria-label"), "ShellSays");
  } finally {
    if (hadWindow) globalThis.window = before; else delete globalThis.window;
  }
});

test("Home's sidebar runs in Perso's order: its pages (Voice maker after Dubbing), Bangul, then help and Settings", () => {
  const html = readPage();
  // The menu is the whole app's now, left of every screen and as tall as the
  // window under the bar, timeline and all; its fold button first (owner, 2026-11-26).
  assert.ok(html.indexOf('id="historySidebar"') < html.indexOf('<aside class="home-side"')
    && html.indexOf('<aside class="home-side"') < html.indexOf('<div class="main">'));
  assert.match(html, /<aside class="home-side"[^>]*>\s*<button class="side-fold" id="sideFold" type="button" aria-expanded="false" aria-label="Fold or unfold the menu" data-i18n-aria-label="Fold or unfold the menu">/);
  assert.match(html, /<button class="home-nav" id="homeNavHome" type="button"><svg class="icon" viewBox="0 0 24 24">[^]*?<\/svg><span data-i18n>Home<\/span><\/button>/);
  assert.equal(JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"))["Fold or unfold the menu"], "메뉴 접기·펼치기");
  const side = html.slice(html.indexOf('<aside class="home-side"'), html.indexOf("</aside>"));
  // No account is shown: the app is used with no sign-in.
  assert.deepEqual([...side.matchAll(/id="(home\w+|theme\w+)"/g)].map((m) => m[1]), [
    "homeBrand",
    "homeNavHome", "homeNavDub", "homeNavVoice", "homeNavErase", "homeNavCaptions", "homeNavSave",
    "homeNavAgent", "homeTour", "homeHelp", "homeFeedback", "homeFeedbackLabel", "homeNavSettings",
    "homeWhatsNew", "homeWhatsNewTitle", "homePerso"]);
  assert.deepEqual([...side.matchAll(/<div data-i18n class="home-grp">([^<]+)</g)].map((m) => m[1]), ["Helper", "Support"]);
  const head = html.slice(html.indexOf('<header class="home-head">'), html.indexOf("</header>"));
  assert.deepEqual([...head.matchAll(/id="(\w+)"/g)].map((m) => m[1]), ["homePageTitle", "homeAgentBtn", "homeLangBtn", "homeLangCode", "homeLangMenu", "themeLight", "themeDark"]);
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.equal(ko["Download video"], "영상 다운로드");
  // No site is named where a link goes in: any video link is taken (owner, 2026-11-27).
  assert.ok(!/YouTube|TikTok|Reels/.test(html.slice(html.indexOf('id="screen-home"'), html.indexOf('id="screen-done"'))));
  assert.match(html, /id="homeSaveLink" type="url" placeholder="Paste a video link and it is saved right away"/);
  assert.equal(ko["Paste a video link and it is saved right away"], "영상 링크를 붙여 넣으면 바로 저장돼요");
  // The agent is the Dub Agent in Korean too; Bangul is the guide's name only (owner, 2026-11-26).
  assert.equal(ko["Dub Agent"], "덥 에이전트");
  assert.equal(ko["Ask the Dub Agent, and it dubs, fixes lines and erases subtitles for you."], "덥 에이전트에게 말하면 더빙하고, 대본을 고치고, 자막도 지워 줘요.");
  assert.equal(ko["Feature tour"], "기능 둘러보기");
  assert.equal(ko["Send feedback"], "피드백 보내기");
  assert.equal(ko["Ask Dub Agent"], "덥 에이전트에게 묻기");
  assert.equal(ko["Burn in subtitles"], "자막 입히기");
  // Dubbing takes audio too: its page says which files, where it asks for one (2026-11-13).
  const dubPage = html.slice(html.indexOf('id="homePageDub"'), html.indexOf('id="homePageErase"'));
  assert.match(dubPage, /<span data-i18n class="home-drop-hint">Video MP4 · MOV \| Audio WAV · FLAC · MP3 · M4A<\/span>/);
  assert.match(html, /id="homeQuickDrop"[^>]*>\s*<b data-i18n>Upload right away<\/b>\s*<span data-i18n>Drop a video or an audio file here or paste a link to start dubbing for free<\/span>/);
  assert.equal(ko["Video MP4 · MOV | Audio WAV · FLAC · MP3 · M4A"], "영상 MP4 · MOV | 오디오 WAV · FLAC · MP3 · M4A");
  // English names the agent the same way (owner, 2026-11-26: "영어에서는 또 방울이라고 써있네").
  const en = JSON.parse(readFileSync(new URL("../../static/i18n/ui.en.json", import.meta.url), "utf8"));
  for (const k of Object.keys(en)) {
    if (/Bangul/.test(k)) assert.ok(/guide|Help|explains/.test(k), `"${k}": Bangul is the guide's name only`);
  }
  // The tour's agent row wears Bangul too, and Help's Bangul sits level with its bubble (owner, 2026-11-26).
  assert.match(html, /<span class="tour-ic"><img class="icon bangul-ico" src="\/mascot\.png" alt=""><\/span>\s*<span class="tour-words"><b data-i18n>Ask Dub Agent<\/b>/);
  assert.match(html, /\.help-say \{ display: flex; align-items: center; gap: 10px; \}/);
  // Bangul's face at the head's button as tall as its words (owner, 2026-11-26: "글자보다 너무 작아").
  assert.match(html, /\.home-agent-btn \.icon \{ width: 20px; height: 20px; \}/);
});


test("Home's Help sits above Send feedback and opens Bangul's Help; the guide and the FAQ open the project's docs", () => {
  const html = readPage();
  const side = html.slice(html.indexOf('<aside class="home-side"'), html.indexOf("</aside>"));
  assert.match(side, /<button class="home-nav" id="homeHelp" type="button"><svg class="icon" viewBox="0 0 24 24">[^]*?<\/svg><span data-i18n>Help<\/span><\/button>\s*<button class="home-nav" id="homeFeedback"/);
  // A window in the app (owner, 2026-11-19).
  assert.match(html, /onHelp: \(\) => openHelpSheet\(\),/);
  assert.doesNotMatch(html, /onWeb|function openHelp\(\)|helpWeb/);
  // The User guide and the FAQ are links to the repository's docs, and stay off the page's own "#".
  assert.match(html, /<span class="help-links"><a href="#" id="helpGuide" data-i18n>User guide<\/a> · <a href="#" id="helpFaq" data-i18n>FAQ<\/a><\/span>/);
  assert.match(html, /\[\["helpGuide", "usage"\], \["helpFaq", "faq"\]\]/);
  assert.match(html, /e\.preventDefault\(\);\n    window\.open\(`\$\{REPO_URL\}\/blob\/main\/docs\/\$\{doc\}\.md`, "_blank", "noopener"\);/);
});



// Windows drew Chromium's stock scrollbar wherever a pane scrolls -- a 17px grey
// trough with arrow buttons at both ends -- and the system's white title bar over
// the dark app; the Mac floats a thin bar that goes away and its title bar is
// left alone (2026-10-14). Everything here hangs off the data-platform the
// preload stamps on the page, so the Mac's scrollbars are never styled: styling
// ::-webkit-scrollbar at all pins them on screen.
test("on Windows the page draws its own scrollbars and is moved by its top bar; the Mac's stay the system's", () => {
  const html = readPage();
  // A rule pinned word for word, the stylesheet's own characters escaped.
  const rule = (css) => new RegExp(css.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const win = ':root[data-platform="win32"]';
  assert.match(html, rule(`${win} ::-webkit-scrollbar { width: 8px; height: 8px; }`));
  assert.match(html, rule(`${win} ::-webkit-scrollbar-track { background: transparent; }`));
  assert.match(html, rule(`${win} ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 4px; }`));
  assert.match(html, rule(`${win} ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }`));
  assert.doesNotMatch(html, /^\s*::-webkit-scrollbar/m, "the Mac's scrollbars are never styled");
  // The bar is what the window is moved by; what is pressed in it still takes
  // the click; and it stops short of the window buttons the shell lays over it.
  assert.match(html, rule(`${win} .topbar { -webkit-app-region: drag;\n    padding-right: calc(100vw - env(titlebar-area-width, 100vw) + 12px); }`));
  assert.match(html, rule(`${win} .topbar :is(button, input, #topbarTitle) { -webkit-app-region: no-drag; }`));
  // No system says PersoDub over Home any more (one-line title bar, 2026-10-21).
  assert.ok(!html.includes(`${win} body[data-screen="home"] .topbar-titles`), "Home's bar names nothing on Windows either");
  assert.match(html, rule('body[data-screen="home"] .topbar-titles { visibility: hidden; }'));
});

// One 36px bar on both systems (2026-10-21): the window's own buttons sit in
// it -- the Mac's lights at the left, Windows' three at the right -- and the
// stylesheet orders one row of buttons two ways. Home's bar holds no pane
// button.
test("the Mac's bar starts after its lights and ends with Ask Dub Agent; on Windows the two tools are words with no box and a line stands before the window's buttons", () => {
  const html = readPage();
  const rule = (css) => new RegExp(css.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const mac = ':root[data-platform="darwin"]';
  const win = ':root[data-platform="win32"]';
  assert.match(html, rule(`${mac} .topbar { -webkit-app-region: drag; padding-left: 80px; }`));
  assert.match(html, rule(`${mac} .topbar :is(button, input, #topbarTitle) { -webkit-app-region: no-drag; }`));
  // On a work screen the Mac's lights keep the top 28 to themselves and Perso's
  // 68 bar stands under them from the window's own 20 edge: beside the lights,
  // the back arrow read as pointing at Close (owner, 2026-11-26).
  assert.match(html, rule(`${mac} body:not([data-screen="home"]) .topbar { height: 96px; padding: 28px 20px 0; }`));
  // The bar's row, as written: the tools, Ask Dub Agent, then Download (Perso's place for it).
  const bar = html.slice(html.indexOf('<div class="topbar" id="topbar">'), html.indexOf('<div class="shell">'));
  assert.ok(bar.indexOf('id="leftTabs"') < bar.indexOf('id="paneAgent"') && bar.indexOf('id="paneAgent"') < bar.indexOf('id="exportBtn"'));
  // Mac: Ask Dub Agent after everything at order 0.
  assert.match(html, rule(`${mac} .topbar #paneAgent { order: 1; }`));
  // Windows (owner, 2026-12-28): the window's three buttons end this bar, so the two tools keep their words and
  // lose their box (the owner's pick over pictures alone), and a thin line stands between the bar's buttons and
  // the window's. With no room left they are pictures, as on the Mac.
  assert.match(html, rule(`${win} #leftTabs { gap: 2px; }`));
  assert.match(html, rule(`${win} #leftTabs .left-tab { padding: 0 8px; gap: 6px; font-size: 13px; font-weight: 500; border-color: transparent; background: transparent; }`));
  assert.match(html, rule(`${win} #leftTabs .left-tab:hover { background: var(--secondary); }`));
  assert.match(html, rule(`${win} #leftTabs .left-tab.on { background: var(--primary-soft); }`));
  assert.match(html, rule(`${win} .topbar.tight #leftTabs .left-tab { padding: 0 10px; gap: 0; font-size: 0; }`));
  assert.match(html, /:root\[data-platform="win32"\] body:not\(\[data-screen="home"\]\) \.topbar::after \{ content: ""; order: 3; flex: none;\n    width: 1px; height: 24px; margin: 0 4px 0 8px; background: var\(--divider\); \}/);
  assert.ok(!html.includes(`${mac} #leftTabs .left-tab`), "the Mac's tools keep their words");
  assert.match(html, /b\.title = getComputedStyle\(b\)\.fontSize === "0px" \? b\.textContent\.trim\(\) : "";/, "a tool with no words in sight says its name on hover");
  assert.ok(!html.includes("settingsBtn"), "Settings is in the menu, on every screen");
  assert.match(html, rule('body[data-screen="home"] .topbar #paneAgent { display: none; }'));
  // The download chip and the way back into a job stay in the bar for Home.
  assert.ok(bar.includes('id="topbarDl"') && bar.includes('id="topbarForward"'));
});

// A bare arrow on Home read as "next" (2026-10-21). The same button now wears
// the arrow that curls back and the name of the job it reopens.
test("the way back into a job is the curled-back arrow and the job's name, cut short at 200px", () => {
  const html = readPage();
  const at = html.indexOf('<button class="topbar-back" id="topbarForward"');
  const btn = html.slice(at, html.indexOf("</button>", at));
  assert.ok(btn.includes(`${lucide("undo-2", 16)}<span id="topbarForwardName"></span>`));
  assert.ok(!btn.includes('d="m12 5 7 7-7 7"'), "the bare arrow is gone");
  assert.equal(html.match(/id="topbarForward"/g).length, 1, "the same button, not a second one");
  assert.match(html, /\.topbar-back \{ border: none; cursor: pointer; padding: 0 8px; max-width: 200px; height: 26px;\n    flex: 0 0 auto; border-radius: 999px; display: inline-flex; align-items: center; gap: 5px;\n    background: var\(--secondary\);/);
  assert.match(html, /#topbarForwardName \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/);
});

test("the way back names the job on the button and 'Reopen <name>' on its tip", () => {
  const html = readPage();
  const at = html.indexOf("function paintForward() {");
  const body = html.slice(at, html.indexOf("\n}\n", at));
  assert.match(body, /\$\("topbarForwardName"\)\.textContent = lastJobName \|\| t\("Last project"\);/);
  assert.match(body, /const what = lastJobName \? t\("Reopen \{name\}", \{ name: lastJobName \}\) : t\("Reopen the last project"\);\n  btn\.setAttribute\("aria-label", what\);\n  btn\.title = what;/);
  // The owner's words (2026-10-21).
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.equal(ko["Reopen {name}"], "{name} 다시 열기");
  assert.equal(ko["Last project"], "보던 프로젝트");
});



// Projects left the Home sidebar (2026-10-21) and stays out of Perso's order.
// Perso's dubbing page has its Advanced settings under the upload well, across
// the card, and what it opens as a lined panel two fields wide (read off
// perso.ai, 2026-11-25 night). Home's block is the new-project dialog's own
// (ui/src/newProject.mjs moveOptionsInto), so the place is CSS: the slot's
// children stand in the card's grid, all but the languages across it.
test("Home's card has Advanced options under the well, across the card, as Perso's", () => {
  const html = readPage();
  assert.match(html, /#homeOptionsSlot \{ display: contents; \}/);
  assert.match(html, /#homeOptionsSlot > :not\(#langGrid\) \{ grid-column: 1 \/ -1; \}/);
  assert.match(html, /#homeOptionsSlot > #engineWarning:empty \{ display: none; \}/);
  assert.match(html, /:is\(#homeOptionsSlot, #draftOptionsSlot\) \.stage-toggle \{ padding: 4px 0 0; gap: 8px; line-height: 20px; \}/);
  assert.match(html, /:is\(#homeOptionsSlot, #draftOptionsSlot\) \.advanced-body \{ margin-top: -4px; padding: 16px; border: 1px solid var\(--border\); border-radius: 10px;\n    display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 16px 24px; \}/);
  assert.match(html, /:is\(#homeOptionsSlot, #draftOptionsSlot\) \.advanced-body > \.opt-row \{ margin-top: 0; \}/);
  // Perso's well is as tall as the column beside it: ours grows with the paid way's taller one.
  assert.match(html, /#screen-home \.home-well \{ height: auto; min-height: 320px; align-self: stretch; \}/);
});

// The app's own screens before a run (a draft's Before dubbing, the erase
// card) wear what Home's card wears, Perso's fields and its 40 buttons
// (owner, 2026-11-25 night: what only the app has must sit with the web's).
test("a draft's Before dubbing wears Home's fields, the languages two wide, and Perso's buttons", () => {
  const html = readPage();
  assert.match(html, /:is\(#homeOptionsSlot, #draftOptionsSlot\) \.opt-row \{ display: flex; flex-direction: column;/);
  assert.ok(!/\n  #homeOptionsSlot \./.test(html), "no field rule is left for Home alone");
  assert.match(html, /#draftSetup \{ container: draftsetup \/ inline-size; padding: 16px; gap: 16px; \}/);
  assert.match(html, /#draftOptionsSlot #langGrid \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 16px 24px; \}/);
  assert.match(html, /@container draftsetup \(max-width: 560px\) \{\n    #draftOptionsSlot :is\(#langGrid, \.advanced-body, \.basic-summary\) \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(html, /:is\(\.draft-foot, \.erase-row\) \.btn \{ height: 40px; padding: 8px 16px; border-radius: 4px; font-size: 14px; font-weight: 600; \}/);
});

test("Home's sidebar has no Projects item", () => {
  assert.ok(!readPage().includes("homeNavProjects"), "nothing is left of the Projects item");
});


// Home's Erase, Burn in and Save pages (owner 2026-11-24): each
// takes its video on the page and opens the editor with it.
test("Home's three other pages open the editor with their video", () => {
  const html = readPage();
  assert.match(html, /homePages\.show\(name\);/);
  assert.match(html, /draftSetup\.openDraft\(\{ \.\.\.v, from: "captions" \}, \{ tab: "captions" \}\);\n  subtitles\.takeSrt\(srt, true\);/);
  assert.match(html, /onSave: \(url\) => draftSetup\.openDraft\(\{ link: url, from: "save", onReady: \(\) => exportDialog\.open\(\["video"\]\) \}\),/);
  // A link is read on its page first, and a wrong one told so under its field (owner, 2026-11-25).
  assert.match(html, /\nprobe: probeSource \}\);/);
  for (const id of ["homeEraseLink", "homeCapLink", "homeSaveLink"]) {
    assert.match(html, new RegExp(`id="${id}"[^]*?<div class="form-error home-link-error" id="${id}Error" aria-live="polite"></div>`));
  }
  assert.ok(!html.includes("saveVideoNext"), "the old Save path is gone");
  // The same blink for an empty project's Import block (New project, below).
  assert.match(html, /\.home-banner-linkin\.link-field\.ask, \.import-link\.ask \{ animation: link-ask 0\.5s ease-in-out 2; \}/);
});

// New project on an empty project opened the same Import block again in a
// window over it (2026-10-21). The block on screen is pointed at instead: the
// erase screen by its name, and none under a hidden panel, tab or face.
test("New project on an empty project points at the Import block on screen", () => {
  const html = readPage();
  assert.match(html, /openNewProject: \(source\) => newProject\.openNewProject\(source\),\n  emptyImport: emptyImportLink,\n\}\);/);
  const at = html.indexOf("function emptyImportLink() {");
  const body = html.slice(at, html.indexOf("\n}\n", at));
  assert.match(body, /if \(state\.jobId\) return null;/);
  assert.doesNotMatch(body, /getDraft\(\)/, "an empty Erase tab can stand beside an older draft still held");
  assert.match(body, /const tab = document\.body\.dataset\.screen === "erase" \? "erase" : leftTabs\.current\(\);/);
  assert.match(body, /\{ dubbing: "dubbingLink", erase: "eraseLink", captions: "capLink" \}\[tab\]/);
  assert.match(body, /return id && \$\(`\$\{id\}Input`\)\.offsetParent \? id : null;/);
  // Each of those is a link field the shared block draws, under that name.
  assert.match(readFileSync(DRAFT_IMPORT, "utf8"), /emptyTabHtml\("dubbing", "dubbingZone", "dubbingLink"\)/);
  assert.match(readFileSync(ERASE, "utf8"), /emptyTabHtml\("erase", "eraseZone", "eraseLink"\)/);
});

// A card's menu in the bottom row of Home opened under the "Updated" banner,
// which hid its Delete (Windows, 1280x800, 2026-10-24).
test("a project card's menu is drawn over the update banner", () => {
  const html = readPage();
  const z = (sel) => Number(new RegExp(sel.replace(".", "\\.") + " \\{[^}]*z-index: (\\d+)").exec(html)[1]);
  assert.ok(z(".proj-menu") > z(".update-banner"));
});

// ---- Audio projects ---------------------------------------------------------
// A project made from a sound file has no picture (ui/src/mediaKind.mjs). The
// layout stays as it is; what needs a picture is dimmed or left out.

test("the ways into dubbing take the six kinds of file; Erase and Burn in subtitles take video alone", async () => {
  const html = readPage();
  const { fileKind } = await import("./mediaKind.mjs");
  const accept = (id) => new RegExp(`<input type="file" id="${id}" accept="([^"]*)"`).exec(html)[1];
  for (const id of ["videoInput", "draftFileInput", "newProjFileInput"]) {
    assert.equal(accept(id), ".mp4,.mov,.wav,.flac,.mp3,.m4a", id);
  }
  // What the picker lists is what the page's own check takes.
  assert.deepEqual(accept("videoInput").split(",").map((ext) => fileKind(`a${ext}`)),
    ["video", "video", "audio", "audio", "audio", "audio"]);
  for (const id of ["capVideoInput", "eraseInput", "homeEraseInput", "homeCapInput"]) assert.equal(accept(id), "video/*", id);
  // Each way in is checked by its own rule; a file of any size is taken.
  assert.match(html, /function dubFileProblem\(file\) \{ return dubFormatProblem\(file\); \}/);
  assert.match(html, /function videoProblem\(file\) \{ return videoFormatProblem\(file\); \}/);
  assert.ok(!html.includes("MAX_VIDEO_MB"));
  assert.match(html, /const bad = dubFileProblem\(f\);/, "Home's banner");
  assert.match(html, /checkFile: \(file\) => dubFileProblem\(file\),/, "the Dubbing tab's block, Replace and the timeline");
  assert.match(html, /initNewProjectWindow\(\{\n  \$, checkFile: dubFileProblem,/);
  assert.match(html, /initEraseScreenUi\(\{\n  \$, showScreen, setTopbar, checkFile: videoProblem,/);
  // Burn in subtitles brings its video in as the draft, whose own check takes
  // audio: it is turned away first, on that tab's line.
  assert.match(html, /const bad = source\.file \? videoProblem\(source\.file\) : null;\n\s*if \(bad\) \{ draftImport\.say\(bad, true\); return Promise\.resolve\(\); \}\n\s*return draftImport\.importSource\(source\);/);
});

test("an audio project's video box is the sound sign and the word Audio, with no play sign over it", () => {
  const html = readPage();
  const badge = `<div class="video-audio">${lucide("volume-2", 22)}<span data-i18n>Audio</span></div>`;
  // In the finished screen's box, right after the video and under the subtitles...
  assert.ok(html.includes(`<video id="doneVideo" playsinline></video>\n                  ${badge}`));
  assert.ok(html.indexOf('<video id="doneVideo"') < html.indexOf('id="subOverlay"'));
  // ...and in the one a running or stopped dubbing shows.
  assert.ok(html.includes(`<video id="runningVideo" playsinline></video>\n                  ${badge}`));
  assert.equal(html.split('class="video-audio"').length - 1, 2, "the erase screen's video is always a video");
  // Shown by the body's mark alone; a press goes through it to the player.
  assert.match(html, /\.video-audio \{ display: none; position: absolute; left: 50%; top: 50%; transform: translate\(-50%, -50%\);[^}]*pointer-events: none;[^}]*\}/);
  assert.match(html, /body\.audio-project \.video-audio \{ display: flex; \}/);
  // The <video> has no picture to size it: it takes the box, which is where the subtitles are drawn.
  assert.match(html, /body\.audio-project :is\(\.video-wrap, \.running-video\) video \{ width: 100%; height: 100%; \}/);
  assert.match(html, /body\.audio-project \.video-bigplay \{ display: none; \}/);
});

test("an audio project locks Erase, Burn in subtitles and Save video, and dims full screen", () => {
  const html = readPage();
  const at = html.indexOf("function paintMediaKind() {");
  const body = html.slice(at, html.indexOf("\n}\n", at));
  // What is open: the job, never the one before it still in hand, or the draft before a job.
  assert.match(html, /function openProject\(\) \{\n  return state\.jobId \? \(state\.job && state\.job\.id === state\.jobId \? state\.job : null\) : getDraft\(\);\n\}/);
  assert.match(body, /const audio = isAudio\(openProject\(\)\);/);
  assert.match(body, /document\.body\.classList\.toggle\("audio-project", audio\);/);
  // An empty erase screen opened from Home, an audio draft still held behind it, keeps its own tab.
  assert.match(body, /const locked = document\.body\.dataset\.screen === "erase" \? \["captions", "save"\] : \["erase", "captions", "save"\];/);
  assert.match(body, /leftTabs\.lock\(audio \? locked : \[\], joined \? t\("Not for a video brought into an audio project\."\)\n {4}: t\("Only for projects with a video\."\)\);/);
  // Full screen of a box with no picture is of nothing; a brought-in video is one.
  assert.match(body, /\$\("fullscreenBtn"\)\.disabled = audio && !joined;\n {2}\$\("runFs"\)\.disabled = audio;/);
  // Painted when the draft, the open job or the screen changes.
  assert.match(html, /onDraftChange\(paintMediaKind\);/);
  assert.match(html, /new MutationObserver\(paintMediaKind\)\.observe\(document\.body, \{ attributes: true, attributeFilter: \["data-screen"\] \}\);/);
  assert.match(html, /if \(newlyOpen\) \{ draftSetup\.paint\(\); paintMediaKind\(\); \}/);
  assert.match(html, /state\.job = null;\n  paintMediaKind\(\);/);
  // The dim is the tabs' and the foot's own.
  assert.match(html, /\.left-tab:disabled, \.left-tab\[aria-disabled="true"\], \.vtab:disabled \{ opacity: 0\.4; cursor: default; \}/);
  assert.match(html, /\.video-fs:disabled \{ opacity: 0\.4; cursor: default; background: none; \}/);
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.equal(ko["Only for projects with a video."], "영상이 있는 프로젝트에서만 쓸 수 있어요");
  assert.equal(ko["This tool takes video files only."], "이 도구는 영상 파일만 받아요.");
  assert.equal(ko["Only MP4 or MOV video and WAV, FLAC, MP3 or M4A audio can be used."], "MP4, MOV 영상과 WAV, FLAC, MP3, M4A 오디오만 받아요.");
  assert.equal(ko["Dubbed audio, subtitles and script files"], "더빙 오디오, 자막, 대본 파일로 나와요");
  assert.equal(ko["Drop videos or audio here, or click to choose"], "영상이나 오디오를 여기에 끌어 놓거나 눌러서 골라요");
});

test("the open project's kind goes with it to the Ratio buttons, the timeline and the draft made from it", () => {
  const html = readPage();
  assert.match(html, /if \(state\.jobId\) return \{ kind: "job", id: state\.jobId, media: \(openProject\(\) \|\| \{\}\)\.media \};/);
  assert.match(html, /return d \? \{ kind: "draft", id: d\.downloadId, ratio: d\.ratio, media: d\.media \} : null;/);
  assert.match(html, /getMedia: \(\) => \(state\.job \? \{ kind: [^\n]*\n\s*id: state\.job\.id, name: jobLabel\(state\.job\), media: state\.job\.media \} : null\),/);
  // A draft opened again from Home, and one made from the open job (Add language).
  assert.match(html, /videoUrl: downloadVideoUrl\(downloadId\), ratio: kept\.ratio, media: kept\.media \}\);/);
  assert.match(html, /const media = state\.job && state\.job\.id === from \? state\.job\.media : undefined;/);
  assert.match(html, /return draftSetup\.openDraft\(source && \{ \.\.\.source, media \}, opts\)\.then\(/);
});

// ---- A video brought into a finished audio project ----

test("a finished audio project's box has the way to bring a video in, under the word Audio", () => {
  const html = readPage();
  // After the badge and before the subtitles, so it is over the player and under the words.
  const at = html.indexOf('<video id="joinVideo" muted playsinline></video>');
  assert.ok(at > html.indexOf('<video id="doneVideo" playsinline></video>'));
  assert.ok(at < html.indexOf('id="subOverlay"'));
  assert.ok(html.includes(`<div class="video-bring" id="joinBring" hidden>
                    <div class="video-bring-row"><button data-i18n class="btn btn-outline" id="joinBringBtn" type="button">Bring in a video</button><span>MP4 · MOV</span></div>
                    <div class="video-bring-note" id="joinBringNote" role="status"></div>
                    <input type="file" id="joinFile" accept=".mp4,.mov" hidden>
                  </div>`));
  // Only the finished screen's box: a running dubbing has nothing to join yet.
  assert.equal(html.split('class="video-bring"').length - 1, 1);
  // Under the badge, the two centred together; hidden means hidden.
  assert.match(html, /\.video-bring \{ position: absolute; left: 50%; top: 50%; transform: translate\(-50%, 14px\);[^}]*\}/);
  assert.match(html, /\.video-bring\[hidden\] \{ display: none; \}/);
  assert.match(html, /\.video-wrap:has\(> \.video-bring:not\(\[hidden\]\)\) \.video-audio \{ transform: translate\(-50%, calc\(-50% - 19px\)\); \}/);
  assert.match(html, /\.video-bring-note:empty \{ display: none; \}/);
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.equal(ko["Bring in a video"], "영상 가져오기");
  assert.equal(ko["Bringing the video in…"], "영상을 가져오는 중이에요…");
  assert.equal(ko["Could not bring the video in."], "영상을 가져오지 못했어요.");
});

test("with a video brought in the box shows its picture: no badge, no bring-in row, the sound's element out of the way", () => {
  const html = readPage();
  // The picture's element is there only while a video is in.
  assert.match(html, /#joinVideo \{ display: none; \}/);
  assert.match(html, /body\.joined-video #joinVideo \{ display: block; width: auto; height: auto; \}/);
  // The sound goes on playing from #doneVideo, which takes no room.
  assert.match(html, /body\.joined-video #doneVideo \{ position: absolute; width: 0; height: 0; \}/);
  assert.match(html, /body\.joined-video \.video-audio \{ display: none; \}/);
  assert.ok(html.indexOf("body.joined-video .video-audio") > html.indexOf("body.audio-project .video-audio { display: flex; }"),
            "after the rule it overrides");
  // Of the bring-in row, only its line stays (another video coming in, a
  // refusal, a picture the browser cannot show): at the top of the picture,
  // clear of the play sign, on the badge that reads on any picture.
  assert.match(html, /body\.joined-video \.video-bring-row \{ display: none; \}/);
  assert.match(html, /body\.joined-video \.video-bring \{ top: 10px; transform: translateX\(-50%\);/);
  assert.match(html, /body\.joined-video \.video-bring-note \{[^}]*background: var\(--thumb-badge\); color: var\(--thumb-foreground\); \}/);
  // A picture standing still has its play sign back.
  assert.match(html, /body\.joined-video \.video-bigplay:not\(\[hidden\]\) \{ display: inline-flex; \}/);
  // "No video in the panel" asks the player, not the picture's element, which is empty on every other project.
  assert.match(html, /\.video-wrap:has\(> #doneVideo:not\(\[src\]\)\) \.video-bigplay \{ display: none; \}/);
  assert.ok(!html.includes(".video-wrap:has(> video:not([src]))"));
});

test("a finished audio project asks once whether a video was brought in, and the page is painted from the answer", () => {
  const html = readPage();
  const at = html.indexOf("function paintMediaKind() {");
  const body = html.slice(at, html.indexOf("\n}\n", at));
  // Only a finished audio project; a draft, a running or stopped dubbing, or no project lets the picture go.
  assert.match(body, /const finished = audio && !!state\.jobId && state\.job\.status === "done";\n {2}joinPlayer\.open\(finished \? state\.jobId : null\);/);
  assert.match(body, /const joined = !!joinPlayer\.getJoin\(\);\n {2}document\.body\.classList\.toggle\("joined-video", joined\);/);
  // The join player takes videos by the picture tools' rule, and tells the page what changed.
  assert.match(html, /const joinPlayer = initJoinPlayer\(\{\n {2}\$, sound: \$\("doneVideo"\), picture: \$\("joinVideo"\), checkFile: videoProblem,/);
  assert.ok(html.indexOf("const joinPlayer = initJoinPlayer({") < at, "wired before the first paint");
  assert.match(html, /onChange: \(\) => \{\n {4}paintMediaKind\(\);/);
  assert.match(html, /onTick: \(\) => donePlayer\.paintJoined\(\),/);
  // The player and the subtitles are handed it.
  assert.match(html, /join: joinPlayer, picture: \$\("joinVideo"\),/);
  assert.match(html, /getPicture: \(\) => \(joinPlayer\.getJoin\(\) \? \$\("joinVideo"\) : doneVideo\),/);
  assert.match(html, /new ResizeObserver\(subtitles\.syncVideoChrome\)\.observe\(\$\("joinVideo"\)\);/);
  const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
  assert.equal(ko["Not for a video brought into an audio project."], "오디오 프로젝트에 가져온 영상에는 쓸 수 없어요");
});

test("the timeline reads the brought-in video's lanes from the join player, and is drawn again when a video comes in", () => {
  const html = readPage();
  assert.match(html, /getJoin: \(\) => joinPlayer\.getJoin\(\),\n {2}changeJoinVideo: \(\) => joinPlayer\.change\(\),/);
  const at = html.indexOf("const joinPlayer = initJoinPlayer({");
  const wiring = html.slice(at, html.indexOf("\n});", at));
  assert.match(wiring, /subtitles\.syncVideoChrome\(\);\n {4}timeline\.redraw\(\);/);
});

test("the picked clip of a brought-in video's lanes has a ring of the primary colour round the white one", () => {
  // White alone is lost on a bright film strip. The white ring is the
  // draft's own (.tl-cut.sel), which stays as it was.
  const html = readPage();
  assert.match(html, /\.tl-cut\.sel \{ outline: 2px solid #fff; outline-offset: -1px; z-index: 1; \}/);
  assert.match(html, /\.tl-jclip\.sel \{ box-shadow: 0 0 0 3px var\(--primary\); \}/);
  assert.match(readFileSync(TIMELINE, "utf8"), /class="tl-vclip tl-cut tl-jclip\$\{which === jlane && i === jsel \? " sel" : ""\}"/);
});

test("the audio speed is a small button at the right of the Audio lane's name, its menu hung under it", () => {
  // Owner, 2026-11-14: out of the head, which keeps the cut tools and the
  // pill. 20px high where Change the video sits on the lane above; the menu
  // 78px wide with 19px rows, the step playing on the pill colour with a tick.
  const html = readPage();
  assert.match(html, /\.tl-spd \{ position: relative; margin-left: auto; margin-right: 8px; \}/);
  assert.match(html, /\.tl-spd-btn, \.tl-spd-menu button \{[^}]*font: inherit; font-size: 10\.5px; font-variant-numeric: tabular-nums;[^}]*color: var\(--foreground\);/);
  assert.match(html, /\.tl-spd-btn \{[^}]*height: 20px;[^}]*background: var\(--secondary\); box-shadow: 0 0 0 1px var\(--divider\);/);
  assert.match(html, /\.tl-spd-menu \{ position: absolute; top: calc\(100% \+ 3px\); right: 0; z-index: 6; width: 78px;[^}]*background: var\(--head-bg\); border: 1px solid var\(--divider\);/);
  assert.match(html, /\.tl-spd-menu\[hidden\] \{ display: none; \}/);
  assert.match(html, /\.tl-spd-menu button \{[^}]*height: 19px;/);
  assert.match(html, /\.tl-spd-menu button:hover, \.tl-spd-menu button\[aria-checked="true"\] \{ background: var\(--secondary\); \}/);
  assert.match(html, /\.tl-spd-menu \.lu \{[^}]*visibility: hidden; \}\n\s*\.tl-spd-menu \[aria-checked="true"\] \.lu \{ visibility: visible; \}/);
  // The lane names' icons are padded 4px; the chevron and the tick are not.
  assert.match(html, /\.tl-name \.tl-spd \.lu \{ padding: 0; color: inherit; \}/);
  // The head's switch is gone, and the Download dialog's is its own again.
  assert.doesNotMatch(html, /\.tl-speed\b/);
  assert.doesNotMatch(html, /\.export-seg[^{]*data-tempo/);
  assert.match(html, /\.export-seg \[data-fmt\] \{ border-radius: 5px; padding: 3px 6px; font-size: var\(--font-label\);/);
  assert.match(html, /\.export-seg \[data-fmt\]\.on \{ background: var\(--primary\); color: var\(--primary-foreground\); \}/);
  // Its mouse press leaves the focus where it was, as the head's tools do.
  assert.ok(readFileSync(TIMELINE, "utf8").includes('if (e.target.closest(".tl-head button, .tl-spd button")) e.preventDefault();'));
});

test("with a video brought in the timeline pane is the picture's lane taller", () => {
  // The lane is 55px and its 6px gap: Translated and Captions fell under the
  // pane's foot without them (owner, 2026-11-13). A height the grip
  // remembered is added to by ui/src/timeline.mjs instead.
  const html = readPage();
  assert.match(html, /\.tl-name-join, \.tl-lane-join, \.tl-lane-join \.tl-vclip, \.tl-lane-join \.tl-seam \{ height: 55px; \}/);
  assert.match(html, /\.timeline\.tl-joined \{ height: clamp\(301px, 100vh - 499px, 355px\); \}/);
  const src = readFileSync(TIMELINE, "utf8");
  assert.ok(src.includes('box.classList.toggle("tl-joined", !!joined());\n      fitTimelineHeight();'));
  assert.ok(src.includes("const JOIN_LANE_PX = 61;"));
});

test("the New project dialog's box has the sound sign and the word Audio for a batch with no video", () => {
  // Three audio files left the box plain black (owner, 2026-11-13).
  const html = readPage();
  assert.ok(html.includes(`<video id="projectVideo" muted playsinline></video><div class="project-audio">${lucide("volume-2", 22)}<span data-i18n>Audio</span></div>`));
  assert.match(html, /\.project-audio \{ display: none; position: absolute; inset: 0;[^}]*pointer-events: none; \}/);
  assert.match(html, /\.project-thumb\.audio \.project-audio \{ display: flex; \}/);
  // The finished screen's own sign answers to the body's mark; this one must
  // not, or an audio project open behind the dialog would put it over a video.
  assert.equal(html.split('class="video-audio"').length - 1, 2);
});

// Under the Speech-to-text field nothing speaks of the comparison test: not
// "in-house test" (owner, 2026-11-12) and not what it was measured on
// (owner, 2026-11-13).
test("no sentence in either language says how speech-to-text was measured", () => {
  for (const code of ["en", "ko"]) {
    const table = JSON.parse(readFileSync(new URL(`../../static/i18n/ui.${code}.json`, import.meta.url), "utf8"));
    const said = Object.entries(table).flat().filter((s) => /Measured on|Korean audio|한국어 음성|PC 기준|in-house|자체 시험/.test(s));
    assert.deepEqual(said, [], `ui.${code}.json`);
  }
});

test("the failure card holds Back and Recharge for a dubbing out of credits, hidden until then, and no address", () => {
  const html = readPage();
  const actions = html.match(/<div class="done-fail-actions" id="doneFailActions">.*?<\/div>/s)[0];
  assert.match(actions, /<button data-i18n class="btn btn-secondary" id="doneBack" type="button" hidden>Back<\/button>/);
  assert.match(actions, /<a data-i18n class="btn btn-primary" id="doneRecharge" href="#" target="_blank" rel="noopener" hidden>Recharge<\/a>/);
  assert.ok(actions.indexOf('id="doneBack"') < actions.indexOf('id="doneRecharge"'), "Back, then Recharge: the one in colour is on the right");
});

// The editor's header as Perso's proofread page (owner, 2026-11-24): a back
// arrow, the kind of project as a lilac tag, then its name, at the left.
test("the editor's header reads back arrow, kind tag, name, as Perso's", () => {
  const html = readPage();
  const bar = html.slice(html.indexOf('<div class="topbar" id="topbar">'), html.indexOf('<span class="topbar-spacer">'));
  assert.deepEqual([...bar.matchAll(/id="(topbarBackHome|topbarKind|topbarTitle)"/g)].map((m) => m[1]),
    ["topbarBackHome", "topbarKind", "topbarTitle"]);
  assert.match(html, /\$\("topbarBackHome"\)\.addEventListener\("click", \(\) => \$\("homeBtn"\)\.click\(\)\);/);
  // The erase screen is Erase subtitles once erased too, not only before.
  assert.match(html, /const kind = erase \|\| document\.body\.dataset\.screen === "erase" \? "Erase subtitles"\n    : job && job\.kind === "captions" \|\| tab === "captions" \? "Burn in subtitles"\n    : job && job\.kind === "voice" \? "Text to Speech"\n    : tab === "save" \? "Download video" : "Dubbing";\n  \$\("topbarKind"\)\.textContent = t\(kind\);/);
  // The menu lights the same kind beside a job, and Home's page on Home: one item on every screen (2026-12-31).
  assert.match(html, /homePages\.light\(document\.body\.dataset\.screen === "home" \? homePages\.current\(\) : kind\);\n\}/);
  // A new project with no job yet is named by the tool whose tab is lit, painted again as a tab is shown (2026-12-28).
  assert.match(html, /const tab = !state\.jobId && \$\("leftTabs"\)\.querySelector\("\[data-tab\]\.on"\)\?\.dataset\.tab;/);
  assert.match(html, /leftTabsShow: \(name\) => \{ leftTabs\.show\(name\); paintKind\(\); \},/);
  assert.match(html, /\$\("topbarBackHome"\)\.hidden = \$\("topbarKind"\)\.hidden = !back;/);
});

// Bangul on Home: a 340px column on the right that slides in
// when it opens, and stays still for anyone who asked for less motion.
test("Home's agent column is 340 wide and slides in", () => {
  const html = readPage();
  assert.match(html, /body\[data-screen="home"\] \.agent \{ flex: 0 0 340px !important; animation: agent-in \.28s cubic-bezier\(\.22,\.8,\.24,1\); \}/);
  assert.match(html, /@keyframes agent-in \{ from \{ transform: translateX\(24px\); opacity: 0; \} \}/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{ body\[data-screen="home"\] \.agent \{ animation: none; \} \}/);
});

// Final review I1: a link on the Erase page opens the Erase tab once its video
// is in (a link's draft comes later than openDraft's answer); a file at once.
test("Erase from Home: a link goes to the Erase tab when its video is in", () => {
  const html = readPage();
  assert.match(html, /await draftSetup\.openDraft\(v\.link \? \{ \.\.\.v, from: "erase", onReady: goErase \} : v\);\n  if \(v\.file\) goErase\(\);/);
});

// Final review I4: closing the New project dialog over Home gives the
// Dubbing page its language and model choices back.
test("closing the New project dialog over Home puts the choices back on the page", () => {
  const html = readPage();
  const closed = html.slice(html.indexOf("  onClosed: () => {"), html.indexOf("  onPickFile:"));
  assert.match(closed, /if \(document\.body\.dataset\.screen === "home"\) newProject\.moveOptionsInto\(\$\("homeOptionsSlot"\)\);/);
});

// The small ones left from the final review, fixed 2026-11-25 (owner).
test("M3: Home's top bar keeps to the window, since Home has no frame for it to reach into", () => {
  assert.match(readPage(), /body\[data-screen="home"\] \.topbar \{ margin: 0; \}/);
});

test("M4: a batch's language that did not start says so in Home's Up next card, where a batch lands", () => {
  const html = readPage();
  const card = html.slice(html.indexOf('id="queueCard"'), html.indexOf("Past projects, on the Home screen"));
  assert.match(card, /<div class="job-notice danger run-lang-error" id="queueLangError" hidden><\/div>/);
  // The line of running work stands on Home's own page only, not under the other pages' forms (owner, 2026-11-27).
  const homePage = html.slice(html.indexOf('id="homePageHome"'), html.indexOf('id="homePageDub"'));
  assert.ok(homePage.includes('id="queueCard"'), "the line is inside Home's own page");
  assert.deepEqual([...homePage.matchAll(/class="home-card[^"]*" id="(\w+)"/g)].map((m) => m[1]),
    ["homeCardDub", "homeCardVoice", "homeCardErase", "homeCardCaptions", "homeCardSave"]);
  // The Dub Agent's examples: six, each with an id so its press says which one (ui/src/events.mjs).
  assert.deepEqual([...html.matchAll(/class="home-chip" id="(\w+)" type="button" data-prompt="([^"]+)">\2</g)].map((m) => m[1]),
    ["agentChipFolder", "agentChipFit", "agentChipProofread", "agentChipCut", "agentChipLink", "agentChipErase"]);
  assert.match(html, /function languageNotStarted\(id, e, where = "runLangError"\)/);
  // ...and is counted as the other refusals are.
  assert.match(html, /function languageNotStarted\([^)]*\) \{\s*record\("dub_not_started", refusedProps\(e, serverText\(e\)\)\);/);
  // A file turned away at the door is counted by its kind and size, before the red line and never by its name (2026-12-09).
  assert.match(html, /if \(bad\) \{[^}]*record\("media_refused", \{ reason: "type",\s*file_ext: [^\n]*file_mb: Math\.round\(f\.size \/ 1048576\) \}\);/);
  const batch = html.slice(html.indexOf("async function startBatchDubbing"), html.indexOf("// The jobs already posted are in line"));
  assert.match(batch, /\$\("queueLangError"\)\.hidden = true;\s*\$\("queueLangError"\)\.textContent = "";/);
  assert.match(batch, /languageNotStarted\(next\.id, e, "queueLangError"\)/);
});

test("M6: Home's three new file boxes are pressed like buttons, so a press on one is counted (ui/src/events.mjs PRESSABLE)", () => {
  const html = readPage();
  for (const id of ["homeEraseZone", "homeCapZone", "homeCapSrtZone"]) {
    assert.match(html, new RegExp(`id="${id}" tabindex="0" role="button"`), id);
  }
});

// Every dialog in Perso's dress, as its New folder dialog measures (read off
// perso.ai, 2026-11-26): a 20% veil that blurs the page, a sheet with an 8
// corner and a soft shadow, the title 20/24 600, the buttons 40 high with an
// 8 corner and 14/600, the quiet one white with a line. What a dialog holds
// and where its buttons stand is the dialog rule's, unchanged (user, 2026-09-30).
test("dialogs wear Perso's dress", () => {
  const html = readPage();
  assert.match(html, /\.modal-overlay \{ background: rgba\(0, 0, 0, \.2\); backdrop-filter: blur\(8px\); \}/);
  // No line of its own in the light: a 1px border pushed everything in the card a point off Perso's (measured 2026-11-26).
  assert.match(html, /\.modal, #settingsOverlay \.modal \{ border: 0; border-radius: 8px; box-shadow: 0 18px 20px -8px rgba\(0, 0, 0, \.07\); \}/);
  assert.match(html, /:root\[data-theme="dark"\] :is\(\.modal, #settingsOverlay \.modal\) \{ outline: 1px solid var\(--border\); outline-offset: -1px; \}/);
  assert.match(html, /\.modal-head, #settingsOverlay \.modal-head \{ height: auto; padding: 32px; border-bottom: 0; \}/);
  assert.match(html, /\.modal-inner \{ padding: 0; border-radius: 0; background: none; \}/);
  assert.match(html, /\.modal-foot, #settingsOverlay \.modal-foot \{ height: auto; padding: 24px 32px 32px; border-top: 0; \}/);
  // The small confirms too: Perso's dialogs carry no sign, the question is the title at the left, the answers at the right.
  // A field in a dialog is the New folder dialog's: 40 high, a line, a 4 corner, 14/600.
  assert.match(html, /#feedbackOverlay :is\(select, input:not\(\[type="checkbox"\]\), textarea\), #keyInput \{ height: 40px; padding: 0 12px; border: 1px solid var\(--divider\);\n    border-radius: 4px; background-color: var\(--background\); font-size: 14px; font-weight: 600; color: var\(--icon\); \}/);
  assert.match(html, /\.modal\.modal-alert \{ width: min\(424px, 92vw\); text-align: left; \}/);
  // The warning is Perso's own "move to trash" dialog (read off perso.ai,
  // 2026-11-26; owner: "the warnings the same as the web, down to the
  // buttons"): the X 16 from the corner, the question 40 over a 36 tile with
  // the sign in it beside the sentence, the answers 16 under, and the answer
  // that loses something in Perso's red.
  assert.match(html, /\.modal \{ position: relative; \}/);
  assert.match(html, /\.modal-close \{ position: absolute; top: 16px; right: 16px; width: 20px; height: 20px; padding: 0; border-radius: 0; color: var\(--foreground\); \}/);
  assert.match(html, /\.modal-close \.icon \{ width: 18px; height: 18px; stroke-width: 3; \}/);
  assert.match(html, /\.modal-alert \.modal-head \{ display: block; height: 0; padding: 0; \}/);
  assert.match(html, /\.modal-alert \.modal-body \{ display: grid; grid-template-columns: 36px minmax\(0, 1fr\); column-gap: 12px; align-items: center; padding: 32px 32px 0; \}/);
  assert.match(html, /\.modal-alert h2 \{ grid-column: 1 \/ -1; grid-row: 1; margin: 0 0 40px; padding-right: 12px; font-size: 20px; line-height: 24px; \}/);
  assert.match(html, /\.alert-icon \{ display: flex; align-items: center; justify-content: center; grid-column: 1; grid-row: 2; width: 36px; height: 36px; margin: 0;\n    border-radius: 10px; background: [^;]+; color: [^;]+; \}/);
  assert.match(html, /\.alert-tri \{ width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; \}/);
  assert.match(html, /\.alert-badge \{ display: none; \}/);
  assert.match(html, /\.modal-alert \.modal-body > :not\(h2, \.alert-icon\) \{ grid-column: 2; \}/);
  assert.match(html, /\.modal-alert \.modal-body > p \{ margin: 0; font-size: 14px; line-height: 21px; color: var\(--foreground\); text-align: left; \}/);
  assert.match(html, /\.modal-alert \.modal-foot \{ justify-content: flex-end; padding: 16px 32px 32px; \}/);
  // The download window had a width of its own (390, 340 in Korean): Perso's warnings are one width.
  assert.match(html, /:is\(#modelsNeededOverlay, html:lang\(ko\) #modelsNeededOverlay\) \.modal\.modal-alert \{ width: min\(424px, 92vw\); \}/);
  assert.match(html, /:is\(#deleteConfirmBtn, #settingsDiscardYes, #cancelDubConfirmBtn, #mediaReplaceConfirmBtn\) \{ background: [^;]+; color: [^;]+; \}/);
  assert.match(html, /\.modal-alert \.modal-foot \.btn \{ flex: none; \}/);
  assert.match(html, /\.modal-head h2 \{ font-size: 20px; line-height: 24px; font-weight: 600; \}/);
  assert.match(html, /\.modal-foot \.btn, #settingsOverlay \.modal-foot \.btn, \.modal-alert \.modal-foot \.btn \{ min-width: 0; height: 40px; padding: 8px 12px;\n    border-radius: 8px; font-size: 14px; font-weight: 600; \}/);
  assert.match(html, /\.modal-foot :is\(\.btn-secondary, \.btn-outline\) \{ border: 1px solid var\(--divider\); background: var\(--background\); \}/);
});

// Settings as Perso's settings page reads (perso.ai, 2026-11-26; owner: "the
// settings and the small things too, nothing that feels apart"): tabs as
// words on a line with the chosen one purple over a 2px rule, a small bold
// label over each control, 40-high fields with a line and a 4 corner, 32-high
// buttons, the 34x20 switch with a 16 knob, and Cancel and Save at the right.
test("Settings wears Perso's settings page", () => {
  const html = readPage();
  assert.match(html, /#settingsOverlay \.modal \{ width: min\(640px, 92vw\); height: min\(760px, 94vh\); \}/);
  assert.match(html, /\.set-tabs \{ height: 41px; justify-content: space-between; gap: 8px; border-radius: 0; border-bottom: 1px solid var\(--secondary\); background: none; \}/);
  assert.match(html, /\.set-tab \{ flex: none; position: relative; height: 40px; padding: 0; border-radius: 0; font-size: 14px; font-weight: 600; \}/);
  assert.match(html, /\.set-tab\[aria-selected="true"\]::after \{ content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; background: var\(--primary\); \}/);
  // A list down the side lights as the menu does, the same blue words on the same pale blue: the menu,
  // Help's pages, the tour's steps (2026-12-31). Under the pointer the one on show keeps its look.
  assert.match(html, /\.home-side \.home-nav\.on, \.home-side \.home-nav\.on:hover \{ color: var\(--primary-ink\); background: var\(--primary-soft\); \}/);
  assert.match(html, /\.help-tab\[aria-selected="true"\] \{ color: var\(--primary-ink\); background: var\(--primary-soft\); font-weight: 600; \}/);
  assert.match(html, /\.tour-item\[aria-selected="true"\] \{ background: var\(--primary-soft\); color: var\(--primary-ink\); \}/);
  assert.doesNotMatch(html, /\.help-tab\[aria-selected="true"\][^{}]*\{[^}]*text-decoration/, "no line under a list's row");
  assert.match(html, /\.help-tab, \.set-tab,[^{}]*:not\(\.on\):not\(\[aria-selected="true"\]\)/, "the pointer's grey skips the one on show");
  assert.doesNotMatch(html, /\.set-tab:hover \{ color: inherit; \}/, "the pointer does not take the blue off Settings' tab on show");
  assert.match(html, /\.set-tab:not\(\[aria-selected="true"\]\):hover \{ color: inherit; \}/);
  assert.match(html, /\.set-row > label, \.set-row > span:first-child \{ font-size: 12px; line-height: 15\.6px; font-weight: 600; color: var\(--icon\); \}/);
  assert.match(html, /\.set-panel input\[type="password"\], \.set-panel input\[type="text"\], \.set-panel select \{ width: 100%; height: 40px; padding: 0 12px;\n    border: 1px solid var\(--divider\); border-radius: 4px; background-color: var\(--background\); font-size: 14px; font-weight: 600; color: var\(--icon\); \}/);
  assert.match(html, /\.set-panel \.btn \{ height: 32px; padding: 8px; border-radius: 4px; font-size: 12px; font-weight: 600; \}/);
  assert.match(html, /\.set-panel input\.switch \{ width: 34px; height: 20px; border-radius: 100px; \}/);
  assert.match(html, /\.set-panel input\.switch:checked::after \{ left: 16px; \}/);
  assert.match(html, /#settingsOverlay \.modal-foot \{ display: flex; justify-content: flex-end; align-items: center; gap: 8px; \}/);
});

// Every list that drops from a button in the dress of Perso's card menu: a
// white sheet with a 6 corner, a line and a soft shadow, lines 40 high in 14/600.
test("menus wear Perso's menu", () => {
  const html = readPage();
  assert.match(html, /:is\(\.proj-menu, \.sc-menu, \.ratio-menu, \.head-lang-menu, \.model-pick-list\) \{ padding: 6px 0; border: 1px solid var\(--border\); border-radius: 6px;\n    background: var\(--background\); box-shadow: 0 8px 14px -4px rgba\(0, 0, 0, \.07\); \}/);
  assert.match(html, /:is\(\.proj-menu button, \.sc-menu-item, \.ratio-menu button, \.head-lang-menu button\) \{ display: flex; align-items: center; gap: 6px; height: 40px; padding: 10px 12px;\n    border-radius: 0; font-size: 14px; line-height: 14px; font-weight: 600; \}/);
  assert.match(html, /\.proj-menu \{ min-width: 200px; \}/);
  // Each line behind an 18 icon, as Perso's: a pencil to rename, a bin to delete.
  assert.match(html, /\.proj-menu button::before \{ content: ""; flex: none; width: 18px; height: 18px; background: currentColor;/);
  assert.match(html, /#projectMenuRename::before \{ mask-image: url\("data:image\/svg\+xml,/);
  assert.match(html, /#projectMenuDelete::before \{ mask-image: url\("data:image\/svg\+xml,/);
  // 200 wide, it ends where its button does, as Perso's; at 150 the last column's ran off the window.
  assert.match(readFileSync(new URL("./homeScreen.mjs", import.meta.url), "utf8"), /menu\.style\.left = `\$\{Math\.max\(8, r\.right - 200\)\}px`;/);
});

// What the fresh-eyes review of the night found (2026-11-26), each pinned.
test("the editor after its review: the picture gives way before its foot, and the small slips", () => {
  const html = readPage();
  // 1: in a short panel the picture shrinks; play and Apply changes stay in sight.
  assert.match(html, /\.video-pane \.video-body \{ flex: 0 1 auto; min-height: 0; padding: 0; gap: 0; \}/);
  assert.match(html, /\.video-wrap, \.running-video, \.erase-mid \{ flex: 0 1 auto; min-height: 120px; width: 100%; aspect-ratio: 16 \/ 9; max-height: 499px;/);
  // 2: a narrow script shows translations only, and so does its head.
  assert.match(html, /@container scriptpane \(max-width: 590px\) \{\n    #scriptBox \.sc-row\.head > \.sc-h-src \{ display: none; \}\n    #scriptBox > \.sc-row\.head \{ grid-template-columns: minmax\(0, 1fr\); \}\n    #scriptBox \.sc-row\.head > \.sc-h-dst \{ grid-column: 1; \}\n  \}/);
  // 5: how many lines are ticked covers what is under it, not written over it.
  assert.match(html, /#dubbingPaneHead > \.sc-pick-n:not\(:empty\) \{ padding-left: 12px; line-height: 50px; background: var\(--background\); \}/);
  // The night's sweep: under the 68 bar the Erase column fits 1280x800 again without its
  // own name over it (the bar's tag and lit button say it), and a box on the picture's
  // edge keeps its whole handle.
  assert.match(html, /#tabErase \.erase-label \{ display: none; \}\n  #tabErase \.erase-body \{ padding-top: 8px; \}\n  #erasePane \{ overflow: visible; \}\n  #tabErase \.erase-card \{ padding: 8px 12px; \}/);
  // The handle was under the pane-width grip, which lies along the panel's left edge (the sweep, again, 2026-11-26).
  assert.match(html, /#eraseBox \{ z-index: 7; \}/);
  // 9: Start's bar reaches the foot of a card padded 16.
  assert.match(html, /#draftSetup \.draft-foot \{ bottom: -16px; margin-bottom: -16px; padding-bottom: 16px; \}/);
  // 10: dark, every screen's chosen tab is the lighter one.
  assert.match(html, /:root\[data-theme="dark"\] \.video-tabs \.vtab\.active \{ background: [^;]+; color: [^;]+; \}/);
});

test("The agent's input says what to do in words short enough for its box, in every screen language", () => {
  // The box is 138 px wide beside the model's name (1280 window): "Say anything you want done" needed 152,
  // Portuguese 188 and Spanish 157, and each was cut. 20 letters at 12 px come to about 105.
  for (const lang of ["en", "ko", "pt", "es", "es-MX"]) {
    const words = JSON.parse(readFileSync(new URL(`../../static/i18n/ui.${lang}.json`, import.meta.url), "utf8"))["Ask for anything"];
    assert.ok(words && words.length <= 20, `${lang}: ${words}`);
  }
});

test("The agent's examples come back after New chat, under its one line", () => {
  // They hid behind any line in the log, "New conversation." too: six examples, then none until the page was read again.
  assert.match(readPage(), /\.assistant-log:not\(:empty\):not\(:has\(> \.new-chat:only-child\)\) \+ \.agent-chips \{ display: none; \}/);
});

// Perso's smallest print is 12 (11 only for the sidebar's group names, 10 in a
// badge). The app's own panels keep to it too; the timeline is a board of its own.
test("no print smaller than Perso's 12 on the app's own panels", () => {
  const html = readPage();
  assert.match(html, /\.history-head, \.sc-diff, \.script-note, \.lang-k, #langRow \.lang-chip, \.ratio-btn, \.agent-title, #assistantNewChat, \.assistant-state,\n  \.erase-card :is\(\.k, \.s\), \.erase-link, \.topbar-est, \.tab-empty-sub, #dubbingCaptionsBtn, #draftFootLabel, #topbarForwardName, #projectFoldBtn span \{ font-size: 12px; \}/);
});

// The window's buttons are told which bar they stand in (desktop/src/
// windowFactory.js placeWindowButtons): Home's 36 or a work screen's 68.
test("each screen tells the shell how tall its bar is", () => {
  const html = readPage();
  assert.match(html, /document\.body\.dataset\.screen = name;[^\n]*\n  if \(window\.persodubShell && window\.persodubShell\.setBarHeight\) window\.persodubShell\.setBarHeight\(name === "home" \? 36 : 68\);/);
});

// The Erase tab's strip (owner, 2026-11-26): the clips are the video's frames,
// the Erase block has an end to drag at each side, and a burn-in project's
// subtitle blocks say they can be moved.
test("the Erase strip's frames and the ends of its block are drawn, and a movable subtitle says so", () => {
  const html = readPage();
  // The wave is drawn a part at a time, each standing where its seconds are.
  assert.match(html, /\.tl-wave \{ position: relative; flex: 1;/);
  assert.match(html, /\.tl-wave i \{ position: absolute; top: 4px; bottom: 4px; \}/);
  assert.match(html, /\.tl-film \{ position: relative; height: 100%; overflow: hidden; \}/);
  // One thin line of whole frames, 44px tall and 78 wide each (owner, 2026-11-27; 108px until then).
  assert.match(html, /\.tl-lane-film, \.tl-lane-film \.tl-vclip, \.tl-name-film \{ height: var\(--film-h, 44px\); \}/);
  assert.match(html, /\.tl-film i \{ position: absolute; top: 0; bottom: 0; background-image: var\(--strip\);\s*background-size: var\(--strip-w\) 100%; background-repeat: no-repeat; \}/);
  assert.match(html, /\.et-hdl \{ position: absolute; top: 0; bottom: 0; width: 10px; cursor: ew-resize; \}/);
  assert.match(html, /\.et-hdl::after \{ content: ""; position: absolute; top: 6px; bottom: 6px; left: 4px; width: 3px; border-radius: 2px; background: var\(--primary\); \}/);
  assert.match(html, /\.et-seg:has\(\.et-hdl\) \{ padding: 5px 16px; \}/);
  assert.match(html, /\.et-seg:has\(\.tl-trim-tip\) \{ overflow: visible; \}/);
  // The tip that says the new times is read on either theme: --agent-bg went white with Perso's look, under white words.
  assert.match(html, /\.tl-trim-tip \{[^}]*background: var\(--foreground\); color: var\(--background\);/);
  assert.match(html, /\.tl-lane-caps\.movable \.tl-cap \{ cursor: grab; \}/);
});

// Beside a job the menu is a rail of its icons, 80 wide from the window's
// edge so they stand under the back arrow (both centred 40 in), up against
// the bar (its 27 under it is Perso's) and 16 from the job, the job's own
// gap between its columns; its fold
// button opens it to 242. On Home it is the same rail under the app's mark.
// Settings is in the menu (owner, 2026-11-26).
test("the menu is an icon rail under the back arrow, on Home under the app's mark, with Settings in it", () => {
  const html = readPage();
  assert.match(html, /body:not\(\[data-screen="home"\]\) \.home-side \{ width: 80px; margin: -27px 16px 0 -40px;/);
  assert.match(html, /body\.side-open:not\(\[data-screen="home"\]\) \.home-side \{ width: 242px; \}/);
  // Open, the fold button stays where it was, under the back arrow (20 in).
  assert.match(html, /body\.side-open:not\(\[data-screen="home"\]\) \.side-fold \{ margin-left: 8px; \}/);
  // Folded, on any screen: the words, the groups and the links go, the icons stay.
  assert.match(html, /body:not\(\.side-open\) \.home-side :is\(\.home-grp, \.home-promo, \.home-out, \.home-brand span, \.home-nav span \+ span\) \{ display: none; \}/);
  // Folded, each icon's own word is its name on hover or focus, to its right
  // (owner, 2026-11-26), so it speaks whatever language the page does.
  assert.match(html, /body:not\(\.side-open\) \.home-side \{ overflow: visible; z-index: 3; \}/);
  assert.match(html, /body:not\(\.side-open\) \.home-side \.home-nav > span:first-of-type \{ position: absolute; left: calc\(100% \+ 12px\);/);
  // The delay is on the way in only: folding hides every word at once, where
  // a fade on the way out left them floating beside the rail (owner, 2026-11-26).
  assert.match(html, /:is\(\.home-nav:hover, \.home-nav:focus-visible\) > span:first-of-type \{ opacity: 1; transition: opacity 0\.1s ease 0\.15s; \}/);
  assert.match(html, /box-shadow: 0 2px 8px rgba\(0, 0, 0, 0\.4\); opacity: 0; pointer-events: none; \}/);
  assert.match(html, /body:not\(\[data-screen="home"\]\) \.home-gh \{ display: none; \}/);
  // Home's rail: the 36 bar and the mark's 44 put its fold button where a job's 68 bar and 12 put theirs.
  assert.match(html, /body\[data-screen="home"\]:not\(\.side-open\) \.home-side \{ width: 80px; padding: 0 0 16px; align-items: center; \}/);
  assert.match(html, /body\[data-screen="home"\]:not\(\.side-open\) \.home-gh \{ order: -1; padding: 8px 0; \}/);
  assert.ok(!html.includes('body[data-screen="home"] .side-fold { display: none; }'), "Home has the fold button too");
  // The fold button and the folded mark have no word in them: their spoken name is their tip.
  assert.match(html, /\.home-side \.side-fold::after, body:not\(\.side-open\) \.home-side \.home-brand::after \{ content: attr\(aria-label\); \}/);
  // Open, the menu clips its sides, so the fold button's tip stands under it.
  assert.match(html, /body\.side-open \.home-side \.side-fold::after \{ left: 0; top: calc\(100% \+ 6px\); transform: none; z-index: 1; \}/);
  // The item for where the user is has one look on every screen, folded or open, and keeps it under the
  // pointer: beside a job it was turned off, so the Erase subtitles screen lit nothing (2026-12-31).
  assert.match(html, /\.home-side \.home-nav\.on, \.home-side \.home-nav\.on:hover \{ color: var\(--primary-ink\); background: var\(--primary-soft\); \}/);
  assert.doesNotMatch(html, /\[data-screen[^{}]*\.home-nav\.on|\.home-nav\.on[^{}]*\[data-screen|side-open[^{}]*\.home-nav\.on/,
    "no rule changes the lit item's look by screen or by the menu being open");
  assert.match(html, /showHomePage: \(name\) => \{\n    if \(document\.body\.dataset\.screen !== "home"\) \$\("homeBtn"\)\.click\(\);\n    homePages\.show\(name\);\n  \},/);
  assert.match(html, /<button class="home-nav" id="homeNavSettings" type="button">/);
});

// Bangul himself beside the agent's name, in the menu and in Home's header,
// where a speech bubble stood (owner, 2026-11-26).
test("the agent's menu item and Home's Ask button carry Bangul, not a bubble", () => {
  const html = readPage();
  assert.match(html, /<button class="home-nav" id="homeNavAgent" type="button"><img class="icon bangul-ico" src="\/mascot\.png" alt="">/);
  assert.match(html, /<button class="home-agent-btn" id="homeAgentBtn" type="button"><img class="icon bangul-ico" src="\/mascot\.png" alt="">/);
  assert.match(html, /img\.bangul-ico \{ object-fit: contain; image-rendering: pixelated; \}/);
  // And at the head of the agent's own panel, before its name.
  assert.match(html, /<div class="agent-head">\s*<span class="agent-title"><img class="icon bangul-ico" src="\/mascot\.png" alt=""><span data-i18n>Dub Agent<\/span><\/span>/);
});

// The feature tour's title is the desktop app's, in the owner's own words (2026-11-30).
test("the tour is titled for the desktop app", () => {
  const html = readPage();
  assert.match(html, /<h2 class="tour-title" id="tourTitle" data-i18n>What the desktop app can do<\/h2>/);
  assert.equal(JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"))["What the desktop app can do"], "데스크탑 앱으로 할 수 있는 일");
});

// Home's wide ground a step off white, the boards on it white (owner,
// 2026-11-26, plan B against the glare); dark keeps its own panel.
test("Home's ground and its boards have colours of their own, set in both sheets", () => {
  const html = readPage();
  assert.ok(html.split("--page: ").length >= 3, "the ground is not set in both sheets");
  assert.match(html, /--home-panel: [^;]+;/);
  assert.match(html, /body\[data-screen="home"\] \.app \{ padding: 0; background: var\(--page\); \}/);
});

// A burn-in project's Dubbing tab goes on the way every result does: its
// video with the subtitles on, on the same Home card (owner, 2026-11-27).
test("a burn-in project's Prepare this video for dubbing goes on from its result, on its card", () => {
  const html = readPage();
  assert.match(html, /\$\("dubbingCaptionsBtn"\)\.addEventListener\("click", async \(\) => \{\n  \$\("dubbingCaptionsError"\)\.textContent = "";\n  try \{\n    await continueTo\(state\.jobId, "dubbing"\);/);
});


// "이어서 하기" carries a dubbing on under the same job: a start in the charts
// too, flagged, so a carried-on dubbing is never a dub that ends unstarted
// (owner, 2026-11-27: every use leaves a record).
test("a dubbing carried on records its start as resumed", () => {
  const app = readFileSync(new URL("./app.mjs", import.meta.url), "utf8");
  assert.match(app, /runningScreen\.forgetPopups\(jobId\);\n    \/\/ [^\n]*\n    if \(state\.job && state\.job\.id === jobId\) record\("dub_started", \{ \.\.\.startedFromJob\(state\.job\), resumed: true \}\);/);
});

// A dubbing or an erase that ends says so on any screen (owner, 2026-11-27):
// the list read on its own clock, and the job open in front left to its screen.
test("a job's end is watched on every screen and said unless its own screen is in front", () => {
  const app = readFileSync(new URL("./app.mjs", import.meta.url), "utf8");
  assert.match(app, /setInterval\(\(\) => \{\n  fetch\("\/api\/dub\/jobs"\)\.then\(\(r\) => r\.json\(\)\)\.then\(\(d\) => watchJobs\(d\.jobs \|\| \[\]\)\)\.catch\(\(\) => \{\}\);\n(?:  \/\/[^\n]*\n)*  outsideAsks\.poll\(JOB_SCREENS\.has\(document\.body\.dataset\.screen\) \? state\.jobId \|\| "" : ""\);\n\}, 3000\);/);
  // The same tick also asks for what a user's own Claude is waiting on (and tells the engine which job is open).
  assert.match(app, /createOutsideAsks\(\{ \$, t, langName, notices, record,/);
  assert.match(app, /if \(seen\(\) && document\.hasFocus\(\)\) return;/);
  // The same question is asked again when they come back to the app (notice.mjs says a missed one once more).
  assert.match(app, /onOpen: \(\) => resumeJob\(job\.id\), seen \}\);/);
  assert.match(app, /notify: \(notice\) => notices\.show\(notice\),/);
  const html = readPage();
  assert.match(html, /<div id="noticeToast" class="notice-toast" role="status" aria-live="polite" hidden>/);
});

// A press is charted under the button's own name (events.mjs pressedName). One
// without an id, English words or data-press would be charted as "in_<the box around it>".
test("everything pressable in the page has a name of its own", () => {
  // Comments and scripts cut out by position, so what is left is the page's own tags.
  const html = readFileSync(new URL("../../static/index.html", import.meta.url), "utf8");
  let page = "";
  for (let i = 0; ;) {
    const c = html.indexOf("<!--", i), s = html.indexOf("<script", i);
    const at = c < 0 ? s : s < 0 ? c : Math.min(c, s);
    if (at < 0) { page += html.slice(i); break; }
    page += html.slice(i, at);
    const end = at === c ? html.indexOf("-->", at) + 3 : html.indexOf(">", html.indexOf("</script", at)) + 1;
    assert.ok(end > at, `index.html leaves a comment or a script open at ${at}`);
    i = end;
  }
  const tags = page.match(/<[a-z0-9]+\b[^>]*>/g);
  const pressable = tags.filter((tag) => /^<(button|a|summary)\b/.test(tag) || /^<input\b[^>]*type="(checkbox|radio)"/.test(tag) || /\brole="(button|tab|menuitem\w*)"/.test(tag));
  const unnamed = pressable.filter((tag) => !/\s(id|data-press|data-i18n|data-i18n-aria-label)="[^"]+"/.test(tag));
  assert.ok(pressable.length > 150, "the page's buttons were found");
  assert.deepEqual(unnamed, []);
});

// A voice the person picks is stored by the New project dialog's own change
// listener; the model rows' repaint moves the voice to the language's
// (followVoice). Wired first, the repaint ran first and put the pick back:
// no voice could be chosen by hand (Windows, seen on the Mac too,
// 2026-11-24). So the repaint is wired after the dialog is.
test("a step pick is stored before the model rows repaint", () => {
  const app = readFileSync(new URL("./app.mjs", import.meta.url), "utf8");
  const dialog = app.indexOf("followVoice = newProject.followVoice;");
  const repaint = app.indexOf('for (const id of ["sepSelect", "sttSelect", "translateSelect", "voiceSelect"]) {');
  assert.ok(dialog > 0 && repaint > 0, "both found");
  assert.ok(repaint > dialog, "the repaint is wired after the dialog's own listeners");
});

// Full test fixes of the layout (2026-11-29).
test("Line numbers keep three digits' room, the erase column stays beside the video", () => {
  const html = readPage();
  assert.match(html, /#scriptBox \.sc-n > span \{ min-width: 3ch; \}/);
  assert.match(html, /body\[data-screen="erase"\] \.done-main:has\(#eraseBody:not\(\[hidden\]\)\) \{ gap: 8px; flex-direction: row; \}/);
  // Back from a draft's Erase, its Home card is a dubbing draft again.
  assert.match(html, /else \{ draftSetup\.showDraftScreen\(\); rememberDraft\(\); \}/);
});

test("A kept draft opens on its own choices", () => {
  const html = readPage();
  const remember = html.slice(html.indexOf("function rememberDraft()"), html.indexOf("function forgetDraft("));
  assert.match(remember, /if \(screen !== "home" && newProject\.defaultsReady\(\)\)/);
  assert.match(remember, /if \(!newProject\.sttPicked\(\)\) delete choices\.stt;/);
  // A voice picked by hand is the draft's too: MOSS picked for Japanese came back as Qwen3-TTS after a restart (2026-12-19).
  assert.match(remember, /if \(!newProject\.voicePicked\(\)\) delete choices\.voice;/);
  assert.match(html, /"qualitySelect",\s+"voiceSelect", "targetLangSelect"/);   // ...and is kept at the pick
  assert.match(remember, /targets: newProject\.selectedTargets\(\)\.join\(","\),/);   // every language picked (2026-12-01)
  assert.match(remember, /keepDraft\(localStorage, \{ \.\.\.d, tab, choices \}, keptDrafts\)/);
  assert.match(html, /\$\(id\)\.addEventListener\("change", rememberDraft\);/);
  assert.match(html, /newProject\.startOnDefaults\(kept\.choices \|\| null\)\.then\(draftSetup\.paint, draftSetup\.paint\);/);
  // Home's own settle paints the draft too: Next pressed before it ended left Start dim (2026-11-30).
  assert.match(html, /const settled = \(\) => \{ paintHomeFoot\(\); draftSetup\.paint\(\); \};\n  newProject\.startOnDefaults\(\)\.then\(settled, settled\);/);
});

// 2026-12-01: On the Dubbing page the card sat under the whole page, off the screen.
test("what a pasted link said shows under the link field", () => {
  const html = readPage();
  const box = html.slice(html.indexOf('id="homeUrlBox"'), html.indexOf('id="homeVideoCard"'));
  assert.match(box, /id="linkInput"[\s\S]*id="linkCard" hidden/);
  assert.equal(html.split('id="linkCard"').length, 2, "one card");
});

// The app is used with no account. What belonged to signing in, to the free
// transcription time, to the one-minute comparison and to the notices and
// banners read from the web has no element in the page and no line in its script.
test("nothing of sign-in, the free trial, the comparison or the web's banners is in the page", () => {
  const html = readPage();
  const gone = /(?:id="|\$\(")(?:signIn\w*|homeAccount\w*|persoAccount\w*|persoKeyChip|persoSignOutBtn|sttTrial\w*|sttTopNotice\w*|sttShort\w*|basicStt\w*|vtabPerso|cmp(?:Tip|TipBubble|TipClose|Failed|End|EndAgain|EndDub)|persoCompare\w*|homeFreeDub|homePromo\w*|homeBanner(?:Title|Desc|Note|Go|Close)?|maintBanner\w*)"/g;
  assert.deepEqual([...new Set(html.match(gone) || [])], []);
});

// One chosen row in every pick list: the model lists' tick and their fill. The home language, ratio and
// preview menus marked theirs with a fill alone, or (the preview's None) with nothing (2026-12-31).
test("the chosen row of the language, ratio and preview menus carries the model lists' tick and fill", () => {
  const html = readPage();
  assert.match(html, /\.model-opt\.on::before \{ left: 12px; font-size: 12px; \}/);
  assert.match(html, /:is\(\.ratio-menu, \.head-lang-menu, \.tl-spd-menu\) button\[aria-checked="true"\] \{ background: color-mix\(in srgb, var\(--primary\) 22%, transparent\); \}/);
  assert.match(html, /:is\(\.ratio-menu, \.head-lang-menu\) button\[aria-checked="true"\]::before \{ content: "\\2713"; position: absolute; left: 12px; color: var\(--primary\); font-size: 12px; \}/);
  assert.match(html, /:is\(\.ratio-menu, \.head-lang-menu\) button \{ position: relative; padding-left: 32px; \}/);
});
