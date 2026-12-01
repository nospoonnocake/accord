// Discovering offers through an agent index (protocol/semantics.md, rule R11).
//
// An index entry is a hint, never evidence. advertisedOffers() reads the offers a relay's
// entry advertises; classifyAdvertisedOffer() decides whether each is joinable, untrusted
// or invalid, fetching only from pinned suppliers; agentView() is the only part a model
// may see, and it carries no index free text. No network access happens here: the
// caller passes fetchOffer.

import { verifyOffer } from "./offer.js";

export const EXTENSION_KEY = "io.github.nospoonnocake.accord";
export const OFFER_TAG = "accord-offer";
const MAX_OFFERS = 20;
const B64ID = /^[A-Za-z0-9_-]{43}$/;
const SHORT_ID = /^[A-Za-z0-9._-]{1,64}$/;

function httpsOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value ? url.origin : null;
  } catch {
    return null;
  }
}

function isHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function sameOriginHttps(url, origin) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.origin === origin && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/**
 * The offers a relay's index entry advertises (R11). Malformed advertisements are ignored,
 * never repaired. Returned fields are still untrusted: they're only claims.
 *
 * :param entry: One index entry, e.g. a NANDA search result.
 * :return: { offers: [{ offer_id, offer_hash, offer_url, supplier_origin, supplier_signer,
 *   package_id, relay }], ignored: number }.
 */
export function advertisedOffers(entry) {
  const ext = entry?.extensions?.[EXTENSION_KEY];
  if (!ext || typeof ext !== "object" || ext.version !== "0.1" || ext.role !== "relay" || !Array.isArray(ext.offers)) {
    return { offers: [], ignored: 0 };
  }
  const relay = isHttpsUrl(ext.relay) ? ext.relay : null;
  const offers = [];
  let ignored = 0;
  for (const ad of ext.offers.slice(0, MAX_OFFERS)) {
    const origin = httpsOrigin(ad?.supplier_origin);
    const ok = ad && typeof ad === "object" &&
      typeof ad.offer_id === "string" && SHORT_ID.test(ad.offer_id) &&
      typeof ad.offer_hash === "string" && B64ID.test(ad.offer_hash) &&
      typeof ad.supplier_signer === "string" && B64ID.test(ad.supplier_signer) &&
      typeof ad.package_id === "string" && SHORT_ID.test(ad.package_id) &&
      origin && typeof ad.offer_url === "string" && sameOriginHttps(ad.offer_url, origin);
    if (!ok) { ignored++; continue; }
    offers.push({
      offer_id: ad.offer_id, offer_hash: ad.offer_hash, offer_url: ad.offer_url,
      supplier_origin: origin, supplier_signer: ad.supplier_signer, package_id: ad.package_id, relay,
    });
  }
  ignored += Math.max(0, ext.offers.length - MAX_OFFERS);
  return { offers, ignored };
}

/**
 * Decide whether an advertised offer is joinable, untrusted or invalid (R11).
 * Never throws for bad data; throws only for a caller error.
 *
 * :param ad: One entry from advertisedOffers().
 * :param options: { trusted: [{ signer, origin }] pinned supplier pairs,
 *   fetchOffer: async (url) => record (called only for pinned pairs), now? }.
 * :return: { state: "joinable" | "untrusted" | "invalid", ad, offer?, hash?, problems: [{ code, message }] }.
 */
export async function classifyAdvertisedOffer(ad, { trusted, fetchOffer, now = Date.now() } = {}) {
  if (!Array.isArray(trusted)) throw new TypeError("classifyAdvertisedOffer needs a trusted list of { signer, origin } pairs");
  if (typeof fetchOffer !== "function") throw new TypeError("classifyAdvertisedOffer needs fetchOffer");
  const pinned = trusted.some((t) => t && t.signer === ad.supplier_signer && t.origin === ad.supplier_origin);
  if (!pinned) {
    return { state: "untrusted", ad, problems: [{ code: "not_pinned", message: "this supplier isn't on this site's trusted list" }] };
  }

  const problems = [];
  const add = (code, message) => problems.push({ code, message });
  let offer;
  try {
    offer = await fetchOffer(ad.offer_url);
  } catch (error) {
    add("fetch_failed", `the offer couldn't be fetched: ${error?.message || error}`);
    return { state: "invalid", ad, problems };
  }

  const checked = await verifyOffer(offer, { trustedSigners: [ad.supplier_signer], purpose: "approve", now });
  problems.push(...checked.problems);
  if (offer && typeof offer === "object") {
    if (offer.offer_id !== ad.offer_id) add("wrong_offer_id", "the fetched offer has a different offer_id from the advertisement");
    if (offer.supplier?.origin !== ad.supplier_origin) add("wrong_origin", "the fetched offer names a different supplier origin");
    if (offer.package?.id !== ad.package_id) add("wrong_package", "the fetched offer is for a different package");
  }
  if (checked.hash !== ad.offer_hash) add("hash_mismatch", "the fetched offer's hash differs from the advertised hash");
  return problems.length
    ? { state: "invalid", ad, hash: checked.hash, problems }
    : { state: "joinable", ad, offer, hash: checked.hash, problems };
}

/**
 * What an agent may be told about discovered offers (R11). Only fields from verified
 * records; untrusted and invalid results are counted, never described, so index free
 * text can't reach a model.
 *
 * :param results: classifyAdvertisedOffer() results.
 * :return: { joinable: [{ offer_id, supplier, package, currency, tiers, min_group,
 *   expires_at, hash }], untrusted: number, invalid: [{ codes }] }.
 */
export function agentView(results) {
  const joinable = results.filter((r) => r.state === "joinable").map(({ offer, hash }) => ({
    offer_id: offer.offer_id,
    supplier: offer.supplier.name,
    package: offer.package.description ?? offer.package.id,
    currency: offer.currency,
    tiers: offer.tiers.map((t) => ({ min_group: t.min_group, price_minor: t.price_minor })),
    min_group: offer.min_group,
    expires_at: offer.expires_at,
    hash,
  }));
  return {
    joinable,
    untrusted: results.filter((r) => r.state === "untrusted").length,
    invalid: results.filter((r) => r.state === "invalid").map((r) => ({ codes: r.problems.map((p) => p.code) })),
  };
}

