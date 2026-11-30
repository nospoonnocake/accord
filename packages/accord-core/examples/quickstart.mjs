// Accord quickstart: a supplier offers a group price, five buyers with different conditions
// approve, and anyone can settle and verify the result from the signed records alone.
//
//   node packages/accord-core/examples/quickstart.mjs
//
// No network, no dependencies. The same calls work in a browser and in Cloudflare Workers.

import {
  generateIdentity, signRecord, validateRecord, verifyAndSettle, verifyRecord,
} from "../src/index.js";

const pounds = (minor) => (minor == null ? "-" : `£${minor / 100}`);

// 1. The supplier signs an offer: £100 each for 3 or more buyers, £80 each for 5 or more.
const supplier = await generateIdentity();
const offer = await signRecord({
  type: "accord.offer",
  version: "0.1",
  offer_id: "bulk-order-001",
  supplier: { name: "Example Supplier", origin: "https://supplier.example" },
  package: { id: "standing-desk", description: "Standing desk, delivered" },
  currency: "GBP",
  tiers: [
    { min_group: 3, price_minor: 10000 },
    { min_group: 5, price_minor: 8000 },
  ],
  min_group: 3,
  expires_at: "2030-01-01T00:00:00Z",
}, supplier);

// 2. Each buyer signs an approval: the highest tier price it accepts and the smallest group
//    it will join. Its exact budget never appears in the record.
async function approve(maxPriceMinor, minGroup) {
  const buyer = await generateIdentity(); // non-extractable key: the page can sign, never export
  const record = await signRecord({
    type: "accord.approval",
    version: "0.1",
    coalition_id: "office-park-desks",
    offer_id: offer.offer_id,
    expires_at: offer.expires_at,
    max_price_minor: maxPriceMinor,
    min_group: minGroup,
  }, buyer);
  return { record, received_at: "2029-12-01T12:00:00Z" };
}

const entries = [
  await approve(10000, 3), // will pay £100 in any group of 3+
  await approve(10000, 3),
  await approve(8000, 3),  // only joins at £80
  await approve(10000, 5), // pays £100, but only if 5 join
];

// 3. Settle. Four buyers, but their conditions conflict: at £100 only two qualify.
let result = await verifyAndSettle(offer, entries);
console.log(`4 buyers: ${result.outcome}`);

// 4. A fifth buyer who accepts £80 tips the group into the 5+ tier, where everyone qualifies.
entries.push(await approve(8000, 3));
result = await verifyAndSettle(offer, entries);
console.log(`5 buyers: ${result.outcome}, ${result.size} at ${pounds(result.price_minor)} each`);

// 5. Anyone can check the records: valid schema, valid signatures, same result.
console.log(`records valid: ${[offer, ...entries.map((e) => e.record)].every((r) => validateRecord(r).ok)}`);
console.log(`signatures valid: ${(await Promise.all(entries.map((e) => verifyRecord(e.record)))).every(Boolean)}`);
console.log(`inputs hash: ${result.inputs_hash}`);

// 6. Tamper with one approval after signing: its signature fails, so it can't count.
const forged = structuredClone(entries);
forged[2].record.max_price_minor = 10000;
const tampered = await verifyAndSettle(offer, forged);
console.log(`after tampering: ${tampered.outcome}, ${tampered.size} at ${pounds(tampered.price_minor)}; rejected: ${tampered.rejected.map((r) => r.reason).join(", ")}`);
