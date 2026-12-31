// A press on one of the shell's own screens, recorded the way the page records its own (ui/src/events.mjs): its data-press name, never text.
{
  const screen = document.currentScript.dataset.screen;
  document.addEventListener("click", (e) => {
    const name = e.target.closest?.("[data-press]")?.dataset.press;
    if (name) void window.persodubShell.sendEvents([{ name, screen, t: Date.now() }]);
  }, true);
}
