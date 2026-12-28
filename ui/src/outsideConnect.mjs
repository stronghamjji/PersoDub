// The two Connect buttons in Settings: tell the user's own Claude Code and
// Claude desktop app where this app's tool server is (app/api/outside.py
// GET and POST /api/outside/connect). The app never quits, restarts or opens
// Claude; after the desktop app is connected the page says how to restart it.
//
// The elements this file touches: #outsideConnectCodeBtn, #outsideConnectCodeState,
// #outsideConnectCodeNote, and the same three with Desktop for Claude desktop app.
// Under Claude Code's row, when the status has a `command`, #outsideConnectCodeCmdBlock holds the one
// line to paste into a terminal instead (#outsideConnectCodeCmd), its Copy button and its note.
// The press of Copy is recorded by the page's click listener under the button's data-press name.
// Pressing Connect is the allow (owner, 2026-12-06): nothing is asked after it. A yes in the Claude chat
// approves work that spends credits unless the Settings switch "Approve in the Claude chat" is turned off.
import { errorText } from "./format.mjs";

/**
 * @param {object} deps
 * @param {(id: string) => any} deps.$   the page's getElementById helper
 * @param {(key: string, vars?: object) => string} deps.t
 * @param {(name: string, props?: object) => void} deps.record
 * @param {typeof fetch} [deps.fetch]
 * @param {(text: string) => Promise<void>} [deps.writeText]  the clipboard
 * @returns {{refresh: () => Promise<void>}}  refresh reads what is installed and connected; Settings calls it on open
 */
export function initOutsideConnect({ $, t, record, fetch = (...a) => globalThis.fetch(...a),
  writeText = (s) => navigator.clipboard.writeText(s) }) {
  const CLIENTS = { claude_code: "Code", claude_desktop: "Desktop" };
  let system = "other";

  const el = (client, part) => $(`outsideConnect${CLIENTS[client]}${part}`);

  async function refresh() {
    let s;
    try {
      const r = await fetch("/api/outside/connect");
      if (!r.ok) return;
      s = await r.json();
    } catch { return; }
    system = s.system;
    const command = typeof s.command === "string" ? s.command : "";
    $("outsideConnectCodeCmd").textContent = command; // the command itself is never translated
    $("outsideConnectCodeCmdBlock").hidden = !command;
    for (const client of Object.keys(CLIENTS)) {
      const { installed, connected } = s[client];
      el(client, "Btn").disabled = !installed;
      el(client, "State").textContent = !installed ? t("Not installed on this computer") : connected ? t("Connected") : "";
    }
  }

  function connectedSentence(client) {
    if (client === "claude_code") return t("Connected. It works from the next Claude Code session you start.");
    return system === "windows"
      ? t("Connected. Right-click the Claude icon next to the clock, choose Quit, then open Claude again.")
      : t("Connected. Quit Claude completely (⌘Q) and open it again.");
  }

  async function connect(client) {
    const btn = el(client, "Btn"), note = el(client, "Note");
    if (btn.disabled) return;
    btn.disabled = true;
    note.classList.remove("danger");
    note.textContent = "";
    let outcome = "ok";
    try {
      const r = await fetch("/api/outside/connect", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client }),
      });
      if (!r.ok) {
        outcome = r.status === 503 ? "not_installed" : "failed";
        throw new Error(await r.text());
      }
      el(client, "State").textContent = t("Connected");
      note.textContent = connectedSentence(client);
    } catch (e) {
      outcome = outcome === "ok" ? "failed" : outcome;
      if (outcome === "not_installed") el(client, "State").textContent = t("Not installed on this computer");
      else {
        note.classList.add("danger");
        note.textContent = t("Could not connect: {reason}", { reason: errorText(e) });
      }
    } finally {
      btn.disabled = outcome === "not_installed"; // nothing to connect; the next refresh says if that changed
      record("outside_connect", { client, outcome });
    }
  }

  $("outsideConnectCodeCopyBtn").addEventListener("click", async () => {
    const note = $("outsideConnectCodeCopyNote");
    try {
      await writeText($("outsideConnectCodeCmd").textContent);
      note.classList.remove("danger");
      note.textContent = t("Copied");
    } catch {
      note.classList.add("danger");
      note.textContent = t("Could not copy. Select the line and copy it yourself.");
    }
  });
  for (const client of Object.keys(CLIENTS)) el(client, "Btn").addEventListener("click", () => connect(client));
  return { refresh };
}
