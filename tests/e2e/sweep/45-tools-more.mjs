// The tools screens' remaining controls and their hand-offs into dubbing,
// pressed the way a person does, on a fresh copy of the clip: Erase subtitles
// (the minutes, the box moved and stretched, Original/Erased, Erase another
// part, Back after a cancelled erase, Dubbing from the erased video, not
// started); then Burn in subtitles' result card and its project of a video
// and a .srt.
//
// An erase of this clip that an e2e- project already finished (the same box,
// the whole video) is opened from Home instead of erasing again, which takes
// about 7 minutes. With SWEEP_LOCK set to the shared lock folder, the area
// takes it before its first press, gives it back while the dub or the erase
// runs, and takes it again to read the result.
import { copyFileSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep, shown, isOpen, onHome, textOf } from "../lib/cdp.mjs";
import { eraseFromHome, captionsFromHome, dubFromHome } from "../lib/home.mjs";

export const area = "tools2";

const CHOICES_KEY = "persodub.lastChoices";
const LIVE = ["queued", "running", "cancelling"];

// ---- the shared lock ----------------------------------------------------------

const LOCK = process.env.SWEEP_LOCK || "";
const ME = `sweep-tools2 ${process.pid}`;
let held = false;

async function take() {
  if (!LOCK || held) return;
  const end = Date.now() + 90 * 60000;
  for (;;) {
    try {
      mkdirSync(LOCK);
      writeFileSync(join(LOCK, "who"), `${ME} ${new Date().toTimeString().slice(0, 8)}\n`);
      held = true;
      return;
    } catch { /* someone else has it */ }
    if (Date.now() > end) throw new Error(`${LOCK} was not free for 90 minutes`);
    await sleep(15000);
  }
}
function give() {
  if (!LOCK || !held) return;
  held = false;
  try {
    if (!readFileSync(join(LOCK, "who"), "utf8").startsWith(ME)) return;
    unlinkSync(join(LOCK, "who"));
    rmdirSync(LOCK);
  } catch { /* already gone */ }
}
process.on("exit", give);
// Stopped from outside: the lock is given back before the process goes.
for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => { give(); process.exit(130); });

// A job the app runs on its own: followed by its record with the lock given
// back, so others can press the app meanwhile; the lock is taken again after.
async function waitJob(app, jid, ms) {
  give();
  try {
    const end = Date.now() + ms;
    for (;;) {
      const j = await app.api(`/api/dub/jobs/${jid}`);
      if (!LIVE.includes(j.status)) return j;
      if (Date.now() > end) throw new Error(`job ${jid} is still ${j.status} after ${ms / 1000} s`);
      await sleep(5000);
    }
  } finally {
    await take();
  }
}

// ---- the page -----------------------------------------------------------------

async function home(app) {
  if (!(await app.inPage(onHome))) await app.click("#topbarBackHome");
  await app.waitFor("the Home screen", 10000, onHome);
}

// A press, moves and a release with the mouse, the way a hand drags.
async function drag(app, x, y, dx, dy) {
  const m = (type, px, py, buttons) => app.send("Input.dispatchMouseEvent", { type, x: px, y: py, button: "left", buttons, clickCount: 1 });
  await m("mousePressed", x, y, 1);
  await m("mouseMoved", x + dx / 2, y + dy / 2, 1);
  await m("mouseMoved", x + dx, y + dy, 1);
  await m("mouseReleased", x + dx, y + dy, 0);
}

// The erase box as the page holds it: its place on screen and, read back
// through the picture's scale, the area in the frame's pixels [y0, y1, x0, x1].
const BOX = () => {
  const v = document.querySelector("#eraseVideo"), b = document.querySelector("#eraseBox");
  const st = document.querySelector("#eraseStage").getBoundingClientRect();
  const W = v.videoWidth, H = v.videoHeight;
  const s = Math.min(st.width / W, st.height / H);
  const pl = (st.width - W * s) / 2, pt = (st.height - H * s) / 2;
  const [L, T, w, h] = ["left", "top", "width", "height"].map((k) => parseFloat(b.style[k]));
  return { W, H, s, w, h, area: [(T - pt) / s, (T + h - pt) / s, (L - pl) / s, (L + w - pl) / s].map(Math.round) };
};
// Where on screen to press the box: a corner's handle, or its middle.
const GRIP = (handle) => {
  const el = handle ? document.querySelector(`#eraseBox [data-handle="${handle}"]`) : document.querySelector("#eraseBox");
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const hit = document.elementFromPoint(x, y);
  return { x, y, ok: handle ? hit?.dataset.handle === handle : !!hit?.closest("#eraseBox") && !hit.dataset.handle };
};
const near = (a, b, d = 2) => a.every((v, i) => Math.abs(v - b[i]) <= d);

// `get` asked every quarter second until it answers.
async function poll(what, ms, get) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`);
    await sleep(250);
  }
}

async function resetBox(app, offered) {
  await app.click("#eraseResetBtn");
  await poll("the box back where it was offered", 5000, async () => near((await app.inPage(BOX)).area, offered));
}

// The box screen on a held video: the box placed where the subtitles were found.
async function boxPlaced(app, did) {
  const r = await app.waitFor("the box placed where the subtitles were found", 300000, (id) => {
    if (document.body.dataset.screen !== "erase") return null;
    const err = document.querySelector("#eraseError").textContent.trim();
    if (err) return { error: err };
    const b = document.querySelector("#eraseBox"), v = document.querySelector("#eraseVideo");
    const src = v.getAttribute("src") || "";
    return !b.hidden && b.classList.contains("found") && v.videoWidth && (!id || src.endsWith(`/api/downloads/${id}/video`))
      && document.querySelector("#eraseRunBtn").getClientRects().length ? { src } : null;
  }, did || "");
  if (r.error) throw new Error(`the Erase tab says: ${r.error}`);
  return r.src;
}

// The finished erase `jid` on screen with its Erased tab up; opened from its
// Home card when the screen is somewhere else.
async function erasedOnScreen(app, jid) {
  const up = (id) => document.body.dataset.screen === "erase"
    && (document.querySelector("#eraseVideo").getAttribute("src") || "").includes(`/api/erase/${id}/`)
    && document.querySelector("#eraseDubBtn").getClientRects().length > 0 && document.querySelector("#eraseVideo").videoWidth > 0;
  if (await app.inPage(up, jid)) return "on screen";
  await home(app);
  // Since 2026-11-27 a later erase of the same video joins this one's card (ui/src/eraseScreen.mjs
  // "Erase another part"), and a card is named by its newest job: the card holding `jid` is pressed.
  const jobs = (await app.api("/api/dub/jobs")).jobs;
  const project = (jobs.find((j) => j.id === jid) || {}).project;
  const ids = [jid, ...jobs.filter((j) => j.project === project && j.id !== jid).map((j) => j.id)];
  const card = await app.inPage((list) => list.find((id) => document.querySelector(`#projectsGrid .proj-card[data-job="${id}"]`)) || "", ids);
  if (!card) throw new Error(`no Home card holds erase ${jid} (project "${project}")`);
  await app.click(`#projectsGrid .proj-card[data-job="${card}"]`);
  await app.waitFor(`erase ${jid} opened with its result`, 20000, up, jid).catch(async (e) => {
    const seen = await app.inPage(() => ({ screen: document.body.dataset.screen, job: document.body.dataset.jobId,
      src: document.querySelector("#eraseVideo").getAttribute("src"), state: document.querySelector("#eraseState").textContent.trim(),
      tabs: [...document.querySelectorAll("#eraseTabs [data-erase]")].filter((t) => t.getClientRects().length).map((t) => t.textContent.trim()) }));
    throw new Error(`${e.message}: card ${card} opened ${JSON.stringify(seen)}`);
  });
  return card === jid ? "opened from its Home card" : `opened from its project's card (newest job ${card})`;
}

// What a dub started from the prep screen would run on: never Perso.
const choices = () => ({ mode: document.querySelector("#dubModeSelect").value, sep: document.querySelector("#sepSelect").value,
                         stt: document.querySelector("#sttSelect").value });

// A card on Home deleted with its menu and the dialog's Delete: `kind` is
// "more" for a project, "more-draft" for a draft. Only e2e- names.
async function deleteCard(app, kind, id) {
  const sel = `#projectsGrid .proj-more[data-${kind}="${id}"]`;
  const name = await app.inPage((q) => (document.querySelector(q)?.closest(".proj-card")?.querySelector(".proj-name")?.textContent || "").trim(), sel);
  if (!name) return "";
  if (!name.startsWith("e2e-")) throw new Error(`card ${id} is "${name}", not an e2e- card; left alone`);
  // The menu button shows on a card under the pointer or with the focus;
  // a pointer move is not taken by a window another one covers (lib/cdp.mjs),
  // so the card is given the focus, as Tab gives it.
  // The card in the middle of the window first: its menu opens under it, past the window's edge on a low row.
  await app.inPage((q) => { const c = document.querySelector(q).closest(".proj-card"); c.scrollIntoView({ block: "center" }); c.focus(); return true; }, sel);
  await app.click(sel);
  await app.waitFor("the card menu", 5000, shown, "#projectMenuDelete");
  await app.click("#projectMenuDelete");
  await app.waitFor("the delete dialog", 5000, isOpen, "#deleteOverlay");
  await app.click("#deleteConfirmBtn");
  await app.waitFor(`card ${id} to go`, 20000, (q) => !document.querySelector("#deleteOverlay").classList.contains("open") && !document.querySelector(q), sel);
  return name;
}

// ---- the steps ----------------------------------------------------------------

export const steps = [
  { name: "erase minutes", looks: ["#eraseAreaCard", "#topbar"], async run(app, ctx) {
    const s = ctx.state;
    await take();
    s.name = `e2e-tools2-${ctx.stamp}`;
    s.choices = await app.inPage((k) => localStorage.getItem(k), CHOICES_KEY);
    await home(app);
    const video = join(ctx.out, `${s.name || `e2e-tools2-${ctx.stamp}`}-erase.mp4`);
    copyFileSync(ctx.video, video);
    // Home's Erase subtitles page: the file in its box, then Next.
    await eraseFromHome(app, video);
    const src = await boxPlaced(app, "");
    s.did = (/\/api\/downloads\/([^/]+)\/video/.exec(src) || [])[1];
    if (!s.did) throw new Error(`the erase video plays "${src}", not a held video`);
    const before = await app.inPage(BOX);
    s.offered = before.area;
    const { platform } = await app.api("/api/models");
    const read = () => ({ est: document.querySelector("#eraseEst").getClientRects().length ? document.querySelector("#eraseEst").textContent.trim() : "",
                          noGpu: document.querySelector("#eraseNoGpu").getClientRects().length ? document.querySelector("#eraseNoGpu").textContent.trim() : "",
                          big: document.querySelector("#eraseBigBox").getClientRects().length ? document.querySelector("#eraseBigBox").textContent.trim() : "" });
    const a = await app.inPage(read);
    const minutes = (t) => Number((/(\d+)/.exec(t) || [])[1]);
    if (!(minutes(a.est) >= 1)) throw new Error(`the top bar's estimate reads "${a.est}"`);
    const wantNoGpu = platform === "win-cpu";
    if (!!a.noGpu !== wantNoGpu) throw new Error(`on ${platform} the no-graphics-card line is ${a.noGpu ? `"${a.noGpu}"` : "away"}`);
    const g = await app.inPage(GRIP, "se");
    if (!g.ok) throw new Error("the bottom-right handle is covered");
    await drag(app, g.x, g.y, before.w, before.h);
    const after = await app.inPage(BOX);
    await sleep(300);
    const b = await app.inPage(read);
    await resetBox(app, s.offered);
    const grew = ((after.area[1] - after.area[0]) * (after.area[3] - after.area[2])) / ((before.area[1] - before.area[0]) * (before.area[3] - before.area[2]));
    if (grew < 1.5) throw new Error(`the box grew only ${grew.toFixed(2)}x: ${before.area} → ${after.area}`);
    if (!(minutes(b.est) >= minutes(a.est))) throw new Error(`the estimate fell from "${a.est}" to "${b.est}" when the box grew`);
    return `${platform}: "${a.est}", no-graphics-card line ${a.noGpu ? `"${a.noGpu}"` : "away"} (shown only on win-cpu); `
      + `box ${before.area} dragged +${before.w.toFixed(0)},+${before.h.toFixed(0)} px → ${after.area} (${grew.toFixed(2)}x area) → "${b.est}"`
      + `${b.big ? `, warning "${b.big}"` : ""}; ${app.tr("Reset")} → ${s.offered}`;
  } },

  { name: "erase box drags", looks: ["#eraseAreaCard", "#eraseStage"], async run(app, ctx) {
    const s = ctx.state;
    if (!s.offered) throw new Error("no box (the step before failed)");
    const before = await app.inPage(BOX);
    const m = await app.inPage(GRIP, "");
    if (!m.ok) throw new Error("the middle of the box is not the box's to press");
    await drag(app, m.x, m.y, -30, -30);
    const moved = await app.inPage(BOX);
    const d = 30 / before.s;
    // The box stops at the frame's top and left edges, as the app keeps it inside the picture.
    const dy = Math.min(d, before.area[0]), dx = Math.min(d, before.area[2]);
    const want = [before.area[0] - dy, before.area[1] - dy, before.area[2] - dx, before.area[3] - dx];
    if (!near(moved.area, want, 3)) throw new Error(`moved −30,−30 px: ${before.area} → ${moved.area}, not about ${want.map(Math.round)}`);
    const c = await app.inPage(GRIP, "nw");
    if (!c.ok) throw new Error("the top-left handle is covered");
    await drag(app, c.x, c.y, -20, -10);
    const sized = await app.inPage(BOX);
    const want2 = [Math.max(0, moved.area[0] - 10 / before.s), moved.area[1], Math.max(0, moved.area[2] - 20 / before.s), moved.area[3]];
    if (!near(sized.area, want2, 3)) throw new Error(`top-left corner −20,−10 px: ${moved.area} → ${sized.area}, not about ${want2.map(Math.round)}`);
    await resetBox(app, s.offered);
    const size = (a) => `${a[3] - a[2]}x${a[1] - a[0]}`;
    return `box ${before.area} (${size(before.area)}, ${before.s.toFixed(3)} screen px a frame px); dragged −30,−30 px → ${moved.area} `
      + `(${size(moved.area)}, moved ${Math.round(d)} frame px); top-left corner −20,−10 px → ${sized.area} (${size(sized.area)}); ${app.tr("Reset")} → ${s.offered}`;
  } },

  { name: "erased result", looks: ["#erasePartCard", "#eraseTabs"], async run(app, ctx) {
    const s = ctx.state;
    if (!s.offered) throw new Error("no box");
    const { jobs } = await app.api("/api/dub/jobs");
    const same = jobs.find((j) => j.kind === "erase" && j.status === "done" && /^e2e-/.test(j.project || "") && !j.trim && !j.ranges
      && Array.isArray(j.area) && near(j.area, s.offered));
    if (same) {
      s.eraseJob = same.id;
      s.reused = true;
      const how = await erasedOnScreen(app, same.id);
      const rec = await app.api(`/api/erase/${same.id}`);
      return `reused "${same.project}" erase ${same.id} of ${same.created} (area ${same.area}, whole video), ${how}; `
        + `check: text in ${rec.check?.frames_with_text} of ${rec.check?.frames_checked} frames`;
    }
    const t0 = Date.now();
    await app.click("#eraseRunBtn");
    s.eraseJob = (await app.waitFor("the erase's job", 30000, () => /\/api\/erase\/([^/]+)\//.exec(document.querySelector("#eraseVideo").getAttribute("src") || "")?.[1]
      || (document.querySelector("#eraseError").textContent.trim() ? "!" + document.querySelector("#eraseError").textContent.trim() : "")));
    if (s.eraseJob.startsWith("!")) throw new Error(`the erase was refused: ${s.eraseJob.slice(1)}`);
    await app.shot("tools2-erase-running");
    const job = await waitJob(app, s.eraseJob, 1800000);
    if (job.status !== "done") throw new Error(`erase ${s.eraseJob} ended ${job.status}: ${job.error || ""}`);
    const how = await erasedOnScreen(app, s.eraseJob);
    const rec = await app.api(`/api/erase/${s.eraseJob}`);
    return `erased ${s.eraseJob} (area ${job.area}) done ${Math.round((Date.now() - t0) / 1000)} s after the press (${job.elapsed_seconds} s of work), ${how}; `
      + `check: text in ${rec.check?.frames_with_text} of ${rec.check?.frames_checked} frames`;
  } },

  { name: "erase compare tabs", looks: ["#eraseTabs", "#eraseVideo"], async run(app, ctx) {
    const s = ctx.state;
    if (!s.eraseJob) throw new Error("no erased video");
    await erasedOnScreen(app, s.eraseJob);
    const said = [];
    for (const [tab, tail] of [["original", "/original"], ["erased", "/video"]]) {
      await app.click(`#eraseTabs [data-erase="${tab}"]`);
      const r = await app.waitFor(`the ${tab} video`, 10000, (t, want) => {
        const v = document.querySelector("#eraseVideo"), src = v.getAttribute("src") || "";
        return document.querySelector(`#eraseTabs [data-erase="${t}"]`).classList.contains("active") && src.endsWith(want) && v.duration > 0
          ? { src, len: v.duration, label: document.querySelector(`#eraseTabs [data-erase="${t}"]`).textContent.trim() } : null;
      }, tab, `/api/erase/${s.eraseJob}${tail}`);
      said.push(`"${r.label}" → ${r.src} ${r.len.toFixed(2)} s`);
    }
    return said.join("; ");
  } },

  { name: "erase again and back", looks: ["#eraseAreaCard", "#eraseVideoCard"], async run(app, ctx) {
    const s = ctx.state;
    if (!s.eraseJob || !s.did) throw new Error("no erased video or no held one");
    const said = [];
    await erasedOnScreen(app, s.eraseJob);
    const back = await app.inPage(shown, "#eraseBackBtn");
    if (back) throw new Error("Back is on show beside a finished erase");
    let did = s.did;
    if (await app.inPage(shown, "#eraseAgainBtn")) {
      // Since 2026-11-27 Erase another part goes on from the erased video, held anew
      // (ui/src/eraseScreen.mjs continueFrom: "what was erased stays erased"), not the first held copy.
      await app.click("#eraseAgainBtn");
      did = (/\/api\/downloads\/([^/]+)\/video/.exec(await boxPlaced(app, "")) || [])[1];
      if (!did || did === s.did) throw new Error(`${app.tr("Erase another part")} plays held ${did || "nothing"}, not a new copy of the erased video`);
      said.push(`${app.tr("Erase another part")} → the box screen on the erased video, held as ${did} (first held ${s.did})`);
    } else {
      // A job opened from Home has no held video behind it: the draft card is the way to one.
      said.push(`${app.tr("Erase another part")} not offered (the erase was opened from Home, no held video)`);
      await home(app);
      await app.click(`#projectsGrid .proj-card[data-draft="${s.did}"]`);
      await boxPlaced(app, s.did);
      said.push(`draft card → the box screen on held ${s.did}`);
    }
    const area = (await app.inPage(BOX)).area;
    // Back is for an erase that stopped: one is started and cancelled at once.
    await app.click("#eraseRunBtn");
    const jid = await app.waitFor("the erase's job", 30000, () => /\/api\/erase\/([^/]+)\//.exec(document.querySelector("#eraseVideo").getAttribute("src") || "")?.[1]);
    s.cancelled = jid;
    await app.click("#eraseCancelBtn");
    const stopped = await app.waitFor("Back after the cancel", 120000, () => document.querySelector("#eraseBackBtn").getClientRects().length
      ? document.querySelector("#eraseState").textContent.trim() : "");
    const j = await app.api(`/api/dub/jobs/${jid}`);
    if (j.status !== "cancelled" || stopped !== app.tr("Erasing was cancelled.")) throw new Error(`erase ${jid} is ${j.status}, the card says "${stopped}"`);
    await app.click("#eraseBackBtn");
    await boxPlaced(app, did);
    const again = (await app.inPage(BOX)).area;
    if (!near(again, area)) throw new Error(`Back brought the box to ${again}, not ${area}`);
    said.push(`${app.tr("Erase")} → ${app.tr("Cancel")}: erase ${jid} cancelled, "${stopped}" → ${app.tr("Back")} → the box screen, box ${again} as before`);
    return said.join("; ");
  } },

  { name: "erased to dubbing", looks: ["#draftSetup", "#eraseAreaCard"], async run(app, ctx) {
    const s = ctx.state;
    if (!s.eraseJob) throw new Error("no erased video");
    await erasedOnScreen(app, s.eraseJob);
    await app.click("#eraseDubBtn");
    const r = await app.waitFor("Before dubbing on the erased video", 30000, () => {
      const err = document.querySelector("#eraseError").textContent.trim();
      if (err) return { error: err };
      if (document.querySelector("#draftSetup").hidden) return null;
      const src = document.querySelector("#doneVideo").getAttribute("src") || "";
      const len = (document.querySelector("#draftPartCard .vc-len")?.textContent || "").trim();
      return src && len ? { src, len, job: document.body.dataset.jobId || "", tab: !!document.querySelector('#leftTabs [data-tab="dubbing"].on') } : null;
    });
    if (r.error) throw new Error(`Dubbing says: ${r.error}`);
    const did = (/\/api\/downloads\/([^/]+)\/video/.exec(r.src) || [])[1];
    if (!did || did === s.did) throw new Error(`the prep video plays "${r.src}", not a new held copy`);
    s.dubDraft = did;
    if (r.len !== "00:10" || r.job || !r.tab) throw new Error(`the card reads ${r.len}, job "${r.job}", Dubbing tab ${r.tab ? "on" : "off"}`);
    // The same file: the held copy is as long in bytes as the erased video.
    const bytes = async (path) => {
      const res = await fetch(app.origin + path, { signal: AbortSignal.timeout(10000) });
      await res.body?.cancel();
      return Number(res.headers.get("content-length"));
    };
    const [held, erased] = [await bytes(`/api/downloads/${did}/video`), await bytes(`/api/erase/${s.eraseJob}/video`)];
    if (!held || held !== erased) throw new Error(`the held copy is ${held} bytes, the erased video ${erased}`);
    return `${app.tr("Dubbing")} → "${await app.inPage(textOf, "#draftSetup .draft-label > span")}", #doneVideo ${r.src} (a new held copy; `
      + `${held} bytes = /api/erase/${s.eraseJob}/video), ${r.len}, no job started`;
  } },

  { name: "burn in subtitles result card", looks: ["#tabCaptions"], async run(app, ctx) {
    const s = ctx.state;
    // The Burn in subtitles tool on a project that has its video and no .srt yet: the video's own
    // card and the subtitle file block. (Home's Burn in page asks for both files together.)
    s.name = s.name || `e2e-tools2-${ctx.stamp}`;
    const draft = join(ctx.out, `${s.name}-capcard.mp4`);
    copyFileSync(ctx.video, draft);
    await home(app);
    await dubFromHome(app, draft);
    await app.waitFor("the new project's video", 120000, () => !document.querySelector("#draftSetup").hidden && !document.querySelector("#draftStartBtn").disabled);
    s.capDraft = (/\/api\/downloads\/([^/]+)\/video/.exec(await app.js(`document.querySelector("#doneVideo").getAttribute("src") || ""`)) || [])[1];
    await app.click('#leftTabs [data-tab="captions"]');
    await app.waitFor("the tab's video card and subtitle file block", 10000, () =>
      ["#capAlone", "#capVideoCard", "#capSrtZone"].every((q) => document.querySelector(q)?.getClientRects().length > 0));
    // The "What you get" card that stood under them is gone (owner, 2026-11-29).
    const c = await app.inPage(() => ({ card: !!document.querySelector("#capResult"),
      files: document.querySelector("#capFiles").getClientRects().length > 0 }));
    if (c.card || c.files) throw new Error(`the What you get card is ${c.card ? "back" : "away"}, files row ${c.files ? "on show" : "away"}`);
    return "before the files: the video's card and the subtitle file block, no What you get card, no files row";
  } },

  { name: "burn in subtitles project", looks: ["#capFiles", "#timeline", "#videoTabsNormal"], async run(app, ctx) {
    const s = ctx.state;
    if (!ctx.srt) throw new Error("this step needs --srt");
    const video = join(ctx.out, `${s.name || `e2e-tools2-${ctx.stamp}`}-cap.mp4`);
    copyFileSync(ctx.video, video);
    // Home's Burn in subtitles page: the video and the .srt in its two boxes, then Next.
    await home(app);
    await captionsFromHome(app, video, ctx.srt);
    const f = await app.waitFor("the files row", 120000, () => {
      const st = document.querySelector("#capImportStatus");
      if (st.classList.contains("error") && st.textContent.trim()) return { refused: st.textContent.trim() };
      return document.querySelector("#capFiles").getClientRects().length ? { job: document.body.dataset.jobId } : null;
    });
    if (f.refused) throw new Error(`the subtitle file was refused: ${f.refused}`);
    const job = await app.api(`/api/dub/jobs/${f.job}`);
    if (job.kind !== "captions" || job.status !== "done") throw new Error(`job ${f.job} is ${job.kind} ${job.status}`);
    const v = await app.waitFor("the timeline's lanes", 10000, () => {
      const on = (el) => el.getClientRects().length > 0;
      const lanes = [...document.querySelectorAll("#timeline .tl-name")].filter(on).map((n) => n.textContent.trim());
      const legend = document.querySelector("#timeline .tl-legend");
      return lanes.length ? { tabs: [...document.querySelectorAll("#videoTabsNormal .vtab")].filter(on).map((b) => b.textContent.trim()),
                              lanes, legend: legend ? legend.children.length + legend.textContent.trim().length : -1 } : null;
    });
    const want = [app.tr("Audio"), app.tr("Captions")];   // the sound lane is named Audio (ui/src/timeline.mjs namesHtml, timeline.test.mjs)
    if (v.tabs.join() !== app.tr("Original") || v.lanes.join() !== want.join() || v.legend !== 0) {
      throw new Error(`video tabs ${v.tabs.join("/")}, lanes ${v.lanes.join("/")}, legend ${v.legend < 0 ? "missing" : `${v.legend} children+chars`}`);
    }
    return `captions job ${f.job}: video tabs [${v.tabs.join(", ")}], timeline lanes [${v.lanes.join(", ")}], legend empty`;
  } },

  { name: "home", looks: ["#screen-home"], async run(app, ctx) {
    const s = ctx.state;
    try {
      await app.inPage((k, v) => { if (v === null || v === undefined) localStorage.removeItem(k); else localStorage.setItem(k, v); return true; }, CHOICES_KEY, s.choices ?? null);
      const open = await app.inPage(() => document.querySelector(".modal-overlay.open")?.id || "");
      if (open) await app.key("Escape");
      await home(app);
      const gone = [];
      for (const [kind, id] of [["more", s.cancelled], ["more-draft", s.did], ["more-draft", s.dubDraft], ["more-draft", s.capDraft]]) {
        // Tidying is not the feature under test: a card whose menu will not show (a job still busy, a grid not yet redrawn) is left and named.
        if (id) { try { const n = await deleteCard(app, kind, id); if (n) gone.push(`"${n}" (${id})`); } catch (e) { gone.push(`${id} left (${e.message.slice(0, 60)})`); } }
      }
      const dialog = await app.inPage(() => document.querySelector(".modal-overlay.open")?.id || "");
      if (dialog) throw new Error(`#${dialog} is open`);
      return `Home, no dialog open; ${CHOICES_KEY} put back; deleted ${gone.join(", ") || "nothing"}`;
    } finally {
      give();
    }
  } },
];
