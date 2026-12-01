// settleTrace: the settlement search with every step recorded. Its result must always equal
// settle(), because pages animate the trace while the relay and verifiers use settle().

import { test } from "node:test";
import assert from "node:assert/strict";
import { settle, settleTrace } from "../src/index.js";

const street = {
  offer_id: "street",
  min_group: 15,
  tiers: [
    { min_group: 15, price_minor: 890000 },
    { min_group: 20, price_minor: 850000 },
  ],
};
const broadband = {
  offer_id: "fibre",
  min_group: 25,
  tiers: [
    { min_group: 25, price_minor: 3300 },
    { min_group: 40, price_minor: 2800 },
  ],
};

let next = 0;
const group = (count, max_price_minor, min_group) =>
  Array.from({ length: count }, () => ({ signer: "k" + String(next++).padStart(4, "0"), max_price_minor, min_group }));

// Small deterministic PRNG (mulberry32) so the equivalence sweep is reproducible.
function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("result always equals settle() over 500 random offers and approval sets", () => {
  const rand = rng(20261130);
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  for (let c = 0; c < 500; c++) {
    const base = int(1, 30);
    const tiers = [];
    let price = int(500, 2000);
    let size = base;
    for (let t = int(1, 3); t > 0; t--) {
      tiers.push({ min_group: size, price_minor: price });
      size += int(1, 12);
      price -= int(0, 200);
      if (price < 1) break;
    }
    const offer = { offer_id: "o" + c, min_group: base, tiers };
    const prices = tiers.map((t) => t.price_minor);
    const approvals = Array.from({ length: int(0, 45) }, (_, i) => ({
      signer: "s" + i,
      max_price_minor: prices[int(0, prices.length - 1)] + int(-50, 50),
      min_group: int(1, size + 5),
    })).filter((a) => a.max_price_minor > 0);
    assert.deepEqual(settleTrace(offer, approvals).result, settle(offer, approvals), "case " + c);
  }
});

test("broadband 38: walks 38 down to 25, 20 qualify at every step, no deal", () => {
  const approvals = [...group(20, 3300, 25), ...group(10, 2800, 25), ...group(8, 3300, 40)];
  const trace = settleTrace(broadband, approvals);
  assert.equal(trace.n, 38);
  assert.deepEqual(trace.steps.map((s) => s.size), Array.from({ length: 14 }, (_, i) => 38 - i));
  assert.ok(trace.steps.every((s) => s.qualifying.length === 20 && !s.settles && s.price_minor === 3300));
  assert.equal(trace.result.outcome, "NO_DEAL");
});

test("broadband 40: one step settles everyone at £28", () => {
  const approvals = [...group(20, 3300, 25), ...group(12, 2800, 25), ...group(8, 3300, 40)];
  const trace = settleTrace(broadband, approvals);
  assert.equal(trace.steps.length, 1);
  assert.deepEqual(
    { size: trace.steps[0].size, price: trace.steps[0].price_minor, settles: trace.steps[0].settles },
    { size: 40, price: 2800, settles: true },
  );
  assert.equal(trace.steps[0].qualifying.length, 40);
  assert.equal(trace.result.size, 40);
});

test("solar street: 19 settle at £8,900; a 20th at £8,500 settles all 20 at £8,500", () => {
  const nineteen = group(19, 890000, 15);
  const before = settleTrace(street, nineteen);
  assert.deepEqual(before.steps.map((s) => [s.size, s.price_minor, s.settles]), [[19, 890000, true]]);
  const after = settleTrace(street, [...nineteen, ...group(1, 850000, 20)]);
  assert.deepEqual(after.steps.map((s) => [s.size, s.price_minor, s.settles]), [[20, 850000, true]]);
  assert.equal(after.result.included.length, 20);
});

test("fewer approvals than the offer minimum: no steps, no deal", () => {
  const trace = settleTrace(street, group(14, 890000, 15));
  assert.deepEqual(trace.steps, []);
  assert.equal(trace.result.outcome, "NO_DEAL");
});

test("stops at the first size that settles, and only that step settles", () => {
  const approvals = [...group(16, 890000, 15), ...group(4, 890000, 21)];
  const trace = settleTrace(street, approvals);
  assert.deepEqual(trace.steps.map((s) => s.size), [20, 19, 18, 17, 16]);
  assert.deepEqual(trace.steps.map((s) => s.settles), [false, false, false, false, true]);
});

test("qualifying is the intersection of accept_price and accept_size; inputs untouched", () => {
  const approvals = [...group(12, 890000, 15), ...group(5, 850000, 15), ...group(4, 890000, 21)];
  const snapshot = structuredClone(approvals);
  for (const step of settleTrace(street, approvals).steps) {
    const sizeOk = new Set(step.accept_size);
    assert.deepEqual(step.qualifying, step.accept_price.filter((s) => sizeOk.has(s)));
  }
  assert.deepEqual(approvals, snapshot);
});
