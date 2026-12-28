// The box over the subtitles, in numbers -- and every word the erase screen
// says that has a number in it. All pure: no page, no fetch, no clock.
//
// Run with: node --test ui/src/eraseArea.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MIN_H, MIN_W, RATE, SETUP_SECONDS, clampArea, toScreen, toVideo,
         videoPerScreen, dragArea, defaultArea, isWhole, estimateSeconds,
         estimateLabel, progressLine, erasePercent, isPackMissing,
         packNeededLine, eraseView, workLength, trimNote, partRange, NO_GPU_SLOWER, noGpuNote, bigBoxNote, CHECK_SHARE_EXTRA,
         rangeLine, cropView } from "./eraseArea.mjs";
import { loadTable, setLanguage } from "./i18n.mjs";

// A portrait clip in a stage wider and shorter than it is: the picture is
// letterboxed down both sides, which is what the conversions have to allow for.
const FRAME = { w: 608, h: 1080 };
const STAGE = { width: 1000, height: 700 };   // the picture: 394 x 700, at x=303

// -- the box stays a box ----------------------------------------------------

test("a box is kept inside the frame", () => {
  assert.deepEqual(clampArea([-40, 200, -10, 300], FRAME.w, FRAME.h), [0, 200, 0, 300]);
  assert.deepEqual(clampArea([900, 2000, 400, 900], FRAME.w, FRAME.h),
                   [900, FRAME.h, 400, FRAME.w]);
});

test("a box too small to hold a line of writing is opened out to one", () => {
  const [y0, y1, x0, x1] = clampArea([500, 505, 100, 110], FRAME.w, FRAME.h);
  assert.equal(y1 - y0, MIN_H);
  assert.equal(x1 - x0, MIN_W);
  // And a box squeezed against the far edge grows the other way rather than
  // out of the frame.
  const bottom = clampArea([FRAME.h - 2, FRAME.h, 0, 60], FRAME.w, FRAME.h);
  assert.equal(bottom[1], FRAME.h);
  assert.equal(bottom[1] - bottom[0], MIN_H);
});

test("the numbers are whole -- the server takes pixels, not fractions", () => {
  assert.deepEqual(clampArea([10.4, 200.6, 5.5, 90.2], FRAME.w, FRAME.h), [10, 201, 6, 90]);
});

// -- frame pixels <-> screen pixels ------------------------------------------

test("the box is drawn against the picture, not the letterbox around it", () => {
  const box = toScreen([540, 648, 0, 608], STAGE, FRAME.w, FRAME.h);
  // The picture is 700 tall and 394 wide, sitting 303 from the left.
  assert.equal(Math.round(box.left), 303);
  assert.equal(Math.round(box.width), 394);
  assert.equal(Math.round(box.top), 350);       // half way down
  assert.equal(Math.round(box.height), 70);     // a tenth of the height
});

test("a box drawn on screen reads back as the same frame pixels", () => {
  const area = [614, 847, 23, 571];             // the real suggestion for clip10
  const back = toVideo(toScreen(area, STAGE, FRAME.w, FRAME.h), STAGE, FRAME.w, FRAME.h);
  for (let i = 0; i < 4; i += 1) {
    assert.ok(Math.abs(back[i] - area[i]) <= 1, `${back} is not ${area}`);
  }
});

test("one screen pixel is worth a known number of frame pixels", () => {
  assert.ok(Math.abs(videoPerScreen(STAGE, FRAME.w, FRAME.h) - FRAME.h / STAGE.height) < 0.01);
  // A stage with nothing in it yet must not divide by zero.
  assert.equal(videoPerScreen({ width: 0, height: 0 }, 0, 0), 1);
});

// -- dragging ----------------------------------------------------------------

test("moving the box keeps its size and stops at the frame's edge", () => {
  const area = [800, 900, 100, 300];
  assert.deepEqual(dragArea(area, "move", 20, -50, FRAME.w, FRAME.h), [750, 850, 120, 320]);
  // Pushed past the bottom, it lands ON the bottom, still 100 tall.
  const far = dragArea(area, "move", 0, 5000, FRAME.w, FRAME.h);
  assert.deepEqual(far, [980, 1080, 100, 300]);
});

test("a corner moves its own two edges", () => {
  const area = [800, 900, 100, 300];
  assert.deepEqual(dragArea(area, "nw", -30, -40, FRAME.w, FRAME.h), [760, 900, 70, 300]);
  assert.deepEqual(dragArea(area, "se", 50, 60, FRAME.w, FRAME.h), [800, 960, 100, 350]);
});

test("a corner dragged past its opposite one does not turn the box inside out", () => {
  const area = [800, 900, 100, 300];
  const flipped = dragArea(area, "nw", 400, 400, FRAME.w, FRAME.h);
  assert.equal(flipped[1] - flipped[0], MIN_H);
  assert.equal(flipped[3] - flipped[2], MIN_W);
  assert.ok(flipped[0] < flipped[1] && flipped[2] < flipped[3]);
});

// -- the box the screen opens with -------------------------------------------

test("with no guess to offer, the box starts where subtitles are", () => {
  const [y0, y1, x0, x1] = defaultArea(FRAME.w, FRAME.h);
  assert.ok(y0 > FRAME.h * 0.7, "not in the bottom part of the frame");
  assert.ok(y1 <= FRAME.h);
  assert.ok(x0 > 0 && x1 < FRAME.w, "not the full width");
  assert.equal(x0, FRAME.w - x1, "not centred");
});

test("the whole frame is the whole frame, near enough", () => {
  assert.equal(isWhole([0, 1080, 0, 608], FRAME.w, FRAME.h), true);
  assert.equal(isWhole([20, 1070, 10, 600], FRAME.w, FRAME.h), true);
  assert.equal(isWhole([614, 847, 23, 571], FRAME.w, FRAME.h), false);
});

// -- the Area card's enlargement (design 5, owner 2026-10-22) ------------------

// The box the app offered for the owner's 720p test clip, and a picture the
// shape of the Area card's at the 1280x800 window: 579 x 80.
const WIDE = { w: 1280, h: 720 };
const BOX = [547, 649, 187, 1088];
const CARD = 579 / 80;
const holds = (c, [y0, y1, x0, x1]) => c.x <= x0 && c.x + c.w >= x1 && c.y <= y0 && c.y + c.h >= y1;
const near = (a, b) => Math.abs(a - b) < 1e-9;

test("the enlargement is the box and a margin round it, in the card's own shape", () => {
  const c = cropView(BOX, WIDE.w, WIDE.h, CARD);
  assert.ok(near(c.w / c.h, CARD), "it fills the picture, no bands");
  assert.ok(holds(c, BOX));
  // 20 px over and under a box on a 720-line frame; wider than that to the
  // sides, which is the card's shape.
  assert.ok(near(BOX[0] - c.y, 20) && near(c.y + c.h - BOX[1], 20));
  assert.ok(BOX[2] - c.x > 20);
  // Centred on the box.
  assert.ok(near(c.x + c.w / 2, (BOX[2] + BOX[3]) / 2));
  // The dotted edge lands on the box itself.
  assert.ok(near(c.x + c.box.left * c.w, BOX[2]) && near(c.y + c.box.top * c.h, BOX[0]));
  assert.ok(near(c.box.width * c.w, BOX[3] - BOX[2]) && near(c.box.height * c.h, BOX[1] - BOX[0]));
});

test("a box against the frame's edge is enlarged from inside the frame", () => {
  const low = [650, 720, 100, 1180];
  const c = cropView(low, WIDE.w, WIDE.h, CARD);
  assert.ok(holds(c, low));
  assert.ok(near(c.y + c.h, WIDE.h), "moved up rather than past the bottom");
  assert.ok(c.x >= 0 && c.x + c.w <= WIDE.w);
  assert.ok(near(c.y + c.box.top * c.h, low[0]));
});

test("a box taller than the card can show is shown whole, centred, with nothing beside it", () => {
  const whole = [0, WIDE.h, 0, WIDE.w];
  const c = cropView(whole, WIDE.w, WIDE.h, CARD);
  assert.ok(holds(c, whole));
  assert.ok(c.x < 0 && near(c.x + c.w / 2, WIDE.w / 2));
  assert.ok(near(c.w / c.h, CARD));
});

// -- what it will cost --------------------------------------------------------

test("the estimate is this computer's rate times the length, plus the setup", () => {
  // Plus the check the eraser runs at the end -- see CHECK_SHARE_EXTRA.
  assert.equal(estimateSeconds(10), Math.round((RATE.mac * 10 + SETUP_SECONDS) * CHECK_SHARE_EXTRA));
  assert.equal(estimateSeconds(10, { windows: true }),
               Math.round((RATE.windows * 10 + SETUP_SECONDS) * CHECK_SHARE_EXTRA));
  // Erasing everywhere costs more than erasing one band.
  assert.ok(estimateSeconds(10, { whole: true }) > estimateSeconds(10));
  // Nothing is promised for a length nobody knows.
  assert.equal(estimateSeconds(0), 0);
  assert.equal(estimateSeconds(NaN), 0);
});

test("the estimate is said in whole minutes, rounded up, or not at all", () => {
  // Named by where it runs, the way the dubbing's choice is (owner, 2026-10-22).
  assert.equal(estimateLabel(estimateSeconds(10)), "Free on this computer · about 10 min");  // 587s
  assert.equal(estimateLabel(61), "Free on this computer · about 2 min");
  assert.equal(estimateLabel(5), "Free on this computer · about 1 min");                     // never "0 min"
  assert.equal(estimateLabel(0), "");
});

// -- the part, as the Erase tab's card and the timeline's bar say it ----------

test("the part is the one kept part's two ends, or the whole video", () => {
  const cut = { duration: 10, ranges: [[2, 8]] };
  assert.equal(partRange(cut), "00:00:02.0 – 00:00:08.0");
  const whole = { duration: 22.08, ranges: null };
  assert.equal(partRange(whole), "00:00:00.0 – 00:00:22.1");
});

// Korean writes a range with a tilde, as the trim bar's does (2026-10-22).
test("in Korean the part's two ends are joined with a tilde", async (t) => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true,
    json: async () => JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8")) });
  await loadTable("ko");
  globalThis.fetch = real;
  setLanguage("ko");
  t.after(() => setLanguage("en"));
  assert.equal(partRange({ duration: 10, ranges: [[2, 8]] }), "00:00:02.0~00:00:08.0");
  assert.equal(rangeLine({ duration: 10, ranges: [[0, 3.4], [7, 10]] }),
    "지울 구간 · 00:00:00.0~00:00:03.4, 00:00:07.0~00:00:10.0");
});

test("several kept parts are counted, and measured all together", () => {
  const cut = { duration: 10, ranges: [[0, 3.4], [6.8, 10]] };
  assert.equal(partRange(cut), "2 parts");
  assert.equal(trimNote(cut), "00:06 of 00:10");
});

test("a video whose length is not known has no part to name", () => {
  for (const source of [null, { duration: 0, ranges: null }, { duration: 0, ranges: [[1, 2]] }]) {
    assert.equal(partRange(source), "");
    assert.equal(rangeLine(source), "");
  }
});

// The video card's line before an erase (design 5, owner 2026-10-22): the
// parts the timeline kept, each with its two ends.
test("the card's line names the whole video, the one part, or every part kept", () => {
  assert.equal(rangeLine({ duration: 10, ranges: null }), "Part to erase · 00:00:00.0 – 00:00:10.0 · Whole video");
  assert.equal(rangeLine({ duration: 10, ranges: [[2, 8]] }), "Part to erase · 00:00:02.0 – 00:00:08.0");
  assert.equal(rangeLine({ duration: 10, ranges: [[0, 3.4], [7, 10]] }),
    "Part to erase · 00:00:00.0 – 00:00:03.4, 00:00:07.0 – 00:00:10.0");
});

test("the running line counts down, and stops promising near the end", () => {
  assert.equal(progressLine(43, 510), "Erasing · 43% · 5 min left");
  assert.equal(progressLine(0, 510), "Erasing · 0% · 9 min left");
  // Under half a minute left, and at the end, it says only how far along it is.
  assert.equal(progressLine(97, 510), "Erasing · 97%");
  assert.equal(progressLine(100, 510), "Finishing up");
  // A length nobody knows leaves the percentage on its own.
  assert.equal(progressLine(50, 0), "Erasing · 50%");
  // Nonsense from the server is still a percentage.
  assert.equal(progressLine(140, 0), "Finishing up");
  assert.equal(progressLine(null, 0), "Erasing · 0%");
});

test("the percentage comes off the eraser's own log line", () => {
  assert.equal(erasePercent(["starting", "progress 3%", "progress 41%"]), 41);
  assert.equal(erasePercent(["separating audio 1/6"]), 0);
  assert.equal(erasePercent([]), 0);
  assert.equal(erasePercent(null), 0);
});

// -- the pack -----------------------------------------------------------------

test("only the app's own pack_missing offers the download", () => {
  assert.equal(isPackMissing({ reason: "pack_missing", status: 409 }), true);
  assert.equal(isPackMissing({ reason: "unknown", status: 500 }), false);
  assert.equal(isPackMissing(null), false);
});

test("the pack line says this computer's own size, in the app's own unit", () => {
  assert.equal(packNeededLine(4400000000), "Erase tool needed · 4.4 GB, once");
  assert.equal(packNeededLine(9300000000), "Erase tool needed · 9.3 GB, once");
  // A catalog that has not been read yet must still make a sentence.
  assert.equal(packNeededLine(0), "Erase tool needed · 0.0 GB, once");
});

// -- which face of the screen is up -------------------------------------------

test("the screen shows the drop zone until there is a video, then the box", () => {
  assert.equal(eraseView({ source: null, job: null }), "drop");
  assert.equal(eraseView({ source: { downloadId: "d1" }, job: null }), "area");
});

test("a job on its way is the running face; one with a video is the result", () => {
  const source = { downloadId: "d1" };
  for (const status of ["queued", "running", "cancelling"]) {
    assert.equal(eraseView({ source, job: { status, done: false } }), "working");
  }
  assert.equal(eraseView({ source, job: { status: "done", done: true } }), "done");
});

test("a job that stopped without a video is a failure, whatever it says", () => {
  const source = { downloadId: "d1" };
  assert.equal(eraseView({ source, job: { status: "error", done: false } }), "failed");
  assert.equal(eraseView({ source, job: { status: "cancelled", done: false } }), "failed");
  // Even "done": with no erased video there is nothing to show under a tab.
  assert.equal(eraseView({ source, job: { status: "done", done: false } }), "failed");
});

// -- the part of the video the erase is actually about ------------------------

test("a cut video is measured by what the cuts kept, not by the file", () => {
  assert.equal(workLength({ duration: 60, ranges: [[5, 15]] }), 10);
  assert.equal(workLength({ duration: 60, ranges: [[5, 15], [20, 25]] }), 15);
  // Nothing cut, no parts worth the name, and no source at all: the whole file.
  assert.equal(workLength({ duration: 60, ranges: null }), 60);
  assert.equal(workLength({ duration: 60 }), 60);
  assert.equal(workLength({ duration: 60, ranges: [] }), 60);
  assert.equal(workLength(null), 0);
  // Which is what the minutes are promised from: a sixth of the video, near
  // enough a sixth of the wait.
  const whole = estimateSeconds(workLength({ duration: 60, ranges: null }));
  const part = estimateSeconds(workLength({ duration: 60, ranges: [[5, 15]] }));
  assert.ok(part < whole / 4, `${part} should be far under ${whole}`);
});

test("the screen says how much of the video is going, and only when some is not", () => {
  assert.equal(trimNote({ duration: 60, ranges: [[5, 15]] }), "00:10 of 01:00");
  assert.equal(trimNote({ duration: 60, ranges: null }), "");
  assert.equal(trimNote(null), "");
  // Nothing to compare against is nothing to say.
  assert.equal(trimNote({ duration: 0, ranges: [[0, 5]] }), "");
});

test("a machine with no GPU is told how much longer it will take", () => {
  // Measured on Windows 2026-09-10: the same 10-second band took 7m25s with an
  // RTX 3080 and 35m22s with the GPU hidden -- 4.8 times.
  const gpu = estimateSeconds(10, { windows: true });
  const cpu = estimateSeconds(10, { windows: true, noGpu: true });
  assert.equal(cpu, Math.round(gpu * NO_GPU_SLOWER));
  assert.ok(cpu > gpu * 4);
  // A Mac does the work on its own chip; the multiplier is Windows-only.
  assert.equal(estimateSeconds(10, { noGpu: true }), estimateSeconds(10));
});

test("the no-GPU warning is shown only to the machine that has none", () => {
  assert.equal(noGpuNote("win-cpu"), "No graphics card found. Erasing will take about 5x longer.");
  assert.equal(noGpuNote("win-gpu"), "");
  assert.equal(noGpuNote("mac"), "");
  assert.equal(noGpuNote(""), "");
});

// --- the box that is offered before the look finishes -----------------------
// The screen used to show nothing at all while the detector read the file --
// a wait with no box in it, and the longer the video the longer the nothing
// (user, 2026-09-10).

test("a big box is called out, a subtitle band is not", () => {
  // The estimate barely follows the box's size, so the minutes alone do not
  // warn anybody: a line does.
  const w = 1920, h = 1080;
  assert.equal(bigBoxNote(defaultArea(w, h), w, h), "", "the band the screen opens with says nothing");
  assert.equal(bigBoxNote([0, h, 0, w], w, h), "Larger area, longer wait.", "the whole frame does");
  // Half the frame is where it starts being worth saying.
  assert.equal(bigBoxNote([0, Math.round(h * 0.55), 0, w], w, h), "Larger area, longer wait.");
  assert.equal(bigBoxNote([0, Math.round(h * 0.40), 0, w], w, h), "");
  assert.equal(bigBoxNote(null, w, h), "", "no box, nothing to say");
  assert.equal(bigBoxNote(defaultArea(w, h), 0, 0), "", "no frame yet, nothing to say");
});

test("the estimate counts the check the eraser runs at the end", () => {
  // Measured on Windows 2026-09-10: 10s with a GPU took 386s to the video and
  // 445s to done -- the 59s difference is the pass that reads the finished
  // frames back for writing the erase missed. Three runs came in 16-24% over
  // the estimate, all in the same direction, because that pass was not in it.
  const base = RATE.windows * 10 + SETUP_SECONDS;
  assert.equal(estimateSeconds(10, { windows: true }), Math.round(base * CHECK_SHARE_EXTRA));
  assert.ok(estimateSeconds(10, { windows: true }) > base, "longer than the erasing alone");
  // Still in proportion for the other two.
  assert.equal(estimateSeconds(10, { windows: true, noGpu: true }),
               Math.round(base * CHECK_SHARE_EXTRA * NO_GPU_SLOWER));
});

test("the Area card's two tips are short and say what to do", async () => {
  const { AREA_TIPS } = await import("./eraseArea.mjs");
  assert.deepEqual(AREA_TIPS, [
    "Fit the box to the subtitles. A bigger box takes longer.",
    "Go to a frame with subtitles, then place the box.",
  ]);
});
