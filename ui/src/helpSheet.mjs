// Bangul's Help: Home's Help opens this window in the app instead of the web
// page (owner, 2026-11-19, the mockup 방울이도움말-시안-1119 with its Korean
// word for word). The features on the left as tabs; on the right Bangul's
// one line in his bubble, then how to do it and what is good to know, with a
// picture of the screen beside them.
//
// The pictures are static/help/<lang>-<key>.jpg (served at /help/<name>,
// app/main.py): Korean or English, English for any other page language. An
// item shows in one column until its picture has loaded, so the words never
// jump; one that does not load takes its frame with it, so a missing picture
// is never a broken one.
//
// The elements this file touches: #helpOverlay (#helpNav, #helpPane,
// #helpSay, #helpCols, #helpAsk, #helpSupport, #helpClose). The foot's links
// to the public guide and FAQ (#helpGuide, #helpFaq) are the page's (ui/src/app.mjs).
// Escape and the backdrop press #helpClose (ui/src/escapeKey.mjs).

/** The items, in order (the English is the key). `again`: the item carries
 * the Feature tour's button (Bangul's guide before). `picture`: there is a picture of its screen.
 * `tipsTitle`: the heading of the second block, where it is not "Good to know". */
export const HELP_ITEMS = [
  { key: "start", name: "Getting started", again: true, picture: true,
    say: "Just put in one video. I'll show you the rest.",
    steps: ["Drop a video file or paste a link", "Pick the dubbing language", 'Press "Start dubbing"'],
    tips: ["When it is done you get the dubbed video, subtitles and audio files.",
           "For a video over 30 minutes, dubbing it in several parts is recommended."] },
  { key: "models", name: "Choose a model", picture: true,
    say: "There are two ways to dub. You can switch for each video.",
    steps: ['Look at "Choose a model" on the Dubbing screen', "Press Step models or All-in-one dubbing model",
            'With the All-in-one dubbing model, check "up to N credits charged" before you start'],
    tips: ["Step models: pick a model for each of the four steps. Models on this computer are free and download once.",
           "All-in-one dubbing model: Perso does the whole dub with credits. Nothing to install.",
           "Translation works with a free ChatGPT account. Just sign in, nothing to download."] },
  { key: "advanced", name: "Advanced", picture: true,
    say: "Not sure? Leave it closed. It dubs at the Fast quality.",
    steps: ['Open "Advanced" under the dubbing language',
            "Set the voice quality, the number of speakers and the original language",
            "Close it again to go back to Fast with the speakers found automatically"],
    tips: ["Set 1 for a single-speaker video.", "Advanced shows only with Step models."] },
  { key: "script", name: "Fix the script", picture: true,
    say: "If a translation sounds off, fix just that line.",
    steps: ["Open the finished project and change the sentence of the line", 'Press "Apply changes"',
            "Only the changed lines get a new voice in the video"],
    tips: ["The other lines stay as they are.", "If a line is cut off before it ends, shorten it, then remake the voice."] },
  { key: "erase", name: "Erase subtitles", picture: true,
    say: "I erase subtitles burned into the video.",
    steps: ["Put in a video and go to a scene where the subtitles show", "Fit the box to the subtitles", 'Press "Erase"'],
    tips: ["A bigger box takes longer.", "Dub the erased video and new subtitles go on cleanly.",
           "The eraser tool downloads once, the first time."] },
  { key: "burn", name: "Burn in subtitles", picture: true,
    say: "Have a subtitle file? I put it on the video.",
    steps: ["Put in a video", "Drop a subtitle file or click to choose one", "Pick a style and burn it in"],
    tips: ["Only subtitle files ending in .srt work."] },
  { key: "save", name: "Download video", picture: true,
    say: "With just a link, the video comes to this computer.",
    steps: ["Paste a video link", "Wait until the whole video is here", "Save it with Download, or go on to dubbing"],
    tips: ["Saved files go to the Downloads folder."] },
  { key: "voice", name: "Text to Speech", picture: true,
    say: "Write some text and I turn it into a voice.",
    steps: ['Press "Text to Speech" in the left menu', "Write or paste your text, then pick a language and a voice",
            'Press "Make all", then save it as MP3 or WAV'],
    tips: ['Press "Put on a video" and the voice goes onto your video right away.',
           "Free voices are made on this computer and never use credits.",
           "A paid voice shows its credits on the button before you press."] },
  { key: "agent", name: "Dub Agent", picture: true,
    say: "You can just say it. Dub Agent presses the buttons for you.",
    steps: ["Install Claude Code or Codex on this computer. Dub Agent works through the Claude Code or Codex you already use.",
            'Press "Dub Agent" in the left menu, or "Ask Dub Agent" at the top', "Type what you want done"],
    // Its own heading, and the examples bare. The first two are Home's Dub
    // Agent chips, word for word; the next three are requests the Dub Agent's
    // tools can do (owner, 2026-11-19).
    tipsTitle: "Try typing this",
    tips: ["Dub every video in this folder into English", "Fix the lines that run over and remake their voices",
           "Line 3 sounds awkward. Make it more natural", "Dub this video into Japanese too",
           "Get just the subtitle file from this video"] },
  { key: "credits", name: "Credits",
    say: "I always tell you before anything uses credits.",
    steps: [],
    tips: ["Models on this computer never use credits.",
           "The All-in-one dubbing model uses your own Perso API key and its credits.",
           'Before a paid dubbing starts you see "up to N credits charged".'] },
  { key: "support", name: "Send feedback",
    say: "Stuck? Ask any time.",
    steps: ['Press "Send feedback" at the bottom of this window', "Write your question", "Press Send"],
    tips: [] },
];

/** The picture of an item's screen for the page's language, or null when the item has none. */
export function helpPicture(key, lang) {
  const item = HELP_ITEMS.find((it) => it.key === key);
  if (!item || !item.picture) return null;
  return `/help/${lang === "ko" ? "ko" : "en"}-${key}.jpg`;
}

/**
 * @param {object} deps
 * @param {(id: string) => any} deps.$
 * @param {(key: string, vars?: object) => string} deps.t
 * @param {() => string} deps.language     the page's language
 * @param {() => void} deps.onGuide        the Feature tour (Help is closed first)
 * @param {(() => void) | null} [deps.onFeedback]  Send feedback (Help is closed first); null hides it
 * @returns {() => void} opens Help on its first item
 */
export function initHelpSheet({ $, t, language, onGuide, onFeedback = null, doc = globalThis.document }) {
  const nav = $("helpNav"), cols = $("helpCols");
  let current = null;   // the key of the item on show
  let tabs = [];        // its buttons, in order
  let figure = null;    // the picture's frame on show, if any
  let before = null;    // what had the keyboard before Help opened

  const el = (tag, className, text) => {
    const n = doc.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const list = (tag, className, lines) => {
    const n = el(tag, className);
    n.append(...lines.map((s) => el("li", "", t(s))));
    return n;
  };

  function close() {
    $("helpOverlay").classList.remove("open");
    try { before?.focus?.(); } catch { /* gone from the page */ }
  }

  function show(key) {
    const item = HELP_ITEMS.find((it) => it.key === key);
    current = key;
    for (const b of tabs) {
      const on = b.getAttribute("data-key") === key;
      b.setAttribute("aria-selected", String(on));
      b.setAttribute("tabindex", on ? "0" : "-1");
    }
    $("helpPane").setAttribute("aria-labelledby", `helpTab-${key}`);
    // Each item starts at its top, not where the last one was scrolled to.
    $("helpPane").scrollTop = 0;
    $("helpSay").textContent = t(item.say);
    const words = el("div", "help-words");
    if (item.steps.length) {
      const block = el("div");
      block.append(el("h3", "", t("How to do it")), list("ol", "help-steps", item.steps));
      words.append(block);
    }
    if (item.tips.length) {
      const tips = el("div");
      tips.append(el("h3", "", t(item.tipsTitle || "Good to know")), list("ul", "help-tips", item.tips));
      words.append(tips);
    }
    if (item.again) {
      const again = el("button", "btn btn-secondary help-again", t("Feature tour"));
      again.type = "button";
      again.id = "helpTour";
      again.addEventListener("click", () => { close(); onGuide(); });
      words.append(again);
    }
    const src = helpPicture(key, language());
    figure = null;
    if (src) {
      const frame = el("figure", "help-shot");
      const img = el("img");
      img.alt = t("{name} screen", { name: t(item.name) });
      // One column, the frame hidden, until the picture is in: then two.
      // Not there: the frame goes and the words keep the whole width.
      img.addEventListener("load", () => { if (figure === frame) cols.classList.remove("help-one"); });
      img.addEventListener("error", () => frame.remove());
      img.src = src;
      frame.append(img);
      figure = frame;
    }
    cols.classList.add("help-one");
    cols.replaceChildren(...(figure ? [words, figure] : [words]));
  }

  // Up and Down (Left and Right too) move along the tabs, round the ends;
  // Home and End go to the ends. The tab moved to is shown at once.
  nav.addEventListener("keydown", (e) => {
    const keys = HELP_ITEMS.map((it) => it.key);
    const at = keys.indexOf(current);
    const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: keys.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const key = keys[(to + keys.length) % keys.length];
    show(key);
    tabs[keys.indexOf(key)].focus();
  });

  // Send feedback is there only when the page has somewhere to send it.
  if (onFeedback) $("helpSupport").addEventListener("click", () => { close(); onFeedback(); });
  else $("helpAsk").hidden = $("helpSupport").hidden = true;
  $("helpOverlay").addEventListener("dismiss", close);

  return function openHelp() {
    before = doc.activeElement;
    // The tabs are written at each open, in the page's language of the moment.
    tabs = HELP_ITEMS.map((it) => {
      const b = el("button", "help-tab", t(it.name));
      b.type = "button";
      b.id = `helpTab-${it.key}`;
      b.setAttribute("role", "tab");
      b.setAttribute("data-key", it.key);
      b.setAttribute("aria-controls", "helpPane");
      b.addEventListener("click", () => show(it.key));
      return b;
    });
    nav.replaceChildren(...tabs);
    show(HELP_ITEMS[0].key);
    $("helpOverlay").classList.add("open");
    tabs[0].focus();
  };
}
