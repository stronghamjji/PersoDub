// The e2e runs' own helpers that need no app: node --test tests/e2e/lib/cdp.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { translator, blockPaid, PAID_GUARD } from "./cdp.mjs";

test("a run reads the page's words with {app} as the name the page shows", () => {
  const ko = translator({ "What {app} does": "{app}로 할 수 있는 일", "{n} of {all}": "{all}개 중 {n}개" }, "PersoDub");
  assert.equal(ko("What {app} does"), "PersoDub로 할 수 있는 일");
  assert.equal(ko("What {app} does", { app: "Other" }), "Other로 할 수 있는 일");
  assert.equal(ko("{n} of {all}", { n: 2 }), "{all}개 중 2개", "a value not given stays as written");
  assert.equal(translator({}, "Another")("What {app} does"), "What Another does");
});

test("paid requests are refused unless the run allows them, free ones go", async () => {
  assert.equal(blockPaid, process.env.E2E_ALLOW_PAID !== "1");
  const sent = [], window = { fetch: async (url) => { sent.push(url); return "sent"; } };
  new Function("window", `return ${PAID_GUARD}`)(window);
  const post = (url, body) => window.fetch(url, { method: "POST", body });
  const form = new FormData();
  form.set("translate_engine", "gemini");
  await assert.rejects(post("/api/dub/start", form), /translate_engine=gemini/);
  await assert.rejects(post("/api/voice", JSON.stringify({ text: "a", model: "perso" })), /model=perso/);
  await assert.rejects(post("/api/dub/jobs/x/perso/proofread"), /a Perso route/);
  assert.equal(window.__e2eBlocked.length, 3);
  form.set("translate_engine", "hunyuan");
  await post("/api/dub/start", form);
  await window.fetch("/api/voice/perso/voices?language=ko");
  assert.deepEqual(sent, ["/api/dub/start", "/api/voice/perso/voices?language=ko"]);
});
