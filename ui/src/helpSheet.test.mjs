// Bangul's Help (ui/src/helpSheet.mjs) on a small stand-in page of its own:
// the eleven items, each with its own words and picture, the tabs and their
// keys, the tour and Send feedback buttons, the guide and FAQ links, closing and
// the keyboard given back, and the words in both tables.
//
// Run with: node --test ui/src/helpSheet.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initHelpSheet, HELP_ITEMS, helpPicture } from "./helpSheet.mjs";
import { WAYS_OUT } from "./escapeKey.mjs";

const HTML = readFileSync(new URL("../../static/index.html", import.meta.url), "utf8");
const en = JSON.parse(readFileSync(new URL("../../static/i18n/ui.en.json", import.meta.url), "utf8"));
const ko = JSON.parse(readFileSync(new URL("../../static/i18n/ui.ko.json", import.meta.url), "utf8"));
const MODULE = readFileSync(new URL("./helpSheet.mjs", import.meta.url), "utf8");

// The approved Korean (owner, 2026-11-19: the mockup's ITEMS, word for word),
// keyed by the English the module uses. The lines written since (Credits,
// Send feedback) take the table's Korean, whatever it says, so long as it says something.
const APPROVED = {
  start: {
    name: ["Getting started", "더빙 시작하기"],
    say: ["Just put in one video. I'll show you the rest.", "영상 하나만 넣으면 돼요. 나머지는 제가 알려 드릴게요."],
    steps: [["Drop a video file or paste a link", "영상 파일을 끌어 놓거나 링크를 붙여 넣어요"],
            ["Pick the dubbing language", "더빙 언어를 골라요"],
            // The work screen has no Next: the video and Start dubbing are on one screen.
            ['Press "Start dubbing"', "'더빙 시작'을 눌러요"]],
    tips: [["When it is done you get the dubbed video, subtitles and audio files.", "끝나면 더빙 영상, 자막, 오디오 파일로 받을 수 있어요."],
           ["For a video over 30 minutes, dubbing it in several parts is recommended.", "30분이 넘는 영상은 여러 구간으로 나누어 하는 걸 권해요."]],
  },
  models: {
    name: ["Choose a model", "모델 선택"],
    say: ["There are two ways to dub. You can switch for each video.", "더빙하는 방법은 두 가지예요. 영상마다 바꿔 쓸 수 있어요."],
    steps: [['Look at "Choose a model" on the Dubbing screen', "더빙 화면의 '모델 선택'을 봐요"],
            ["Press Step models or All-in-one dubbing model", "단계별 모델이나 더빙 올인원 모델을 눌러요"],
            ['With the All-in-one dubbing model, check "up to N credits charged" before you start', "더빙 올인원 모델은 시작 전에 '최대 N크레딧 차감'을 확인해요"]],
    tips: [["Step models: pick a model for each of the four steps. Models on this computer are free and download once.", "단계별 모델: 네 단계마다 모델을 골라요. 내 컴퓨터에서 도는 모델은 무료이고 처음 한 번만 받아요."],
           ["All-in-one dubbing model: Perso does the whole dub with credits. Nothing to install.", "더빙 올인원 모델: Perso가 더빙 전체를 해 줘요. 크레딧이 들고, 모델 설치가 필요 없어요."],
           ["Translation works with a free ChatGPT account. Just sign in, nothing to download.", "번역은 ChatGPT 무료 계정으로 쓸 수 있어요. 로그인만 하면 되고 다운로드가 없어요."]],
  },
  advanced: {
    name: ["Advanced", "고급 옵션"],
    say: ["Not sure? Leave it closed. It dubs at the Fast quality.", "잘 모르겠으면 접어 두세요. 목소리 품질 Fast로 더빙해요."],
    steps: [['Open "Advanced" under the dubbing language', "더빙 언어 아래 '고급 옵션'을 펼쳐요"],
            ["Set the voice quality, the number of speakers and the original language", "목소리 품질, 화자 수, 원본 언어를 정해요"],
            ["Close it again to go back to Fast with the speakers found automatically", "다시 접으면 Fast 품질과 화자 자동 감지로 돌아가요"]],
    tips: [["Set 1 for a single-speaker video.", "한 명만 말하는 영상이면 1로 두세요."],
           ["Advanced shows only with Step models.", "고급 옵션은 단계별 모델에서만 보여요."]],
  },
  script: {
    name: ["Fix the script", "대본 고치기"],
    say: ["If a translation sounds off, fix just that line.", "번역이 어색하면 그 줄만 고치면 돼요."],
    steps: [["Open the finished project and change the sentence of the line", "끝난 프로젝트를 열고 고칠 줄의 문장을 바꿔요"],
            ['Press "Apply changes"', "'변경사항 적용하기'를 눌러요"],
            ["Only the changed lines get a new voice in the video", "바뀐 줄만 새 목소리로 영상에 들어가요"]],
    tips: [["The other lines stay as they are.", "다른 줄은 그대로예요."],
           ["If a line is cut off before it ends, shorten it, then remake the voice.", "줄이 끝나기 전에 잘리면 문장을 짧게 고친 뒤 다시 만들어 주세요."]],
  },
  erase: {
    name: ["Erase subtitles", "자막 지우기"],
    say: ["I erase subtitles burned into the video.", "영상에 새겨진 자막을 지워 드려요."],
    steps: [["Put in a video and go to a scene where the subtitles show", "영상을 넣고 자막이 보이는 장면으로 가요"],
            ["Fit the box to the subtitles", "상자를 자막에 맞춰요"],
            ['Press "Erase"', "'자막 지우기'를 눌러요"]],
    tips: [["A bigger box takes longer.", "상자가 클수록 오래 걸려요."],
           ["Dub the erased video and new subtitles go on cleanly.", "지운 영상으로 더빙하면 새 언어 자막을 깨끗하게 입힐 수 있어요."],
           ["The eraser tool downloads once, the first time.", "처음 한 번만 자막 지우기 도구를 받아요."]],
  },
  burn: {
    name: ["Burn in subtitles", "자막 입히기"],
    say: ["Have a subtitle file? I put it on the video.", "자막 파일이 있으면 영상에 바로 입혀 드려요."],
    steps: [["Put in a video", "영상을 넣어요"],
            ["Drop a subtitle file or click to choose one", "자막 파일을 끌어 놓거나 눌러서 골라요"],
            ["Pick a style and burn it in", "원하는 스타일을 골라 입혀요"]],
    tips: [["Only subtitle files ending in .srt work.", ".srt로 끝나는 자막 파일만 쓸 수 있어요."]],
  },
  save: {
    name: ["Download video", "영상 다운로드"],
    say: ["With just a link, the video comes to this computer.", "링크만 있으면 영상을 이 컴퓨터로 가져와요."],
    // The tool is a link field alone: pasting is the whole step, in the field's own words.
    steps: [["Paste a video link", "영상 링크를 붙여 넣어요"],
            ["Wait until the whole video is here", "영상을 다 가져올 때까지 기다려요"],
            ["Save it with Download, or go on to dubbing", "다운로드로 저장하거나 더빙으로 이어 가요"]],
    tips: [["Saved files go to the Downloads folder.", "저장한 파일은 다운로드 폴더에 들어가요."]],
  },
  voice: {
    name: ["Text to Speech", "텍스트 음성 변환"],
    say: ["Write some text and I turn it into a voice.", "글을 쓰면 목소리로 만들어 드려요."],
    steps: [['Press "Text to Speech" in the left menu', "왼쪽 메뉴의 '텍스트 음성 변환'을 눌러요"],
            ["Write or paste your text, then pick a language and a voice", "글을 쓰거나 붙여 넣고, 언어와 목소리를 골라요"],
            ['Press "Make all", then save it as MP3 or WAV', "'전체 만들기'를 누른 뒤 MP3나 WAV로 저장해요"]],
    tips: [['Press "Put on a video" and the voice goes onto your video right away.', "'영상에 붙이기'를 누르면 만든 목소리를 바로 영상에 붙일 수 있어요."],
           ["Free voices are made on this computer and never use credits.", "무료 목소리는 이 컴퓨터에서 만들어져 크레딧을 쓰지 않아요."],
           ["A paid voice shows its credits on the button before you press.", "유료 목소리는 누르기 전에 단추에 크레딧이 보여요."]],
  },
  agent: {
    // One name in Korean, 덥 에이전트, wherever the agent is named (owner, 2026-11-26).
    name: ["Dub Agent", "덥 에이전트"],
    say: ["You can just say it. Dub Agent presses the buttons for you.", "말로 시켜도 돼요. 덥 에이전트가 대신 눌러 줘요."],
    steps: [["Install Claude Code or Codex on this computer. Dub Agent works through the Claude Code or Codex you already use.", "내 컴퓨터에 Claude Code나 Codex를 설치해요. 내가 사용하고 있는 Claude Code나 Codex로 에이전트를 이용해요."],
            ['Press "Dub Agent" in the left menu, or "Ask Dub Agent" at the top', "왼쪽 메뉴의 '덥 에이전트'나 위쪽 '덥 에이전트에게 묻기'를 눌러요"],
            ["Type what you want done", "하고 싶은 일을 말로 적어요"]],
    tipsTitle: ["Try typing this", "이렇게 적어 보세요"],
    tips: [["Dub every video in this folder into English", "이 폴더의 영상을 전부 영어로 더빙해 주세요"],
           ["Fix the lines that run over and remake their voices", "시간을 넘는 줄을 고치고 목소리도 다시 만들어 주세요"],
           ["Line 3 sounds awkward. Make it more natural", "3번째 줄 번역이 어색해요. 더 자연스럽게 고쳐 주세요"],
           ["Dub this video into Japanese too", "이 영상을 일본어로도 더빙해 주세요"],
           ["Get just the subtitle file from this video", "이 영상에서 자막 파일만 뽑아 주세요"]],
  },
  credits: {
    name: ["Credits", ko["Credits"]],
    say: ["I always tell you before anything uses credits.", "크레딧을 쓰는 순간은 시작 전에 꼭 알려 드려요."],
    steps: [],
    tips: [["Models on this computer never use credits.", "내 컴퓨터에서 도는 모델은 크레딧을 쓰지 않아요."],
           ["The All-in-one dubbing model uses your own Perso API key and its credits.", ko["The All-in-one dubbing model uses your own Perso API key and its credits."]],
           ['Before a paid dubbing starts you see "up to N credits charged".', "유료로 시작하기 전에 '최대 N크레딧 차감'이 보여요."]],
  },
  support: {
    name: ["Send feedback", ko["Send feedback"]],
    say: ["Stuck? Ask any time.", "막히면 언제든 물어봐 주세요."],
    steps: [['Press "Send feedback" at the bottom of this window', ko['Press "Send feedback" at the bottom of this window']],
            ["Write your question", "문의 내용을 적어요"],
            ["Press Send", "보내기를 눌러요"]],
    tips: [],
  },
};
// The window's own words.
const FRAME = {
  Help: "도움말",
  "Bangul explains each feature": "방울이가 기능마다 알려 드려요",
  "How to do it": "이렇게 해요",
  "Good to know": "알아 두면 좋아요",
  "For anything else, send feedback.": ko["For anything else, send feedback."],
  "Feature tour": "기능 둘러보기",
  "{name} screen": "{name} 화면",
  Close: "닫기",
};
const KEYS = ["start", "models", "advanced", "script", "erase", "burn", "save", "voice", "agent", "credits", "support"];
const WITH_PICTURE = ["start", "models", "advanced", "script", "erase", "burn", "save", "voice", "agent"];

// ---- a stand-in page: elements that nest, hold words, listen and take focus ----

function makeDoc() {
  const doc = { activeElement: null };
  const make = (tag) => {
    const listeners = {};
    const attrs = new Map();
    const classes = new Set();
    const el = {
      tagName: tag.toUpperCase(), children: [], parent: null, ownText: "", hidden: false,
      id: "", type: "", src: "", alt: "",
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, on) => { const v = on === undefined ? !classes.has(c) : !!on; if (v) classes.add(c); else classes.delete(c); return v; },
        contains: (c) => classes.has(c),
      },
      get className() { return [...classes].join(" "); },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      get textContent() { return el.ownText + el.children.map((c) => c.textContent).join(""); },
      set textContent(v) { el.children.forEach((c) => { c.parent = null; }); el.children = []; el.ownText = String(v); },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      append: (...nodes) => { for (const n of nodes) { n.parent?.children.splice(n.parent.children.indexOf(n), 1); n.parent = el; el.children.push(n); } },
      replaceChildren: (...nodes) => { el.textContent = ""; el.append(...nodes); },
      remove: () => { if (el.parent) { el.parent.children.splice(el.parent.children.indexOf(el), 1); el.parent = null; } },
      addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
      fire: (type, extra = {}) => {
        const e = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
        for (const fn of [...(listeners[type] || [])]) fn(e);
        return e;
      },
      click: () => el.fire("click"),
      focus: () => { doc.activeElement = el; },
      // Every element under this one, in order.
      all: () => el.children.flatMap((c) => [c, ...c.all()]),
      find: (pred) => el.all().find(pred) ?? null,
    };
    return el;
  };
  doc.createElement = make;
  return doc;
}

// The window's ids, as static/index.html has them.
const IDS = ["helpOverlay", "helpTitle", "helpNav", "helpPane", "helpSay", "helpCols", "helpAsk", "helpSupport"];

function setup({ lang = "en", feedback = true } = {}) {
  const doc = makeDoc();
  const els = new Map(IDS.map((id) => { const el = doc.createElement("div"); el.id = id; return [id, el]; }));
  const $ = (id) => els.get(id) ?? null;
  const table = lang === "ko" ? ko : en;
  const t = (key, vars = {}) => (Object.hasOwn(table, key) ? table[key] : key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  const log = [];
  const open = initHelpSheet({
    $, t, language: () => lang, doc,
    onGuide: () => log.push(["guide", $("helpOverlay").classList.contains("open")]),
    onFeedback: feedback ? () => log.push(["feedback", $("helpOverlay").classList.contains("open")]) : null,
  });
  const tabs = () => $("helpNav").children;
  const selected = () => tabs().find((b) => b.getAttribute("aria-selected") === "true");
  const cols = $("helpCols");
  return {
    $, doc, open, log, tabs, selected, cols,
    isOpen: () => $("helpOverlay").classList.contains("open"),
    tab: (key) => tabs().find((b) => b.getAttribute("data-key") === key),
    steps: () => cols.all().filter((e) => e.tagName === "OL").flatMap((ol) => ol.children.map((li) => li.textContent)),
    tips: () => cols.all().filter((e) => e.tagName === "UL").flatMap((ul) => ul.children.map((li) => li.textContent)),
    titles: () => cols.all().filter((e) => e.tagName === "H3").map((h) => h.textContent),
    img: () => cols.find((e) => e.tagName === "IMG"),
    figure: () => cols.find((e) => e.tagName === "FIGURE"),
    guideButton: () => cols.find((e) => e.id === "helpTour"),
    key: (k) => $("helpNav").fire("keydown", { key: k }),
  };
}

// ---- the markup ----

test("the window is a dialog in the page's markup, with Bangul, and its X and Escape close it", () => {
  for (const id of IDS) assert.ok(HTML.includes(`id="${id}"`), `#${id} is not in static/index.html`);
  // In the markup from the start: Bangul's guide watches the dialogs it finds when it starts.
  assert.match(HTML, /<div class="modal-overlay" id="helpOverlay">\s*<div class="modal help-modal" role="dialog" aria-modal="true" aria-labelledby="helpTitle">/);
  const dialog = HTML.slice(HTML.indexOf('id="helpOverlay"'), HTML.indexOf('<div class="modal-overlay"', HTML.indexOf('id="helpOverlay"') + 1));
  assert.match(dialog, /<img class="help-bangul" src="\/mascot\.png" alt="">/);
  assert.match(dialog, /id="helpNav" role="tablist"/);
  assert.match(dialog, /id="helpPane" role="tabpanel"/);
  // The foot, in order: the links to the public guide and FAQ, the line, then Send feedback. No Close beside the X.
  const foot = dialog.slice(dialog.indexOf('class="modal-foot'));
  assert.match(foot, /<a href="#" id="helpGuide" data-i18n>User guide<\/a> · <a href="#" id="helpFaq" data-i18n>FAQ<\/a>/);
  const order = ["helpGuide", "helpFaq", "helpAsk", "helpSupport"].map((id) => foot.indexOf(`id="${id}"`));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), `foot order ${order}`);
  assert.deepEqual(WAYS_OUT.helpOverlay, []);
  assert.ok(!foot.includes('id="helpClose"'));
});

// ---- the items ----

test("there are the eleven items, in the approved order", () => {
  assert.deepEqual(HELP_ITEMS.map((it) => it.key), KEYS);
});

test("it opens on the first item, its tab selected and holding the keyboard", () => {
  const h = setup();
  h.open();
  assert.ok(h.isOpen());
  assert.equal(h.tabs().length, 11);
  assert.equal(h.selected(), h.tab("start"));
  assert.equal(h.doc.activeElement, h.tab("start"));
  assert.equal(h.tab("start").getAttribute("role"), "tab");
  assert.equal(h.$("helpSay").textContent, APPROVED.start.say[0]);
  // Pressed again later, it opens on the first item again.
  h.tab("save").click();
  h.$("helpOverlay").fire("dismiss");   // the X or Escape (ui/src/escapeKey.mjs)
  h.open();
  assert.equal(h.selected(), h.tab("start"));
});

test("each of the eleven items shows its own words, in English and in Korean", () => {
  for (const lang of ["en", "ko"]) {
    const col = lang === "en" ? 0 : 1;
    const h = setup({ lang });
    h.open();
    for (const key of KEYS) {
      const a = APPROVED[key];
      h.tab(key).click();
      assert.equal(h.selected(), h.tab(key), `${lang} ${key}`);
      assert.equal(h.tab(key).textContent, a.name[col], `${lang} ${key} name`);
      assert.equal(h.$("helpSay").textContent, a.say[col], `${lang} ${key} say`);
      assert.deepEqual(h.steps(), a.steps.map((s) => s[col]), `${lang} ${key} steps`);
      assert.deepEqual(h.tips(), a.tips.map((s) => s[col]), `${lang} ${key} tips`);
      const titles = lang === "en" ? ["How to do it", "Good to know"] : ["이렇게 해요", "알아 두면 좋아요"];
      if (a.tipsTitle) titles[1] = a.tipsTitle[col];
      // An item with no steps or no tips has no heading for the empty one, and no empty list.
      assert.deepEqual(h.titles(), [...(a.steps.length ? [titles[0]] : []), ...(a.tips.length ? [titles[1]] : [])], `${lang} ${key} titles`);
      assert.equal(h.cols.all().filter((e) => (e.tagName === "UL" || e.tagName === "OL") && !e.children.length).length, 0, `${lang} ${key} has an empty list`);
    }
  }
});

test("Credits has no steps at all", () => {
  const h = setup();
  h.open();
  h.tab("credits").click();
  assert.equal(h.cols.find((e) => e.tagName === "OL"), null);
  assert.deepEqual(h.titles(), ["Good to know"]);
});

// ---- the pictures ----

test("eight items point at their picture in the page's language, English for any other; two have none", () => {
  for (const [lang, file] of [["ko", "ko"], ["en", "en"], ["ja", "en"]]) {
    const h = setup({ lang });
    h.open();
    for (const key of KEYS) {
      h.tab(key).click();
      if (WITH_PICTURE.includes(key)) {
        assert.equal(h.img().src, `/help/${file}-${key}.jpg`, `${lang} ${key}`);
        // One column until the picture is in, then two.
        assert.equal(h.cols.classList.contains("help-one"), true, `${lang} ${key}: one column before it loads`);
        h.img().fire("load");
        assert.equal(h.cols.classList.contains("help-one"), false, `${lang} ${key}: two columns once loaded`);
        assert.equal(helpPicture(key, lang), `/help/${file}-${key}.jpg`);
      } else {
        assert.equal(h.figure(), null, `${lang} ${key}`);
        assert.equal(h.cols.classList.contains("help-one"), true, `${lang} ${key}: one column`);
        assert.equal(helpPicture(key, lang), null);
      }
    }
  }
});

test("a picture says which screen it is, in the page's language", () => {
  const en1 = setup();
  en1.open();
  assert.equal(en1.img().alt, "Getting started screen");
  const ko1 = setup({ lang: "ko" });
  ko1.open();
  ko1.tab("models").click();
  assert.equal(ko1.img().alt, "모델 선택 화면");
});

test("an item starts in one column, goes to two when its picture loads, and stays in one with no figure when it fails", () => {
  const h = setup();
  h.open();
  h.tab("erase").click();
  assert.equal(h.cols.classList.contains("help-one"), true, "before it loads");
  assert.ok(h.figure(), "the figure waits, hidden, for its picture");
  const img = h.img();
  img.fire("error");
  assert.equal(h.figure(), null);
  assert.equal(h.img(), null);
  assert.equal(h.cols.classList.contains("help-one"), true, "after it failed");
  // The next item with a picture tries its own.
  h.tab("burn").click();
  assert.equal(h.img().src, "/help/en-burn.jpg");
  assert.equal(h.cols.classList.contains("help-one"), true, "before it loads");
  const burn = h.img();
  burn.fire("load");
  assert.equal(h.cols.classList.contains("help-one"), false, "after it loaded");
  // A late error from a picture no longer shown leaves this one be.
  img.fire("error");
  assert.equal(h.img().src, "/help/en-burn.jpg");
  assert.equal(h.cols.classList.contains("help-one"), false);
  // A late load from a picture no longer shown does not make two columns.
  h.tab("credits").click();
  burn.fire("load");
  assert.equal(h.cols.classList.contains("help-one"), true);
});

test("switching items and opening Help put the pane at its top", () => {
  const h = setup();
  h.open();
  h.$("helpPane").scrollTop = 240;
  h.tab("models").click();
  assert.equal(h.$("helpPane").scrollTop, 0, "switching items");
  h.$("helpPane").scrollTop = 180;
  h.$("helpOverlay").fire("dismiss");   // the X or Escape (ui/src/escapeKey.mjs)
  h.open();
  assert.equal(h.$("helpPane").scrollTop, 0, "reopening");
});

// ---- the buttons ----

test("Feature tour is on the first item only, closes Help and starts the tour once", () => {
  const h = setup();
  h.open();
  assert.equal(h.guideButton().textContent, "Feature tour");
  for (const key of KEYS.slice(1)) {
    h.tab(key).click();
    assert.equal(h.guideButton(), null, key);
  }
  h.tab("start").click();
  h.guideButton().click();
  assert.equal(h.isOpen(), false);
  assert.deepEqual(h.log, [["guide", false]]);
});

test("Send feedback closes Help, then opens the inquiry form", () => {
  const h = setup();
  h.open();
  assert.equal(h.$("helpAsk").hidden, false);
  assert.equal(h.$("helpSupport").hidden, false);
  h.$("helpSupport").click();
  assert.equal(h.isOpen(), false);
  assert.deepEqual(h.log, [["feedback", false]]);
});

test("with nowhere to send it the line and Send feedback are both hidden", () => {
  const h = setup({ feedback: false });
  h.open();
  assert.equal(h.$("helpAsk").hidden, true);
  assert.equal(h.$("helpSupport").hidden, true);
  h.$("helpSupport").click();
  assert.deepEqual(h.log, []);
});

test("the guide and FAQ links in the foot are the only way to the web: no item line, no word in either table", () => {
  const dialog = HTML.slice(HTML.indexOf('id="helpOverlay"'), HTML.indexOf('<div class="modal-overlay"', HTML.indexOf('id="helpOverlay"') + 1));
  assert.deepEqual([...dialog.matchAll(/<a [^>]*id="(\w+)"/g)].map((m) => m[1]), ["helpGuide", "helpFaq"]);
  assert.ok(!dialog.includes("on the web"));
  assert.ok(!MODULE.includes("helpWeb") && !MODULE.includes("onWeb"));
  const strings = HELP_ITEMS.flatMap((it) => [it.name, it.say, ...it.steps, ...it.tips]);
  for (const s of strings) assert.ok(!s.includes("on the web"), s);
  for (const table of [en, ko]) for (const k of Object.keys(table)) assert.ok(!k.includes("on the web"), k);
  assert.ok(!Object.values(ko).some((v) => v.includes("웹에서 더 보기")));
});

test("the Dub Agent item lists its example requests under their own heading, with no prefix (owner, 2026-11-19)", () => {
  const agent = HELP_ITEMS.find((it) => it.key === "agent");
  assert.equal(agent.tipsTitle, "Try typing this");
  assert.deepEqual(agent.tips, ["Dub every video in this folder into English", "Fix the lines that run over and remake their voices",
    "Line 3 sounds awkward. Make it more natural", "Dub this video into Japanese too",
    "Get just the subtitle file from this video"]);
  // The first two are Home's Dub Agent chips, word for word.
  const chips = [...HTML.matchAll(/class="home-chip"[^>]*data-prompt="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(agent.tips.slice(0, 2), chips.slice(0, 2));
  // No other item has its own heading, and nothing in Help starts with "Try:" any more.
  assert.deepEqual(HELP_ITEMS.filter((it) => it.tipsTitle).map((it) => it.key), ["agent"]);
  for (const it of HELP_ITEMS) for (const s of [...it.steps, ...it.tips]) assert.ok(!s.startsWith("Try:"), s);
  for (const v of Object.values(ko)) assert.ok(!v.startsWith("이렇게 적어 보세요:"), v);
  for (const k of Object.keys(en)) assert.ok(!k.startsWith("Try: "), k);
  assert.ok(!Object.hasOwn(en, "It uses the Claude or Codex subscription you already have."));
  // The Erase step names the button as the page spells it.
  assert.equal(ko["Erase"], "자막 지우기");
});

// ---- closing and the keyboard ----

test("the X or Escape shuts it, and the keyboard goes back where it was", () => {
  const h = setup();
  const before = h.doc.createElement("button");
  before.focus();
  h.open();
  assert.notEqual(h.doc.activeElement, before);
  h.$("helpOverlay").fire("dismiss");   // the X or Escape (ui/src/escapeKey.mjs)
  assert.equal(h.isOpen(), false);
  assert.equal(h.doc.activeElement, before);
});

test("the arrow keys move between the items, round the ends, and Home and End go to the ends", () => {
  const h = setup();
  h.open();
  const at = () => h.selected().getAttribute("data-key");
  for (const [k, want] of [["ArrowDown", "models"], ["ArrowRight", "advanced"], ["ArrowUp", "models"], ["ArrowLeft", "start"],
                           ["ArrowUp", "support"], ["ArrowDown", "start"], ["End", "support"], ["Home", "start"]]) {
    const e = h.key(k);
    assert.equal(at(), want, k);
    assert.equal(h.doc.activeElement, h.tab(want), `${k}: the keyboard is on it`);
    assert.equal(e.defaultPrevented, true, k);
    assert.equal(h.$("helpSay").textContent, APPROVED[want].say[0], k);
  }
  // Only the selected tab is in the Tab order.
  assert.deepEqual(h.tabs().map((b) => b.getAttribute("tabindex")), ["0", ...Array(10).fill("-1")]);
  assert.equal(h.key("a").defaultPrevented, false);
  assert.equal(at(), "start");
});

// ---- the words ----

test("every word the module uses is in both tables, and the Korean is the approved Korean", () => {
  const pairs = [...Object.entries(FRAME)];
  for (const a of Object.values(APPROVED)) {
    pairs.push(a.name, a.say, ...a.steps, ...a.tips, ...(a.tipsTitle ? [a.tipsTitle] : []));
  }
  for (const [key, korean] of pairs) {
    assert.equal(en[key], key, `ui.en.json: ${key}`);
    assert.ok(korean && korean !== key, `ui.ko.json has no Korean for: ${key}`);
    assert.equal(ko[key], korean, `ui.ko.json: ${key}`);
  }
  // And the module uses no other item words than these.
  const used = HELP_ITEMS.flatMap((it) => [it.name, it.say, ...it.steps, ...it.tips]);
  const approved = Object.values(APPROVED).flatMap((a) => [a.name[0], a.say[0], ...a.steps.map((s) => s[0]), ...a.tips.map((s) => s[0])]);
  assert.deepEqual(used, approved);
});

test("the controls the steps name are called what the page calls them", () => {
  for (const label of ["Start dubbing", "Choose a model", "Step models", "All-in-one dubbing model", "Advanced",
                       "Apply changes", "Erase", "Download", "Send feedback", "Send",
                       "Dub every video in this folder into English", "Fix the lines that run over and remake their voices"]) {
    assert.ok(Object.hasOwn(en, label), label);
  }
  assert.ok(Object.hasOwn(en, "up to {n} credits charged"));
  assert.equal(ko["up to {n} credits charged"], "최대 {n}크레딧 차감");
});

test("no dash in any of its words, in either language", () => {
  const words = [...Object.keys(FRAME), ...HELP_ITEMS.flatMap((it) => [it.name, it.say, ...it.steps, ...it.tips])];
  for (const w of words) {
    assert.ok(!w.includes("—"), w);
    assert.ok(!(ko[w] ?? "").includes("—"), ko[w]);
  }
  assert.ok(!MODULE.match(/t\("[^"]*—/), "a dash in a t() sentence");
});

test("every picture an item names is in static/help, in both languages (owner, 2026-11-19)", () => {
  // A missing file is silent on the page (the item just shows its words), so
  // the release would go out without anybody seeing a broken picture.
  const names = HELP_ITEMS.filter((it) => it.picture).flatMap((it) => ["ko", "en"].map((lang) => helpPicture(it.key, lang)));
  assert.equal(names.length, 18);
  for (const name of names) {
    const bytes = readFileSync(new URL(`../../static${name}`, import.meta.url));
    assert.ok(bytes.length > 5000, `${name} is ${bytes.length} bytes`);
    assert.deepEqual([bytes[0], bytes[1]], [0xff, 0xd8], `${name} is not a JPEG`);
  }
});
