import { readdirSync, lstatSync, openSync, readSync, closeSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

// Apple's notary opens every archive inside the app and wants each Mach-O
// file in it signed with the Developer ID, hardened runtime and a secure
// timestamp -- the runtime bundle (installSpec.js bundledRuntime: Python,
// the app venv, ffmpeg) was refused on 222 of them (2026-11-09). So the
// bundle's binaries are signed before they are archived, on the build Mac.

// The first four bytes of a Mach-O file: 64- and 32-bit, either byte order,
// and the fat (universal) header. A Java class file starts like a fat header
// (cafebabe) and then its version number, which is far above any count of
// architectures: that tells the two apart.
const THIN = new Set(["cffaedfe", "cefaedfe", "feedfacf", "feedface"]);
export function isMachO(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const head = Buffer.alloc(8);
    const n = readSync(fd, head, 0, 8, 0);
    if (n < 8) return false;
    const magic = head.subarray(0, 4).toString("hex");
    if (THIN.has(magic)) return true;
    return magic === "cafebabe" && head.readUInt32BE(4) < 0x20;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Every Mach-O file under root, links left out (their targets are listed
 *  where they are), sorted so a log reads the same twice. */
export function machOFiles(root) {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const st = lstatSync(path);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(path);
      else if (st.isFile() && isMachO(path)) found.push(path);
    }
  };
  walk(root);
  return found.sort();
}

/** codesign's arguments for one file: what the notary asks for, with the
 *  runtime's own entitlements (entitlements.runtime.plist). */
export function codesignArgs(path, { identity, entitlements }) {
  return ["--force", "--options", "runtime", "--timestamp", "--entitlements", entitlements, "--sign", identity, path];
}

/** Signs every Mach-O file under root; the number signed. Signing is
 *  idempotent, so a cached folder signed on an earlier build is simply
 *  signed again. */
export function signRuntime(root, { identity, entitlements, exec = execFileSync }) {
  const files = machOFiles(root);
  for (const file of files) exec("codesign", codesignArgs(file, { identity, entitlements }), { stdio: "pipe" });
  return files.length;
}
