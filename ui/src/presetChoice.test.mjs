// Default or Advanced under Step models: which models a new project starts
// on, and which of the two faces choices handed in start on (design 5.2).
//
// Run with: node --test ui/src/presetChoice.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { basicChoices, startPreset } from "./presetChoice.mjs";

test("basicChoices translates with ChatGPT when signed in, else Hunyuan", () => {
  assert.deepEqual(basicChoices({ chatgptSignedIn: false }),
    { sep: "local", stt: "local", translator: "hunyuan", quality: "fast" });
  assert.equal(basicChoices({ chatgptSignedIn: true }).translator, "chatgpt");
});

test("basicChoices never transcribes with Perso: Whisper, whoever is signed in", () => {
  assert.equal(basicChoices({ chatgptSignedIn: true }).stt, "local");
  assert.equal(basicChoices({ chatgptSignedIn: false }).stt, "local");
});

const basic = basicChoices({ chatgptSignedIn: false });

// Only what Advanced alone shows can tell the faces apart: the step models are
// in sight on both (owner, 2026-12-23).
test("startPreset: a High quality handed in starts in advanced; a step model that is not Default's does not", () => {
  assert.equal(startPreset({ remembered: { quality: "high" }, basic }), "advanced");
  for (const remembered of [{ sep: "roformer" }, { translator: "gemini" }, { sep: "roformer", translator: "gemini", quality: "fast" }]) {
    assert.equal(startPreset({ remembered, basic }), "basic", JSON.stringify(remembered));
  }
});

test("startPreset: nothing remembered, or the same as basic, starts in basic", () => {
  assert.equal(startPreset({ remembered: {}, basic }), "basic");
  assert.equal(startPreset({ remembered: { sep: "local", quality: "fast" }, basic }), "basic");
  // Nor the target language, the speaker count or the Perso model.
  assert.equal(startPreset({ remembered: { target: "ko", speakers: "2", persoModel: "WREN" }, basic }), "basic");
});

// Speech-to-text is a step like the others (design 5.2), in sight on its
// field: Perso's handed in opens nothing.
test("startPreset: a speech-to-text that is not Default's starts in basic, as Default's does", () => {
  assert.equal(startPreset({ remembered: { stt: "perso" }, basic }), "basic");
  assert.equal(startPreset({ remembered: { stt: "local" }, basic }), "basic");
  assert.equal(startPreset({ remembered: { stt: "perso", quality: "high" }, basic }), "advanced");
});
