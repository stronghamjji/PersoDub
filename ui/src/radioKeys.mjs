// The arrow keys on a row of choices, for the whole page: a role="radiogroup"
// -- Free | High quality on the dubbing and Text to Speech screens, MP3 | WAV
// in the download window -- is told to a screen reader as one the arrows move
// along, and each answered Space and Enter only (checklist B83, 2026-12-20).
// An arrow goes to the next choice and picks it, round the ends; Home and End
// go to the ends, as on the Settings tabs (ui/src/settingsDialog.mjs). Tab
// still stops on every choice, as it did.
import { keyPress } from "./events.mjs";

/** The choice an arrow, Home or End goes to from the `at`-th of `count`, or null: another key, or not on one. */
export function arrowTo(key, at, count) {
  const to = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: count - 1 }[key];
  return to === undefined || at < 0 ? null : (to + count) % count;
}

export function initRadioKeys({ doc = document, pressed = keyPress } = {}) {
  doc.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !e.target || !e.target.closest) return;
    const from = e.target.closest('[role="radio"]');
    const group = from && from.closest('[role="radiogroup"]');
    if (!group) return;
    const all = [...group.querySelectorAll('[role="radio"]')].filter((r) => !r.disabled);
    const to = arrowTo(e.key, all.indexOf(from), all.length);
    if (to === null) return;
    e.preventDefault();   // the arrows scroll the page otherwise
    if (all[to] === from) return;
    // The keyboard goes along first: a row drawn again when it is picked (the download window's) keeps it there.
    all[to].focus();
    // Charted as the press it stands for: the click() is the code's (ui/src/events.mjs).
    pressed(all[to]);
    all[to].click();
  });
}
