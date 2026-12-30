// A plain <select> of the Settings window, drawn the way the dubbing options
// draw theirs (ui/src/stagePicker.mjs): a button naming the choice and,
// pressed, the list of every choice in the app's own colours, under the
// button and as wide as it. The system's own menu came up grey, wider than
// the field and to its left (owner, 2026-12-29).
//
// The <select> stays the value. Hidden, it keeps every listener the page
// hangs on it, and a pick sets it and fires its change, as the dropdown did.
import { placeList, listKeys, arrowsOpen } from "./pickList.mjs";

/** What the button and the list show, from the <select>: {name, options: [{value, name, on, disabled}]}. */
export function pickView(sel) {
  const options = [...sel.options].map((o) => ({ value: o.value, name: o.textContent, on: o.value === sel.value, disabled: !!o.disabled }));
  return { name: (options.find((o) => o.on) || options[0] || { name: "" }).name, options };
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

/**
 * Put a button in place of each <select>.
 * @param {HTMLSelectElement[]} selects
 * @returns {{ paint: () => void }}  paint: the buttons again, after a value set without a change event
 */
export function initPlainPicks(selects) {
  const picks = selects.map((sel) => {
    const box = document.createElement("div");
    box.className = "model-pick";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `${sel.id}Btn`;
    btn.className = "model-pick-btn";
    btn.setAttribute("aria-haspopup", "listbox");
    // The field's own label names the button, as it named the dropdown.
    const label = document.querySelector(`label[for="${sel.id}"]`);
    if (label) {
      label.id ||= `${sel.id}Label`;
      btn.setAttribute("aria-labelledby", `${label.id} ${btn.id}`);
    }
    box.appendChild(btn);
    sel.hidden = true;
    sel.after(box);
    const p = { sel, box, btn, list: null };
    btn.addEventListener("click", () => (p.list ? close() : open(p)));
    arrowsOpen(btn, () => !!p.list);
    sel.addEventListener("change", paint);
    // A letter finds a choice, as it did in the dropdown. It moves the focus and picks nothing: with the list
    // closed it opens it there, so a key never changes a setting unseen.
    let typed = "", typedAt = 0;
    box.addEventListener("keydown", (e) => {
      if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey) return;
      typed = e.timeStamp - typedAt > 700 ? e.key : typed + e.key;
      typedAt = e.timeStamp;
      const go = () => {
        if (!p.list) return;
        const opts = [...p.list.querySelectorAll(".model-opt:not([disabled])")];
        const to = typedChoice(opts.map((o) => o.textContent), typed, opts.indexOf(document.activeElement));
        typed = to.typed;
        opts[to.index]?.focus();
      };
      if (p.list) go();
      else { open(p); setTimeout(go, 0); }   // after the list has given the chosen option the focus (pickList.mjs listKeys)
    });
    // Tab carries the focus out past the last choice: an open list with the focus elsewhere answered no key,
    // and Escape then asked about unsaved changes over it (Windows check, 2026-12-30).
    box.addEventListener("focusout", (e) => { if (p.list && !box.contains(e.relatedTarget)) close(); });
    // New options, the greying and the red of a choice still to make reach the button by themselves.
    if (globalThis.MutationObserver) new MutationObserver(paint).observe(sel, { attributes: true, attributeFilter: ["disabled", "class"],
                                                                            childList: true, subtree: true, characterData: true });
    // And a value the code sets without a change event, by value or by place: the dubbing options and the voice
    // screen set theirs so, and a sent inquiry puts its type back to the first (selectedIndex, 2026-12-30).
    for (const prop of ["value", "selectedIndex"]) {
      const own = globalThis.HTMLSelectElement && Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
      if (own) Object.defineProperty(sel, prop, { configurable: true, get: () => own.get.call(sel),
                                                  set: (v) => { own.set.call(sel, v); paint(); } });
    }
    return p;
  });

  function paint() {
    for (const p of picks) {
      const name = document.createElement("span");
      name.className = "model-name";
      name.textContent = pickView(p.sel).name;
      p.btn.replaceChildren(name);
      p.btn.disabled = p.sel.disabled;
      p.btn.classList.toggle("needs-choice", p.sel.classList.contains("needs-choice"));
      p.btn.setAttribute("aria-expanded", String(!!p.list));
    }
  }

  function open(p) {
    close();
    const list = document.createElement("div");
    list.className = "model-pick-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-labelledby", p.btn.getAttribute("aria-labelledby") || "");
    for (const o of pickView(p.sel).options) {
      const opt = document.createElement("button");
      opt.type = "button";
      opt.className = o.on ? "model-opt on" : "model-opt";
      opt.setAttribute("role", "option");
      opt.setAttribute("aria-selected", String(o.on));
      opt.disabled = o.disabled;
      const name = document.createElement("span");
      name.className = "model-name";
      name.textContent = o.name;
      opt.appendChild(name);
      opt.addEventListener("click", () => pick(p, o.value));
      list.appendChild(opt);
    }
    p.list = list;
    p.box.appendChild(list);
    placeList(list, p.btn, { fitWords: true });
    listKeys(list, () => { close(); p.btn.focus(); });
    paint();
  }

  function close() {
    for (const p of picks) {
      if (!p.list) continue;
      const list = p.list;
      p.list = null;   // first: taking the list away moves the focus out of it
      list.remove();
    }
    paint();
  }

  function pick(p, value) {
    close();
    p.btn.focus();
    if (p.sel.value === value) return;
    p.sel.value = value;
    p.sel.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // A press anywhere else, scrolling or a new window size closes the list.
  const openPick = () => picks.find((p) => p.list);
  document.addEventListener("pointerdown", (e) => {
    const p = openPick();
    if (p && !p.box.contains(e.target)) close();
  });
  document.addEventListener("scroll", (e) => {
    const p = openPick();
    if (p && !p.list.contains(e.target)) close();
  }, true);
  globalThis.addEventListener?.("resize", () => { if (openPick()) close(); });   // none in the tests' stand-in page

  paint();
  return { paint };
}
