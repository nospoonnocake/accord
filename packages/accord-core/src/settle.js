// Offer validation and deterministic settlement (protocol/semantics.md, rules R1–R6).
//
// The pure functions (validateOffer, tierPrice, selectApprovals, settle) take no clock and
// no randomness, so the relay, a browser and an independent verifier always agree.
// verifyAndSettle adds schema, signature and coalition checks and an input hash on top.

import { canonicalize, unsignedPart } from "./canonical.js";
import { sha256, verifyRecord } from "./crypto.js";
import { validateRecord } from "./schemas.js";

const isPosInt = (n) => Number.isSafeInteger(n) && n > 0;
const time = (iso) => (typeof iso === "string" ? Date.parse(iso) : NaN);

/**
 * Check an offer's structure and the tier rule (R3).
 *
 * :param offer: An accord.offer record.
 * :return: { ok, errors }.
 */
export function validateOffer(offer) {
  const errors = [];
  if (!offer || offer.type !== "accord.offer") errors.push("type must be accord.offer");
  if (!offer || typeof offer.offer_id !== "string" || !offer.offer_id) errors.push("offer_id missing");
  if (!offer || !isPosInt(offer.min_group)) errors.push("min_group must be a positive integer");
  if (!offer || Number.isNaN(time(offer.expires_at))) errors.push("expires_at must be an ISO time");
  errors.push(...roleErrors(offer));
  if (offer && !isPriced(offer)) {
    if (offer.currency !== undefined) errors.push("currency needs tiers");
    return { ok: errors.length === 0, errors };
  }
  const tiers = offer && Array.isArray(offer.tiers) ? offer.tiers : [];
  if (tiers.length === 0) errors.push("tiers must be a non-empty array");
  if (offer && offer.currency === undefined) errors.push("tiers need a currency");
  for (const t of tiers) {
    if (!t || !isPosInt(t.min_group) || !isPosInt(t.price_minor)) {
      errors.push("each tier needs positive integer min_group and price_minor");
      break;
    }
  }
  if (errors.length) return { ok: false, errors };

  const sorted = [...tiers].sort((a, b) => a.min_group - b.min_group);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].min_group === sorted[i - 1].min_group) errors.push(`duplicate tier for ${sorted[i].min_group}`);
    if (sorted[i].price_minor > sorted[i - 1].price_minor) {
      errors.push(`price rises with group size: ${sorted[i - 1].min_group} -> ${sorted[i].min_group}`);
    }
  }
  if (sorted[0].min_group !== offer.min_group) errors.push("the smallest tier must start at min_group");
  return { ok: errors.length === 0, errors };
}

/**
 * Does the offer have prices? One without them is a call for people rather than a sale.
 *
 * :param offer: The offer.
 * :return: true if it has price tiers.
 */
export const isPriced = (offer) => offer.tiers !== undefined;

/** Problems with a list of needs: each names a listed role, once, with a whole number. */
function needsErrors(needs, roles) {
  if (needs === undefined) return [];
  if (!Array.isArray(needs) || needs.length === 0) return ["needs must be a non-empty array"];
  const ids = new Set((roles || []).map((role) => role?.id));
  const named = needs.map((need) => need?.role);
  if (needs.some((need) => !ids.has(need?.role) || !isPosInt(need.min))) return ["each need names a listed role and a positive integer min"];
  return new Set(named).size === named.length ? [] : ["each role can be needed only once"];
}

function roleErrors(offer) {
  if (!offer) return [];
  if (offer.roles === undefined) return needsErrors(offer.needs, []);
  if (!Array.isArray(offer.roles) || offer.roles.length === 0 || offer.roles.some((role) => typeof role?.id !== "string" || !role.id)) {
    return ["roles must be a non-empty array of { id, name }"];
  }
  // These two words are reasons in settleRounds.
  if (offer.roles.some(({ id }) => id === "size" || id === "price")) return ["size and price can't be role IDs"];
  if (new Set(offer.roles.map(({ id }) => id)).size !== offer.roles.length) return ["role IDs must be different"];
  return needsErrors(offer.needs, offer.roles);
}

/** Does a record name one of the offer's roles, if it has any, and only needs those? */
function roleProblem(record, offer) {
  if (offer.roles === undefined) return record.role === undefined && record.needs === undefined ? null : "unknown_role";
  if (!offer.roles.some(({ id }) => id === record.role)) return "unknown_role";
  return needsErrors(record.needs, offer.roles).length ? "unknown_role" : null;
}

/**
 * The tier price for a group of size s: the tier with the largest min_group <= s.
 *
 * :param offer: A valid offer.
 * :param s: Group size.
 * :return: price_minor, or null if no tier applies or the offer has no prices.
 */
export function tierPrice(offer, s) {
  if (!isPriced(offer)) return null;
  let best = null;
  for (const t of offer.tiers) {
    if (t.min_group <= s && (best === null || t.min_group > best.min_group)) best = t;
  }
  return best ? best.price_minor : null;
}

/**
 * Why a pledge doesn't fit an offer, or null if it does: a price band where there are prices
 * and only there, and a listed role where there are roles and only there.
 *
 * :param pledge: An accord.pledge record.
 * :param offer: The offer.
 * :return: A reason string, or null.
 */
export function pledgeProblem(pledge, offer) {
  if (!isPosInt(pledge.min_group)) return "malformed";
  if (isPriced(offer) ? !isPosInt(pledge.band_max_minor) : pledge.band_max_minor !== undefined) return "malformed";
  return roleProblem(pledge, offer);
}

/**
 * Why an approval can't count for an offer, or null if it can (structure only, no signature).
 *
 * :param approval: An accord.approval record.
 * :param offer: The offer.
 * :return: A reason string, or null.
 */
export function approvalProblem(approval, offer) {
  if (!approval || approval.type !== "accord.approval") return "malformed";
  if (approval.offer_id !== offer.offer_id) return "wrong_offer";
  if (approval.expires_at !== offer.expires_at) return "wrong_expiry";
  if (!isPosInt(approval.min_group)) return "malformed";
  if (isPriced(offer) ? !isPosInt(approval.max_price_minor) : approval.max_price_minor !== undefined) return "malformed";
  if (typeof approval.signer !== "string" || !approval.signer) return "malformed";
  return roleProblem(approval, offer);
}

/**
 * The log entries that settling an offer depends on: its approvals and its withdrawals.
 * Use this rather than filtering for approvals, or withdrawals are missed.
 *
 * :param entries: A coalition's log entries.
 * :param offer: The offer.
 * :param coalitionId: The coalition.
 * :return: The matching entries, in log order.
 */
export function settlementEntries(entries, offer, coalitionId) {
  return entries.filter(({ record }) => (record.type === "accord.approval" || record.type === "accord.withdrawal") &&
    record.offer_id === offer.offer_id && record.coalition_id === coalitionId);
}

/**
 * The signers who withdrew from an offer in time (R2a). Signatures must already be checked.
 *
 * :param offer: The offer.
 * :param entries: [{ record, received_at }]; records of other types are ignored.
 * :param options: { coalitionId }: when given, withdrawals from another coalition don't count.
 * :return: A Set of signer IDs.
 */
export function withdrawnSigners(offer, entries, { coalitionId } = {}) {
  const deadline = time(offer.expires_at);
  return new Set(entries.filter(({ record, received_at }) => record?.type === "accord.withdrawal" &&
    record.offer_id === offer.offer_id && (coalitionId === undefined || record.coalition_id === coalitionId) &&
    time(received_at) <= deadline).map(({ record }) => record.signer));
}

/**
 * Choose the approvals that count (R1, R2, R2a): on time, well formed, one per signer, a later
 * record from the same signer replacing an earlier one. Signatures must already be checked.
 *
 * Approvals are public, so anyone could submit a copy of one that has since been replaced, and
 * an ECDSA signature can be rewritten into a second valid one without the key. A repeat is
 * therefore recognised by what was signed, not by its signature, and never brings replaced
 * terms back. A withdrawal is final for its signer, whatever the order of the log.
 *
 * :param offer: The offer.
 * :param entries: [{ record, received_at }] in log order: approvals and withdrawals.
 * :param options: { coalitionId }: when given, records signed for another coalition don't count.
 * :return: { approvals, rejected: [{ index, reason }] }. Reasons "withdrawn" and "replayed" mark
 *   valid records that no longer count; the others mark records that never could.
 */
export function selectApprovals(offer, entries, { coalitionId } = {}) {
  const deadline = time(offer.expires_at);
  const withdrawn = withdrawnSigners(offer, entries, { coalitionId });
  const bySigner = new Map();
  const seen = new Set();
  const rejected = [];
  entries.forEach((entry, index) => {
    if (entry.record?.type === "accord.withdrawal") {
      const reason = entry.record.offer_id !== offer.offer_id ? "wrong_offer"
        : coalitionId !== undefined && entry.record.coalition_id !== coalitionId ? "wrong_coalition"
          : !(time(entry.received_at) <= deadline) ? "late" : null;
      if (reason) rejected.push({ index, reason });
      return;
    }
    const problem = approvalProblem(entry.record, offer);
    if (problem) return rejected.push({ index, reason: problem });
    if (coalitionId !== undefined && entry.record.coalition_id !== coalitionId) {
      return rejected.push({ index, reason: "wrong_coalition" });
    }
    if (!(time(entry.received_at) <= deadline)) return rejected.push({ index, reason: "late" });
    if (withdrawn.has(entry.record.signer)) return rejected.push({ index, reason: "withdrawn" });
    const content = canonicalize(unsignedPart(entry.record));
    const current = bySigner.get(entry.record.signer);
    if (seen.has(content) && content !== canonicalize(unsignedPart(current))) return rejected.push({ index, reason: "replayed" });
    seen.add(content);
    bySigner.set(entry.record.signer, entry.record);
  });
  return { approvals: [...bySigner.values()], rejected };
}

/**
 * Settle an offer from its counting approvals (R6): start with everyone, drop whoever's own
 * conditions this group doesn't meet, and repeat until nobody is dropped. If the group left
 * meets the offer's own minimums, it settles.
 *
 * Every condition is "at least": another person can only help to meet it (R3 makes the price
 * behave the same way). So the groups that work can be merged into one that works, there is
 * exactly one largest group, and this finds it whatever the order of the records.
 *
 * :param offer: A valid offer.
 * :param approvals: Approvals from selectApprovals (one per signer).
 * :return: { outcome: "SETTLED" | "NO_DEAL", size, price_minor, included }. price_minor is null
 *   when there is no deal, or when the offer has no prices.
 */
export function settle(offer, approvals) {
  return settleRounds(offer, approvals).result;
}

/**
 * settle() with each round recorded, for explanation and display.
 *
 * :param offer: A valid offer.
 * :param approvals: Approvals from selectApprovals (one per signer).
 * :return: { rounds: [{ size, price_minor, roles: { id: count }, dropped: [{ signer, reasons }] }],
 *   missing: [{ reason, have, need }], result }. A dropped signer's reasons are "size", "price"
 *   or a role ID there are too few of. The last round drops nobody. missing lists which of the
 *   offer's own minimums ("size" or a role ID) weren't met, in the first round that fell short:
 *   later rounds are only smaller, so no later group could meet them.
 */
export function settleRounds(offer, approvals) {
  const priced = isPriced(offer);
  const short = (needs, roles) => (needs || []).filter((need) => (roles[need.role] || 0) < need.min);
  const rounds = [];
  let missing = [];
  let group = approvals;
  for (;;) {
    const size = group.length;
    const price = tierPrice(offer, size);
    const roles = Object.fromEntries((offer.roles || []).map(({ id }) => [id, 0]));
    for (const a of group) if (a.role !== undefined) roles[a.role] = (roles[a.role] || 0) + 1;
    const dropped = [];
    const stay = [];
    for (const a of group) {
      const reasons = short(a.needs, roles).map((need) => need.role);
      if (a.min_group > size) reasons.unshift("size");
      if (priced && (price === null || a.max_price_minor < price)) reasons.unshift("price");
      if (reasons.length) dropped.push({ signer: a.signer, reasons });
      else stay.push(a);
    }
    rounds.push({ size, price_minor: price, roles, dropped });
    if (!missing.length) {
      missing = short(offer.needs, roles).map((need) => ({ reason: need.role, have: roles[need.role] || 0, need: need.min }));
      if (size < offer.min_group) missing.unshift({ reason: "size", have: size, need: offer.min_group });
    }
    if (dropped.length) {
      group = stay;
      continue;
    }
    const result = missing.length
      ? { outcome: "NO_DEAL", size: 0, price_minor: null, included: [] }
      : { outcome: "SETTLED", size, price_minor: price, included: group.map((a) => a.signer).sort() };
    return { rounds, missing, result };
  }
}

/**
 * The settlement of an offer with prices, as a search down the group sizes: the largest size at
 * which enough people accept that size and its price. It gives the same result as settle(), one
 * step per size, which is easier to draw. Pure. It doesn't know about roles: for an offer with
 * roles or without prices, use settleRounds.
 *
 * :param offer: A valid offer.
 * :param approvals: Approvals from selectApprovals (one per signer).
 * :return: { n, min_group, steps: [{ size, price_minor, accept_price, accept_size, qualifying,
 *   settles }], result }. The three lists hold signer ids in input order.
 */
export function settleTrace(offer, approvals) {
  if (!isPriced(offer) || offer.roles) throw new TypeError("settleTrace needs an offer with prices and no roles; use settleRounds");
  const steps = [];
  let result = { outcome: "NO_DEAL", size: 0, price_minor: null, included: [] };
  for (let s = approvals.length; s >= offer.min_group; s--) {
    const p = tierPrice(offer, s);
    if (p === null) continue;
    const accept_price = [];
    const accept_size = [];
    const qualifying = [];
    for (const a of approvals) {
      const okPrice = a.max_price_minor >= p;
      const okSize = a.min_group <= s;
      if (okPrice) accept_price.push(a.signer);
      if (okSize) accept_size.push(a.signer);
      if (okPrice && okSize) qualifying.push(a.signer);
    }
    const settles = qualifying.length >= s;
    steps.push({ size: s, price_minor: p, accept_price, accept_size, qualifying, settles });
    if (settles) {
      result = { outcome: "SETTLED", size: qualifying.length, price_minor: p, included: [...qualifying].sort() };
      break;
    }
  }
  return { n: approvals.length, min_group: offer.min_group, steps, result };
}

/**
 * Project an offer from pledges (R4): run the settlement rule over pledges as if each
 * pledge's band maximum were an approval. A "SETTLED" projection means the offer is
 * provisional at that size and price; it commits nobody.
 *
 * :param offer: A valid offer.
 * :param pledges: accord.pledge records, one per signer (already verified).
 * :return: settle()-shaped result.
 */
export function projectFromPledges(offer, pledges) {
  const asApprovals = pledges
    .filter((p) => p.package_id === (offer.package && offer.package.id) && pledgeProblem(p, offer) === null)
    .map((p) => ({ signer: p.signer, max_price_minor: p.band_max_minor, min_group: p.min_group, role: p.role, needs: p.needs }));
  return settle(offer, asApprovals);
}

const MISSING_SIGNATURE = /^\$\.(signer|signer_key|signature): required$/;

/**
 * Full settlement as the relay and verifiers run it: validate the offer, check every
 * record's signature and closed schema, select approvals, settle, and hash the inputs used.
 *
 * One signed offer can serve many coalitions, so an approval counts only in the coalition it
 * names. Pass coalitionId whenever you know which coalition you are checking. Without it,
 * approvals that name more than one coalition are refused rather than added together.
 *
 * :param offer: The offer record.
 * :param entries: [{ record, received_at }] in log order: the offer's approvals and withdrawals
 *   (settlementEntries).
 * :param options: { coalitionId, requireOfferSignature = true }.
 * :return: The settle() result plus offer_id, inputs_hash and rejected entries; or
 *   { outcome: "INVALID_OFFER" | "MIXED_COALITIONS", errors }.
 */
export async function verifyAndSettle(offer, entries, { coalitionId, requireOfferSignature = true } = {}) {
  const check = validateOffer(offer);
  if (!check.ok) return { outcome: "INVALID_OFFER", errors: check.errors };
  const shape = validateRecord(offer).errors.filter((e) => requireOfferSignature || !MISSING_SIGNATURE.test(e));
  if (shape.length) return { outcome: "INVALID_OFFER", errors: shape };
  if (requireOfferSignature && !(await verifyRecord(offer))) {
    return { outcome: "INVALID_OFFER", errors: ["offer signature does not verify"] };
  }
  const signed = [];
  const unusable = [];
  for (const [index, entry] of entries.entries()) {
    if (!(await verifyRecord(entry.record))) unusable.push({ index, reason: "bad_signature" });
    else if (!validateRecord(entry.record).ok) unusable.push({ index, reason: "malformed" });
    else signed.push({ ...entry, index });
  }
  const { approvals, rejected } = selectApprovals(offer, signed, { coalitionId });
  if (coalitionId === undefined) {
    const dropped = new Set(rejected.map((r) => r.index));
    const named = new Set(signed.filter((_, i) => !dropped.has(i)).map((e) => e.record.coalition_id));
    if (named.size > 1) {
      return { outcome: "MIXED_COALITIONS", errors: [`approvals name ${named.size} coalitions; pass coalitionId`] };
    }
  }
  const result = settle(offer, approvals);
  const used = [...approvals].sort((a, b) => (a.signer < b.signer ? -1 : 1));
  return {
    offer_id: offer.offer_id,
    ...result,
    inputs_hash: await sha256(canonicalize({ offer, approvals: used })),
    rejected: [...unusable, ...rejected.map((r) => ({ index: signed[r.index].index, reason: r.reason }))],
  };
}
