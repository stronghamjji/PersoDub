// Light or dark (owner, 2026-11-24): dark is the default,
// as the app was before it had a light one; the sun/moon switch in Home's header picks. Stamped on
// <html data-theme>, which static/css/app.css reads, kept per computer, and
// handed to the shell so the window's title bar (Windows) and the waiting
// screens of the next launch follow.
export const THEME_KEY = "persodub.theme";

export function initialTheme(stored) {
  return stored === "light" ? "light" : "dark";
}

export function applyTheme(name, { doc = document, storage = globalThis.localStorage, shell = globalThis.persodubShell } = {}) {
  const theme = initialTheme(name);
  doc.documentElement.dataset.theme = theme;
  try { storage.setItem(THEME_KEY, theme); } catch { /* private window: this run only */ }
  if (shell && shell.setTheme) shell.setTheme(theme);
  return theme;
}
