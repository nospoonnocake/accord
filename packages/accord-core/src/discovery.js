// Discovering offers through an agent index (protocol/semantics.md, rule R11).
//
// An index entry is a hint, never evidence. advertisedOffers() reads the offers a relay's
// entry advertises; classifyAdvertisedOffer() decides whether each is joinable, untrusted
// or invalid, fetching only from pinned suppliers; agentView() is the only part a model
// may see, and it carries no index free text. No network access happens here: the
// caller passes fetchOffer.

import { offerHash, verifyOffer } from "./offer.js";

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
 * The advertisement for one signed offer, as an index entry carries it (R11). Field names
 * are camelCase because that's how indexes such as NANDA store extension keys: an entry
 * saved with offer_id comes back as offerId.
 *
 * :param offer: A signed offer record.
 * :return: { offerId, offerHash, offerUrl, supplierOrigin, supplierSigner, packageId }.
 */
export async function advertiseOffer(offer) {
  return {
    offerId: offer.offer_id, offerHash: await offerHash(offer), offerUrl: `${offer.supplier.origin}/offer.json`,
    supplierOrigin: offer.supplier.origin, supplierSigner: offer.signer, packageId: offer.package.id,
  };
}

/**
 * The offers a relay's index entry advertises (R11). Malformed advertisements are ignored,
 * never repaired. Returned fields are still untrusted: they're only claims.
 *
 * :param entry: One index entry, e.g. a NANDA search result.
 * :return: { offers: [{ offer_id, offer_hash, offer_url, supplier_origin, supplier_signer,
 *   package_id, relay }], ignored: number }. Advertisements use advertiseOffer's camelCase
 *   names; the offers returned use the protocol's snake_case names.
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
    const origin = httpsOrigin(ad?.supplierOrigin);
    const ok = ad && typeof ad === "object" &&
      typeof ad.offerId === "string" && SHORT_ID.test(ad.offerId) &&
      typeof ad.offerHash === "string" && B64ID.test(ad.offerHash) &&
      typeof ad.supplierSigner === "string" && B64ID.test(ad.supplierSigner) &&
      typeof ad.packageId === "string" && SHORT_ID.test(ad.packageId) &&
      origin && typeof ad.offerUrl === "string" && sameOriginHttps(ad.offerUrl, origin);
    if (!ok) { ignored++; continue; }
    offers.push({
      offer_id: ad.offerId, offer_hash: ad.offerHash, offer_url: ad.offerUrl,
      supplier_origin: origin, supplier_signer: ad.supplierSigner, package_id: ad.packageId, relay,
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
 * :return: { joinable: [{ offer_id, supplier, package, currency and tiers (if it has prices),
 *   min_group, roles and needs (if it has roles), expires_at, hash }], untrusted: number, invalid: [{ codes }] }.
 */
export function agentView(results) {
  const joinable = results.filter((r) => r.state === "joinable").map(({ offer, hash }) => ({
    offer_id: offer.offer_id,
    supplier: offer.supplier.name,
    package: offer.package.description ?? offer.package.id,
    ...(offer.tiers ? { currency: offer.currency, tiers: offer.tiers.map((t) => ({ min_group: t.min_group, price_minor: t.price_minor })) } : {}),
    min_group: offer.min_group,
    ...(offer.roles ? { roles: offer.roles.map(({ id, name }) => ({ id, name })), needs: (offer.needs || []).map(({ role, min }) => ({ role, min })) } : {}),
    expires_at: offer.expires_at,
    hash,
  }));
  return {
    joinable,
    untrusted: results.filter((r) => r.state === "untrusted").length,
    invalid: results.filter((r) => r.state === "invalid").map((r) => ({ codes: r.problems.map((p) => p.code) })),
  };
}

