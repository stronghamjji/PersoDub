// Escape and "one menu at a time", for the whole page.
//
// Every dialog used to listen for Escape by itself, and each asked only "am I
// open?". So six dialogs had no Escape at all (What's new, the ChatGPT sign-in,
// the download window, out of credits, replace media, out of space), and with
// two dialogs stacked one press closed the one UNDERNEATH: the New project
// window vanished while the sign-in on top of it stayed. The rule is here
// once instead: Escape closes what is on top, and only that, by pressing that
// dialog's own way out -- so whatever its Cancel does, Escape does too.
//
// The same for menus. Their buttons stop their click from travelling
// (so that the press that opens a menu is not also the "click outside" that
// closes it), which meant every OTHER menu never heard the click either, and
// one menu stood open beside another. A press on one menu's button now
// reaches the others as the click outside it always was.
//
// A press on the dimmed backdrop is Escape by another hand (the dialog rule,
// 2026-09-30): it presses the same way out, so a dialog that is working (its
// way out disabled or gone) stays where it is under both.
//
// And Tab. No dialog kept it: with the download window open the first Tab
// (the press that opened the window left the keyboard on the page) went to the
// menu behind it, and from inside it the twentieth left for the top bar
// (checklist I16, 2026-12-20). Tab now goes round the dialog on top, and
// comes into it from anywhere else.

import { press as pressStep } from "./events.mjs";

// Dialog -> the button that is its way out, first one on screen wins. None: the dialog is told (a "dismiss"
// event) and closes itself. A dialog that only closes has no Cancel beside its X, as Settings has none
// (owner, 2026-12-30): the X, Escape and a press outside are its way out.
export const WAYS_OUT = {
  projectOverlay: [],
  exportOverlay: [],
  voicePutOverlay: [],
  whatsNewOverlay: [],
  feedbackOverlay: [],
  helpOverlay: [],
  // The restart alone in its foot (owner, 2026-12-01): told, like the next one.
  updateOverlay: [],
  chatgptSignInOverlay: [],
  keyOverlay: [],
  modelsNeededOverlay: [],
  // Save alone in its foot (owner, 2026-12-29): told, and it asks about what was changed.
  settingsOverlay: [],
  settingsDiscardOverlay: ["settingsDiscardKeep"],
  creditOverlay: [],
  cancelDubOverlay: ["cancelDubKeepBtn"],
  // A question from outside the app: every way out of it says no, never yes.
  outsideAskOverlay: ["outsideAskDeclineBtn"],
  deleteOverlay: ["deleteCancelBtn"],
  mediaReplaceOverlay: ["mediaReplaceCancelBtn"],
  newProjOverlay: [],
  spaceOverlay: [],
};

// What Escape closes that is not a dialog: its press is charted as
// <id>_close_esc, as a dialog's is (owner, 2026-11-29: every press a record).
// Each closes on any Escape; the Get started tour and a dropdown's list
// (.model-pick-list) only on one from inside them.
export const ESC_POPUPS = ["assistantMenu", "ratioMenu", "previewMenu", "videoStylePop", "projectCardMenu", "homeLangMenu"];

// Button -> the menu it opens. Each of these buttons stops its own click.
export const MENU_BUTTONS = [
  ["#ratioBtn", ["ratioMenu"]],
  ["#previewBtn", ["previewMenu"]],
  ["#subStyleChip", ["videoStylePop"]],
  [".proj-more", ["projectCardMenu"]],
];

/** Of the dialogs that are open, the one drawn on top: the highest z-index,
    and between equals the one later in the page. `open` is
    [{id, z, order}, ...]; returns an id, or null for none. */
export function topOverlay(open) {
  let top = null;
  for (const o of open) {
    if (!top || o.z > top.z || (o.z === top.z && o.order > top.order)) top = o;
  }
  return top ? top.id : null;
}

/** The stop Tab is taken to so that it stays in a dialog of `count` stops:
    round its ends, and in from outside (`at` -1: on none of them). `back` is
    Shift+Tab. null leaves the key to the browser, which goes to the next one. */
export function tabStays(count, at, back) {
  if (at < 0) return back ? count - 1 : 0;
  if (at === (back ? 0 : count - 1)) return back ? count - 1 : 0;
  return null;
}

// What Tab stops on inside `el`, in the page's order: on screen, and not switched off.
const TAB_STOPS = "a[href], button, input, select, textarea, summary, [tabindex]";
function tabStops(el, win) {
  return [...el.querySelectorAll(TAB_STOPS)].filter((s) => !s.disabled && s.tabIndex >= 0 && s.getClientRects().length
    && win.getComputedStyle(s).visibility !== "hidden");
}

export function initEscapeKey({ doc = document, win = window, zOf = (el) => Number(win.getComputedStyle(el).zIndex) || 0, press = pressStep,
                                stopsOf = (el) => tabStops(el, win) } = {}) {
  // Hidden itself, or inside something that is.
  const shown = (el) => !!el && !el.hidden && !(el.closest && el.closest("[hidden]"));

  // Press a dialog's way out, if it has one to press right now. `how` it was
  // left, "esc" or "outside", is charted as <dialog>_close_<how>: the way out's
  // click() is the code's, never recorded (G39). The corner X has its own press.
  function leave(id, how) {
    const out = (WAYS_OUT[id] || []).map((b) => doc.getElementById(b)).find((b) => shown(b) && !b.disabled);
    const none = !out && WAYS_OUT[id] && !WAYS_OUT[id].length;
    if (how && (out || none)) press(`${id.replace(/Overlay$/, "")}_close_${how}`);
    if (out) out.click();
    // A dialog that names no button is told, and closes itself unanswered.
    else if (none) doc.getElementById(id).dispatchEvent(new Event("dismiss"));
  }

  const topOpen = () => topOverlay([...doc.querySelectorAll(".modal-overlay.open")]
    .map((el, order) => ({ id: el.id, z: zOf(el), order })));

  function closeTopDialog() {
    const id = topOpen();
    if (!id) return false;
    // A dialog with nothing to press at this moment (the sign-in's last
    // second, when it closes itself) keeps the key to itself all the same:
    // Escape must not reach through it to the dialog underneath.
    leave(id, "esc");
    return true;
  }

  // A menu or list Escape is about to close, by the name its press is charted under.
  const inside = (el) => !!el && shown(el) && !!el.contains && el.contains(doc.activeElement);
  // A dropdown's list with the keyboard in it.
  const openList = () => [...(doc.querySelectorAll(".model-pick-list") || [])].find(inside);
  function escPopups() {
    const names = ESC_POPUPS.filter((id) => shown(doc.getElementById(id)));
    if (inside(doc.getElementById("tour"))) names.push("tour");
    const list = openList();
    const btn = list && list.parentElement?.querySelector?.(".model-pick-btn");
    if (list) names.push(list.id || (btn && btn.id.replace(/Btn$/, "List")) || "pick_list");
    return names;
  }

  // The backdrop: a press that both began and ended on the dimmed part. One
  // that began inside the dialog (text dragged out of a field) is not a
  // press on the backdrop. Asked before the dialogs' own backdrop listeners,
  // which never hear it.
  const isBackdrop = (el) => !!el && !!el.classList && el.classList.contains("modal-overlay")
    && el.classList.contains("open");
  let pressed = null;
  doc.addEventListener("mousedown", (e) => { pressed = e.target; }, true);
  doc.addEventListener("click", (e) => {
    // The corner X is Escape by a third hand (Perso's dialogs carry one;
    // owner, 2026-11-26): the same way out, whichever dialog it stands in.
    const x = e.target.closest && e.target.closest(".modal-close");
    if (x) { e.stopPropagation(); leave(x.closest(".modal-overlay").id); return; }
    if (!isBackdrop(e.target)) return;
    e.stopPropagation();
    if (pressed === e.target) leave(e.target.id, "outside");
  }, true);

  // On the window and in the capture phase, so it is asked before any dialog's
  // own listener -- those stay as they are and simply never see a key this
  // has already answered.
  // Tab with a dialog open. Not one in a part of the page that is switched off (inert).
  // A dialog with nothing to stop on keeps the key from the page behind all the same.
  function keepTab(e) {
    const id = !e.altKey && !e.ctrlKey && !e.metaKey && topOpen();
    const dialog = id && doc.getElementById(id);
    if (!dialog || (dialog.closest && dialog.closest("[inert]"))) return;
    const stops = stopsOf(dialog);
    const to = stops.length ? tabStays(stops.length, stops.indexOf(doc.activeElement), e.shiftKey) : -1;
    if (to === null) return;
    e.preventDefault();
    if (to >= 0) stops[to].focus();
  }

  win.addEventListener("keydown", (e) => {
    if (e.key === "Tab") { keepTab(e); return; }
    if (e.key !== "Escape" || e.isComposing) return;
    // A dropdown's list with the keyboard in it closes itself on this key
    // (ui/src/pickList.mjs listKeys), and the dialog it stands in stays:
    // Settings closed under its open Language list (2026-12-29).
    if (!openList() && closeTopDialog()) {
      e.preventDefault();
      e.stopImmediatePropagation();
    } else {
      for (const name of escPopups()) press(`${name}_close_esc`);
    }
  }, true);

  doc.addEventListener("click", (e) => {
    const target = e.target;
    if (!target || !target.closest) return;
    const hit = MENU_BUTTONS.find(([button]) => target.closest(button));
    if (!hit) return;
    // Its own menu open: this press is the one that closes it, as before.
    if (hit[1].some((m) => shown(doc.getElementById(m)))) return;
    doc.body.click();
  }, true);
}
