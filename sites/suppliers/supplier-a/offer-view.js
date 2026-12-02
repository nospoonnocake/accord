import {offerHash} from './vendor/accord-core/index.js';
import {data, language, locale, t} from './l10n.js';

// This supplier's public origin, and the loopback origin the local checks serve it from.
const PUBLIC_ORIGIN = 'https://accord-supplier-a.pages.dev';
const LOCAL_ORIGIN = 'http://localhost:8082';
// The household demo that opens a street for an offer, and checks the offer's hash first.
const STREET = location.origin === LOCAL_ORIGIN ? 'http://127.0.0.1:8081/street.html'
  : 'https://accord-household.pages.dev/street';

const pounds = new Intl.NumberFormat('en-GB', {style: 'currency', currency: 'GBP',
  minimumFractionDigits: 0, maximumFractionDigits: 2});

/** An element with properties and children (strings or nodes). */
function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

/** A long identifier, shortened for reading, with the whole value kept for copying. */
const shortCode = (value) => el('code', {title: value, textContent: value.slice(0, 10) + '…' + value.slice(-6)});

export async function displayOffer(offer, origin) {
  const expectedIssuer = origin === LOCAL_ORIGIN ? PUBLIC_ORIGIN : origin;
  if (offer?.type !== 'accord.offer' || offer.supplier?.origin !== expectedIssuer ||
      offer.package?.id !== 'solar-4kw-battery-5kwh' || offer.currency !== 'GBP' ||
      !Array.isArray(offer.tiers) || !offer.tiers.length ||
      !offer.tiers.every(t => Number.isSafeInteger(t.price_minor) && t.price_minor > 0 &&
                               Number.isSafeInteger(t.min_group) && t.min_group > 0)) {
    throw new Error(t('The supplier returned an unrecognised offer.'));
  }
  // The hash names this exact signed record. The household's street refuses any other.
  const hash = await offerHash(offer);

  // Lumenfold publishes its offer as a specification sheet: one row per fact, prices first,
  // smallest group first so the price reads downwards as the group grows.
  const tiers = [...offer.tiers].sort((a, b) => a.min_group - b.min_group);
  const closes = new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC'})
    .format(new Date(offer.expires_at)) + ' UTC';
  const row = (term, cls, ...value) => el('tr', {className: cls}, el('th', {scope: 'row', textContent: term}), el('td', null, ...value));
  const facts = el('table', {className: 'spec'}, el('tbody', null,
    row(t('Package'), '', data(offer.package.description)),
    ...tiers.map((tier, i) => {
      const previous = tiers[i - 1];
      return row(t('{n} or more homes', {n: tier.min_group}), 'price' + (i === tiers.length - 1 && i > 0 ? ' is-best' : ''),
        el('b', {textContent: pounds.format(tier.price_minor / 100)}), ' ', t('per home'),
        previous && previous.price_minor > tier.price_minor
          ? el('small', {textContent: t('{saving} less each than with {n}', {saving: pounds.format((previous.price_minor - tier.price_minor) / 100), n: previous.min_group})}) : null);
    }),
    row(t('Smallest group'), '', t('{n} homes', {n: offer.min_group})),
    row(t('Offer closes'), '', closes),
    row(t('Signing key'), 'mono', shortCode(offer.signer || '')),
    row(t('Offer hash'), 'mono', shortCode(hash))));

  // The household site opens in this page's language.
  const street = STREET + '?' + new URLSearchParams({offer: offer.offer_id, h: hash, ...(language === 'en' ? {} : {lang: language})});
  const card = el('article', {className: 'offer-card'},
    el('div', {className: 'offer-top'},
      el('div', null,
        el('p', {className: 'kicker', textContent: t('Group offer · {id}', {id: offer.offer_id})}),
        el('h3', {textContent: t('Specification')})),
      el('span', {className: 'seal', textContent: offer.signature ? t('Signed by {supplier}', {supplier: data(offer.supplier.name)}) : t('Unsigned')})),
    facts,
    el('p', {className: 'offer-cta'},
      el('a', {className: 'cta', href: street, textContent: t('Join a group for this offer')}),
      el('span', {textContent: t('Opens the Accord household demo on a simulated street. It checks this exact signed record, by its hash, before you can join. Nothing is bought.')})),
    el('details', {className: 'record'},
      el('summary', {textContent: t('The signed record, as agents read it')}),
      el('pre', {textContent: JSON.stringify(offer, null, 2)})));

  document.querySelector('#offer').replaceChildren(card);
  // The sentence is translated whole; the link goes where {place} is.
  const [before, after] = t('Published at {place}. Any site can check the signature against our key.').split('{place}');
  document.querySelector('#offer-status').replaceChildren(
    before, el('a', {href: './offer.json', textContent: new URL(PUBLIC_ORIGIN).host + '/offer.json'}), after ?? '');
}
