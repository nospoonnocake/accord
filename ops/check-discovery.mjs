// Check offer discovery end to end (protocol/semantics.md, R11): the relay's NANDA Index entry
// advertises exactly the signed offers in this checkout, each advertised offer is joinable
// (fetched from its pinned supplier site, verified, same hash), and a relay street created for
// it uses the same record. Creates one demo group per offer (three: two solar streets and the
// CrowdCheckout venue).
//
// Usage: node ops/check-discovery.mjs
// The logic is checkDiscovery(), with fetch injected, so ops/check-discovery.test.mjs can run
// it against fixtures.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OFFER_TAG, advertisedOffers, classifyAdvertisedOffer, offerHash } from "../packages/accord-core/src/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OFFER_FILES = ["offer-supplier-a.signed.json", "offer-supplier-b.signed.json", "offer-venue.signed.json"];
export const NANDA_SEARCH = `https://api.nandaindex.org/api/v1/search?q=${OFFER_TAG}`;
export const RELAY = "https://accord-relay.accord-relay.workers.dev/v0";
export const ORG_ID = "accord-relay";

/** The signed offers in this checkout: what the relay bundles and the entry should advertise. */
export async function localOffers() {
  return Promise.all(OFFER_FILES.map(async (f) => JSON.parse(await readFile(path.join(ROOT, "protocol", "examples", f), "utf8"))));
}

/**
 * Run the discovery checks.
 *
 * :param options: { offers: signed offer records expected, getJson: async (url, init?) => JSON,
 *   searchUrl?, relay?, orgId?, now? }.
 * :return: [{ ok, msg, detail? }].
 */
export async function checkDiscovery({ offers, getJson, searchUrl = NANDA_SEARCH, relay = RELAY, orgId = ORG_ID, now = Date.now() }) {
  const results = [];
  const check = (ok, msg, detail) => { results.push({ ok: Boolean(ok), msg, detail }); return ok; };

  const search = await getJson(searchUrl);
  const entry = (search?.results || []).find((r) => r.org_id === orgId);
  if (!check(entry, `the index lists ${orgId} when searching for "${OFFER_TAG}"`)) return results;
  check(entry.status === "active" && (entry.tags || []).includes(OFFER_TAG), `${orgId} is active and tagged ${OFFER_TAG}`,
    { status: entry.status, tags: entry.tags });

  const { offers: ads, ignored } = advertisedOffers(entry);
  check(ignored === 0, "no malformed offer advertisements", { ignored });
  const expected = await Promise.all(offers.map(async (o) => ({
    offer_id: o.offer_id, offer_hash: await offerHash(o), offer_url: `${o.supplier.origin}/offer.json`,
    supplier_origin: o.supplier.origin, supplier_signer: o.signer, package_id: o.package.id,
  })));
  const key = (a) => JSON.stringify([a.offer_id, a.offer_hash, a.offer_url, a.supplier_origin, a.supplier_signer, a.package_id]);
  const have = ads.map(key).sort();
  const want = expected.map(key).sort();
  check(JSON.stringify(have) === JSON.stringify(want), "the entry advertises exactly this checkout's signed offers",
    { advertised: ads.map((a) => a.offer_id), expected: expected.map((a) => a.offer_id) });

  const trusted = expected.map((e) => ({ signer: e.supplier_signer, origin: e.supplier_origin }));
  for (const ad of ads) {
    const r = await classifyAdvertisedOffer(ad, { trusted, fetchOffer: (url) => getJson(url), now });
    check(r.state === "joinable", `${ad.offer_id}: joinable (supplier site serves the advertised signed offer)`,
      { state: r.state, problems: r.problems.map((p) => p.code) });
    const street = await getJson(`${relay}/demo-coalitions`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ offer_id: ad.offer_id }),
    });
    const held = street?.offers?.[0]?.offer;
    check(held && (await offerHash(held)) === ad.offer_hash, `${ad.offer_id}: a relay street uses the same full hash`,
      { street: street?.coalition_id, relay: held ? await offerHash(held) : null, advertised: ad.offer_hash });
  }
  return results;
}

async function getJson(url, init) {
  const response = await fetch(url, { cache: "no-store", ...init });
  if (!response.ok) throw new Error(`${init?.method || "GET"} ${url} answered ${response.status}`);
  return response.json();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let failed = false;
  try {
    for (const r of await checkDiscovery({ offers: await localOffers(), getJson })) {
      console.log(`${r.ok ? "ok" : "not ok"} - ${r.msg}`);
      if (!r.ok) {
        failed = true;
        if (r.detail !== undefined) console.log(`    ${JSON.stringify(r.detail)}`);
        if (process.env.GITHUB_ACTIONS) console.log(`::error::${r.msg}`);
      }
    }
  } catch (error) {
    failed = true;
    console.log(`not ok - discovery could not be checked: ${error.message}`);
  }
  process.exit(failed ? 1 : 0);
}
