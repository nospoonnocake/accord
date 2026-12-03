// CrowdCheckout: what a vendor's group basket looks like right now, worked out from the
// vendor's signed offer and the relay's public record of the group.
//
// No DOM here, so the same code runs in the element, in Node tests and in a vendor's own
// tooling. The basket is read-only: joining happens on the buyer's own page (see README).

import { offerHash, verifyOffer, verifyRecord, validateOffer } from "../../accord-core/src/index.js";

/** The public relay the demo uses. A vendor can point the element at another one. */
export const DEFAULT_RELAY = "https://accord-relay.accord-relay.workers.dev/v0";
/** The buyer's join page the demo uses: the Accord household site. */
export const DEFAULT_JOIN = "https://accord-household.pages.dev/join";

/**
 * The relay's name for an offer's basket. One offer has one basket, so anyone holding the
 * signed offer can find its group without being told where it is.
 *
 * :param hash: The offer hash (offerHash).
 * :return: The coalition ID.
 */
export const basketId = (hash) => `basket-${hash}`;

/**
 * Check a signed offer as the basket shows it.
 *
 * :param offer: The offer record, as read from the vendor's site.
 * :param signer: The vendor's signer ID, if the page pins one (recommended).
 * :return: { ok, hash, problem } where problem is a short reason when ok is false.
 */
export async function checkOffer(offer, signer) {
  if (signer) {
    const result = await verifyOffer(offer, { trustedSigners: [signer], purpose: "verify" });
    return { ok: result.ok, hash: result.hash, problem: result.problems[0]?.message ?? null };
  }
  const rules = validateOffer(offer);
  if (!rules.ok) return { ok: false, hash: null, problem: rules.errors[0] };
  let hash = null;
  try {
    hash = await offerHash(offer);
  } catch {
    return { ok: false, hash: null, problem: "the offer can't be read" };
  }
  if (typeof offer.signature !== "string" || !(await verifyRecord(offer))) {
    return { ok: false, hash, problem: "the signature does not match the offer's contents" };
  }
  return { ok: true, hash, problem: null };
}

/**
 * The basket's state at a moment.
 *
 * :param offer: The checked offer.
 * :param summary: The relay's summary of the basket (GET /coalitions/:id), or null if it
 *   isn't open yet.
 * :param now: Milliseconds (default: now).
 * :return: { open, count, price, tiers: [{ min_group, price_minor, reached, need }], next,
 *   closesAt, msLeft, closed, settlement }. price is the price everyone would pay if the group
 *   closed now (null below the smallest tier); next is the next tier not yet reached, or null.
 */
export function basketView(offer, summary, now = Date.now()) {
  const entry = summary?.offers?.find((o) => o.offer?.offer_id === offer.offer_id) ?? null;
  const count = summary ? summary.pledges?.count ?? 0 : 0;
  const tiers = [...offer.tiers].sort((a, b) => a.min_group - b.min_group).map((tier) => ({
    min_group: tier.min_group,
    price_minor: tier.price_minor,
    reached: count >= tier.min_group,
    need: Math.max(0, tier.min_group - count),
  }));
  const reached = tiers.filter((tier) => tier.reached).at(-1) ?? null;
  const closesAt = Date.parse(offer.expires_at);
  const settlement = entry?.settlement ?? null;
  return {
    open: Boolean(summary),
    count,
    price: reached ? reached.price_minor : null,
    tiers,
    next: tiers.find((tier) => !tier.reached) ?? null,
    closesAt,
    msLeft: Math.max(0, closesAt - now),
    closed: Boolean(settlement) || now > closesAt,
    settlement,
  };
}

/**
 * A stand-in summary for a demo group, before the visitor has opened one: the offer with a
 * given number of simulated members. The element labels it as simulated wherever it is shown.
 *
 * :param offer: The checked offer.
 * :param count: How many simulated members the demo group starts with.
 * :return: A summary basketView can read.
 */
export function demoSummary(offer, count) {
  return { demo: true, pledges: { count, simulated: count }, offers: [{ offer, settlement: null }] };
}

/**
 * How many people were in the group over time, from the relay's public log: one step up per
 * new member (their first pledge) and one down per withdrawal. Simulated members are counted too and flagged.
 *
 * :param log: The relay's log (GET /coalitions/:id/log).
 * :return: [{ at, count, simulated }] in time order.
 */
export function joinsOverTime(log) {
  const seen = new Set();
  const left = new Set();
  const points = [];
  for (const entry of log?.entries ?? []) {
    const record = entry.record;
    if (record?.type === "accord.withdrawal" && seen.has(record.signer) && !left.has(record.signer)) {
      left.add(record.signer);
      points.push({ at: Date.parse(entry.received_at), count: seen.size - left.size, simulated: false });
    }
    if (record?.type !== "accord.pledge" || seen.has(record.signer)) continue;
    seen.add(record.signer);
    points.push({ at: Date.parse(entry.received_at), count: seen.size - left.size, simulated: record.simulated === true });
  }
  return points;
}

/**
 * The link to the buyer's join page. It carries only public facts: which offer, its hash,
 * and whether this is a demo group. The buyer's page checks the offer again for itself.
 *
 * :param base: The join page's address.
 * :param params: { offer_id, hash, demo }.
 * :return: The URL as a string.
 */
export function joinUrl(base, { offer_id, hash, demo = false }) {
  const url = new URL(base);
  url.searchParams.set("offer", offer_id);
  url.searchParams.set("h", hash);
  if (demo) url.searchParams.set("demo", "1");
  return url.toString();
}

/**
 * Read an offer and its basket.
 *
 * :param options: { offerUrl, relay = DEFAULT_RELAY, signer, fetch = globalThis.fetch }.
 * :return: { offer, check, summary, log, logUrl, groupError }. summary and log are null when the
 *   basket isn't open, or when the relay can't be read (then groupError says why): the signed
 *   offer is still worth showing.
 */
export async function readBasket({ offerUrl, relay = DEFAULT_RELAY, signer, fetch = globalThis.fetch }) {
  const get = (url) => fetch(url, { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
  const response = await get(offerUrl);
  if (!response.ok) throw new Error(`the offer could not be loaded (HTTP ${response.status})`);
  const offer = await response.json();
  const check = await checkOffer(offer, signer);
  if (!check.ok) return { offer, check, summary: null, log: null };
  const route = `${relay.replace(/\/$/, "")}/coalitions/${encodeURIComponent(basketId(check.hash))}`;
  let summaryResponse, logResponse;
  try {
    [summaryResponse, logResponse] = await Promise.all([get(route), get(`${route}/log`)]);
  } catch (error) {
    return { offer, check, summary: null, log: null, groupError: error.message };
  }
  if (summaryResponse.status === 404) return { offer, check, summary: null, log: null };
  if (!summaryResponse.ok) return { offer, check, summary: null, log: null, groupError: `HTTP ${summaryResponse.status}` };
  return { offer, check, summary: await summaryResponse.json(), log: logResponse.ok ? await logResponse.json() : null, logUrl: `${route}/log` };
}
