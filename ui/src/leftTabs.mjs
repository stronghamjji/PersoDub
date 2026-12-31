// The left panel's tabs (new-layout mockup, user 2026-09-29), whose row stands
// in the top bar as Perso's buttons and shows Erase and Captions alone (owner,
// 2026-11-25; static/css/app.css). In Home's order (owner, 2026-10-23): Dubbing,
// Erase, Captions (named Burn in subtitles) and Save video. Dubbing and
// Captions each show their own body under the row -- #tabDubbing,
// #tabCaptions -- and hide the others. Erase and Save video run onErase or
// onSave and leave the row as it was: Erase is the way to the erase screen,
// Save video saves the project's video. With no video yet onSave shows Save
// video's own body, #tabSave, a link field (ui/src/app.mjs).
//
// A tab can be locked (an audio project has no picture to erase, caption or
// save): dimmed, its reason on its tip, and a press does nothing.
//
// A new tool is a new tab: a button with data-tab="<name>" in #leftTabs and a
// body with id "tab" + <Name>. Nothing here needs to change for it.
//
// The elements this file touches: #leftTabs, its buttons, and the tab bodies.

const bodyId = (name) => "tab" + name[0].toUpperCase() + name.slice(1);

/**
 * Wire the left panel's tabs to a page.
 *
 * @param {object} deps
 * @param {(id: string) => any} deps.$   the page's getElementById helper
 * @param {() => void} deps.onErase      what the Erase tab does
 * @param {() => void} [deps.onSave]     what the Save video tab does
 * @param {() => boolean} [deps.onCaptions]  true when it took the Burn in
 *        subtitles press itself, and the tab is not shown
 * @returns {{ show: (name: string) => void, current: () => string,
 *             lock: (names: string[], why?: string) => void }}
 */
export function initLeftTabs({ $, onErase, onSave = () => {}, onCaptions = () => false }) {
  const row = $("leftTabs");
  const buttons = [...row.querySelectorAll("[data-tab]")];
  let current = "dubbing";

  function show(name) {
    current = name;
    for (const b of buttons) {
      const on = b.dataset.tab === name;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
      const body = $(bodyId(b.dataset.tab));
      if (body) body.hidden = !on;
    }
  }

  // The tabs named are locked and every other one opens again. aria-disabled
  // rather than disabled: a disabled button shows no tip, and the tip is where
  // `why` is said. One of them on show gives way to Dubbing.
  function lock(names, why = "") {
    for (const b of buttons) {
      const off = names.includes(b.dataset.tab);
      if (off) b.setAttribute("aria-disabled", "true");
      else b.removeAttribute("aria-disabled");
      b.title = off ? why : "";
    }
    if (names.includes(current)) show("dubbing");
  }

  row.addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b || b.getAttribute("aria-disabled") === "true") return;
    // A double-click is one press: its second click found the tool the first one lit and went back to the script
    // (Burn in subtitles pressed twice in a voice's work screen, 2026-12-17).
    if (e.detail > 1) return;
    // The tool that is lit, pressed again, is the way back to the script: the
    // Dubbing tab is in the row but not shown (owner, 2026-11-25). Pressed
    // rather than shown, so the page hears it as that tab's own press.
    if (b.dataset.tab !== "dubbing" && b.classList.contains("on")) {
      buttons.find((x) => x.dataset.tab === "dubbing").click();
      return;
    }
    if (b.dataset.tab === "erase") onErase();
    else if (b.dataset.tab === "save") onSave();
    // true: the page took the press itself (a voice's own script is its subtitles).
    else if (b.dataset.tab === "captions" && onCaptions()) return;
    else show(b.dataset.tab);
  });

  show(current);
  return { show, current: () => current, lock };
}
