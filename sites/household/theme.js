// Light and dark themes for every page of the household site.
//
// This is a classic script loaded in <head> before the stylesheets, so the theme is on <html>
// before the first paint. The stylesheets read it as :root[data-theme]. Until the visitor
// picks one with the header button, the page follows the system's light or dark setting, and
// keeps following it if that setting changes. A pick is kept in this browser only
// (localStorage) and is shared by the main page, the guided demo and the verifier.

(() => {
  const KEY = 'accord.theme';
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: light)');
  let picked = null;
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'light' || saved === 'dark') picked = saved;
  } catch { /* Storage is unavailable: the page still works, following the system. */ }
  const current = () => picked || (system.matches ? 'light' : 'dark');

  function apply() {
    const theme = current();
    root.dataset.theme = theme;
    const button = document.getElementById('theme-toggle');
    if (!button) return;
    // The label can be translated: the language script fills these in when it has a dictionary.
    const words = window.accordThemeWords || {};
    const other = theme === 'dark' ? 'light' : 'dark';
    button.textContent = words[other] || (other === 'light' ? 'Light mode' : 'Dark mode');
    button.setAttribute('aria-label', words[other + 'Label'] || 'Switch to ' + other + ' mode');
  }

  apply();
  system.addEventListener('change', apply);
  // The language module calls this after it has set the translated words.
  window.accordThemeApply = apply;
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    document.getElementById('theme-toggle')?.addEventListener('click', () => {
      picked = current() === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, picked); } catch { /* Not saved; the switch still happens. */ }
      apply();
    });
  });
})();
