// Home's four pages (Dubbing, Erase subtitles, Burn in subtitles, Save video
// from a link), driven the way a person does: the left menu's button, the
// file box or link field, then Next. Shared by the runs in tests/e2e/ so each
// does not repeat the path. ui/src/homePages.mjs is the page's own code.
import { basename } from "node:path";
import { shown, sleep, onHome } from "./cdp.mjs";

// The menu button, the panel it shows and the header's name (an English key).
export const PAGES = {
  dub: { nav: "#homeNavDub", panel: "#homePageDub", title: "Dubbing" },
  erase: { nav: "#homeNavErase", panel: "#homePageErase", title: "Erase subtitles" },
  cap: { nav: "#homeNavCaptions", panel: "#homePageCap", title: "Burn in subtitles" },
  save: { nav: "#homeNavSave", panel: "#homePageSave", title: "Download video" },
};

/** The left menu's button for a page pressed; its panel shown alone, the header named for it (in the page's language
 *  now, which a step that switched it may not have told `app.tr` about: the English key counts too), the button lit. */
export async function openHomePage(app, name) {
  const p = PAGES[name];
  await app.click(p.nav);
  await app.waitFor(`the ${p.title} page`, 5000, (all, mine, titles, nav) => {
    const others = Object.values(all).filter((o) => o.panel !== mine);
    return !document.querySelector(mine).hidden && others.every((o) => document.querySelector(o.panel).hidden)
      && titles.includes(document.querySelector("#homePageTitle").textContent.trim()) && document.querySelector(nav).classList.contains("on");
  }, PAGES, p.panel, [p.title, app.tr(p.title)], p.nav);
}

/** A video put into a page's file box (the box is pressed, the picker is not drawn) and its name shown. */
async function putFile(app, zone, shownIn, file) {
  await app.feed(zone, file);
  await app.waitFor(`${basename(file)} named on the page`, 15000, (sel, name) => document.querySelector(sel).textContent.trim() === name,
    shownIn, basename(file));
}

/** Dubbing's page with one video held on it (#homeVideoCard), Next not yet pressed. */
export async function holdOnDubbingPage(app, file) {
  await openHomePage(app, "dub");
  // Another video still held from before comes out first, and the File tab is the one on.
  if (await app.inPage(shown, "#homeVideoCard")) await app.click("#homeVideoRemove");
  if (!(await app.inPage(shown, "#uploadZone"))) await app.click("#homeTabFile");
  await app.feed("#uploadZone", file);
  await app.waitFor(`${basename(file)} held on the Dubbing page`, 15000, (name) => !document.querySelector("#homeVideoCard").hidden
    && document.querySelector("#homeVideoName").textContent.trim() === name && !document.querySelector("#homeNextBtn").disabled, basename(file));
}

/** Dubbing from Home: the video held, Next pressed; the editor's Before dubbing card follows. */
export async function dubFromHome(app, file) {
  await holdOnDubbingPage(app, file);
  // Home reads the starting choices each time it is shown (startOnDefaults in
  // ui/src/newProject.mjs). A Next pressed before they settle (a run's speed,
  // not a person's) left the editor's Start dim for good, since nothing paints
  // it again (measured 2026-11-25), so it waits.
  await sleep(4000);
  await app.click("#homeNextBtn");
}

/** Erase subtitles from Home: the video in the page's box, Next pressed; the Erase tab follows with that video on it. */
export async function eraseFromHome(app, file) {
  await openHomePage(app, "erase");
  await putFile(app, "#homeEraseZone", "#homeEraseFile", file);
  await app.click("#homeEraseNext");
}

/** Burn in subtitles from Home: the video and the .srt in the page's two boxes, Next pressed. */
export async function captionsFromHome(app, video, srt) {
  await openHomePage(app, "cap");
  await putFile(app, "#homeCapZone", "#homeCapFile", video);
  await putFile(app, "#homeCapSrtZone", "#homeCapSrtFile", srt);
  await app.click("#homeCapNext");
}

/** The Dubbing options' Advanced face open, whichever face the project started on (Default shows a summary, no stage lists).
 *  Pressing it is for that project only: the next one starts closed. */
export async function openAdvanced(app) {
  if (await app.inPage(() => !document.querySelector("#advancedBody").hidden)) return;
  await app.click("#advancedToggle");
  await app.waitFor("the Advanced options", 5000, () => !document.querySelector("#advancedBody").hidden);
}

/** A project's screen opened from Home: the first card on the grid (a finished dub or a draft), nothing changed on it. */
export async function openFirstProject(app) {
  const card = await app.inPage(() => { const c = document.querySelector("#projectsGrid .proj-card");
    return c ? (c.dataset.job ? `[data-job="${c.dataset.job}"]` : `[data-draft="${c.dataset.draft}"]`) : ""; });
  if (!card) throw new Error("no project card on Home to open");
  await app.click(`#projectsGrid .proj-card${card}`);
  await app.waitFor("a project's top bar", 15000, shown, "#topbarBackHome");
}

/** The Dub Agent column put away after Home opened it (the menu's Bangul or the header's Ask Bangul). Home has no
 *  close for it: the pane button that folds it is the editor's top bar's, and Home hides the column again when it is
 *  come back to. So a project is opened, the column folded there unless it was open before the run, and Home pressed. */
export async function closeHomeAgent(app, wasOpen) {
  if (!(await app.inPage(shown, "#agentStrip"))) return;
  await openFirstProject(app);
  if (!wasOpen && (await app.inPage(() => document.body.classList.contains("agent-open")))) await app.click("#paneAgent");
  await app.click("#topbarBackHome");
  await app.waitFor("Home", 10000, onHome);
  await app.waitFor("the panel to close", 5000, () => !document.querySelector("#agentStrip").getClientRects().length);
}
