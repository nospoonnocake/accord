import {checkJoinableOffer} from './trusted-offer.js';
import {tierPrice} from './vendor/accord-core/index.js';
import {data, locale, pounds, poundsApprox, rateNote, t} from './l10n.js';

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
  panel.replaceChildren(offerCard(offer, hash));
  status.textContent = t('Offer received. Signed by {supplier}; the signature checked out.', {supplier: data(offer.supplier.name)});
}

function offerCard(offer, hash, prefix = '') {
  const card = node('article', undefined, {className: 'offer-card'});
  card.setAttribute('aria-labelledby', prefix + 'offer-title');

  const head = node('div', undefined, {className: 'offer-head'}, card);
  node('p', t('Group offer from'), {className: 'offer-kicker'}, head);
  node('h4', data(offer.supplier.name), {id: prefix + 'offer-title', tabIndex: -1}, head);
  node('p', offer.supplier.origin, {className: 'offer-origin'}, head);
  node('p', t('✓ Signature checked in your browser'), {className: 'offer-verified'}, head);
  node('p', data(offer.package.description), {className: 'offer-product'}, card);

  // Smallest group first, so the price reads downwards as the group grows.
  const tiers = [...offer.tiers].sort((a, b) => a.min_group - b.min_group);
  const list = node('ol', undefined, {className: 'offer-tiers'}, card);
  list.setAttribute('aria-label', t('Price per household'));
  tiers.forEach((tier, index) => {
    const item = node('li', undefined, undefined, list);
    node('span', poundsApprox(tier.price_minor), {className: 'tier-price'}, item);
    item.append(' ');
    node('span', t('per household with at least {n} households', {n: tier.min_group}), {className: 'tier-when'}, item);
    const previous = tiers[index - 1];
    if (previous && previous.price_minor > tier.price_minor) {
      item.append(' ');
      node('span', t('{saving} less each than with {n}', {saving: pounds(previous.price_minor - tier.price_minor),
        n: previous.min_group}), {className: 'tier-saving'}, item);
    }
    if (index === tiers.length - 1 && index > 0) item.className = 'is-best';
  });

  if (rateNote()) node('p', rateNote(), {className: 'offer-note'}, card);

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
  node('code', offer.offer_id + ' · ' + hash.slice(0, 12), {id: prefix + 'discovered-offer-reference', title: hash}, reference);

  const action = node('p', undefined, {className: 'offer-action'}, card);
  node('a', t('Join a group for this offer'), {id: prefix + 'join-offer',
    href: (location.hostname === '127.0.0.1' ? './street.html?' : './street?') +
      new URLSearchParams({offer: offer.offer_id, h: hash})}, action);
  action.append(' ');
  node('span', t('Opens the demo street, which checks it is using this exact signed offer. Nothing is bought.'),
    {className: 'offer-note'}, action);

  return card;
}

/**
 * Terms the assistant prepared, as a card to review. The comparison is this page's own, so it
 * says when the assistant's choice isn't the cheapest. Signing happens on the join page.
 *
 * :param review: What reviewChoice() returned, with the offer's hash.
 */
export function displayPrepared({offer, hash, min_group, expected_group, price_minor, expected_price_minor, others, cheaper, unlikely}) {
  const card = node('article', undefined, {className: 'offer-card prepared-card'});
  card.setAttribute('aria-labelledby', 'prepared-title');
  const head = node('div', undefined, {className: 'offer-head'}, card);
  node('p', t('Prepared by your assistant, not signed'), {className: 'offer-kicker'}, head);
  node('h4', data(offer.supplier.name), {id: 'prepared-title', tabIndex: -1}, head);
  node('p', t('✓ Signature checked in your browser'), {className: 'offer-verified'}, head);
  node('p', data(offer.package.description), {className: 'offer-product'}, card);
  node('p', t('Up to {price} each, only if at least {n} homes join.', {price: poundsApprox(price_minor), n: min_group}),
    {className: 'prepared-terms', id: 'prepared-terms'}, card);

  const facts = node('dl', undefined, {className: 'offer-facts'}, card);
  const supplier = (name, price) => {
    const row = node('div', undefined, undefined, facts);
    node('dt', t('{supplier} at {n} homes', {supplier: data(name), n: expected_group}), undefined, row);
    node('dd', price === null ? t('below its minimum') : pounds(price), undefined, row);
  };
  supplier(offer.supplier.name, expected_price_minor);
  for (const other of others) supplier(other.offer.supplier.name, other.price_minor);

  const warnings = [];
  if (cheaper) warnings.push(t('{supplier} is cheaper at {n} homes: {price} each. Ask your assistant why it chose this one, or compare the offers yourself.',
    {supplier: data(cheaper.offer.supplier.name), n: expected_group, price: pounds(cheaper.price_minor)}));
  if (unlikely) warnings.push(t('These terms need {min} homes, more than the {n} you expect, so there may be no deal.', {min: min_group, n: expected_group}));
  node('p', warnings.length ? warnings.join(' ') : t('This page compared the signed offers itself: none is cheaper at {n} homes.', {n: expected_group}),
    {className: warnings.length ? 'prepared-check is-warning' : 'prepared-check', id: 'prepared-check'}, card);
  if (rateNote()) node('p', rateNote(), {className: 'offer-note'}, card);

  const action = node('p', undefined, {className: 'offer-action'}, card);
  node('a', t('Review and sign'), {id: 'review-terms',
    href: (location.hostname === '127.0.0.1' ? './join.html?' : './join?') +
      new URLSearchParams({offer: offer.offer_id, h: hash, demo: '1', min: min_group})}, action);
  action.append(' ');
  node('span', t('Opens a demo group with simulated neighbours. You enter the most you’d pay there, where your assistant can’t see it. Only you can sign.'),
    {className: 'offer-note'}, action);
  document.querySelector('#prepared').replaceChildren(card);
}

/**
 * A table of the joinable offers' prices at each group size any of them names, cheapest
 * marked, so two suppliers can be compared at a glance before reading their cards.
 */
function comparisonTable(offers) {
  const table = node('table', undefined, {className: 'offer-compare'});
  if (offers.length < 2) return table;
  const sizes = [...new Set(offers.flatMap((offer) => offer.tiers.map((tier) => tier.min_group)))].sort((a, b) => a - b);
  node('caption', t('Price per home, by how many homes join'), undefined, table);
  const headRow = node('tr', undefined, undefined, node('thead', undefined, undefined, table));
  node('th', t('Supplier'), {scope: 'col'}, headRow);
  for (const size of sizes) node('th', t('{n} homes', {n: size}), {scope: 'col'}, headRow);
  const body = node('tbody', undefined, undefined, table);
  const best = sizes.map((size) => Math.min(...offers.map((offer) => tierPrice(offer, size) ?? Infinity)));
  for (const offer of offers) {
    const row = node('tr', undefined, undefined, body);
    node('th', data(offer.supplier.name), {scope: 'row'}, row);
    sizes.forEach((size, i) => {
      const price = tierPrice(offer, size);
      const cell = node('td', price === null ? t('below its minimum') : pounds(price), undefined, row);
      // On a phone the table stacks, and each price carries its group size as a label.
      cell.dataset.label = t('{n} homes', {n: size});
      if (price === null) cell.className = 'is-none';
      // Cheapest only where at least one other supplier also has a price, and a higher one.
      else if (price === best[i] && offers.some((other) => { const theirs = tierPrice(other, size); return theirs !== null && theirs > price; })) {
        cell.className = 'is-best';
        node('span', t('cheapest'), {className: 'compare-tag'}, cell);
      }
    });
  }
  return table;
}

export function displayDiscoveredOffers(results) {
  const cards = results.map((result, index) => {
    if (result.state === 'joinable') {
      const card = offerCard(result.offer, result.hash, 'found-' + index + '-');
      return card;
    }
    const card = node('article', undefined, {className: 'offer-problem'});
    node('h4', result.ad.supplier_origin, undefined, card);
    node('p', result.ad.package_id, undefined, card);
    node('p', result.state === 'untrusted' ? t('Found, but this supplier is outside the trusted list.') :
      t('Offer failed verification: {reason}', {reason: result.problems.map(p => p.code).join(', ')}), undefined, card);
    return card;
  });
  document.querySelector('#offer-compare').replaceChildren(
    comparisonTable(results.filter((result) => result.state === 'joinable').map((result) => result.offer)));
  document.querySelector('#found-offers').replaceChildren(...cards);
  document.querySelector('#find-status').textContent = results.length
    ? t('Offers checked. Only verified terms can be joined.') : t('No group solar offers are listed.');
}
