// A second domain with the same core, unchanged: community broadband.
//
// Offer: £33/month per home if at least 25 homes join, £28/month at 40 or more.
// The street's conditions disagree with each other:
//   20 homes accept up to £33 and any group of 25+
//   10 homes only join at £28 (they won't pay £33)
//    8 homes accept £33 but only if at least 40 join
// With those 38 homes there is no deal: at £33 only 20 qualify, short of the 25 minimum.
// Two more homes that accept £28 make 40, and then every home qualifies at £28.

import { test } from "node:test";
import assert from "node:assert/strict";
import { generateIdentity, signRecord, validateRecord, verifyAndSettle } from "../src/index.js";

const EXPIRES = "2027-03-01T12:00:00Z";
const ON_TIME = "2027-02-20T12:00:00Z";
const COALITION = "harbour-row-broadband";

async function broadbandOffer(supplier) {
  return signRecord({
    type: "accord.offer",
    version: "0.1",
    offer_id: "fibre-street-0001",
    supplier: { name: "Example Fibre (simulated)", origin: "https://fibre.example" },
    package: { id: "fttp-900", description: "Full-fibre 900 Mbps, 24-month contract" },
    currency: "GBP",
    tiers: [
      { min_group: 25, price_minor: 3300 },
      { min_group: 40, price_minor: 2800 },
    ],
    min_group: 25,
    expires_at: EXPIRES,
  }, supplier);
}

async function approvals(offer, groups) {
  const entries = [];
  for (const { count, max, min } of groups) {
    for (let i = 0; i < count; i++) {
      const record = await signRecord({
        type: "accord.approval",
        version: "0.1",
        coalition_id: COALITION,
        offer_id: offer.offer_id,
        expires_at: offer.expires_at,
        max_price_minor: max,
        min_group: min,
      }, await generateIdentity());
      entries.push({ record, received_at: ON_TIME });
    }
  }
  return entries;
}

const STREET = [
  { count: 20, max: 3300, min: 25 },
  { count: 10, max: 2800, min: 25 },
  { count: 8, max: 3300, min: 40 },
];

test("broadband: records are valid Accord records under the same schemas", async () => {
  const offer = await broadbandOffer(await generateIdentity());
  const [first] = await approvals(offer, [{ count: 1, max: 3300, min: 25 }]);
  assert.deepEqual(validateRecord(offer).errors, []);
  assert.deepEqual(validateRecord(first.record).errors, []);
});

test("broadband: 38 homes with conflicting conditions, no deal", async () => {
  const offer = await broadbandOffer(await generateIdentity());
  const r = await verifyAndSettle(offer, await approvals(offer, STREET));
  assert.equal(r.outcome, "NO_DEAL");
  assert.equal(r.size, 0);
  assert.deepEqual(r.rejected, []);
});

test("broadband: two more homes at £28 make 40, and all 40 settle at £28", async () => {
  const offer = await broadbandOffer(await generateIdentity());
  const entries = await approvals(offer, [...STREET, { count: 2, max: 2800, min: 25 }]);
  const r = await verifyAndSettle(offer, entries);
  assert.equal(r.outcome, "SETTLED");
  assert.equal(r.size, 40);
  assert.equal(r.price_minor, 2800);
  assert.equal(r.included.length, 40);
});

test("broadband: 25 homes at £33 settle at the 25-home tier without the others", async () => {
  const offer = await broadbandOffer(await generateIdentity());
  const entries = await approvals(offer, [
    { count: 25, max: 3300, min: 25 },
    { count: 10, max: 2800, min: 25 },
  ]);
  const r = await verifyAndSettle(offer, entries);
  // 35 homes: at £33 only the 25 who accept £33 qualify, and 25 meets the minimum.
  assert.equal(r.outcome, "SETTLED");
  assert.equal(r.size, 25);
  assert.equal(r.price_minor, 3300);
});
