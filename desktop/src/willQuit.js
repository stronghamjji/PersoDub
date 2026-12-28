// will-quit, the first time: the last batch of events first (main.js
// sendLastEvents), then the quit again, which comes back here with the batch
// gone and goes on to `stop` (the engines). That second quit waits for the
// next turn: Electron drops an app.quit() made while it is still handing out
// this will-quit, and with nothing to send (recording off, or a development
// run's "would send") the batch was done at once, so on a Mac Cmd+Q closed the
// window and left the app and its engines running (H12, 2026-11-29).
export function willQuit(e, { lastSent, sendLast, quit, stop, later = setImmediate }) {
  if (!lastSent()) {
    e.preventDefault();
    void sendLast().finally(() => later(quit));
    return;
  }
  stop();
}
