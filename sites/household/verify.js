// Accord settlement verifier. Everything here runs in the visitor's browser with the same
// accord-core the relay uses. The relay is only a source of published records: every
// signature, acknowledgement and the settlement itself are re-checked locally.

import {
  canonicalize, generateIdentity, isPriced, offerHash, settleRounds, settleTrace, sha256, signRecord,
  settlementEntries, validateOffer, validateRecord, verifyAndSettle, verifyRecord, withdrawnSigners,
} from './vendor/accord-core/index.js';
import {countingApprovals, scanModel} from './viz/model.js';
import {createScan} from './viz/scan.js';
import {createEvidence} from './viz/evidence.js';
import {createLab} from './viz/lab.js';
import {createPartNav} from './viz/partnav.js';
import {trustedSuppliers} from './trusted-offer.js';
import {data, pounds, t} from './l10n.js';

const relay = 'https://accord-relay.accord-relay.workers.dev/v0';
const ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const el = id => document.getElementById(id);
const money = {format: (major) => pounds(Math.round(major * 100))};
// Deals priced per home are worded in households; anything else (a CrowdCheckout basket such
// as the venue's) in people. Offers with no package (the what-if lab) are the solar street's.
const HOME_PACKAGES = new Set(['solar-4kw-battery-5kwh', 'fttp-900']);
const perPerson = (offer) => Boolean(offer?.package?.id) && !HOME_PACKAGES.has(offer.package.id);
const roleName = (offer, id) => data(offer.roles?.find((role) => role.id === id)?.name ?? id);

let published = null;   // records exactly as the relay published them
let working = null;     // the copy being checked (possibly tampered with, locally)
let busy = false;
// One scan per report, kept across renders so changes animate from the previous state.
// The caption above each chart already says how many accept, so the verifier's charts carry no tally bar.
const scans = {report: createScan({idPrefix: 'scan-report', tally: false}), 'sc-report': createScan({idPrefix: 'scan-sc', tally: false}),
  'bb-report': createScan({idPrefix: 'scan-bb', tally: false})};
const evidence = createEvidence();
let mode = 'published';  // which tamper, if any, the working copy carries

// ---- Relay -----------------------------------------------------------------------

async function request(path, method = 'GET') {
  const response = await fetch(relay + path, {
    method, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error === 'rate_limited'
    ? t('The demo relay is busy. Please try again in a few minutes.')
    : (body.error || t('Relay returned HTTP {status}', {status: response.status})));
  return body;
}

async function run(task, status) {
  if (busy) return;
  busy = true;
  for (const button of document.querySelectorAll('button')) button.disabled = true;
  try {
    await task();
  } catch (error) {
    el(status).textContent = t('Could not complete this step. {reason}', {reason: error.message});
  } finally {
    busy = false;
    for (const button of document.querySelectorAll('button')) button.disabled = false;
  }
}

// ---- Audit (pure apart from signature checks) --------------------------------------

/**
 * Re-check a settlement from its published records.
 *
 * :param input: { offer, entries: [{ record, received_at, seq?, ack? }], settlement?,
 *   relaySigner?, coalitionId?, supplierSigner?, unit? }. Entries are the offer's
 *   approvals and withdrawals (settlementEntries).
 * :return: { checks: [{ ok, text }], search: rows, computed, verdict: { ok, text } }.
 */
async function audit({offer, entries, settlement, relaySigner, coalitionId, supplierSigner: expectedSupplier, unit = ''}) {
  // `unit`, when given, puts a formatted price into its per-period wording ("£28/month").
  const price = minor => minor == null ? '—' : unit ? unit(money.format(minor / 100)) : money.format(minor / 100);
  const people = perPerson(offer);
  const checks = [];
  const add = (ok, text) => checks.push({ok, text});

  // 1. The supplier's offer.
  const offerSigned = await verifyRecord(offer);
  const offerKey = !expectedSupplier || offer.signer === expectedSupplier;
  add(offerSigned && offerKey, offerSigned && offerKey
    ? (expectedSupplier ? t('Supplier offer signature valid (the key {supplier} publishes)', {supplier: data(offer.supplier.name)}) : t('Supplier offer signature valid'))
    : !offerSigned ? t('Supplier offer signature does not verify') : t('Supplier offer is signed by an unexpected key'));
  const rule = validateOffer(offer);
  if (isPriced(offer)) {
    const tiers = [...offer.tiers].sort((a, b) => a.min_group - b.min_group);
    const tierList = tiers.map(tier => t('{price} at {size}+', {price: price(tier.price_minor), size: tier.min_group})).join(', ');
    add(rule.ok, rule.ok ? t('Price tiers never rise as the group grows: {tiers}', {tiers: tierList}) : t('Invalid tiers: {tiers}', {tiers: tierList}));
  } else {
    const needs = [t('{n} people', {n: offer.min_group}),
      ...(offer.needs || []).map(need => t('{role}: at least {n}', {role: roleName(offer, need.role), n: need.min}))].join(', ');
    add(rule.ok, rule.ok ? t('The organiser’s conditions are well formed: {needs}', {needs}) : t('The organiser’s conditions are invalid: {needs}', {needs}));
  }

  // 2. The approvals.
  const approvalEntries = entries.filter(e => e.record.type === 'accord.approval');
  const signers = new Set(approvalEntries.map(e => e.record.signer));
  const simulated = entries.filter(e => e.record.simulated === true).length;
  const replaced = approvalEntries.length - signers.size;
  // A later approval from the same key replaces its earlier one (protocol rule R1), so a
  // repeated key is a change of mind, not a double vote: it counts once.
  // One approval has one key, so three wordings cover every count; the notes in brackets
  // are whole remarks that follow the sentence.
  const inLog = approvalEntries.length === 1 ? t('{n} approval in the log from 1 signing key', {n: approvalEntries.length})
    : signers.size === 1 ? t('{n} approvals in the log from 1 signing key', {n: approvalEntries.length})
    : t('{n} approvals in the log from {keys} different signing keys', {n: approvalEntries.length, keys: signers.size});
  const replacedNote = !replaced ? ''
    : people ? (replaced === 1 ? t('({n} person changed their approval; only the latest counts)', {n: replaced})
      : t('({n} people changed their approval; only the latest counts)', {n: replaced}))
    : replaced === 1 ? t('({n} household changed its approval; only the latest counts)', {n: replaced})
    : t('({n} households changed their approval; only the latest counts)', {n: replaced});
  const simulatedNote = simulated ? t('({n} marked simulated inside the signed record)', {n: simulated}) : '';
  add(true, [inLog, replacedNote, simulatedNote].filter(Boolean).join(' '));
  const {approvals, rejected} = await countingApprovals(offer, entries);
  // Only validly signed withdrawals take anyone out (R2a).
  const withdrawals = [];
  for (const e of entries) if (e.record.type === 'accord.withdrawal' && await verifyRecord(e.record)) withdrawals.push(e);
  const left = withdrawnSigners(offer, withdrawals, {coalitionId}).size;
  if (left) add(true, people
    ? (left === 1 ? t('{n} person signed a withdrawal before the offer closed, so their approval does not count', {n: left})
      : t('{n} people signed withdrawals before the offer closed, so their approvals do not count', {n: left}))
    : left === 1 ? t('{n} household signed a withdrawal before the offer closed, so its approval does not count', {n: left})
    : t('{n} households signed withdrawals before the offer closed, so their approvals do not count', {n: left}));
  const badSignatures = rejected.filter(r => r.reason === 'bad_signature').length;
  add(badSignatures === 0, badSignatures === 0
    ? (approvalEntries.length === 1 ? t('All {n} approval signature valid', {n: approvalEntries.length}) : t('All {n} approval signatures valid', {n: approvalEntries.length}))
    : badSignatures === 1 ? t('{n} approval has an invalid signature, so it cannot count', {n: badSignatures})
    : t('{n} approvals have an invalid signature, so they cannot count', {n: badSignatures}));
  const unschematic = [offer, ...entries.map(e => e.record)].filter(r => !validateRecord(r).ok).length;
  add(unschematic === 0, unschematic === 0
    ? t('No record carries extra, hidden fields: each matches its fixed format')
    : unschematic === 1 ? t('{n} record does not match the schema', {n: unschematic}) : t('{n} records do not match the schema', {n: unschematic}));
  const late = approvalEntries.filter(e => !(Date.parse(e.received_at) <= Date.parse(offer.expires_at))).length;
  add(late === 0, late === 0 ? t('Every approval arrived before the offer expired')
    : late === 1 ? t('{n} approval arrived late and cannot count', {n: late}) : t('{n} approvals arrived late and cannot count', {n: late}));

  // 3. The relay's acknowledgements and signed settlement.
  if (relaySigner) {
    let ackProblems = 0, previous = 0;
    for (const {ack, record, received_at, seq} of entries) {
      const ok = Number.isSafeInteger(seq) && seq > previous && ack?.type === 'accord.ack' &&
        ack.signer === relaySigner && ack.coalition_id === coalitionId && ack.seq === seq && ack.received_at === received_at &&
        ack.record_hash === await sha256(canonicalize(record)) && await verifyRecord(ack);
      if (!ok) ackProblems++;
      previous = Number.isSafeInteger(seq) ? seq : previous;
    }
    add(ackProblems === 0, ackProblems === 0
      ? t('Each approval matches the relay’s signed acknowledgement (content hash, order and arrival time)')
      : ackProblems === 1 ? t('{n} approval does not match the relay’s signed acknowledgement', {n: ackProblems})
      : t('{n} approvals do not match the relay’s signed acknowledgement', {n: ackProblems}));
  }
  if (settlement) {
    const ok = settlement.signer === relaySigner && settlement.coalition_id === coalitionId && await verifyRecord(settlement);
    add(ok, ok ? t('Settlement signature valid (the relay’s key)') : t('Settlement signature does not verify'));
  }

  // 4. Recompute: the same function the relay ran, then show its search step by step.
  const computed = await verifyAndSettle(offer, entries.map(({record, received_at}) => ({record, received_at})), {coalitionId});
  const charted = isPriced(offer) && !offer.roles;
  const trace = charted ? settleTrace(offer, approvals) : settleRounds(offer, approvals);
  const search = charted && trace.steps.map(step => ({size: step.size, price: price(step.price_minor),
    acceptPrice: step.accept_price.length, acceptSize: step.accept_size.length, both: step.qualifying.length, ok: step.settles}));
  const outcome = computed.outcome === 'SETTLED' && !isPriced(offer) ? t('SETTLED · {n} people', {n: computed.size})
    : computed.outcome === 'SETTLED' && people
    ? (computed.size === 1 ? t('SETTLED · {n} person · {price}', {n: computed.size, price: price(computed.price_minor)})
      : t('SETTLED · {n} people · {price}', {n: computed.size, price: price(computed.price_minor)}))
    : computed.outcome === 'SETTLED'
    ? (computed.size === 1 ? t('SETTLED · {n} household · {price}', {n: computed.size, price: price(computed.price_minor)})
      : t('SETTLED · {n} households · {price}', {n: computed.size, price: price(computed.price_minor)}))
    : computed.outcome === 'NO_DEAL' ? t('NO DEAL · nobody is committed') : computed.outcome;
  // The same result in a sentence, for the verdict line (the stamp form above reads as a label).
  const plain = computed.outcome !== 'SETTLED' ? outcome
    : !isPriced(offer) ? t('a group of {n} people', {n: computed.size})
    : people ? t('{n} people at {price}', {n: computed.size, price: price(computed.price_minor)})
    : t('{n} households at {price}', {n: computed.size, price: price(computed.price_minor)});

  let verdict;
  if (settlement) {
    const same = computed.outcome === settlement.outcome && computed.size === settlement.size &&
      computed.price_minor === settlement.price_minor && computed.inputs_hash === settlement.inputs_hash &&
      canonicalize(computed.included) === canonicalize(settlement.included);
    add(same, same ? t('Recomputed result matches the published settlement, including the hash of its inputs')
      : t('Recomputed result differs from the published settlement'));
    const claimed = settlement.outcome !== 'SETTLED' ? t('no deal')
      : !isPriced(offer) ? t('a group of {n} people', {n: settlement.size})
      : people ? t('{n} people at {price}', {n: settlement.size, price: price(settlement.price_minor)})
      : t('{n} households at {price}', {n: settlement.size, price: price(settlement.price_minor)});
    verdict = checks.every(c => c.ok)
      ? {ok: true, text: t('Verified. Recomputed {result}, which matches the published settlement.', {result: plain})}
      // A copy edited on purpose here is a cheat caught, not a fault: say so.
      : {ok: false, text: mode === 'settlement'
        ? t('Tampering caught. The edited result claims “{claim}”, but the signed records give {result}.', {claim: claimed, result: plain})
        : mode !== 'published'
        ? t('Tampering caught. The relay signed “{claim}”, but the edited records give {result}.', {claim: claimed, result: plain})
        : t('Verification failed. The relay published “{claim}”; the records as checked give {result}.', {claim: claimed, result: plain})};
  } else {
    // No published settlement to compare with: show the outcome neutrally (a "no deal" is a
    // correct result, not a success or a failure), unless a check failed.
    // A valid set of records can still give no deal; say that it is the rule, not a fault.
    verdict = {ok: checks.every(c => c.ok) ? null : false, text: checks.every(c => c.ok) && computed.outcome === 'NO_DEAL'
      ? t('Every record checks out, and the rule finds no group that all its members accept: no deal, and nobody is committed.')
      : t('Settled in this browser: {result}.', {result: plain})};
  }
  // The picture must never contradict the checked result.
  const agrees = trace.result.outcome === computed.outcome && trace.result.size === computed.size &&
    trace.result.price_minor === computed.price_minor;
  return {checks, search, computed, verdict, plain, outcome, offer, charted, trace: agrees ? trace : null, approvals, rejected, format: price};
}

// ---- Rendering -------------------------------------------------------------------

/**
 * The search for an offer with roles or no prices, round by round: who was in, and whose
 * conditions the group didn't meet. There is no price to chart, so the table is the picture.
 */
function roundsTable({offer, trace}) {
  const roles = offer.roles || [];
  const why = (reason) => reason === 'size' ? t('wanted a bigger group') : reason === 'price' ? t('price too high')
    : t('wanted more as {role}', {role: roleName(offer, reason)});
  const table = document.createElement('table');
  table.className = 'rounds';
  const addRow = (cells, parent, tag) => {
    const tr = parent.insertRow();
    for (const value of cells) {
      const cell = document.createElement(tag);
      if (tag === 'th') cell.scope = 'col';
      cell.textContent = value;
      tr.append(cell);
    }
    return tr;
  };
  addRow([t('Round'), t('People'), ...roles.map((role) => data(role.name)), t('Dropped')], table.createTHead(), 'th');
  const body = table.createTBody();
  trace.rounds.forEach((round, i) => {
    const counts = new Map();
    for (const {reasons} of round.dropped) for (const reason of reasons) counts.set(reason, (counts.get(reason) || 0) + 1);
    addRow([i + 1, round.size, ...roles.map(({id}) => round.roles?.[id] ?? 0), round.dropped.length
      ? `${round.dropped.length} (${[...counts].map(([reason, n]) => `${why(reason)}: ${n}`).join(', ')})` : t('Nobody')], body, 'td');
  });
  const end = document.createElement('p');
  end.className = 'rounds-end';
  end.textContent = !trace.missing.length ? t('Everyone left is happy with the group, and it meets the organiser’s minimums: it goes ahead.')
    : t('The group fell short of the organiser’s minimums, so it doesn’t go ahead.') + ' ' + trace.missing.map(({reason, have, need}) =>
      reason === 'size' ? t('People: {have} of {need}.', {have, need}) : t('{role}: {have} of {need}.', {role: roleName(offer, reason), have, need})).join(' ');
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';
  wrap.append(table);
  return [wrap, end];
}

function render(target, report, extras = {}) {
  const root = el(target);
  root.replaceChildren();
  const verdict = document.createElement('p');
  verdict.className = 'verdict ' + (report.verdict.ok === true ? 'pass' : report.verdict.ok === false ? 'fail' : 'info');
  verdict.textContent = report.verdict.text;
  const list = document.createElement('ol');
  list.className = 'checks';
  for (const check of report.checks) {
    const item = document.createElement('li');
    item.className = check.ok ? 'pass' : 'fail';
    const mark = document.createElement('span');
    mark.className = 'mark';
    mark.textContent = check.ok ? '✓' : '✗';
    mark.setAttribute('aria-hidden', 'true');
    const hidden = document.createElement('span');
    hidden.className = 'sr-only';
    hidden.textContent = (check.ok ? t('Pass:') : t('Fail:')) + ' ';
    item.append(mark, hidden, check.text);
    list.append(item);
  }
  const heading = document.createElement('h3');
  heading.textContent = t('How the group was found');
  const explain = document.createElement('p');
  explain.className = 'explain';
  // When every check passes, the list folds under one line; a failure keeps it open.
  let checks = list;
  if (report.checks.every(c => c.ok)) {
    checks = document.createElement('details');
    checks.className = 'checks-fold';
    const summary = document.createElement('summary');
    summary.textContent = t('Show the {n} checks', {n: report.checks.length});
    checks.append(summary, list);
  }
  if (extras.evidence) evidence.update(extras.evidence);
  const chain = extras.evidence ? [evidence.el] : [];
  // The main report puts its verdict above the tamper buttons, and the workings below them.
  const top = document.getElementById(target + '-head');
  if (top) top.replaceChildren(verdict, checks);
  const shown = top ? [] : [verdict, checks];
  if (!report.charted) {
    explain.textContent = t('The rule starts with everyone who said yes. It drops anyone whose conditions the group doesn’t meet, then looks again, until nobody is dropped. If the group that’s left meets the organiser’s minimums, it goes ahead.');
    root.append(...shown, ...chain, heading, explain, ...(report.trace ? roundsTable(report) : []));
    return;
  }
  explain.textContent = t('Each dot is a household: up is the most it will pay, right is the smallest group it needs. A household accepts any tier below and to the right of its dot. Starting from everyone, the rule tries each group size downwards and settles at the first size where enough households accept that size and its price.');
  const table = document.createElement('table');
  // Built as elements, not markup, so a translation can only ever be text.
  const head = table.createTHead().insertRow();
  for (const title of [t('Group size'), t('Tier price'), t('Accept the price'), t('Accept the size'), t('Accept both'), t('Result')]) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = title;
    head.append(th);
  }
  const body = document.createElement('tbody');
  for (const row of report.search) {
    const tr = document.createElement('tr');
    for (const value of [row.size, row.price, row.acceptPrice, row.acceptSize, row.both, row.ok ? t('Settles') : t('Too few')]) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.append(td);
    }
    if (row.ok) tr.className = 'settles';
    body.append(tr);
  }
  if (!report.search.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.textContent = t('Fewer approvals than the offer’s minimum group, so no size can settle.');
    tr.append(td);
    body.append(tr);
  }
  table.append(body);
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';
  wrap.append(table);
  const details = document.createElement('details');
  details.className = 'scan-table';
  const summary = document.createElement('summary');
  summary.textContent = t('The same search as a table');
  details.append(summary, wrap);
  const scan = scans[target];
  root.append(...shown, ...chain, heading, explain, ...(report.trace ? [scan.el] : []), details);
  if (report.trace) {
    scan.update(scanModel({offer: report.offer, approvals: report.approvals, rejected: report.rejected,
      missing: extras.missing || [], claimed: extras.claimed || null, trace: report.trace, format: report.format}));
  }
}

// ---- Published street ------------------------------------------------------------

async function load(id) {
  const route = '/coalitions/' + encodeURIComponent(id);
  const [summary, log] = await Promise.all([request(route), request(route + '/log')]);
  const view = summary.offers?.[0];
  if (!view) throw new Error(t('This coalition has no offer.'));
  const offer = view.offer;
  const settlement = log.settlements.find(s => s.offer_id === offer.offer_id) || null;
  const entries = settlementEntries(log.entries, offer, id);
  published = {id, coalitionId: id, summary, offer, settlement, entries, relaySigner: summary.relay_signer, logUrl: relay + route + '/log'};
  el('source').hidden = false;
  el('coalition').textContent = id;
  el('raw-log').href = published.logUrl;
  el('relay-key').textContent = published.relaySigner;
  // The offer hash (protocol rule R10), computed in this browser from the published signed
  // offer. A receipt link can carry the hash the household approved (?h=); compare in full.
  const hash = await offerHash(offer);
  el('offer-ref').textContent = offer.offer_id;
  el('offer-hash').textContent = hash;
  const approved = new URLSearchParams(location.search).get('h');
  const match = el('offer-match');
  match.hidden = approved === null;
  if (approved !== null) {
    match.dataset.match = String(approved === hash);
    match.textContent = perPerson(offer)
      ? (approved === hash ? t('✓ This is the same signed offer you approved.') : t('✗ This is not the offer you approved: the hashes differ.'))
      : approved === hash ? t('✓ This is the same signed offer your household approved.')
      : t('✗ This is not the offer your household approved: the hashes differ.');
  }
  if (!settlement) {
    el('pending').hidden = false;
    el('pending-text').textContent = summary.demo
      ? t('This demo street has not settled yet. Close its approval window to settle it now.')
      : t('This coalition settles automatically when its offer expires at {time}.', {time: offer.expires_at});
    el('close').hidden = !summary.demo;
    el('report-section').hidden = true;
    el('tamper-section').hidden = true;
    el('detail-section').hidden = true;
    el('status').textContent = '';
    return;
  }
  el('pending').hidden = true;
  restore();
}

async function check() {
  el('status').textContent = t('Checking every signature and recomputing in this browser…');
  const supplierSigner = trustedSuppliers.find(s => s.origin === working.offer.supplier.origin)?.signer;
  const report = await audit({...working, supplierSigner: supplierSigner ?? 'untrusted'});
  const kept = new Set(working.entries.map(e => e.record.signer));
  render('report', report, {
    missing: published.entries.filter(e => !kept.has(e.record.signer)).map(e => e.record),
    claimed: working.settlement,
    evidence: await evidenceFor(report),
  });
  // The hero's card shows the live result, so the payoff is visible before any scrolling.
  const flow = document.querySelector('.verify-card');
  if (flow) flow.dataset.state = report.verdict.ok === true ? 'pass' : report.verdict.ok === false ? 'fail' : 'info';
  el('flow-result').hidden = false;
  // On a pass the hero says it briefly; the full verdict sits in Part 1, a screen below.
  el('flow-result').textContent = report.verdict.ok === true
    ? t('All {n} checks pass: {result}, as the relay published.', {n: report.checks.length, result: report.plain}) : report.verdict.text;
  el('report-section').hidden = false;
  el('tamper-section').hidden = false;
  el('detail-section').hidden = false;
  el('status').textContent = '';
  return report;
}

/** The evidence chain inputs: one approval (the one a tamper would edit) against its ack, and the recomputed result against the signed one. */
async function evidenceFor(report) {
  const index = focus();
  const entry = working.entries.filter(isApproval)[index];
  if (!working.settlement || !entry) return null;
  return {
    mode, entry, index,
    recordHash: await sha256(canonicalize(entry.record)),
    recordSigOk: await verifyRecord(entry.record),
    ackSigOk: Boolean(entry.ack) && entry.ack.signer === working.relaySigner && await verifyRecord(entry.ack),
    before: mode === 'price' ? terms(published.entries.filter(isApproval)[index].record) : null, terms: terms(entry.record), priced: isPriced(working.offer),
    settlement: working.settlement,
    settlementSigOk: working.settlement.signer === working.relaySigner && await verifyRecord(working.settlement),
    computed: report.computed, approvals: report.approvals.length, format: report.format, people: perPerson(working.offer),
  };
}

function restore() {
  mode = 'published';
  working = structuredClone({offer: published.offer, entries: published.entries, coalitionId: published.coalitionId,
    settlement: published.settlement, relaySigner: published.relaySigner});
  el('tamper-note').textContent = t('Records: unedited, exactly as the relay published them.');
  el('restore').hidden = true;
  return check();
}

const isApproval = e => e.record.type === 'accord.approval';
/** What an approval says besides its group size: the most its signer pays, or their role. */
const terms = (record) => record.role !== undefined ? roleName(working.offer, record.role) : record.max_price_minor === undefined ? '—' : money.format(record.max_price_minor / 100);
/**
 * Which approval to edit and to show in the evidence chain: the first, except where the group
 * needs a role. Then it is one whose role decides the result: a member of that role if the
 * group goes ahead, anyone else if it doesn't.
 */
function focus() {
  const needed = published.offer.needs?.[0]?.role;
  if (!needed) return 0;
  const settled = published.settlement?.outcome === 'SETTLED';
  return Math.max(0, published.entries.filter(isApproval).findIndex(({record}) => (record.role === needed) === settled));
}
const TAMPER = {
  price() {
    const target = working.entries.filter(isApproval)[focus()];
    if (!target) throw new Error(t('There is no approval to change.'));
    if (!isPriced(working.offer)) {
      const before = terms(target.record), needed = working.offer.needs?.[0]?.role;
      if (!needed) {
        target.record.min_group += 1000;
        return t('Edited a signed approval so it asks for a much bigger group, in this browser only. Its signature no longer matches, so the approval is thrown out.');
      }
      target.record.role = target.record.role === needed ? working.offer.roles.find(({id}) => id !== needed)?.id ?? needed : needed;
      return t('Edited a signed approval’s role from {before} to {after}, in this browser only. Its signature no longer matches, so the approval is thrown out.',
        {before, after: terms(target.record)});
    }
    const lowest = Math.min(...working.offer.tiers.map(tier => tier.price_minor));
    const before = target.record.max_price_minor;
    target.record.max_price_minor = Math.max(1, lowest - 10000);
    return t('Edited a neighbour’s signed approval from {before} to {after}, in this browser only. Its signature no longer matches, so the approval is thrown out.',
      {before: money.format(before / 100), after: money.format(target.record.max_price_minor / 100)});
  },
  omit() {
    const last = working.entries.findLastIndex(isApproval);
    if (last < 0) throw new Error(t('There is no approval to remove.'));
    working.entries.splice(last, 1);
    return t('Removed the last approval, as a relay hiding one would. Every remaining signature still verifies, but the result no longer matches. If a relay dropped an approval before settling, the result would be consistent, and only the omitted household’s signed acknowledgement would prove it.');
  },
  settlement() {
    if (!working.settlement) throw new Error(t('There is no settlement to change.'));
    if (!isPriced(working.offer)) {
      const size = Math.max(working.offer.min_group, (working.settlement.size || 0) + 1);
      Object.assign(working.settlement, {outcome: 'SETTLED', size});
      return t('Changed the published result to claim the group goes ahead with {n} people, in this browser only. The relay’s signature no longer verifies, and the approvals don’t support it.', {n: size});
    }
    const top = [...working.offer.tiers].sort((a, b) => b.min_group - a.min_group)[0];
    // Always more than the real result: a street already at the best tier gains a household.
    const size = Math.max(top.min_group, working.settlement.size + 1);
    working.settlement.outcome = 'SETTLED';
    working.settlement.size = size;
    working.settlement.price_minor = top.price_minor;
    const claim = {n: size, price: money.format(top.price_minor / 100)};
    return perPerson(working.offer)
      ? t('Changed the published settlement to claim {n} people at {price}, in this browser only. The relay’s signature no longer verifies, and the approvals don’t support it.', claim)
      : t('Changed the published settlement to claim {n} households at {price}, in this browser only. The relay’s signature no longer verifies, and the approvals don’t support it.', claim);
  },
};

async function tamper(kind) {
  working = structuredClone({offer: published.offer, entries: published.entries, coalitionId: published.coalitionId,
    settlement: published.settlement, relaySigner: published.relaySigner});
  mode = kind;
  el('restore').hidden = false;
  el('tamper-note').textContent = TAMPER[kind]();
  const report = await check();
  // Why a changed approval shrinks the group, not just that it does.
  const before = published.settlement, after = report?.computed;
  if (kind === 'price' && before?.outcome === 'SETTLED' && after?.outcome === 'SETTLED' && after.size < before.size) {
    const values = {before: before.size, after: after.size, price: money.format(after.price_minor / 100)};
    el('tamper-note').textContent += ' ' + (perPerson(working.offer)
      ? t('Without it the rule gives {after} people at {price}, not the {before} the relay signed: caught.', values)
      : t('Without it the rule gives {after} households at {price}, not the {before} the relay signed: caught.', values));
  }
}

async function createDemo() {
  el('sample-note').hidden = true;
  el('status').textContent = t('Creating a fresh demo street with 19 simulated households…');
  const coalition = await request('/demo-coalitions', 'POST');
  const offerId = coalition.offers[0].offer.offer_id;
  el('status').textContent = t('Closing its approval window so the relay settles it…');
  await request('/coalitions/' + encodeURIComponent(coalition.coalition_id) + '/demo-close/' + encodeURIComponent(offerId), 'POST');
  history.replaceState(null, '', '?coalition=' + encodeURIComponent(coalition.coalition_id));
  await load(coalition.coalition_id);
}

async function closeWindow() {
  const id = published.id;
  await request('/coalitions/' + encodeURIComponent(id) + '/demo-close/' + encodeURIComponent(published.offer.offer_id), 'POST');
  await load(id);
}

// ---- Examples signed and settled entirely in this browser --------------------------
//
// Each example generates throwaway keys, signs a simulated supplier offer and every
// household's approval, then runs the same audit as a published street. Nothing is sent.

const OFFERS = {
  solar: {
    offer_id: 'solar-what-if', unit: '',
    supplier: {name: 'Simulated solar installer', origin: 'https://installer.example'},
    package: {id: 'solar-4kw-battery-5kwh', description: '4 kWp solar panels and a 5 kWh battery, installed'},
    tiers: [{min_group: 15, price_minor: 890000}, {min_group: 20, price_minor: 850000}], min_group: 15,
  },
  fibre: {
    offer_id: 'fibre-street-demo', unit: price => t('{price}/month', {price}),
    supplier: {name: 'Example Fibre (simulated)', origin: 'https://fibre.example'},
    package: {id: 'fttp-900', description: 'Full-fibre 900 Mbps, 24-month contract'},
    tiers: [{min_group: 25, price_minor: 3300}, {min_group: 40, price_minor: 2800}], min_group: 25,
  },
};

// `who` words a whole group, count included, so each language can order the sentence its own way.
const FLEXIBLE = {count: 15, max: 890000, min: 15, who: n => t('{n} households accept up to £8,900 in any group of 15+', {n})};
const ONLY_AT_20 = {count: 5, max: 850000, min: 20, who: n => t('{n} households joined for £8,500 and only if all 20 do', {n})};
const LEAVER = {count: 1, max: 890000, min: 15, withdraw: true, who: n => t('{n} flexible household approved, then signed a withdrawal', {n})};
const BROADBAND_BASE = [
  {count: 20, max: 3300, min: 25, who: n => t('{n} homes accept up to £33 in any group of 25+', {n})},
  {count: 10, max: 2800, min: 25, who: n => t('{n} homes join only at £28', {n})},
  {count: 8, max: 3300, min: 40, who: n => t('{n} homes accept £33, but only if at least 40 join', {n})},
];

const EXAMPLES = {
  'sc-all': {
    offer: 'solar', target: 'sc',
    groups: [FLEXIBLE, ONLY_AT_20],
    why: t('At 20 households the tier price is £8,500. Everyone accepts £8,500, and all 20 accept a group of 20, so all 20 settle.'),
  },
  'sc-withdraw': {
    offer: 'solar', target: 'sc',
    groups: [{...FLEXIBLE, count: 14}, ONLY_AT_20, LEAVER],
    why: t('One flexible neighbour withdraws. At 19 the price would be £8,900, but the five only accept £8,500 in a group of 20, so only 14 qualify, one short of the supplier’s minimum of 15. Nobody is committed. A simple group-buying counter would still show “19 in”.'),
  },
  'sc-revise': {
    offer: 'solar', target: 'sc',
    groups: [{...FLEXIBLE, count: 14}, LEAVER, {...ONLY_AT_20, revise: {max: 890000, min: 15},
      who: n => t('{n} households first approved £8,500 at 20+, then each signed a new approval accepting £8,900 at 15+', {n})}],
    why: t('After the withdrawal, the five each sign a new approval. A household’s latest approval replaces its earlier one, so all 19 now accept £8,900 in a group of 19, and the deal holds.'),
  },
  'bb-38': {offer: 'fibre', target: 'bb', groups: BROADBAND_BASE,
    why: t('At £33 only the 20 flexible homes qualify, short of 25. At £28 a group of 40 is needed, and there are only 38. No deal.')},
  'bb-40': {offer: 'fibre', target: 'bb', groups: [...BROADBAND_BASE, {count: 2, max: 2800, min: 25, who: n => t('{n} newcomers join only at £28', {n})}],
    why: t('Two more homes make 40. At 40 the price is £28, which every home accepts, so all 40 settle.')},
};

async function example(id) {
  const {offer: kind, target, groups, why} = EXAMPLES[id];
  const spec = OFFERS[kind];
  el(target + '-status').textContent = t('Generating keys and signing records in this browser…');
  const expires = new Date(Date.now() + 14 * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
  const {unit, ...fields} = spec;
  const offer = await signRecord({type: 'accord.offer', version: '0.1', currency: 'GBP', ...fields, expires_at: expires},
    await generateIdentity());
  const entries = [];
  const first = new Date().toISOString();
  const later = new Date(Date.now() + 60000).toISOString();
  for (const {count, max, min, revise, withdraw} of groups) {
    for (let i = 0; i < count; i++) {
      const household = await generateIdentity();
      const approve = (max_price_minor, min_group) => signRecord({type: 'accord.approval', version: '0.1',
        coalition_id: offer.offer_id, offer_id: offer.offer_id, expires_at: offer.expires_at, max_price_minor, min_group}, household);
      entries.push({record: await approve(max, min), received_at: first});
      if (revise) entries.push({record: await approve(revise.max, revise.min), received_at: later});
      if (withdraw) entries.push({received_at: later, record: await signRecord({type: 'accord.withdrawal', version: '0.1',
        coalition_id: offer.offer_id, offer_id: offer.offer_id}, household)});
    }
  }
  el(target + '-groups').textContent = groups.map(g => g.who(g.count)).join(' · ');
  el(target + '-why').textContent = why;
  render(target + '-report', await audit({offer, entries, unit}));
  el(target + '-status').textContent = '';
}

// ---- Wiring ----------------------------------------------------------------------

el('create').onclick = () => run(createDemo, 'status');
el('close').onclick = () => run(closeWindow, 'status');
el('restore').onclick = () => run(restore, 'status');
for (const button of document.querySelectorAll('[data-tamper]')) {
  button.onclick = () => run(() => tamper(button.dataset.tamper), 'status');
}
for (const id of Object.keys(EXAMPLES)) {
  el(id).onclick = () => run(() => example(id), EXAMPLES[id].target + '-status');
}

// ---- What-if lab: the solar offer's terms, unsigned groups, the same settlement rule ----

const solar = {offer_id: 'what-if', min_group: 15, tiers: [{min_group: 15, price_minor: 890000}, {min_group: 20, price_minor: 850000}]};
createLab({presets: el('lab-presets'), groups: el('lab-groups'), result: el('lab-result'), scan: el('lab-scan')}, {
  offer: solar,
  prices: [850000, 890000, 900000],
  format: minor => money.format(minor / 100),
  presets: [
    {label: t('The 19 neighbours only'), groups: [{count: 19, max_price_minor: 890000, min_group: 15}]},
    {label: t('A 20th joins at £8,500'), groups: [{count: 19, max_price_minor: 890000, min_group: 15}, {count: 1, max_price_minor: 850000, min_group: 20}]},
    {label: t('Five hold out for £8,500'), groups: [{count: 14, max_price_minor: 890000, min_group: 15}, {count: 5, max_price_minor: 850000, min_group: 15}]},
    {label: t('Everyone waits for 20'), groups: [{count: 19, max_price_minor: 890000, min_group: 20}]},
    {label: t('18 + 2 bargain hunters'), groups: [{count: 18, max_price_minor: 890000, min_group: 15}, {count: 2, max_price_minor: 850000, min_group: 15}]},
    {label: t('Four want a big group'), groups: [{count: 16, max_price_minor: 890000, min_group: 15}, {count: 4, max_price_minor: 890000, min_group: 21}]},
  ],
});

createPartNav(document.querySelector('.part-nav'));
// A part inside "More scenarios" opens its fold when the part list points to it.
for (const link of document.querySelectorAll('.part-nav a')) {
  link.addEventListener('click', () => document.querySelector(link.hash)?.closest('details')?.setAttribute('open', ''));
}

// Scenario and tamper buttons are a list of choices: the one last run stays marked.
document.addEventListener('click', (event) => {
  const button = event.target.closest('.verify .choices button');
  if (!button) return;
  for (const other of button.parentElement.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === button));
});

// With no street named in the address, the page opens on one the relay settled earlier, so
// there is something to check before any click. It is read, never written: a fresh street is
// still one button away.
const SAMPLE = 'demo-a94a1462-3e1c-4f8f-988a-38e2a40836a7';
const requested = new URLSearchParams(location.search).get('coalition');
if (requested && ID_PATTERN.test(requested)) {
  // Opened from a household's receipt (it carries the approved offer's hash): say whose street this is.
  el('own-note').hidden = !new URLSearchParams(location.search).has('h');
  el('status').textContent = t('Reading the published records…');
  run(() => load(requested), 'status');
} else if (requested) {
  el('status').textContent = t('That coalition ID is not valid.');
} else {
  el('status').textContent = t('Reading a street the relay settled earlier…');
  el('sample-note').hidden = false;
  run(() => load(SAMPLE), 'status');
}
