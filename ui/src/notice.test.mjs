// Run with: node --test ui/src/notice.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createNotices } from "./notice.mjs";

function harness({ focused = true, shell = true } = {}) {
  const els = {};
  const $ = (id) => (els[id] ||= { id, hidden: true, textContent: "", onclick: null });
  const records = [];
  const asked = [];
  let clicked = null;
  const timers = [];
  const fakeShell = shell ? {
    notify: (n) => asked.push(n),
    onNoticeClicked: (cb) => { clicked = cb; },
  } : null;
  let back = null;
  const notices = createNotices({ $, hasFocus: () => focused, shell: fakeShell,
    record: (name, props) => records.push([name, props]), later: (fn) => timers.push(fn),
    onBack: (fn) => { back = fn; } });
  return { $, notices, records, asked, click: (w) => clicked(w), timers, setFocus: (f) => { focused = f; },
           comeBack: () => { focused = true; back(); } };
}

test("looking at the app: a banner with the open button, which opens the project and leaves a record", () => {
  const h = harness();
  let opened = 0;
  h.notices.show({ what: "dub", outcome: "done", id: "abc123", title: "더빙이 끝났어요", body: "파리 · 영어",
    action: "열기", onOpen: () => { opened += 1; } });
  assert.equal(h.$("noticeToast").hidden, false);
  assert.equal(h.$("noticeTitle").textContent, "더빙이 끝났어요");
  assert.equal(h.$("noticeBody").textContent, "파리 · 영어");
  assert.equal(h.$("noticeOpenBtn").hidden, false);
  assert.equal(h.$("noticeOpenBtn").textContent, "열기");
  assert.deepEqual(h.asked, [], "no system notification while the app is in front");
  h.$("noticeOpenBtn").onclick();
  assert.equal(opened, 1);
  assert.equal(h.$("noticeToast").hidden, true);
  assert.deepEqual(h.records, [["notice_shown", { what: "dub", outcome: "done", where: "app" }],
    ["notice_opened", { what: "dub", where: "app" }]]);
});

test("the banner goes by itself, and the close button closes it", () => {
  const h = harness();
  h.notices.show({ what: "erase", outcome: "failed", title: "자막을 지우지 못했어요" });
  assert.equal(h.$("noticeOpenBtn").hidden, true, "nothing to open, no button");
  h.timers.at(-1)();
  assert.equal(h.$("noticeToast").hidden, true);
  h.notices.show({ what: "erase", outcome: "done", title: "자막을 다 지웠어요" });
  h.$("noticeCloseBtn").onclick();
  assert.equal(h.$("noticeToast").hidden, true);
});

test("a banner taken back by what it is about goes; a newer one about something else stays, and nothing is said on the way back", () => {
  const h = harness();
  h.notices.show({ what: "outside_ask", outcome: "asked", id: "a1", title: "Claude가 답을 기다리고 있어요" });
  h.notices.drop("outside_ask", "a1");
  assert.equal(h.$("noticeToast").hidden, true);
  h.notices.show({ what: "dub", outcome: "done", id: "j1", title: "더빙이 끝났어요" });
  h.notices.drop("outside_ask", "a1");
  assert.equal(h.$("noticeToast").hidden, false, "the dub's banner is not the ask's");
  h.setFocus(false);
  h.notices.show({ what: "outside_ask", outcome: "asked", id: "a2", title: "Claude가 답을 기다리고 있어요" });
  h.notices.drop("outside_ask", "a2");
  h.$("noticeTitle").textContent = "";
  h.comeBack();
  assert.equal(h.$("noticeTitle").textContent, "", "the ask is over: not said again");
});

test("in another window: the system's notification, and its click opens the project it named", () => {
  const h = harness({ focused: false });
  let opened = "";
  h.notices.show({ what: "dub", outcome: "done", id: "abc123", title: "더빙이 끝났어요", body: "파리",
    action: "열기", onOpen: () => { opened = "abc123"; } });
  assert.deepEqual(h.asked, [{ what: "dub", id: "abc123", title: "더빙이 끝났어요", body: "파리" }]);
  assert.equal(h.$("noticeToast").hidden, true);
  h.click({ what: "dub", id: "abc123" });
  assert.equal(opened, "abc123");
  assert.deepEqual(h.records, [["notice_shown", { what: "dub", outcome: "done", where: "system" }],
    ["notice_opened", { what: "dub", where: "system" }]]);
});

test("a system notification nobody pressed is said once more on the app when they come back", () => {
  const h = harness({ focused: false });
  let opened = 0;
  h.notices.show({ what: "dub", outcome: "done", id: "abc123", title: "더빙이 끝났어요", body: "파리 · 영어",
    action: "열기", onOpen: () => { opened += 1; }, seen: () => false });
  assert.equal(h.$("noticeToast").hidden, true, "nothing on the app while they are away");
  h.comeBack();
  assert.equal(h.$("noticeToast").hidden, false);
  assert.equal(h.$("noticeTitle").textContent, "더빙이 끝났어요");
  assert.equal(h.$("noticeBody").textContent, "파리 · 영어");
  h.$("noticeOpenBtn").onclick();
  assert.equal(opened, 1);
  assert.deepEqual(h.records, [["notice_shown", { what: "dub", outcome: "done", where: "system" }],
    ["notice_shown", { what: "dub", outcome: "done", where: "app" }], ["notice_opened", { what: "dub", where: "app" }]]);
  // Once: coming back again says nothing more.
  h.timers.at(-1)();
  h.comeBack();
  assert.equal(h.$("noticeToast").hidden, true);
});

test("coming back says nothing when the notification was pressed, or its project is already on screen", () => {
  const pressed = harness({ focused: false });
  pressed.notices.show({ what: "dub", outcome: "done", id: "abc123", title: "더빙이 끝났어요", onOpen: () => {} });
  pressed.click({ what: "dub", id: "abc123" });
  pressed.comeBack();
  assert.equal(pressed.$("noticeToast").hidden, true);
  // The window's focus can come before the press is told: the banner it drew goes with the press.
  const late = harness({ focused: false });
  late.notices.show({ what: "dub", outcome: "done", id: "abc123", title: "더빙이 끝났어요", onOpen: () => {} });
  late.comeBack();
  late.click({ what: "dub", id: "abc123" });
  assert.equal(late.$("noticeToast").hidden, true);
  const open = harness({ focused: false });
  open.notices.show({ what: "erase", outcome: "done", id: "abc123", title: "자막을 다 지웠어요", seen: () => true });
  open.comeBack();
  assert.equal(open.$("noticeToast").hidden, true);
  assert.equal(open.records.length, 1, "only the system notification was recorded");
});

test("no shell to ask (a browser): the banner, even in another window", () => {
  const h = harness({ focused: false, shell: false });
  h.notices.show({ what: "download", outcome: "done", title: "다운로드가 끝났어요" });
  assert.equal(h.$("noticeToast").hidden, false);
});

// The card sat on the Dub Agent's input row and took its clicks (F-11, 9 of 9 times).
test("with the Dub Agent open the card stands above its input row", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../../static/css/app.css", import.meta.url), "utf8");
  assert.match(css, /\nbody\.agent-open \.notice-toast \{ bottom: 80px; \}\n/);
});

test("a stopped job's reason stands under its name, whole, apart from the name's ellipsis", () => {
  const h = harness();
  h.notices.show({ what: "dub", outcome: "failed", id: "j", title: "Dubbing stopped", body: "A very long project name · Japanese\nThe voice model ran out of memory" });
  assert.equal(h.$("noticeBody").textContent, "A very long project name · Japanese");
  assert.equal(h.$("noticeWhy").textContent, "The voice model ran out of memory");
  h.notices.show({ what: "dub", outcome: "done", id: "k", title: "Dubbing finished", body: "Paris · English" });
  assert.equal(h.$("noticeWhy").textContent, "", "a finished one has no reason line");
});
