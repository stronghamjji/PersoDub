// A job's end, said where the person will see it (owner, 2026-11-27): a
// banner on the app while they look at it, the system's own notification
// (desktop/src/noticeIpc.js) while they are in another window. Pressing either
// opens what it is about. Both leave a record, shown and opened.
// A system notification nobody pressed is said once more on the app when
// they come back to it (owner, 2026-12-01): with the system's notifications
// off for the app, as they were on the owner's Mac, nothing had been seen.
import { record as recordStep } from "./events.mjs";

export function createNotices({ $, hasFocus = () => document.hasFocus(), shell = window.persodubShell,
                                record = recordStep, later = setTimeout, ms = 8000,
                                onBack = (fn) => window.addEventListener("focus", fn) }) {
  const opens = new Map();   // "what:id" -> what its system notification opens
  // shortcut: only the newest one is kept for the way back; several ends while away say the last, the rest are on Home's list.
  let missed = null;
  let shownAt = 0;
  let onShow = "";   // "what:id" of the banner on the app
  const hide = () => { $("noticeToast").hidden = true; };
  $("noticeCloseBtn").onclick = hide;
  shell?.onNoticeClicked?.(({ what, id } = {}) => {
    const open = opens.get(`${what}:${id}`);
    opens.delete(`${what}:${id}`);
    // Pressing it is seeing it: nothing more on the way back, and the window's focus may have said it already.
    if (missed && missed.what === what && missed.id === id) missed = null;
    hide();
    record("notice_opened", { what, where: "system" });
    if (open) open();
  });

  onBack(() => {
    const n = missed;
    missed = null;
    // Not for what is already open in front of them: its own screen says it.
    if (n && !(n.seen && n.seen())) banner(n);
  });

  // `seen`: whether what this is about is on screen, asked when they come back.
  function show(n) {
    const { what, outcome, id = "", title, body = "", onOpen = null } = n;
    if (!hasFocus() && shell?.notify) {
      opens.set(`${what}:${id}`, onOpen);
      shell.notify({ what, id, title, body });
      record("notice_shown", { what, outcome, where: "system" });
      missed = n;
      return;
    }
    banner(n);
  }

  function banner({ what, outcome, id = "", title, body = "", action = "", onOpen = null }) {
    onShow = `${what}:${id}`;
    $("noticeTitle").textContent = title;
    const [head, why = ""] = body.split("\n");   // the name, cut short if need be; the reason under it, whole
    $("noticeBody").textContent = head;
    $("noticeWhy").textContent = why;
    const btn = $("noticeOpenBtn");
    btn.hidden = !onOpen;
    btn.textContent = action;
    btn.onclick = () => { hide(); record("notice_opened", { what, where: "app" }); onOpen(); };
    $("noticeToast").hidden = false;
    clearTools($("noticeToast"));
    record("notice_shown", { what, outcome, where: "app" });
    // A newer banner keeps its own time: an older one's clock does not take it away.
    const mine = ++shownAt;
    later(() => { if (mine === shownAt) hide(); }, ms);
  }
  // What it is about is over (an ask answered or gone): its banner goes, and it is not said again on the way back.
  function drop(what, id) {
    if (missed && missed.what === what && missed.id === id) missed = null;
    if (onShow === `${what}:${id}`) hide();
  }
  return { show, drop };
}

// Where it goes it may lie on something to press: the timeline's tools on a low window (960x640), Apply changes
// over them (1100, 2026-12-31). It then goes up, a step at a time, to the first place over nothing to press, or
// stays where it was when there is none. shortcut: placed once as it shows; a window resized in its 8 seconds is not followed.
function clearTools(toast) {
  if (!toast.style) return;   // the tests' stand-in page
  toast.style.bottom = "";
  const c = toast.getBoundingClientRect();
  const press = [...document.querySelectorAll("button, input, select, textarea, a[href], [role=button], [role=slider]")]
    .filter((e) => !toast.contains(e) && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
    .map((e) => e.getBoundingClientRect()).filter((r) => r.width && c.left < r.right && c.right > r.left);
  const top = document.querySelector(".topbar")?.getBoundingClientRect().bottom || 0;
  for (let up = 0; c.top - up >= top; up += 8) {
    if (press.some((r) => c.top - up < r.bottom && c.bottom - up > r.top)) continue;
    if (up) toast.style.bottom = `${innerHeight - c.bottom + up}px`;
    return;
  }
}
