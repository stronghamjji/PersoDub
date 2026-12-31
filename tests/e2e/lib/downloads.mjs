// Where a run's downloads land. The runs take the files they saved out of that
// folder and remove its emptied dated folders, so it is never the person's own
// Downloads: E2E_DOWNLOADS names a folder made for the test, and the app under
// test saves there (PERSODUB_DOWNLOAD_DIR in its kit's kit.env, or Settings >
// Storage > Change). A run without it, or on an app that saves elsewhere, stops
// before its first step.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, isAbsolute } from "node:path";

const real = (p) => (existsSync(p) ? realpathSync(p) : p);
const inside = (dir, p) => { const r = relative(real(dir), real(p)); return !r.startsWith("..") && !isAbsolute(r); };

/** Why `dir` cannot be a run's downloads folder, or "". */
export function refusal(dir, home = join(homedir(), "Downloads")) {
  if (!dir) return "set E2E_DOWNLOADS to a test folder: a run moves and removes files where the app saves them";
  if (!isAbsolute(dir) || !existsSync(dir)) return "E2E_DOWNLOADS is not a folder that exists, given by its whole path";
  if (inside(home, dir) || inside(dir, home)) return "E2E_DOWNLOADS is the person's own Downloads, or holds it or is in it";
  return "";
}

/** The run's downloads folder, or the end of the run. */
export function downloadsDir() {
  const no = refusal(process.env.E2E_DOWNLOADS);
  if (no) { console.error(no); process.exit(2); }
  return process.env.E2E_DOWNLOADS;
}

/** Throws unless the app on the control port saves into the run's downloads folder. */
export async function savesThere(app) {
  const folder = await app.inPage(async () => (await window.persodubShell?.downloadFolder?.())?.folder || "");
  if (!folder || real(folder) !== real(downloadsDir())) throw new Error("this app does not save into E2E_DOWNLOADS; nothing was pressed");
}
