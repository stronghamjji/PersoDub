import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { join, sep } from "node:path";
import { tmpdir } from "node:os";
import { isMachO, machOFiles, codesignArgs, signRuntime } from "./signRuntime.js";

function tree() {
  const root = mkdtempSync(join(tmpdir(), "odsign-"));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "lib", "pkg"), { recursive: true });
  writeFileSync(join(root, "bin", "python3.11"), Buffer.concat([Buffer.from("cffaedfe", "hex"), Buffer.alloc(64, 1)]));
  writeFileSync(join(root, "lib", "pkg", "ext.so"), Buffer.concat([Buffer.from("feedfacf", "hex"), Buffer.alloc(64, 2)]));
  // A universal (fat) binary: two architectures.
  writeFileSync(join(root, "lib", "libfat.dylib"), Buffer.concat([Buffer.from("cafebabe00000002", "hex"), Buffer.alloc(64, 3)]));
  // A Java class file starts the same way, then its version (52): not Mach-O.
  writeFileSync(join(root, "lib", "pkg", "Thing.class"), Buffer.concat([Buffer.from("cafebabe00000034", "hex"), Buffer.alloc(64, 4)]));
  writeFileSync(join(root, "lib", "pkg", "mod.py"), "print('hi')\n");
  writeFileSync(join(root, "lib", "pkg", "tiny"), Buffer.from("cf", "hex"));
  // A Windows without Developer Mode refuses a symlink (EPERM): the link is
  // then simply not part of the tree, and the rest of the test still holds.
  try { symlinkSync(join(root, "bin", "python3.11"), join(root, "bin", "python")); } catch { /* no links here */ }
  return root;
}

test("Mach-O files are known by their first bytes, not their names; links and look-alikes are left out", () => {
  const root = tree();
  assert.equal(isMachO(join(root, "bin", "python3.11")), true);
  assert.equal(isMachO(join(root, "lib", "pkg", "Thing.class")), false);
  assert.equal(isMachO(join(root, "lib", "pkg", "mod.py")), false);
  assert.equal(isMachO(join(root, "nowhere")), false);
  // Compared with forward slashes: the module is macOS-only but its tests
  // also run on the Windows machines (CI, the other development PC).
  assert.deepEqual(machOFiles(root).map((p) => p.slice(root.length + 1).split(sep).join("/")),
    ["bin/python3.11", "lib/libfat.dylib", "lib/pkg/ext.so"]);
});

test("each file is signed with the identity, hardened runtime, a timestamp and the runtime's entitlements", () => {
  const root = tree();
  const calls = [];
  const n = signRuntime(root, { identity: "Developer ID Application: X", entitlements: "/e.plist",
                                exec: (cmd, args) => calls.push([cmd, args]) });
  assert.equal(n, 3);
  assert.equal(calls.length, 3);
  for (const [cmd, args] of calls) {
    assert.equal(cmd, "codesign");
    assert.deepEqual(args.slice(0, 8), ["--force", "--options", "runtime", "--timestamp", "--entitlements", "/e.plist", "--sign", "Developer ID Application: X"]);
  }
  assert.deepEqual(codesignArgs("/f", { identity: "I", entitlements: "/e" }).slice(-1), ["/f"]);
});
