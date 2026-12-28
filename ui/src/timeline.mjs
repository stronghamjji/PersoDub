// The timeline under the three panels (the mockup's, mockup 2026-09-29). Two
// states:
//
// A finished job: a ruler, then four lanes -- the video itself (its name, a
// film strip of its frames and the loudness of its sound), the original line,
// the dubbed voice of each line over the slot it has to fit inside, and the
// subtitles -- with the playhead across all of them. A click on a line plays
// it; the playhead, the ruler, an empty stretch of a lane and the video clip
// move the video there; the subtitle blocks are dragged by their ends to keep
// a subtitle up longer or take it down sooner.
//
// A new project before it is dubbed (the draft, ui/src/draft.mjs): the video
// lane alone, one clip per part kept, laid end to end. The cut tools split at
// the playhead, delete a clip or what lies left or right of the playhead, and
// undo and redo; every change goes to the draft as its ranges. Playback plays
// only the kept parts, and the clock counts kept time. The sums are
// ui/src/cutTools.mjs's. Before a video is imported there is one empty row,
// which takes a dropped video file (ui/src/draftImport.mjs).
//
// A finished audio project with a video brought in (getJoin, the join
// player's handle, ui/src/joinPlayer.mjs): a Video lane over the Audio lane,
// each its kept parts laid end to end in joined time, then the lines drawn
// where their sound lands. The draft's cut tools and keys act on the lane
// whose clip was clicked; one undo stack covers both lanes and the audio
// speed beside them, and the pill says which lane is longer. The sums are
// ui/src/joinCuts.mjs's. The playhead, the ruler and a press on a lane read
// joined time, which the join player turns into each file's own.
//
// The Erase tab (showErase): the same strip, the same tools and keys, on the
// erase screen's own video, with one more lane under the video that says what
// is erased and how far along. Before an erase the clips are the draft's, so
// what is cut here is what is erased; once there is an erase job the strip is
// that job's video, one clip, and the cuts are locked.
//
// The pane grips come with it (the "drag handles" below). Only one of the
// four sizes the timeline itself, but all four are one mechanism -- a
// remembered size, clamped to the window as it stands -- and the timeline's
// ceiling is read off what the others leave, so splitting them would put one
// half of an agreement in a file that cannot see the other half.
//
// What is NOT here: the player and its transport (ui/src/donePlayer.mjs), the
// subtitle overlay on the picture, its toolbar and style menu, and
// subtitle_style.json itself (ui/src/subtitleOverlay.mjs) -- the overlay and
// this lane read the same object, and one of them had to own it. This file is
// handed it (getSubStyle), told when to save it (saveSubStyle) and when the
// overlay must be redrawn (updateSubtitleNow).
//
// lineVerdict is imported rather than passed: the table colours its lines by
// the same verdict, and one rule for "too long" or "much shorter" said in two
// places is how the two would come to disagree. numberSpeakers arrives the
// same way, so a line that is Speaker 2 in the table wears Speaker 2's colour
// here.
//
// The elements this file touches: #timeline and everything it draws inside
// itself, the four grips and the panes they size, and -- while a draft is on
// the timeline -- the player's clock (#videoTime), which then counts the kept
// time the way the timeline does. It never reaches the script table or
// `state`.
import { escapeHtml, fmtClockTenths } from "./format.mjs";
import { lucide } from "./icons.mjs";
import { lineVerdict } from "./scriptTable.mjs";
import { numberSpeakers } from "./speakers.mjs";
import { getDraft, setRanges, normalizeRanges, onDraftChange } from "./draft.mjs";
import { t } from "./i18n.mjs";
import { isAudio } from "./mediaKind.mjs";
import { press } from "./events.mjs";
import {
  totalOf, keptToSource, sourceToKept, playableFrom,
  split, removeClip, removeLeft, removeRight, sameRanges, createHistory,
} from "./cutTools.mjs";
import {
  TEMPOS, cloneJoin, joinedLength, applyCut, landing, lineSpan, lengthPill, snapToEnds, toSave,
} from "./joinCuts.mjs";

// Roughly the room one time label needs. Exported because the New project
// dialog's trim bar rules its own ruler by it -- one answer to "how much room
// does a time need", in one place.
export const TL_LABEL_PX = 58;

// A second at zoom 1: the mockup's 77px (the mockup's at its middle zoom).
export const TL_PPS = 77;

// The ruler's time, hours always written as an editor writes them: 00:00:03
// (owner, 2026-11-24).
const two = (n) => String(n).padStart(2, "0");
export function fmtRuler(sec) {
  const t = Math.max(0, Math.round(sec));
  return `${two(Math.floor(t / 3600))}:${two(Math.floor((t % 3600) / 60))}:${two(t % 60)}`;
}

// The scroll that brings a lane fully into a view, or null when it is in it:
// just far enough, down or up.
export function laneScrollTop(lane, view, scrollTop) {
  if (lane.bottom > view.bottom) return scrollTop + (lane.bottom - view.bottom);
  if (lane.top < view.top) return scrollTop - (view.top - lane.top);
  return null;
}

// Where the playhead is, to a tenth: 00:00:25.4 (the strip's big clock).
export function fmtTimecode(sec) {
  const tenths = Math.round(Math.max(0, Number(sec) || 0) * 10);
  return `${fmtRuler(Math.floor(tenths / 10))}.${tenths % 10}`;
}

// How many seconds apart the labels stand at this scale: the first step that
// leaves at least 120px between two -- 2s at zoom 1, and down to fifths of a
// second zoomed all the way in (owner, 2026-11-26: zoomed in, the ruler says
// finer times; 200px between two left it at every 2s with room to spare).
const LABEL_STEPS = [0.2, 0.5, 1, 2, 3, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
export function labelEvery(pps) {
  return LABEL_STEPS.find((s) => s * pps >= 120) || 3600;
}

// A film strip frame, as app/media_preview.py cuts them.
const FRAME_W = 320, FRAME_H = 180;
// How tall the Erase tab draws them. The stylesheet's .tl-lane-film says the same.
// 44: the strip under Erase subtitles is one thin line of whole frames, as HitPaw's is; the scene itself is
// read off the big video above, which goes where the strip is pressed (owner, 2026-11-27; 108 until then).
const FILM_H = 44;
// Erase subtitles' strip: thin until its line is dragged up (owner, 2026-11-27,
// "fixed is awkward"), the film growing with it. 72: the film and 14 either side.
const STRIP_H = 72;
const STRIP_KEY = "persodub.layout.eraseStripHeight";
// However long a video, a clip draws at most this many frames at once.
const MAX_TILES = 400;
// Six speaker colours, then round again (the first two are the mockup's).
const SPEAKER_COLOURS = 6;
// A made voice's right edge, where a drag changes its length instead of its place (static/css/app.css).
const VOICE_EDGE_PX = 6;

/**
 * Wire the timeline, and the grips that size the panes around it, to a page.
 *
 * @param {object} deps
 * @param {(id: string) => any} deps.$  the page's getElementById helper
 * @param {() => any} deps.getVideo  the player, read late: the strip asks it
 *        where it is, seeks it, and plays a line in it
 * @param {() => string} deps.getClock  the clock as the player last painted it
 * @param {() => ({kind: string, id: string, name: string, media?: string}|null)} [deps.getMedia]
 *        the finished job's own video, for the video lane's name, film strip
 *        and waveform (GET /api/media/{kind}/{id}/...). `media` is the job's
 *        own mark: an audio project has no film strip to ask for
 *        (ui/src/mediaKind.mjs)
 * @param {() => object} deps.getSubStyle  the job's subtitle_style.json as the
 *        page holds it -- read late, because the page replaces the whole object
 *        when a job is opened
 * @param {(line: object, idx: number) => {start: number, end: number}} deps.subCueOf
 *        the user's retimed window for a line, else the line's own
 * @param {() => void} deps.saveSubStyle  remember a retimed or re-widened subtitle
 * @param {() => void} deps.updateSubtitleNow  redraw the subtitle on the picture
 * @param {(t: number, el: any) => boolean} deps.isNowLine  is the video inside
 *        this line right now -- the table's highlighted row asks the same
 * @param {(which: string) => Promise} deps.showVideoSource  swap the player to
 *        the dub or the original; the original lane plays the film as it came in
 * @param {(video: any, start: number, end: number) => Promise} deps.playRange
 *        the page's shared "play only this much and stop" helper
 * @param {(video: any) => void} deps.cancelRange  forget a stopping point
 * @param {() => void} deps.paintPlayhead  the page's one reader of the video's time
 * @param {() => void} deps.toggleDonePlay  the space bar's play/pause
 * @param {() => void} deps.markClippedNames  the projects list re-measures its
 *        names when the sidebar grip changes their column's width
 * @param {(url: string) => Promise<object>} [deps.fetchJson]
 *        how the film strip and the waveform are fetched; the tests hand fakes
 * @param {() => any} [deps.getPlayerClock]  the clock under the player, which
 *        a draft makes count kept time too
 * @param {() => any[]} [deps.videos]  every video getVideo can answer with, so
 *        each one plays a draft's kept parts only
 * @param {() => object|null} [deps.getJoin]  the video brought into the open
 *        audio project (ui/src/joinPlayer.mjs getJoin), or null for none
 * @param {() => void} [deps.changeJoinVideo]  ask for another file to replace
 *        the brought-in video
 * @returns the operations the rest of the page calls.
 */
export function initTimelineUi({ $, getVideo, getClock, getMedia = () => null, getSubStyle,
                                 subCueOf, saveSubStyle, updateSubtitleNow, isNowLine,
                                 showVideoSource, playRange, cancelRange, paintPlayhead,
                                 toggleDonePlay, markClippedNames,
                                 getPlayerClock = () => $("videoTime"),
                                 videos = () => [getVideo()],
                                 // A video with the user's own subtitles (kind
                                 // "captions"): no voices, so no voice lanes
                                 // and no voice legend, only the video and captions.
                                 ownSubtitles = () => false,
                                 getJoin = () => null, changeJoinVideo = () => {},
                                 // A voice made from text, on its video: the function that keeps a line
                                 // at a new second (line number, start), or null on any other job.
                                 getMoveLine = () => null,
                                 loadImage = defaultLoadImage, fetchJson = defaultFetchJson }) {
  // There is no floor under the scale: Fit has to show the whole video at
  // once however long it is. A floor of 10px a second kept a 26-minute job
  // from ever fitting (owner, 2026-10-14); past Fit the lines are slivers, but
  // the zoom buttons bring them back.
  // The room left past the end of the strip, so the last clip's edge is not
  // flush with the scrollbar's.
  const TL_TAIL_PX = 80;

  // "job", "draft" or "" (nothing drawn).
  let mode = "";
  // The page asked for the draft state (a new project's screen is up), even
  // before any video was imported: the empty row says what to do.
  let draftWanted = false;
  // What is drawn right now: the lines, the length they were drawn to, the scale
  // (pixels per second) and the room that scale was measured from.
  let timelineLines = [];
  let timelineDuration = 0;
  let timelinePps = 0;
  let timelineRoom = 0;
  // How far the track is scrolled, kept in SECONDS rather than pixels: the strip
  // is rebuilt whenever a line changes, and at a new scale when the window is
  // resized, and the viewer should find the same moment at the left edge either
  // way instead of being thrown back to the start.
  let timelineAt = 0;
  // How far in the viewer has zoomed: 1 is 77px a second, steps of 1.5 up to
  // 8, and down as far as fitting the whole video.
  let timelineZoom = 1;
  const TL_ZOOM_STEP = 1.5, TL_ZOOM_MAX = 8;

  // The draft's clips on the timeline. The draft keeps its ranges joined; this
  // keeps a split a split (ui/src/cutTools.mjs).
  let clips = null;
  let clipsFor = "";        // the draft download these clips belong to
  let history = null;
  let selected = -1;

  // The Erase tab's say over the strip, or null anywhere else (showErase):
  //   strip   "draft" (the draft's clips), {media, duration} (an erase job's
  //           own video, one clip), or null (no video yet: the empty row)
  //   lane    {text, cls, pct} for the Erase lane, or null for none
  //   locked  the cuts cannot change
  let erase = null;
  let stripH = STRIP_H;
  // As the stylesheet tells the strip from a timeline (app.css, "The strip").
  const stripUp = () => document.body.dataset.screen === "erase" && !($("eraseBody") || {}).hidden;
  // 208: the film at its frames' own 180, past which they would only blur.
  const stripLimits = () => [STRIP_H, Math.max(STRIP_H, Math.min(208, Math.round(window.innerHeight * 0.35)))];
  function setStripHeight(h) {
    if (h === stripH) return;
    stripH = h;
    $("timeline").style.setProperty("--erase-h", `${h}px`);
    $("timeline").style.setProperty("--film-h", `${h - STRIP_H + FILM_H}px`);
    if (erase) drawTimelineTrack();   // the frames are as wide as the film is tall
  }
  const jobClip = () => (erase && erase.strip && erase.strip !== "draft" ? erase.strip : null);
  const locked = () => !!erase && !!erase.locked;
  // Erase subtitles before the erase (owner, 2026-11-27, as HitPaw's strip is): the strip is the whole
  // video and the block frames the part to erase, so an end pulled in can be seen pulled back out.
  // shortcut: a draft already cut into several pieces is drawn as before, the pieces end to end.
  const whole = () => {
    const full = mode === "draft" && erase && erase.strip === "draft" && clips && clips.length === 1
      ? (getDraft() || {}).duration : 0;
    return full > 0 ? [[0, Math.max(full, clips[0][1])]] : null;
  };
  const drawn = () => whole() || clips;

  // A video brought into this finished audio project (getJoin): the two
  // lanes as drawn, splits kept as splits, and the speed -- ui/src/joinCuts.mjs's
  // state -- with their one history, the lane whose clip was clicked, that
  // clip, and a count that changes with every new video so its film strip is
  // asked for afresh.
  let jstate = null;
  let jfor = null;          // the handle jstate belongs to
  let jhistory = null;
  let jlane = "";           // "video", "audio", or "" until a clip is clicked
  let jsel = -1;
  let jgen = 0;
  let fitJoinNext = false;
  // The handle, while a finished job's strip is drawing its lanes.
  const joined = () => (mode === "job" && jfor && getJoin() === jfor ? jfor : null);
  // The lanes follow the join player: a new handle (another video, or the
  // project opened again) or ranges changed from elsewhere start afresh; our
  // own change echoing back keeps the splits.
  function syncJoin() {
    const j = getJoin();
    if (!j) { jstate = null; jfor = null; jhistory = null; jlane = ""; jsel = -1; return; }
    const c = { ...j.clips(), tempo: j.tempo() };
    const now = (s) => toSave(s, j.video.duration, j.audio.duration);
    if (j === jfor && jstate.tempo === c.tempo && sameRanges(now(jstate).video, now(c).video)
        && sameRanges(now(jstate).audio, now(c).audio)) return;
    // A video that has just come in, or another in its place, is shown whole:
    // the next draw fits it (drawTimelineTrack, where the room is measured).
    if (j !== jfor) { jgen += 1; fitJoinNext = true; }
    jstate = c;
    jfor = j;
    jhistory = createHistory(jstate, 100, cloneJoin);
    jlane = ""; jsel = -1;
  }

  // ---- The pictures of the video: film strip and waveform ---------------------
  // Fetched once per URL and kept for the session; the strip is drawn in the
  // plain clip colour until they arrive, then drawn again.
  // One that could not be fetched is not kept: the next draw asks again (a
  // stopped job has no sound to draw until it has finished).
  const pictures = new Map();   // url -> "loading" | loaded value
  function picture(url, load) {
    if (!pictures.has(url)) {
      pictures.set(url, "loading");
      load(url).then((v) => { pictures.set(url, v); drawTimelineTrack(); },
                     () => { pictures.delete(url); });
    }
    const v = pictures.get(url);
    return v === "loading" ? null : v;
  }

  function mediaNow() {
    if (mode === "draft") {
      if (jobClip()) return jobClip().media;
      const d = getDraft();
      return d ? { kind: "download", id: d.downloadId, name: d.name, media: d.media } : null;
    }
    return getMedia();
  }

  // The film strips on the track right now, so a scroll can draw the frames
  // that came into view (drawFilms) without drawing the whole track again.
  let films = [];

  // The film strip for [a, b] of the video, drawn `w` pixels wide and `h`
  // tall, standing `x` pixels into the track. Every frame box is a frame's own
  // size, so only the ones within a screen of the part on show are in the
  // page, and a scroll draws the rest as they come.
  // `media.strip` and `full` are the brought-in video's: its strip's own
  // address, and its own length (the strip's length is the sound's).
  function filmHtml(media, a, b, w, h, x, full) {
    // Sound alone has no frames: no strip is drawn, and none is asked for.
    if (isAudio(media)) return "";
    const url = media.strip || `/api/media/${media.kind}/${encodeURIComponent(media.id)}/filmstrip`;
    const strip = picture(url, (u) => loadImage(u).then((img) => ({ n: Math.max(1, Math.round(img.width / FRAME_W)) })));
    if (!strip || !(b > a)) return '<div class="tl-film"></div>';
    const fw = FRAME_W * h / FRAME_H;
    const f = { strip, a, w, x, fw, k0: -1, k1: -1, full };
    const i = films.push(f) - 1;
    const [k0, k1] = filmRange(f);
    return `<div class="tl-film" data-film="${i}" style="--strip:url('${url}');--strip-w:${(strip.n * fw).toFixed(1)}px">${filmTiles(f, k0, k1)}</div>`;
  }

  // The frame boxes of a strip worth drawing: the part on show and a screen
  // either side of it, as box numbers [k0, k1).
  function filmRange(f) {
    const viewL = timelineAt * timelinePps - f.x;
    const k0 = Math.max(0, Math.floor((viewL - timelineRoom) / f.fw));
    const k1 = Math.min(Math.ceil(f.w / f.fw), Math.ceil((viewL + 2 * timelineRoom) / f.fw), k0 + MAX_TILES);
    return [k0, Math.max(k0, k1)];
  }

  function filmTiles(f, k0, k1) {
    // The length the strip's frames are spread over: the whole video.
    const full = f.full || (jobClip() ? jobClip().duration : (getDraft() || {}).duration || totalOf(clips || []));
    f.k0 = k0; f.k1 = k1;
    let tiles = "";
    for (let k = k0; k < k1; k++) {
      const mid = f.a + ((k + 0.5) * f.fw) / timelinePps;
      const idx = Math.min(f.strip.n - 1, Math.max(0, Math.floor((mid / full) * f.strip.n)));
      tiles += `<i style="left:${(k * f.fw).toFixed(1)}px;width:${f.fw.toFixed(1)}px;background-position:-${(idx * f.fw).toFixed(1)}px 0"></i>`;
    }
    return tiles;
  }

  // After a scroll: every strip whose boxes on show have changed gets them again.
  function drawFilms() {
    const track = $("timelineTrack");
    if (!track || !track.querySelectorAll) return;
    for (const el of track.querySelectorAll(".tl-film[data-film]")) {
      const f = films[+el.dataset.film];
      if (!f) continue;
      const [k0, k1] = filmRange(f);
      if (k0 !== f.k0 || k1 !== f.k1) el.innerHTML = filmTiles(f, k0, k1);
    }
    for (const el of track.querySelectorAll("i[data-wave]")) {
      const f = waves[+el.dataset.wave];
      if (!f) continue;
      const [x0, x1] = waveRange(f);
      if (x0 === f.x0 && x1 === f.x1) continue;
      el.style.left = `${x0.toFixed(1)}px`;
      el.style.width = `${(x1 - x0).toFixed(1)}px`;
      el.innerHTML = wavePart(f, x0, x1);
    }
  }
  let filmsQueued = false;
  function scheduleFilms() {
    if (filmsQueued) return;
    filmsQueued = true;
    const run = () => { filmsQueued = false; drawFilms(); };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run); else run();
  }

  // The waves on the track right now, as the film strips above.
  let waves = [];

  // The loudness of the video from `a` seconds on, in a box `w` pixels wide
  // standing `x` pixels into the track. Only the part on show and a screen
  // either side is drawn, as many values as it has pixels: zoomed in the wave
  // shows more of the sound (owner, 2026-11-26), and a long video zoomed all
  // the way in is still a few thousand points.
  // `speed` is a brought-in video's audio speed: that many seconds of the
  // sound to one of the strip.
  function waveHtml(media, a, w, x, speed = 1) {
    const url = `/api/media/${media.kind}/${encodeURIComponent(media.id)}/waveform`;
    const wave = picture(url, fetchJson);
    if (!wave) return "";
    const f = { wave, a, w, x, speed };
    const [x0, x1] = waveRange(f);
    const i = waves.push(f) - 1;
    return `<i data-wave="${i}" style="left:${x0.toFixed(1)}px;width:${(x1 - x0).toFixed(1)}px">${wavePart(f, x0, x1)}</i>`;
  }
  // In whole screens, so a scroll within one draws nothing again.
  function waveRange(f) {
    const room = Math.max(1, timelineRoom);
    const x0 = Math.max(0, (Math.floor((timelineAt * timelinePps - f.x) / room) - 1) * room);
    return [Math.min(x0, f.w), Math.min(f.w, x0 + 3 * room)];
  }
  function wavePart(f, x0, x1) {
    f.x0 = x0; f.x1 = x1;
    return waveSvg(f.wave, f.a + (x0 * f.speed) / timelinePps, f.a + (x1 * f.speed) / timelinePps, x1 - x0);
  }

  // ---- Drawing -----------------------------------------------------------------

  // A styled tooltip, not the browser's slow native one: data-tip drives a
  // pure-CSS tooltip that shows on hover and on keyboard focus alike (see
  // [data-tip] in the stylesheet). It says what the button does; the shortcut
  // keys are listed in Settings (owner, 2026-11-30).
  // aria-label stays -- that is what a screen reader reads.
  const tool = (id, icon, size, label) =>
    `<button class="tl-tool" id="${id}" type="button" data-tip="${label}" aria-label="${label}">${lucide(icon, size)}</button>`;

  const cutToolsHtml = () =>
    `<span class="tl-tools">${tool("tlUndo", "undo-2", 15, t("Undo"))}${tool("tlRedo", "redo-2", 15, t("Redo"))}<span class="tl-sep"></span>`
    + `${tool("tlSplit", "gap-horizontal", 13.8, t("Split at playhead"))}${tool("tlDelLeft", "split-left", 13.8, t("Delete left of playhead"))}`
    + `${tool("tlDelRight", "split-right", 13.8, t("Delete right of playhead"))}${tool("tlDelete", "trash", 16.2, t("Delete selected"))}</span>`;

  // The audio speed in the owner's fixed steps: a small button beside the
  // Audio lane's name that says the speed, and the menu of the steps it
  // opens (owner, 2026-11-14: out of the head, which was crowded). Every step
  // carries the tick; the stylesheet shows the one that is checked.
  const speedFace = () => `${jstate.tempo}×${lucide("chevron-down", 12)}`;
  const speedLabel = () => `${t("Audio speed")} ${jstate.tempo}×`;
  function speedHtml() {
    return `<span class="tl-spd"><button class="tl-spd-btn" id="tlSpeed" type="button" aria-haspopup="menu" aria-expanded="false"`
      + ` aria-label="${speedLabel()}">${speedFace()}</button>`
      + `<span class="tl-spd-menu" id="tlSpeedMenu" role="menu" aria-label="${t("Audio speed")}" hidden>`
      + TEMPOS.map((x, i) => `<button type="button" id="tlSpeed${i}" data-tempo="${x}" role="menuitemradio"`
        + ` aria-checked="${x === jstate.tempo}">${x}×${lucide("check", 11)}</button>`).join("") + "</span></span>";
  }

  // Which lane is longer, on its tip what that means (ui/src/joinCuts.mjs).
  const pillNow = () => lengthPill(jstate, jfor.audio.duration);
  const pillInner = (p) => (p.kind === "ok" ? lucide("check", 11) : "") + escapeHtml(p.text);
  function pillHtml() {
    const p = pillNow();
    return `<span class="tl-pill ${p.kind}" id="tlJoinPill"${p.tip ? ` data-tip="${escapeHtml(p.tip)}"` : ""}>${pillInner(p)}</span>`;
  }

  function headHtml() {
    const left = mode === "draft" ? cutToolsHtml()
      : joined() ? cutToolsHtml() + pillHtml()
      : ownSubtitles() ? '<span class="tl-legend"></span>' : `<span class="tl-legend">
        <span><i class="tl-sw-voice"></i>${t("Voice length")}</span>
        <span><i class="tl-sw-slot"></i>${t("Time available")}</span>
        <span><i class="tl-sw-over"></i>${t("Over time")}</span>
        <span><i class="tl-sw-short"></i>${t("Much shorter")}</span>
      </span>`;
    return `
    <div class="tl-head">
      <span class="tl-clock" id="timelineClock">${fmtTimecode(clockAt(getVideo().currentTime || 0))}</span>
      ${left}
      <span class="tl-zoom">
        <button class="tl-zbtn" id="tlZoomFit" type="button" data-tip="${t("Fit the whole video")}" aria-label="${t("Fit the whole video")}">${lucide("scan-eye", 16.8)}</button>
        <button class="tl-zbtn" id="tlZoomOut" type="button" data-tip="${t("Zoom out")}" aria-label="${t("Zoom out")}">${lucide("zoom-out", 16.8)}</button>
        <input class="tl-zslider" id="tlZoomLevel" data-press="timeline_zoom" type="range" step="0.01" aria-label="${t("Zoom")}">
        <button class="tl-zbtn" id="tlZoomIn" type="button" data-tip="${t("Zoom in")}" aria-label="${t("Zoom in")}">${lucide("zoom-in", 16.8)}</button>
      </span>
      <button class="tl-fold" id="timelineFold" type="button" aria-label="${t("Fold the timeline")}">
        ${lucide("chevron-down", 14)}
      </button>
    </div>`;
  }

  function namesHtml() {
    // The lane's word is put in the language here, where it is drawn: one
    // call below is pinned by its source (indexHtml.test.mjs).
    const name = (cls, icon, size, text, lead = "") => `<div class="tl-name ${cls}">${lead || lucide(icon, size)}<span>${t(text)}</span></div>`;
    if (mode === "draft") {
      if (!clips) return "";
      // An erase works on the picture, so its clips are the video's frames
      // (owner, 2026-11-26); before a dub they are its sound (2026-11-24).
      return (erase ? name("tl-name-video tl-name-film", "film", 12, "Video") : name("tl-name-video", "volume-2", 11, "Audio"))
        + (erase && erase.lane ? name("tl-name-erase", "eraser", 12, "Erase") : "");
    }
    const on = getSubStyle().enabled;
    const eye = `<button class="tl-eye${on ? " on" : ""}" id="tlSubEye" type="button"
            title="${t("Captions on or off")}" aria-label="${t("Captions on or off")}">${lucide(on ? "eye" : "eye-off", 12)}</button>`;
    const speakers = Math.max(1, numberSpeakers(timelineLines).size);
    // With a video brought in, the picture's lane comes first, with the way
    // to swap the video at its right end, and the sound's has its speed there.
    const sound = joined()
      ? `<div class="tl-name tl-name-join">${lucide("square-play", 12.3)}<span>${t("Video")}</span>`
        + `<button class="tl-swap" id="tlJoinSwap" type="button">${t("Change the video")}</button></div>`
        + `<div class="tl-name tl-name-video">${lucide("volume-2", 11)}<span>${t("Audio")}</span>${speedHtml()}</div>`
      : name("tl-name-wave", "volume-2", 11, "Audio");
    const lanes = sound + (ownSubtitles() ? ""
      : Array.from({ length: speakers }, (_, i) => `<div class="tl-name tl-name-spk tl-s${(i % SPEAKER_COLOURS) + 1}">`
        + `<b class="tl-spk">${i + 1}</b><span>${t("Speaker {n}", { n: i + 1 })}</span></div>`).join(""));
    return lanes
      + name(`tl-name-caps${on ? "" : " off"}`, "", 0, "Captions", eye);
  }

  // The whole strip: the toolbar, the lane names and the (still empty) track.
  function renderShell() {
    syncJoin();
    const box = $("timeline");
    box.classList.toggle("tl-draftmode", mode === "draft");
    // One more lane needs a taller pane: the stylesheet's own height follows
    // the class, a remembered one is put back with the lane added or taken off.
    if (box.classList.contains("tl-joined") !== !!joined()) {
      box.classList.toggle("tl-joined", !!joined());
      fitTimelineHeight();
    }
    box.innerHTML = headHtml() + `
    <div class="tl-body">
      <div class="tl-names"><div class="tl-corner"></div>${namesHtml()}</div>
      <div class="tl-track" id="timelineTrack"></div>
    </div>`;
    // The head is built fresh here, so the fold button it carries has to be told
    // again which way it is pointing.
    paintTimelineFold();
    drawTimelineTrack();
  }

  // Draws a finished job's strip. Empty lines (or no length yet) leave it blank,
  // which CSS collapses to nothing -- unless a new project's draft is up, which
  // then has the timeline to itself.
  function renderTimeline(lines, duration) {
    timelineLines = lines || [];
    timelineDuration = duration > 0 ? duration : 0;
    // The Erase tab has the strip. The lines are kept for when it gives it back.
    if (erase) return;
    if (timelineLines.length && timelineDuration) {
      mode = "job";
      $("timeline").classList.toggle("tl-moves", !!getMoveLine());
      renderShell();
      return;
    }
    timelineAt = 0;   // the next job starts at its own beginning
    draftWanted = false;
    if (getDraft()) { renderDraft(); return; }
    mode = "";
    $("timeline").classList.remove("tl-draftmode");
    $("timeline").innerHTML = "";
  }

  // A new project's screen: the draft on the timeline, or the empty row that
  // asks for it.
  function showDraft() {
    draftWanted = true;
    timelineLines = [];
    renderDraft();
  }

  function renderDraft() {
    // The Erase tab with no video yet draws what an empty draft draws: the
    // tools, the ruler and the row that asks for a video.
    mode = "draft";
    syncClips();
    renderShell();
    // The clocks count kept time from the first moment, not from the next
    // time the video moves.
    const v = getVideo();
    paintTimeline(v.currentTime || 0, 0, getClock());
  }

  /**
   * The Erase tab takes the strip (info, see `erase` above) or gives it back
   * (null) to whatever it was showing: a finished job, the draft, or nothing.
   * Called on every repaint of that tab, so the same answer twice draws
   * nothing, and an erase counting up redraws the track alone.
   */
  function showErase(info) {
    const before = erase;
    erase = info;
    if (!info) {
      if (!before) return;
      if (timelineLines.length && timelineDuration) { mode = "job"; renderShell(); }
      else if (getDraft() || draftWanted) renderDraft();
      else renderTimeline([], 0);
      return;
    }
    if (JSON.stringify(before) === JSON.stringify(info)) return;
    if (before && mode === "draft" && before.locked === info.locked && !before.lane === !info.lane
        && JSON.stringify(before.strip) === JSON.stringify(info.strip)) {
      drawTimelineTrack();
      return;
    }
    renderDraft();
  }

  // The clips follow the draft: a new video (or ranges changed from elsewhere)
  // starts a fresh list and a fresh history; the draft echoing back our own
  // change keeps the list as it is, splits and all. An erase job's video is
  // one clip of its own, with nothing to undo.
  function syncClips() {
    const own = jobClip();
    if (own) {
      const key = `${own.media.kind}:${own.media.id}`;
      if (clips && clipsFor === key && clips[0][1] === own.duration) return;
      clips = own.duration > 0 ? [[0, own.duration]] : null;
      clipsFor = key; history = null; selected = -1;
      return;
    }
    const d = getDraft();
    // The Erase tab asking for a video has none, whatever draft was left behind.
    if (!d || !d.onTimeline || (erase && !erase.strip)) { clips = null; clipsFor = ""; history = null; selected = -1; return; }
    if (clips && clipsFor === d.downloadId
        && sameRanges(normalizeRanges(clips, d.duration), d.ranges)) return;
    // Another video is another project: its own beginning, the usual scale.
    if (clipsFor !== d.downloadId) resetView();
    clips = d.ranges.map(([a, b]) => [a, b]);
    clipsFor = d.downloadId;
    history = createHistory(clips);
    selected = -1;
    // A video that has just come onto the strip is shown whole: the next
    // draw fits it (drawTimelineTrack, which is where the room is measured).
    fitDraftNext = true;
  }
  let fitDraftNext = false;

  // ---- Folded away to its heading row -----------------------------------------
  // Folded, the head stays -- so the clock still says where the video is.
  const TIMELINE_OPEN_KEY = "persodub.layout.timelineOpen";
  let timelineOpen = true;
  try { timelineOpen = localStorage.getItem(TIMELINE_OPEN_KEY) !== "0"; } catch { /* private window */ }

  function paintTimelineFold() {
    const box = $("timeline");
    box.classList.toggle("folded", !timelineOpen);
    const btn = $("timelineFold");
    if (btn) {
      btn.setAttribute("aria-expanded", String(timelineOpen));
      const what = timelineOpen ? t("Fold the timeline away") : t("Show the timeline");
      btn.setAttribute("aria-label", what);
      btn.title = what;
    }
    // The remembered height is left alone: the drag handle writes it as an inline
    // style, the folded rule overrides it while it applies, and unfolding hands
    // the strip back the height it had.
  }

  function setTimelineOpen(open) {
    timelineOpen = open;
    try { localStorage.setItem(TIMELINE_OPEN_KEY, open ? "1" : "0"); } catch { /* private window */ }
    paintTimelineFold();
    // The scale is measured off the track's width, and a folded track has none.
    if (open) drawTimelineTrack();
  }

  // One line's block in a lane: a button, so the keyboard reaches the lines too.
  // Its start and end are the LINE's -- clicking the part of a voice that pokes
  // past its slot still plays the line it belongs to. Only the Translated block
  // is a tab stop: three per line would bury the rest of the screen behind
  // hundreds of presses of the Tab key. `inner` is markup, built and escaped by
  // the caller; the title is text and is escaped here. `span` is where it is
  // drawn when that is not its own time: [from, to] on a brought-in video's
  // strip (ui/src/joinCuts.mjs lineSpan); data-start and data-end stay its own.
  function timelineBlock(l, cls, text, inner, stop = false, span = [l.start, l.end]) {
    const left = span[0] * timelinePps;
    const width = Math.max(3, (span[1] - span[0]) * timelinePps);
    return `<button type="button" class="tl-blk ${cls}"${stop ? "" : ' tabindex="-1"'}
    data-start="${l.start}" data-end="${l.end}" data-press="timeline_line"
    style="left:${left.toFixed(1)}px;width:${width.toFixed(1)}px"
    title="${escapeHtml(text || t("Line {n}", { n: l.line }))}">${inner}</button>`;
  }

  // How long the strip is in its own time: the kept clips of a draft, the
  // longer lane with a video brought in, the video otherwise.
  function stripLen() {
    if (mode === "draft") return totalOf(drawn() || []);
    return joined() ? joinedLength(jstate) : timelineDuration;
  }
  // The scale for the room there is: 77px a second times the zoom. Fit is the
  // zoom that shows the whole length at once, the tail past the end included,
  // so there is nothing left to scroll.
  function fitZoom() {
    const len = stripLen();
    const room = Math.max(1, timelineRoom - (erase ? 0 : TL_TAIL_PX));
    return len > 0 ? Math.min(TL_ZOOM_MAX, room / len / TL_PPS) : 1;
  }
  // Fit starts the strip at 00:00. Zooming around the playhead as the other
  // zoom buttons do left it scrolled, and the first seconds cut off.
  function fitTimeline() {
    timelineZoom = fitZoom();
    timelineAt = 0;
    drawTimelineTrack();
  }
  // As far out as fitting the whole video, and for a short one that already
  // fits at zoom 1, out to half of it still.
  const minZoom = () => Math.min(0.5, fitZoom());

  // The ruler: a label every few seconds and ten small ticks between two.
  function rulerHtml(width) {
    const every = labelEvery(timelinePps);
    let labels = "";
    // Counted, not added up: fifths of a second summed drift off the tenth.
    // Under a second apart the labels are written to the tenth, all of them.
    for (let i = 0, s = 0; s * timelinePps <= width - TL_LABEL_PX / 2; s = ++i * every) {
      labels += `<span style="left:${(s * timelinePps).toFixed(1)}px">${every < 1 ? fmtTimecode(s) : fmtRuler(s)}</span>`;
    }
    return `<div class="tl-ruler" style="--tl-step:${(every * timelinePps / 10).toFixed(2)}px">${labels}</div>`;
  }

  // Everything right of the lane names. Split out because the scale depends on
  // how wide the track is, which can only be measured once it is on screen --
  // and has to be measured again whenever that width changes.
  function drawTimelineTrack() {
    const track = $("timelineTrack");
    if (!track || !mode) return;
    if (mode === "job") syncJoin();
    timelineRoom = track.clientWidth;
    if (fitDraftNext && mode === "draft" && clips && timelineRoom > 0) {
      fitDraftNext = false;
      timelineZoom = fitZoom();
      timelineAt = 0;
    }
    if (fitJoinNext && joined() && timelineRoom > 0) {
      fitJoinNext = false;
      timelineZoom = fitZoom();
      timelineAt = 0;
    }
    // Erase subtitles has no zoom to press: its strip is always the whole length, edge to edge.
    if (erase) { timelineZoom = fitZoom(); timelineAt = 0; }
    timelineZoom = Math.min(TL_ZOOM_MAX, Math.max(minZoom(), timelineZoom));
    timelinePps = TL_PPS * timelineZoom;
    films = [];
    waves = [];
    const lanes = mode === "draft" ? draftLanesHtml() : jobLanesHtml();
    const len = stripLen();
    // At least the room, so the ruler runs the whole way across; a bit past the
    // end, so the last clip's edge is not flush with the scrollbar's.
    const width = Math.max(timelineRoom, len * timelinePps + (len && !erase ? TL_TAIL_PX : 0));
    track.innerHTML = `<div class="tl-inner" style="width:${width.toFixed(0)}px">
    ${rulerHtml(width)}
    ${lanes}
    ${len || mode === "job" ? '<div class="tl-playhead" id="timelinePlayhead"><i></i></div>' : ""}
  </div>`;
    track.scrollLeft = timelineAt * timelinePps;
    // A brand new strip knows nothing about where the video is, and a paused
    // video sends no event to tell it. Put the moment back on it straight away.
    paintTimelineAt(getVideo().currentTime || 0);
    paintTimelineZoom();
  }

  function jobLanesHtml() {
    const media = getMedia();
    // Stacked as an editor stacks tracks (owner, 2026-11-24): the waveform of
    // the sound the player is on, then a lane per speaker with the translated
    // words of their lines (a line no speaker was found for is Speaker 1's),
    // then the captions. No picture, and nothing of the original's words.
    // With a video brought in, the sound is its kept parts under the picture's,
    // and every line is drawn where its sound lands on the strip, and not at
    // all where its sound was cut away.
    const jn = joined();
    const where = (a, b) => (jn ? lineSpan(jstate, a, b) : [a, b]);
    const wave = jn ? joinLanesHtml(media)
      : `<div class="tl-lane tl-lane-wave"><div class="tl-wave" style="width:${(timelineDuration * timelinePps).toFixed(1)}px">${media ? waveHtml(media, 0, timelineDuration * timelinePps, 0) : ""}</div></div>`;
    const speakers = numberSpeakers(timelineLines);
    const lanes = Array.from({ length: Math.max(1, speakers.size) }, () => "");
    for (const l of timelineLines) {
      const span = where(l.start, l.end);
      if (!span) continue;
      const who = speakers.get(l.speaker) || 1;
      const spk = ` tl-s${((who - 1) % SPEAKER_COLOURS) + 1}`;
      let voices = "";
      // The words alone: the line's number lives in the script table, not here (user, 2026-09-30).
      const label = escapeHtml(l.text || "");
      if (l.audio_sec == null) {
        // No voice on disk yet: the slot alone, dashed, is the whole truth.
        voices += timelineBlock(l, `tl-voice tl-novoice${spk}`, l.text, label, true, span);
      } else {
        // The table's verdict, in its colours: red past the slot, orange much
        // shorter than it, green between. The strip is not handed the cut
        // list, so a line the assembly cut is red here by its own numbers --
        // as nearly every one is: only what still runs over sped up is cut.
        const { kind, by } = lineVerdict(l);
        const over = kind === "over" ? by : 0;
        const slot = Math.max(l.end - l.start, 0.001);
        const fill = over ? 100 : Math.min(100, (l.audio_sec / slot) * 100);
        voices += timelineBlock(l, `tl-voice${over ? " tl-over" : kind === "short" ? " tl-short" : ""}${spk}`, l.text,
          `${label}<i class="tl-vlen" style="width:${fill.toFixed(1)}%"></i>`, true, span);
        // A long voice: past its slot, a red tint over whatever follows, so the
        // next line's block still reads while the red says how far this runs.
        if (over) {
          const tip = t("Line {n} runs {secs}s past its time", { n: l.line, secs: over.toFixed(1) });
          voices += `<span class="tl-spill" style="left:${(span[1] * timelinePps).toFixed(1)}px;`
            + `width:${((jn ? over / jstate.tempo : over) * timelinePps).toFixed(1)}px" title="${escapeHtml(tip)}"></span>`;
        }
      }
      lanes[who - 1] += voices;
    }

    // The subtitle lane: when each line's words are on screen. The user drags
    // a block's ends to keep a subtitle up longer or take it down sooner; the
    // voices above never move.
    let caps = "";
    // With a video brought in the blocks have no ends to pull: a pull is in
    // the sound's own seconds, and the strip there is the joined video's.
    const hdl = (side, end) => (jn ? "" : `<span class="tl-hdl ${side}" data-press="timeline_subtitle_${end}"></span>`);
    timelineLines.forEach((l, idx) => {
      const c = subCueOf(l, idx);
      const span = where(c.start, c.end);
      if (!span) return;
      const words = escapeHtml(l.text || "");
      const exdot = getSubStyle().widths[String(idx + 1)] != null
        ? `<span class="tl-exdot" title="${t("Back to the all-lines width")}">✱</span>` : "";
      caps += `<div class="tl-cap" data-idx="${idx}" data-press="timeline_subtitle"
      style="left:${(span[0] * timelinePps).toFixed(1)}px;width:${Math.max(8, (span[1] - span[0]) * timelinePps).toFixed(1)}px"
      title="${words}">${hdl("l", "start")}<span
      class="tl-cap-txt">${words}</span>${hdl("r", "end")}${exdot}</div>`;
    });
    // A job made from the person's own subtitles has no voices.
    const voiceLanes = ownSubtitles() ? ""
      : lanes.map((html, i) => `<div class="tl-lane tl-lane-spk tl-s${(i % SPEAKER_COLOURS) + 1}">${html}</div>`).join("");
    return `<div class="tl-lanes">${wave}${voiceLanes}
    <div class="tl-lane tl-lane-caps${getSubStyle().enabled ? "" : " off"}${ownSubtitles() ? " movable" : ""}">${caps}</div></div>`;
  }

  // A brought-in video's two lanes: the picture's kept parts as film strips,
  // then the sound's as their waveform, as a draft's clips are, both laid
  // end to end in joined time; the clicked clip ringed.
  function joinLanesHtml(media) {
    const id = encodeURIComponent(media ? media.id : "");
    const film = { kind: "join", id, strip: `/api/media/join/${id}/filmstrip?v=${jgen}` };
    const lane = (which, speed, inner) => {
      const parts = jstate[which];
      let x = 0;
      let html = "";
      parts.forEach(([a, b], i) => {
        const w = ((b - a) / speed) * timelinePps;
        html += `<div class="tl-vclip tl-cut tl-jclip${which === jlane && i === jsel ? " sel" : ""}" data-lane="${which}" data-i="${i}"
      style="left:${x.toFixed(1)}px;width:${Math.max(1, w - 2).toFixed(1)}px">${inner(a, b, w, x)}</div>`;
        x += w;
        if (i < parts.length - 1) html += `<div class="tl-seam" style="left:${(x - 2).toFixed(1)}px;width:2px"></div>`;
      });
      return html;
    };
    const picture = lane("video", 1, (a, b, w, x) => filmHtml(film, a, b, w, 55, x, jfor.video.duration));
    const sound = lane("audio", jstate.tempo, (a, b, w, x) => `<div class="tl-wave">${media ? waveHtml(media, a, w, x, jstate.tempo) : ""}</div>`);
    return `<div class="tl-lane tl-lane-join">${picture}</div><div class="tl-lane tl-lane-video">${sound}</div>`;
  }

  function draftLanesHtml() {
    if (!clips) {
      // A drop here starts a dubbing, which takes audio too; on the Erase tab
      // it is that tool's video.
      const words = erase ? t("Drop videos here") : t("Drop videos or audio here");
      return `<div class="tl-empty" id="tlDrop">${lucide("film", 15)}<span>${words}</span></div>`;
    }
    const media = mediaNow();
    let x = 0;
    let html = "";
    const pieces = drawn();
    // The part to erase, where the strip is the whole video: before the erase, and of an erase's own video.
    const span = whole() ? clips[0] : erase && erase.lane && erase.lane.span;
    pieces.forEach(([a, b], i) => {
      const w = (b - a) * timelinePps;
      html += `<div class="tl-vclip tl-cut${i === selected ? " sel" : ""}" data-i="${i}"
      style="left:${x.toFixed(1)}px;width:${Math.max(1, w - 2).toFixed(1)}px">${erase ? (media ? filmHtml(media, a, b, w, stripH - STRIP_H + FILM_H, x) : "")
        : `<div class="tl-wave">${media ? waveHtml(media, a, w, x) : ""}</div>`}</div>`;
      x += w;
      // Where this piece meets the next: the 2px gap above is otherwise too
      // faint to read as a cut (two near-identical video frames either side
      // of it), so a thin accent line marks the seam. Not after the last piece.
      if (i < pieces.length - 1) html += `<div class="tl-seam" style="left:${(x - 2).toFixed(1)}px;width:2px"></div>`;
    });
    return `<div class="tl-lanes"><div class="tl-lane tl-lane-video${erase ? " tl-lane-film" : ""}">${html}</div>${eraseLaneHtml(...(span ? [(span[1] - span[0]) * timelinePps, span[0] * timelinePps] : [x]))}</div>`;
  }

  // The Erase lane: one block the length of everything kept, which is exactly
  // what the erase works on, and how far along it is. Before the erase its
  // ends are handles (the drag is below, with the subtitle lane's).
  function eraseLaneHtml(width, left = 0) {
    const lane = erase && erase.lane;
    if (!lane) return "";
    const ends = !locked() && erase.strip === "draft";
    return `<div class="tl-lane tl-lane-erase"><div class="et-seg${lane.cls ? ` ${lane.cls}` : ""}"
      style="left:${left.toFixed(1)}px;width:${Math.max(1, width - 2).toFixed(1)}px;--pct:${lane.pct || 0}%">${ends ? '<i class="et-hdl l"></i>' : ""}${escapeHtml(lane.text)}${ends ? '<i class="et-hdl r"></i>' : ""}</div></div>`;
  }

  function paintTimelineZoom() {
    const slider = $("tlZoomLevel");
    if (!slider) return;
    const lo = minZoom();
    slider.min = String(Math.log(lo));
    slider.max = String(Math.log(TL_ZOOM_MAX));
    slider.value = String(Math.log(timelineZoom));
    const said = "×" + (Math.round(timelineZoom * 10) / 10 + "").replace(/\.0$/, "");
    slider.setAttribute("aria-valuetext", said);
    slider.title = t("Zoom {level}", { level: said });
    $("tlZoomOut").disabled = timelineZoom <= lo + 1e-9;
    $("tlZoomIn").disabled = timelineZoom >= TL_ZOOM_MAX;
  }

  // Zooms around the playhead, the way an editor's timeline does: the moment
  // under the playhead stays put on screen, and the strip stretches or shrinks
  // around it. Off-screen playhead: the middle of the view holds instead.
  // Around the playhead, or around x (px into the view) when the pointer says where.
  function setTimelineZoom(zoom, x = null) {
    zoom = Math.min(TL_ZOOM_MAX, Math.max(minZoom(), zoom));
    if (Math.abs(zoom - timelineZoom) < 1e-9) return;
    const track = $("timelineTrack");
    let t = joined() ? joined().time() : timeOnStrip(getVideo().currentTime || 0);
    let frac = 0.5;
    if (track && track.clientWidth) {
      const f = x == null ? (t * timelinePps - track.scrollLeft) / track.clientWidth : x / track.clientWidth;
      if (f >= 0 && f <= 1) frac = f;
      if (x != null) t = (track.scrollLeft + frac * track.clientWidth) / timelinePps;
    }
    timelineZoom = zoom;
    drawTimelineTrack();
    if (track && track.clientWidth) {
      track.scrollLeft = Math.max(0, t * timelinePps - frac * track.clientWidth);
      timelineAt = track.scrollLeft / timelinePps;
    }
  }

  // The video's time as the strip draws it: itself on a finished job, the kept
  // time (the clips laid end to end) on a draft, and with a video brought in,
  // where that moment of the sound lands in joined time.
  function timeOnStrip(t) {
    if (joined()) return sourceToKept(jstate.audio, t) / jstate.tempo;
    return mode === "draft" && clips ? sourceToKept(drawn(), t) : t;
  }

  // Everything on the strip that stands for one moment: the playhead, the bars
  // of the line that moment is inside, and (on a draft) which tools apply.
  function paintTimelineAt(t) {
    if (mode === "draft") paintTools(t);
    // With a video brought in the playhead is the joined time, which the join
    // player keeps (the sound's own time stands still in the picture's tail).
    const jn = joined();
    if (jn) paintJoinTools(jn.time());
    const head = $("timelinePlayhead");
    if (!head) return;
    const x = (jn ? jn.time() : timeOnStrip(t)) * timelinePps;
    head.style.left = `${x.toFixed(1)}px`;
    if (mode === "job") {
      for (const blk of $("timeline").querySelectorAll(".tl-voice")) {
        const now = isNowLine(t, blk);
        blk.classList.toggle("tl-now", now);
        if (now) followLane(blk.parentElement);
      }
    }
    followPlayhead(x);
  }

  function paintTools(secs) {
    const lock = locked();
    // A tool that cannot be used says why on its tip, in place of its name.
    const set = (id, name, off, why) => {
      const b = $(id);
      if (!b) return;
      b.disabled = lock || off;
      b.dataset.tip = off && !lock && clips ? why : name;
    };
    const c = clips || [];
    const noPlayhead = t("Move the playhead into the video");
    set("tlUndo", t("Undo"), !history || !history.canUndo(), t("Nothing to undo"));
    set("tlRedo", t("Redo"), !history || !history.canRedo(), t("Nothing to redo"));
    set("tlSplit", t("Split at playhead"), !clips || !split(c, secs), noPlayhead);
    set("tlDelLeft", t("Delete left of playhead"), !clips || !removeLeft(c, secs), noPlayhead);
    set("tlDelRight", t("Delete right of playhead"), !clips || !removeRight(c, secs), noPlayhead);
    set("tlDelete", t("Delete selected"), !clips || selected < 0 || !removeClip(c, selected),
        selected < 0 ? t("Select a part first") : t("The last part stays"));
  }

  // The same tools on a brought-in video's lanes: off, saying so, until a
  // lane's clip is clicked; undo and redo need no lane, as one history holds
  // both lanes and the speed.
  function paintJoinTools(j) {
    const set = (id, name, off, why) => {
      const b = $(id);
      if (!b) return;
      b.disabled = off;
      b.dataset.tip = off ? why : name;
    };
    const why = jlane ? t("Move the playhead into the video") : t("Click the video or the audio lane first");
    const can = (op) => !!jlane && !!applyCut(jstate, jlane, op, j);
    set("tlUndo", t("Undo"), !jhistory.canUndo(), t("Nothing to undo"));
    set("tlRedo", t("Redo"), !jhistory.canRedo(), t("Nothing to redo"));
    set("tlSplit", t("Split at playhead"), !can("split"), why);
    set("tlDelLeft", t("Delete left of playhead"), !can("left"), why);
    set("tlDelRight", t("Delete right of playhead"), !can("right"), why);
    set("tlDelete", t("Delete selected"), !jlane || jsel < 0 || !applyCut(jstate, jlane, "remove", jsel),
        !jlane ? why : jsel < 0 ? t("Select a part first") : t("The last part stays"));
  }

  // What follows the lanes outside the track: the head's pill, and the speed
  // on its button and ticked in its menu. The names are only drawn with the
  // whole strip, so an undo or a redo of a speed reaches the button here.
  function paintJoinHead() {
    const p = pillNow();
    const pill = $("tlJoinPill");
    if (pill) {
      pill.className = `tl-pill ${p.kind}`;
      pill.innerHTML = pillInner(p);
      if (p.tip) pill.dataset.tip = p.tip; else delete pill.dataset.tip;
    }
    const btn = $("tlSpeed");
    if (btn) {
      btn.innerHTML = speedFace();
      btn.setAttribute("aria-label", speedLabel());
    }
    TEMPOS.forEach((x, i) => {
      const b = $(`tlSpeed${i}`);
      if (b) b.setAttribute("aria-checked", String(x === jstate.tempo));
    });
  }

  // The speed menu, opened or shut. Open is what its button says
  // (aria-expanded) and nothing else remembers it: the strip drawn again
  // writes the button and the menu afresh, shut, so it can neither stay open
  // over new lanes nor be thought open when it is not. Opened in a pane
  // dragged shorter than its lanes, it is scrolled into sight. Shut while the
  // focus is on one of its steps (the keyboard: a mouse press leaves the
  // focus alone), the focus goes back to the button instead of being lost.
  function showSpeedMenu(open) {
    const btn = $("tlSpeed"), menu = $("tlSpeedMenu");
    if (!btn || !menu || open === (btn.getAttribute("aria-expanded") === "true")) return;
    const held = document.activeElement;
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    if (open) menu.scrollIntoView({ block: "nearest" });
    else if (held && held.closest && held.closest("#tlSpeedMenu")) btn.focus();
  }

  // A strip longer than the window is a strip the playhead walks off the end of.
  // While the video plays, the moment it leaves the part on show, scroll it back
  // into view a third of the way in. Only while it plays: a paused strip belongs
  // to whoever is reading it. Scroll it by hand and following stops for three
  // seconds, so a look back at an earlier line is not yanked away mid-read.
  const FOLLOW_PAUSE_MS = 3000;
  let followUntil = 0;      // do not follow before this moment
  let followedTo = -1;      // the last scroll position WE set, so the strip's
                            // scroll listener can tell our scrolling from theirs
  // While it plays, the lane of the line being spoken is scrolled into view
  // when the speakers run below or above what the strip shows (owner, 2026-11-24).
  function followLane(lane) {
    const body = $("timeline").querySelector(".tl-body");
    if (!lane || !body || !lane.getBoundingClientRect || getVideo().paused) return;
    const to = laneScrollTop(lane.getBoundingClientRect(), body.getBoundingClientRect(), body.scrollTop);
    if (to != null) body.scrollTop = to;
  }

  function followPlayhead(x) {
    const track = $("timelineTrack");
    if (!track || getVideo().paused || getVideo().seeking || Date.now() < followUntil) return;
    const room = track.clientWidth;
    if (x < track.scrollLeft || x > track.scrollLeft + room) {
      track.scrollLeft = Math.max(0, x - room / 3);
      // Read back rather than remembering what was asked for: the browser clamps
      // it to what the strip actually has room to scroll.
      followedTo = track.scrollLeft;
    }
  }

  // The moving parts, from the moment paintPlayhead already read. Nothing here
  // asks the video anything -- that would be the same sum done twice.
  // The strip's clock counts kept time on a draft, as the player's does.
  // A draft with no video yet is at 00:00:00.0.
  // With a video brought in it is the joined time, as the playhead is.
  const clockAt = (t) => (joined() ? joined().time() : mode !== "draft" ? t : clips ? sourceToKept(clips, t) : 0);

  function paintTimeline(t, total, clock) {
    if (!mode) return;   // nothing drawn
    if (mode === "draft") {
      // The kept time, on the timeline's clock and the player's alike. With
      // no video the player's says the clock handed in: the last draft's
      // kept time stayed on an empty new project's player (2026-10-21).
      if (clips) {
        clock = `${fmtClockTenths(sourceToKept(clips, t))} / ${fmtClockTenths(totalOf(clips))}`;
      }
      const player = getPlayerClock();
      if (player) player.textContent = clock;
    } else if (total > 0 && Math.abs(total - timelineDuration) > 0.05) {
      // The video's real length only arrives with its metadata; the strip was
      // drawn to the last line's end until then, so draw it again for the true one.
      renderTimeline(timelineLines, total);
    }
    $("timelineClock").textContent = fmtTimecode(clockAt(t));
    paintTimelineAt(t);
  }

  // ---- The cut tools (a draft) ------------------------------------------------
  function applyClips(next) {
    if (!next || locked()) return;
    history.push(next);
    commitClips(next);
  }

  // What every change ends in: the list drawn, and the draft told its ranges.
  function commitClips(next) {
    clips = next;
    if (selected >= clips.length) selected = -1;
    setRanges(clips);        // echoes back through onDraftChange, which keeps these
    // Where playback stands has to be somewhere still kept.
    const v = getVideo();
    const at = playableFrom(clips, v.currentTime || 0);
    if (at === null) v.currentTime = clips[clips.length - 1][1];
    else if (at !== v.currentTime) v.currentTime = at;
    drawTimelineTrack();
  }

  function undo() { const c = !locked() && history && history.undo(); if (c) { selected = -1; commitClips(c); } }
  function redo() { const c = !locked() && history && history.redo(); if (c) { selected = -1; commitClips(c); } }
  // Not on Erase subtitles: there the part to erase is one stretch, its two ends dragged (owner, 2026-11-27).
  function splitAtPlayhead() { if (!locked() && !erase) applyClips(clips && split(clips, getVideo().currentTime || 0)); }
  function deleteSelected() {
    if (!clips || selected < 0 || locked()) return;
    const next = removeClip(clips, selected);
    if (!next) return;
    selected = -1;
    applyClips(next);
  }

  // ---- The cut tools and the speed (a brought-in video) ----------------------
  // Every change goes to the join player as both lanes' ranges and the speed,
  // then the playhead is put back on the moment it stood on (landing).
  function commitJoin(next, lane, push = true) {
    const j = joined();
    const at = landing(jstate, next, lane, j.time());
    if (push) jhistory.push(next);
    jstate = next;
    if (jlane && jsel >= jstate[jlane].length) jsel = -1;
    if (next.tempo !== j.tempo()) j.setTempo(next.tempo);
    j.setClips(toSave(next, j.video.duration, j.audio.duration));
    j.seek(at);
    drawTimelineTrack();
    paintJoinHead();
  }
  function joinCut(op) {
    const j = joined();
    if (!j || !jlane) return;
    const next = applyCut(jstate, jlane, op, op === "remove" ? jsel : j.time());
    if (!next) return;
    if (op === "remove") jsel = -1;
    commitJoin(next, jlane);
  }
  function joinStep(next) {
    if (!next) return;
    jsel = -1;
    commitJoin(next, null, false);
  }
  const joinUndo = () => { if (joined()) joinStep(jhistory.undo()); };
  const joinRedo = () => { if (joined()) joinStep(jhistory.redo()); };
  function setJoinTempo(x) {
    if (!joined() || x === jstate.tempo || !TEMPOS.includes(x)) return;
    commitJoin({ ...cloneJoin(jstate), tempo: x }, "audio");
  }

  // Playing a draft plays the kept parts only: a cut-away gap is jumped over
  // the frame it is reached, and the end of the last clip is the end.
  function keepToKeptParts() {
    const v = getVideo();
    if (mode !== "draft" || !clips || v.paused) return;
    const at = playableFrom(clips, v.currentTime || 0);
    if (at === null) {
      v.pause();
      v.currentTime = clips[clips.length - 1][1];
      return;
    }
    if (at !== v.currentTime) v.currentTime = at;
    requestAnimationFrame(keepToKeptParts);
  }

  function onVideoPlay(e) {
    const v = getVideo();
    if (mode !== "draft" || !clips || (e && e.target && e.target !== v)) return;
    // Pressed at the very end: from the top again, as a player does.
    if (playableFrom(clips, v.currentTime || 0) === null) v.currentTime = clips[0][0];
    requestAnimationFrame(keepToKeptParts);
  }

  // Remember where the viewer scrolled to. The track itself is thrown away and
  // built again on every redraw, so the listener sits on the strip around it --
  // and catches the event on the way down, because scrolling does not bubble.
  $("timeline").addEventListener("scroll", (e) => {
    if (e.target.id === "timelineTrack" && timelinePps) {
      timelineAt = e.target.scrollLeft / timelinePps;
      // Anything that did not come from followPlayhead is the viewer scrolling,
      // and following gets out of the way for a while.
      if (Math.abs(e.target.scrollLeft - followedTo) >= 1) followUntil = Date.now() + FOLLOW_PAUSE_MS;
      scheduleFilms();
    }
  }, true);

  // Premiere's Alt and wheel, and only that (owner, 2026-11-26): the wheel
  // with Alt (the Mac's Option) zooms a little at a time around the pointer.
  // A trackpad's pinch comes as a wheel with Ctrl, so it does not zoom here. 400px of wheel is e times, so a notch is about 1.28.
  $("timeline").addEventListener("wheel", (e) => {
    if (!e.altKey) return;
    e.preventDefault();
    setTimelineZoom(timelineZoom * Math.exp(-e.deltaY / 400),
                    e.clientX - $("timelineTrack").getBoundingClientRect().left);
  }, { passive: false });

  // The slider: the zoom, on a log scale so every step feels the same size.
  $("timeline").addEventListener("input", (e) => {
    if (e.target.id === "tlZoomLevel") setTimelineZoom(Math.exp(+e.target.value));
  });

  // A bar is a way into the video: play the line it stands for. Which video is
  // the row's to say -- the original lane is the film as it came in, so it
  // plays the original, and the translated lane is the dub. The switch has to
  // finish before the seek, hence the wait.
  $("timeline").addEventListener("click", (e) => {
    if (e.target.closest(".tl-exdot")) {
      const idx = +e.target.closest(".tl-cap").dataset.idx;
      delete getSubStyle().widths[String(idx + 1)];
      saveSubStyle(); updateSubtitleNow();
      renderTimeline(timelineLines, timelineDuration);
      return;
    }
    if (e.target.closest("#tlSubEye")) {
      getSubStyle().enabled = !getSubStyle().enabled;
      saveSubStyle(); updateSubtitleNow(); renderTimeline(timelineLines, timelineDuration);
      return;
    }
    if (e.target.closest(".tl-hdl")) return;   // a trim, not a click-to-play
    if (e.target.closest(".tl-fold")) { setTimelineOpen(!timelineOpen); return; }
    if (e.target.closest("#tlZoomIn")) { setTimelineZoom(timelineZoom * TL_ZOOM_STEP); return; }
    if (e.target.closest("#tlZoomOut")) { setTimelineZoom(timelineZoom / TL_ZOOM_STEP); return; }
    if (e.target.closest("#tlZoomFit")) { fitTimeline(); return; }
    if (mode === "draft") { onDraftClick(e); return; }
    if (joined() && onJoinClick(e)) return;
    const blk = e.target.closest(".tl-blk");
    if (!blk || Date.now() - movedAt < 300) return;
    const start = +blk.dataset.start;
    const end = +blk.dataset.end;
    showVideoSource("dubbed")
      .then(() => playRange(getVideo(), start, end))
      .catch(() => {});
  });

  function onDraftClick(e) {
    const t = getVideo().currentTime || 0;
    if (locked()) return;
    if (e.target.closest("#tlUndo")) { undo(); return; }
    if (e.target.closest("#tlRedo")) { redo(); return; }
    if (e.target.closest("#tlSplit")) { splitAtPlayhead(); return; }
    if (e.target.closest("#tlDelLeft")) { applyClips(clips && removeLeft(clips, t)); return; }
    if (e.target.closest("#tlDelRight")) { applyClips(clips && removeRight(clips, t)); return; }
    if (e.target.closest("#tlDelete")) { deleteSelected(); return; }
    if (e.target.closest(".tl-head")) return;
    // A clip is chosen by a click on it; a click anywhere else lets go.
    const clip = e.target.closest(".tl-cut");
    const next = clip ? +clip.dataset.i : -1;
    if (next !== selected) { selected = next; drawTimelineTrack(); }
  }

  // A brought-in video's strip: its tools, its speed, its swap, and its clips,
  // a click on one picking its lane. True when the click was the strip's;
  // anything else lets go of the clip (not the lane) and goes on to the
  // lines, which still play.
  function onJoinClick(e) {
    if (e.target.closest("#tlUndo")) { joinUndo(); return true; }
    if (e.target.closest("#tlRedo")) { joinRedo(); return true; }
    if (e.target.closest("#tlSplit")) { joinCut("split"); return true; }
    if (e.target.closest("#tlDelLeft")) { joinCut("left"); return true; }
    if (e.target.closest("#tlDelRight")) { joinCut("right"); return true; }
    if (e.target.closest("#tlDelete")) { joinCut("remove"); return true; }
    const speed = e.target.closest("[data-tempo]");
    if (speed) { setJoinTempo(+speed.dataset.tempo); showSpeedMenu(false); return true; }
    if (e.target.closest("#tlSpeed")) {
      showSpeedMenu($("tlSpeed").getAttribute("aria-expanded") !== "true");
      return true;
    }
    if (e.target.closest("#tlJoinSwap")) { changeJoinVideo(); return true; }
    if (e.target.closest(".tl-head")) return true;
    const clip = e.target.closest(".tl-jclip");
    if (clip) {
      const lane = clip.dataset.lane, i = +clip.dataset.i;
      if (lane !== jlane || i !== jsel) { jlane = lane; jsel = i; drawTimelineTrack(); }
      return true;
    }
    if (jsel >= 0) { jsel = -1; drawTimelineTrack(); }
    return false;
  }

  // ---- The keyboard ---------------------------------------------------------
  // Space plays from where the playhead stands (and pauses again); Enter plays
  // from the very start; + - 0 zoom the timeline. On a draft, Delete takes the
  // chosen clip out and Cmd/Ctrl+Z (Shift for redo) walks the cuts back and
  // forth. Only on the finished screen or a draft that is on show, and never
  // while the user is typing or pressing an actual control -- a space in the
  // middle of a sentence must stay a space (user, 2026-09-01).
  // Attached by attach(), not here: nothing about importing this file may put
  // a listener on the document.
  // A tool pressed with the mouse does not keep the focus: a button that has it
  // takes the space bar for itself, and the next Space split the clip again
  // instead of playing (user, 2026-09-30). The speed's button and steps were
  // tools of the head and are pressed the same way beside the Audio name.
  $("timeline").addEventListener("mousedown", (e) => {
    if (e.target.closest(".tl-head button, .tl-spd button")) e.preventDefault();
  });
  function onDoneKeydown(e) {
    const draftOn = mode === "draft" && $("timeline").offsetWidth > 0;
    if (document.body.dataset.screen !== "done" && !draftOn) return;
    if (e.isComposing) return;
    // The zoom slider keeps the focus once it is dragged, and Space went to it
    // instead of playing (D74): a range takes no letters, so it is not a field.
    if (e.target.closest('input:not([type="range"]), textarea, select, button, a, [contenteditable]')) return;
    if (document.querySelector(".modal-overlay.open")) return;
    // A Korean input source sends ㅂ for Q and ₩ for \ (D73): when the key is
    // not a plain ASCII one, the physical key says which it was, as
    // desktop/src/shortcuts.js does.
    const code = e.code || "";
    const key = e.key.length === 1 && e.key > "~"
      ? (/^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : code === "Backslash" ? "\\" : e.key)
      : e.key;
    // A brought-in video's lanes take the same keys.
    const jn = draftOn ? null : joined();
    if ((draftOn || jn) && (e.metaKey || e.ctrlKey) && !e.altKey && key.toLowerCase() === "z") {
      e.preventDefault();
      if (jn) { if (e.shiftKey) joinRedo(); else joinUndo(); } else if (e.shiftKey) redo(); else undo();
      return;
    }
    // The keys are Premiere's (owner, 2026-11-26): Cmd/Ctrl+K is its Add Edit,
    // Q and W its ripple trims to the playhead, \ its Zoom to Sequence.
    // Cmd/Ctrl+B and 0, the keys these had first, still work.
    if ((draftOn || jn) && (e.metaKey || e.ctrlKey) && !e.altKey && ["k", "b"].includes(key.toLowerCase())) {
      e.preventDefault();
      press("tl_split_key");
      if (jn) joinCut("split"); else splitAtPlayhead();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if ((draftOn || jn) && (key === "Delete" || key === "Backspace")) {
      e.preventDefault();
      if (jn) joinCut("remove"); else deleteSelected();
    } else if (jn && /^[qw]$/i.test(key)) {
      joinCut(key.toLowerCase() === "q" ? "left" : "right");
    } else if (draftOn && /^[qw]$/i.test(key)) {
      applyClips(clips && (key.toLowerCase() === "q" ? removeLeft : removeRight)(clips, getVideo().currentTime || 0));
    } else if (key === " ") {
      e.preventDefault();   // space scrolls the page otherwise
      toggleDonePlay();
    } else if (key === "Enter" && jn) {
      // The joined video's start, played by the join player.
      cancelRange(getVideo());
      jn.seek(0);
      if (jn.paused()) toggleDonePlay();
    } else if (key === "Enter") {
      cancelRange(getVideo());
      getVideo().currentTime = draftOn && clips ? clips[0][0] : 0;
      getVideo().play().catch(() => {});
    } else if (key === "+" || key === "=") {
      setTimelineZoom(timelineZoom * TL_ZOOM_STEP);
    } else if (key === "-") {
      setTimelineZoom(timelineZoom / TL_ZOOM_STEP);
    } else if (key === "\\" || key === "0") {
      fitTimeline();
    }
  }

  // ---- Trimming the subtitle lane ---------------------------------------------
  // Grab a subtitle block's end and pull: the block follows, a tip says the new
  // times, and letting go remembers them (and the Export burn uses them).
  $("timeline").addEventListener("pointerdown", (e) => {
    const hdl = e.target.closest(".tl-hdl");
    if (!hdl) return;
    const blk = hdl.closest(".tl-cap");
    const idx = +blk.dataset.idx;
    const line = timelineLines[idx];
    if (!line) return;
    e.preventDefault(); e.stopPropagation();
    const isL = hdl.classList.contains("l");
    const c0 = subCueOf(line, idx);
    const x0 = e.clientX;
    let cue = { ...c0 };
    blk.classList.add("trimming");
    const tip = document.createElement("span");
    tip.className = "tl-trim-tip";
    blk.appendChild(tip);
    const move = (ev) => {
      const dSec = (ev.clientX - x0) / timelinePps;
      if (isL) cue.start = Math.min(c0.end - 0.2, Math.max(0, c0.start + dSec));
      else cue.end = Math.max(c0.start + 0.2, Math.min(timelineDuration, c0.end + dSec));
      blk.style.left = (cue.start * timelinePps).toFixed(1) + "px";
      blk.style.width = Math.max(8, (cue.end - cue.start) * timelinePps).toFixed(1) + "px";
      tip.textContent = t("{start}s – {end}s", { start: cue.start.toFixed(1), end: cue.end.toFixed(1) });
    };
    const up = () => {
      hdl.removeEventListener("pointermove", move);
      hdl.removeEventListener("pointerup", up);
      hdl.removeEventListener("pointercancel", up);
      blk.classList.remove("trimming");
      tip.remove();
      // Only the end that was dragged goes to a tenth: the other stays where
      // it was, or a line starting at 4.49 s would start its subtitle at 4.5 s
      // and the line's own time would show none (sweep V7, 2026-10-24).
      const tenth = (s) => Math.round(s * 10) / 10;
      getSubStyle().cues[String(idx + 1)] = isL ? { start: tenth(cue.start), end: c0.end }
                                                : { start: c0.start, end: tenth(cue.end) };
      saveSubStyle(); updateSubtitleNow();
    };
    hdl.addEventListener("pointermove", move);
    hdl.addEventListener("pointerup", up);
    hdl.addEventListener("pointercancel", up);
    hdl.setPointerCapture(e.pointerId);
  });

  // ---- The Erase lane's ends ----------------------------------------------------
  // Where the erase starts and stops, by the ends of its block (as HitPaw's and
  // VMEG's bars are set, read 2026-11-26). The block is what the cuts kept, so
  // its left end is the first clip's start and its right end the last clip's
  // end: pulled in they cut, pulled out they give back, as far as the video goes.
  $("timeline").addEventListener("pointerdown", (e) => {
    const hdl = e.target.closest(".et-hdl");
    if (!hdl || locked() || !clips || !clips.length) return;
    e.preventDefault(); e.stopPropagation();
    const seg = hdl.closest(".et-seg");
    const isL = hdl.classList.contains("l");
    const last = clips.length - 1;
    const from = clips[0][0], to = clips[last][1], total = totalOf(clips);
    const full = (getDraft() || {}).duration || to;
    const x0 = e.clientX;
    let at = isL ? from : to;
    const tip = document.createElement("span");
    tip.className = "tl-trim-tip";
    seg.appendChild(tip);
    const move = (ev) => {
      const dSec = (ev.clientX - x0) / timelinePps;
      at = isL ? Math.min(clips[0][1] - 0.2, Math.max(0, from + dSec))
               : Math.max(clips[last][0] + 0.2, Math.min(full, to + dSec));
      at = Math.round(at * 10) / 10;
      if (!isL && full - at < 0.05) at = full;   // the video's real end, not its length to a tenth
      const len = isL ? total - (at - from) : total + (at - to);
      seg.style.left = ((whole() ? (isL ? at : from) : isL ? Math.max(0, at - from) : 0) * timelinePps).toFixed(1) + "px";
      seg.style.width = Math.max(1, len * timelinePps - 2).toFixed(1) + "px";
      tip.textContent = t("{start}s – {end}s", { start: (isL ? at : from).toFixed(1), end: (isL ? to : at).toFixed(1) });
    };
    const up = () => {
      hdl.removeEventListener("pointermove", move);
      hdl.removeEventListener("pointerup", up);
      hdl.removeEventListener("pointercancel", up);
      tip.remove();
      press(isL ? "erase_range_start" : "erase_range_end");
      if (at === (isL ? from : to)) return;
      const next = clips.map((c) => [...c]);
      if (isL) next[0][0] = at; else next[last][1] = at;
      applyClips(next);
    };
    hdl.addEventListener("pointermove", move);
    hdl.addEventListener("pointerup", up);
    hdl.addEventListener("pointercancel", up);
    hdl.setPointerCapture(e.pointerId);
  });

  // ---- Moving a subtitle whole ---------------------------------------------------
  // On a video with the person's own subtitles a block is dragged to another
  // time, its length kept (as Kapwing's, Subtitle Edit's and Aegisub's are,
  // read 2026-11-26). A dub's subtitles stay with their voices: ends only.
  $("timeline").addEventListener("pointerdown", (e) => {
    if (!ownSubtitles() || e.target.closest(".tl-hdl") || e.target.closest(".tl-exdot")) return;
    const blk = e.target.closest(".tl-cap");
    if (!blk) return;
    const idx = +blk.dataset.idx;
    const line = timelineLines[idx];
    if (!line) return;
    const c0 = subCueOf(line, idx);
    const len = c0.end - c0.start;
    const x0 = e.clientX;
    let start = c0.start, tip = null;
    const move = (ev) => {
      if (!tip && Math.abs(ev.clientX - x0) < 3) return;   // a press, not a drag
      if (!tip) {
        blk.classList.add("trimming");
        tip = document.createElement("span");
        tip.className = "tl-trim-tip";
        blk.appendChild(tip);
      }
      start = Math.min(Math.max(0, timelineDuration - len), Math.max(0, c0.start + (ev.clientX - x0) / timelinePps));
      start = Math.round(start * 10) / 10;
      blk.style.left = (start * timelinePps).toFixed(1) + "px";
      tip.textContent = t("{start}s – {end}s", { start: start.toFixed(1), end: (start + len).toFixed(1) });
    };
    const up = () => {
      blk.removeEventListener("pointermove", move);
      blk.removeEventListener("pointerup", up);
      blk.removeEventListener("pointercancel", up);
      if (!tip) return;
      blk.classList.remove("trimming");
      tip.remove();
      getSubStyle().cues[String(idx + 1)] = { start, end: Math.round((start + len) * 10) / 10 };
      saveSubStyle(); updateSubtitleNow();
      renderTimeline(timelineLines, timelineDuration);
    };
    blk.addEventListener("pointermove", move);
    blk.addEventListener("pointerup", up);
    blk.addEventListener("pointercancel", up);
    blk.setPointerCapture(e.pointerId);
  });

  // ---- Moving a voice whole, or making it longer or shorter ---------------------
  // A voice made from text has no slot to fit: its block is dragged to the
  // second it is heard at, as an own subtitle is above, and dragged by its
  // right edge to the length it is heard for (the take played slower or
  // faster, between half and twice its speed). The page keeps either
  // (getMoveLine) and draws the lines again from what the app answers.
  let movedAt = 0;   // a drag's end, so the click that ends it plays nothing
  $("timeline").addEventListener("pointerdown", (e) => {
    const keep = getMoveLine();
    // One at a time: the answer to the block still being written draws the strip again, under a second drag (review, 2026-12-12).
    const blk = keep && mode === "job" && !joined() && !$("timeline").querySelector(".tl-voice.applying") && e.target.closest(".tl-voice");
    const line = blk && timelineLines.find((l) => String(l.start) === blk.dataset.start && String(l.end) === blk.dataset.end);
    if (!line) return;
    const len = line.audio_sec || line.end - line.start;
    const x0 = e.clientX;
    // The last pixels of a made line's block are its length: the take's own length is what it is heard for times its speed.
    const made = line.audio_sec && line.audio_sec * (line.speed || 1);
    // A block too narrow to have a middle is moved, not paced: one past the video's end is 8 px wide and could not be pulled back in.
    // (Twice the edge, not more: zoomed out on a long video every block is under 18 px, and none could be paced.)
    // A narrow one is paced by its last third: at 12 px its middle was its edge, and one past the video's end
    // changed pace when it was pulled in (checklist K30, 2026-12-19).
    const box = blk.getBoundingClientRect(), wide = box.right - box.left;
    const edge = !!made && wide >= 2 * VOICE_EDGE_PX && e.clientX >= box.right - Math.min(VOICE_EDGE_PX, wide / 3);
    let start = line.start, seconds = len, tip = null;
    const move = (ev) => {
      if (!tip && Math.abs(ev.clientX - x0) < 3) return;   // a press, not a drag
      if (!tip) {
        blk.classList.add("trimming");
        tip = document.createElement("span");
        tip.className = "tl-trim-tip";
        blk.parentElement.appendChild(tip);   // beside the block: the block cuts off what stands outside it
      }
      if (edge) {
        seconds = len + (ev.clientX - x0) / timelinePps;
        // Near its own pace: exactly that. Else a tenth of a second, no faster than twice nor slower than half.
        seconds = Math.abs(made / seconds - 1) < 0.03 ? made : Math.min(made / 0.5, Math.max(made / 2, Math.round(seconds * 10) / 10));
        blk.style.width = (seconds * timelinePps).toFixed(1) + "px";
        tip.style.left = ((start + seconds / 2) * timelinePps).toFixed(1) + "px";
        tip.textContent = t("{start}s – {end}s", { start: start.toFixed(1), end: (start + seconds).toFixed(1) }) + ` · ×${(made / seconds).toFixed(2)}`;
        return;
      }
      start = Math.min(Math.max(0, timelineDuration - 0.1), Math.max(0, line.start + (ev.clientX - x0) / timelinePps));
      start = Math.round(start * 10) / 10;
      blk.style.left = (start * timelinePps).toFixed(1) + "px";
      tip.style.left = ((start + (line.end - line.start) / 2) * timelinePps).toFixed(1) + "px";
      tip.textContent = t("{start}s – {end}s", { start: start.toFixed(1), end: (start + len).toFixed(1) });
    };
    const up = () => {
      blk.removeEventListener("pointermove", move);
      blk.removeEventListener("pointerup", up);
      blk.removeEventListener("pointercancel", up);
      if (!tip) return;
      movedAt = Date.now();
      tip.remove();
      // The click that ends the drag is recorded under the drag's name, and the block is the line's again after it:
      // press() beside that click made two records of one drag (Windows, 2026-12-11).
      // shortcut: a drag the system cancels has no click and so no record, press() here and the click unrecorded if those are missed.
      blk.dataset.press = edge ? "timeline_voice_length" : "timeline_voice_move";
      blk.addEventListener("click", () => { blk.dataset.press = "timeline_line"; }, { once: true });
      if (edge ? Math.abs(seconds - len) < 0.05 : start === line.start) {
        blk.classList.remove("trimming");
        blk.style.width = (Math.max(3, (line.end - line.start) * timelinePps)).toFixed(1) + "px";
        return;
      }
      pictures.clear();   // the sound under the strip is another once the line has moved
      // Greyed where it was put until the video is written again, then drawn anew in its own colour (owner, 2026-12-09).
      blk.classList.remove("trimming");
      blk.classList.add("applying");
      keep(line.line, edge ? { seconds: seconds === made ? null : seconds } : { start });
    };
    blk.addEventListener("pointermove", move);
    blk.addEventListener("pointerup", up);
    blk.addEventListener("pointercancel", up);
    blk.setPointerCapture(e.pointerId);
  });

  // ---- The playhead as a control ----------------------------------------------
  // Drag the head, or press anywhere on the ruler (on a finished job, an empty
  // stretch of a lane or the video clip too), and the video goes there. The
  // moment is read off the strip's own scale, so it lands where the pointer is
  // however far the track has been scrolled -- and on a draft, the strip's time
  // is the kept time, turned back into the video's own.
  function timelineTimeAt(clientX) {
    const inner = $("timeline").querySelector(".tl-inner");
    if (!inner || !timelinePps) return null;
    const x = clientX - inner.getBoundingClientRect().left;
    // Joined time, onto a lane's end when it is a few pixels off it.
    if (joined()) return snapToEnds(jstate, Math.min(Math.max(x / timelinePps, 0), stripLen()), timelinePps);
    if (mode === "draft") {
      if (!clips) return null;
      return keptToSource(drawn(), Math.min(Math.max(x / timelinePps, 0), totalOf(drawn())));
    }
    return Math.min(Math.max(x / timelinePps, 0), timelineDuration);
  }

  // Everything that moves is redrawn by paintPlayhead, the one place that reads
  // the video's time -- so the row the table highlights, the strip's clock, its
  // bars and the head itself all come from the same answer.
  function seekDoneVideo(t) {
    if (t == null || !Number.isFinite(t)) return;
    cancelRange(getVideo());   // playing on from here means no stopping point
    // A brought-in video's time is joined time: the join player moves both files.
    const jn = joined();
    if (jn) jn.seek(t); else getVideo().currentTime = t;
    paintPlayhead();
  }

  // The strip brought to a moment the page moved the video to from outside it
  // (a line pressed in the script table): the video is still, so following
  // would not move it, and the playhead could sit off the part on show. Off
  // it, it scrolls there a third of the way in, as following does.
  function revealTime(t) {
    const track = $("timelineTrack");
    if (!track || !timelinePps) return;
    const x = timeOnStrip(t) * timelinePps;
    if (x >= track.scrollLeft && x <= track.scrollLeft + track.clientWidth) return;
    track.scrollLeft = Math.max(0, x - track.clientWidth / 3);
    followedTo = track.scrollLeft;   // ours, so the scroll listener does not take it for the viewer's
  }

  $("timeline").addEventListener("pointerdown", (e) => {
    if (e.target.closest(".et-hdl")) return;   // an end of the Erase lane, dragged above
    const onHead = e.target.closest(".tl-playhead");
    // Before dubbing a press on a lane goes there too, the way an editor's
    // timeline does -- and the click that follows still picks the clip.
    if (!onHead && mode === "draft" && e.target.closest(".tl-lanes")) {
      followUntil = Date.now() + FOLLOW_PAUSE_MS;
      seekDoneVideo(timelineTimeAt(e.clientX));
      return;
    }
    // On a finished job too, wherever the press has nothing else to do -- an
    // empty stretch of a lane, the video clip -- it moves the playhead, and
    // Space plays (owner, 2026-10-11: move only, as CapCut does). A line's bar
    // keeps its click, which plays that line; a subtitle block keeps its ends.
    if (!onHead && mode === "job" && e.target.closest(".tl-lanes") && !e.target.closest(".tl-blk")
        && !e.target.closest(".tl-cap")) {
      followUntil = Date.now() + FOLLOW_PAUSE_MS;
      seekDoneVideo(timelineTimeAt(e.clientX));
      return;
    }
    if (!onHead && !e.target.closest(".tl-ruler")) return;
    e.preventDefault();
    // Before the seek, and before the drag/press fork: a press on the ruler moves
    // the playing video too, and following it would scroll the strip out from
    // under the hand that is about to press again.
    followUntil = Date.now() + FOLLOW_PAUSE_MS;
    seekDoneVideo(timelineTimeAt(e.clientX));
    if (!onHead) return;   // a press on the ruler is one jump, not a drag

    // Captured on the strip rather than the head: the head is redrawn as the
    // video moves, and a capture on an element that goes away ends the drag.
    const box = $("timeline");
    const move = (ev) => {
      // Following would pull the strip out from under the hand that is dragging.
      followUntil = Date.now() + FOLLOW_PAUSE_MS;
      seekDoneVideo(timelineTimeAt(ev.clientX));
    };
    const up = () => {
      box.classList.remove("scrubbing");
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerup", up);
      box.removeEventListener("pointercancel", up);
    };
    box.classList.add("scrubbing");
    box.addEventListener("pointermove", move);
    box.addEventListener("pointerup", up);
    box.addEventListener("pointercancel", up);
    // Last, so a capture that throws (a stale or synthetic pointer id) cannot
    // leave the strip stuck mid-drag with nothing to end it.
    box.setPointerCapture(e.pointerId);
  });

  // ---------------- The drag handles ----------------
  // Each handle lies on the line between two panes and sizes the one BELOW or
  // RIGHT of it, which is why every drag is `start - moved`: pull the line up (or
  // left) and that pane grows. `read` measures the pane now, `limits` gives its
  // floor and ceiling for the window as it stands this second, and `apply` puts a
  // size on it. The size is remembered in the browser under `key` and put back
  // next time -- clamped, so a size saved on a big window cannot break a small
  // one. Returns the "put it back" step for fitLayout() below.
  // `before: true` is for a handle that sizes the pane on the OTHER side -- the
  // one above or left of it, as the projects list is. Pulling that line right
  // grows its pane, so its drag counts the other way round.
  function makeGrip({ el, axis, read, limits, apply, key, before = false }) {
    const clamp = (v) => {
      const range = limits();   // null: nothing on screen to measure yet
      return range ? Math.round(Math.min(Math.max(v, range[0]), range[1])) : null;
    };
    el.addEventListener("pointerdown", (e) => {
      if (!limits()) return;   // nothing on screen to measure yet
      e.preventDefault();
      const start = read();
      const from = axis === "x" ? e.clientX : e.clientY;
      let dragged = false;
      el.classList.add("dragging");
      const move = (ev) => {
        const moved = (axis === "x" ? ev.clientX : ev.clientY) - from;
        if (!moved) return;   // a press that has not gone anywhere yet
        const size = clamp(before ? start + moved : start - moved);
        if (size === null) return;
        apply(size);
        dragged = true;
      };
      const up = () => {
        el.classList.remove("dragging");
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        // Once, at the end, and measured off the box itself: a stylesheet rule can
        // clamp a pane tighter than `limits` does (the agent strip's max-height
        // does), and what comes back next time has to be what was on the screen,
        // not what the pointer asked for. A press that never moved changes
        // nothing and so remembers nothing; neither does a pane that ended the
        // drag with no size at all, which means it left the screen halfway.
        const size = read();
        if (dragged && size > 0) localStorage.setItem(key, String(size));
        press(el.id);   // a drag is no click, so the press listener never hears it
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
      // Last, so a capture that throws (a stale or synthetic pointer id) cannot
      // leave the handle stuck in its dragging state with nothing to end it.
      el.setPointerCapture(e.pointerId);
    });
    return () => {
      const saved = Number(localStorage.getItem(key));
      const size = saved > 0 ? clamp(saved) : null;   // nothing saved: the stylesheet's size stands
      if (size !== null) apply(size);
    };
  }

  // The timeline's own. With a video brought in the strip has one lane more
  // (55px and its 6px gap), so the pane is drawn that much taller, as far as
  // its ceiling lets it. The size dragged to and remembered is the ordinary
  // project's, without the lane: every other project gets back what it had.
  const JOIN_LANE_PX = 61;
  const joinLane = () => (joined() ? JOIN_LANE_PX : 0);
  const fitTimelineHeight = makeGrip({
    el: $("gripTimeline"), axis: "y", key: "persodub.layout.timelineHeight",
    read: () => $("timeline").offsetHeight - joinLane(),
    // At most 40% of the window, and never so tall that the top bar (52), the
    // gutters (18), the script pane's name (30), the table's own header (40)
    // and a few rows of script cannot share what is left -- about 340px above
    // it. (Stacked it is the video that also has to fit up there, but there
    // the strip is as tall as its lanes and this ceiling is not reached.)
    // Not on Erase subtitles' strip: the same line sizes the strip there (below).
    limits: () => (stripUp() ? null : [110, Math.max(110, Math.min(window.innerHeight * 0.4, window.innerHeight - 340) - joinLane())]),
    apply: (h) => { $("timeline").style.height = `${h + joinLane()}px`; },
  });

  const layoutFits = [
    makeGrip({
      el: $("gripSidebar"), axis: "x", key: "persodub.layout.sidebarW", before: true,
      read: () => $("historySidebar").offsetWidth,
      // A plain pair, not read off the window: the list is beside the work rather
      // than part of it, and 480px of project names is as much as anyone wants.
      // The floor is the width at which a name still has room to say anything.
      limits: () => [220, 480],
      // A variable, not a width: see the stylesheet. Setting a width here would
      // outrank the rule that closes the sidebar, and it would never close again.
      apply: (w) => {
        $("historySidebar").style.setProperty("--sidebar-w", `${w}px`);
        markClippedNames();
      },
    }),
    // Before the video/script grip on purpose: that one measures its room off
    // what the timeline leaves, so the timeline has to be settled first. The
    // other order let a remembered tall timeline push a remembered tall video
    // pane's share of the room out from under the table, which then slid under
    // the timeline (13-inch screen, user, 2026-09-02).
    fitTimelineHeight,
    // The strip's own height, remembered apart from the timeline's. Put back
    // whatever screen is up, so the strip is its size the moment it shows.
    () => {
      const saved = Number(localStorage.getItem(STRIP_KEY));
      const [lo, hi] = stripLimits();
      if (saved > 0) setStripHeight(Math.round(Math.min(Math.max(saved, lo), hi)));
    },
    // Layout G (user, 2026-09-08): the video is RIGHT of the table, so this
    // handle sizes a width, not a height. A new key, because a height saved by
    // the old stacked screen would come back as a width here and hand the video
    // whatever the window used to be tall. "2": a width dragged while the
    // panels shared the row half and half is not Perso's 60 : 40 (2026-11-25).
    // A flex basis, not a width: the panels share the row by flex (866 : 861 :
    // 801, mockup 2026-09-29), and a width under a share is ignored. Stacked,
    // a basis would be a height, so none is written there.
    // The center panel is one of three -- the finished video, the running
    // one, the Erase tab's -- and only one is up at a time. Each carries the
    // same grip, and the width is written on the row they share, so it is one
    // size whichever is up.
    ...["gripPanes", "gripPanesRun", "gripPanesErase"].map((grip) => makeGrip({
      el: $(grip), axis: "x", key: "persodub.layout.videoWidth2",
      read: () => (["videoPane", "runPane", "erasePane"].map($).find((p) => p.offsetWidth)
        || $("videoPane")).offsetWidth,
      // The video keeps at least 320px of the row and the panel beside it
      // 380: that is the script table at its narrowest, and under it the
      // translation slid beneath the row's own buttons (2026-09-30).
      limits: () => {
        const room = $("doneMain").offsetWidth;
        return room ? [320, Math.max(320, room - 7 - 380)] : null;
      },
      // Stacked, the stylesheet's own rule for the band outranks this.
      apply: (w) => { $("doneMain").style.setProperty("--video-flex", `0 0 ${w}px`); },
    })),
    makeGrip({
      el: $("gripAgent"), axis: "x", key: "persodub.layout.agentWidth",
      read: () => $("agentStrip").offsetWidth,
      // Never so wide the work beside it stops being usable. Up to 45% of the
      // window: the mockup's own share is 801 of 2560, about a third.
      limits: () => [260, Math.max(260, Math.min(Math.round(window.innerWidth * 0.45), window.innerWidth - 560))],
      apply: (w) => { $("agentStrip").style.flex = `0 0 ${w}px`; },
    }),
  ];

  // Remembered sizes: now, again when the finished screen is put on show (a
  // hidden pane has no width to measure, so the script/video one can only be set
  // there), and whenever the window itself changes size -- two of the three
  // ceilings are read off the window, and a size that no longer fits inside it
  // has to come back in.
  makeGrip({
    el: $("gripTimeline"), axis: "y", key: STRIP_KEY,
    read: () => $("timeline").offsetHeight,
    limits: () => (stripUp() ? stripLimits() : null),
    apply: setStripHeight,
  });
  function fitLayout() { for (const put of layoutFits) put(); }
  // A window being dragged sends resize events faster than the screen is redrawn,
  // and every one of them would read three sizes and write three styles. One pass
  // per frame is all a redraw can show.
  let fitQueued = false;

  // Everything that listens outside the strip: the keyboard, the observer that
  // re-measures the track, the window resize that puts the remembered pane
  // sizes back, the draft, and the player (so a draft plays its kept parts
  // only). The page calls this once.
  function attach() {
    document.addEventListener("keydown", onDoneKeydown);
    // The speed menu shuts on a press anywhere but on its button or itself,
    // and on Escape, as the page's other menus do.
    document.addEventListener("click", (e) => {
      if (!e.target || !e.target.closest || !e.target.closest(".tl-spd")) showSpeedMenu(false);
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") showSpeedMenu(false); });
    // The scale is measured from the track's width, so a window resized (or, later,
    // a pane dragged) has to be measured again -- otherwise the drawing keeps the
    // old width's scale.
    // A width of zero is not a width: the strip can be measured while it is hidden,
    // and drawing to it would freeze the scale at its floor for good.
    new ResizeObserver(() => {
      const track = $("timelineTrack");
      if (track && track.clientWidth && track.clientWidth !== timelineRoom) drawTimelineTrack();
    }).observe($("timeline"));
    fitLayout();
    window.addEventListener("resize", () => {
      if (fitQueued) return;
      fitQueued = true;
      requestAnimationFrame(() => { fitQueued = false; fitLayout(); });
    });
    // A finished job owns the strip; otherwise a draft coming, changing or
    // going redraws it.
    onDraftChange(() => {
      if (mode === "job") return;
      if (getDraft() || draftWanted || erase) renderDraft();
      else renderTimeline([], 0);
    });
    for (const v of videos()) v.addEventListener("play", onVideoPlay);
  }

  // What the page reaches in for. The lines are handed back by reference, the
  // way the page held them itself: the subtitle overlay walks them to find the
  // line the video is inside.
  function getLines() { return timelineLines; }
  // The lines have not changed but how they are drawn has -- a style loaded, the
  // eye pressed. Same lines, same length, drawn again.
  function redraw() { renderTimeline(timelineLines, timelineDuration); }
  // A new job starts at its own beginning and at the usual scale, rather than
  // where the last one was scrolled and zoomed to.
  function resetView() { timelineAt = 0; timelineZoom = 1; }

  return { renderTimeline, redraw, drawTimelineTrack, paintTimeline, getLines,
           forgetPictures: () => pictures.clear(),   // the video's sound was written again from outside the strip
           revealTime,
           resetView, fitLayout, attach, showDraft, showErase };
}

/**
 * The loudness of [a, b] seconds of a sound as one filled outline about its
 * middle line, the same above as below (owner, 2026-11-27), a point
 * per value (bars read as a wave only from far off; zoomed in they were
 * blocks): `wave` is {rate, peaks} as app/media_preview.py answers. "" when
 * there is nothing to draw. Drawn into `px` pixels, it is a point a pixel at
 * most: the loudest of each group of values.
 */
export function waveSvg(wave, a, b, px = Infinity) {
  if (!wave || !wave.peaks || !wave.peaks.length) return "";
  const i0 = Math.max(0, Math.floor(a * wave.rate));
  const i1 = Math.min(wave.peaks.length, Math.ceil(b * wave.rate));
  if (i1 <= i0) return "";
  const g = Math.max(1, Math.floor((i1 - i0) / px));
  const n = Math.ceil((i1 - i0) / g);
  let up = "", down = "";
  for (let k = 0; k < n; k++) {
    let top = 0;
    for (let i = i0 + k * g; i < Math.min(i1, i0 + (k + 1) * g); i++) top = Math.max(top, wave.peaks[i]);
    const h = Math.max(1, top * 50);   // silence keeps a thin line
    up += `L${k + 0.5} ${(50 - h).toFixed(1)}`;
    down = `L${k + 0.5} ${(50 + h).toFixed(1)}` + down;
  }
  return `<svg viewBox="0 0 ${n} 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 50${up}L${n} 50${down}z"/></svg>`;
}

function defaultLoadImage(url) {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok({ width: img.naturalWidth });
    img.onerror = fail;
    img.src = url;
  });
}

function defaultFetchJson(url) {
  return fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))));
}
