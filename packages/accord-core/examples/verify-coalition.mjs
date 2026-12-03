// Independently verify a settled coalition from a relay's public log.
//
//   node packages/accord-core/examples/verify-coalition.mjs <coalition id> [relay base URL]
//
// The relay is only a source of records. This script checks every signature and the relay's
// acknowledgements, recomputes the settlement with accord-core, and compares it with the
// relay's signed settlement. Exit code 0 means verified.

import { canonicalize, sha256, verifyAndSettle, verifyRecord } from "../src/index.js";

const [id, base = "https://accord-relay.accord-relay.workers.dev"] = process.argv.slice(2);
if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
  console.error("Usage: node verify-coalition.mjs <coalition id> [relay base URL]");
  process.exit(2);
}

async function get(path) {
  const response = await fetch(`${base}/v0/coalitions/${encodeURIComponent(id)}${path}`);
  if (!response.ok) throw new Error(`${path || "/"}: HTTP ${response.status}`);
  return response.json();
}

const [summary, log] = await Promise.all([get(""), get("/log")]);
const relaySigner = summary.relay_signer;
let ok = true;
const report = (pass, text) => { console.log(`${pass ? "ok" : "FAIL"}  ${text}`); ok &&= pass; };

for (const offer of log.entries.filter((e) => e.record.type === "accord.offer").map((e) => e.record)) {
  console.log(`\nOffer ${offer.offer_id} from ${offer.supplier.name}`);
  report(await verifyRecord(offer), `offer signature (supplier key ${offer.signer})`);

  const entries = log.entries.filter(({ record }) => ["accord.approval", "accord.withdrawal"].includes(record.type) && record.offer_id === offer.offer_id);
  let acksOk = true;
  for (const { record, received_at, seq, ack } of entries) {
    acksOk &&= ack.signer === relaySigner && ack.coalition_id === id && ack.seq === seq && ack.received_at === received_at &&
      ack.record_hash === (await sha256(canonicalize(record))) && (await verifyRecord(ack));
  }
  report(acksOk, `${entries.length} approvals and withdrawals match the relay's signed acknowledgements`);

  const computed = await verifyAndSettle(offer, entries.map(({ record, received_at }) => ({ record, received_at })), { coalitionId: id });
  if (computed.outcome === "INVALID_OFFER") {
    report(false, `the offer is invalid: ${computed.errors.join("; ")}`);
    continue;
  }
  // Withdrawn and replayed approvals are valid records that no longer count; anything else is a fault.
  const superseded = computed.rejected.filter((r) => ["withdrawn", "replayed"].includes(r.reason)).length;
  const faulty = computed.rejected.length - superseded;
  report(faulty === 0, `${entries.length - faulty} of ${entries.length} records are valid and signed for this coalition${superseded ? ` (${superseded} withdrawn or replaced)` : ""}`);

  const published = log.settlements.find((s) => s.offer_id === offer.offer_id);
  if (!published) {
    console.log(`      not settled yet (expires ${offer.expires_at}); recomputed so far: ${computed.outcome} ${computed.size}`);
    continue;
  }
  report(published.signer === relaySigner && published.coalition_id === id && (await verifyRecord(published)), "settlement for this coalition signed by the relay");
  const same = ["outcome", "size", "price_minor", "inputs_hash"].every((k) => computed[k] === published[k]) &&
    canonicalize(computed.included) === canonicalize(published.included);
  report(same, `recomputed ${computed.outcome}, ${computed.size} at ${computed.price_minor} (minor units) matches the published settlement`);
}

console.log(ok ? "\nVerified." : "\nNOT verified.");
process.exit(ok ? 0 : 1);
