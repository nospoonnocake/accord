// Translation for every page of the household site.
//
// English is the source: it is the text written in the pages and passed to t() in the
// scripts, and it is also the key each translation is filed under (lang/fr.js and so on).
// So English needs no dictionary, a string with no translation yet falls back to English,
// and the scripts stay readable.
//
//   t('No offer requested yet.')
//   t('{count} of {total} signatures verify', {count, total})
//
// A translation may be one string, or one string per plural form of the language, chosen by
// the parameter called n: {one: '{n} dom', few: '{n} domy', many: '{n} domów', other: '…'}.
//
// The text that is in the HTML is translated here, once, before the page's own script runs.
// Each element that holds text directly is one unit; the elements inside it (a link, a
// number in <b>) are written as numbered tags in its key, <1>…</1>, and the same elements
// are put back around the translated words, so nothing is rebuilt and no markup comes from
// a dictionary. translate="no" keeps an element as it is.
//
// lang.js picks the language before this module loads. See ops/l10n-keys.mjs for the list
// of strings that need translating.

const root = globalThis.document?.documentElement;

/** The language code in use: en, fr, de, pl or es. */
export const language = root?.dataset.lang || 'en';
/** The locale for dates and numbers. */
export const locale = {en: 'en-GB', fr: 'fr-FR', de: 'de-DE', pl: 'pl-PL', es: 'es-ES'}[language];

// Money. Offers are signed in pounds, so every price is shown in pounds, written the way the
// visitor's language writes numbers (£8,900, 8 900 £, 8.900 £). Next to the main prices,
// other languages also get a rough figure in the visitor's own currency, for orientation
// only: the rates are fixed here and dated, and nothing signed uses them.
const gbp = new Intl.NumberFormat(locale, {style: 'currency', currency: 'GBP', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0, maximumFractionDigits: 2});
/** Pounds for an amount in pence, in the page's number format. */
export const pounds = (minor) => gbp.format(minor / 100);
/** The date of the fixed rates below. EUR: ECB reference rate; PLN: market rate that day. */
export const RATE_DATE = '2026-12-01';
const LOCAL = {fr: ['EUR', 1.197], de: ['EUR', 1.197], es: ['EUR', 1.197], pl: ['PLN', 5.33]}[language];
const local = LOCAL && new Intl.NumberFormat(locale, {style: 'currency', currency: LOCAL[0], currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0});
/** A rough amount in the visitor's currency, rounded to 100 ("≈ 10 700 €"), or '' in English. */
export const approx = (minor) => LOCAL && Number.isFinite(minor)
  ? '≈ ' + local.format(Math.round(minor / 100 * LOCAL[1] / 100) * 100) : '';
/** Pounds followed by the rough local amount where there is one: "8 900 £ (≈ 10 700 €)". */
export const poundsApprox = (minor) => approx(minor) ? pounds(minor) + ' (' + approx(minor) + ')' : pounds(minor);
/** The note that goes with rough amounts, or '' in English. */
export const rateNote = () => LOCAL
  ? t('Prices are signed in pounds. Amounts marked ≈ use £1 = {rate} ({date}) and are only a guide.',
    {rate: new Intl.NumberFormat(locale, {style: 'currency', currency: LOCAL[0], currencyDisplay: 'narrowSymbol', maximumFractionDigits: 3}).format(LOCAL[1]),
      date: new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeZone: 'UTC'}).format(new Date(RATE_DATE))})
  : '';

let dictionary = {};
if (language !== 'en') {
  try {
    dictionary = (await import('./lang/' + language + '.js')).default;
  } catch { /* No dictionary: the page stays in English. */ }
}
const plurals = new Intl.PluralRules(locale);
/**
 * Text that arrives inside a signed record, in the page's language where the site knows it.
 *
 * The demo offer's package description and supplier name are written in English inside the
 * signed offer. Only what is shown changes; the record, its hash and its signature do not.
 *
 * :param text: The text as the record has it.
 * :return: Its translation, or the text itself.
 */
export const data = (text) => typeof dictionary[text] === 'string' ? dictionary[text] : text;

/** English strings asked for that the dictionary did not have. Read by the checks. */
export const missing = new Set();

/**
 * The text in the page's language.
 *
 * :param text: The English text, with {name} where a value goes.
 * :param params: The values. `n` also chooses the plural form.
 * :return: The translated text with the values filled in.
 */
export function t(text, params) {
  let found = dictionary[text];
  if (found && typeof found === 'object') found = found[plurals.select(Number(params?.n))] ?? found.other;
  if (found == null) {
    if (language !== 'en') missing.add(text);
    found = text;
  }
  return params ? found.replace(/\{(\w+)\}/g, (whole, name) => name in params ? params[name] : whole) : found;
}

// ---- The text that is in the HTML ----------------------------------------------------------

const WORDS = /\p{L}{2}/u;
const NEVER = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA', 'SELECT']);
const ATTRIBUTES = ['aria-label', 'title', 'placeholder', 'alt'];

/** An element's content as a key: its text, with each element inside as a numbered tag. */
function serialise(element, inside) {
  let out = '';
  for (const child of element.childNodes) {
    if (child.nodeType === 3) out += child.nodeValue;
    else if (child.nodeType === 1) {
      inside.push(child);
      const number = inside.length;
      // An element with no words in it (an icon, an input, an empty slot) is kept whole.
      if (!WORDS.test(child.textContent)) out += '<' + number + '/>';
      else out += '<' + number + '>' + serialise(child, inside) + '</' + number + '>';
    }
  }
  return out;
}
const tidy = (text) => text.replace(/\s+/g, ' ').trim();

/** Put a translated key back into an element, around the elements it already holds. */
function rebuild(element, inside, translated) {
  const plan = new Map([[element, []]]);
  const open = [element];
  for (const [token, whole, start, end] of translated.matchAll(/<(\d+)\/>|<(\d+)>|<\/(\d+)>|[^<]+|</g)) {
    const into = plan.get(open.at(-1));
    const child = inside[Number(whole || start || end) - 1];
    if (!whole && !start && !end) into.push(token);
    else if (!child) return false;
    else if (whole) into.push(child);
    else if (start) { into.push(child); plan.set(child, []); open.push(child); }
    else if (open.pop() !== child) return false;
  }
  if (open.length !== 1) return false;
  for (const [parent, children] of plan) parent.replaceChildren(...children);
  return true;
}

/** Every unit of text under a node: [element, key, the elements inside it]. */
function* units(node) {
  for (const element of node.children) {
    if (NEVER.has(element.tagName) || element.getAttribute('translate') === 'no' || element.hasAttribute('data-ns-slot')) continue;
    const direct = [...element.childNodes].some((child) => child.nodeType === 3 && WORDS.test(child.nodeValue));
    if (!direct) { yield* units(element); continue; }
    const inside = [];
    yield [element, tidy(serialise(element, inside)), inside];
  }
}

/** Every attribute that is read out or shown: [element, attribute name, value]. */
function* labels(node) {
  for (const element of node.querySelectorAll(ATTRIBUTES.map((name) => '[' + name + ']').join(','))) {
    if (element.closest('[data-ns-slot]')) continue;
    for (const name of ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value && WORDS.test(value)) yield [element, name, value];
    }
  }
}

/**
 * The English strings a document's HTML holds, as l10n-keys.mjs lists them.
 *
 * :param doc: A parsed document whose scripts have not run.
 * :return: The keys, in document order.
 */
export function keysOf(doc) {
  const keys = [doc.title, doc.querySelector('meta[name="description"]')?.content];
  for (const [, key] of units(doc.body)) keys.push(key);
  for (const [, , value] of labels(doc.body)) keys.push(value);
  return keys.filter(Boolean);
}

function translatePage() {
  document.title = t(document.title);
  const description = document.querySelector('meta[name="description"]');
  if (description) description.content = t(description.content);
  for (const [element, key, inside] of [...units(document.body)]) {
    const translated = t(key);
    if (translated !== key) rebuild(element, inside, translated);
  }
  for (const [element, name, value] of [...labels(document.body)]) element.setAttribute(name, t(value));
}

// The record text that data() knows, named here so it is on the list of strings to translate.
t('4 kWp solar panels and a 5 kWh battery, installed');
t('Lumenfold Solar (simulated)');
t('Sunmere Solar (simulated)');
t('Larkspur Hall (simulated)');
t('A private evening gig by a touring band, booked for the group');
t('Emberwick Raiders (simulated)');
t('Saturday night raid on Glasswater Keep, in an invented game');
t('Tank');
t('Healer');
t('Damage');

if (root) {
  if (language !== 'en') translatePage();
  root.removeAttribute('data-l10n');
  // The header's theme button is worded by theme.js, which loaded before any dictionary.
  globalThis.accordThemeWords = {light: t('Light mode'), dark: t('Dark mode'),
    lightLabel: t('Switch to light mode'), darkLabel: t('Switch to dark mode')};
  globalThis.accordThemeApply?.();
  // The header's language menu. A new language needs the page again, in that language.
  const menu = document.getElementById('lang-select');
  if (menu) {
    menu.value = language;
    menu.addEventListener('change', () => {
      try { localStorage.setItem('accord.lang', menu.value); } catch { /* The address carries it instead. */ }
      const address = new URL(location.href);
      address.searchParams.set('lang', menu.value);
      location.assign(address);
    });
  }
}
