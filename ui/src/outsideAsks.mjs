// The card in the app's own window that asks whether to do what a user's
// own Claude asked for from outside the app (app/api/outside.py is the ledger
// behind it). Work that spends credits starts only on a press of Approve on the
// card showing that ask; Decline, the X, the backdrop and Escape all say no, and
// nothing answers by itself: no timer, no default. A pack (a program the desktop
// app installs) already approved is installed with no card, as Download in
// Settings installs it.
//
// The elements this file touches: #outsideAskOverlay (#outsideAskFrom,
// #outsideAskTitle, #outsideAskNote, #outsideAskError,
// #outsideAskDeclineBtn, #outsideAskApproveBtn).

/**
 * @param {object} deps
 * @param {(id: string) => any} deps.$   the page's getElementById helper
 * @param {(key: string, vars?: object) => string} deps.t
 * @param {(code: string) => string|null} deps.langName
 * @param {{show: (n: object) => void, drop: (what: string, id: string) => void}} deps.notices  a banner, or the system's notification away from the window
 * @param {(name: string, props?: object) => void} deps.record
 * @param {typeof fetch} [deps.fetch]
 * @param {() => number} [deps.now]   the clock in ms, for the first-moments guard
 * @param {((id: string) => Promise<boolean>) | null} [deps.installPack]   the models controller's, or null in a plain browser
 * @param {(fn: (p: {id: string, error?: string}) => void) => () => void} [deps.onPackProgress]   hears why an install failed
 * @param {(video: {id: string, title: string, duration_sec: number}) => void} [deps.onFetched]   a link Claude fetched is here
 * @returns {{poll: (jobId: string) => Promise<void>}}  poll tells the engine which job is open
 *   on screen (it reads that on every call, card or no card) and shows the oldest waiting ask
 */
// A card just drawn cannot be approved: a press already on its way (a double-click) must not land on it unread.
const APPROVE_GUARD_MS = 600;

export function createOutsideAsks({ $, t, langName, notices, record, fetch = (...a) => globalThis.fetch(...a),
                                    now = Date.now,
                                    installPack = null, onPackProgress = () => () => {}, onFetched = () => {} }) {
  let current = null;   // the ask on the card
  let busy = false;     // an answer is on its way
  let shownAt = 0;      // when the card was drawn
  let pressed = null;   // the ask a press on Approve began on: only that press may approve that ask
  const answered = new Set();   // ids already answered or gone: a late poll must not bring one back
  const chatSeen = new Set();   // ids of asks approved in the chat that already left their notice
  let installing = null;        // the pack this page is installing: one at a time, as the models controller installs them

  // One question per tool. A tool with no title here is shown as "Asked from Claude" and can only be declined.
  const TITLES = {
    queue_dub: (a) => t("Start dubbing {name} into {language}?", { name: a.name, language: langName(a.language) || a.language }),
    proofread_dub: (a) => t("Run All at once on {name}?", { name: a.name }),
    change_speaker: (a) => t("Change a line's speaker in {name}?", { name: a.name }),
    extract_subtitles: (a) => t("Extract subtitles from {name}?", { name: a.name }),
    set_default: (a) => t("Make {name} the default for every dubbing?", { name: a.name }),
    download_model: (a) => t("Download {name}?", { name: a.name || a.plan }),
  };

  // Which Claude put it, when the ledger said; no key when it did not.
  const who = (x) => (x.client ? { client: x.client } : {});

  // The question for an ask: what the card says, and what the notice for work approved in the chat says.
  const titleOf = (a) => (Object.hasOwn(TITLES, a.tool) ? TITLES[a.tool](a) : t("Asked from Claude"));

  function costLine(a) {
    if (a.tool === "download_model") return a.gb == null ? "" : t("{gb} GB · on this computer", { gb: a.gb });
    // Up to a tenth, as the quote in the chat is and as Perso takes: never lower than what is spent, never a whole credit above it.
    const credits = a.credits == null ? null : (Math.ceil(Math.round(a.credits * 1000) / 100) / 10).toLocaleString("en-US", { maximumFractionDigits: 1, useGrouping: false });
    if (credits != null && a.balance != null) return t("About {credits} credits. Balance {balance}.", { credits, balance: a.balance });
    if (credits != null) return t("About {credits} credits.", { credits });
    return t("This may spend Perso credits.");
  }

  function setBusy(on) {
    busy = on;
    $("outsideAskApproveBtn").disabled = on;
    $("outsideAskDeclineBtn").disabled = on;
  }

  function show(ask) {
    current = ask;
    pressed = null;
    shownAt = now();
    const known = Object.hasOwn(TITLES, ask.tool);
    const download = ask.tool === "download_model";
    const title = titleOf(ask);
    // Empty, not only hidden: the dialog's grid drops the icon row when no line is left under the question.
    $("outsideAskFrom").textContent = !known ? "" : t("Asked from Claude");
    $("outsideAskFrom").hidden = !known;
    $("outsideAskTitle").textContent = title;
    $("outsideAskNote").textContent = known ? costLine(ask) : "";
    $("outsideAskError").textContent = "";
    $("outsideAskError").hidden = true;
    $("outsideAskApproveBtn").textContent = download ? t("Download") : t("Approve");
    $("outsideAskApproveBtn").hidden = !known;
    $("outsideAskDeclineBtn").textContent = download ? t("Not now") : t("Decline");
    setBusy(false);
    $("outsideAskOverlay").classList.add("open");
    record("outside_ask_shown", { tool: ask.tool, ...who(ask) });
    // Opened from its notice, the card puts the focus on the safe button, so a stray Enter says no.
    notices.show({ what: "outside_ask", outcome: "asked", id: ask.id, title: t("Claude is waiting for your answer"), body: title,
      action: t("Open"), onOpen: () => { if (current === ask) $("outsideAskDeclineBtn").focus(); } });
  }

  function close() {
    answered.add(current.id);
    notices.drop("outside_ask", current.id);   // "waiting for your answer" is over
    current = null;
    pressed = null;
    setBusy(false);
    $("outsideAskOverlay").classList.remove("open");
  }

  // How a pack install went, to the ledger. Not retried: a pack left waiting is listed again.
  async function packResult(id, state, reason = "") {
    try {
      const r = await fetch(`/api/outside/packs/${encodeURIComponent(id)}/result`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state, reason }),
      });
      return r.ok;
    } catch { return false; }
  }

  // Install a listed pack: claim it (installing), install, say how it ended with the reason the catalog shows.
  async function installListedPack(id) {
    if (!installPack) { await packResult(id, "failed", "unavailable"); return; }
    if (!(await packResult(id, "installing"))) return;
    let reason = "";
    const stop = onPackProgress((p) => { if (p.id === id && p.error) reason = p.error; });
    let ok = false;
    try { ok = await installPack(id); } catch { /* failed below */ }
    stop();
    // Cut to what the ledger takes (app/api/outside.py PACK_REASON): a longer one would be refused and leave it installing.
    await packResult(id, ok ? "done" : "failed", ok ? "" : reason.slice(0, 300));
  }

  async function answer(approve) {
    if (!current || busy) return;
    const ask = current;
    let took = false;   // the ledger took the answer; a 404 means there was nothing left to answer
    setBusy(true);
    try {
      // The download is asked to start first; the answer goes only once it has.
      if (approve && ask.tool === "download_model" && !ask.started) {
        const r = await fetch(`/api/models/${encodeURIComponent(ask.plan)}/download`, { method: "POST" });
        const detail = r.ok ? null : (await r.json().catch(() => ({}))).detail;
        // A pack is the desktop app's to install (app/models.py, in English on purpose): the ledger lists it for the poll to install.
        const pack = detail === "PersoDub installs this itself." && (await fetch("/api/outside/packs", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: ask.plan }),
        })).ok;
        if (!r.ok && !pack) {
          $("outsideAskError").textContent = typeof detail === "string" && detail ? detail : t("Could not start the download.");
          $("outsideAskError").hidden = false;
          setBusy(false);
          return;
        }
        ask.started = true;
      }
      const r = await fetch(`/api/outside/asks/${encodeURIComponent(ask.id)}/answer`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approve }),
      });
      // 404: it is gone (expired, or answered elsewhere), so this card is over.
      if (!r.ok && r.status !== 404) throw new Error(`answer ${r.status}`);
      took = r.ok;
    } catch {
      setBusy(false);   // the press is not lost silently: the card stays
      return;
    }
    if (took) record("outside_ask_answered", { tool: ask.tool, approve, by: "window", ...who(ask) });
    close();
  }

  // A yes needs a press that began on the card it lands on: a press that began on one ask must not approve the
  // ask swapped in under it, and a click with no press of its own (a synthetic one) approves nothing.
  const begin = () => { pressed = current ? current.id : null; };
  $("outsideAskApproveBtn").addEventListener("pointerdown", begin);
  $("outsideAskApproveBtn").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") begin(); });
  $("outsideAskApproveBtn").addEventListener("click", () => {
    const id = pressed;
    pressed = null;
    if (current && id === current.id && now() - shownAt >= APPROVE_GUARD_MS) answer(true);
  });
  $("outsideAskDeclineBtn").addEventListener("click", () => answer(false));
  $("outsideAskOverlay").addEventListener("click", (e) => {
    if (e.target === $("outsideAskOverlay")) answer(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("outsideAskOverlay").classList.contains("open")) answer(false);
  });

  async function poll(jobId) {
    let asks, byChat, packs, used, videos;
    try {
      const r = await fetch(`/api/outside/page?job=${encodeURIComponent(jobId || "")}`);
      if (!r.ok) return;
      const page = await r.json();
      asks = page.asks || [];
      byChat = page.chat_approved || [];
      packs = page.packs || [];
      used = page.used || [];
      videos = page.videos || [];
    } catch { return; }
    // The engine hands each call over once: which Claude used what must be told apart, so each is a record of its own.
    for (const u of used) record("outside_tool", { tool: u.tool, client: u.client, ok: u.ok, ...(u.what ? { what: u.what } : {}) });
    // A link Claude fetched, handed over once: Home gets its Draft card (checklist J108).
    for (const v of videos) onFetched(v);
    // Approved already, in the chat or on the card: installed with no card, one at a time; the next stays
    // waiting in the ledger and is listed again, and a pack asked for again later is installed again.
    if (!installing && packs.length) {
      installing = packs[0];
      installListedPack(installing).finally(() => { installing = null; });
    }
    // Work approved in the Claude chat (Settings): nothing to press, so the person is told, once.
    for (const a of byChat) {
      if (chatSeen.has(a.id)) continue;
      chatSeen.add(a.id);
      notices.show({ what: "outside_ask", outcome: "chat", id: a.id, title: t("Approved in the Claude chat"), body: titleOf(a) });
      record("outside_ask_answered", { tool: a.tool, approve: true, by: "chat", ...who(a) });
    }
    // Asked after the await: two polls in flight must not both open a card.
    // The ask on the card is gone (expired, or answered elsewhere): the card closes unanswered, unless its answer is on its way.
    if (current && !busy && !asks.some((a) => a.id === current.id)) close();
    if (current) return;
    const next = asks.find((a) => !answered.has(a.id));
    if (next) show(next);
  }

  return { poll };
}
