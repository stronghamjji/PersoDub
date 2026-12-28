// Step models has two faces on the dubbing setup screen (design 5.2):
// Default dubs with the Fast voice quality; Advanced shows the quality, the
// speaker count and the original language. The step models are in sight on
// both (owner, 2026-12-23), so they tell neither face from the other. A new
// project always starts on Default, after a restart too: opening Advanced is
// not kept (owner, 2026-12-01).
//
// Nothing here touches the page or the network.

// The choices whose value can tell Default from Advanced: the ones only
// Advanced shows.
const COMPARED = ["quality"];

/** What a new project starts on, under the person's own picks. Speech-to-text is Whisper, on this computer: no
    credits nobody agreed to. The translator is ChatGPT on a
    computer signed in to it, else Hunyuan, downloaded at Start when it is not
    here, so no script goes to ChatGPT without a sign-in and no sign-in window
    stops a dubbing (owner, 2026-11-24). The voice is the dubbing language's
    own (ui/src/voiceForLanguage.mjs), so it is not one of them (2026-11-24). */
export function basicChoices({ chatgptSignedIn }) {
  return { sep: "local", stt: "local",
           translator: chatgptSignedIn ? "chatgpt" : "hunyuan", quality: "fast" };
}

/** Which face choices handed in start on (Add language, Back from Out of
    credits): Advanced when one of them is not Default's, so the job's own
    High quality is in sight, else Default. */
export function startPreset({ remembered, basic }) {
  return COMPARED.some((k) => remembered[k] !== undefined && remembered[k] !== basic[k]) ? "advanced" : "basic";
}
