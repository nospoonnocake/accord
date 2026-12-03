// Acceptance tests (protocol/semantics.md §4) and attack tests.
// Nothing here opens a browser: settlement runs from signed records alone, which is the
// "every household browser closed" condition.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generateIdentity,
  signRecord,
  verifyAndSettle,
  validateOffer,
  verifyRecord,
} from "../src/index.js";

const EXPIRES = "2026-12-05T09:00:00Z";
const ON_TIME = "2026-12-04T12:00:00Z";
const LATE = "2026-12-05T09:00:01Z";

async function signedOffer(supplier, tiers = [
  { min_group: 20, price_minor: 850000 },
  { min_group: 15, price_minor: 890000 },
]) {
  return signRecord({
    type: "accord.offer",
    version: "0.1",
    offer_id: "offer-1",
    supplier: { name: "Test Supplier", origin: "https://supplier.example" },
    package: { id: "solar-4kw-battery-5kwh" },
    currency: "GBP",
    tiers,
    min_group: Math.min(...tiers.map((t) => t.min_group)),
    expires_at: EXPIRES,
  }, supplier);
}

async function approval(household, offer, maxPrice, minGroup, receivedAt = ON_TIME, extra = {}) {
  const record = await signRecord({
    type: "accord.approval",
    version: "0.1",
    coalition_id: "demo-1",
    offer_id: offer.offer_id,
    expires_at: offer.expires_at,
    max_price_minor: maxPrice,
    min_group: minGroup,
    ...extra,
  }, household);
  return { record, received_at: receivedAt };
}

async function households(n) {
  return Promise.all(Array.from({ length: n }, () => generateIdentity()));
}

async function setup(specs) {
  const supplier = await generateIdentity();
  const offer = await signedOffer(supplier);
  const people = await households(specs.length);
  const entries = await Promise.all(specs.map(([max, min], i) => approval(people[i], offer, max, min)));
  return { offer, people, entries };
}

// ---- Frozen acceptance tests ------------------------------------------------------

test("frozen 1: 20 approvals at £8,500 settle at size 20, £8,500", async () => {
  const { offer, entries } = await setup(Array(20).fill([850000, 20]));
  const r = await verifyAndSettle(offer, entries);
  assert.equal(r.outcome, "SETTLED");
  assert.equal(r.size, 20);
  assert.equal(r.price_minor, 850000);
  assert.equal(r.included.length, 20);
});

test("frozen 2: 19 approvals authorising £8,900 settle at size 19, £8,900", async () => {
  const { offer, entries } = await setup(Array(19).fill([890000, 15]));
  const r = await verifyAndSettle(offer, entries);
  assert.equal(r.outcome, "SETTLED");
  assert.equal(r.size, 19);
  assert.equal(r.price_minor, 890000);
});

test("frozen 3: only 14 eligible at the fallback tier -> no deal", async () => {
  const { offer, entries } = await setup(Array(14).fill([890000, 15]));
  const r = await verifyAndSettle(offer, entries);
  assert.equal(r.outcome, "NO_DEAL");
  assert.deepEqual(r.included, []);
});

// ---- Worked examples from §1a ------------------------------------------------------

test("worked example: of 19, 5 authorised only £8,500 -> no deal", async () => {
  const specs = [...Array(5).fill([850000, 15]), ...Array(14).fill([890000, 15])];
  const { offer, entries } = await setup(specs);
  const r = await verifyAndSettle(offer, entries);
  assert.equal(r.outcome, "NO_DEAL");
});

test("worked example: all 19 can pay £8,900 but each requires 20 -> no deal", async () => {
  const { offer, entries } = await setup(Array(19).fill([890000, 20]));
  const r = await verifyAndSettle(offer, entries);
  assert.equal(r.outcome, "NO_DEAL");
});

test("everyone who qualifies at the winning size is included", async () => {
  // 18 can pay £8,900; 2 more can pay only £8,500. At 20 the price is £8,500 and all 20 qualify.
  const specs = [...Array(18).fill([890000, 15]), ...Array(2).fill([850000, 15])];
  const { offer, entries } = await setup(specs);
  const r = await verifyAndSettle(offer, entries);
  assert.equal(r.outcome, "SETTLED");
  assert.equal(r.size, 20);
  assert.equal(r.price_minor, 850000);
});

// ---- Attack tests ----------------------------------------------------------------

test("replayed approval leaves the count unchanged (19 stays 19)", async () => {
  const { offer, entries } = await setup(Array(19).fill([850000, 20]));
  const replayed = [...entries, entries[0], entries[0]];
  const r = await verifyAndSettle(offer, replayed);
  assert.equal(r.outcome, "NO_DEAL", "a replay must not make 19 look like 20 or 21");
});

test("forged approval (tampered after signing) is rejected", async () => {
  const { offer, entries } = await setup(Array(20).fill([850000, 20]));
  entries[0] = { ...entries[0], record: { ...entries[0].record, max_price_minor: 999999 } };
  const r = await verifyAndSettle(offer, entries);
  assert.deepEqual(r.rejected, [{ index: 0, reason: "bad_signature" }]);
  assert.equal(r.outcome, "NO_DEAL", "19 valid approvals requiring 20 cannot settle");
});

test("signer field swapped to another household's id is rejected", async () => {
  const { offer, entries } = await setup(Array(2).fill([850000, 20]));
  const stolen = { ...entries[0].record, signer: entries[1].record.signer };
  assert.equal(await verifyRecord(stolen), false);
});

test("approval received after expiry is rejected", async () => {
  const { offer, people, entries } = await setup(Array(19).fill([850000, 20]));
  const late = await approval(await generateIdentity(), offer, 850000, 20, LATE);
  const r = await verifyAndSettle(offer, [...entries, late]);
  assert.equal(r.outcome, "NO_DEAL");
  assert.deepEqual(r.rejected, [{ index: 19, reason: "late" }]);
  assert.ok(people.length === 19);
});

test("approval for a different offer is rejected", async () => {
  const { offer, entries } = await setup(Array(20).fill([850000, 20]));
  const other = await approval(await generateIdentity(), { ...offer, offer_id: "offer-2" }, 850000, 20);
  const r = await verifyAndSettle(offer, [...entries.slice(1), other]);
  assert.equal(r.outcome, "NO_DEAL");
  assert.deepEqual(r.rejected, [{ index: 19, reason: "wrong_offer" }]);
});

test("a later approval from the same household replaces its earlier one", async () => {
  const { offer, people, entries } = await setup(Array(20).fill([850000, 20]));
  const changed = await approval(people[0], offer, 850000, 25, "2026-12-04T13:00:00Z");
  const r = await verifyAndSettle(offer, [...entries, changed]);
  assert.equal(r.outcome, "NO_DEAL", "household 0 now requires 25, so 20 cannot settle");
});

test("offer whose price rises with group size is rejected", async () => {
  const rising = await signedOffer(await generateIdentity(), [
    { min_group: 20, price_minor: 900000 },
    { min_group: 15, price_minor: 890000 },
  ]);
  assert.equal(validateOffer(rising).ok, false);
  const r = await verifyAndSettle(rising, []);
  assert.equal(r.outcome, "INVALID_OFFER");
});

test("offer tampered after the supplier signed it is rejected", async () => {
  const { offer, entries } = await setup(Array(20).fill([850000, 20]));
  const tampered = { ...offer, tiers: [{ min_group: 20, price_minor: 100 }, { min_group: 15, price_minor: 890000 }] };
  const r = await verifyAndSettle(tampered, entries);
  assert.equal(r.outcome, "INVALID_OFFER");
});

test("a signed offer with a field the schema doesn't allow is refused", async () => {
  const { offer, entries } = await setup(Array(20).fill([850000, 20]));
  const { signer, signer_key, signature, ...body } = offer;
  const extra = await signRecord({ ...body, coalition_id: "demo-1" }, await generateIdentity());
  assert.equal(await verifyRecord(extra), true);
  const r = await verifyAndSettle(extra, entries);
  assert.equal(r.outcome, "INVALID_OFFER");
  assert.deepEqual(r.errors, ["$.coalition_id: not allowed"]);
});

test("an unsigned offer settles only when its signature isn't required", async () => {
  const { offer, entries } = await setup(Array(20).fill([850000, 20]));
  const { signer, signer_key, signature, ...body } = offer;
  assert.equal((await verifyAndSettle(body, entries)).outcome, "INVALID_OFFER");
  assert.equal((await verifyAndSettle(body, entries, { requireOfferSignature: false })).outcome, "SETTLED");
  const extra = { ...body, coalition_id: "demo-1" };
  assert.equal((await verifyAndSettle(extra, entries, { requireOfferSignature: false })).outcome, "INVALID_OFFER");
});

test("a signed approval carrying an extra field doesn't count", async () => {
  const { offer, entries } = await setup(Array(19).fill([850000, 20]));
  const extra = await approval(await generateIdentity(), offer, 850000, 20, ON_TIME, { address: "12 Harbour Row" });
  assert.equal(await verifyRecord(extra.record), true);
  const r = await verifyAndSettle(offer, [...entries, extra]);
  assert.equal(r.outcome, "NO_DEAL");
  assert.deepEqual(r.rejected, [{ index: 19, reason: "malformed" }]);
});

test("an approval signed for another coalition can't turn 19 into 20", async () => {
  const { offer, people, entries } = await setup(Array(19).fill([890000, 15]));
  const foreign = await approval(await generateIdentity(), offer, 890000, 15, ON_TIME, { coalition_id: "demo-2" });
  const r = await verifyAndSettle(offer, [...entries, foreign], { coalitionId: "demo-1" });
  assert.equal(r.size, 19);
  assert.equal(r.price_minor, 890000);
  assert.deepEqual(r.rejected, [{ index: 19, reason: "wrong_coalition" }]);

  // Nor can a household's approval elsewhere replace the one it gave here.
  const elsewhere = await approval(people[0], offer, 850000, 20, ON_TIME, { coalition_id: "demo-2" });
  assert.equal((await verifyAndSettle(offer, [...entries, elsewhere], { coalitionId: "demo-1" })).size, 19);

  // Without a coalitionId the mixture is refused, whatever order it arrives in.
  for (const log of [[...entries, foreign], [foreign, ...entries], [...entries, elsewhere]]) {
    assert.equal((await verifyAndSettle(offer, log)).outcome, "MIXED_COALITIONS");
  }
});

// ---- Determinism ---------------------------------------------------------------

test("same inputs in any order give the same result and inputs_hash", async () => {
  const { offer, entries } = await setup(Array(20).fill([850000, 20]));
  const a = await verifyAndSettle(offer, entries);
  const b = await verifyAndSettle(offer, [...entries].reverse());
  assert.deepEqual(
    { outcome: a.outcome, size: a.size, price: a.price_minor, included: a.included, hash: a.inputs_hash },
    { outcome: b.outcome, size: b.size, price: b.price_minor, included: b.included, hash: b.inputs_hash },
  );
});

// ---- Withdrawing and changing terms (R2, R2a) ---------------------------------------

async function withdrawal(household, offer, receivedAt = ON_TIME, extra = {}) {
  const record = await signRecord({ type: "accord.withdrawal", version: "0.1", coalition_id: "demo-1", offer_id: offer.offer_id, ...extra }, household);
  return { record, received_at: receivedAt };
}

/** A second valid signature for the same record, made without the private key: (r, n - s). */
function resign(entry) {
  const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
  const bytes = Buffer.from(entry.record.signature, "base64url");
  const s = BigInt(`0x${bytes.subarray(32).toString("hex")}`);
  const flipped = Buffer.from((n - s).toString(16).padStart(64, "0"), "hex");
  return { ...entry, record: { ...entry.record, signature: Buffer.concat([bytes.subarray(0, 32), flipped]).toString("base64url") } };
}

test("a withdrawal takes the household out, wherever it is in the log", async () => {
  const { offer, people, entries } = await setup(Array(20).fill([890000, 15]));
  const left = await withdrawal(people[0], offer);
  for (const log of [[...entries, left], [left, ...entries]]) {
    const r = await verifyAndSettle(offer, log, { coalitionId: "demo-1" });
    assert.equal(r.outcome, "SETTLED");
    assert.equal(r.size, 19);
    assert.equal(r.price_minor, 890000);
    assert.ok(!r.included.includes(people[0].id));
    assert.deepEqual(r.rejected.map((x) => x.reason), ["withdrawn"]);
  }
  const without = await verifyAndSettle(offer, entries.slice(1), { coalitionId: "demo-1" });
  assert.equal((await verifyAndSettle(offer, [...entries, left], { coalitionId: "demo-1" })).inputs_hash, without.inputs_hash);
});

test("nobody can undo a withdrawal with the old approval, even under a rewritten signature", async () => {
  const { offer, people, entries } = await setup(Array(20).fill([890000, 15]));
  const copy = resign(entries[0]);
  assert.ok(await verifyRecord(copy.record), "the rewritten signature is valid, so this is a real attack");
  assert.notEqual(copy.record.signature, entries[0].record.signature);
  const r = await verifyAndSettle(offer, [...entries, await withdrawal(people[0], offer), entries[0], copy], { coalitionId: "demo-1" });
  assert.equal(r.size, 19);
});

test("nobody can bring back replaced terms with a copy of the old approval", async () => {
  const { offer, people, entries } = await setup(Array(20).fill([890000, 15]));
  const strict = await approval(people[0], offer, 850000, 25);
  for (const copy of [entries[0], resign(entries[0])]) {
    const r = await verifyAndSettle(offer, [...entries, strict, copy], { coalitionId: "demo-1" });
    assert.equal(r.size, 19, "household 0's latest terms need a group of 25");
    assert.deepEqual(r.rejected, [{ index: 21, reason: "replayed" }]);
  }
  const back = await approval(people[0], offer, 890000, 15, ON_TIME, { revision: 2 });
  assert.equal((await verifyAndSettle(offer, [...entries, strict, back], { coalitionId: "demo-1" })).size, 20);
});

test("a withdrawal that is late, forged, for another offer or for another group changes nothing", async () => {
  const { offer, people, entries } = await setup(Array(20).fill([850000, 20]));
  const stranger = await withdrawal(await generateIdentity(), offer);
  const forged = { ...stranger, record: { ...stranger.record, signer: people[0].id } };
  const cases = [
    [await withdrawal(people[0], offer, LATE), "late"],
    [forged, "bad_signature"],
    [await withdrawal(people[0], offer, ON_TIME, { offer_id: "offer-2" }), "wrong_offer"],
    [await withdrawal(people[0], offer, ON_TIME, { coalition_id: "demo-2" }), "wrong_coalition"],
  ];
  for (const [entry, reason] of cases) {
    const r = await verifyAndSettle(offer, [...entries, entry], { coalitionId: "demo-1" });
    assert.equal(r.size, 20, reason);
    assert.deepEqual(r.rejected, [{ index: 20, reason }]);
  }
});
