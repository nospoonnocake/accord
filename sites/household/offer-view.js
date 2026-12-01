import {checkJoinableOffer} from './trusted-offer.js';

const pounds = new Intl.NumberFormat('en-GB', {style: 'currency', currency: 'GBP',
  minimumFractionDigits: 0, maximumFractionDigits: 2});

export async function displayOffer(offer) {
  const panel = document.querySelector('#offer');
  const status = document.querySelector('#offer-status');
  let hash;
  try {
    hash = await checkJoinableOffer(offer);
  } catch (error) {
    const problem = document.createElement('p');
    problem.id = 'offer-error';
    problem.textContent = error.message;
    panel.replaceChildren(problem);
    status.textContent = 'Could not verify this offer.';
    throw error;
  }
  const fragment = document.createDocumentFragment();
  function line(tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    fragment.append(node);
  }
  line('h3', offer.supplier.name);
  line('p', offer.supplier.origin);
  line('p', offer.package.description);
  for (const tier of offer.tiers) {
    line('p', pounds.format(tier.price_minor / 100) + ' per household if at least ' + tier.min_group + ' households join');
  }
  line('p', 'Minimum group size: ' + offer.min_group);
  line('p', 'Expires ' + new Intl.DateTimeFormat('en-GB', {dateStyle: 'medium', timeStyle: 'short',
    timeZone: 'UTC'}).format(new Date(offer.expires_at)) + ' UTC');
  const reference = document.createElement('code');
  reference.id = 'discovered-offer-reference';
  reference.textContent = offer.offer_id + ' · ' + hash.slice(0, 12);
  reference.title = hash;
  const link = document.createElement('a');
  link.id = 'join-offer';
  link.href = (location.hostname === '127.0.0.1' ? './street.html?' : './street?') +
    new URLSearchParams({offer: offer.offer_id, h: hash});
  link.textContent = 'Join a group for this offer';
  const action = document.createElement('p');
  action.append(link);
  fragment.append(reference, action);
  panel.replaceChildren(fragment);
  status.textContent = 'Signed by Harbourlight Solar (simulated) · verified';
}
