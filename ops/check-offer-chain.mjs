// Check the signed-offer chain end to end, with no browser and no model
// (protocol/semantics.md, R10): the offer the supplier site publishes is the offer a relay
// street uses, the one a household approves, the one its receipt names, and the one the
// public log recomputes to the same settlement. Creates one demo street on the relay.
//
// Usage: node ops/check-offer-chain.mjs            the deployed supplier site's offer.json
//        node ops/check-offer-chain.mjs --local    this checkout's sites/suppliers/supplier-a/offer.json
//   Both use the live relay (https://accord-relay.accord-relay.workers.dev).

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalize, generateIdentity, offerHash, sha256, signRecord, verifyAndSettle, verifyOffer, verifyRecord,
} from "../packages/accord-core/src/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCAL = process.argv.includes("--local");
const SUPPLIER = "https://accord-supplier-a.pages.dev";
const RELAY = "https://accord-relay.accord-relay.workers.dev/v0";
// The household pins the same key (sites/household/trusted-offer.js), as does the relay's
// SUPPLIER_IDS.
const LUMENFOLD = "MlGN3JTP71Vbjva4BNu83Ftwg1I607Hb8HaAoK4arK4";

let failed = false;
const check = (ok, msg, detail) => {
  console.log(`${ok ? "ok" : "not ok"} - ${msg}`);
  if (!ok) {
    failed = true;
    if (detail !== undefined) console.log(`    ${JSON.stringify(detail)}`);
    if (process.env.GITHUB_ACTIONS) console.log(`::error::${msg}`);
  }
  return ok;
};

async function relay(route, method = "GET", body) {
  const response = await fetch(RELAY + route, {
    method, cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${method} ${route} answered ${response.status}: ${JSON.stringify(data)}`);
  return data;
}

async function submit(street, record) {
  const { ack } = await relay(`/coalitions/${encodeURIComponent(street.coalition_id)}/records`, "POST", { record });
  return ack && ack.signer === street.relay_signer && ack.record_hash === await sha256(canonicalize(record)) &&
    await verifyRecord(ack);
}

try {
  // 1. Discovery: the supplier's published offer.
  const source = LOCAL ? "this checkout" : SUPPLIER;
  const published = LOCAL
    ? JSON.parse(await readFile(path.join(ROOT, "sites", "suppliers", "supplier-a", "offer.json"), "utf8"))
    : await (await fetch(`${SUPPLIER}/offer.json`, { cache: "no-store" })).json();
  const discovered = await verifyOffer(published, { trustedSigners: [LUMENFOLD], purpose: "approve" });
  check(discovered.ok, `discovered offer (${source}) is valid, unexpired and signed by the pinned key`, discovered.problems);
  const hash = discovered.hash;

  // 2. The street: the relay's copy must be the same record.
  const street = await relay("/demo-coalitions", "POST", {});
  const held = street.offers?.[0]?.offer;
  check(held && (await offerHash(held)) === hash, `the relay street (${street.coalition_id}) uses the same full offer hash`,
    { discovered: hash, relay: held && await offerHash(held) });

  // 3. Pledge and approve against the discovered offer, as the household page does.
  const me = await generateIdentity();
  const base = { version: "0.1", coalition_id: street.coalition_id };
  const pledge = await signRecord({ ...base, type: "accord.pledge", package_id: published.package.id,
    band_max_minor: 850000, min_group: 20 }, me);
  check(await submit(street, pledge), "pledge accepted with a valid relay acknowledgement");
  const approval = await signRecord({ ...base, type: "accord.approval", offer_id: published.offer_id,
    expires_at: published.expires_at, max_price_minor: 850000, min_group: 20 }, me);
  check(await submit(street, approval), "approval accepted with a valid relay acknowledgement");

  // 4. Settle and read the receipt.
  const route = `/coalitions/${encodeURIComponent(street.coalition_id)}`;
  await relay(`${route}/demo-close/${encodeURIComponent(published.offer_id)}`, "POST", {});
  const receipt = await relay(`${route}/receipts/${encodeURIComponent(published.offer_id)}/${encodeURIComponent(me.id)}`);
  check(receipt.offer_id === published.offer_id && receipt.included === true &&
    receipt.outcome === "SETTLED" && receipt.size === 20 && receipt.price_minor === 850000,
    "receipt names the discovered offer and includes this household: 20 at £8,500",
    { offer_id: receipt.offer_id, included: receipt.included, outcome: receipt.outcome, size: receipt.size, price: receipt.price_minor });

  // 5. Independent recomputation from the public log, using the discovered offer.
  const log = await relay(`${route}/log`);
  const settlement = log.settlements.find((s) => s.offer_id === published.offer_id);
  check(Boolean(settlement) && settlement.signer === street.relay_signer && await verifyRecord(settlement),
    "the published settlement is signed by the relay");
  const entries = log.entries.filter(({ record }) => record.type === "accord.approval" && record.offer_id === published.offer_id);
  const recomputed = await verifyAndSettle(published, entries, { coalitionId: street.coalition_id });
  check(recomputed.inputs_hash === settlement?.inputs_hash && recomputed.size === settlement?.size &&
    recomputed.price_minor === settlement?.price_minor,
    "recomputing the public log with the discovered offer reproduces the settlement and its inputs_hash",
    { recomputed: recomputed.inputs_hash, published: settlement?.inputs_hash });
  const historical = await verifyOffer(published, { trustedSigners: [LUMENFOLD], purpose: "verify" });
  check(historical.ok && historical.hash === hash, "the offer still verifies for checking this settlement later");
  console.log(`offer ${published.offer_id} · ${hash} · street ${street.coalition_id}`);
} catch (error) {
  check(false, `the chain could not be completed: ${error.message}`);
}
process.exit(failed ? 1 : 0);
