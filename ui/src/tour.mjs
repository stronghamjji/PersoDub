// The feature tour (owner, 2026-11-24, design 5-5 "B"): five features listed
// on the left (#tourItem-0..4) and a moving picture of each on the right
// (#tourScene-0..4), one after another every 4 seconds; a press picks one.
// It opens by itself once per computer, after any
// dialog has gone, and the Feature tour menu item opens it any time.
// Replaces Bangul's first-dubbing walk-through (git history: ui/src/guide.mjs).

import { record as recordStep } from "./events.mjs";

export const TOUR_KEY = "persodub.tour.seen";
const COUNT = 5;
const STEP_MS = 4000;

export const nextIndex = (i, n) => (i + 1) % n;

/**
 * @param {object} deps
 * @param {(id: string) => any} deps.$
 * @param {Storage|null} deps.storage  where "seen" is kept
 * @param {() => boolean} deps.blocked  a dialog is up
 */
export function initTour({ $, storage, blocked, record = recordStep }) {
  let at = 0;
  let timer = null;

  function pick(i) {
    at = i;
    for (let k = 0; k < COUNT; k++) {
      $(`tourItem-${k}`).setAttribute("aria-selected", String(k === i));
      $(`tourScene-${k}`).hidden = k !== i;
    }
    clearInterval(timer);
    timer = setInterval(() => pick(nextIndex(at, COUNT)), STEP_MS);
  }

  function open(auto) {
    // Opened by itself the first time, or asked for from the menu.
    record("tour_shown", { auto: auto === true });
    $("tour").hidden = false;
    pick(0);
    $("tourStart").focus();
  }

  function close() {
    clearInterval(timer);
    $("tour").hidden = true;
  }

  for (let k = 0; k < COUNT; k++) $(`tourItem-${k}`).addEventListener("click", () => pick(k));
  $("tourClose").addEventListener("click", close);
  $("tourStart").addEventListener("click", close);
  $("tour").addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

  function maybeOpenOnce() {
    try { if (storage.getItem(TOUR_KEY) === "1") return; } catch { return; }
    // shortcut: checks once a second rather than watching the page; fine for a one-time window.
    const wait = setInterval(() => {
      if (blocked()) return;
      clearInterval(wait);
      try { storage.setItem(TOUR_KEY, "1"); } catch { /* no storage: it may show again */ }
      open(true);
    }, 1000);
  }

  return { open, maybeOpenOnce };
}
