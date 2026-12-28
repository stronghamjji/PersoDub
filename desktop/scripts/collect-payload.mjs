// Build-time payload collector: gathers everything the installer needs into
// resources/payload/ so electron-builder can bundle it as extraResources.
import { cpSync, rmSync, mkdirSync, existsSync, readFileSync, writeFileSync, readdirSync, chmodSync, statSync } from "node:fs";
import { join, dirname, relative, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { BUILD_ENV, BUILD_KEYS, buildEnvText } from "../src/edition.js";
import { PYTHON_URL, PYTHON_SHA256, FFMPEG_ZIP_URL, FFMPEG_ZIP_SHA256, RUNTIME_DIR } from "../src/installSpec.js";
import { IS_WIN, standalonePython, exeName, venvBin } from "../src/platform.js";
import { tarBinary } from "../src/extract.js";
import { download } from "../src/download.js";
import { signRuntime } from "../src/signRuntime.js";

const DESKTOP = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO = dirname(DESKTOP);
const OUT = join(DESKTOP, "resources", "payload");
// What the runtime bundle downloads, kept between builds (resources/ is not
// in git): the Python archive, unpacked once to fetch the wheels with, and
// static-ffmpeg's archive.
const CACHE = join(DESKTOP, "resources", "runtime-cache");
// On a Mac the bundle's binaries are signed before they are archived, with
// the identity the build exports for electron-builder (CSC_NAME): Apple's
// notary opens the archives and refuses an unsigned Mach-O inside (2026-11-09,
// 222 of them). Without an identity the bundle is made unsigned, which a dev
// run accepts and a notarized build does not.
const SIGN = process.platform === "darwin" ? (process.env.CSC_NAME || "") : "";
const ENTITLEMENTS = join(DESKTOP, "entitlements.runtime.plist");

// The runtime parts a first launch would otherwise download (installSpec.js
// bundledRuntime), gathered for the platform this build runs on: the Python
// archive by its pinned checksum; the app venv's wheels, fetched by that very
// Python so their tags are the kit's (a Windows wheel set cannot come from a
// Mac -- the Windows installer is built on Windows); and the ffmpeg pair out
// of static-ffmpeg's own archive, repacked on their own.
async function bundleRuntime() {
  const plat = `${process.platform}-${process.arch}`;
  const out = join(OUT, RUNTIME_DIR);
  // The wheels ship on Windows only. The notary refuses the unsigned
  // binaries inside a wheel too, and a wheel cannot be re-signed (pip checks
  // every file against its RECORD), so a Mac bundle carries none: there the
  // venv-app step's fallback downloads, as it always did.
  const wheels = IS_WIN ? join(out, "wheels") : join(CACHE, `wheels-${plat}`);
  mkdirSync(wheels, { recursive: true });
  mkdirSync(out, { recursive: true });
  mkdirSync(CACHE, { recursive: true });
  const log = (line) => console.log(`payload: ${line}`);
  if (process.platform === "darwin" && !SIGN) log("runtime bundle NOT signed (no CSC_NAME): fine for a dev run, refused by the notary");
  const sign = (dir, what) => {
    if (!SIGN) return;
    const n = signRuntime(dir, { identity: SIGN, entitlements: ENTITLEMENTS });
    log(`${what}: ${n} binaries signed (hardened runtime, timestamp)`);
  };

  const tarball = join(CACHE, `python-${plat}.tar.gz`);
  await download(PYTHON_URL, tarball, { sha256: PYTHON_SHA256, what: "python", log });

  const pyDir = join(CACHE, `python-${plat}`);
  const py = standalonePython(join(pyDir, "python"));
  if (!existsSync(py)) {
    rmSync(pyDir, { recursive: true, force: true });
    mkdirSync(pyDir, { recursive: true });
    execFileSync(tarBinary(), ["-xf", tarball, "-C", pyDir]);
  }
  // Signed, the archive is remade from the unpacked copy; otherwise the
  // downloaded archive goes as it is, its checksum already checked.
  if (SIGN) {
    sign(join(pyDir, "python"), "python");
    execFileSync(tarBinary(), ["-czf", join(out, "python.tar.gz"), "-C", pyDir, "python"]);
  } else {
    cpSync(tarball, join(out, "python.tar.gz"));
  }
  execFileSync(py, ["-m", "pip", "wheel", "-q", "-r", join(REPO, "requirements.txt"), "-w", wheels], { stdio: "inherit" });
  // pip itself, so the venv's pip upgrade needs no index either.
  execFileSync(py, ["-m", "pip", "download", "-q", "--no-deps", "pip", "-d", wheels], { stdio: "inherit" });
  log(`${readdirSync(wheels).length} wheels for the app venv`);

  // The app venv itself, made from those wheels the way the venv-app step
  // makes it (installSpec.js venvStep: the OS trust hook first, then pip,
  // then the list), archived under its kit name so it unpacks straight into
  // the kit. It still points at the Python above; the step moves it
  // (relocateVenv). The wheels stay beside it for an update that re-opens
  // the step on a kit that already has a venv.
  const venvRoot = join(CACHE, `venv-${plat}`);
  const venv = join(venvRoot, "app_venv");
  rmSync(venvRoot, { recursive: true, force: true });
  mkdirSync(venvRoot, { recursive: true });
  execFileSync(py, ["-m", "venv", venv]);
  const venvPy = venvBin(venv, "python");
  const trustDir = join(DESKTOP, "vendor", "truststore");
  const local = ["--no-index", "--find-links", wheels];
  execFileSync(venvPy, ["-m", "pip", "install", "-q", "--no-cache-dir", "--no-index", "--find-links", trustDir, "truststore"], { stdio: "inherit" });
  const site = IS_WIN ? join(venv, "Lib", "site-packages") : join(venv, "lib", basename(py), "site-packages");
  cpSync(join(trustDir, "persodub_truststore.py"), join(site, "persodub_truststore.py"));
  writeFileSync(join(site, "persodub_truststore.pth"), "import persodub_truststore\n");
  execFileSync(venvPy, ["-m", "pip", "install", "-q", ...local, "--upgrade", "pip"], { stdio: "inherit" });
  execFileSync(venvPy, ["-m", "pip", "install", "-q", ...local, "-r", join(REPO, "requirements.txt")], { stdio: "inherit" });
  sign(venv, "app venv");
  execFileSync(tarBinary(), ["-czf", join(out, "app_venv.tar.gz"), "-C", venvRoot, "app_venv"]);
  log(`app venv archived: ${(statSync(join(out, "app_venv.tar.gz")).size / 1024 ** 2).toFixed(0)} MB`);

  const zip = join(CACHE, `ffmpeg-${plat}.zip`);
  await download(FFMPEG_ZIP_URL, zip, { sha256: FFMPEG_ZIP_SHA256, what: "ffmpeg", log });
  const unpacked = join(CACHE, `ffmpeg-${plat}`);
  const pair = join(CACHE, `ffmpeg-${plat}-pair`);
  for (const d of [unpacked, pair]) {
    rmSync(d, { recursive: true, force: true });
    mkdirSync(d, { recursive: true });
  }
  execFileSync(tarBinary(), ["-xf", zip, "-C", unpacked]);
  // The two programs wherever the archive put them, side by side in the pair.
  const files = readdirSync(unpacked, { recursive: true }).map(String);
  for (const name of [exeName("ffmpeg"), exeName("ffprobe")]) {
    const found = files.find((f) => basename(f) === name);
    if (!found) throw new Error(`${name} is not in ${zip}`);
    cpSync(join(unpacked, found), join(pair, name));
    if (!IS_WIN) chmodSync(join(pair, name), 0o755);
  }
  sign(pair, "ffmpeg");
  execFileSync(tarBinary(), ["-czf", join(out, "ffmpeg.tar.gz"), "-C", pair, exeName("ffmpeg"), exeName("ffprobe")]);
  log(`runtime bundled for ${plat} at ${out}`);
}
// CAMPPLUS_SRC has no default: the CAM++ model file is not in this repo, so
// the packager must point at their own copy.
export function resolveCampplusSrc(env) {
  if (!env.CAMPPLUS_SRC) {
    throw new Error("CAMPPLUS_SRC is not set. Set it to the path of your campplus.onnx before packaging.");
  }
  return env.CAMPPLUS_SRC;
}

// KIT_VERSION lets the installed kit be compared against the app's own
// bundled payload (see engineCheck.checkKit) -- falls back to the bare
// version when git isn't available; never fails the build over it.
export function buildKitVersion(version, gitSha) {
  return gitSha ? `${version}+${gitSha}` : version;
}

// What of the app goes in the payload: not the tests beside the code nor their
// helpers, which app.asar leaves out too (electron-builder.js, 1.0.1). `rel` is
// the path under the repo, in either slash.
export function shipped(rel) {
  const p = rel.split("\\").join("/");
  return !p.includes("__pycache__") && !p.endsWith(".test.mjs")
    && !/^ui\/(testlib|check-inline\.mjs)(\/|$)/.test(p);
}

async function main() {
  const campplusSrc = resolveCampplusSrc(process.env);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, "app-repo"), { recursive: true });

  for (const item of ["app", "static", "ui", "requirements.txt", "constraints.txt"]) {
    cpSync(join(REPO, item), join(OUT, "app-repo", item), {
      recursive: true,
      filter: (src) => shipped(relative(REPO, src)),
    });
  }
  // The sidecars' own tests stay with the repo, like the app's do.
  cpSync(join(DESKTOP, "vendor"), join(OUT, "kit-src"), { recursive: true, filter: (src) => !basename(src).startsWith("test_") });

  if (existsSync(campplusSrc)) {
    cpSync(campplusSrc, join(OUT, "campplus.onnx"));
    console.log("payload: campplus.onnx bundled");
  } else {
    console.warn(`payload: campplus.onnx NOT found at ${campplusSrc} — bundling without it`);
  }

  const { version } = JSON.parse(readFileSync(join(DESKTOP, "package.json"), "utf8"));
  let gitSha;
  try {
    gitSha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO }).toString().trim();
  } catch {
    gitSha = null;
  }
  writeFileSync(join(OUT, "KIT_VERSION"), buildKitVersion(version, gitSha));
  // The support web app, from this command's environment (src/edition.js
  // BUILD_KEYS): a build without PERSODUB_INQUIRY_URL cannot send an inquiry,
  // and sends Send feedback to the issues page instead.
  const built = buildEnvText(process.env);
  if (built) writeFileSync(join(OUT, BUILD_ENV), built);
  for (const k of BUILD_KEYS) console.log(`payload: ${k} ${process.env[k] ? "set" : "NOT set"}`);

  await bundleRuntime();
  console.log(`payload ready at ${OUT}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`payload: ${err.message}`);
    process.exit(1);
  });
}
