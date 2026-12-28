// The "draft" state of the work screen: what shows before a video has been
// dubbed (mockups m1..m4, cut1, user 2026-09-29). openDraft() is the one way
// in -- Home calls it with nothing (New project, empty), or with one file,
// one link, or an already-held video, in which case it goes straight onto
// the timeline (the shortcut the task asked for). Several files still open
// the New project dialog directly (ui/src/newProject.mjs); that path never
// runs through here.
//
// This file also draws the Dubbing tab's "Before dubbing" card once a video
// is imported: the kept part of it, the two languages, Advanced options --
// borrowed from the New project dialog rather than redrawn, so every hint,
// key dialog and remembered default it already has just keeps working -- and
// Start dubbing.
//
// With no video yet the tab shows the shared Import block instead; bringing
// a video in is ui/src/draftImport.mjs, and this file only calls its
// importSource for the shortcut above.
import { buildDubFormData, fetchPersoSpace, saveDownloadParts } from "./dubApi.mjs";
import { errorText, fmtLength, videoCardHtml } from "./format.mjs";
import { getDraft, clearDraft, setRanges, keptSeconds, firstSeconds, isWhole, onDraftChange } from "./draft.mjs";
import { modelInfo } from "./persoModels.mjs";
import { languageName, savedSettings, t } from "./i18n.mjs";
import { isAudio } from "./mediaKind.mjs";
import { gb } from "./modelsUi.mjs";
import { otherLanguageForms } from "./langChips.mjs";
import { refusedProps } from "./dubTrack.mjs";
import { record as recordStep } from "./events.mjs";

function stripExt(name) {
  return String(name || "").replace(/\.[^./\\]+$/, "");
}

/**
 * Wire the draft state of the work screen and the Dubbing tab's "Before
 * dubbing" card.
 *
 * @param {object} deps
 * @param {(id: string) => any} deps.$
 * @param {object} deps.state    state.jobId gates a real job back into view; state.draftProject
 *        is the project a draft opened by Add language joins
 * @param {(name: string) => void} deps.showScreen
 * @param {(opts: object) => void} deps.setTopbar
 * @param {() => void} deps.fitLayout       timeline.fitLayout
 * @param {() => void} deps.sizeVideoPane
 * @param {(name: string) => void} deps.leftTabsShow
 * @param {{ render: () => void, importSource: (s: object) => Promise<void> }} deps.importer
 *        ui/src/draftImport.mjs
 * @param {{ currentLanguages: () => any[], moveOptionsInto: (el: any) => void,
 *           startOnDefaults?: () => Promise<void>, numSpeakers: () => number|undefined,
 *           defaultsReady: () => boolean }} deps.newProject
 * @param {(o: { fd, label, errorEl, retry, retried? }) => Promise<string|false>} deps.submitDubStart
 *        the new job's id, or false when nothing started
 * @param {(fd: FormData, seconds?: number) => Promise<string>} deps.queueDubStart  one more
 *        language's dubbing, joined to the queue without leaving the running screen
 * @param {(id: string, e: Error) => void} [deps.languageNotStarted]  one of those
 *        refused: said on the running screen, which is up by then
 * @param {(fn: () => void) => void} deps.setDubRestart  which "start again" a
 *        finished model download resumes (the models dialog's onStartDubbing)
 * @param {() => string} [deps.getScreen]  the screen that is up: the Erase tab
 *        edits the same draft and keeps its own top bar
 * @param {(d: object) => void} [deps.removeDraft]  the Video card's Remove:
 *        asks, as the Home card's Delete does, and deletes this draft
 * @param {() => number} [deps.firstDownloadBytes]  what a dubbing on the
 *        form's choices downloads first, in bytes; 0 for nothing
 * @param {(ids: string[]) => object[]} [deps.dubbed]  the dubbings an Add language draft's project
 *        already has in those languages (ui/src/languageRow.mjs alreadyDubbed)
 * @returns {{ openDraft: (source?: {file?, link?, downloadId?, name?, duration?}) => Promise<void>,
 *             showDraftScreen: () => void, paint: () => void, paintFoot: () => void, canExport: () => boolean,
 *             saveDraft: (what?: {audio?: string, ratio?: string}) => Promise<string> }}
 */
export function initDraftSetup({ $, state, showScreen, setTopbar, fitLayout, sizeVideoPane,
                                  leftTabsShow, importer, newProject, submitDubStart, queueDubStart,
                                  languageNotStarted = () => {}, setDubRestart,
                                  showDraftTimeline = () => {}, getScreen = () => "done",
                                  removeDraft = () => {}, firstDownloadBytes = () => 0,
                                  askCredits = () => {}, dubbed = () => [], record = recordStep }) {
  // What a Perso API dubbing of the kept part costs, beside Start (owner,
  // 2026-10-22). Perso charges the model's credits a second for the whole
  // seconds spoken: until a script has heard the video that is at most every
  // second kept, and once one has (a draft opened by + Add language) about
  // the seconds it heard in the kept parts, whole seconds as the clock beside
  // it counts them. What the workspace has left is not said here (owner,
  // 2026-10-27): the Recharge credits button beside the price is the way to
  // top up, and it is there whenever Perso API is chosen.
  const number = (n) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
  // Several languages: each is a dubbing of its own, so the credits of each
  // (by the model it gets) are added, and the languages counted before them.
  // Every second kept, also for a draft opened by + Add language: the seconds
  // its script heard came to less than Perso took (about 1.9 said, 2.40 taken
  // for a 10-second video, 2026-11-29), and a price said beside Start is never
  // under what is charged (owner, 2026-11-29).
  function persoCost(d) {
    const costOf = (id) => {
      const { rate } = modelInfo(newProject.persoModel(id));
      return rate == null || !(keptSeconds(d) > 0) ? null
        : Math.round(Math.floor(keptSeconds(d)) * rate * 10) / 10;
    };
    const ids = newProject.selectedTargets();
    const costs = ids.map(costOf);
    if (costs.includes(null)) return "";
    const cost = Math.round(costs.reduce((a, b) => a + b, 0) * 10) / 10;
    if (ids.length > 1) return t("{n} languages · up to {credits} credits", { n: ids.length, credits: number(cost) });
    return cost === 1 ? t("up to {n} credit charged", { n: 1 }) : t("up to {n} credits charged", { n: number(cost) });
  }
  // Free (on your PC) with Perso's speech-to-text or separation, on credits:
  // Perso's price page (perso.ai/pricing, read 2026-11-29): speech-to-text and
  // separation 0.05 a whole second each; until then separation was priced at
  // ten times that (5 said for 10 s, 0.5 taken). Once for every language: the
  // others take over the first's (ui/src/langChips.mjs).
  function stepsCost(d) {
    const s = keptSeconds(d);
    const credits = ($("sttSelect").value === "perso" ? Math.floor(s) * 0.05 : 0)
      + ($("sepSelect").value === "perso" ? Math.floor(s) * 0.05 : 0);
    if (!(credits > 0)) return "";
    const n = Math.ceil(credits * 10 - 1e-9) / 10;
    return n === 1 ? t("up to {n} credit charged", { n: 1 }) : t("up to {n} credits charged", { n: number(n) });
  }

  // The Dubbing tab's three faces: the Import block with no video yet (the
  // importer shows it), this card once there is one, and the Script pane
  // (script engineer's own #dubbingPaneHead/#scriptBox) for a job.
  const LONG_VIDEO_SECONDS = 30 * 60;
  function paintDubbingTab() {
    importer.render();
    const d = getDraft();
    const active = !!d && !state.jobId;
    // A video with the user's own subtitles has no script: one card instead,
    // with the way to dub the same video.
    const own = !!state.jobId && !!state.job && state.job.id === state.jobId && state.job.kind === "captions";
    const script = !!state.jobId && !own;
    $("draftSetup").hidden = !active;
    $("dubbingCaptions").hidden = !own;
    const head = $("dubbingPaneHead");
    if (head) head.hidden = !script;
    const box = $("scriptBox");
    if (box) box.hidden = !script;
    // Home's Dubbing page holds the choices until Next (showDraftScreen): a
    // change made there took them into the hidden editor (checklist P-5, 2026-11-29).
    if (!active || getScreen() === "home") return;
    newProject.moveOptionsInto($("draftOptionsSlot"));
    $("draftPartCard").innerHTML = videoCardHtml({ name: d.name, kept: keptSeconds(d), total: d.duration, media: d.media });
    // Over 30 minutes of kept video: not refused, but said plainly, with the
    // way out (cut into parts). The old New project dialog said it; this card
    // took its place and said nothing (Windows B11, 2026-10-07).
    $("draftLongHint").hidden = !(keptSeconds(d) > LONG_VIDEO_SECONDS);
    paintFoot();
    // Not before the starting choices have settled (ui/src/newProject.mjs defaultsReady).
    $("draftStartBtn").disabled = !d.downloadId || !newProject.defaultsReady();
    $("draftStartBtn").title = d.downloadId ? "" : t("The video is still coming in");
  }
  // The foot: the length, the mode and then, while the local choices still
  // need a download, its size the first time (owner, 2026-10-22, 1-3); a
  // Perso API dubbing's credits (persoCost above) are beside it, in #draftCost. Painted by
  // itself as well whenever the model rows change (ui/src/app.mjs).
  // A free-plan workspace dubs one minute at most, and the foot says so
  // before Start. (Its result comes into the app like any other since
  // 2026-11-07: app/perso_client.py download_dub takes the video the project
  // names.) The workspace's plan is asked once each time Perso API is chosen
  // for a video.
  let planAskedFor = null;
  let freePlan = false;
  // A workspace with no credits at all: Start asks instead of sending what
  // Perso would stop (owner, 2026-11-19). Not known, it is sent as before.
  // shortcut: none at all only; too few is still stopped by Perso, with the same popup then.
  const broke = (space) => !!space && typeof space.credits === "number" && space.credits <= 0;
  let noCredits = false;
  // The answer, for Start to wait on: pressed before it came, a free plan's
  // video would go whole and Perso refuse it.
  let planCheck = Promise.resolve();
  function askPlan(id) {
    if (planAskedFor === id) return;
    planAskedFor = id;
    freePlan = false;
    noCredits = false;
    planCheck = fetchPersoSpace().then((space) => {
      if (planAskedFor !== id) return;
      noCredits = broke(space);
      if (String((space && space.tier) || "").toLowerCase() !== "free") return;
      freePlan = true;
      paintFoot();
    }).catch(() => {});
  }
  // A free-plan workspace dubs one minute at most (Perso's F4008): past that,
  // the first minute of the kept parts is what goes (user, 2026-10-30).
  const FREE_PLAN_SECONDS = 60;
  const cutForPlan = (d, mode = $("dubModeSelect").value) => (freePlan && mode === "perso" && keptSeconds(d) > FREE_PLAN_SECONDS
    ? { ...d, ranges: firstSeconds(d.ranges, FREE_PLAN_SECONDS) } : d);

  function paintFoot() {
    const d = getDraft();
    if (!d || state.jobId) return;
    // Perso does the whole job, so the voice-quality choice is not in force.
    const cloud = $("dubModeSelect").value === "perso";
    if (cloud) askPlan(d.downloadId);
    else planAskedFor = null;
    const quality = cloud ? t("All-in-one dubbing model")
      : $("qualitySelect").value === "high" ? t("High quality mode") : t("Fast mode");
    const first = firstDownloadBytes();
    const sent = cutForPlan(d);
    const cut = sent !== d;
    $("draftFootLabel").textContent = [t("Dubbing {length} · {mode}", { length: fmtLength(keptSeconds(sent)), mode: quality }),
      ...(!cloud && first ? [t("{size} GB the first time", { size: gb(first) })] : []),
      ...(cloud && freePlan && cut ? [t("A free-plan workspace dubs the first minute only.")] : [])].join(" · ");
    // A Perso dubbing's price stands apart beside Start, in amber, so the
    // charge is noticed (owner, 2026-11-18). On this computer too, where a
    // step goes to Perso for credits: none spent unsaid (owner, 2026-11-29).
    const price = cloud ? persoCost(sent) : stepsCost(sent);
    $("draftCost").textContent = price;
    $("draftCost").hidden = !price;
    // What comes out, on the Result card. An audio file has no video to come out as.
    $("draftResultWhat").textContent = cut ? t("The first minute, dubbed, in your Perso workspace")
      : isAudio(d) ? t("Dubbed audio, subtitles and script files") : t("Dubbed video, subtitles and audio files");
    // The way to top up, whenever a Perso dubbing is what is priced.
    const recharge = $("draftRechargeLink");
    recharge.hidden = !cloud;
    const link = savedSettings() && savedSettings().perso_recharge_link;
    if (link) recharge.href = link;
  }
  // The foot names the mode, so it has to follow the two choices that set it:
  // it went on saying "Fast mode" after High quality was picked (2026-09-30).
  // And the Dubbing model, which prices a Perso dubbing.
  for (const id of ["qualitySelect", "dubModeSelect", "persoModelPick", "targetLangSelect"]) $(id).addEventListener("change", paintDubbingTab);

  onDraftChange(() => {
    paintDubbingTab();
    const d = getDraft();
    if (d && !state.jobId && getScreen() !== "erase") {
      setTopbar({ title: stripExt(d.name) || t("New project"), back: true, done: true });
      $("exportBtn").disabled = !canExport();
    }
  });

  // `again`: the video this start was first asked for, when it is being
  // picked up again (models downloaded, signed in). On any other draft by
  // then, that draft was never asked to start and is left alone.
  async function startDraftDubbing(again = null) {
    const d = getDraft();
    if (!d || !d.downloadId || (again && again !== d.downloadId) || !newProject.defaultsReady()) return;
    $("draftStartBtn").disabled = true;
    setDubRestart(() => startDraftDubbing(d.downloadId));
    try {
      // The first language starts as ever; the others follow it below.
      const targets = newProject.selectedTargets();
      // + Add language is for a language its project has no dubbing in yet (checklist D86).
      const have = dubbed(targets);
      if (have.length) {
        throw Object.assign(new Error(t("Already dubbed: {languages}. Pick another language.",
                                        { languages: have.map((j) => languageName(j.language_code, j.language)).join(", ") })), { alreadyDubbed: true });
      }
      // Add language's project, taken before the first start lets it go.
      const projectId = state.draftProject || undefined;
      const opts = {
        downloadId: d.downloadId,
        sourceLang: $("sourceLangSelect").value,
        targetLang: targets[0],
        languages: newProject.currentLanguages(),
        sttEngine: $("sttSelect").value,
        sepEngine: $("sepSelect").value,
        dubMode: $("dubModeSelect").value,
        persoModel: newProject.sentModel(targets[0]),
        qualityMode: $("qualitySelect").value,
        // Auto-detect under Default on the free way (ui/src/newProject.mjs numSpeakers).
        numSpeakers: newProject.numSpeakers(),
        translateEngine: $("translateSelect").value,
        ttsEngine: $("voiceSelect").value,
        project: stripExt(d.name) || undefined,
        // Add language: the project this dubbing joins (ui/src/languageRow.mjs).
        projectId,
        // And the dubbing it was pressed on gives its transcript and separation, so the source
        // is written once (owner, 2026-12-07: it was transcribed again and came out different).
        transcriptFrom: projectId ? state.draftFromJob || projectId : undefined,
      };
      // Asked again here: the workspace may have changed in Settings, or been
      // picked only now, since the foot asked (cross-check, 2026-11-02).
      if (opts.dubMode === "perso") {
        planAskedFor = null;
        askPlan(d.downloadId);
        await planCheck;
        if (noCredits) return askCredits();
      }
      // Perso's speech-to-text is paid with credits: with none, Start asks instead (owner, 2026-11-19).
      if (opts.dubMode !== "perso" && opts.sttEngine === "perso" && broke(await fetchPersoSpace())) return askCredits();
      const sent = cutForPlan(d, opts.dubMode);
      if (sent !== d || !isWhole(d)) {
        if (sent.ranges.length === 1) opts.trim = { start: sent.ranges[0][0], end: sent.ranges[0][1] };
        // Pairs of seconds, as app/api/dub.py parse_ranges reads them.
        else opts.ranges = sent.ranges;
      }
      const fd = buildDubFormData(opts);
      const started = await submitDubStart({
        fd, label: stripExt(d.name) || t("Dubbing"), errorEl: $("draftError"),
        retry: () => startDraftDubbing(d.downloadId),
      });
      // Only the draft that was started: another may be open by now.
      if (started && (getDraft() || {}).downloadId === d.downloadId) clearDraft();
      // The other languages, behind the first (ui/src/langChips.mjs).
      if (started) {
        for (const next of otherLanguageForms({ ...opts, projectId }, targets, started, newProject.sentModel, newProject.choicesFor)) {
          try { await queueDubStart(next.form(), keptSeconds(sent)); } catch (e) { languageNotStarted(next.id, e); }
        }
      }
    } catch (e) {
      // A Start the page itself turned away before asking the app: a step as the app's own refusals are.
      if (e && e.alreadyDubbed) record("dub_not_started", refusedProps(e));
      $("draftError").textContent = errorText(e);
      // Into view, as a start the app refused is (submitDubStart): under the opened options it was below the window (H29).
      $("draftError").scrollIntoView?.({ block: "nearest" });
    } finally {
      $("draftStartBtn").disabled = false;
    }
  }
  $("draftStartBtn").addEventListener("click", () => startDraftDubbing());

  // The Video card's two ways out (owner, 2026-10-22): Replace opens the
  // Import block's own file picker (ui/src/draftImport.mjs takes the file),
  // and Remove deletes the draft once asked, leaving the empty project.
  $("draftReplaceBtn").addEventListener("click", () => $("draftFileInput").click());
  $("draftRemoveBtn").addEventListener("click", () => {
    const d = getDraft();
    if (d) removeDraft(d);
  });

  // What the top bar's Export hands back before a dub: the kept parts as one
  // video, in the canvas of `ratio` when the Ratio button is on one, or their
  // sound alone ({audio: "mp3" | "wav" | "flac" | "m4a"}). Export is lit once there is a video
  // on the timeline. Resolves to the file written.
  const canExport = () => { const d = getDraft(); return !!d && !!d.downloadId; };
  async function saveDraft({ audio = "", ratio = null } = {}) {
    const d = getDraft();
    if (!canExport()) throw new Error(t("There is no video to save."));
    const saved = await saveDownloadParts(d.downloadId, { ranges: isWhole(d) ? null : d.ranges, audio, ratio });
    return saved.path;
  }

  /** The work screen on the draft as it stands: its video, the Before
      dubbing card and its cuts on the timeline. Also the way back from the
      Erase tab, which edits the same draft. */
  function showDraftScreen() {
    showScreen("done");
    setTopbar({ title: stripExt((getDraft() || {}).name) || t("New project"), back: true, done: true });
    $("exportBtn").disabled = !canExport();
    $("doneLayout").hidden = false;
    $("doneFail").hidden = true;
    paintDubbingTab();
    // The timeline draws the draft (or the empty row that asks for one) and
    // its cut tools instead of a finished job's lanes.
    showDraftTimeline();
    fitLayout();
    sizeVideoPane();
  }

  /** The one way in: Home, with nothing (empty New project), one file, one
      link, or an already-held video -- straight onto the timeline, as every
      import is. `tab` is the left tab to open on; `ranges` the parts to keep
      of an already-held video (Add language: the parts that dub kept);
      `choices` the Advanced options to start on instead of the saved ones
      (Add language: the open dubbing's). */
  // `keep`: the choices already set (Home's Dubbing page) go on as they are.
  async function openDraft(source = null, { tab = "dubbing", ranges = null, choices = null, keep = false } = {}) {
    clearDraft();
    // The last draft's refusal is not this one's.
    $("draftError").textContent = "";
    // Nor is its link: the Import blocks kept the last address in their
    // field, so an empty project opened from Home showed it (review, 2026-10-09).
    for (const id of ["dubbingLinkInput", "capLinkInput", "saveLinkInput"]) {
      const f = $(id);
      if (f) f.value = "";
    }
    // And the last draft's Advanced options are not this one's either: the
    // choices start on the saved ones, as the New project window's do.
    // Painted again however they settle: Start waits for them.
    if (keep) paintDubbingTab();
    else newProject.startOnDefaults?.(choices).then(paintDubbingTab, paintDubbingTab);
    showDraftScreen();
    leftTabsShow(tab);
    if (source && (source.file || source.link || source.downloadId)) {
      await importer.importSource(source);
      if (ranges && getDraft()) setRanges(ranges);
    }
  }

  return { openDraft, showDraftScreen, paint: paintDubbingTab, paintFoot, canExport, saveDraft };
}
