// The functional sweep: every screen's buttons and options, pressed the way a
// person does, one area module after another, against the running app. Each
// module in tests/e2e/sweep/ exports `area` (a name) and `steps`, an array of
// { name, run(app, ctx) } where run returns a one-line note on success and
// throws on failure, or throws Skip (lib/cdp.mjs) when this computer cannot
// run it. Not part of any test suite: needs the app on a control port.
//
//   node tests/e2e/sweep.mjs --video <clip> [--srt <file>] [--out <folder>] [--port 9333] [--only home,settings]
//       [--fixtures <folder>]
//
// E2E_DOWNLOADS=<folder> is required: a test folder the app under test saves its downloads into (lib/downloads.mjs).
// Paid requests (Perso, ChatGPT, Gemini) are refused unless E2E_ALLOW_PAID=1 (lib/cdp.mjs blockPaid).
// --fixtures is where the import area finds (or makes) its odd inputs; --video's folder when left out.
// PERSODUB_KIT_DIR=<the app's kit>: Settings > Privacy's switch is turned only on a kit whose kit.env has the three preview lines (lib/kit.mjs), skipped otherwise.
// Writes NN-<area>-<step>.png, report.md and report.json into <folder>; exits 1 when a step fails.
import { parseArgs } from "node:util";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { connect, Skip, blockPaid } from "./lib/cdp.mjs";
import { downloadsDir, savesThere } from "./lib/downloads.mjs";
import { dropOwnDubs } from "./lib/home.mjs";

const { values: opt } = parseArgs({ options: {
  video: { type: "string" }, srt: { type: "string" }, out: { type: "string" }, port: { type: "string", default: "9333" },
  only: { type: "string" }, fixtures: { type: "string" } } });
if (!opt.video || !existsSync(opt.video)) {
  console.error("usage: node tests/e2e/sweep.mjs --video <short mp4 with speech> [--srt <file>] [--out <folder>] [--port 9333] [--only a,b] [--fixtures <folder>]");
  process.exit(2);
}
downloadsDir();
const dir = join(import.meta.dirname, "sweep");
const only = opt.only ? new Set(opt.only.split(",")) : null;
const modules = [], known = [];
for (const f of readdirSync(dir).filter((f) => f.endsWith(".mjs")).sort()) {
  const m = await import(pathToFileURL(join(dir, f)).href);
  known.push(m.area);
  if (!only || only.has(m.area)) modules.push(m);
}
// A misspelt --only name used to be skipped without a word, and its area never ran.
const unknown = only ? [...only].filter((a) => !known.includes(a)) : [];
if (unknown.length) {
  console.error(`no such area: ${unknown.join(", ")} (the areas: ${known.join(", ")})`);
  process.exit(2);
}
const startedAt = new Date();
const clock = (d = new Date()) => d.toLocaleString("sv-SE");
const stamp = clock(startedAt).replace(/[-:]/g, "").replace(" ", "-");
const out = resolve(opt.out || `e2e-sweep-${stamp}`);
mkdirSync(out, { recursive: true });
const app = await connect({ port: opt.port, out });
await savesThere(app);
const ctx = { video: resolve(opt.video), srt: opt.srt ? resolve(opt.srt) : "", out, stamp, state: {},
              fixtures: resolve(opt.fixtures || dirname(resolve(opt.video))) };

// Put back at the end: the grid's fold, which a step may open to reach a card (lib/cdp.mjs click).
// The Dub Agent column's open state too: a step that fails with the column open leaves it so for
// every later run, and the editor's script then has almost no room (seen 2026-11-29).
const KEPT_KEYS = ["persodub.home.projectsFolded", "persodub.layout.agentOpen"];
const keptWas = await app.inPage((ks) => ks.map((k) => localStorage.getItem(k)), KEPT_KEYS).catch(() => null);
const results = [];
let n = 0;
for (const m of modules) {
  for (const step of m.steps) {
    n += 1;
    const tag = `${String(n).padStart(2, "0")}-${m.area}-${step.name.replace(/[^\w가-힣-]+/g, "-")}`;
    const t0 = Date.now();
    const row = { area: m.area, step: step.name, result: "pass", seconds: 0, note: "", shot: "" };
    const guarded = () => (blockPaid ? app.inPage(() => (window.__e2eBlocked || []).length).catch(() => 0) : 0);
    const blockedBefore = await guarded();
    try {
      row.note = (await step.run(app, ctx)) || "";
    } catch (e) {
      row.result = e instanceof Skip ? "skip" : "fail";
      row.note = e.message;
      // A step that failed because the paid guard refused its request did not run: skipped, with the request named.
      const blocked = row.result === "fail" ? await guarded() - blockedBefore : 0;
      if (blocked > 0) {
        const last = await app.inPage(() => window.__e2eBlocked.at(-1)).catch(() => ({}));
        row.result = "skip";
        row.note = `the guard refused ${blocked} paid request(s), last ${last.method} ${last.url} (${last.why}); the step's own words: ${e.message}`;
      }
      if (row.result === "fail") try { row.html = await app.snippet(step.looks || ["body"]); } catch { /* the page is gone */ }
    }
    row.seconds = Math.round((Date.now() - t0) / 100) / 10;
    try { row.shot = await app.shot(tag); } catch { /* no picture */ }
    // Pictured as it was left; then put away, so one failure is not the next step's too.
    if (row.result !== "pass") {
      try {
        const left = await app.putAway();
        if (left.length) row.note += ` (closed after it: ${left.join(", ")})`;
      } catch (e) { row.note += ` (could not close what it left open: ${e.message})`; }
    }
    results.push(row);
    console.log(`${{ pass: "ok  ", skip: "skip", fail: "FAIL" }[row.result]} ${m.area} · ${step.name} · ${row.seconds}s · ${row.note.slice(0, 120)}`);
    if (row.result !== "pass" && step.stopsArea) {
      for (const rest of m.steps.slice(m.steps.indexOf(step) + 1)) results.push({ area: m.area, step: rest.name, result: "not run", seconds: 0, note: "", shot: "" });
      break;
    }
  }
}
await dropOwnDubs(app, ctx).then((gone) => gone && console.log(`deleted ${gone} dub(s) this run made to work on`),
  (e) => console.log(`could not delete this run's own dubs (${Object.values(ctx.state.ownDubs).join(", ")}): ${e.message}`));
if (keptWas) await app.inPage((ks, vs) => { ks.forEach((k, i) => (vs[i] === null ? localStorage.removeItem(k) : localStorage.setItem(k, vs[i]))); return true; }, KEPT_KEYS, keptWas).catch(() => {});
const blocked = blockPaid ? await app.inPage(() => window.__e2eBlocked || []).catch(() => []) : null;
app.close();
const passed = results.filter((r) => r.result === "pass").length;
const failed = results.filter((r) => r.result === "fail").length;
const skipped = results.filter((r) => r.result === "skip").length;
const md = [
  "# PersoDub functional sweep", "",
  `- Run: ${clock(startedAt)} to ${clock()} (${Intl.DateTimeFormat().resolvedOptions().timeZone}), ${Math.round((Date.now() - startedAt) / 1000)} s`,
  `- App: ${app.origin} (${app.page.name}), page in ${app.page.lang}, ${app.page.width}x${app.page.height}`,
  `- Result: ${failed ? "FAIL" : "PASS"}, ${passed} of ${results.length} steps passed (${failed} failed, ${skipped} skipped)`,
  ...(blocked ? [`- Paid requests refused (E2E_ALLOW_PAID is not 1): ${blocked.length}${blocked.map((b) => ` · ${b.at} ${b.method} ${b.url} (${b.why})`).join("")}`] : []), "",
  "| # | Area | Step | Result | Seconds | Note |", "|---|---|---|---|---:|---|",
  ...results.map((r, i) => `| ${i + 1} | ${r.area} | ${r.shot ? `[${r.step}](${r.shot})` : r.step} | ${r.result} | ${r.seconds} | ${r.note.replace(/\|/g, "/")} |`),
  "",
  ...results.filter((r) => r.result === "fail").flatMap((r) => [`## ${r.area} · ${r.step} failed`, "", r.note, "", "```html", r.html || "", "```", ""]),
];
writeFileSync(join(out, "report.md"), md.join("\n"));
writeFileSync(join(out, "report.json"), JSON.stringify({ startedAt, app: app.origin, name: app.page.name, lang: app.page.lang, results }, null, 2));
console.log(`\n${failed ? "FAIL" : "PASS"}: ${passed}/${results.length}; ${out}/report.md`);
process.exit(failed ? 1 : 0);
