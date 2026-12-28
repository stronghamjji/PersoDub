// A finished job's notice, when the person is in another window (owner,
// 2026-11-27): the page asks, the shell shows the system's own notification,
// and a click brings the window forward and tells the page which job.
//
// Run with: node --test desktop/src/noticeIpc.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { noticeOf, registerNoticeIpc } from "./noticeIpc.js";

function setup({ supported = true } = {}) {
  const on = {};
  const shown = [];
  const sent = [];
  const logged = [];
  let focused = 0;
  class FakeNotification {
    static isSupported() { return supported; }
    constructor(opts) { this.opts = opts; this.handlers = {}; }
    on(ev, fn) { this.handlers[ev] = fn; }
    show() { shown.push(this); }
  }
  const ctx = { win: { isDestroyed: () => false, webContents: { send: (ch, v) => sent.push([ch, v]) } } };
  registerNoticeIpc({ ipcMain: { on: (ch, fn) => { on[ch] = fn; } }, Notification: FakeNotification, ctx,
    focusWindow: () => { focused += 1; }, shellLog: (l) => logged.push(l) });
  return { on, shown, sent, logged, focused: () => focused };
}

test("a notice shows the system notification, and its click brings the window and names the job", () => {
  const s = setup();
  s.on["shell:notify"]({}, { what: "dub", id: "abc123", title: "더빙이 끝났어요", body: "파리 · 영어" });
  assert.equal(s.shown.length, 1);
  assert.deepEqual(s.shown[0].opts, { title: "더빙이 끝났어요", body: "파리 · 영어" });
  s.shown[0].handlers.click();
  assert.equal(s.focused(), 1);
  assert.deepEqual(s.sent, [["shell:notice-clicked", { what: "dub", id: "abc123" }]]);
  // The app log says it, kind and job only, never the words (a project's name).
  assert.deepEqual(s.logged, ["PERSODUB_NOTICE shown dub abc123", "PERSODUB_NOTICE clicked dub abc123"]);
});

test("the page's words are checked: a kind off the list or no title shows nothing, text is one short line", () => {
  assert.equal(noticeOf({ what: "shell", title: "x" }), null);
  assert.equal(noticeOf({ what: "dub", title: "   " }), null);
  assert.equal(noticeOf(null), null);
  const n = noticeOf({ what: "download", id: "../../etc", title: "a\nb", body: "x".repeat(500) });
  assert.deepEqual({ ...n, body: n.body.length }, { what: "download", id: "", title: "a b", body: 200 });
});

test("a question from a user's own Claude is a notice too, named by its ask's id", () => {
  const s = setup();
  s.on["shell:notify"]({}, { what: "outside_ask", id: "0123456789abcdef0123456789abcdef", title: "Claude is waiting for your answer", body: "Extract subtitles from a.mp4?" });
  assert.equal(s.shown.length, 1);
  s.shown[0].handlers.click();
  assert.deepEqual(s.sent, [["shell:notice-clicked", { what: "outside_ask", id: "0123456789abcdef0123456789abcdef" }]]);
});

test("a problem report Claude sent is a system notification too, and a kind off the list is still dropped", () => {
  const s = setup();
  s.on["shell:notify"]({}, { what: "outside_report", id: "0123456789abcdef0123456789abcdef", title: "Claude sent a problem report", body: "Export fails" });
  assert.equal(s.shown.length, 1);
  assert.deepEqual(s.shown[0].opts, { title: "Claude sent a problem report", body: "Export fails" });
  s.on["shell:notify"]({}, { what: "outside_made_up", title: "x" });
  assert.equal(s.shown.length, 1);
});

test("a system without notifications shows nothing and nothing breaks", () => {
  const s = setup({ supported: false });
  s.on["shell:notify"]({}, { what: "erase", id: "abc123", title: "자막을 다 지웠어요" });
  assert.equal(s.shown.length, 0);
  assert.deepEqual(s.logged, ["PERSODUB_NOTICE not shown erase abc123: this system has no notifications"]);
});
