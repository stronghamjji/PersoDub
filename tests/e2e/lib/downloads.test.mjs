import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refusal } from "./downloads.mjs";

test("only a folder of the test's own is taken", () => {
  const base = mkdtempSync(join(tmpdir(), "e2e-dl-")), home = join(base, "Downloads"), own = join(base, "test");
  for (const d of [home, own, join(home, "in")]) mkdirSync(d);
  assert.equal(refusal(own, home), "");
  for (const bad of [undefined, "", "test", join(base, "none"), home, join(home, "in"), base]) assert.ok(refusal(bad, home), String(bad));
});
