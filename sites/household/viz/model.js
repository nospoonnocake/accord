// Data shaping between accord-core results and the visual widgets. No DOM here.

import {selectApprovals, settleTrace, validateRecord, verifyRecord} from '../vendor/accord-core/index.js';

/**
 * Signature-checked approvals selected by rules R1, R2 and R2a, plus the records that can't count and why.
 *
 * :param offer: The offer.
 * :param entries: [{ record, received_at }] in log order: approvals and withdrawals.
 * :return: { approvals: [record], rejected: [{ signer, max_price_minor, min_group, reason }] }.
 */
export async function countingApprovals(offer, entries) {
  const signed = [];
  const rejected = [];
  const note = (record, reason) => rejected.push({
    signer: record?.signer || 'unknown', max_price_minor: record?.max_price_minor, min_group: record?.min_group, reason,
  });
  for (const entry of entries) {
    if (!(await verifyRecord(entry.record))) note(entry.record, 'bad_signature');
    else if (!validateRecord(entry.record).ok) note(entry.record, 'malformed');
    else signed.push({record: entry.record, received_at: entry.received_at});
  }
  const selected = selectApprovals(offer, signed);
  for (const r of selected.rejected) note(signed[r.index].record, r.reason);
  return {approvals: selected.approvals, rejected};
}

/**
 * Pledges as approvals, exactly as projectFromPledges maps them (R4): latest per signer,
 * matching package only, without the signers who have withdrawn.
 */
export function pledgesAsApprovals(offer, pledges, withdrawn = new Set()) {
  const bySigner = new Map();
  for (const p of pledges) {
    if (p.package_id === offer.package?.id && !withdrawn.has(p.signer)) bySigner.set(p.signer, p);
  }
  return [...bySigner.values()].map((p) => ({signer: p.signer, max_price_minor: p.band_max_minor, min_group: p.min_group}));
}

/**
 * The view model for a settlement scan.
 *
 * :param input: { offer, approvals, rejected?, missing?, claimed?, you?, format, trace? }.
 *   `you` is a signer id to highlight; `claimed` is a published settlement to compare with.
 * :return: { offer, tiers, n, trace, you, claimed, format, members, xDomain, yValues }.
 */
export function scanModel({offer, approvals, rejected = [], missing = [], claimed = null, you = null, format, trace}) {
  trace ??= settleTrace(offer, approvals);
  const valid = (m) => Number.isSafeInteger(m.min_group) && Number.isSafeInteger(m.max_price_minor);
  const members = [
    ...approvals.map((a) => ({...pick(a), kind: 'approval'})),
    ...rejected.filter(valid).map((a) => ({...pick(a), kind: 'rejected', reason: a.reason})),
    ...missing.filter(valid).map((a) => ({...pick(a), kind: 'missing'})),
  ];
  const tiers = [...offer.tiers].sort((a, b) => a.min_group - b.min_group);
  const claimedSize = claimed?.outcome === 'SETTLED' ? claimed.size : null;
  const sizes = [offer.min_group, ...tiers.map((t) => t.min_group), ...members.map((m) => m.min_group)];
  const lo = Math.max(0, Math.min(...sizes) - 2);
  const hi = Math.max(trace.n, ...sizes, claimedSize ?? 0) + 2;
  const prices = new Set([...tiers.map((t) => t.price_minor), ...members.map((m) => m.max_price_minor)]);
  if (claimed?.outcome === 'SETTLED' && Number.isSafeInteger(claimed.price_minor)) prices.add(claimed.price_minor);
  return {
    offer, tiers, n: trace.n, trace, you, claimed, format, members,
    xDomain: [lo, hi], yValues: [...prices].sort((a, b) => a - b),
  };
}

const pick = (a) => ({signer: a.signer, max_price_minor: a.max_price_minor, min_group: a.min_group});
