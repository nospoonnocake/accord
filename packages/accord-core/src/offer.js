// Offer identity and trust (protocol/semantics.md, rule R10).
//
// An offer is identified by the hash of the complete signed record, so the copy a
// household discovers on the supplier's site, the copy the relay holds and the copy a
// receipt names can be compared exactly. verifyOffer is what a page runs before it shows
// an offer as joinable or checks a past settlement.

import { canonicalize } from "./canonical.js";
import { sha256, verifyRecord } from "./crypto.js";
import { validateRecord } from "./schemas.js";
import { validateOffer } from "./settle.js";

const PURPOSES = new Set(["approve", "verify"]);

/**
 * The offer hash: SHA-256 over the canonical form of the complete signed record,
 * signature included, as base64url.
 *
 * :param offer: An accord.offer record.
 * :return: The hash. Throws if the record can't be canonicalised (e.g. a float).
 */
export async function offerHash(offer) {
  return sha256(canonicalize(offer));
}

function toMillis(now) {
  if (now instanceof Date) return now.getTime();
  if (typeof now === "string") return Date.parse(now);
  return now;
}

/**
 * Check that an offer is a well-formed, validly signed record from a trusted supplier,
 * and, for a new approval, that it hasn't expired. Never throws for a bad record; throws
 * only for a caller error (no trusted signers, unknown purpose).
 *
 * :param offer: The offer record as received.
 * :param options: { trustedSigners: string[] (supplier signer IDs), purpose: "approve" |
 *   "verify", now?: Date | number | ISO string (default: the current time; used only by
 *   "approve") }.
 * :return: { ok, hash, offer_id, signer, expires_at, problems: [{ code, message }] }.
 *   hash is null only when the record can't be canonicalised.
 */
export async function verifyOffer(offer, { trustedSigners, purpose, now = Date.now() } = {}) {
  if (!Array.isArray(trustedSigners) || trustedSigners.length === 0) {
    throw new TypeError("verifyOffer needs a non-empty trustedSigners list");
  }
  if (!PURPOSES.has(purpose)) {
    throw new TypeError('verifyOffer purpose must be "approve" or "verify"');
  }
  const problems = [];
  const add = (code, message) => problems.push({ code, message });
  const isObject = offer !== null && typeof offer === "object" && !Array.isArray(offer);

  let hash = null;
  try {
    hash = await offerHash(offer);
  } catch (error) {
    add("not_canonical", error.message);
  }

  const schema = validateRecord(offer);
  if (!schema.ok) add("schema", schema.errors.join("; "));
  const rules = validateOffer(offer);
  if (!rules.ok) add("invalid_offer", rules.errors.join("; "));

  if (!isObject || typeof offer.signature !== "string" || !offer.signature) {
    add("unsigned", "the offer carries no signature");
  } else {
    if (!(await verifyRecord(offer))) add("bad_signature", "the signature does not match the offer's contents");
    if (!trustedSigners.includes(offer.signer)) add("untrusted_signer", "the offer is not signed by a trusted supplier key");
  }

  if (purpose === "approve" && isObject) {
    const deadline = Date.parse(offer.expires_at);
    const at = toMillis(now);
    if (!Number.isNaN(deadline) && !(at <= deadline)) add("expired", `the offer expired at ${offer.expires_at}`);
  }

  return {
    ok: problems.length === 0,
    hash,
    offer_id: isObject ? offer.offer_id ?? null : null,
    signer: isObject ? offer.signer ?? null : null,
    expires_at: isObject ? offer.expires_at ?? null : null,
    problems,
  };
}
