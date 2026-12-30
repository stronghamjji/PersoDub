// The feature tour (owner, 2026-11-24, design 5-5 "B"): five features listed
// on the left (#tourItem-0..4) and a moving picture of each on the right
// (#tourScene-0..4), one after another every 4 seconds; a press picks one.
// It opens by itself once per computer, after any
// dialog has gone, and the Feature tour menu item opens it any time.
// Replaces Bangul's first-dubbing walk-through (git history: ui/src/guide.mjs).

import { record as recordStep } from "./events.mjs";
import { tabStays } from "./escapeKey.mjs";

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
export function initTour({ $, storage, blocked, record = recordStep, doc = globalThis.document }) {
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

  let opener = null;
  function open(auto) {
    // Opened by itself the first time, or asked for from the menu.
    record("tour_shown", { auto: auto === true });
    opener = doc?.activeElement || null;
    $("tour").hidden = false;
    pick(0);
    $("tourClose").focus();
  }

  function close() {
    clearInterval(timer);
    $("tour").hidden = true;
    opener?.focus?.();
    opener = null;
  }

  // One window with one way out, as every dialog that only closes (2026-12-30): its X, Escape wherever the keyboard
  // is, and a press outside it. Tab goes round its own buttons, not the page behind it.
  for (let k = 0; k < COUNT; k++) $(`tourItem-${k}`).addEventListener("click", () => pick(k));
  $("tourClose").addEventListener("click", close);
  let downOutside = false;
  $("tour").addEventListener("pointerdown", (e) => { downOutside = e.target === $("tour"); });
  $("tour").addEventListener("click", (e) => { if (downOutside && e.target === $("tour")) close(); });
  doc?.addEventListener("keydown", (e) => {
    if ($("tour").hidden) return;
    if (e.key === "Escape") { close(); return; }
    if (e.key !== "Tab") return;
    const stops = [$("tourClose"), ...Array.from({ length: COUNT }, (_, k) => $(`tourItem-${k}`))];
    const to = tabStays(stops.length, stops.indexOf(doc.activeElement), e.shiftKey);
    if (to === null) return;
    e.preventDefault();
    stops[to].focus();
  });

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
