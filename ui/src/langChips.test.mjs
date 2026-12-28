// The quick language buttons and the several-targets helpers.
//
// Run with: node --test ui/src/langChips.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { quickLanguages, toggleTarget, otherLanguageForms } from "./langChips.mjs";
import { LANGUAGES } from "./dubApi.mjs";

test("quickLanguages: the six, in the set order, the ones the list has", () => {
  assert.deepEqual(quickLanguages(["en", "ja", "ko"], "local"), ["en", "ja"]);
  assert.deepEqual(quickLanguages(["id", "zh", "pt", "es", "ja", "en", "ko"], "local"),
                   ["en", "ja", "es", "pt", "zh", "id"]);
});

test("quickLanguages: a Perso list names Spanish only by its regions, so the first region stands for it", () => {
  assert.deepEqual(quickLanguages(["en", "es-MX", "es-ES", "ja"], "perso"), ["en", "ja", "es-MX"]);
  assert.deepEqual(quickLanguages(["es-MX"], "local"), [], "this computer's list has no regions");
});

test("toggleTarget adds a language, takes one away, and never takes the last", () => {
  assert.deepEqual(toggleTarget(["en"], "en"), ["en"]);
  assert.deepEqual(toggleTarget(["en"], "ja"), ["en", "ja"]);
  assert.deepEqual(toggleTarget(["en", "ja"], "en"), ["ja"]);
  const list = ["en"];
  toggleTarget(list, "ja");
  assert.deepEqual(list, ["en"], "the list given is left alone");
});

test("otherLanguageForms: one form for each language after the first, in the first's project, taking its transcript", () => {
  const opts = { downloadId: "d1", sourceLang: "", targetLang: "en", languages: LANGUAGES };
  const forms = otherLanguageForms(opts, ["en", "ja", "es"], "job1").map((n) => n.form());
  assert.deepEqual(forms.map((fd) => fd.get("language_code")), ["ja", "es"]);
  assert.deepEqual(forms.map((fd) => [fd.get("project_id"), fd.get("transcript_from")]),
                   [["job1", "job1"], ["job1", "job1"]]);
  assert.deepEqual(otherLanguageForms(opts, ["en"], "job1"), []);
});

test("otherLanguageForms: a project already named (Add language) stays the project", () => {
  const forms = otherLanguageForms({ downloadId: "d1", languages: LANGUAGES, projectId: "ko123456" }, ["en", "ja"], "job1").map((n) => n.form());
  assert.equal(forms[0].get("project_id"), "ko123456");
  assert.equal(forms[0].get("transcript_from"), "job1");
});

test("otherLanguageForms: each language can have its own Perso model", () => {
  const forms = otherLanguageForms({ downloadId: "d1", dubMode: "perso", languages: LANGUAGES, persoModel: "ORIOLE" },
                                   ["en", "ja", "es"], "job1", (id) => (id === "ja" ? "LINNET_4_LITE" : null)).map((n) => n.form());
  assert.deepEqual(forms.map((fd) => fd.get("perso_model")), ["LINNET_4_LITE", null]);
});

// Checklist C104: the first's voice and translator are not handed on.
test("otherLanguageForms: each language is sent with its own voice and translator", () => {
  const opts = { downloadId: "d1", languages: LANGUAGES, ttsEngine: "qwen3", translateEngine: "hunyuan" };
  const own = { ja: { ttsEngine: "qwen3", translateEngine: "hunyuan" }, en: { ttsEngine: "moss", translateEngine: "chatgpt" } };
  const forms = otherLanguageForms(opts, ["ko", "ja", "en"], "job1", () => null, (id) => own[id]).map((n) => n.form());
  assert.deepEqual(forms.map((fd) => [fd.get("tts_engine"), fd.get("translate_engine")]), [["qwen3", "hunyuan"], ["moss", "chatgpt"]]);
});

// Final review I2: a language that cannot be built (the source language picked
// as a target) is that language's failure alone, met when its form is made.
test("otherLanguageForms: each form is made on its own, so one that cannot be built stops only itself", () => {
  const next = otherLanguageForms({ downloadId: "d1", sourceLang: "ja", languages: LANGUAGES }, ["en", "ja", "es"], "job1");
  assert.deepEqual(next.map((n) => n.id), ["ja", "es"]);
  assert.throws(() => next[0].form(), /must be different/);
  assert.equal(next[1].form().get("language_code"), "es");
});
