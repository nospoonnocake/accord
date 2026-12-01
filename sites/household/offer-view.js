import {checkJoinableOffer} from './trusted-offer.js';
import {locale, t} from './l10n.js';

const pounds = new Intl.NumberFormat('en-GB', {style: 'currency', currency: 'GBP',
  minimumFractionDigits: 0, maximumFractionDigits: 2});

/** An element with text content and optional properties, appended to a parent if one is given. */
function node(tag, text, props, parent) {
  const element = Object.assign(document.createElement(tag), props);
  if (text !== undefined) element.textContent = text;
  parent?.append(element);
  return element;
}

export async function displayOffer(offer) {
  const panel = document.querySelector('#offer');
  const status = document.querySelector('#offer-status');
  let hash;
  try {
    hash = await checkJoinableOffer(offer);
  } catch (error) {
    // The terms failed this page's checks, so none of them is shown and nothing can be joined.
    const problem = node('div', undefined, {className: 'offer-problem'});
    node('h4', t('This offer was not shown'), {tabIndex: -1}, problem);
    node('p', error.message, {id: 'offer-error'}, problem);
    node('p', t('The offer failed a check this page runs, so its terms are hidden and it cannot be joined. Request it again, or use the guided demo.'), undefined, problem);
    panel.replaceChildren(problem);
    status.textContent = t('Could not verify this offer.');
    throw error;
  }
  const card = node('article', undefined, {className: 'offer-card'});
  card.setAttribute('aria-labelledby', 'offer-title');

  const head = node('div', undefined, {className: 'offer-head'}, card);
  node('p', t('Group offer from'), {className: 'offer-kicker'}, head);
  node('h4', offer.supplier.name, {id: 'offer-title', tabIndex: -1}, head);
  node('p', offer.supplier.origin, {className: 'offer-origin'}, head);
  node('p', t('✓ Signature checked in your browser'), {className: 'offer-verified'}, head);
  node('p', offer.package.description, {className: 'offer-product'}, card);

  // Smallest group first, so the price reads downwards as the group grows.
  const tiers = [...offer.tiers].sort((a, b) => a.min_group - b.min_group);
  const list = node('ol', undefined, {className: 'offer-tiers'}, card);
  list.setAttribute('aria-label', t('Price per household'));
  tiers.forEach((tier, index) => {
    const item = node('li', undefined, undefined, list);
    node('span', pounds.format(tier.price_minor / 100), {className: 'tier-price'}, item);
    item.append(' ');
    node('span', t('per household with at least {n} households', {n: tier.min_group}), {className: 'tier-when'}, item);
    const previous = tiers[index - 1];
    if (previous && previous.price_minor > tier.price_minor) {
      item.append(' ');
      node('span', t('{saving} less each than with {n}', {saving: pounds.format((previous.price_minor - tier.price_minor) / 100),
        n: previous.min_group}), {className: 'tier-saving'}, item);
    }
    if (index === tiers.length - 1 && index > 0) item.className = 'is-best';
  });

  const facts = node('dl', undefined, {className: 'offer-facts'}, card);
  for (const [term, value] of [
    [t('Smallest group'), t('{n} households', {n: offer.min_group})],
    [t('Offer closes'), new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeStyle: 'short',
      timeZone: 'UTC'}).format(new Date(offer.expires_at)) + ' UTC'],
  ]) {
    const row = node('div', undefined, undefined, facts);
    node('dt', term, undefined, row);
    node('dd', value, undefined, row);
  }

  // The hash covers the whole signed offer. The street page refuses a street whose offer has another.
  const reference = node('p', t('Offer reference') + ' ', {className: 'offer-ref'}, card);
  node('code', offer.offer_id + ' · ' + hash.slice(0, 12), {id: 'discovered-offer-reference', title: hash}, reference);

  const action = node('p', undefined, {className: 'offer-action'}, card);
  node('a', t('Join a group for this offer'), {id: 'join-offer',
    href: (location.hostname === '127.0.0.1' ? './street.html?' : './street?') +
      new URLSearchParams({offer: offer.offer_id, h: hash})}, action);
  action.append(' ');
  node('span', t('Opens the demo street, which checks it is using this exact signed offer. Nothing is bought.'),
    {className: 'offer-note'}, action);

  panel.replaceChildren(card);
  status.textContent = t('Offer received. Signed by {supplier}; the signature checked out.', {supplier: offer.supplier.name});
}
