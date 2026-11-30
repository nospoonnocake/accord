import {canonicalize, generateIdentity, sha256, signRecord, validateOffer, verifyAndSettle, verifyRecord} from './vendor/accord-core/index.js';

import {rememberStreet} from './site-actions.js';
const relay = 'https://accord-relay.accord-relay.workers.dev/v0';
const supplierSigner = 'MlGN3JTP71Vbjva4BNu83Ftwg1I607Hb8HaAoK4arK4';
const el = id => document.getElementById(id);
const currency = new Intl.NumberFormat('en-GB', {style: 'currency', currency: 'GBP', minimumFractionDigits: 0});
const pounds = minor => currency.format(minor / 100);
let identity, coalition, offer, route, pending, retry, settlement;
let phase = 'pledge';
let busy = false;
let firstProjection, lastProjection;

async function request(path, method = 'GET', data) {
  const response = await fetch(relay + path, {
    method, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    headers: data ? {'Content-Type': 'application/json'} : {},
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) {
    const reason = (await response.json().catch(() => ({}))).error;
    throw new Error(reason || 'Relay returned HTTP ' + response.status);
  }
  return response.json();
}

async function run(task) {
  if (busy) return;
  busy = true;
  el('retry').hidden = true;
  for (const button of document.querySelectorAll('button')) button.disabled = true;
  try {
    await task();
  } catch (error) {
    el('message').textContent = 'Could not complete this step. ' + error.message;
    retry = task;
    el('retry').hidden = false;
  } finally {
    busy = false;
    for (const button of document.querySelectorAll('button')) button.disabled = false;
  }
}

function showProjection(summary) {
  const view = summary.offers.find(item => item.offer.offer_id === offer.offer_id);
  el('count').textContent = summary.pledges.count;
  el('price').textContent = view.projection.price_minor == null ? 'Pending' : pounds(view.projection.price_minor);
  el('simulation').textContent = summary.pledges.simulated + ' of these households are simulated.';
  const graph = el('connections');
  const count = summary.pledges.count;
  const slots = coalition.pledges.simulated + 1;
  if (count <= slots && slots === 20) {
    if (!el('members').childElementCount) {
      const ns = 'http://www.w3.org/2000/svg';
      for (let i = 0; i < slots; i++) {
        const x = 24 + (i % 10) * 43;
        const y = i < 10 ? 22 : 94;
        const node = document.createElementNS(ns, 'g');
        const house = document.createElementNS(ns, 'use');
        house.setAttribute('href', '#house-node');
        house.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
        const link = document.createElementNS(ns, 'path');
        link.setAttribute('d', 'M' + x + ' 59V' + (i < 10 ? y + 13 : y - 11));
        link.setAttribute('pathLength', '1');
        node.append(link, house);
        el('members').append(node);
      }
    }
    [...el('members').children].forEach((node, index) => node.classList.toggle('joined', index < count));
    graph.removeAttribute('hidden');
  } else graph.setAttribute('hidden','');
  firstProjection ??= {count, price: view.projection.price_minor};
  if (firstProjection.price != null && view.projection.price_minor !== firstProjection.price) {
    el('previous').textContent = 'Before your pledge · ' + firstProjection.count + ' households at ' + pounds(firstProjection.price) + ' each';
    el('previous').hidden = false;
  }
  const current = Object.freeze({count, priceMinor: view.projection.price_minor});
  if (lastProjection?.count !== count || lastProjection?.priceMinor !== current.priceMinor) {
    const previous = lastProjection ?? null;
    lastProjection = current;
    document.dispatchEvent(new CustomEvent('accord:projection', {detail: {previous, current}}));
  }
}

async function openStreet() {
  rememberStreet(null);
  identity = await generateIdentity();
  coalition = await request('/demo-coalitions', 'POST');
  offer = coalition.offers[0]?.offer;
  if (!validateOffer(offer).ok || offer.signer !== supplierSigner || !await verifyRecord(offer))
    throw new Error('The signed supplier offer could not be verified.');
  route = '/coalitions/' + encodeURIComponent(coalition.coalition_id);
  rememberStreet({coalition_id: coalition.coalition_id, offer_id: offer.offer_id, signer: identity.id});
  el('package').textContent = offer.supplier.name + ' · ' + offer.package.description;
  for (const tier of offer.tiers) {
    const item = document.createElement('li');
    item.textContent = pounds(tier.price_minor) + ' at ' + tier.min_group + ' or more households';
    el('tiers').append(item);
    el('band').add(new Option(pounds(tier.price_minor), tier.price_minor));
  }
  showProjection(coalition);
  if (Date.parse(offer.expires_at) <= Date.now()) {
    el('message').textContent = 'This supplier offer has expired.';
    return;
  }
  el('choices').hidden = false;
  el('message').textContent = '';
}

async function review() {
  const ceiling = el('ceiling'), minimum = el('minimum');
  if (!ceiling.reportValidity() || !minimum.reportValidity()) return;
  const maxPrice = Number(el('band').value);
  if (Math.round(ceiling.valueAsNumber * 100) < maxPrice) {
    el('message').textContent = 'The selected tier exceeds your private ceiling. Choose a lower tier or leave the group.';
    return;
  }
  const record = {type: 'accord.' + phase, version: '0.1', coalition_id: coalition.coalition_id,
    min_group: minimum.valueAsNumber};
  if (phase === 'pledge') Object.assign(record, {package_id: offer.package.id, band_max_minor: maxPrice});
  else Object.assign(record, {offer_id: offer.offer_id, expires_at: offer.expires_at, max_price_minor: maxPrice});
  // Signing in memory allows the visitor to inspect every outgoing byte before authorising publication.
  pending = await signRecord(record, identity);
  el('review-heading').textContent = 'Review your ' + phase;
  el('private-limit').textContent = pounds(Math.round(ceiling.valueAsNumber * 100));
  el('public-limit').textContent = 'Accepts ' + pounds(maxPrice) + ' at ' + record.min_group + '+';
  el('terms').textContent = 'Up to ' + pounds(maxPrice) + ' per household with at least ' + record.min_group +
    ' households. Your public signing ID and these terms will appear in the street’s log.';
  el('record').textContent = JSON.stringify(pending, null, 2);
  el('confirm').textContent = phase === 'pledge' ? 'Send my pledge' : 'Send my approval';
  el('message').textContent = '';
  el('choices').hidden = true;
  el('preview').hidden = false;
  el('review-heading').focus();
}

async function submit() {
  // Preserve the identical signed bytes if the write succeeds but its response is lost.
  el('preview').hidden = true;
  el('message').textContent = 'Sending your ' + phase + '…';
  const {ack} = await request(route + '/records', 'POST', {record: pending});
  if (ack?.signer !== coalition.relay_signer || ack.coalition_id !== coalition.coalition_id ||
      ack.record_hash !== await sha256(canonicalize(pending)) || !await verifyRecord(ack))
    throw new Error('The relay acknowledgement could not be verified.');
  showProjection(await request(route));
  pending = null;
  el('record').textContent = '';
  if (phase === 'pledge') {
    phase = 'approval';
    el('step').textContent = 'Approve the group offer';
    el('instructions').textContent = 'Your pledge was counted. Choose the highest supplier tier and smallest group you would accept at settlement.';
    el('review').textContent = 'Preview approval';
    el('choices').hidden = false;
    el('skip').hidden = false;
    el('message').textContent = 'You can still finish without approving.';
  } else {
    el('finish').hidden = false;
    el('message').textContent = 'Your approval was acknowledged by the relay.';
  }
}

async function settle() {
  const result = await request(route + '/demo-close/' + encodeURIComponent(offer.offer_id), 'POST');
  if (result.type !== 'accord.settlement' || result.signer !== coalition.relay_signer ||
      result.offer_id !== offer.offer_id || result.coalition_id !== coalition.coalition_id || !await verifyRecord(result))
    throw new Error('The signed settlement could not be verified.');
  settlement = result;
  const included = result.included.includes(identity.id);
  el('result').textContent = result.outcome === 'SETTLED'
    ? result.size + ' households settled at ' + pounds(result.price_minor) + ' each. ' +
      (included ? 'Your household is included.' : 'Your household is outside the settled group.')
    : 'No deal. No households are committed.';
  el('log').href = relay + route + '/log';
  el('verify-link').href = './verify?' + new URLSearchParams({coalition: coalition.coalition_id});
  el('finish').hidden = true;
  el('receipt').hidden = false;
  el('message').textContent = 'Relay signature checked in this browser.';
}

async function verifySettlement() {
  const status = el('verification');
  status.textContent = 'Reading the published records and recalculating…';
  try {
    const log = await request(route + '/log');
    if (log.coalition?.coalition_id !== coalition.coalition_id ||
        !log.settlements.some(record => canonicalize(record) === canonicalize(settlement)) ||
        !log.entries.some(entry => entry.record.signature === offer.signature && canonicalize(entry.record) === canonicalize(offer))) {
      throw new Error('The published log does not contain this offer and receipt.');
    }
    const approvals = log.entries.filter(({record}) => record.type === 'accord.approval' &&
      record.offer_id === offer.offer_id && record.coalition_id === coalition.coalition_id);
    // Replacement and expiry depend on the relay's acknowledged order and arrival time.
    let previous = 0;
    for (const {ack, record, received_at, seq} of approvals) {
      if (!Number.isSafeInteger(seq) || seq <= previous || ack?.type !== 'accord.ack' ||
          ack.signer !== coalition.relay_signer || ack.coalition_id !== coalition.coalition_id ||
          ack.seq !== seq || ack.received_at !== received_at ||
          ack.record_hash !== await sha256(canonicalize(record)) || !await verifyRecord(ack)) {
        throw new Error('An approval does not match its signed acknowledgement.');
      }
      previous = seq;
    }
    const computed = await verifyAndSettle(offer, approvals);
    if (computed.outcome !== settlement.outcome || computed.inputs_hash !== settlement.inputs_hash ||
        computed.size !== settlement.size || computed.price_minor !== settlement.price_minor ||
        canonicalize(computed.included) !== canonicalize(settlement.included)) {
      throw new Error('The published approvals produce a different settlement.');
    }
    status.textContent = computed.outcome === 'SETTLED'
      ? 'Verified from the published records. The same ' + computed.size + ' households qualify at ' + pounds(computed.price_minor) + ' each.'
      : 'Verified from the published records. No group qualifies.';
  } catch (error) {
    status.textContent = 'Could not verify this settlement. ' + error.message;
  }
}

el('review').onclick = () => run(review);
el('confirm').onclick = () => run(submit);
el('retry').onclick = () => run(retry);
el('close').onclick = () => run(settle);
el('verify').onclick = () => run(verifySettlement);
el('cancel').onclick = () => {
  pending = null;
  el('record').textContent = '';
  el('preview').hidden = true;
  el('choices').hidden = false;
  el('message').textContent = 'Declined. No record was sent.';
  el('review').focus();
};
el('skip').onclick = () => {
  el('choices').hidden = true;
  el('finish').hidden = false;
  el('message').textContent = 'You have not approved the offer.';
};
run(openStreet);
