// The Before dubbing card's Choose a model, run in the page itself:
// ui/src/app.mjs on the stand-in browser of ui/testlib/stubDom.mjs. Pressing
// the all-in-one half puts the four step fields and Advanced options out of
// sight; Step models brings back what was chosen for this computer
// (owner, 2026-10-22; the fields under the switch, owner, 2026-12-23). And the Video card's Replace and Remove. The server
// has not answered anything.
//
// One page per process: app.mjs runs once, at the import below.
//
// Run with: node --test ui/src/dubbingPrep.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { installStubDom } from "../testlib/stubDom.mjs";
import { getDraft, setDraft } from "./draft.mjs";

const page = installStubDom(readFileSync(new URL("../../static/index.html", import.meta.url), "utf8"));
await import("./app.mjs");
await sleep(300);
const $ = (id) => document.getElementById(id);
const STAGES = ["sepSelect", "sttSelect", "translateSelect", "voiceSelect", "qualitySelect"];
const HINTS = ["sepHint", "sttHint", "translateHint", "voiceHint", "qualityHint"];

test("the all-in-one half puts the step fields and the stage rows out of sight, their choices kept, and Step models brings them back as they were", () => {
  const local = Object.fromEntries(STAGES.map((id) => [id, $(id).value]));
  const said = Object.fromEntries(HINTS.map((id) => [id, $(id).textContent]));
  assert.equal($("sepHint").textContent, "Runs on this computer, free.\nFor accuracy, use the Perso API.");
  assert.equal($("qualityHint").textContent, "Fast · One take per line");
  // The halves are named by what each lets a person pick, and no line under them says more (owner, 2026-12-24).
  assert.deepEqual([$("dubModeLocal").textContent, $("dubModePerso").textContent], ["Step models", "All-in-one dubbing model"]);
  assert.equal($("dubModeHint"), null, "no hint line under the switch");
  assert.equal($("stepModels").hidden, false);

  $("dubModePerso").click();
  assert.equal($("dubModeSelect").value, "perso");
  assert.equal($("dubModePerso").getAttribute("aria-checked"), "true");
  // Perso does every step, so none is shown (owner, 2026-12-01): no step field, no toggle, no rows.
  assert.equal($("stepModels").hidden, true);
  assert.equal($("advancedBody").hidden, true);
  assert.equal($("advancedToggle").hidden, true);
  for (const id of STAGES) assert.equal($(id).disabled, true, `${id} cannot be reached`);
  // The choices made for this computer are still the dropdowns' values.
  assert.deepEqual(Object.fromEntries(STAGES.map((id) => [id, $(id).value])), local);

  $("dubModeLocal").click();
  assert.equal($("dubModeSelect").value, "local");
  assert.equal($("stepModels").hidden, false);
  assert.deepEqual(Object.fromEntries(HINTS.map((id) => [id, $(id).textContent])), said);
  for (const id of STAGES) assert.equal($(id).disabled, false, `${id} is live again`);
  assert.deepEqual(Object.fromEntries(STAGES.map((id) => [id, $(id).value])), local);
});

// Replace opens the very picker the Import block opens; Remove asks "Delete
// this draft?" as the Home card's Delete does, and yes leaves the empty
// project: the Import block, New project on the top bar, nothing to export,
// and no Draft card kept for Home (owner, 2026-10-22).
test("Replace opens the Import block's picker, and Remove asks first and leaves the empty project", () => {
  let picked = 0;
  $("draftFileInput").addEventListener("click", () => { picked += 1; });
  $("dubbingZone").click();
  assert.equal(picked, 1, "the Import block's picker");
  setDraft({ downloadId: "abcdef12", name: "street.mp4", duration: 24, videoUrl: "/v" });
  assert.equal($("draftSetup").hidden, false);
  assert.equal($("topbarTitle").textContent, "street");
  const kept = () => JSON.parse(localStorage.getItem("persodub.drafts") || "[]").map((k) => k.downloadId);
  assert.deepEqual(kept(), ["abcdef12"]);
  $("draftReplaceBtn").click();
  assert.equal(picked, 2, "Replace opens the same one");

  $("draftRemoveBtn").click();
  assert.ok($("deleteOverlay").classList.contains("open"));
  assert.equal($("deleteTitle").textContent, "Delete this draft?");
  $("deleteCancelBtn").click();
  assert.equal(getDraft().downloadId, "abcdef12", "No keeps it");

  $("draftRemoveBtn").click();
  $("deleteConfirmBtn").click();
  assert.equal(getDraft(), null);
  assert.ok(!$("deleteOverlay").classList.contains("open"));
  assert.equal($("draftSetup").hidden, true);
  assert.equal($("dubbingImport").hidden, false);
  assert.equal(document.body.dataset.screen, "done");
  assert.equal($("topbarTitle").textContent, "New project");
  assert.equal($("exportBtn").disabled, true);
  assert.deepEqual(kept(), []);
});

// The four step models stand under the switch, in the card from the start
// (owner, 2026-12-23); under them the card opens on Default, and opening the
// Advanced options toggle shows the three rows that are no step's model, with
// what the picks still have to download over them (design 5.2; owner, 2026-11-18).
test("Before dubbing shows the four step fields under the switch, and the Advanced options toggle opens the quality, the speaker count and the original language", () => {
  assert.equal($("advancedBtn"), null, "no fold button on the page");
  setDraft({ downloadId: "fedcba21", name: "steps.mp4", duration: 24, videoUrl: "/v" });
  assert.equal($("draftSetup").hidden, false);
  for (const id of ["langGrid", "advancedToggle", "basicSummary", "advancedBody"]) {
    assert.equal($(id).parentElement, $("draftOptionsSlot"), `${id} is in the card`);
  }
  // The four stages go with the languages (ui/src/indexHtml.test.mjs pins
  // where), each a button in its select's place (ui/src/stagePicker.test.mjs)
  // that says its step before its model.
  assert.equal($("stepModels").hidden, false, "in sight with Advanced closed");
  for (const id of ["sepSelect", "sttSelect", "translateSelect", "voiceSelect"]) assert.equal($(id).hidden, true, id);
  assert.equal($("advancedToggle").hidden, false);
  assert.equal($("advancedToggle").getAttribute("aria-expanded"), "false");
  assert.equal($("advancedBody").hidden, true, "the rows are out of sight under Default");
  // The box offers ChatGPT's sign-in while nobody is signed in and the
  // Translation field says ChatGPT or its stand-in, Hunyuan.
  assert.equal($("translateSelect").value, "chatgpt");
  assert.equal($("basicSummary").hidden, false);
  $("advancedToggle").click();
  assert.equal($("advancedToggle").getAttribute("aria-expanded"), "true");
  assert.equal($("advancedBody").hidden, false, "the rows are in sight");
  assert.equal($("stepModels").hidden, false, "and the step fields stay");
  // The rows are on show: the count a field, the two picks the app's own button in their select's place (ui/src/plainPick.mjs).
  assert.equal($("numSpeakers").hidden, false);
  for (const id of ["qualitySelect", "sourceLangSelect"]) assert.equal($(id).hidden, true, id);
});

// The top row is Choose a model, 모델 선택 (owner, 2026-10-22, remark 2 나),
// and under Perso's model the count reads N supported languages, one unit.
test("the top row is Choose a model, and the line under Perso's model says its supported languages", () => {
  assert.equal($("dubModeLabel").textContent, "Choose a model");
  $("dubModePerso").click();
  assert.equal($("persoModelRow").hidden, false);
  // Linnet 4 Lite until Perso's list answers, with the ten languages shown till then.
  assert.equal($("persoModelHint").textContent, "0.24 credits per second · 10\u00a0supported\u00a0languages");
  $("dubModeLocal").click();
  assert.equal($("persoModelRow").hidden, true);
});

test.after(() => page.restore());
