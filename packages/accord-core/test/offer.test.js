// Offer identity and trust (protocol/semantics.md, R10): verifyOffer and offerHash.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  canonicalize,
  generateIdentity,
  offerHash,
  sha256,
  signRecord,
  unsignedPart,
  verifyAndSettle,
  verifyOffer,
} from "../src/index.js";

const PUBLISHED = JSON.parse(await readFile(new URL("../../../protocol/examples/offer-supplier-a.signed.json", import.meta.url), "utf8"));
const HARBOURLIGHT = PUBLISHED.signer;
const BEFORE_EXPIRY = "2026-12-01T12:00:00Z";
const AFTER_EXPIRY = "2027-02-01T00:00:00Z";
const codes = (result) => result.problems.map((p) => p.code).sort();

const supplier = await generateIdentity();
const terms = {
  type: "accord.offer",
  version: "0.1",
  offer_id: "offer-test-0001",
  supplier: { name: "Test Supplier (simulated)", origin: "https://supplier.example" },
  package: { id: "solar-4kw-battery-5kwh", description: "Test package" },
  currency: "GBP",
  tiers: [{ min_group: 20, price_minor: 850000 }, { min_group: 15, price_minor: 890000 }],
  min_group: 15,
  issued_at: "2026-11-29T13:00:00Z",
  expires_at: "2027-01-31T23:59:00Z",
};
const approveNow = { trustedSigners: [supplier.id], purpose: "approve", now: BEFORE_EXPIRY };

test("the published Harbourlight offer verifies against its pinned signer", async () => {
  const result = await verifyOffer(PUBLISHED, { trustedSigners: [HARBOURLIGHT], purpose: "approve", now: BEFORE_EXPIRY });
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  assert.equal(result.offer_id, "offer-supplier-a-0002");
  assert.equal(result.signer, HARBOURLIGHT);
});

test("the offer hash covers the complete signed record, signature included", async () => {
  const hash = await offerHash(PUBLISHED);
  assert.equal(hash, await sha256(canonicalize(PUBLISHED)));
  assert.notEqual(hash, await sha256(canonicalize(unsignedPart(PUBLISHED))));
  assert.match(hash, /^[A-Za-z0-9_-]{43}$/);
  // Key order and formatting don't change it: it's the canonical form that's hashed.
  const reordered = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(PUBLISHED).reverse())));
  assert.equal(await offerHash(reordered), hash);
  assert.equal((await verifyOffer(PUBLISHED, { trustedSigners: [HARBOURLIGHT], purpose: "verify" })).hash, hash);
});

test("an altered offer fails its signature and gets a different hash", async () => {
  const altered = structuredClone(PUBLISHED);
  altered.tiers[0].price_minor = 800000;
  const result = await verifyOffer(altered, { trustedSigners: [HARBOURLIGHT], purpose: "approve", now: BEFORE_EXPIRY });
  assert.equal(result.ok, false);
  assert.deepEqual(codes(result), ["bad_signature"]);
  assert.notEqual(result.hash, await offerHash(PUBLISHED));
});

test("an offer whose supplier origin was rewritten no longer verifies", async () => {
  const moved = structuredClone(PUBLISHED);
  moved.supplier.origin = "http://localhost:8082";
  assert.deepEqual(codes(await verifyOffer(moved, { trustedSigners: [HARBOURLIGHT], purpose: "verify" })), ["bad_signature"]);
});

test("a validly signed offer from an untrusted key is refused", async () => {
  const stranger = await generateIdentity();
  const offer = await signRecord(terms, stranger);
  const result = await verifyOffer(offer, approveNow);
  assert.deepEqual(codes(result), ["untrusted_signer"]);
});

test("an unsigned offer is refused", async () => {
  const unsigned = { ...unsignedPart(PUBLISHED), signature: null };
  const result = await verifyOffer(unsigned, { trustedSigners: [HARBOURLIGHT], purpose: "verify" });
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("unsigned"));
  assert.ok(result.hash, "an unsigned record still gets a hash, so a page can show the mismatch");
});

test("an expired offer can't be approved but still verifies a deal settled on time", async () => {
  const offer = await signRecord(terms, supplier);
  assert.deepEqual(codes(await verifyOffer(offer, { ...approveNow, now: AFTER_EXPIRY })), ["expired"]);
  assert.equal((await verifyOffer(offer, { ...approveNow, now: new Date(BEFORE_EXPIRY) })).ok, true);
  assert.equal((await verifyOffer(offer, { trustedSigners: [supplier.id], purpose: "verify" })).ok, true);

  // Historical settlement uses the recorded received_at times, not the clock.
  const entries = [];
  for (let i = 0; i < 20; i++) {
    const household = await generateIdentity();
    const record = await signRecord({
      type: "accord.approval", version: "0.1", coalition_id: "demo-offer-test", offer_id: offer.offer_id,
      expires_at: offer.expires_at, max_price_minor: 850000, min_group: 20,
    }, household);
    entries.push({ record, received_at: "2027-01-30T10:00:00Z" });
  }
  const settled = await verifyAndSettle(offer, entries);
  assert.equal(settled.outcome, "SETTLED");
  assert.equal(settled.size, 20);
  assert.equal(settled.inputs_hash.length, 43);
});

test("expiry is inclusive: an approval at the exact deadline is still on time", async () => {
  const offer = await signRecord(terms, supplier);
  assert.equal((await verifyOffer(offer, { ...approveNow, now: offer.expires_at })).ok, true);
});

test("re-signing the same terms gives a valid offer with a different hash", async () => {
  const first = await signRecord(terms, supplier);
  const second = await signRecord(terms, supplier);
  const a = await verifyOffer(first, approveNow);
  const b = await verifyOffer(second, approveNow);
  assert.equal(a.ok && b.ok, true);
  assert.notEqual(a.hash, b.hash, "P-256 signatures are randomised, so a re-signed offer is a new record");
});

test("a different offer under the same offer_id, signed by the same trusted key, has a different hash", async () => {
  const shown = await signRecord(terms, supplier);
  const swapped = await signRecord({ ...terms, tiers: [{ min_group: 20, price_minor: 900000 }, { min_group: 15, price_minor: 950000 }] }, supplier);
  const a = await verifyOffer(shown, approveNow);
  const b = await verifyOffer(swapped, approveNow);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true, "each verifies on its own; only the hash comparison catches the swap");
  assert.equal(a.offer_id, b.offer_id);
  assert.notEqual(a.hash, b.hash);
});

test("structural and canonical problems are reported, never thrown", async () => {
  const rising = await signRecord({ ...terms, tiers: [{ min_group: 20, price_minor: 950000 }, { min_group: 15, price_minor: 890000 }] }, supplier);
  assert.ok(codes(await verifyOffer(rising, approveNow)).includes("invalid_offer"));

  const extra = { ...structuredClone(PUBLISHED), address: "1 High Street" };
  assert.ok(codes(await verifyOffer(extra, { trustedSigners: [HARBOURLIGHT], purpose: "verify" })).includes("schema"));

  const float = structuredClone(PUBLISHED);
  float.tiers[0].price_minor = 8500.5;
  const result = await verifyOffer(float, { trustedSigners: [HARBOURLIGHT], purpose: "verify" });
  assert.equal(result.hash, null);
  assert.ok(codes(result).includes("not_canonical"));

  for (const junk of [null, "offer", [], 42]) {
    const r = await verifyOffer(junk, { trustedSigners: [HARBOURLIGHT], purpose: "approve" });
    assert.equal(r.ok, false);
  }
});

test("caller errors throw: no trusted signers, or an unknown purpose", async () => {
  await assert.rejects(verifyOffer(PUBLISHED, { purpose: "verify" }), TypeError);
  await assert.rejects(verifyOffer(PUBLISHED, { trustedSigners: [], purpose: "verify" }), TypeError);
  await assert.rejects(verifyOffer(PUBLISHED, { trustedSigners: [HARBOURLIGHT] }), TypeError);
  await assert.rejects(verifyOffer(PUBLISHED, { trustedSigners: [HARBOURLIGHT], purpose: "show" }), TypeError);
});
