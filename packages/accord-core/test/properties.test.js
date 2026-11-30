// Property-based tests: thousands of random coalitions, checked against the settlement
// rule's guarantees and against an independent brute-force reference.
//
// Runs are seeded, so a failure is reproducible: the message names the seed and case.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonicalize, generateIdentity, settle, signRecord, tierPrice, validateOffer, verifyAndSettle,
} from "../src/index.js";

// ---- Seeded generators ---------------------------------------------------------------

function rng(seed) {
  // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
const pick = (r, list) => list[Math.floor(r() * list.length)];
function shuffle(r, list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A valid offer: 1–4 tiers, prices never rising as the group grows. */
function randomOffer(r) {
  const minGroup = int(r, 1, 12);
  const count = int(r, 1, 4);
  const sizes = [minGroup];
  while (sizes.length < count) sizes.push(sizes[sizes.length - 1] + int(r, 1, 8));
  let price = int(r, 50, 120) * 100;
  const tiers = sizes.map((min_group) => {
    const tier = { min_group, price_minor: price };
    price = Math.max(100, price - int(r, 0, 20) * 100); // equal prices are allowed
    return tier;
  });
  return {
    type: "accord.offer", version: "0.1", offer_id: "offer-prop",
    supplier: { name: "Property Supplier", origin: "https://supplier.example" },
    package: { id: "pkg" }, currency: "GBP",
    tiers: shuffle(r, tiers), min_group: minGroup, expires_at: "2030-01-01T00:00:00Z",
  };
}

/** Approvals whose limits cluster around the offer's tiers, so outcomes vary. */
function randomApprovals(r, offer, n) {
  const prices = offer.tiers.map((t) => t.price_minor);
  const sizes = offer.tiers.map((t) => t.min_group);
  const maxSize = Math.max(...sizes) + 5;
  return Array.from({ length: n }, (_, i) => ({
    type: "accord.approval",
    signer: `signer-${String(i).padStart(3, "0")}`,
    offer_id: offer.offer_id,
    expires_at: offer.expires_at,
    max_price_minor: pick(r, [...prices, pick(r, prices) - 100, pick(r, prices) + 100, Math.max(...prices) * 2]),
    min_group: pick(r, [...sizes, int(r, 1, maxSize)]),
  }));
}

// ---- Independent reference: try every size, keep the largest that works ----------

function reference(offer, approvals) {
  let best = null;
  for (let s = offer.min_group; s <= approvals.length; s++) {
    const p = tierPrice(offer, s);
    if (p === null) continue;
    const ok = approvals.filter((a) => a.max_price_minor >= p && a.min_group <= s);
    if (ok.length >= s) best = { size: ok.length, price_minor: p, s };
  }
  return best;
}

const CASES = 3000;

test(`property: ${CASES} random coalitions settle exactly as the brute-force reference`, () => {
  for (let c = 0; c < CASES; c++) {
    const seed = 0xacc0 + c;
    const r = rng(seed);
    const offer = randomOffer(r);
    assert.ok(validateOffer(offer).ok, `seed ${seed}: generator made an invalid offer`);
    const approvals = randomApprovals(r, offer, int(r, 0, 40));
    const result = settle(offer, approvals);
    const ref = reference(offer, approvals);
    if (!ref) {
      assert.equal(result.outcome, "NO_DEAL", `seed ${seed}: reference finds no deal`);
      continue;
    }
    assert.equal(result.outcome, "SETTLED", `seed ${seed}: reference settles`);
    assert.equal(result.price_minor, ref.price_minor, `seed ${seed}: price`);
    assert.equal(result.size, ref.size, `seed ${seed}: size`);
  }
});

test(`property: every included household accepts the final price and group size (${CASES} cases)`, () => {
  let settled = 0;
  for (let c = 0; c < CASES; c++) {
    const seed = 0xb000 + c;
    const r = rng(seed);
    const offer = randomOffer(r);
    const approvals = randomApprovals(r, offer, int(r, 0, 40));
    const result = settle(offer, approvals);
    if (result.outcome !== "SETTLED") {
      assert.deepEqual(result.included, [], `seed ${seed}: no deal commits nobody`);
      continue;
    }
    settled++;
    const bySigner = new Map(approvals.map((a) => [a.signer, a]));
    assert.equal(result.included.length, result.size, `seed ${seed}: size equals the included count`);
    assert.ok(result.size >= offer.min_group, `seed ${seed}: at least the offer minimum`);
    assert.equal(result.price_minor, tierPrice(offer, result.size), `seed ${seed}: the price is the tier price for the size`);
    for (const signer of result.included) {
      const a = bySigner.get(signer);
      assert.ok(a.max_price_minor >= result.price_minor, `seed ${seed}: ${signer} accepts the price`);
      assert.ok(a.min_group <= result.size, `seed ${seed}: ${signer} accepts the group size`);
    }
    // Everyone who would accept these terms is included: nobody eligible is left out.
    const eligible = approvals.filter((a) => a.max_price_minor >= result.price_minor && a.min_group <= result.size);
    assert.equal(eligible.length, result.size, `seed ${seed}: every eligible household is included`);
  }
  assert.ok(settled > CASES / 5, `the generator should produce plenty of settled cases (got ${settled})`);
});

test(`property: the order of approvals never changes the result (${CASES} cases)`, () => {
  for (let c = 0; c < CASES; c++) {
    const seed = 0xc000 + c;
    const r = rng(seed);
    const offer = randomOffer(r);
    const approvals = randomApprovals(r, offer, int(r, 0, 40));
    assert.deepEqual(settle(offer, shuffle(r, approvals)), settle(offer, approvals), `seed ${seed}`);
  }
});

test(`property: one more fully flexible household never shrinks the group or raises the price (${CASES} cases)`, () => {
  for (let c = 0; c < CASES; c++) {
    const seed = 0xd000 + c;
    const r = rng(seed);
    const offer = randomOffer(r);
    const approvals = randomApprovals(r, offer, int(r, 0, 40));
    const before = settle(offer, approvals);
    const flexible = {
      type: "accord.approval", signer: "signer-new", offer_id: offer.offer_id, expires_at: offer.expires_at,
      max_price_minor: Math.max(...offer.tiers.map((t) => t.price_minor)), min_group: offer.min_group,
    };
    const after = settle(offer, [...approvals, flexible]);
    if (before.outcome === "SETTLED") {
      assert.equal(after.outcome, "SETTLED", `seed ${seed}: still settles`);
      assert.ok(after.size >= before.size, `seed ${seed}: group doesn't shrink (${before.size} → ${after.size})`);
      assert.ok(after.price_minor <= before.price_minor, `seed ${seed}: price doesn't rise`);
    }
  }
});

test("property: tampered or forged approvals never change a signed settlement (60 signed coalitions)", async () => {
  for (let c = 0; c < 60; c++) {
    const seed = 0xe000 + c;
    const r = rng(seed);
    const offer = await signRecord(randomOffer(r), await generateIdentity());
    const drafts = randomApprovals(r, offer, int(r, 0, 25));
    const entries = [];
    for (const { signer: _ignored, ...approval } of drafts) {
      const record = await signRecord({ ...approval, version: "0.1", coalition_id: "prop" }, await generateIdentity());
      entries.push({ record, received_at: "2029-06-01T00:00:00Z" });
    }
    const honest = await verifyAndSettle(offer, entries);

    // Add forgeries: copies of real approvals with a changed limit but the old signature.
    const forged = entries.slice(0, int(r, 0, entries.length)).map(({ record, received_at }) => ({
      record: { ...record, max_price_minor: record.max_price_minor * 3, min_group: 1 },
      received_at,
    }));
    const attacked = await verifyAndSettle(offer, shuffle(r, [...entries, ...forged]));
    for (const key of ["outcome", "size", "price_minor", "inputs_hash"]) {
      assert.deepEqual(attacked[key], honest[key], `seed ${seed}: ${key}`);
    }
    assert.equal(canonicalize(attacked.included), canonicalize(honest.included), `seed ${seed}: included`);
    assert.equal(attacked.rejected.length, forged.length, `seed ${seed}: every forgery rejected`);
  }
});
