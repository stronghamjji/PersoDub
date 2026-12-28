import test from "node:test";
import assert from "node:assert/strict";
import { stopToolServers } from "./toolServers.js";

// Only this venv's tool servers go: not Claude, not the backend on the same
// venv, not another kit's server, not a folder whose name only starts the same.
test("stops the tool servers on this venv and nothing else", async () => {
  const killed = [];
  const listing = [
    "101 C:\\Users\\a\\AppData\\Local\\Programs\\Claude\\claude.exe",
    "102 \"C:\\Users\\a\\AppData\\Local\\PersoDub\\kit\\app_venv\\Scripts\\python.exe\" -m app.mcp_server",
    "103 \"c:\\users\\a\\appdata\\local\\persodub\\kit\\APP_VENV\\Scripts\\python.exe\" -m app.mcp_server",
    "104 \"C:\\Users\\a\\AppData\\Local\\PersoDub\\kit\\app_venv\\Scripts\\python.exe\" -m uvicorn app.server:app",
    "105 \"D:\\other-kit\\app_venv\\Scripts\\python.exe\" -m app.mcp_server",
    "106 \"C:\\Users\\a\\AppData\\Local\\PersoDub\\kit\\app_venv_old\\Scripts\\python.exe\" -m app.mcp_server",
    "4 ",
  ].join("\r\n");
  const n = await stopToolServers("C:\\Users\\a\\AppData\\Local\\PersoDub\\kit\\app_venv", {
    platform: "win32", exec: async () => listing, kill: (pid) => killed.push(pid),
  });
  assert.equal(n, 2);
  assert.deepEqual(killed, [102, 103]);
});

test("on a Mac the path's case counts, and a listing that fails stops nothing", async () => {
  const killed = [];
  const kill = (pid) => killed.push(pid);
  const listing = "  7 /Users/a/Library/Application Support/PersoDub/kit/app_venv/bin/python -m app.mcp_server\n"
    + "  8 /Users/a/Library/Application Support/PersoDub/KIT/app_venv/bin/python -m app.mcp_server\n";
  const dir = "/Users/a/Library/Application Support/PersoDub/kit/app_venv";
  assert.equal(await stopToolServers(dir, { platform: "darwin", exec: async () => listing, kill }), 1);
  assert.deepEqual(killed, [7]);
  assert.equal(await stopToolServers(dir, { platform: "darwin", exec: async () => { throw new Error("no ps"); }, kill }), 1 - 1);
});
