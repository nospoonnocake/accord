import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { generateIdentity, signRecord, validateRecord } from "../src/index.js";

const id = await generateIdentity();
const pledge = await signRecord({
  type: "accord.pledge", version: "0.1", coalition_id: "demo-1234abcd",
  package_id: "solar-4kw-battery-5kwh", band_max_minor: 860000, min_group: 20,
}, id);
const approval = await signRecord({
  type: "accord.approval", version: "0.1", coalition_id: "demo-1234abcd", offer_id: "offer-supplier-a-0002",
  expires_at: "2027-01-31T23:59:00Z", max_price_minor: 850000, min_group: 20, simulated: true, label: "Simulated household 1",
}, id);
const signedOffer = JSON.parse(await readFile(new URL("../../../protocol/examples/offer-supplier-a.signed.json", import.meta.url), "utf8"));

test("valid pledge, approval and the published signed offer pass", () => {
  for (const r of [pledge, approval, signedOffer]) assert.deepEqual(validateRecord(r), { ok: true, errors: [] });
});

test("relay-style ack and settlement pass", async () => {
  const ack = await signRecord({ type: "accord.ack", version: "0.1", coalition_id: "demo-1234abcd", seq: 3, record_hash: pledge.signer, received_at: "2026-11-29T15:00:00.123Z" }, id);
  const settlement = await signRecord({
    type: "accord.settlement", version: "0.1", coalition_id: "demo-1234abcd", offer_id: "offer-1",
    outcome: "NO_DEAL", size: 0, price_minor: null, included: [], inputs_hash: pledge.signer,
    deadline: "demo_close", settled_at: "2026-11-29T15:00:00Z",
  }, id);
  assert.equal(validateRecord(ack).ok, true, validateRecord(ack).errors.join("; "));
  assert.equal(validateRecord(settlement).ok, true, validateRecord(settlement).errors.join("; "));
});

test("an extra field is rejected (records are closed)", () => {
  const r = validateRecord({ ...pledge, address: "12 Harbour Row" });
  assert.equal(r.ok, false);
  assert.ok(r.errors.includes("$.address: not allowed"));
});

test("the private ceiling cannot ride along in an approval", () => {
  assert.equal(validateRecord({ ...approval, ceiling_minor: 913700 }).ok, false);
});

test("missing, wrong-typed and fractional fields are rejected", () => {
  const { min_group, ...noMin } = pledge;
  assert.ok(validateRecord(noMin).errors.includes("$.min_group: required"));
  assert.equal(validateRecord({ ...pledge, band_max_minor: "860000" }).ok, false);
  assert.equal(validateRecord({ ...pledge, band_max_minor: 8600.5 }).ok, false);
  assert.equal(validateRecord({ ...pledge, min_group: 0 }).ok, false);
});

test("wrong version, bad signature format and unknown type are rejected", () => {
  assert.equal(validateRecord({ ...pledge, version: "9" }).ok, false);
  assert.equal(validateRecord({ ...pledge, signature: "abc" }).ok, false);
  assert.equal(validateRecord({ ...pledge, type: "accord.bribe" }).ok, false);
  assert.equal(validateRecord(null).ok, false);
});

test("offer with too many tiers or a non-GBP currency is rejected", () => {
  const tiers = Array.from({ length: 11 }, (_, i) => ({ min_group: i + 1, price_minor: 900000 - i }));
  assert.equal(validateRecord({ ...signedOffer, tiers }).ok, false);
  assert.equal(validateRecord({ ...signedOffer, currency: "USD" }).ok, false);
});

test("times must be UTC ISO 8601", () => {
  assert.equal(validateRecord({ ...approval, expires_at: "31/01/2027" }).ok, false);
});
