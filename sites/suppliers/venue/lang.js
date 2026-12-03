// Which language the page is in: English, French, German, Polish or Spanish.
//
// A classic script loaded in <head>, so <html lang> is right before anything is drawn. The
// language is, in order: a ?lang=xx in the address (which is also saved), the visitor's saved
// pick from the header menu, the first of the browser's preferred languages that the site
// has, or English. The pick is kept in this browser only (localStorage).
//
// English is the text in the pages and scripts themselves. For any other language the page
// stays hidden until l10n.js has swapped the text in, so English never flashes first; if
// that fails, the page is shown in English after a short wait.

(() => {
  const KEY = 'accord.lang';
  const TAGS = {en: 'en-GB', fr: 'fr', de: 'de', pl: 'pl', es: 'es'};
  const root = document.documentElement;
  let lang = null;
  const asked = new URLSearchParams(location.search).get('lang');
  if (asked && TAGS[asked]) lang = asked;
  try {
    if (lang) localStorage.setItem(KEY, lang);
    else if (TAGS[localStorage.getItem(KEY)]) lang = localStorage.getItem(KEY);
  } catch { /* Storage is unavailable: fall through to the browser's languages. */ }
  if (!lang) {
    for (const tag of navigator.languages || [navigator.language || 'en']) {
      const base = String(tag).toLowerCase().split('-')[0];
      if (TAGS[base]) { lang = base; break; }
    }
  }
  lang ||= 'en';
  root.lang = TAGS[lang];
  root.dataset.lang = lang;
  if (lang !== 'en') {
    root.dataset.l10n = 'pending';
    setTimeout(() => root.removeAttribute('data-l10n'), 4000);
  }
})();
