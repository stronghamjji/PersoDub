import { isJobId } from "./usageIpc.js";

// A finished job's notice (owner, 2026-11-27): the page shows its own banner
// while the person looks at the app, and asks here when they are in another
// window, for the system's notification. A click brings the window forward
// and tells the page which job, so it opens that project.

// outside_ask: a user's own Claude is waiting for an answer in the window (ui/src/outsideAsks.mjs).
// outside_report: a problem report Claude sent, said afterwards.
const WHATS = ["dub", "erase", "burn", "download", "outside_ask", "outside_report"];
const line = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** The page's notice, checked: it is a web page served over http, so the kind
 *  comes off a list, the id must look like a job's, the words are one short line. */
export function noticeOf(msg) {
  if (!msg || !WHATS.includes(msg.what)) return null;
  const title = line(msg.title, 80);
  if (!title) return null;
  return { what: msg.what, id: isJobId(msg.id) ? msg.id : "", title, body: line(msg.body, 200) };
}

export function registerNoticeIpc({ ipcMain, Notification, ctx, focusWindow, shellLog = () => {} }) {
  // Electron drops a notification nothing holds, and its click with it.
  const held = new Set();
  ipcMain.on("shell:notify", (_e, msg) => {
    const n = noticeOf(msg);
    if (!n) return;
    if (!Notification.isSupported()) {
      shellLog(`PERSODUB_NOTICE not shown ${n.what} ${n.id}: this system has no notifications`);
      return;
    }
    const note = new Notification({ title: n.title, body: n.body });
    held.add(note);
    note.on("click", () => {
      held.delete(note);
      shellLog(`PERSODUB_NOTICE clicked ${n.what} ${n.id}`);
      focusWindow();
      if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send("shell:notice-clicked", { what: n.what, id: n.id });
    });
    note.on("close", () => held.delete(note));
    note.show();
    shellLog(`PERSODUB_NOTICE shown ${n.what} ${n.id}`);
  });
}
