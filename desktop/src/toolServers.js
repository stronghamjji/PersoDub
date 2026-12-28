import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Every process, "<pid> <command line>" a line. windowsHide: ps and
// PowerShell are console programs and the shell a GUI process (memoryLine.js).
const WIN_LISTING = ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }"]];
const PS_LISTING = ["ps", ["-axo", "pid=,command="]];

async function listProcesses(file, args) {
  const { stdout } = await execFileAsync(file, args, { windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

// /T: on Windows the venv's python.exe is a launcher that runs the kit's Python as its child.
function killTree(pid, platform, log = () => {}) {
  if (platform === "win32") {
    try {
      const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      if (r.status) log(`TOOL SERVERS ${pid} was not stopped: taskkill exit ${r.status}`, "WARN");
    } catch (err) { log(`TOOL SERVERS ${pid} was not stopped: ${err?.code ?? err?.name}`, "WARN"); }
    return;
  }
  try { process.kill(pid, "SIGKILL"); } catch (err) { if (err?.code !== "ESRCH") log(`TOOL SERVERS ${pid} was not stopped: ${err?.code ?? err?.name}`, "WARN"); }   // ESRCH: already gone
}

/**
 * Stops this app's own tool servers (app/mcp_server.py) running on the venv
 * at venvDir, and says how many it stopped. Claude starts one through the
 * launcher (app/api/outside.py) and keeps it for as long as Claude is open;
 * on Windows its open files stop an update from replacing the venv, and the
 * install stopped on "Folder is blocked" with no word about Claude
 * (review, 2026-12-07). Nothing else is touched: not Claude, not another
 * kit's server. A listing that fails stops nothing.
 */
export async function stopToolServers(venvDir, { platform = process.platform, exec = listProcesses, kill = killTree, log = () => {} } = {}) {
  const [file, args] = platform === "win32" ? WIN_LISTING : PS_LISTING;
  const out = String(await exec(file, args).catch((err) => {
    log(`TOOL SERVERS the process list was not read, so none were stopped: ${err?.code ?? err?.name}`, "WARN");
    return "";
  }));
  // Windows paths are case-blind; the separator keeps app_venv from matching app_venv_old.
  const fold = (s) => (platform === "win32" ? s.toLowerCase() : s);
  const dir = fold(venvDir) + (platform === "win32" ? "\\" : "/");
  const pids = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m && m[2].includes("app.mcp_server") && fold(m[2]).includes(dir)) pids.push(Number(m[1]));
  }
  for (const pid of pids) kill(pid, platform, log);
  return pids.length;
}
