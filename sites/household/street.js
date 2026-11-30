import {canonicalize, generateIdentity, settleTrace, sha256, signRecord, validateOffer, validateRecord, verifyAndSettle, verifyRecord} from './vendor/accord-core/index.js';
import {audit, without} from './audit.js';
import {createCeilingRuler} from './viz/ceiling.js';
import {clip, h} from './viz/dom.js';
import {createLedger} from './viz/ledger.js';
import {countingApprovals, pledgesAsApprovals, scanModel} from './viz/model.js';
import {createScan} from './viz/scan.js';
import {motionOK} from './viz/motion.js';
import {createStage} from './viz/stage.js';
import {captureAct, createTape, logTicks} from './viz/tape.js';
import {createTimeline} from './viz/timeline.js';
import {createTransport} from './viz/transport.js';
import {actBeats, fold, sceneBeats, settleBeats, text, verifyBeats} from './scenes.js';

import {rememberStreet} from './site-actions.js';
const relay = 'https://accord-relay.accord-relay.workers.dev/v0';
const supplierSigner = 'MlGN3JTP71Vbjva4BNu83Ftwg1I607Hb8HaAoK4arK4';
const el = id => document.getElementById(id);
const currency = new Intl.NumberFormat('en-GB', {style: 'currency', currency: 'GBP', minimumFractionDigits: 0});
const pounds = minor => currency.format(minor / 100);
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
let identity, coalition, offer, route, pending, retry, settlement;
let phase = 'pledge';
let busy = false;
let firstProjection, lastProjection;
let shownSummary = null;    // the relay's summary the street strip is showing
let latestSummary = null;   // the newest summary fetched, which the strip may not show yet
let neighbours = null;      // the other households' published terms, as approvals
let shownPrice = null;
let ruler = null;
const whatifScan = createScan({compact: true, idPrefix: 'scan-street'});
// The stepping plot of the settlement search. The rule's code on the X-ray follows its steps.
const receiptScan = createScan({idPrefix: 'scan-receipt', onStep: (step, detail) => stage.setRule(step, detail)});

// ---- X-ray: the stage, the tape it draws from, and the timeline that plays it ----------

const tape = createTape();
const ceilingMinor = () => Math.round(el('ceiling').valueAsNumber * 100);
// Everything this page sends is logged here as it is sent. The ceiling is only ever compared, never stored.
const ledger = createLedger(new URL(relay).origin);
const ledgerNow = () => ledger.snapshot(ceilingMinor(), offer ? offer.tiers.map((tier) => tier.price_minor) : []);
const ctx = {tape, format: pounds, ceilingHits: ledgerNow};
let samplePledge = null;   // a neighbour's valid pledge, for showing what the schema refuses

/** A valid published pledge with one extra field, and what the schema check says about it. Never signed or sent. */
function draftRecord() {
  const minor = ceilingMinor();
  if (!samplePledge || !Number.isFinite(minor)) return null;
  const draft = {...samplePledge, ceiling_minor: minor};
  const show = ['type', 'coalition_id', 'package_id', 'band_max_minor', 'min_group', 'signer', 'signature'];
  return {
    rows: [...show.map((key) => [key, typeof draft[key] === 'string' ? clip(draft[key], 14, 4) : String(draft[key]), false]),
      ['ceiling_minor', String(minor), true]],
    errors: validateRecord(draft).errors,
  };
}

const stage = createStage(el('xray'), {
  scan: whatifScan,
  fullScan: receiptScan,
  ceiling: () => Number.isFinite(ceilingMinor()) && ceilingMinor() > 0 ? pounds(ceilingMinor()) : null,
  ledger: ledgerNow,
  draft: draftRecord,
  sourceUrl: 'https://github.com/nospoonnocake/accord/blob/main/relay/src/coalition.js',
});
stage.setTape(tape, pounds);
let beats = [];
let transport = null;
const timeline = createTimeline({
  motionOK,
  render: (k) => stage.apply(fold(beats, k, tape)),
  onState: (state) => {
    document.body.dataset.beat = state.beat?.id || '';
    transport?.update(state, beats.map((b) => text(b, tape)));
  },
});
transport = createTransport(el('transport'), timeline);
const beatAt = (id) => beats.findIndex((b) => b.id === id);
const stacked = matchMedia('(max-width: 60rem)');
let introSeen = false;
let lastAct = null;      // the last record the relay acknowledged

/** Load the X-ray for a scene. While a record is being built or sent, the act owns the stage. */
function xray(name) {
  if (['review', 'sending', 'sent', 'approved', 'receipt'].includes(name)) return;
  const intro = name === 'terms' && !introSeen;
  if (name === 'terms') introSeen = true;
  tape.act = lastAct;
  beats = sceneBeats(ctx, name, {intro, kind: phase});
  timeline.load(beats);
  timeline.play(0);
}

// ---- Walkthrough: one scene at a time, a progress rail and a trail of choices so far ----

const PANELS = ['ch-offer', 'ch-ceiling', 'choices', 'preview', 'sent', 'finish', 'receipt'];
const SCENES = {
  offer: ['ch-offer'], ceiling: ['ch-ceiling'], terms: ['choices'], review: ['preview'],
  sending: ['preview'], sent: ['sent'], approved: ['finish'], finish: ['finish'], receipt: ['receipt'],
};
const RAIL_STEP = {offer: 0, ceiling: 1, sent: 3, approved: 4, finish: 4, receipt: 4};
let scene = null;
let reached = 0;

/** Show one scene: its panels appear (with an entrance), every other panel hides. */
function go(name, {focus = true} = {}) {
  scene = name;
  let first = null;
  for (const id of PANELS) {
    const panel = el(id);
    const on = SCENES[name].includes(id);
    if (on && panel.hidden) {
      panel.hidden = false;
      panel.classList.remove('is-entering');
      void panel.offsetWidth;
      panel.classList.add('is-entering');
      first ??= panel;
    } else if (!on) panel.hidden = true;
  }
  el('review-actions').hidden = name !== 'review' && name !== 'sending';
  el('ceiling-change').hidden = name !== 'terms';
  setRail(RAIL_STEP[name] ?? (phase === 'pledge' ? 2 : 3));
  document.body.dataset.scene = name;
  xray(name);
  if (focus && first) {
    first.querySelector('[tabindex="-1"]')?.focus({preventScroll: true});
    // Side by side, each lane keeps its own scroll and a new step starts at its top.
    // Stacked, the page scrolls to the step.
    if (stacked.matches) requestAnimationFrame(() => first.scrollIntoView({block: 'start', behavior: motionOK() ? 'smooth' : 'auto'}));
    else el('home').scrollTop = 0;
  }
}

function setRail(current, allDone = false) {
  reached = Math.max(reached, current);
  [...el('rail').children].forEach((li, i) => {
    const state = allDone ? 'done' : i === current ? 'current' : i < reached || i < current ? 'done' : 'todo';
    li.dataset.state = state;
    li.querySelector('.n').textContent = state === 'done' ? '✓' : String(i + 1);
    if (state === 'current') li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
}

function setTrail(id, text) {
  const row = el(id);
  row.querySelector('strong').textContent = text;
  if (row.hidden) {
    row.hidden = false;
    row.classList.add('is-new');
  }
  el('trail').hidden = false;
}

// ---- Relay -----------------------------------------------------------------------

async function request(path, method = 'GET', data) {
  const body = data ? JSON.stringify(data) : undefined;
  // Logged before it is sent, so a request whose answer is lost is still on the ledger.
  const entry = ledger.sent(method, relay + path, body);
  let response;
  try {
    response = await fetch(relay + path, {
      method, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: data ? {'Content-Type': 'application/json'} : {},
      body,
      signal: AbortSignal.timeout(30000)
    });
    entry.state = 'done';
  } catch (error) {
    entry.state = 'failed';
    throw error;
  } finally {
    stage.refresh();
  }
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
  // Only the household lane locks while a step runs; the X-ray's transport has its own lock.
  for (const button of document.querySelectorAll('#home button')) button.disabled = true;
  try {
    await task();
  } catch (error) {
    showProblem(error);
    retry = task;
    el('retry').hidden = false;
  } finally {
    busy = false;
    for (const button of document.querySelectorAll('#home button')) button.disabled = false;
  }
}

/** Say what went wrong in terms a visitor can act on. */
function showProblem(error) {
  const message = el('message');
  if (error.message === 'rate_limited') {
    message.replaceChildren('The demo relay only lets one address open so many new streets an hour, and that limit has been reached. Try again in a few minutes. Meanwhile, ',
      h('a', {href: './verify#part-changes', text: 'the verifier’s examples'}), ' sign and settle everything in your browser, with no relay.');
  } else if (error.name === 'TimeoutError' || error.name === 'AbortError') {
    message.textContent = 'The relay didn’t answer within 30 seconds. Nothing was lost: try again.';
  } else if (error instanceof TypeError && /fetch|network/i.test(error.message)) {
    message.textContent = 'The relay couldn’t be reached. Check your connection and try again.';
  } else message.textContent = 'Could not complete this step. ' + error.message;
}

// ---- The street (stage) ------------------------------------------------------------

const tiersByGroup = () => [...offer.tiers].sort((a, b) => a.min_group - b.min_group);

function buildTierMeter() {
  const tiers = tiersByGroup();
  const scale = tiers.at(-1).min_group + 3;
  // Labels hang from their cut, one row each, so neighbouring tiers never collide.
  const cuts = tiers.map((tier, i) => {
    const at = tier.min_group / scale * 100 + '%';
    const cut = h('i', {class: 'tm-cut'});
    const label = h('span', {class: 'tm-label'}, tier.min_group + '+ homes · ', h('b', {text: pounds(tier.price_minor)}));
    cut.style.left = at;
    label.style.right = (100 - tier.min_group / scale * 100) + '%';
    label.style.top = (i * 1.2 + .4) + 'rem';
    return {tier, cut, label};
  });
  const fill = h('div', {class: 'tm-fill'});
  const next = h('p', {class: 'tm-next'});
  const labels = h('div', {class: 'tm-labels', 'aria-hidden': 'true'}, ...cuts.map((c) => c.label));
  labels.style.height = (cuts.length * 1.2 + .6) + 'rem';
  el('tiers').replaceChildren(h('div', {class: 'tm-bar'}, fill, ...cuts.map((c) => c.cut)), labels, next);
  return {scale, cuts, fill, next};
}
let meter = null;

function updateTierMeter(count) {
  meter ??= buildTierMeter();
  meter.fill.style.width = Math.min(100, count / meter.scale * 100) + '%';
  for (const {tier, cut, label} of meter.cuts) {
    const reachedNow = count >= tier.min_group;
    if (reachedNow && !cut.classList.contains('is-reached') && shownPrice != null) {
      cut.classList.add('is-unlocking');
      label.classList.add('is-unlocking');
    }
    cut.classList.toggle('is-reached', reachedNow);
    label.classList.toggle('is-reached', reachedNow);
  }
  const upcoming = tiersByGroup().find((tier) => tier.min_group > count);
  meter.next.textContent = upcoming
    ? plural(upcoming.min_group - count, 'more household unlocks ', 'more households unlock ') + pounds(upcoming.price_minor) + ' each'
    : 'Lowest price reached: ' + pounds(tiersByGroup().at(-1).price_minor) + ' each';
}

function showProjection(summary) {
  shownSummary = summary;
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
        node.style.setProperty('--i', i);
        const link = document.createElementNS(ns, 'path');
        link.setAttribute('d', 'M' + x + ' 59V' + (i < 10 ? y + 13 : y - 11));
        link.setAttribute('pathLength', '1');
        node.append(link, house);
        el('members').append(node);
      }
    }
    [...el('members').children].forEach((node, index) => node.classList.toggle('joined', index < count));
    graph.removeAttribute('hidden');
    if (!graph.querySelector('.network-charge')) {
      const charge = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      charge.setAttribute('class', 'network-charge');
      charge.setAttribute('d', 'M24 59H414');
      charge.setAttribute('pathLength', '20');
      el('members').before(charge);
    }
    graph.querySelector('.network-charge').style.strokeDasharray = count + ' 20';
    document.body.style.setProperty('--street-energy', String(count / slots));
  } else graph.setAttribute('hidden','');
  updateTierMeter(count);
  firstProjection ??= {count, price: view.projection.price_minor};
  const nowPrice = view.projection.price_minor;
  if (shownPrice != null && nowPrice != null && nowPrice < shownPrice) {
    // The price cliff: everyone's price falls at once. The old figure drops away behind it.
    const price = el('price');
    price.classList.remove('cliff');
    void price.offsetWidth;
    price.classList.add('cliff');
    if (motionOK()) {
      const ghost = h('strong', {class: 'price-ghost', 'aria-hidden': 'true', text: pounds(shownPrice)});
      ghost.addEventListener('animationend', () => ghost.remove());
      price.after(ghost);
    }
    el('price-delta').textContent = '−' + pounds(shownPrice - nowPrice) + ' each, for all ' + count + ' households';
    el('price-delta').hidden = false;
  }
  shownPrice = nowPrice;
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

// ---- Live projection ---------------------------------------------------------------

const verified = new Map();   // signature -> whether it verifies, so a record is only checked once
async function signatureOk(record) {
  if (!verified.has(record.signature)) verified.set(record.signature, await verifyRecord(record));
  return verified.get(record.signature);
}

/**
 * What this browser makes of the published pledges, set beside the relay's own summary.
 * The street strip keeps showing the relay's figures; this says whether they hold up.
 */
function checkStreet(log, good) {
  const pledges = pledgesAsApprovals(offer, log.entries.filter((e) => e.record.type === 'accord.pledge' &&
    e.record.coalition_id === coalition.coalition_id && good.has(e.seq)).map((e) => e.record));
  const trace = settleTrace(offer, pledges);
  const computed = trace.result;
  const relayView = latestSummary?.offers.find((item) => item.offer.offer_id === offer.offer_id)?.projection || null;
  tape.street = {
    id: (tape.street?.id || 0) + 1,
    model: scanModel({offer, approvals: pledges, you: identity.id, trace, format: pounds}),
    computed, relay: relayView,
    agrees: Boolean(relayView) && relayView.outcome === computed.outcome && relayView.size === computed.size && relayView.price_minor === computed.price_minor,
    total: log.entries.length, ok: good.size, pledges: pledges.length,
    neighbours: new Set(log.entries.filter((e) => e.record.simulated === true).map((e) => e.record.signer)).size,
  };
  showAgreement();
}

/** Beside the relay's count and price: does this browser compute the same from the log? */
function showAgreement() {
  const chip = el('agree');
  const street = tape.street;
  const shown = shownSummary?.offers.find((item) => item.offer.offer_id === offer.offer_id)?.projection;
  if (!street || !shown) { chip.hidden = true; return; }
  const same = shown.outcome === street.computed.outcome && shown.size === street.computed.size && shown.price_minor === street.computed.price_minor;
  // While the X-ray is still following a record, the strip lags the log on purpose: say nothing yet.
  chip.hidden = !same && street.agrees;
  chip.dataset.ok = same ? '1' : '0';
  chip.textContent = same ? '✓ this browser computes the same from the signed log'
    : '≠ the relay says this; this browser computes ' + (street.computed.outcome === 'SETTLED' ? street.computed.size + ' at ' + pounds(street.computed.price_minor) : 'no deal') + ' from the signed log';
}

/** Read the published records, check their signatures, and keep the other households' terms for the live projection. */
async function refreshNeighbours() {
  try {
    const log = await request(route + '/log');
    const good = new Set();
    for (const entry of log.entries) if (await signatureOk(entry.record)) good.add(entry.seq);
    tape.log = logTicks(log.entries, identity.id).map((tick) => ({...tick, ok: good.has(tick.seq)}));
    samplePledge = log.entries.find((e) => e.record.type === 'accord.pledge' && e.record.signer !== identity.id)?.record || null;
    checkStreet(log, good);
    stage.refresh();
    const others = log.entries.filter(({record}) => record.signer !== identity.id && record.coalition_id === coalition.coalition_id);
    if (phase === 'pledge') {
      neighbours = pledgesAsApprovals(offer, others.filter(({record}) => record.type === 'accord.pledge').map(({record}) => record)
        .filter(record => record.signer && Number.isSafeInteger(record.band_max_minor)));
    } else {
      neighbours = (await countingApprovals(offer, others.filter(({record}) => record.type === 'accord.approval' && record.offer_id === offer.offer_id))).approvals;
    }
    updateWhatif();
  } catch {
    neighbours = null;
    el('whatif-wrap').hidden = true;
  }
}

/** Recompute the settlement with and without this household's terms as typed. */
function updateWhatif() {
  if (!neighbours || el('choices').hidden) return;
  const minimum = el('minimum').valueAsNumber;
  const you = Number.isSafeInteger(minimum) && minimum > 0
    ? {signer: identity.id, max_price_minor: Number(el('band').value), min_group: minimum} : null;
  const without = settleTrace(offer, neighbours).result;
  const trace = settleTrace(offer, you ? [...neighbours, you] : neighbours);
  const result = trace.result;
  let text;
  if (result.outcome !== 'SETTLED') text = 'With these terms there is no deal: no group satisfies everyone it would include.';
  else if (!you || !result.included.includes(identity.id)) {
    text = 'With these terms you would be outside the group: ' + result.size + ' households at ' + pounds(result.price_minor) + '.' +
      (you && you.min_group > result.size ? ' You asked for at least ' + you.min_group + '.' : '');
  } else if (without.outcome === 'SETTLED' && result.price_minor < without.price_minor) {
    text = 'With these terms: ' + result.size + ' households at ' + pounds(result.price_minor) + ' each. Your household moves the whole group to the next tier: ' +
      pounds(without.price_minor - result.price_minor) + ' less for every household.';
  } else {
    text = 'With these terms you join: ' + result.size + ' households at ' + pounds(result.price_minor) + ' each.';
  }
  const ceiling = Math.round(el('ceiling').valueAsNumber * 100);
  if (you && Number.isFinite(ceiling) && ceiling > 0 && ceiling < you.max_price_minor) text += ' This tier is above your private ceiling, so the page won’t let you send it.';
  el('whatif').textContent = text;
  el('whatif-wrap').hidden = false;
  whatifScan.update(scanModel({offer, approvals: you ? [...neighbours, you] : neighbours, you: identity.id, trace, format: pounds}));
}

// ---- Private ceiling -----------------------------------------------------------------

/** Explain what the ceiling currently allows, and mark tiers above it in the price list. */
function onCeiling(minor) {
  const tiers = [...offer.tiers].sort((a, b) => a.price_minor - b.price_minor);
  const within = tiers.filter((t) => t.price_minor <= minor);
  const over = tiers.filter((t) => t.price_minor > minor);
  const list = (ts) => ts.map((t) => pounds(t.price_minor)).join(' and ');
  let says;
  if (!Number.isFinite(minor)) says = 'Enter a figure to continue.';
  else if (!within.length) says = 'That’s below every tier price, so the page won’t let you join at any price. That’s the safety catch working. Try a figure above ' + pounds(tiers[0].price_minor) + '.';
  else if (!over.length) says = 'Every tier price is within your budget. You could publish up to ' + pounds(tiers.at(-1).price_minor) + ', and nobody would learn you’d go as high as ' + pounds(minor) + '.';
  else says = list(within) + (within.length > 1 ? ' are' : ' is') + ' within your budget. ' + list(over) + (over.length > 1 ? ' are' : ' is') + ' not, so the page won’t let you publish ' + (over.length > 1 ? 'them.' : 'it.');
  el('ceiling-says').textContent = says;
  el('pvp-ceiling').textContent = Number.isFinite(minor) ? pounds(minor) : '—';
  el('pvp-public').textContent = within.length ? 'Up to ' + pounds(within.at(-1).price_minor) : 'Nothing';
  el('pvp-public-note').textContent = within.length ? 'a tier price, never your ceiling' : 'no tier fits this budget';
  for (const option of el('band').options) {
    const price = Number(option.value);
    option.textContent = pounds(price) + (Number.isFinite(minor) && price > minor ? ' · above your ceiling' : '');
  }
  if (Number.isFinite(minor) && !el('trail-ceiling').hidden) setTrail('trail-ceiling', pounds(minor));
  stage.refresh();
  updateWhatif();
}

// ---- Steps -----------------------------------------------------------------------------

async function openStreet() {
  rememberStreet(null);
  identity = await generateIdentity();
  coalition = await request('/demo-coalitions', 'POST');
  offer = coalition.offers[0]?.offer;
  if (!validateOffer(offer).ok || offer.signer !== supplierSigner || !await verifyRecord(offer))
    throw new Error('The signed supplier offer could not be verified.');
  route = '/coalitions/' + encodeURIComponent(coalition.coalition_id);
  Object.assign(tape, {signer: identity.id, keyExtractable: identity.privateKey.extractable, relaySigner: coalition.relay_signer, offer});
  latestSummary = coalition;
  rememberStreet({coalition_id: coalition.coalition_id, offer_id: offer.offer_id, signer: identity.id});
  el('package').textContent = offer.supplier.name + ' · ' + offer.package.description;
  for (const tier of offer.tiers) el('band').add(new Option(pounds(tier.price_minor), tier.price_minor));
  showProjection(coalition);

  const count = coalition.pledges.count;
  const tiers = tiersByGroup();
  const upcoming = tiers.find((tier) => tier.min_group > count);
  el('offer-lede').textContent = offer.supplier.name + ' has signed a group offer for this street: the more households buy together, the less each one pays. ' +
    plural(count, 'neighbour has', 'neighbours have') + ' pledged so far.' +
    (upcoming ? ' ' + plural(upcoming.min_group - count, 'more household', 'more households') + ' would drop the price for everyone to ' + pounds(upcoming.price_minor) + '. That could be you.' : '');
  el('tier-cards').replaceChildren(...tiers.map((tier) => {
    const done = count >= tier.min_group;
    return h('li', {class: done ? 'is-reached' : tier === upcoming ? 'is-next' : ''},
      h('span', {class: 'tc-price', text: pounds(tier.price_minor)}),
      h('span', {class: 'tc-when', text: 'each, at ' + tier.min_group + '+ households'}),
      h('span', {class: 'tc-state', text: done ? 'Reached' : tier === upcoming ? 'Needs ' + (tier.min_group - count) + ' more' : 'Not yet'}));
  }));
  ruler = createCeilingRuler(el('ceiling-ruler'), el('ceiling'), {tiers: offer.tiers, format: pounds, onChange: onCeiling});
  setPhaseText();

  // The opening needs the log itself, not just the summary's counts, so wait for it and check it.
  await refreshNeighbours();
  if (Date.parse(offer.expires_at) <= Date.now()) {
    el('message').replaceChildren('This supplier offer has expired, so the street can’t take new approvals. ',
      h('a', {href: './verify#part-changes', text: 'The verifier’s examples'}), ' still run, entirely in your browser.');
    return;
  }
  el('message').textContent = '';
  go('offer', {focus: false});
}

function setPhaseText() {
  if (phase === 'pledge') {
    el('terms-kicker').textContent = 'Step 3 of 6 · Pledge';
    el('step').textContent = 'Publish your pledge';
    el('instructions').textContent = 'A pledge is a public, signed signal: “count me in at up to this tier price, if the group is at least this big.” ' +
      'It commits you to nothing. It moves the projected price that everyone sees.';
    el('review').textContent = 'Preview pledge';
  } else {
    el('terms-kicker').textContent = 'Step 4 of 6 · Approve';
    el('step').textContent = 'Approve the group offer';
    el('instructions').textContent = 'Now commit. An approval accepts the supplier’s signed offer at up to your chosen tier price, but only if at least your minimum number of households also approve before it expires.';
    el('review').textContent = 'Preview approval';
  }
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
  el('review-kicker').textContent = (phase === 'pledge' ? 'Step 3 of 6' : 'Step 4 of 6') + ' · Check before you send';
  el('review-heading').textContent = 'Review your ' + phase;
  el('review-lede').textContent = 'Your browser has signed this record but hasn’t sent it. The X-ray shows how it was built and everything that would leave this page.';
  el('private-limit').textContent = pounds(Math.round(ceiling.valueAsNumber * 100));
  el('public-limit').textContent = 'Accepts ' + pounds(maxPrice) + ' at ' + record.min_group + '+';
  el('terms').textContent = 'Up to ' + pounds(maxPrice) + ' per household with at least ' + record.min_group +
    ' households. Your public signing ID and these terms will appear in the street’s log.';
  el('record').textContent = JSON.stringify(pending, null, 2);
  el('confirm').textContent = phase === 'pledge' ? 'Send my pledge' : 'Send my approval';
  el('message').textContent = '';
  go('review');
  // Build the record on the X-ray, then hold at the consent gate until the visitor decides.
  tape.act = await captureAct(phase, pending);
  tape.previous = lastAct;
  // An approval is shown growing out of the pledge. These notes are checked, not asserted.
  if (phase === 'approval') tape.act.notes = {
    offer_id: 'was package_id' + (pending.offer_id === offer.offer_id ? ' · the signed offer’s id ✓' : ''),
    max_price_minor: 'was band_max_minor',
    expires_at: 'new' + (pending.expires_at === offer.expires_at ? ' · the offer’s own expiry ✓' : ''),
  };
  beats = actBeats(ctx, phase);
  timeline.load(beats, {limit: beatAt('gate')});
  timeline.play(0);
}

/** What this household's record does to the group, computed here from the published records. */
function effectOf(act, summary) {
  if (!neighbours) return null;
  const record = act.record;
  const you = {signer: identity.id, max_price_minor: record.band_max_minor ?? record.max_price_minor, min_group: record.min_group};
  const without = settleTrace(offer, neighbours);
  const withYou = settleTrace(offer, [...neighbours, you]);
  const view = summary.offers.find(item => item.offer.offer_id === offer.offer_id);
  // The relay's summary projects from pledges, so it only has a figure to compare for a pledge.
  const relay = act.kind === 'pledge' && view ? view.projection : null;
  const after = withYou.result;
  return {
    without: scanModel({offer, approvals: neighbours, you: identity.id, trace: without, format: pounds}),
    with: scanModel({offer, approvals: [...neighbours, you], you: identity.id, trace: withYou, format: pounds}),
    before: without.result, after, relay,
    agrees: Boolean(relay) && relay.outcome === after.outcome && relay.size === after.size && relay.price_minor === after.price_minor,
  };
}

async function submit() {
  // Preserve the identical signed bytes if the write succeeds but its response is lost.
  go('sending', {focus: false});
  el('message').textContent = 'Sending your ' + phase + '…';
  el('review-heading').textContent = 'Sending your ' + phase;
  el('review-lede').textContent = 'Follow your record on the X-ray: across the browser boundary, through the relay’s checks, into the public log, and back as a signed acknowledgement.';
  const act = tape.act;
  act.failed = false;
  act.attempts++;
  // From here the X-ray follows the real request: the record holds in flight until the relay answers.
  timeline.lock(true);
  timeline.setLimit(beatAt('flight'));
  timeline.play(beatAt('flight'));
  if (stacked.matches) el('xray').scrollIntoView({block: 'start', behavior: motionOK() ? 'smooth' : 'auto'});
  let ack, duplicate;
  try {
    ({ack, duplicate} = await request(route + '/records', 'POST', {record: pending}));
    if (ack?.signer !== coalition.relay_signer || ack.coalition_id !== coalition.coalition_id ||
        ack.record_hash !== await sha256(canonicalize(pending)) || !await verifyRecord(ack))
      throw new Error('The relay acknowledgement could not be verified.');
  } catch (error) {
    act.failed = true;
    timeline.setLimit(beatAt('gate'));
    timeline.lock(false);
    el('review-heading').textContent = 'Your ' + phase + ' wasn’t acknowledged';
    el('review-lede').textContent = 'Nothing came back from the relay. Retry sends exactly the same signed bytes, so it can’t be counted twice.';
    throw error;
  }
  act.ack = ack;
  act.duplicate = Boolean(duplicate);
  // Keep the acknowledgement: it is this household's proof that the relay had the record.
  tape.receipts.push({kind: phase, ack});
  const before = {count: Number(el('count').textContent), price: shownPrice};
  const summary = await request(route);
  latestSummary = summary;
  await refreshNeighbours();
  act.effect = effectOf(act, summary);
  // Let the X-ray reach the effect before the street on the left changes, so both move together.
  timeline.setLimit(beats.length - 1);
  await timeline.reached('effect');
  timeline.lock(false);
  showProjection(summary);
  const terms = 'up to ' + pounds(pending.band_max_minor ?? pending.max_price_minor) + ' if ' + pending.min_group + '+ · receipt #' + ack.seq;
  pending = null;
  lastAct = act;
  el('record').textContent = '';
  el('message').textContent = '';
  if (phase === 'pledge') {
    setTrail('trail-pledge', terms);
    describePledgeEffect(before, {count: summary.pledges.count, price: shownPrice});
    phase = 'approval';
    setPhaseText();
    await refreshNeighbours();
    go('sent');
  } else {
    setTrail('trail-approval', terms);
    go('approved');
  }
}

function describePledgeEffect(before, after) {
  const dropped = before.price != null && after.price != null && after.price < before.price;
  el('sent-heading').textContent = dropped ? 'Your pledge moved the whole street' : 'Your pledge is counted';
  el('sent-lede').textContent = dropped
    ? 'With you, ' + after.count + ' households have pledged. That reaches the next tier, so the projected price fell by ' +
      pounds(before.price - after.price) + ' for every household, including your ' + (after.count - 1) + ' neighbours.'
    : after.count + ' households have now pledged. The projected price is ' + (after.price == null ? 'pending' : pounds(after.price)) +
      '. Your terms didn’t change the tier this time.';
  const flip = el('price-flip');
  flip.hidden = !dropped;
  if (dropped) {
    flip.querySelector('.old').textContent = pounds(before.price);
    flip.querySelector('.new').textContent = pounds(after.price);
    flip.querySelector('.for').textContent = 'each, for all ' + after.count + ' households';
  }
}

async function settle() {
  const result = await request(route + '/demo-close/' + encodeURIComponent(offer.offer_id), 'POST');
  if (result.type !== 'accord.settlement' || result.signer !== coalition.relay_signer ||
      result.offer_id !== offer.offer_id || result.coalition_id !== coalition.coalition_id || !await verifyRecord(result))
    throw new Error('The signed settlement could not be verified.');
  settlement = result;
  const included = result.included.includes(identity.id);
  // On the X-ray the relay is a closed box: approvals in, one signed claim out. Nothing is checked yet.
  tape.settlement = {record: result, sigOk: true, included, approvals: tape.log.filter((tick) => tick.type === 'accord.approval').length};
  beats = settleBeats(ctx);
  timeline.load(beats);
  timeline.play(0);
  await timeline.reached('sealed');
  el('result').textContent = result.outcome === 'SETTLED'
    ? result.size + ' households settled at ' + pounds(result.price_minor) + ' each. ' +
      (included ? 'Your household is included.' : 'Your household is outside the settled group.')
    : 'No deal. No households are committed.';
  el('result').dataset.outcome = result.outcome === 'SETTLED' ? (included ? 'in' : 'out') : 'none';
  el('log').href = relay + route + '/log';
  el('verify-link').href = './verify?' + new URLSearchParams({coalition: coalition.coalition_id});
  setTrail('trail-settle', result.outcome === 'SETTLED' ? result.size + ' at ' + pounds(result.price_minor) : 'no deal');
  el('message').textContent = 'Relay signature checked in this browser.';
  go('receipt');
}

let checkedLog = null;    // the published log as last verified, for the local "break it" copies
let published = null;     // the report on the published records
let reports = 0;

/** Play a report on the X-ray, stage by stage, and wait for its verdict. */
async function playAudit(report) {
  report.id = ++reports;
  tape.audit = report;
  beats = verifyBeats(ctx);
  timeline.load(beats);
  timeline.play(0);
  await timeline.reached('verdict');
}

const settled = (r) => r.outcome === 'SETTLED' ? r.size + ' households at ' + pounds(r.price_minor) : 'no deal';

async function verifySettlement() {
  const status = el('verification');
  setRail(5);
  status.textContent = 'Reading the published records and checking them. Follow the X-ray.';
  el('breakit').hidden = true;
  el('closing').hidden = true;
  el('wi-status').textContent = '';
  let report;
  try {
    const log = await request(route + '/log');
    report = await audit({coalition, offer, log, claim: settlement, receipts: tape.receipts, signer: identity.id, format: pounds});
    checkedLog = log;
  } catch (error) {
    status.textContent = 'Could not verify this settlement. ' + error.message;
    return;
  }
  await playAudit(report);
  if (!report.ok) {
    status.textContent = 'Could not verify this settlement. ' + report.message;
    return;
  }
  published = report;
  status.textContent = report.computed.outcome === 'SETTLED'
    ? 'Verified from the published records. The same ' + report.computed.size + ' households qualify at ' + pounds(report.computed.price_minor) + ' each.'
    : 'Verified from the published records. No group qualifies.';
  setRail(5, true);
  el('wi-dropped').hidden = report.receipt.status !== 'ok';
  el('breakit').hidden = false;
  showClosing(report);
}

/**
 * Break a local copy of the verified log and run exactly the same checks on it.
 * Nothing is sent, and no relay signature is made up: a claim this page invents is marked unsigned.
 */
async function whatIf(kind) {
  const approvals = checkedLog.entries.filter((e) => e.record.type === 'accord.approval' && e.record.offer_id === offer.offer_id);
  const neighbour = approvals.find((e) => e.record.signer !== identity.id);
  const mine = approvals.filter((e) => e.record.signer === identity.id);
  let removed = neighbour ? [neighbour] : [];
  let claim = settlement, claimSigned = true, hypothetical;
  if (kind === 'hide') hypothetical = {title: 'Suppose a copy of the log hides one neighbour’s approval.', note: 'one neighbour’s approval hidden'};
  if (kind === 'absent') {
    claim = null;
    hypothetical = {title: 'Suppose one neighbour had never approved.', note: 'one neighbour never approved'};
  }
  if (kind === 'dropped') {
    removed = mine;
    // What an honest-looking relay would then have published. Unsigned: only the relay can sign it.
    claim = await verifyAndSettle(offer, without(checkedLog, removed).entries.filter((e) => e.record.type === 'accord.approval' && e.record.offer_id === offer.offer_id));
    claimSigned = false;
    hypothetical = {title: 'Suppose the relay had dropped your approval before settling.', note: 'your approval left out; the claim is unsigned, since only the relay could sign it'};
  }
  const report = await audit({coalition, offer, log: without(checkedLog, removed), claim, claimSigned, removed, hypothetical,
    receipts: tape.receipts, signer: identity.id, format: pounds});
  await playAudit(report);
  const status = el('wi-status');
  if (kind === 'absent') {
    const r = report.computed;
    const own = mine.at(-1)?.record;
    const inside = r.included?.includes(identity.id);
    status.textContent = 'With one neighbour missing, the rule gives ' + settled(r) + (r.outcome !== 'SETTLED' ? '.' : inside ? ', with your household in it.'
      : !own ? ', without your household: you never approved.'
        : own.max_price_minor < r.price_minor ? ', without your household: the price at that size is above the ' + pounds(own.max_price_minor) + ' you approved.'
          : ', without your household: you asked for a group of at least ' + own.min_group + '.');
  } else {
    status.textContent = report.ok ? 'Every check still passes on this copy.'
      : 'Caught at check ' + report.failed + ' of 5. ' + report.message;
  }
}

async function restorePublished() {
  if (!published) return;
  await playAudit(published);
  el('wi-status').textContent = 'Back to the published records: every check passes.';
}

/** Who ended up knowing what, from what this session actually held and sent. */
function showClosing(report) {
  const mine = [...tape.receipts].reverse().find((r) => r.kind === 'approval') || tape.receipts.at(-1);
  const terms = lastAct ? 'up to ' + pounds(lastAct.record.max_price_minor ?? lastAct.record.band_max_minor) + ' if ' + lastAct.record.min_group + '+' : 'none sent';
  const rows = [
    ['Your exact ceiling', Number.isFinite(ceilingMinor()) ? pounds(ceilingMinor()) : '—', [true, false, false, false, false]],
    ['Your signing key', 'the private half', [true, false, false, false, false]],
    ['Your signed terms', terms + (mine ? ' · #' + mine.ack.seq + ' in the log' : ''), [true, true, true, true, true]],
    ['The settlement', settled(report.computed) + ' · recomputed here', [true, true, true, true, true]],
  ];
  el('who-rows').replaceChildren(...rows.map(([what, value, who]) => h('tr', null,
    h('th', {scope: 'row'}, what, h('small', {text: value})),
    ...who.map((yes) => h('td', {class: yes ? 'is-yes' : 'is-no'}, yes ? '✓' : '—', h('span', {class: 'sr-only', text: yes ? ' knows it' : ' never sees it'}))))));
  el('closing').hidden = false;
}

// ---- Wiring -----------------------------------------------------------------------------

el('tour-start').onclick = () => go('ceiling');
el('ceiling-next').onclick = () => {
  if (!el('ceiling').reportValidity()) return;
  setTrail('trail-ceiling', pounds(ruler.value()));
  go('terms');
  updateWhatif();
};
el('ceiling-change').onclick = () => go('ceiling');
el('approve-next').onclick = () => { go('terms'); updateWhatif(); };
el('review').onclick = () => run(review);
for (const id of ['band', 'minimum']) el(id).addEventListener('input', updateWhatif);
el('confirm').onclick = () => run(submit);
el('retry').onclick = () => run(retry);
el('close').onclick = () => run(settle);
el('verify').onclick = () => run(verifySettlement);
for (const kind of ['hide', 'dropped', 'absent']) el('wi-' + kind).onclick = () => run(() => whatIf(kind));
el('wi-restore').onclick = () => run(restorePublished);
el('cancel').onclick = () => {
  pending = null;
  el('record').textContent = '';
  go('terms');
  el('message').textContent = 'Declined. No record was sent.';
  el('review').focus({preventScroll: true});
};
el('skip').onclick = () => {
  setTrail('trail-approval', 'skipped');
  el('message').textContent = 'You have not approved the offer. Your pledge alone commits you to nothing.';
  go('finish');
};

// Presenter control: → presses the visible "next" button (never one that sends a record).
document.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowRight' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.target.closest?.('input, select, textarea, [contenteditable]')) return;
  const next = [...document.querySelectorAll('[data-next]')].find((b) => b.getClientRects().length && !b.disabled);
  if (next) {
    event.preventDefault();
    next.click();
  }
});

xray('loading');
run(openStreet);
