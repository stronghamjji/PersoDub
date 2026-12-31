// The app's own engines start behind the window now (desktop/src/orchestrator.js
// packsReady), so a start can come in before they are up. Then it waits for
// them, says so once, and goes on, rather than "try again in a minute".

const starting = (d) => Object.values((d && d.local_engines) || {}).some((e) => e && e.state === "starting");

// { waited: false } when nothing was starting (the refusal was something else);
// { waited: true, up } once nothing is starting any more (up: none failed), or
// up false past `limitMs`.
export async function waitWhileStarting({ fetchEngines = () => fetch("/api/engines").then((r) => r.json()),
                                          sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
                                          clock = () => Date.now(), onWait = () => {}, limitMs = 5 * 60 * 1000,
                                          everyMs = 1500 } = {}) {
  const read = () => fetchEngines().catch(() => null);
  let d = await read();
  if (!starting(d)) return { waited: false };
  onWait();
  const from = clock();
  while (starting(d)) {
    if (clock() - from >= limitMs) return { waited: true, up: false };
    await sleep(everyMs);
    d = await read();
  }
  const failed = Object.values((d && d.local_engines) || {}).some((e) => e && e.state === "failed");
  return { waited: true, up: !!d && !failed };
}
