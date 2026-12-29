import { test } from "node:test";
import assert from "node:assert/strict";
import { persoLink, persoPricingLink, persoResultLink } from "./persoLinks.mjs";

// Every link into Perso says which app, version and button it came from.
test("persoLink puts the app's utm tail and the button on a Perso link, or leaves it bare without a tail", () => {
  const utm = "utm_source=persodub-mac&utm_medium=desktop-app&utm_campaign=desktop_app&utm_term=v0.9.1";
  assert.equal(persoLink("https://perso.ai/dubbing/desktop-app", "help", utm),
    "https://perso.ai/dubbing/desktop-app?utm_source=persodub-mac&utm_medium=desktop-app&utm_campaign=desktop_app&utm_term=v0.9.1&utm_content=help");
  assert.equal(persoLink("https://perso.ai/x?tab=1", "about", utm).startsWith("https://perso.ai/x?tab=1&utm_source="), true);
  assert.equal(persoLink("https://perso.ai/dubbing/desktop-app", "help", ""), "https://perso.ai/dubbing/desktop-app");
});

// Open in Perso: the project's page the owner read off the real site, or the
// workspace when the job never learnt its project.
test("a Perso API dubbing's result link is its project's page on Perso, or the workspace without one", () => {
  const utm = "utm_source=persodub-mac&utm_medium=desktop-app&utm_campaign=desktop_app&utm_term=v0.9.1";
  assert.equal(persoResultLink(435920, utm),
    "https://perso.ai/en/workspace/vt/detail/435920?utm_source=persodub-mac&utm_medium=desktop-app&utm_campaign=desktop_app&utm_term=v0.9.1&utm_content=result");
  assert.equal(persoResultLink(undefined, utm).startsWith("https://perso.ai/workspace/vt?utm_source="), true);
  assert.equal(persoResultLink("435920/../x", ""), "https://perso.ai/workspace/vt", "only a project number goes into the address");
});

// The menu's Perso Dubbing button (owner, 2026-12-29): the public price page, saying the open-source app sent it.
test("the Perso Dubbing button opens Perso's price page with the app's utm tail and sidebar_pricing", () => {
  const utm = "utm_source=desktop_app&utm_medium=desktop-app&utm_campaign=desktop_app_opensource&utm_term=v1.3.0";
  assert.equal(persoPricingLink(utm),
    "https://perso.ai/pricing?utm_source=desktop_app&utm_medium=desktop-app&utm_campaign=desktop_app_opensource&utm_term=v1.3.0&utm_content=sidebar_pricing");
});
