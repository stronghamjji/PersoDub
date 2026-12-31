// The tools a Home card's video went through, beside the open job's name
// (ui/src/stepsBar.mjs; owner, 2026-11-27).
import test from "node:test";
import assert from "node:assert/strict";
import { stepsHtml, toolsCrowd } from "./stepsBar.mjs";

test("the tools give up their words when the open step cannot be seen, and not before", () => {
  assert.equal(toolsCrowd({ stepsRoom: 0, openStep: 70 }), true, "Portuguese at 1030");
  assert.equal(toolsCrowd({ stepsRoom: 44, openStep: 70 }), true, "the open step is cut");
  assert.equal(toolsCrowd({ stepsRoom: 184, openStep: 70 }), false, "other steps are a wheel away");
  assert.equal(toolsCrowd({ stepsRoom: 0, openStep: 0 }), false, "a project of one step has no steps to show");
  assert.equal(toolsCrowd({ stepsRoom: 0, openStep: 0, nameRoom: 22, name: 124 }), true, "the project's name is cut (Spanish at 960)");
  assert.equal(toolsCrowd({ stepsRoom: 0, openStep: 0, nameRoom: 124, name: 124 }), false, "the name fits");
});

const langName = (code) => (code ? ({ en: "English" })[code] || code.toUpperCase() : null);
// Newest first, as GET /api/dub/jobs lists them; the later ones name the first.
const RUN = [
  { id: "c3", kind: "captions", project_id: "e1" },
  { id: "d2", language: "English", language_code: "en", project_id: "e1" },
  { id: "e1", kind: "erase" },
  { id: "x9", kind: "erase" },
];

test("a card of several tools shows each in the order used, the open one lit, each a way to it", () => {
  const html = stepsHtml("d2", RUN, langName);
  const steps = [...html.matchAll(/<button class="topbar-step( on)?" type="button" id="topbarStep-(\w+)" data-press="topbar_step_\w+" data-job="\w+">([^<]+)</g)]
    .map((m) => [m[2], m[3], !!m[1]]);
  // Recorded under the tool, not the job's id: an id is a name nobody can count (topbar_step_<id>).
  assert.deepEqual([...html.matchAll(/data-press="(\w+)"/g)].map((m) => m[1]), ["topbar_step_erase", "topbar_step_dub", "topbar_step_captions"]);
  assert.deepEqual(steps, [["e1", "Erase subtitles", false], ["d2", "Dubbing · English", true], ["c3", "Burn in subtitles", false]]);
  assert.match(html, /<\/button><span class="topbar-step-sep" aria-hidden="true">›<\/span><button/);
});

test("a card of one tool, a job on no card and nothing open show nothing", () => {
  assert.equal(stepsHtml("x9", RUN, langName), "");
  assert.equal(stepsHtml("zz", RUN, langName), "");
  assert.equal(stepsHtml(null, RUN, langName), "");
  // Two languages of one dubbing are one tool: + Add language's row says them.
  assert.equal(stepsHtml("b", [{ id: "b", project_id: "a", language_code: "en" }, { id: "a", language_code: "ko" }], langName), "");
});
