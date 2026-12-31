// What every pick list of the dubbing options does the same way -- the Dubbing
// model's and the Target language's (ui/src/newProject.mjs) and the four
// stages' (ui/src/stagePicker.mjs): where the list sits, and how the keys
// move through it (the Target language's keys are its own, for its search).

/** Under the button, as wide as it (300 to 420 pixels), or over it when the
    screen has no room below -- held there by its bottom edge, so a search
    that shortens the Target language's list leaves it against the button.
    The list is fixed to the screen (app.css .model-pick-list), so the
    options panel's scrolling cannot clip it. `fitWords`: at least as wide as the button and as wide as its longest
    choice, so none wraps (the Text to Speech model's was cut to two lines, 2026-12-30). The width is set before the
    height is measured: a list narrowed after it wrapped taller than the room it was given. */
// The tallest a list grows, up or down: eight lines of Settings' list and its edges, then it scrolls. Taller, Text to
// Speech's languages opened up over the screen's title (2026-12-30).
export const LIST_MAX = 8 * 40 + 14;
export function placeList(list, btn, { fitWords = false } = {}) {
  const r = btn.getBoundingClientRect();
  list.style.left = `${r.left}px`;
  if (fitWords) {
    list.style.width = "max-content";
    list.style.minWidth = `${r.width}px`;
    list.style.maxWidth = `${(globalThis.innerWidth ?? Infinity) - r.left - 8}px`;
  } else list.style.width = `${Math.min(Math.max(r.width, 300), 420)}px`;
  const below = r.bottom + 5;
  const screen = globalThis.innerHeight ?? Infinity;   // none in the tests' stand-in page
  const room = { below: screen - below - 8, above: r.top - 5 - 8 };
  const full = list.offsetHeight, h = Math.min(full, LIST_MAX);
  const under = h <= room.below || (h > room.above && room.below >= room.above);
  // A list longer than the room on either side, or than LIST_MAX, scrolls inside itself, so no option is cut off.
  const space = Math.min(under ? room.below : room.above, LIST_MAX);
  if (full > space) { list.style.maxHeight = `${space}px`; list.style.overflowY = "auto"; }
  if (under) list.style.top = `${below}px`;
  else list.style.bottom = `${screen - r.top + 5}px`;
  list.querySelector?.(".model-opt.on")?.scrollIntoView?.({ block: "nearest" });
}

/** Up and down move between the options that can be chosen; Escape closes
    the list (`close`) and not the dialog under it. The chosen option has the
    focus first. */
/** Up and down on a closed pick open its list, the value left as it is, as a dropdown's did (Windows check, 2026-12-31). */
export function arrowsOpen(btn, isOpen) {
  btn.addEventListener("keydown", (e) => {
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !isOpen()) { e.preventDefault(); btn.click(); }
  });
}

/** Where a typed letter goes: to the first choice whose name starts with the letters typed in a row, either case;
    the same letter again goes on to the next that starts with it. {index, typed}: -1 when no name starts so, and
    what is left of the letters. `at` is the choice that has the focus. */
export function typedChoice(names, typed, at) {
  const starts = (s) => names.flatMap((n, i) => (n.toLocaleLowerCase().startsWith(s.toLocaleLowerCase()) ? [i] : []));
  let hits = starts(typed);
  if (!hits.length) hits = starts(typed = typed.slice(-1));
  return { index: (typed.length > 1 && hits.includes(at) ? at : hits[(hits.indexOf(at) + 1) % hits.length]) ?? -1, typed };
}

/** A letter finds a choice, as it did in the dropdown, in every list of this kind (Windows check, 2026-12-31: the step
    models' and the all-in-one model's lists answered no letter). It moves the focus and picks nothing: with the list
    closed it opens it there, so a key never changes a setting unseen. `el` holds the button and its list. */
export function typeToFind(el, list, open) {
  let typed = "", typedAt = 0;
  el.addEventListener("keydown", (e) => {
    if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey) return;
    typed = e.timeStamp - typedAt > 700 ? e.key : typed + e.key;
    typedAt = e.timeStamp;
    const go = () => {
      if (!list()) return;
      const opts = [...list().querySelectorAll(".model-opt:not([disabled])")];
      const to = typedChoice(opts.map((o) => o.textContent), typed, opts.indexOf(document.activeElement));
      typed = to.typed;
      opts[to.index]?.focus();
    };
    if (list()) go();
    else { open(); setTimeout(go, 0); }   // after the list has given the chosen option the focus (listKeys)
  });
}

export function listKeys(list, close) {
  // A press on what cannot take the focus -- a greyed option, the gap
  // between two -- hands it to the list itself, so Escape still reaches it:
  // the page took it, and the list stayed open (Mac check, 2026-10-22, remark 6).
  list.tabIndex = -1;
  list.addEventListener("keydown", (e) => {
    // Tab and Shift+Tab leave in one press: the focus goes back to the button and the key goes on from there, so the
    // options are the arrows' alone. Tab went through them one by one (Windows check, 2026-12-31).
    if (e.key === "Tab") {
      close();
      return;
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const opts = [...list.querySelectorAll(".model-opt:not([disabled])")];
    let at = opts.indexOf(document.activeElement);
    // From the list itself Up goes to the last option, as Down goes to the first.
    if (at < 0 && e.key === "ArrowUp") at = 0;
    const next = opts[(at + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length];
    if (next) next.focus();
  });
  setTimeout(() => { list.querySelector(".model-opt.on")?.focus?.(); }, 0);
}
