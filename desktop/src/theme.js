import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The page's light/dark pick (ui/src/theme.mjs), kept by the shell in a file
// beside its other state, because the window and the waiting screens of the
// next launch open before the page can say (owner, 2026-11-24).
const FILE = "theme";

export function readTheme(dir) {
  try { return readFileSync(join(dir, FILE), "utf8").trim() === "light" ? "light" : "dark"; } catch { return "dark"; }
}

export function writeTheme(dir, name) {
  try { writeFileSync(join(dir, FILE), name === "dark" ? "dark" : "light"); } catch { /* next launch opens dark */ }
}

// The frame behind the page and the Windows title bar's buttons: the page's
// own --background and --foreground (static/css/app.css), which a change
// there must be followed by here, or the title bar shows as a stripe.
const FRAME = {
  light: { background: "#ffffff", symbol: "#0f131d" },
  dark: { background: "#16191f", symbol: "#ededf0" },
};
export function frameColors(name) {
  return name === "dark" ? FRAME.dark : FRAME.light;
}
