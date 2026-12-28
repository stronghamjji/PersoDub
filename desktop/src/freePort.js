import { createServer } from "node:net";

// The ports above 1024 a browser and Node's fetch refuse to speak to (the fetch standard's "bad ports"; asked of Node
// one by one, 2026-12-12). A computer whose dynamic range starts at 1024 hands them out (a Windows PC, 2026-12-12):
// the window would not load the backend from one, and the health check could not reach it.
export const BAD_PORTS = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

export function getFreePort(listen = createServer) {
  return new Promise((resolve, reject) => {
    const srv = listen();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      // Asked again while this one is still held, so the same one does not come back.
      const usable = BAD_PORTS.has(port) ? getFreePort() : port;
      srv.close(() => resolve(usable));
    });
    srv.on("error", reject);
  });
}

// Last launch's port, if nothing else took it meanwhile; otherwise any free
// one. The backend's port is the page's browser origin, and everything the
// page keeps in localStorage (the seen "What's new" version, the timeline's
// open state, pane sizes) lives under that origin -- a new port every launch
// meant a blank slate every launch. Anything that is not a usable user port
// (unset, 0, privileged, out of range) just means "pick a free one".
export function getPreferredPort(preferred) {
  if (!Number.isInteger(preferred) || preferred <= 1024 || preferred > 65535 || BAD_PORTS.has(preferred)) return getFreePort();
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(getFreePort()));
    srv.listen(preferred, "127.0.0.1", () => srv.close(() => resolve(preferred)));
  });
}
