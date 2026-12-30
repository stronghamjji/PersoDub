// Home's four tools (Dubbing, Erase subtitles, Burn in subtitles, Download
// video), driven the way a person does: the left menu's button opens the work
// screen, empty, on the tool's own tab (ui/src/app.mjs openBench, 2026-12-22),
// and the video goes into that tab's Import block. Shared by the runs in
// tests/e2e/ so each does not repeat the path.
import { readFileSync } from "node:fs";
import { shown, sleep, onHome } from "./cdp.mjs";

// The menu button, the tab it opens, that tab's Import block and link field, and the tool's name (an English key).
export const TOOLS = {
  dub: { nav: "#homeNavDub", tab: "dubbing", zone: "#dubbingZone", link: "#dubbingLinkInput", title: "Dubbing" },
  erase: { nav: "#homeNavErase", tab: "erase", zone: "#eraseZone", link: "#eraseLinkInput", title: "Erase subtitles" },
  cap: { nav: "#homeNavCaptions", tab: "captions", zone: "#capZone", link: "#capLinkInput", title: "Burn in subtitles" },
  save: { nav: "#homeNavSave", tab: "save", zone: "#saveZone", link: "#saveLinkInput", title: "Download video" },
};

/** The left menu's button for a tool pressed on Home; the work screen follows on the tool's tab, alone lit, with
 *  its Import block and an empty link field on show. */
export async function openTool(app, name) {
  const tool = TOOLS[name];
  await app.click(tool.nav);
  await app.waitFor(`the ${tool.title} tab, empty`, 10000, ({ tab, zone, link }) => {
    const lit = [...document.querySelectorAll("#leftTabs [data-tab].on")].map((b) => b.dataset.tab);
    return document.body.dataset.screen !== "home" && lit.length === 1 && lit[0] === tab
      && [zone, link].every((s) => document.querySelector(s).getClientRects().length > 0) && !document.querySelector(link).value;
  }, tool);
}

/** Words that are no link, entered in a tool's link field: the tab says so and stays as it was. Returns the line. */
export async function refuseNotALink(app, name) {
  const { tab, zone, link } = TOOLS[name];
  const says = { dub: "#dubbingImportStatus", erase: "#eraseDropError", cap: "#capImportStatus", save: "#saveImportStatus" }[name];
  const want = app.tr("That is not a link. Paste one that starts with https://");
  await app.type(link, "not a link");
  await app.key("Enter");
  await app.waitFor(`the ${tab} tab's not-a-link line`, 5000, (s, w) => document.querySelector(s).getClientRects().length > 0
    && document.querySelector(s).textContent.trim() === w, says, want);
  const kept = await app.inPage((l, z) => ({ value: document.querySelector(l).value, zone: document.querySelector(z).getClientRects().length > 0,
    dialog: document.querySelector(".modal-overlay.open")?.id || "" }), link, zone);
  if (kept.value !== "not a link" || !kept.zone || kept.dialog) throw new Error(`the ${tab} tab after "not a link": ${JSON.stringify(kept)}`);
  return want;
}

/** The left menu unfolded (What's new shows only then). Returns the press that folds it again, if it was folded. */
export async function unfoldMenu(app) {
  const open = () => document.body.classList.contains("side-open");
  if (await app.inPage(open)) return async () => {};
  await app.click("#sideFold");
  await app.waitFor("the menu to unfold", 5000, open);
  return () => app.click("#sideFold");
}

/** Dubbing from Home: the video into the Dubbing tab's Import block; the Before dubbing card follows. */
export async function dubFromHome(app, file) {
  // Home reads the starting choices each time it is shown (startOnDefaults in
  // ui/src/newProject.mjs), and the menu's Dubbing keeps them. A press before they
  // settle (a run's speed, not a person's) left the editor's Start dim for good, since
  // nothing paints it again (measured 2026-11-25), so it waits.
  await sleep(4000);
  await openTool(app, "dub");
  await app.feed(TOOLS.dub.zone, file);
}

/** Erase subtitles from Home: the video into the Erase tab's Import block. */
export async function eraseFromHome(app, file) {
  await openTool(app, "erase");
  await app.feed(TOOLS.erase.zone, file);
}

/** Burn in subtitles from Home: the video and the .srt into the Captions tab's two blocks. The .srt first: it waits for
 *  its video (ui/src/captionsTab.mjs takeSrt), and its block goes once the video is in. */
export async function captionsFromHome(app, video, srt) {
  await openTool(app, "cap");
  await app.feed("#capSrtZone", srt);
  await app.feed(TOOLS.cap.zone, video);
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

/** Whether an assistant ("claude" or "codex") is signed in, once the app knows (null while it is still looking). */
export async function signedIn(app, id) {
  for (const end = Date.now() + 20000; ; await sleep(1000)) {
    const { agents } = await app.api("/api/agent/status?login=1");
    const on = agents.find((a) => a.id === id)?.logged_in;
    if (on != null || Date.now() > end) return !!on;
  }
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

/** A finished dub of ctx.video into Korean that this run made itself, on this computer: its job's id. The steps that
 *  change a finished project (its name, its lines) work on this one, never on one found on Home, whatever its name.
 *  Made once for each `tag` and passed on; its card is on Home when this returns. dropOwnDubs deletes them. */
export async function ownDub(app, ctx, tag) {
  const own = (ctx.state.ownDubs ||= {});
  const made = !own[tag];
  if (made) {
    const project = `e2e-own-${tag}-${ctx.stamp}`;
    const form = new FormData();
    form.set("video", new Blob([readFileSync(ctx.video)], { type: "video/mp4" }), `${project}.mp4`);
    // Separation and speech-to-text named: left blank they are the saved ones, which may be Perso's.
    for (const [k, v] of Object.entries({ project, language: "Korean", language_code: "ko", source_language_code: "en", n_takes: "1",
      dub_mode: "local", sep_engine: "local", stt_engine: "local", ...(process.env.E2E_BLOCK_PAID === "1" ? { translate_engine: "hunyuan" } : {}) })) form.set(k, v);
    own[tag] = (await app.api("/api/dub/start", { method: "POST", body: form, signal: AbortSignal.timeout(60000) })).job_id;
  }
  const id = own[tag];
  for (const end = Date.now() + 900000; ; await sleep(1000)) {
    const j = await app.api(`/api/dub/jobs/${id}`);
    if (j.status === "done") break;
    if (!["queued", "running"].includes(j.status)) throw new Error(`this run's own dub ${id} ended ${j.status}: ${j.error || ""}`);
    if (Date.now() > end) throw new Error(`this run's own dub ${id} is still ${j.status} after 900 s`);
  }
  // Home draws its cards when it is come to: a tool opened and left, if the card is not there yet.
  if (!(await app.inPage(onHome))) await app.click("#topbarBackHome");
  await app.waitFor("the Home screen", 10000, onHome);
  // And once more within 2.5 s of a dub's end (ui/src/projects.mjs renderQueueCard): a card renamed while that list
  // is on its way took its old name back (seen 2026-12-31).
  if (made) await sleep(4000);
  const there = (jid) => document.querySelector(`#projectsGrid .proj-card[data-job="${jid}"]`)?.querySelector(".proj-chip-run") === null;
  if (!(await app.inPage(there, id))) {
    await openTool(app, "dub");
    await app.click("#topbarBackHome");
    await app.waitFor("this run's own dub on Home", 20000, there, id);
  }
  return id;
}

/** The dubs ownDub made, deleted with the languages a step added to them: how many went (none with E2E_NO_DELETE, as in lib/cdp.mjs click). */
export async function dropOwnDubs(app, ctx) {
  const ids = process.env.E2E_NO_DELETE === "1" ? [] : Object.values(ctx.state.ownDubs || {});
  const { jobs } = ids.length ? await app.api("/api/dub/jobs") : { jobs: [] };
  const mine = jobs.filter((j) => ids.includes(j.project_id || j.id));
  for (const j of mine) await app.api(`/api/dub/jobs/${j.id}/workspace`, { method: "DELETE" });
  return mine.length;
}
