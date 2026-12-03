// Commitments without a price, and groups that need roles (protocol/semantics.md, R3a and R6).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approvalProblem, generateIdentity, pledgeProblem, projectFromPledges, settle, settleRounds, settleTrace, signRecord,
  tierPrice, validateOffer, validateRecord, verifyAndSettle,
} from "../src/index.js";

const EXPIRES = "2030-01-01T00:00:00Z";
const ROLES = [{ id: "tank", name: "Tank" }, { id: "healer", name: "Healer" }, { id: "damage", name: "Damage" }];
const raid = {
  type: "accord.offer", version: "0.1", offer_id: "raid-1",
  supplier: { name: "Organiser (test)", origin: "https://organiser.example" },
  package: { id: "raid", description: "A raid" },
  min_group: 40, roles: ROLES, needs: [{ role: "healer", min: 4 }], expires_at: EXPIRES,
};
let next = 0;
const people = (count, role, extra = {}) => Array.from({ length: count }, () => ({
  type: "accord.approval", signer: `p${String(next++).padStart(4, "0")}`, offer_id: raid.offer_id, expires_at: EXPIRES, min_group: 40, role, ...extra,
}));

test("40 people with 3 healers is no raid; the 40th as a healer makes it one", () => {
  const group = [...people(3, "healer"), ...people(4, "tank"), ...people(32, "damage")];
  const short = settleRounds(raid, [...group, ...people(1, "damage")]);
  assert.deepEqual(short.result, { outcome: "NO_DEAL", size: 0, price_minor: null, included: [] });
  assert.deepEqual(short.missing, [{ reason: "healer", have: 3, need: 4 }]);
  const on = settle(raid, [...group, ...people(1, "healer")]);
  assert.equal(on.outcome, "SETTLED");
  assert.equal(on.size, 40);
  assert.equal(on.price_minor, null);
});

test("without roles or prices it is a headcount that respects each person's own minimum", () => {
  const { roles, needs, ...plain } = raid;
  const some = (count, min_group) => people(count, undefined, { min_group }).map(({ role, ...rest }) => rest);
  assert.equal(settle(plain, some(39, 40)).outcome, "NO_DEAL");
  assert.equal(settle(plain, some(40, 40)).size, 40);
  assert.equal(settle(plain, [...some(39, 40), ...some(5, 45)]).outcome, "NO_DEAL", "44 said yes, 5 of them only if 45 come");
  assert.equal(settle(plain, [...some(40, 40), ...some(5, 45)]).size, 45);
});

test("one person leaving can undo others' conditions in turn, and each round is recorded", () => {
  // A healer who wants 2 tanks, a tank who wants 45 people, and 41 others.
  const group = [...people(4, "healer"), ...people(1, "healer", { needs: [{ role: "tank", min: 2 }] }),
    ...people(1, "tank"), ...people(1, "tank", { min_group: 45 }), ...people(35, "damage")];
  const { rounds, result } = settleRounds(raid, group);
  assert.deepEqual(rounds.map((round) => [round.size, round.dropped.map((d) => d.reasons)]), [[42, [["size"]]], [41, [["tank"]]], [40, []]]);
  assert.equal(rounds[0].roles.healer, 5);
  assert.equal(result.size, 40);
});

test("the shortfall reported is the first one, not what is left once everyone else has followed", () => {
  const group = [...people(3, "healer"), ...people(1, "healer", { needs: [{ role: "healer", min: 5 }] }), ...people(36, "damage")];
  const { rounds, missing, result } = settleRounds(raid, group);
  assert.deepEqual(rounds.map(({ size }) => size), [40, 39, 0]);
  assert.deepEqual(missing, [{ reason: "size", have: 39, need: 40 }, { reason: "healer", have: 3, need: 4 }]);
  assert.equal(result.outcome, "NO_DEAL");
});

test("a price and roles work together", () => {
  const offer = { ...raid, currency: "GBP", tiers: [{ min_group: 2, price_minor: 100 }, { min_group: 3, price_minor: 80 }], min_group: 2, needs: [{ role: "healer", min: 1 }] };
  assert.deepEqual(validateOffer(offer), { ok: true, errors: [] });
  const at = (role, max_price_minor) => people(1, role, { min_group: 2, max_price_minor });
  assert.equal(settle(offer, [...at("healer", 80), ...at("tank", 100), ...at("tank", 100)]).price_minor, 80);
  // The healer won't pay £1.00, so with two people there is no healer and no deal.
  assert.equal(settle(offer, [...at("healer", 80), ...at("tank", 100)]).outcome, "NO_DEAL");
});

test("offers, approvals and pledges have a price and a role exactly when the offer does", async () => {
  const bad = (change) => validateOffer({ ...raid, ...change }).ok;
  assert.equal(bad({}), true);
  assert.equal(bad({ currency: "GBP" }), false, "a currency without prices");
  assert.equal(bad({ tiers: [{ min_group: 40, price_minor: 1 }] }), false, "prices without a currency");
  assert.equal(bad({ tiers: [], currency: "GBP" }), false);
  assert.equal(bad({ needs: [{ role: "bard", min: 1 }] }), false, "a need for a role that isn't listed");
  assert.equal(bad({ needs: [{ role: "healer", min: 1 }, { role: "healer", min: 2 }] }), false, "the same need twice");
  assert.equal(bad({ roles: undefined }), false, "needs without roles");
  assert.equal(bad({ roles: [ROLES[0], ROLES[0]], needs: undefined }), false, "the same role twice");
  assert.equal(bad({ roles: [{ id: "size", name: "Size" }], needs: undefined }), false);

  const [healer] = people(1, "healer");
  assert.equal(approvalProblem(healer, raid), null);
  assert.equal(approvalProblem({ ...healer, max_price_minor: 1 }, raid), "malformed");
  assert.equal(approvalProblem({ ...healer, role: undefined }, raid), "unknown_role");
  assert.equal(approvalProblem({ ...healer, role: "bard" }, raid), "unknown_role");
  assert.equal(approvalProblem({ ...healer, needs: [{ role: "bard", min: 1 }] }, raid), "unknown_role");
  const { roles, needs, ...plain } = raid;
  assert.equal(approvalProblem(healer, plain), "unknown_role", "a role where the offer has none");

  const pledge = { package_id: "raid", signer: "p", min_group: 1, role: "healer" };
  assert.equal(pledgeProblem(pledge, raid), null);
  assert.equal(pledgeProblem({ ...pledge, band_max_minor: 5 }, raid), "malformed");
  assert.equal(projectFromPledges({ ...raid, min_group: 1, needs: undefined }, [pledge, { ...pledge, signer: "q", role: "bard" }]).size, 1);

  const signed = await signRecord(raid, await generateIdentity());
  assert.deepEqual(validateRecord(signed), { ok: true, errors: [] });
  assert.equal(validateRecord({ ...signed, starts_at: EXPIRES }).ok, false, "the record stays closed");
  assert.throws(() => settleTrace(raid, []), /settleRounds/);
});

test("signed: a forged role, a missing price and a price nobody asked for don't count", async () => {
  const offer = await signRecord({ ...raid, min_group: 2, needs: [{ role: "healer", min: 1 }] }, await generateIdentity());
  const entry = async (fields) => ({ received_at: "2029-06-01T00:00:00Z", record: await signRecord({
    type: "accord.approval", version: "0.1", coalition_id: "c", offer_id: offer.offer_id, expires_at: EXPIRES, min_group: 2, ...fields,
  }, await generateIdentity()) });
  const good = [await entry({ role: "healer" }), await entry({ role: "tank" })];
  const honest = await verifyAndSettle(offer, good, { coalitionId: "c" });
  assert.equal(honest.outcome, "SETTLED");
  assert.equal(honest.price_minor, null);
  const forged = { ...good[1], record: { ...good[1].record, role: "healer" } };
  const result = await verifyAndSettle(offer, [...good, forged, await entry({ role: "healer", max_price_minor: 5 }), await entry({})], { coalitionId: "c" });
  assert.equal(result.inputs_hash, honest.inputs_hash);
  assert.deepEqual(result.rejected.map((r) => r.reason).sort(), ["bad_signature", "malformed", "unknown_role"]);
});

// ---- Every subset, compared with the rule --------------------------------------------

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Does this exact group meet the offer's minimums and every member's conditions? */
function works(offer, group) {
  const count = (role) => group.filter((a) => a.role === role).length;
  const met = (needs) => (needs || []).every((need) => count(need.role) >= need.min);
  const price = offer.tiers ? tierPrice(offer, group.length) : 0;
  return group.length >= offer.min_group && met(offer.needs) &&
    group.every((a) => a.min_group <= group.length && met(a.needs) && (!offer.tiers || a.max_price_minor >= price));
}

test("property: there is exactly one largest group, and settle() finds it (4,000 groups, every subset)", () => {
  let settled = 0;
  for (let seed = 1; seed <= 4000; seed++) {
    const r = rng(seed);
    const int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
    const role = () => ROLES[int(0, 2)].id;
    const min = int(1, 4);
    const offer = { ...raid, min_group: min, needs: r() < 0.5 ? [{ role: role(), min: int(1, 2) }] : undefined };
    if (seed % 2) Object.assign(offer, { currency: "GBP", tiers: [{ min_group: min, price_minor: 100 }, { min_group: min + int(1, 3), price_minor: int(60, 90) }] });
    assert.ok(validateOffer(offer).ok, `seed ${seed}`);
    const group = Array.from({ length: int(1, 9) }, (_, i) => ({
      signer: `s${i}`, role: role(), min_group: int(1, 7), needs: r() < 0.4 ? [{ role: role(), min: int(1, 3) }] : undefined,
      ...(offer.tiers ? { max_price_minor: int(55, 120) } : {}),
    }));
    let best = [];
    let ties = 0;
    for (let bits = 1; bits < 1 << group.length; bits++) {
      const some = group.filter((_, i) => (bits >> i) & 1);
      if (some.length < best.length || !works(offer, some)) continue;
      ties = some.length === best.length ? ties + 1 : 1;
      best = some;
    }
    const result = settle(offer, group);
    assert.deepEqual(result.included, best.map((a) => a.signer).sort(), `seed ${seed}`);
    assert.deepEqual(settle(offer, [...group].reverse()), result, `seed ${seed}: order`);
    if (best.length) {
      settled++;
      assert.equal(ties, 1, `seed ${seed}: one largest group`);
      assert.equal(result.price_minor, offer.tiers ? tierPrice(offer, best.length) : null, `seed ${seed}`);
    }
  }
  assert.ok(settled > 800, `plenty of groups settle (${settled})`);
});
