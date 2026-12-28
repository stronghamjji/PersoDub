// A guard on every address into perso.ai the app carries. The owner's rule: a link that leaves the
// app for Perso has the utm tail (utm_source, utm_medium, utm_campaign, utm_term, utm_content)
// so Perso's analytics see the visit. A link written bare in a new place is how that went missing
// again and again; this fails the build when one appears (owner, 2026-12-20).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url)).replace(/\\/g, "/");
const read = (rel) => readFileSync(ROOT + rel, "utf8");
const list = (dir, ok) => readdirSync(ROOT + dir, { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? list(`${dir}/${e.name}`, ok) : ok(e.name) ? [`${dir}/${e.name}`] : []);

const SOURCES = [
  "static/index.html",
  ...list("ui/src", (n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs")),
  ...list("desktop/src", (n) => n.endsWith(".js")),
  "desktop/main.js",
  ...list("desktop/screens", (n) => n.endsWith(".html")),
  ...list("app", (n) => n.endsWith(".py")),
].sort();

// Every address with perso.ai in it, file by file, and why it may stay as it is. To add a line you must
// be able to say one of: it is an API or file address and no page is opened; a helper (persoLink in
// ui/src/persoLinks.mjs, _with_utm in app/perso_client.py) adds the tail before it is opened; or it
// is a default the settings (GET /api/settings perso_*_link) replace with the tagged one. Otherwise
// put the address through the helper.
const API = "an API or file address, no page is opened";
const HELPER = "opened only through the utm helper";
const ALLOWED = {
  "static/index.html": {
    "https://perso.ai/en/workspace/space-settings?tab=Subscription": "default href of the Recharge links before the settings are read; perso_recharge_link replaces it",
    "https://developers.perso.ai/api-keys": "default href of the key links; the settings' perso_signup_link replaces it",
  },
  "ui/src/app.mjs": {
    "https://perso.ai/workspace/vt": "fallback of the Perso button before the settings load; the settings' perso_workspace_link is tagged",
  },
  "ui/src/feedbackSheet.mjs": {
    "https://info.perso.ai/policy-perso-saas/policy/privacy-policy/docs/260619.html": "privacy policy (ko), " + HELPER + " (app.mjs, utm_content privacy_policy)",
    "https://info.perso.ai/policy-perso-saas/policy/privacy-policy-en/docs/260619.html": "privacy policy (en), " + HELPER + " (app.mjs, utm_content privacy_policy)",
  },
  "ui/src/keyWindow.mjs": {
    "https://developers.perso.ai/api-keys": "key link default; the settings' perso_signup_link replaces it",
  },
  "ui/src/persoLinks.mjs": {
    "https://perso.ai/en/workspace/vt/detail/": "result page, " + HELPER + " (persoResultLink)",
    "https://perso.ai/workspace/vt": "result page fallback, " + HELPER + " (persoResultLink)",
  },
  "app/perso_client.py": {
    "https://api.perso.ai": "Perso's API host, " + API,
    "https://portal-media.perso.ai": "Perso's media host, " + API,
    "https://perso.ai/workspace/vt?pricing": "default of the recharge, pricing and STT pricing links, each through _with_utm",
    "https://developers.perso.ai/api-keys": "default of the sign-up link, through _with_utm",
    "https://perso.ai/workspace/vt": "default of the workspace link, through _with_utm",
    "https://api.perso.ai/file/api/upload/video": "Perso's upload API, " + API,
  },
  "app/mcp_server.py": {
    "https://perso.ai/en/workspace/vt/detail/": "result link given to Claude, tagged in the same line with the settings' perso_utm",
  },
};

const perso = /https?:\/\/[\w.-]*perso\.ai[^\s"'`)<>\\]*/g;
const found = (rel) => [...new Set((read(rel).match(perso) || []).map((u) => u.replace(/[.,;:]+$/, "")).map((u) => u.replace(/\$\{.*$/, "").replace(/%s.*$/, "")))].sort();

test("every perso.ai address in the app is in the table with a reason, so none is opened without the utm tail", () => {
  const seen = {};
  for (const rel of SOURCES) { const urls = found(rel); if (urls.length) seen[rel] = urls; }
  const how = "Each address into Perso must go through the utm helper (persoLink / _with_utm), or, if it already does or is no page, be added to ALLOWED in ui/src/outboundLinks.test.mjs with the reason in one line.";
  assert.deepEqual(Object.keys(seen), Object.keys(ALLOWED).sort(), `A file with a perso.ai address is new or gone. ${how}`);
  for (const rel of Object.keys(ALLOWED)) {
    assert.deepEqual(seen[rel], Object.keys(ALLOWED[rel]).sort(), `${rel}: a perso.ai address is new or gone. ${how}`);
  }
});

// A bare perso.ai href in the page is only fine on a link the settings give the tagged address to.
const SWAPPED_IDS = ["draftRechargeLink", "persoRechargeLink", "keyLink", "persoSignupLink"];

test("a perso.ai href in index.html is on a link the page swaps for the tagged address once the settings are read", () => {
  const html = read("static/index.html");
  const code = SOURCES.filter((r) => r.startsWith("ui/src/")).map(read).join("\n");
  const hrefs = [...html.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]).filter((a) => /href="[^"]*perso\.ai/.test(a));
  assert.ok(hrefs.length >= 4);
  for (const a of hrefs) {
    const id = (a.match(/\bid="([^"]+)"/) || [])[1];
    assert.ok(SWAPPED_IDS.includes(id), `a link to Perso with no utm tail: ${a}. Give it an id the page swaps (and list it here), or open it through persoLink.`);
  }
  // `$("id")` followed, near, by an assignment to .href (draftSetup.mjs holds it in a variable first).
  for (const id of SWAPPED_IDS) assert.ok(new RegExp(`\\("${id}"\\)[^;]{0,60};?[\\s\\S]{0,200}?\\.href\\s*=`).test(code), `${id} is never given the tagged address`);
});

// The calls whose button name (utm_content) must be there; the argument's place is counted from 0.
const CALLS = [
  { name: "persoLink", at: 1, files: SOURCES.filter((r) => r.startsWith("ui/src/")), skip: /function\s+$/ },
  { name: "_with_utm", at: 1, files: SOURCES.filter((r) => r.endsWith(".py")), skip: /def\s+$/ },
];

function args(src, open) {
  const out = []; let depth = 0, from = open + 1, quote = "";
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
    if (`"'\``.includes(c)) quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) { if (--depth === 0) { out.push(src.slice(from, i).trim()); return out; } }
    else if (c === "," && depth === 1) { out.push(src.slice(from, i).trim()); from = i + 1; }
  }
  return out;
}

test("every call of a utm helper names the button (utm_content)", () => {
  for (const { name, at, files, skip } of CALLS) {
    let calls = 0;
    for (const rel of files) {
      const src = read(rel);
      for (const m of src.matchAll(new RegExp(`\\b${name}\\(`, "g"))) {
        if (skip.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
        calls++;
        const content = args(src, m.index + name.length)[at];
        assert.ok(content && !/^(""|''|``|None|undefined|null)$/.test(content), `${rel}: ${name}( has no utm_content as its argument ${at + 1}`);
      }
    }
    assert.ok(calls > 0, `no ${name}( call found, the check reads nothing`);
  }
});

test("the feedback form's privacy policy link is opened through persoLink as utm_content privacy_policy", () => {
  assert.match(read("ui/src/app.mjs"), /openUrl: \(url\) => window\.open\(persoLink\(url, "privacy_policy", savedSettings\(\)\?\.perso_utm\)/);
});
