// Re-check a settled street from its published records, stage by stage, and say what each
// stage found. Used for the real check and for the local "break it" copies, so a
// hypothetical is judged by exactly the same code as the published records.
//
// Stages: 1 the log holds this offer and settlement · 2 every signature verifies ·
// 3 each approval matches the relay's acknowledgement · 4 the settlement rule, recomputed,
// gives the same result from the same inputs · 5 the records this browser holds
// acknowledgements for are in the log.

import {canonicalize, isPriced, settleRounds, settleTrace, settlementEntries, sha256, verifyAndSettle, verifyRecord} from './vendor/accord-core/index.js';
import {countingApprovals, scanModel} from './viz/model.js';
import {t} from './l10n.js';

/**
 * :param input: { coalition, offer, log: { coalition, entries, settlements }, claim (a
 *   settlement record, or null for a what-if with nothing to compare), claimSigned (false
 *   when the claim is a local hypothetical), receipts: [{ kind, ack }], signer, format,
 *   removed: [entries taken out of this copy], hypothetical: { title, note } | null }.
 * :return: a report; `ok` is the verdict and `message` the reason when it isn't.
 */
export async function audit({coalition, offer, log, claim, claimSigned = true, receipts, signer, format, removed = [], hypothetical = null}) {
  const entries = log.entries;
  const report = {hypothetical, claim, claimSigned, records: entries.length, settlements: log.settlements.length, problems: []};
  const fail = (stage, message) => report.problems.push({stage, message});

  // 1. The log is the one for this street, and it holds the offer and the settlement being checked.
  report.contains = log.coalition?.coalition_id === coalition.coalition_id &&
    entries.some((e) => e.record.signature === offer.signature && canonicalize(e.record) === canonicalize(offer)) &&
    (!claim || !claimSigned || log.settlements.some((r) => canonicalize(r) === canonicalize(claim)));
  if (!report.contains) fail(1, t('The published log does not contain this offer and receipt.'));

  // 2. Every record's signature.
  const good = new Set();
  for (const e of entries) if (await verifyRecord(e.record)) good.add(e.seq);
  report.sigOk = good.size;
  if (claim && claimSigned && !(claim.signer === coalition.relay_signer && await verifyRecord(claim))) {
    fail(2, t('The settlement’s signature does not verify.'));
  }
  if (good.size !== entries.length) fail(2, t('A record’s signature does not verify.'));

  // 3. Approvals and withdrawals against the relay's acknowledgements. Replacement and expiry depend on the
  // relay's acknowledged order and arrival time, so those are what the ack must pin down.
  const deciding = settlementEntries(entries, offer, coalition.coalition_id);
  report.approvals = deciding.filter(({record}) => record.type === 'accord.approval').length;
  report.ackBad = 0;
  let previous = 0;
  for (const {ack, record, received_at, seq} of deciding) {
    const ok = Number.isSafeInteger(seq) && seq > previous && ack?.type === 'accord.ack' &&
      ack.signer === coalition.relay_signer && ack.coalition_id === coalition.coalition_id &&
      ack.seq === seq && ack.received_at === received_at &&
      ack.record_hash === await sha256(canonicalize(record)) && await verifyRecord(ack);
    if (!ok) report.ackBad++;
    previous = Number.isSafeInteger(seq) ? seq : previous;
  }
  if (report.ackBad) fail(3, t('An approval does not match its signed acknowledgement.'));

  // 4. Recompute with the function the relay runs, and keep every step of the search.
  const computed = await verifyAndSettle(offer, deciding, {coalitionId: coalition.coalition_id});
  const {approvals: counted, rejected} = await countingApprovals(offer, deciding);
  // The price chart only fits an offer with prices and no roles; any offer has rounds.
  const trace = isPriced(offer) && !offer.roles ? settleTrace(offer, counted) : null;
  report.computed = computed;
  report.counted = counted.length;
  report.trace = trace;
  report.missing = settleRounds(offer, counted).missing;
  report.sameResult = !claim || (computed.outcome === claim.outcome && computed.size === claim.size &&
    computed.price_minor === claim.price_minor && canonicalize(computed.included) === canonicalize(claim.included));
  report.sameInputs = !claim || computed.inputs_hash === claim.inputs_hash;
  if (!report.sameResult || !report.sameInputs) fail(4, t('The published approvals produce a different settlement.'));
  report.model = trace && scanModel({
    offer, approvals: counted, rejected, you: signer, trace, claimed: claim, format,
    missing: removed.filter((e) => e.record.type === 'accord.approval').map((e) => e.record),
  });

  // 5. Every record this browser holds an acknowledgement for: pledge, approval and withdrawal.
  // A relay that left a record out could publish a log and a settlement that agree with each
  // other; only the ack shows it.
  const held = [];
  for (const {kind, ack} of receipts) {
    const entry = entries.find((e) => e.seq === ack.seq);
    const there = Boolean(entry) && ack.record_hash === await sha256(canonicalize(entry.record));
    held.push({kind, seq: ack.seq, there});
    // `kind` is the record kind, 'pledge', 'approval' or 'withdrawal'; each has its own whole sentence.
    if (!there) fail(5, kind === 'pledge' ? t('The relay acknowledged your pledge as #{seq}, but the published log does not contain it.', {seq: ack.seq})
      : kind === 'withdrawal' ? t('The relay acknowledged your withdrawal as #{seq}, but the published log does not contain it.', {seq: ack.seq})
      : t('The relay acknowledged your approval as #{seq}, but the published log does not contain it.', {seq: ack.seq}));
  }
  const lost = held.find((r) => !r.there);
  report.receipt = {
    held,
    // none: nothing was sent · missing: an acknowledged record isn't in the log ·
    // pledge: only a pledge was sent, and it is there · ok: an approval was sent, and all are there
    status: !held.length ? 'none' : lost ? 'missing' : held.some((r) => r.kind === 'approval') ? 'ok' : 'pledge',
    seq: (lost || held.at(-1))?.seq,
    kind: (lost || held.at(-1))?.kind,
    included: computed.included?.includes(signer) || false,
  };

  const gone = new Set(removed.map((e) => e.seq));
  report.ticks = [...entries.map((e) => ({seq: e.seq, type: e.record.type, mine: e.record.signer === signer, ok: good.has(e.seq)})),
    ...removed.map((e) => ({seq: e.seq, type: e.record.type, mine: e.record.signer === signer, gone: true}))]
    .sort((a, b) => a.seq - b.seq);
  report.gone = gone.size;
  report.ok = report.problems.length === 0;
  report.failed = report.problems[0]?.stage || 0;
  report.message = report.problems[0]?.message || '';
  return report;
}

/** Entries of a log without the ones a hypothetical takes away. */
export function without(log, removed) {
  const gone = new Set(removed.map((e) => e.seq));
  return {...log, entries: log.entries.filter((e) => !gone.has(e.seq))};
}
