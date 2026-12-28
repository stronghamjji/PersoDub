// Run with: node --test ui/src/keptDrafts.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readKept, keepDraft, keepFetched, dropKept, draftMark } from "./keptDrafts.mjs";

function storage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
}

const DRAFT = { downloadId: "0a1b2c3d", name: "street-food.mp4", duration: 52.6, videoUrl: "/v",
                onTimeline: true, ranges: [[0, 20], [31.6, 52.6]], ratio: "9:16" };

test("a kept draft is its video, its name, its length, its cuts, its shape and its tab", () => {
  const s = storage();
  assert.deepEqual(readKept(s), []);
  const kept = keepDraft(s, { ...DRAFT, tab: "erase" }, undefined, 1000);
  // `at`: when it was kept, which Home sorts its card by (owner, 2026-12-03).
  assert.deepEqual(kept, [{ downloadId: "0a1b2c3d", name: "street-food.mp4", duration: 52.6,
                            ranges: [[0, 20], [31.6, 52.6]], ratio: "9:16", tab: "erase", at: 1000 }]);
  // Read back the same from storage, as the next launch reads it.
  assert.deepEqual(readKept(s), kept);
});

// Home draws an audio draft's card without a video frame, so the mark is kept.
test("an audio draft is kept as audio, and a video draft is kept with no mark", () => {
  const s = storage();
  const kept = keepDraft(s, { ...DRAFT, name: "talk.wav", media: "audio", tab: "dubbing" });
  assert.equal(kept[0].media, "audio");
  assert.equal(readKept(s)[0].media, "audio");
  assert.equal("media" in keepDraft(storage(), { ...DRAFT, media: "video" })[0], false);
  assert.equal(draftMark({ ...DRAFT, media: "audio" }), draftMark(DRAFT), "the kind is not a change to the cuts");
});

// The tab says what the draft was being made into (2026-10-21). One kept
// before there was a tab, or with any other, was on Dubbing -- one left on
// Separate audio too, now that it is no tool of its own (owner, 2026-10-23).
test("a draft's tab is Dubbing or Erase; none or any other is Dubbing", () => {
  const tabOf = (tab) => keepDraft(storage(), { ...DRAFT, tab })[0].tab;
  assert.equal(tabOf("audio"), "dubbing");
  assert.equal(tabOf("erase"), "erase");
  assert.equal(tabOf(undefined), "dubbing");
  assert.equal(tabOf("captions"), "dubbing");
  const old = readKept(storage({ "persodub.drafts": JSON.stringify([{ downloadId: "0a1b2c3d", name: "x", duration: 10 }]) }));
  assert.equal(old[0].tab, "dubbing");
  assert.equal(draftMark({ ...DRAFT, tab: "erase" }), draftMark(DRAFT), "a tab is not a change to the cuts");
});

// Checklist B21 (2026-11-29): Whisper picked for a draft came back as Perso
// after a restart; the draft keeps its own choices, words only.
test("a draft keeps the choices made for it, and reads back only words", () => {
  const s = storage();
  keepDraft(s, { ...DRAFT, choices: { stt: "local", translator: "hunyuan", quality: "high", target: "ja", bad: 3 } });
  assert.deepEqual(readKept(s)[0].choices, { stt: "local", translator: "hunyuan", quality: "high", target: "ja" });
  assert.equal(Object.hasOwn(keepDraft(storage(), DRAFT)[0], "choices"), false, "none made, none kept");
});

test("keeping the same draft again moves it to the front with its new cuts; another is added", () => {
  const s = storage();
  keepDraft(s, DRAFT);
  keepDraft(s, { ...DRAFT, downloadId: "ffffffff", name: "b.mp4", ranges: [[0, 52.6]] });
  const kept = keepDraft(s, { ...DRAFT, ranges: [[0, 10]] });
  assert.deepEqual(kept.map((k) => k.downloadId), ["0a1b2c3d", "ffffffff"]);
  assert.deepEqual(kept[0].ranges, [[0, 10]]);
});

test("a dubbed or deleted draft is let go, and the others stay", () => {
  const s = storage();
  keepDraft(s, DRAFT);
  keepDraft(s, { ...DRAFT, downloadId: "ffffffff" });
  assert.deepEqual(dropKept(s, "0a1b2c3d").map((k) => k.downloadId), ["ffffffff"]);
  assert.deepEqual(readKept(s).map((k) => k.downloadId), ["ffffffff"]);
});

test("what cannot be a draft is not kept, and damaged storage reads as nothing", () => {
  const s = storage();
  assert.deepEqual(keepDraft(s, { name: "no video yet" }), []);
  assert.deepEqual(keepDraft(s, { ...DRAFT, downloadId: "../../etc" }), []);
  assert.deepEqual(readKept(storage({ "persodub.drafts": "{not json" })), []);
  assert.deepEqual(readKept(storage({ "persodub.drafts": '{"a":1}' })), []);
  // Cuts that make no sense come back as the whole video.
  const odd = readKept(storage({ "persodub.drafts":
    JSON.stringify([{ downloadId: "0a1b2c3d", name: "x", duration: 10, ranges: "all" }]) }));
  assert.deepEqual(odd[0].ranges, [[0, 10]]);
  assert.equal(odd[0].ratio, "original");
});

test("a draft's mark changes with its cuts and its canvas, and with nothing else", () => {
  const mark = draftMark(DRAFT);
  assert.equal(draftMark({ ...DRAFT, name: "other.mp4", videoUrl: "/x" }), mark);
  assert.notEqual(draftMark({ ...DRAFT, ranges: [[0, 1]] }), mark);
  assert.notEqual(draftMark({ ...DRAFT, ratio: "1:1" }), mark);
  assert.equal(draftMark(null), "");
});

test("only the newest twelve are kept", () => {
  const s = storage();
  for (let i = 0; i < 15; i++) keepDraft(s, { ...DRAFT, downloadId: i.toString(16).padStart(8, "0") });
  const kept = readKept(s);
  assert.equal(kept.length, 12);
  assert.equal(kept[0].downloadId, "0000000e");
});

// A link a user's Claude fetched sat in the holding folder and Home showed nothing of it (checklist J15, J108).
test("a video Claude fetched is kept as a whole draft on Dubbing, and one already kept stays as it was", () => {
  const s = storage();
  const video = { id: "9f8e7d6c", title: "Me at the zoo", duration_sec: 19 };
  const kept = keepFetched(s, video, undefined, 2000);
  assert.deepEqual(kept, [{ downloadId: "9f8e7d6c", name: "Me at the zoo", duration: 19,
                            ranges: [[0, 19]], ratio: "original", tab: "dubbing", at: 2000 }]);
  assert.deepEqual(readKept(s), kept);
  // The person cut it since: told of the same video again, the draft is theirs.
  const cut = keepDraft(s, { ...kept[0], ranges: [[0, 5]] }, kept, 3000);
  assert.equal(keepFetched(s, video, cut, 4000), cut);
  assert.equal(keepFetched(s, { id: "not an id", title: "x", duration_sec: 1 }, cut, 4000), cut);
});
