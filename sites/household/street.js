import {canonicalize, generateIdentity, settleTrace, settlementEntries, sha256, signRecord, tierPrice, validateRecord, verifyAndSettle, verifyRecord, withdrawnSigners} from './vendor/accord-core/index.js';
import {checkJoinableOffer} from './trusted-offer.js';
import {createAssistant} from './assistant.js';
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
import {actBeats, fold, sceneBeats, settleBeats, verifyBeats} from './scenes.js';

import {rememberStreet} from './site-actions.js';
import {approx, data, locale, pounds, poundsApprox, rateNote, t} from './l10n.js';
const relay = 'https://accord-relay.accord-relay.workers.dev/v0';
const el = id => document.getElementById(id);
let identity, coalition, offer, route, pending, retry, settlement, approvedOfferHash;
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
let ceilingSet = false;    // true once the visitor has continued past the budget step, or signed against it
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
  // The input starts on a placeholder figure. Behind the scenes it isn't a ceiling until the visitor has set it.
  ceiling: () => ceilingSet && Number.isFinite(ceilingMinor()) && ceilingMinor() > 0 ? pounds(ceilingMinor()) : null,
  ledger: ledgerNow,
  draft: draftRecord,
  sourceUrl: 'https://github.com/nospoonnocake/accord/blob/main/relay/src/coalition.js',
  // A click anywhere behind the scenes moves on, the same as the arrow in the note.
  onContinue: () => { if (view === 'back') guideNext(); },
});
stage.setTape(tape, pounds);
let beats = [];
// What happens behind the scenes is stepped through by the reader, one beat per press.
const timeline = createTimeline({
  motionOK,
  auto: () => false,
  render: (k) => stage.apply(fold(beats, k, tape)),
  onState: (state) => {
    document.body.dataset.beat = state.beat?.id || '';
    stage.progress(state);
    updateGuide();
  },
});
const beatAt = (id) => beats.findIndex((b) => b.id === id);
let lastAct = null;      // the last record the relay acknowledged
let view = 'site';
let openingSeen = false;

// ---- Questions about the purchase, answered on the website from what this page knows -----

/** What is true about the offer and this session right now. Never the budget figure itself. */
function purchaseFacts() {
  const tiers = tiersByGroup();
  const count = shownSummary?.pledges.count ?? 0;
  const upcoming = tiers.find((tier) => tier.min_group > count);
  const held = (kind) => {
    const receipt = [...tape.receipts].reverse().find((r) => r.kind === kind);
    return receipt ? {...receipt.terms, seq: receipt.ack.seq} : null;
  };
  return {
    format: pounds, product: data(offer.package.description), supplier: data(offer.supplier.name), closes: closes(),
    tiers: tiers.map((tier) => ({group: tier.min_group, price: tier.price_minor})), minGroup: offer.min_group,
    count, simulated: shownSummary?.pledges.simulated ?? 0,
    price: shownSummary?.offers.find((item) => item.offer.offer_id === offer.offer_id)?.projection.price_minor ?? null,
    next: upcoming ? {need: upcoming.min_group - count, price: upcoming.price_minor} : null,
    budgetSet: ceilingSet, pledge: held('pledge'), approval: held('approval'),
    settlement: settlement ? {settled: settlement.outcome === 'SETTLED', size: settlement.size, price: settlement.price_minor,
      included: settlement.included.includes(identity.id)} : null,
    verified: Boolean(published),
  };
}
const assistant = createAssistant(document.querySelector('.site'), {facts: purchaseFacts});

// ---- The board: the website a household uses, and what happens behind it ------------------

/** Show one side of the board. The other stays laid out but out of reach. */
function setView(next) {
  view = next;
  document.body.dataset.view = next;
  el('site-view').inert = next !== 'site';
  el('back-view').inert = next !== 'back';
  el('view-site').setAttribute('aria-pressed', String(next === 'site'));
  el('view-back').setAttribute('aria-pressed', String(next === 'back'));
  if (next === 'back') stage.refit();
  updateGuide();
}

/**
 * Open the behind-the-scenes view on what just happened, at its first beat. The website has
 * already moved on underneath: nothing the visitor does waits on this account of it.
 */
function backstage(list, {until} = {}) {
  if (!list.length) return;
  beats = list;
  const limit = until ? beatAt(until) : -1;
  timeline.load(beats, limit >= 0 ? {limit} : {});
  timeline.play(0);
  el('view-back').disabled = false;
  setView('back');
}

const HINTS = {
  offer: () => openingSeen ? t('Join the group to carry on.')
    : t('This is the page a household lands on: the package, its price, and a group on their street. Look it over, then see what the page did when it opened.'),
  ceiling: () => Number.isFinite(ceilingMinor()) && ceilingMinor() > 0 ? t('That budget stays in this browser. Continue when you’re happy with it.')
    : t('Set a private budget: type a figure, drag the ruler, or use the example. Nothing is filled in for you.'),
  terms: () => phase === 'pledge' ? t('Choose your terms. Try a group of 21 and watch the page’s answer change.')
    : t('The same terms again, but this time it is the commitment. Review it when you’re ready.'),
  review: () => t('Your call. Confirm or cancel on the page. Nothing is sent unless you confirm.'),
  sending: () => phase === 'pledge' ? t('Sending your pledge…') : t('Sending your approval…'),
  sent: () => t('You’re in the group, and the price moved for everyone. Continue to the approval, or stop here.'),
  approved: () => t('A real group closes when the offer expires. In this demo, close it yourself on the page.'),
  finish: () => t('A real group closes when the offer expires. In this demo, close it yourself on the page.'),
  receipt: () => published ? t('Verified. Break a copy to see which check catches it, or read who knew what.')
    : t('The relay says the group has settled. Don’t take its word for it: verify.'),
};

/** The website's own way forward, if it has one that is safe to press for the visitor. */
const siteNext = () => [...document.querySelectorAll('#home [data-next]')].find((b) => b.getClientRects().length && !b.disabled);
const offerPeek = () => document.body.dataset.scene === 'offer' && !openingSeen && Boolean(tape.offer);

/** The guide bar: where you are, what to read, and one way on. */
function updateGuide() {
  const text = el('guide-text'), next = el('guide-next');
  const back = view === 'back';
  el('guide-phase').textContent = back ? t('Behind the scenes') : t('On the website');
  el('guide-back').hidden = el('guide-skip').hidden = !back;
  if (back) {
    const {index, limit, count} = timeline;
    const last = index >= count - 1;
    const waiting = !last && index >= limit;
    // The note itself is on the stage, beside what it describes. The bar says how to move.
    text.textContent = waiting ? t('Waiting for the relay to answer…')
      : last ? t('That’s all of it. Click anywhere to go back to the website.') : (matchMedia('(pointer: coarse)').matches ? t('Tap anywhere to continue.') : t('Click anywhere to continue, or press →.'));
    // One numbered counter on the page: the step rail. The tour shows its place as marks.
    const counter = el('guide-count');
    counter.textContent = count > 1 ? '■'.repeat(index + 1) + '□'.repeat(count - index - 1) : '';
    counter.setAttribute('aria-label', count > 1 ? t('Step {step} of {total}', {step: index + 1, total: count}) : '');
    el('guide-back').disabled = index <= 0;
    el('guide-skip').hidden = last;
    el('guide-skip').disabled = waiting;
    next.hidden = true;
    return;
  }
  const scene = document.body.dataset.scene;
  text.textContent = scene ? HINTS[scene]?.() || '' : t('Opening the page…');
  el('guide-count').textContent = '';
  // The budget step has no way on until the visitor has set a figure themselves.
  const unset = scene === 'ceiling' && !(Number.isFinite(ceilingMinor()) && ceilingMinor() > 0);
  const cta = unset ? null : siteNext();
  // The website's own buttons drive the demo; the bar adds a button only to look behind the first page.
  next.hidden = !offerPeek();
  next.replaceChildren(offerPeek() ? t('See behind the scenes') : cta ? t('Next: {action}', {action: cta.textContent.trim()}) : t('Next'),
    h('b', {class: 'go', 'aria-hidden': 'true', text: '→'}));
  next.disabled = !offerPeek() && !cta;
}

/** One way on: the next beat, back to the website, a look behind the first page, or the page's own next step. */
function guideNext() {
  if (view === 'back') {
    if (timeline.index < timeline.count - 1) return timeline.next();
    if (beats[0]?.id === 'map') openingSeen = true;
    return setView('site');
  }
  if (offerPeek()) return backstage(sceneBeats(ctx, 'offer'));
  siteNext()?.click();
}

// ---- Walkthrough: one scene at a time, a progress rail and a trail of choices so far ----

const PANELS = ['ch-offer', 'ch-ceiling', 'choices', 'preview', 'sent', 'finish', 'receipt'];
const SCENES = {
  offer: ['ch-offer'], ceiling: ['ch-ceiling'], terms: ['choices'], review: ['preview'],
  sending: ['preview'], sent: ['sent'], approved: ['finish'], finish: ['finish'], receipt: ['receipt'],
};
// After the pledge the rail stays on Pledge, as the step's own heading does, until approval starts.
const RAIL_STEP = {offer: 0, ceiling: 1, sent: 2, approved: 4, finish: 4, receipt: 4};
let scene = null;
let reached = 0;
const NARROW = matchMedia('(max-width: 44rem)');
const STREET_ID = /^[A-Za-z0-9._-]{1,64}$/;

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
  updateGuide();
  if (focus && first) {
    first.querySelector('[tabindex="-1"]')?.focus({preventScroll: true});
    // The website scrolls inside its own frame; a new step starts at the top of it.
    const home = el('home');
    home.scrollTop = 0;
    // On a narrow screen the order strip fills most of the frame, so start at the step itself,
    // or its decision bar would cover what you are deciding on.
    // and on any screen where the step would not fit below the strip.
    // The choices so far (budget, pledge) stay in view above the step when there are any.
    const headBottom = home.querySelector('.site-head').getBoundingClientRect().bottom;
    const fits = first.getBoundingClientRect().bottom <= home.getBoundingClientRect().bottom;
    const anchor = el('trail').hidden ? first : el('trail');
    if (NARROW.matches || !fits) home.scrollTop = Math.max(0, anchor.getBoundingClientRect().top - headBottom - 12);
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
    throw new Error(reason || t('Relay returned HTTP {status}', {status: response.status}));
  }
  return response.json();
}

async function run(task) {
  if (busy) return;
  busy = true;
  el('retry').hidden = true;
  // The website's buttons lock while a step runs. Stepping behind the scenes stays free.
  for (const button of document.querySelectorAll('#home button')) button.disabled = true;
  updateGuide();
  try {
    await task();
  } catch (error) {
    showProblem(error);
    retry = task;
    el('retry').hidden = false;
  } finally {
    busy = false;
    for (const button of document.querySelectorAll('#home button')) button.disabled = false;
    updateGuide();
  }
}

/** A translated sentence with a link in it: the words between <1> and </1> become the link. */
function withLink(text, href) {
  const [before, words, after] = text.split(/<\/?1>/);
  return words == null ? [text] : [before, h('a', {href, text: words}), after];
}

/** Say what went wrong in terms a visitor can act on. */
function showProblem(error) {
  const message = el('message');
  if (error.message === 'rate_limited') {
    message.replaceChildren(...withLink(t('The demo relay only lets one address open so many new streets an hour, and that limit has been reached. Try again in a few minutes. Meanwhile, <1>the verifier’s examples</1> sign and settle everything in your browser, with no relay.'),
      './verify#part-changes'));
  } else if (error.name === 'TimeoutError' || error.name === 'AbortError') {
    message.textContent = t('The relay didn’t answer within 30 seconds. Nothing was lost: try again.');
  } else if (error instanceof TypeError && /fetch|network/i.test(error.message)) {
    message.textContent = t('The relay couldn’t be reached. Check your connection and try again.');
  } else message.textContent = t('Could not complete this step. {reason}', {reason: error.message});
}

// ---- The street (stage) ------------------------------------------------------------

const tiersByGroup = () => [...offer.tiers].sort((a, b) => a.min_group - b.min_group);
// What each simulated supplier charges one home buying alone. It is shop information, not part of the
// signed offer (an offer only prices groups), so it is shown for comparison and never settled against.
const SOLO_PRICE = {
  'https://accord-supplier-a.pages.dev': 995000,
  'https://accord-supplier-b.pages.dev': 965000,
};

function buildTierMeter() {
  const tiers = tiersByGroup();
  const scale = tiers.at(-1).min_group + 3;
  // Labels hang from their cut on one row; on narrow screens each tier gets its own row,
  // so neighbouring tiers never collide (see .tm-label in ledger.css).
  const cuts = tiers.map((tier, i) => {
    const at = tier.min_group / scale * 100 + '%';
    const cut = h('i', {class: 'tm-cut'});
    const label = h('span', {class: 'tm-label'}, t('{n}+ homes', {n: tier.min_group}) + ' · ', h('b', {text: pounds(tier.price_minor)}));
    cut.style.left = at;
    label.style.right = (100 - tier.min_group / scale * 100) + '%';
    label.style.setProperty('--row', i);
    return {tier, cut, label};
  });
  const fill = h('div', {class: 'tm-fill'});
  const next = h('p', {class: 'tm-next'});
  const labels = h('div', {class: 'tm-labels', 'aria-hidden': 'true'}, ...cuts.map((c) => c.label));
  labels.style.setProperty('--rows', cuts.length);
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
  const n = upcoming ? upcoming.min_group - count : 0;
  meter.next.textContent = !upcoming ? t('Lowest price reached: {price} each', {price: pounds(tiersByGroup().at(-1).price_minor)})
    : n === 1 ? t('{n} more household unlocks {price} each', {n, price: pounds(upcoming.price_minor)})
      : t('{n} more households unlock {price} each', {n, price: pounds(upcoming.price_minor)});
}

function showProjection(summary) {
  shownSummary = summary;
  const view = summary.offers.find(item => item.offer.offer_id === offer.offer_id);
  el('count').textContent = summary.pledges.count;
  el('price').textContent = view.projection.price_minor == null ? t('Pending') : pounds(view.projection.price_minor);
  el('simulation').textContent = t('({n} simulated)', {n: summary.pledges.simulated});
  const graph = el('connections');
  const count = summary.pledges.count;
  const slots = coalition.pledges.simulated + 1;
  // Two rows of houses, one per slot: up to 30 fit the drawing (a Sunmere street has 30).
  if (count <= slots && slots >= 4 && slots <= 30) {
    if (!el('members').childElementCount) {
      const ns = 'http://www.w3.org/2000/svg';
      const cols = Math.ceil(slots / 2);
      const step = 387 / (cols - 1);
      for (let i = 0; i < slots; i++) {
        const x = Math.round(24 + (i % cols) * step);
        const y = i < cols ? 22 : 94;
        const node = document.createElementNS(ns, 'g');
        const house = document.createElementNS(ns, 'use');
        house.setAttribute('href', '#house-node');
        house.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
        node.style.setProperty('--i', i);
        const link = document.createElementNS(ns, 'path');
        link.setAttribute('d', 'M' + x + ' 59V' + (i < cols ? y + 13 : y - 11));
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
    el('price-delta').textContent = t('−{saving} each, for all {n} households', {saving: pounds(shownPrice - nowPrice), n: count});
    el('price-delta').hidden = false;
  }
  shownPrice = nowPrice;
  if (firstProjection.price != null && view.projection.price_minor !== firstProjection.price) {
    el('previous').textContent = t('Before your pledge · {n} households at {price} each', {n: firstProjection.count, price: pounds(firstProjection.price)});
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
    e.record.coalition_id === coalition.coalition_id && good.has(e.seq)).map((e) => e.record),
    withdrawnSigners(offer, log.entries.filter((e) => good.has(e.seq)), {coalitionId: coalition.coalition_id}));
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
  chip.textContent = same ? t('✓ this browser computes the same from the signed log')
    : street.computed.outcome === 'SETTLED'
      ? t('≠ the relay says this; this browser computes {size} at {price} from the signed log', {size: street.computed.size, price: pounds(street.computed.price_minor)})
      : t('≠ the relay says this; this browser computes no deal from the signed log');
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
        .filter(record => record.signer && Number.isSafeInteger(record.band_max_minor)),
        withdrawnSigners(offer, others.filter((e) => good.has(e.seq)), {coalitionId: coalition.coalition_id}));
    } else {
      neighbours = (await countingApprovals(offer, settlementEntries(others, offer, coalition.coalition_id))).approvals;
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
  if (result.outcome !== 'SETTLED') text = t('With these terms there is no deal: no group satisfies everyone it would include.');
  else if (!you || !result.included.includes(identity.id)) {
    text = you && you.min_group > result.size
      ? t('With these terms you would be outside the group: {n} households at {price}. You asked for at least {asked}.', {n: result.size, price: pounds(result.price_minor), asked: you.min_group})
      : t('With these terms you would be outside the group: {n} households at {price}.', {n: result.size, price: pounds(result.price_minor)});
  } else if (without.outcome === 'SETTLED' && result.price_minor < without.price_minor) {
    text = t('With these terms: {n} households at {price} each. Your household moves the whole group to the next tier: {saving} less for every household.',
      {n: result.size, price: pounds(result.price_minor), saving: pounds(without.price_minor - result.price_minor)});
  } else {
    text = t('With these terms you join: {n} households at {price} each.', {n: result.size, price: pounds(result.price_minor)});
  }
  const ceiling = Math.round(el('ceiling').valueAsNumber * 100);
  if (you && Number.isFinite(ceiling) && ceiling > 0 && ceiling < you.max_price_minor) text += ' ' + t('This tier is above your private ceiling, so the page won’t let you send it.');
  el('whatif').textContent = text;
  el('whatif-wrap').hidden = false;
  whatifScan.update(scanModel({offer, approvals: you ? [...neighbours, you] : neighbours, you: identity.id, trace, format: pounds}));
}

// ---- Private ceiling -----------------------------------------------------------------

/** Explain what the ceiling currently allows, and mark tiers above it in the price list. */
function onCeiling(minor) {
  const tiers = [...offer.tiers].sort((a, b) => a.price_minor - b.price_minor);
  const within = tiers.filter((tier) => tier.price_minor <= minor);
  const over = tiers.filter((tier) => tier.price_minor > minor);
  const list = (ts) => ts.map((tier) => pounds(tier.price_minor)).reduce((list, last) => t('{list} and {last}', {list, last}));
  let says;
  if (!Number.isFinite(minor)) says = t('No budget set yet. Type a figure, drag the ruler, or use the example.');
  else if (!within.length) says = t('That’s below every tier price, so the page won’t let you join at any price. That’s the safety catch working. Try a figure above {price}.', {price: pounds(tiers[0].price_minor)});
  else if (!over.length) says = t('Every tier price is within your budget. You could publish up to {price}, and nobody would learn you’d go as high as {ceiling}.', {price: pounds(tiers.at(-1).price_minor), ceiling: pounds(minor)});
  else if (within.length > 1) says = over.length > 1
    ? t('{within} are within your budget. {over} are not, so the page won’t let you publish them.', {within: list(within), over: list(over)})
    : t('{within} are within your budget. {over} is not, so the page won’t let you publish it.', {within: list(within), over: list(over)});
  else says = over.length > 1
    ? t('{within} is within your budget. {over} are not, so the page won’t let you publish them.', {within: list(within), over: list(over)})
    : t('{within} is within your budget. {over} is not, so the page won’t let you publish it.', {within: list(within), over: list(over)});
  el('ceiling-says').textContent = says;
  el('pvp-ceiling').textContent = Number.isFinite(minor) ? pounds(minor) : '—';
  el('pvp-public').textContent = within.length ? t('Up to {price}', {price: pounds(within.at(-1).price_minor)}) : t('Nothing');
  el('pvp-public-note').textContent = within.length ? t('a tier price, never your ceiling') : t('no tier fits this budget');
  for (const option of el('band').options) {
    const price = Number(option.value);
    option.textContent = Number.isFinite(minor) && price > minor ? t('{price} · above your ceiling', {price: pounds(price)}) : pounds(price);
  }
  if (Number.isFinite(minor) && !el('trail-ceiling').hidden) setTrail('trail-ceiling', pounds(minor));
  stage.refresh();
  updateGuide();
  updateWhatif();
}

// ---- Steps -----------------------------------------------------------------------------

async function openStreet() {
  rememberStreet(null);
  identity = await generateIdentity();
  const query = new URLSearchParams(location.search);
  const selected = query.get('offer');
  // ?street=<id> joins a street someone shared, from this browser with its own key. Otherwise
  // the relay opens a fresh one.
  const shared = query.get('street');
  if (shared !== null) {
    if (!STREET_ID.test(shared)) throw new Error(t('That street link is not valid.'));
    coalition = await request('/coalitions/' + encodeURIComponent(shared));
    if (!coalition.demo) throw new Error(t('That link is not a demo street.'));
    if (coalition.offers[0]?.status === 'settled') {
      el('message').replaceChildren(...withLink(t('This street has already settled, so it can’t take new pledges. <1>Check its result on the verifier.</1>'),
        './verify?coalition=' + encodeURIComponent(shared)));
      return;
    }
  } else {
    coalition = await request('/demo-coalitions', 'POST', selected ? {offer_id: selected} : undefined);
  }
  offer = coalition.offers[0]?.offer;
  const hash = await checkJoinableOffer(offer);
  if (query.has('offer') || query.has('h')) {
    if (query.getAll('offer').length !== 1 || query.getAll('h').length !== 1 ||
        query.get('offer') !== offer.offer_id || query.get('h') !== hash) {
      throw new Error(t('This street does not match the supplier offer you opened. Return to the supplier offer to check its terms.'));
    }
  }
  for (const id of ['approval-offer-reference', 'receipt-offer-reference']) {
    const reference = el(id);
    reference.textContent = offer.offer_id + ' · ' + hash.slice(0, 12);
    reference.title = hash;
  }
  route = '/coalitions/' + encodeURIComponent(coalition.coalition_id);
  Object.assign(tape, {signer: identity.id, keyExtractable: identity.privateKey.extractable, relaySigner: coalition.relay_signer, offer});
  latestSummary = coalition;
  rememberStreet({coalition_id: coalition.coalition_id, offer_id: offer.offer_id, signer: identity.id});
  // The link that brings someone else onto this same street.
  const invite = new URL(location.pathname, location.origin);
  invite.searchParams.set('street', coalition.coalition_id);
  el('invite-url').value = invite.href;
  if (shared !== null) el('group-name').textContent = t('A street shared with you');
  // What is being bought stays on screen for the whole flow, straight from the signed offer.
  el('group-heading').textContent = data(offer.package.description);
  el('package').textContent = t('from {supplier} · priced per home, by how many homes buy together', {supplier: data(offer.supplier.name)});
  for (const tier of offer.tiers) el('band').add(new Option(pounds(tier.price_minor), tier.price_minor));
  const joiningPrice = tierPrice(offer, coalition.pledges.count + 1);
  if (joiningPrice !== null) el('band').value = String(joiningPrice);
  showProjection(coalition);

  const count = coalition.pledges.count;
  const tiers = tiersByGroup();
  const upcoming = tiers.find((tier) => tier.min_group > count);
  const more = upcoming ? upcoming.min_group - count : 0;
  el('offer-heading').textContent = data(offer.package.description);
  el('pdp-by').textContent = t('Sold and installed by {supplier}', {supplier: data(offer.supplier.name)});
  el('pdp-price').textContent = coalition.offers[0].projection?.price_minor == null ? '' : poundsApprox(coalition.offers[0].projection.price_minor);
  el('pdp-terms').textContent = !upcoming ? t('per home as the group stands')
    : more === 1 ? t('per home as the group stands · {price} if {n} more home joins', {price: pounds(upcoming.price_minor), n: more})
      : t('per home as the group stands · {price} if {n} more homes join', {price: pounds(upcoming.price_minor), n: more});
  el('offer-lede').textContent = t('{supplier} sells this package for less the more homes on a street buy it together. Join the group on your street: if enough neighbours join, every home in it pays the lower price.', {supplier: data(offer.supplier.name)});
  // The group this visitor can join. In the demo there is exactly one, opened a moment ago.
  el('groups-heading').textContent = t('Groups open for this package');
  // One row per open group, in the same columns, so several listings can be compared at a glance.
  const now = coalition.offers[0].projection?.price_minor ?? null;
  const floor = now ?? tiers[0].price_minor;
  const solo = SOLO_PRICE[offer.supplier.origin] ?? null;
  const cell = (id, label, big, ...notes) => {
    const td = el(id);
    td.dataset.label = label;
    td.replaceChildren(h('b', {text: big}), ...notes.map((note) => h('small', {text: note})));
  };
  cell('g-count', t('Homes pledged'), String(count), count >= tiers[0].min_group
    ? t('over the {n} needed', {n: tiers[0].min_group})
    : t('needs {n} to go ahead', {n: tiers[0].min_group}));
  cell('g-min', t('Top price needed'), pounds(floor), now == null ? t('pledge at least this, if the group goes ahead') : t('pledge at least this to count today'));
  cell('g-next', t('Next price'), upcoming ? pounds(upcoming.price_minor) : '—',
    ...(upcoming ? [t('at {n} homes', {n: upcoming.min_group}), t('{more} more needed', {more})] : [t('lowest price reached')]));
  if (solo === null) el('g-save').replaceChildren();
  else cell('g-save', t('Saving today'), pounds(solo - floor), t('per home, vs. {price} bought alone', {price: pounds(solo)}));
  el('group-table').classList.toggle('no-solo', solo === null);
  el('price-heading').textContent = t('Price per home · offer open until {date}', {date: closes()});
  el('finish-lede').textContent = t('A real group closes when the supplier’s offer expires, on {date}. In this demo you can close it now. The relay then finds the largest group whose members all accept its size and price, and signs the result.', {date: closes()});
  el('tier-cards').replaceChildren(...(solo === null ? [] : [h('li', {class: 'is-solo'},
    h('span', {class: 'tc-price', text: pounds(solo)}),
    h('span', {class: 'tc-when', text: t('each, bought on its own')}),
    h('span', {class: 'tc-state', text: t('No group')}))]), ...tiers.map((tier) => {
    const done = count >= tier.min_group;
    const current = tiers.filter((x) => count >= x.min_group).at(-1);
    return h('li', {class: done ? (tier === current ? 'is-reached is-current' : 'is-reached') : tier === upcoming ? 'is-next' : ''},
      h('span', {class: 'tc-price', text: pounds(tier.price_minor)}),
      h('span', {class: 'tc-when', text: t('each, at {n}+ homes', {n: tier.min_group})}),
      h('span', {class: 'tc-state', text: done ? t('Reached') : tier === upcoming ? t('Needs {n} more', {n: tier.min_group - count}) : t('Not yet')}));
  }));
  ruler = createCeilingRuler(el('ceiling-ruler'), el('ceiling'), {tiers: offer.tiers, format: pounds, onChange: onCeiling});
  setPhaseText();

  // The opening needs the log itself, not just the summary's counts, so wait for it and check it.
  await refreshNeighbours();
  if (Date.parse(offer.expires_at) <= Date.now()) {
    el('message').replaceChildren(...withLink(t('This supplier offer has expired, so the street can’t take new approvals. <1>The verifier’s examples</1> still run, entirely in your browser.'),
      './verify#part-changes'));
    return;
  }
  el('message').textContent = '';
  go('offer', {focus: false});
  el('view-back').disabled = false;
  assistant.enable();
}

/** When the supplier's offer closes, as a household would read it. */
const closes = () => new Date(offer.expires_at).toLocaleDateString(locale, {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'});

function setPhaseText() {
  if (phase === 'pledge') {
    el('terms-kicker').textContent = t('Step 3 of 6 · Pledge');
    el('step').textContent = t('Tell the group your terms');
    el('instructions').textContent = t('A pledge says “count me in at up to this price, if the group is at least this big”. It’s public, and it commits you to nothing.');
    el('review').textContent = t('Review pledge');
  } else {
    el('terms-kicker').textContent = t('Step 4 of 6 · Approve');
    el('step').textContent = t('Approve the purchase');
    el('instructions').textContent = t('This is the commitment. You agree to buy at up to your price, if at least your minimum number of households also approve by {date}.', {date: closes()});
    el('review').textContent = t('Review approval');
  }
}

async function review() {
  const ceiling = el('ceiling'), minimum = el('minimum');
  if (!ceiling.reportValidity() || !minimum.reportValidity()) return;
  const maxPrice = Number(el('band').value);
  if (Math.round(ceiling.valueAsNumber * 100) < maxPrice) {
    el('message').textContent = t('The selected tier exceeds your private ceiling. Choose a lower tier or leave the group.');
    return;
  }
  const record = {type: 'accord.' + phase, version: '0.1', coalition_id: coalition.coalition_id,
    min_group: minimum.valueAsNumber};
  if (phase === 'approval') await checkJoinableOffer(offer);
  if (phase === 'pledge') Object.assign(record, {package_id: offer.package.id, band_max_minor: maxPrice});
  else Object.assign(record, {offer_id: offer.offer_id, expires_at: offer.expires_at, max_price_minor: maxPrice});
  // Signing in memory allows the visitor to inspect every outgoing byte before authorising publication.
  pending = await signRecord(record, identity);
  ceilingSet = true;
  el('review-kicker').textContent = phase === 'pledge' ? t('Step 3 of 6 · Confirm') : t('Step 4 of 6 · Confirm');
  el('review-heading').textContent = phase === 'pledge' ? t('Confirm your pledge') : t('Confirm your approval');
  el('approval-offer-reference').parentElement.hidden = phase !== 'approval';
  // A price below the highest tier means waiting for a bigger group, even if the dearer price
  // is within the budget. Say so where the choice is confirmed.
  const needs = tiersByGroup().find((tier) => tier.price_minor <= maxPrice);
  const dearer = Math.max(...offer.tiers.map((tier) => tier.price_minor)) > maxPrice;
  el('review-lede').textContent = t('Nothing has been sent. Your budget stays in this browser and only limits which prices you can pick; the price you chose, {price}, is what gets signed and published.', {price: pounds(maxPrice)}) +
    (needs && dearer ? ' ' + t('You’ll only be in the group if it reaches {n} homes, where the price is {price}. Below that you’re out, even where the price would be within your budget.', {n: Math.max(needs.min_group, minimum.valueAsNumber), price: pounds(needs.price_minor)}) : '');
  el('order-product').textContent = data(offer.package.description);
  el('order-supplier').textContent = data(offer.supplier.name);
  el('private-limit').textContent = pounds(Math.round(ceiling.valueAsNumber * 100));
  el('public-limit').textContent = t('Up to {price}, in a group of {group}+', {price: pounds(maxPrice), group: record.min_group});
  // The approval wording is the protocol's own (rule R5), filled in from the record and the offer.
  el('terms').textContent = phase === 'pledge'
    ? t('This is a pledge. It tells the street you’d join on these terms, and commits you to nothing.')
    : t('This is a commitment. You agree to buy at up to {price} if at least {n} households confirm by {date}.', {price: pounds(maxPrice), n: record.min_group, date: closes()});
  el('record').textContent = JSON.stringify(pending, null, 2);
  el('confirm').textContent = phase === 'pledge' ? t('Confirm pledge') : t('Confirm approval');
  el('message').textContent = '';
  go('review');
  // Signed and held. What it took to build is shown behind the scenes once the visitor has decided.
  tape.act = await captureAct(phase, pending);
  tape.previous = lastAct;
  // An approval is shown growing out of the pledge. These notes are checked, not asserted.
  if (phase === 'approval') tape.act.notes = {
    offer_id: pending.offer_id === offer.offer_id ? t('was {field} · the signed offer’s id ✓', {field: 'package_id'}) : t('was {field}', {field: 'package_id'}),
    max_price_minor: t('was {field}', {field: 'band_max_minor'}),
    expires_at: pending.expires_at === offer.expires_at ? t('new · the offer’s own expiry ✓') : t('new'),
  };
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
  el('message').textContent = phase === 'pledge' ? t('Sending your pledge…') : t('Sending your approval…');
  el('review-heading').textContent = phase === 'pledge' ? t('Sending your pledge') : t('Sending your approval');
  el('review-lede').textContent = phase === 'pledge' ? t('Your signed pledge is on its way to the relay.') : t('Your signed approval is on its way to the relay.');
  const act = tape.act;
  act.failed = false;
  act.attempts++;
  // Behind the scenes can be followed straight away, as far as the record in flight.
  // The rest opens when the relay answers.
  backstage(actBeats(ctx, phase), {until: 'flight'});
  let ack, duplicate;
  try {
    ({ack, duplicate} = await request(route + '/records', 'POST', {record: pending}));
    if (ack?.signer !== coalition.relay_signer || ack.coalition_id !== coalition.coalition_id ||
        ack.record_hash !== await sha256(canonicalize(pending)) || !await verifyRecord(ack))
      throw new Error(t('The relay acknowledgement could not be verified.'));
  } catch (error) {
    act.failed = true;
    el('review-heading').textContent = phase === 'pledge' ? t('Your pledge wasn’t acknowledged') : t('Your approval wasn’t acknowledged');
    el('review-lede').textContent = t('Nothing came back from the relay. Retry sends exactly the same signed bytes, so it can’t be counted twice.');
    // The way to retry is on the website.
    timeline.seek(beatAt('flight'));
    setView('site');
    throw error;
  }
  act.ack = ack;
  act.duplicate = Boolean(duplicate);
  // Keep the acknowledgement: it is this household's proof that the relay had the record.
  tape.receipts.push({kind: phase, ack, terms: {max: pending.band_max_minor ?? pending.max_price_minor, min: pending.min_group}});
  if (phase === 'approval') approvedOfferHash = await sha256(canonicalize(offer));
  const before = {count: Number(el('count').textContent), price: shownPrice};
  const summary = await request(route);
  latestSummary = summary;
  await refreshNeighbours();
  act.effect = effectOf(act, summary);
  timeline.setLimit(beats.length - 1);
  // The website moves on as soon as the relay has answered, as a real page would.
  showProjection(summary);
  const terms = t('{price} if {group}+ · acknowledgement #{seq}', {price: pounds(pending.band_max_minor ?? pending.max_price_minor), group: pending.min_group, seq: ack.seq});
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
  el('sent-heading').textContent = dropped ? t('Your pledge lowered the projected price') : t('Your pledge is counted');
  el('sent-lede').textContent = dropped
    ? t('With you, {n} households have pledged. That reaches the next tier, so the projected price fell by {saving} for every household, including your {neighbours} neighbours.',
      {n: after.count, saving: pounds(before.price - after.price), neighbours: after.count - 1})
    : after.price == null
      ? t('{n} households have now pledged. The projected price is pending. Your terms didn’t change the tier this time.', {n: after.count})
      : t('{n} households have now pledged. The projected price is {price}. Your terms didn’t change the tier this time.', {n: after.count, price: pounds(after.price)});
  const flip = el('price-flip');
  flip.hidden = !dropped;
  if (dropped) {
    flip.querySelector('.old').textContent = pounds(before.price);
    flip.querySelector('.new').textContent = pounds(after.price);
    flip.querySelector('.for').textContent = t('each, for all {n} households', {n: after.count});
  }
}

async function settle() {
  const result = await request(route + '/demo-close/' + encodeURIComponent(offer.offer_id), 'POST');
  if (result.type !== 'accord.settlement' || result.signer !== coalition.relay_signer ||
      result.offer_id !== offer.offer_id || result.coalition_id !== coalition.coalition_id || !await verifyRecord(result))
    throw new Error(t('The signed settlement could not be verified.'));
  settlement = result;
  const included = result.included.includes(identity.id);
  // On the X-ray the relay is a closed box: approvals in, one signed claim out. Nothing is checked yet.
  tape.settlement = {record: result, sigOk: true, included, approvals: tape.log.filter((tick) => tick.type === 'accord.approval').length};
  el('result').textContent = result.outcome !== 'SETTLED' ? t('No deal. No households are committed.')
    : included ? t('{n} households settled at {price} each. Your household is included.', {n: result.size, price: pounds(result.price_minor)})
      : t('{n} households settled at {price} each. Your household is outside the settled group.', {n: result.size, price: pounds(result.price_minor)});
  el('result').dataset.outcome = result.outcome === 'SETTLED' ? (included ? 'in' : 'out') : 'none';
  el('log').href = relay + route + '/log';
  const receiptParams = new URLSearchParams({coalition: coalition.coalition_id});
  if (approvedOfferHash) receiptParams.set('h', approvedOfferHash);
  const verifierPath = location.hostname === '127.0.0.1' ? './verify.html' : './verify';
  el('verify-link').href = verifierPath + '?' + receiptParams;
  setTrail('trail-settle', result.outcome === 'SETTLED' ? t('{size} at {price}', {size: result.size, price: pounds(result.price_minor)}) : t('no deal'));
  const done = result.outcome === 'SETTLED';
  el('receipt-order').replaceChildren(...[
    [t('You’re buying'), done && included ? data(offer.package.description) : done ? t('Nothing: your household isn’t in the settled group') : t('Nothing: the group didn’t settle')],
    [t('From'), data(offer.supplier.name)],
    done ? [t('Price per home'), poundsApprox(result.price_minor)] : null,
    done ? [t('Group'), t('{n} households', {n: result.size})] : null,
    [t('Signed by'), t('the relay · signature checked in this browser')],
    done && approx(result.price_minor) ? [t('Currency'), rateNote()] : null,
  ].filter(Boolean).map(([term, value]) => h('div', null, h('dt', {text: term}), h('dd', {text: value}))));
  el('message').textContent = t('Relay signature checked in this browser.');
  go('receipt');
  backstage(settleBeats(ctx));
}

let checkedLog = null;    // the published log as last verified, for the local "break it" copies
let published = null;     // the report on the published records
let reports = 0;

/** Lay a report out behind the scenes, check by check, for the reader to step through. */
function playAudit(report) {
  report.id = ++reports;
  tape.audit = report;
  backstage(verifyBeats(ctx));
}

async function verifySettlement() {
  const status = el('verification');
  setRail(5);
  status.textContent = t('Reading the published records and checking them…');
  el('breakit').hidden = true;
  el('closing').hidden = true;
  el('wi-status').textContent = '';
  let report;
  try {
    const log = await request(route + '/log');
    report = await audit({coalition, offer, log, claim: settlement, receipts: tape.receipts, signer: identity.id, format: pounds});
    checkedLog = log;
  } catch (error) {
    status.textContent = t('Could not verify this settlement. {reason}', {reason: error.message});
    return;
  }
  playAudit(report);
  if (!report.ok) {
    status.textContent = t('Could not verify this settlement. {reason}', {reason: report.message});
    return;
  }
  published = report;
  el('verify').textContent = t('Check it again');
  status.textContent = report.computed.outcome === 'SETTLED'
    ? t('Verified from the published records. The same {n} households qualify at {price} each.', {n: report.computed.size, price: pounds(report.computed.price_minor)})
    : t('Verified from the published records. No group qualifies.');
  setRail(5, true);
  el('wi-dropped').hidden = report.receipt.status !== 'ok';
  const leaving = walkawayCount(checkedLog.entries.filter((e) => e.record.type === 'accord.approval' && e.record.offer_id === offer.offer_id));
  el('wi-walkaway').textContent = t('What if {n} neighbours walked away?', {n: leaving});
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
  if (kind === 'hide') hypothetical = {title: t('Suppose a copy of the log hides one neighbour’s approval.'), note: t('one neighbour’s approval hidden')};
  if (kind === 'absent') {
    claim = null;
    hypothetical = {title: t('Suppose one neighbour had never approved.'), note: t('one neighbour never approved')};
  }
  if (kind === 'walkaway') {
    // Just enough neighbours leave that the group falls below the supplier's minimum.
    removed = approvals.filter((e) => e.record.signer !== identity.id).slice(0, walkawayCount(approvals));
    claim = null;
    hypothetical = {title: t('Suppose some neighbours had walked away before the group closed.'), note: t('{n} neighbours’ approvals taken out', {n: removed.length})};
  }
  if (kind === 'dropped') {
    removed = mine;
    // What an honest-looking relay would then have published. Unsigned: only the relay can sign it.
    claim = await verifyAndSettle(offer, settlementEntries(without(checkedLog, removed).entries, offer, coalition.coalition_id),
      {coalitionId: coalition.coalition_id});
    claimSigned = false;
    hypothetical = {title: t('Suppose the relay had dropped your approval before settling.'), note: t('your approval left out; the claim is unsigned, since only the relay could sign it')};
  }
  const report = await audit({coalition, offer, log: without(checkedLog, removed), claim, claimSigned, removed, hypothetical,
    receipts: tape.receipts, signer: identity.id, format: pounds});
  playAudit(report);
  const status = el('wi-status');
  if (kind === 'walkaway') {
    const r = report.computed;
    const left = approvals.length - removed.length;
    status.textContent = r.outcome !== 'SETTLED'
      ? t('With {n} neighbours gone, {left} households approved, below the supplier’s minimum of {minimum}: no deal, and nobody is committed, you included.', {n: removed.length, left, minimum: offer.min_group})
      : t('Even with {n} neighbours gone, the rule gives {size} households at {price}.', {n: removed.length, size: r.size, price: pounds(r.price_minor)});
  } else if (kind === 'absent') {
    const r = report.computed;
    const own = mine.at(-1)?.record;
    const inside = r.included?.includes(identity.id);
    const group = {n: r.size, price: r.outcome === 'SETTLED' ? pounds(r.price_minor) : ''};
    status.textContent = r.outcome !== 'SETTLED' ? t('With one neighbour missing, the rule gives no deal.')
      : inside ? t('With one neighbour missing, the rule gives {n} households at {price}, with your household in it.', group)
        : !own ? t('With one neighbour missing, the rule gives {n} households at {price}, without your household: you never approved.', group)
          : own.max_price_minor < r.price_minor
            ? t('With one neighbour missing, the rule gives {n} households at {price}, without your household: the price at that size is above the {approved} you approved.', {...group, approved: pounds(own.max_price_minor)})
            : t('With one neighbour missing, the rule gives {n} households at {price}, without your household: you asked for a group of at least {asked}.', {...group, asked: own.min_group});
  } else {
    status.textContent = report.ok ? t('Every check still passes on this copy.')
      : t('Caught at check {check} of 5. {reason}', {check: report.failed, reason: report.message});
  }
}

/** How many neighbours must leave for the approvals left to fall below the offer's smallest group. */
const walkawayCount = (approvals) => Math.max(1, Math.min(approvals.filter((e) => e.record.signer !== identity.id).length,
  approvals.length - offer.min_group + 1));

async function restorePublished() {
  if (!published) return;
  playAudit(published);
  el('wi-status').textContent = t('Back to the published records: every check passes.');
}

/** Who ended up knowing what, from what this session actually held and sent. */
function showClosing(report) {
  const mine = [...tape.receipts].reverse().find((r) => r.kind === 'approval') || tape.receipts.at(-1);
  const terms = lastAct ? t('up to {price} if {group}+', {price: pounds(lastAct.record.max_price_minor ?? lastAct.record.band_max_minor), group: lastAct.record.min_group}) : t('none sent');
  const rows = [
    [t('Your exact ceiling'), Number.isFinite(ceilingMinor()) ? pounds(ceilingMinor()) : '—', [true, false, false, false, false]],
    [t('Your signing key'), t('the private half'), [true, false, false, false, false]],
    [t('Your signed terms'), mine ? t('{terms} · #{seq} in the log', {terms, seq: mine.ack.seq}) : terms, [true, true, true, true, true]],
    [t('The settlement'), report.computed.outcome === 'SETTLED'
      ? t('{n} households at {price} · recomputed here', {n: report.computed.size, price: pounds(report.computed.price_minor)})
      : t('no deal · recomputed here'), [true, true, true, true, true]],
  ];
  el('who-rows').replaceChildren(...rows.map(([what, value, who]) => h('tr', null,
    h('th', {scope: 'row'}, what, h('small', {text: value})),
    ...who.map((yes) => h('td', {class: yes ? 'is-yes' : 'is-no'}, yes ? '✓' : '—', h('span', {class: 'sr-only', text: yes ? ' ' + t('knows it') : ' ' + t('never sees it')}))))));
  el('closing').hidden = false;
}

// ---- Wiring -----------------------------------------------------------------------------

el('tour-start').onclick = () => go('ceiling');
el('ceiling-example').onclick = () => {
  // An example a little above the dearest tier, so every tier is within it.
  el('ceiling').value = String((Math.max(...offer.tiers.map((tier) => tier.price_minor)) + 30000) / 100);
  ruler.update();
  updateGuide();
};
el('ceiling-next').onclick = () => {
  if (!el('ceiling').checkValidity()) {
    // Nothing is assumed: the visitor sets the figure, or takes the example on purpose.
    el('ceiling-says').textContent = t('Set a budget first: type a figure, drag the ruler, or use the example.');
    el('ceiling').focus({preventScroll: true});
    return;
  }
  ceilingSet = true;
  setTrail('trail-ceiling', pounds(ruler.value()));
  // Start from the terms a household would sensibly pick: the highest price the budget covers,
  // in any group the supplier serves. Everyone pays the price the group reaches, so accepting
  // a higher one never costs more; it only lets the deal go ahead with fewer homes.
  if (phase === 'pledge') {
    const covered = offer.tiers.filter((tier) => tier.price_minor <= ceilingMinor()).map((tier) => tier.price_minor);
    if (covered.length) el('band').value = String(Math.max(...covered));
    el('minimum').value = String(offer.min_group);
  }
  go('terms');
  updateWhatif();
  // Where that budget stays, and what the page has actually sent.
  backstage(sceneBeats(ctx, 'ceiling'));
};
el('ceiling-change').onclick = () => go('ceiling');
el('ceiling-back').onclick = () => go('offer');
// Cancelling before anything is signed just steps back out: to the product page, or to the pledge already made.
el('terms-cancel').onclick = () => {
  go(phase === 'pledge' ? 'offer' : 'sent');
  el('message').textContent = t('Cancelled. Nothing was sent.');
};
el('invite-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(el('invite-url').value);
    el('invite-copy').textContent = t('Copied');
  } catch {
    el('invite-url').select();
    el('invite-copy').textContent = t('Select and copy the link');
  }
};
el('approve-next').onclick = () => { go('terms'); updateWhatif(); };
el('review').onclick = () => run(review);
for (const id of ['band', 'minimum']) el(id).addEventListener('input', updateWhatif);
el('confirm').onclick = () => run(submit);
el('retry').onclick = () => run(retry);
el('close').onclick = () => run(settle);
el('verify').onclick = () => run(verifySettlement);
for (const kind of ['hide', 'dropped', 'absent', 'walkaway']) el('wi-' + kind).onclick = () => run(() => whatIf(kind));
el('wi-restore').onclick = () => run(restorePublished);
el('cancel').onclick = () => {
  pending = null;
  el('record').textContent = '';
  go('terms');
  el('message').textContent = t('Cancelled. Nothing was sent.');
  el('review').focus({preventScroll: true});
};
el('skip').onclick = () => {
  setTrail('trail-approval', t('skipped'));
  el('message').textContent = t('You have not approved the offer. Your pledge alone commits you to nothing.');
  go('finish');
};

el('view-site').onclick = () => setView('site');
el('view-back').onclick = () => beats.length ? setView('back') : backstage(sceneBeats(ctx, 'offer'));
el('guide-next').onclick = guideNext;
el('guide-back').onclick = () => timeline.prev();
el('guide-skip').onclick = () => timeline.finish();

// Presenter control: → moves on (it never sends a record), ← steps back behind the scenes.
document.addEventListener('keydown', (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.target.closest?.('input, select, textarea, [contenteditable]')) return;
  if (event.key === 'ArrowRight' && (view === 'back' || !el('guide-next').disabled)) {
    event.preventDefault();
    guideNext();
  } else if (event.key === 'ArrowLeft' && view === 'back') {
    event.preventDefault();
    timeline.prev();
  }
});

// The address bar of the pictured website. On a developer's machine it still shows the public
// address, so local runs and screenshots read like the real site.
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
el('site-url').textContent = (LOOPBACK_HOST.test(location.host) ? 'accord-household.pages.dev' : location.host) + location.pathname.replace(/\.html$/, '');
setView('site');
run(openStreet);
