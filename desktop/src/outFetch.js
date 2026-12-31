// What leaves for the internet (events, usage counts, reports, inquiries) goes
// by the system's network, its proxy and certificates, as the update check does: on one
// office computer the update check went through and nothing sent
// by the plain fetch did (2026-11-10). The plain fetch is tried after it only
// when the first try cannot have reached anyone -- no name, no way through the
// proxy, a certificate refused, no network, the app not yet ready -- so a
// request that arrived and then lost its connection is never sent twice.
const NOTHING_SENT = /NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|PROXY|TUNNEL|CERT|SSL|CONNECTION_REFUSED|ADDRESS_UNREACHABLE|app is ready/i;

/** `system` is Electron's net.fetch (main.js); `plain` the plain fetch. */
export function makeOutFetch(system, plain = fetch) {
  return async (url, init) => {
    try { return await system(url, init); } catch (err) {
      if (!NOTHING_SENT.test(String(err && err.message))) throw err;
      try { return await plain(url, init); } catch { throw err; }
    }
  };
}
