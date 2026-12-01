// Tests for ops/check-discovery.mjs against fixtures: no network, no index, no relay.
// Run: node --test ops/check-discovery.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { EXTENSION_KEY, generateIdentity, offerHash, signRecord, unsignedPart } from "../packages/accord-core/src/index.js";
import { NANDA_SEARCH, ORG_ID, RELAY, checkDiscovery, localOffers } from "./check-discovery.mjs";

const OFFERS = await localOffers();
const NOW = "2026-12-01T12:00:00Z";

async function adsFor(offers) {
  return Promise.all(offers.map(async (o) => ({
    offer_id: o.offer_id, offer_hash: await offerHash(o), offer_url: `${o.supplier.origin}/offer.json`,
    supplier_origin: o.supplier.origin, supplier_signer: o.signer, package_id: o.package.id,
  })));
}

/** A fake web: the index entry, each supplier's offer.json, and the relay's demo streets. */
async function world({ ads, served = OFFERS, streets = OFFERS, tags = ["accord-offer"], status = "active", listed = true } = {}) {
  const entry = {
    org_id: ORG_ID, status, tags,
    extensions: { [EXTENSION_KEY]: { version: "0.1", role: "relay", relay: RELAY, offers: ads ?? await adsFor(OFFERS) } },
  };
  const files = Object.fromEntries(served.map((o) => [`${o.supplier.origin}/offer.json`, o]));
  const byId = Object.fromEntries(streets.map((o) => [o.offer_id, o]));
  return async (url, init) => {
    if (url === NANDA_SEARCH) return { results: listed ? [entry] : [] };
    if (url in files) return structuredClone(files[url]);
    if (url === `${RELAY}/demo-coalitions` && init?.method === "POST") {
      const { offer_id } = JSON.parse(init.body);
      return { coalition_id: `demo-${offer_id}`, offers: [{ offer: structuredClone(byId[offer_id]) }] };
    }
    throw new Error(`unexpected request: ${url}`);
  };
}
const failures = (results) => results.filter((r) => !r.ok).map((r) => r.msg);

test("a correct advertisement passes every check", async () => {
  const results = await checkDiscovery({ offers: OFFERS, getJson: await world(), now: NOW });
  assert.deepEqual(failures(results), []);
  assert.equal(results.length, 4 + OFFERS.length * 2);
});

test("an entry that isn't listed, active or tagged fails", async () => {
  assert.match(failures(await checkDiscovery({ offers: OFFERS, getJson: await world({ listed: false }), now: NOW }))[0], /lists accord-relay/);
  assert.match(failures(await checkDiscovery({ offers: OFFERS, getJson: await world({ tags: ["mcp"] }), now: NOW }))[0], /active and tagged/);
});

test("advertising too few, too many or different offers fails", async () => {
  const ads = await adsFor(OFFERS);
  const one = failures(await checkDiscovery({ offers: OFFERS, getJson: await world({ ads: ads.slice(0, 1) }), now: NOW }));
  assert.ok(one.some((m) => /exactly this checkout/.test(m)));
  const wrongHash = failures(await checkDiscovery({ offers: OFFERS, getJson: await world({ ads: [{ ...ads[0], offer_hash: "A".repeat(43) }, ads[1]] }), now: NOW }));
  assert.ok(wrongHash.some((m) => /exactly this checkout/.test(m)));
  assert.ok(wrongHash.some((m) => /joinable/.test(m)), "a wrong advertised hash also makes the offer invalid");
});

test("a supplier site serving an altered record fails", async () => {
  const altered = structuredClone(OFFERS[1]);
  altered.tiers = [{ min_group: 30, price_minor: 800000 }, { min_group: 12, price_minor: 870000 }];
  const served = [OFFERS[0], altered];
  const f = failures(await checkDiscovery({ offers: OFFERS, getJson: await world({ served }), now: NOW }));
  assert.deepEqual(f, [`${OFFERS[1].offer_id}: joinable (supplier site serves the advertised signed offer)`]);
});

test("a relay street holding a different record for the advertised offer fails", async () => {
  const supplier = await generateIdentity();
  const other = await signRecord({ ...unsignedPart(OFFERS[0]), signer: undefined, signer_key: undefined }, supplier);
  const f = failures(await checkDiscovery({ offers: OFFERS, getJson: await world({ streets: [other, OFFERS[1]] }), now: NOW }));
  assert.deepEqual(f, [`${OFFERS[0].offer_id}: a relay street uses the same full hash`]);
});
