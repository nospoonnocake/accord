// Join a vendor's group offer: the buyer's side of a CrowdCheckout basket.
//
// A vendor's <crowd-checkout> links here with ?offer=<offer ID>&h=<offer hash>, and &demo=1
// for a demo group. This page:
//   1. reads the offer from the relay (the basket, or a new demo group) and checks it here:
//      a pinned vendor key, the vendor's own origin, the same hash the link carried;
//   2. asks for the most the visitor would pay, which never leaves this browser;
//   3. signs a pledge and an approval with a fresh key made here, at a tier price at or under
//      that limit, and sends them to the relay;
//   4. shows the group, and in a demo lets the visitor close it and check the result.

import {generateIdentity, signRecord, tierPrice} from './vendor/accord-core/index.js';
import {checkTrustedOffer} from './trusted-offer.js';
import {data, locale, pounds, t} from './l10n.js';

const relay = 'https://accord-relay.accord-relay.workers.dev/v0';
const HASH = /^[A-Za-z0-9_-]{43}$/;
const el = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const demo = query.get('demo') === '1';

let offer, hash, coalitionId, identity, sent, busy = false;

async function request(path, method = 'GET', body) {
  const response = await fetch(relay + path, {
    method, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    headers: body ? {'Content-Type': 'application/json'} : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(answer.error === 'rate_limited' ? t('The demo relay is busy. Please try again in a few minutes.')
      : answer.error || t('Relay returned HTTP {status}', {status: response.status}));
    error.status = response.status;
    throw error;
  }
  return answer;
}

const route = () => '/coalitions/' + encodeURIComponent(coalitionId);
const closes = () => new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeZone: 'UTC'}).format(new Date(offer.expires_at));
const tiers = () => [...offer.tiers].sort((a, b) => a.min_group - b.min_group);

// ---- 1. The offer --------------------------------------------------------------------

async function load() {
  const offerId = query.get('offer');
  const expected = query.get('h');
  if (query.getAll('offer').length !== 1 || query.getAll('h').length !== 1 || !offerId || !HASH.test(expected || '')) {
    throw new Error(t('This link is incomplete. Open the offer again from the vendor’s site.'));
  }
  let summary;
  if (demo) {
    el('status').textContent = t('Opening a demo group with simulated members…');
    summary = await request('/demo-coalitions', 'POST', {offer_id: offerId});
  } else {
    try {
      summary = await request('/coalitions/' + encodeURIComponent('basket-' + expected));
    } catch (error) {
      if (error.status === 404) throw new Error(t('This group isn’t open yet. The vendor opens it when the offer starts.'));
      throw error;
    }
  }
  offer = summary.offers?.[0]?.offer;
  if (!offer) throw new Error(t('The relay did not return an offer.'));
  hash = await checkTrustedOffer(offer);
  if (offer.offer_id !== offerId || hash !== expected) {
    throw new Error(t('This group does not match the offer you opened. Return to the vendor’s site to check its terms.'));
  }
  coalitionId = summary.coalition_id;
  showOffer(summary);
  el('status').textContent = t('Offer checked in this browser: signed by {vendor}.', {vendor: data(offer.supplier.name)});
}

function showOffer(summary) {
  const count = summary.pledges.count;
  el('offer-kicker').textContent = demo
    ? t('Demo group · {n} simulated members', {n: summary.pledges.simulated})
    : t('Group offer · closes {date}', {date: closes()});
  el('offer-heading').textContent = data(offer.package.description);
  el('offer-from').textContent = t('from {vendor}', {vendor: data(offer.supplier.name)});
  el('tiers').replaceChildren(...tiers().map((tier) => {
    const item = document.createElement('li');
    const price = document.createElement('span');
    price.append(Object.assign(document.createElement('b'), {textContent: pounds(tier.price_minor)}),
      ' ' + t('each at {n}+', {n: tier.min_group}));
    const state = Object.assign(document.createElement('span'), {className: 'state',
      textContent: count >= tier.min_group ? t('Reached') : t('Needs {n} more', {n: tier.min_group - count})});
    if (count >= tier.min_group) item.className = 'reached';
    item.append(price, state);
    return item;
  }));
  const now = tierPrice(offer, count);
  el('group-now').textContent = summary.offers[0]?.settlement ? t('{n} joined. The group has closed.', {n: count}) : now === null
    ? t('{n} joined so far. Nobody pays unless at least {min} join.', {n: count, min: offer.min_group})
    : t('{n} joined so far: {price} each if the group closed now.', {n: count, price: pounds(now)});
  el('offer-meta').textContent = t('Offer {id} · hash {hash}… · checked in this browser', {id: offer.offer_id, hash: hash.slice(0, 12)});
  el('offer-section').hidden = false;
}

// ---- 2. The visitor's terms -------------------------------------------------------------

function setUpTerms() {
  for (const tier of tiers().filter((tier) => tier.min_group >= offer.min_group)) {
    el('minimum').add(new Option(t('{n} people', {n: tier.min_group}), tier.min_group));
  }
  el('ceiling').placeholder = String(tiers()[0].price_minor / 100);
  for (const id of ['ceiling', 'minimum']) el(id).addEventListener('input', preview);
  el('choose-section').hidden = false;
  preview();
}

/** What would be sent: the highest tier price at or under the private limit, or null. */
function terms() {
  const ceiling = Math.round(el('ceiling').valueAsNumber * 100);
  if (!Number.isFinite(ceiling) || ceiling <= 0) return null;
  const prices = tiers().map((tier) => tier.price_minor).filter((price) => price <= ceiling);
  return {ceiling, max: prices.length ? Math.max(...prices) : null, min: Number(el('minimum').value)};
}

function preview() {
  const chosen = terms();
  el('join').disabled = !chosen || chosen.max === null || busy;
  el('preview').textContent = !chosen ? t('Enter the most you’d pay. It stays in this browser.')
    : chosen.max === null ? t('{limit} is below every price in this offer, so there is nothing to join at that limit.', {limit: pounds(chosen.ceiling)})
      : t('Sent to the relay, signed: up to {price} each, only if at least {n} join by {date}. Kept here: your limit of {limit}.',
        {price: pounds(chosen.max), n: chosen.min, date: closes(), limit: pounds(chosen.ceiling)});
}

// ---- 3. Join -----------------------------------------------------------------------------

async function join() {
  const chosen = terms();
  if (!chosen || chosen.max === null) return;
  identity ||= await generateIdentity();
  const common = {version: '0.1', coalition_id: coalitionId, min_group: chosen.min};
  const pledge = await signRecord({...common, type: 'accord.pledge', package_id: offer.package.id, band_max_minor: chosen.max}, identity);
  const approval = await signRecord({...common, type: 'accord.approval', offer_id: offer.offer_id,
    expires_at: offer.expires_at, max_price_minor: chosen.max}, identity);
  const acks = [];
  for (const record of [pledge, approval]) acks.push((await request(route() + '/records', 'POST', {record})).ack);
  sent = {max: chosen.max, min: chosen.min, seq: acks.at(-1).seq};
  el('choose-section').hidden = true;
  el('joined-section').hidden = false;
  el('close').hidden = !demo;
  await refresh();
  el('joined-heading').focus?.();
}

async function refresh() {
  const summary = await request(route());
  showOffer(summary);
  el('joined-text').textContent = t('You agreed to pay up to {price} each if at least {n} join. Your limit never left this browser.',
    {price: pounds(sent.max), n: sent.min});
  el('joined-meta').textContent = t('Receipt #{seq} from the relay · your key for this group {key}…', {seq: sent.seq, key: identity.id.slice(0, 12)});
  const settlement = summary.offers[0]?.settlement;
  if (settlement) showResult(settlement);
  else if (!demo) el('joined-text').textContent += ' ' + t('The group settles on {date}. Come back to this page to see the result.', {date: closes()});
}

// ---- 4. The result -----------------------------------------------------------------------

async function close() {
  showResult(await request(route() + '/demo-close/' + encodeURIComponent(offer.offer_id), 'POST'));
  el('close').hidden = true;
  await refresh();
}

function showResult(settlement) {
  const included = settlement.included?.includes(identity.id);
  el('result-text').textContent = settlement.outcome !== 'SETTLED' ? t('No deal. Nobody is committed.')
    : included ? t('The group settled: {n} people at {price} each. You are in it.', {n: settlement.size, price: pounds(settlement.price_minor)})
      : t('The group settled: {n} people at {price} each, without you: that size or price is outside your terms.', {n: settlement.size, price: pounds(settlement.price_minor)});
  el('result-text').className = 'verdict ' + (settlement.outcome === 'SETTLED' && included ? 'pass' : 'info');
  const verifier = location.hostname === '127.0.0.1' ? './verify.html' : './verify';
  el('verify-link').href = verifier + '?' + new URLSearchParams({coalition: coalitionId, h: hash});
  el('result').hidden = false;
}

// ---- Wiring ------------------------------------------------------------------------------

async function step(task) {
  if (busy) return;
  busy = true;
  for (const button of document.querySelectorAll('main button')) button.disabled = true;
  try {
    await task();
  } catch (error) {
    el('status').textContent = t('Could not complete this step. {reason}', {reason: error.message});
  } finally {
    busy = false;
    for (const button of document.querySelectorAll('main button')) button.disabled = false;
    if (!el('choose-section').hidden) preview();
  }
}

el('join').addEventListener('click', () => step(join));
el('refresh').addEventListener('click', () => step(refresh));
el('close').addEventListener('click', () => step(close));
el('joined-heading').tabIndex = -1;

try {
  await load();
  setUpTerms();
} catch (error) {
  el('status').textContent = error.message;
}
