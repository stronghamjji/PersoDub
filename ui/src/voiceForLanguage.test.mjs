// Which local voice a dubbing language starts on, and when the line under the
// language offers Qwen3-TTS (owner, 2026-11-24).
//
// Run with: node --test ui/src/voiceForLanguage.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { defaultVoice, voiceFor, qwenOffer } from "./voiceForLanguage.mjs";

const BOTH = ["qwen3", "moss"];
const rows = (qwen, moss) => (id) => ({ "qwen3-tts": qwen && { state: qwen, bytes: 4544000000, progress: 37 },
                                         "moss-nano": moss && { state: moss } })[id] || null;

test("English and the languages only MOSS speaks start on MOSS, whatever is downloaded", () => {
  for (const rowOf of [rows(null, null), rows("ready", "ready"), rows("ready", "not_downloaded")]) {
    assert.equal(defaultVoice("en", BOTH, rowOf), "moss");
    assert.equal(defaultVoice("el", ["moss"], rowOf), "moss");
  }
});

test("the nine start on Qwen, unless MOSS is here and Qwen is not and not on its way", () => {
  assert.equal(defaultVoice("ko", BOTH, rows(null, null)), "qwen3");                 // nothing yet
  assert.equal(defaultVoice("ko", BOTH, rows("not_downloaded", "not_downloaded")), "qwen3");
  assert.equal(defaultVoice("ko", BOTH, rows("ready", "ready")), "qwen3");
  assert.equal(defaultVoice("de", BOTH, rows("not_downloaded", "ready")), "moss");   // MOSS alone
  assert.equal(defaultVoice("ja", BOTH, rows("downloading", "ready")), "qwen3");     // Qwen on its way
  assert.equal(defaultVoice("ja", BOTH, rows("paused", "ready")), "moss");       // Cancel pauses it: MOSS again
});

// OmniVoice's own languages (Finnish, and 626 more) are reached by picking the language alone.
test("a language only OmniVoice speaks starts on OmniVoice; one the others speak never does unless picked", () => {
  const ALL = ["qwen3", "moss", "omnivoice"];
  for (const rowOf of [rows(null, null), rows("ready", "ready"), rows("not_downloaded", "ready")]) {
    assert.equal(defaultVoice("fi", ["omnivoice"], rowOf), "omnivoice");
    assert.equal(defaultVoice("en", ALL, rowOf), "moss");
    assert.equal(defaultVoice("el", ["moss", "omnivoice"], rowOf), "moss");
  }
  assert.equal(defaultVoice("ko", ALL, rows("ready", "ready")), "qwen3");
  const rowOf = rows("ready", "ready");
  assert.equal(voiceFor({ code: "ko", voices: ALL, picked: "omnivoice", rowOf }), "omnivoice");
  assert.equal(voiceFor({ code: "fi", voices: ["omnivoice"], picked: "qwen3", rowOf }), "omnivoice");
  assert.equal(voiceFor({ code: "ko", voices: ALL, picked: "qwen3", rowOf }), "qwen3", "the pick is back where it can speak");
  assert.equal(qwenOffer("fi", rows("not_downloaded", "ready")), null, "Qwen cannot speak it: no offer");
});

test("a voice the person picked comes back on every language that has it, else the language's own", () => {
  const rowOf = rows("ready", "ready");
  assert.equal(voiceFor({ code: "ko", voices: BOTH, picked: "moss", rowOf }), "moss");
  assert.equal(voiceFor({ code: "en", voices: BOTH, picked: "qwen3", rowOf }), "qwen3");
  assert.equal(voiceFor({ code: "el", voices: ["moss"], picked: "qwen3", rowOf }), "moss");
  // Greek put MOSS on screen; the pick is still Qwen, and Korean has it (seen 2026-11-24).
  assert.equal(voiceFor({ code: "ko", voices: BOTH, picked: "qwen3", rowOf }), "qwen3");
  assert.equal(voiceFor({ code: "en", voices: BOTH, picked: null, rowOf }), "moss");
});

test("Qwen is offered under the nine on a computer with MOSS and without Qwen", () => {
  assert.deepEqual(qwenOffer("ko", rows("not_downloaded", "ready")),
                   { state: "not_downloaded", progress: 37, bytes: 4544000000 });
  assert.equal(qwenOffer("ko", rows("downloading", "ready")).state, "downloading");
  assert.equal(qwenOffer("ko", rows("ready", "ready")), null);                       // Qwen is here
  assert.equal(qwenOffer("ko", rows("not_downloaded", "not_downloaded")), null);     // no MOSS either
  assert.equal(qwenOffer("en", rows("not_downloaded", "ready")), null);              // English is MOSS's
  assert.equal(qwenOffer("el", rows("not_downloaded", "ready")), null);              // Qwen cannot
});
