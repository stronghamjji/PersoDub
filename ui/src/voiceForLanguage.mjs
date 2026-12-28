// Which local voice model a dubbing language starts on, and the line under the
// language that offers Qwen3-TTS to a computer that has only MOSS-TTS-Nano
// (owner, 2026-11-24). Nothing here touches the page.
//
// English, the language most people dub into first, starts on MOSS: 763 MB to
// download before a first dubbing instead of 4.5 GB. These nine start on Qwen,
// which reads them more naturally; the nine only MOSS speaks start on MOSS.
// Of the three models: a language only OmniVoice speaks starts on OmniVoice, so all 646 of its languages can be picked; one the others speak is theirs unless OmniVoice is picked.
export const QWEN_FIRST = new Set(["ko", "zh", "ja", "fr", "de", "es", "it", "pt", "ru"]);

const stateOf = (rowOf, id) => (rowOf(id) || {}).state;

/** The voice a language starts on. One of the nine starts on MOSS only where
    MOSS is here and Qwen is not, nor downloading: no 4.5 GB before a dubbing.
    A Qwen download stopped (Cancel pauses it) is MOSS again (owner, 2026-11-24). */
export function defaultVoice(code, voices, rowOf) {
  if (!voices.includes("moss") && voices.includes("omnivoice")) return "omnivoice";
  if (!voices.includes("qwen3") || !QWEN_FIRST.has(code)) return "moss";
  const qwen = stateOf(rowOf, "qwen3-tts");
  const mossOnly = stateOf(rowOf, "moss-nano") === "ready" && !["ready", "downloading"].includes(qwen);
  return mossOnly ? "moss" : "qwen3";
}

/** The voice to put on screen: the one the person picked (null: none) on
    every language that has it, else the language's own. A language that
    cannot speak the pick shows its own voice and leaves the pick as it is. */
export function voiceFor({ code, voices, picked, rowOf }) {
  return picked && voices.includes(picked) ? picked : defaultVoice(code, voices, rowOf);
}

/** The Qwen3-TTS row the line under the language offers ({state, progress,
    bytes}), or null: only for the nine, with MOSS here and Qwen not yet. */
export function qwenOffer(code, rowOf) {
  const row = rowOf("qwen3-tts");
  if (!QWEN_FIRST.has(code) || stateOf(rowOf, "moss-nano") !== "ready" || !row || row.state === "ready") return null;
  return { state: row.state, progress: row.progress ?? null, bytes: row.bytes };
}
