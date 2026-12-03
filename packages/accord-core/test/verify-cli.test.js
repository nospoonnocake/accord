// The command-line verifier (examples/verify-coalition.mjs) against a relay that lies.
// A local server plays the relay, signs everything it publishes, and adds an approval
// lifted from another street, so its log, acks and settlement all agree with each other.

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { canonicalize, generateIdentity, sha256, signRecord, verifyAndSettle } from "../src/index.js";

const CLI = fileURLToPath(new URL("../examples/verify-coalition.mjs", import.meta.url));
const EXPIRES = "2030-01-01T00:00:00Z";
const AT = "2029-12-01T12:00:00Z";
const STREET = "street_a-0001";

/** Publish 19 approvals for STREET plus one for `lastStreet`, settled as if all 20 count; run the CLI on it. */
async function verifyStreet(lastStreet) {
  const relay = await generateIdentity();
  const offer = await signRecord({
    type: "accord.offer", version: "0.1", offer_id: "offer-1",
    supplier: { name: "Test Supplier", origin: "https://supplier.example" }, package: { id: "solar" }, currency: "GBP",
    tiers: [{ min_group: 15, price_minor: 890000 }, { min_group: 20, price_minor: 850000 }], min_group: 15, expires_at: EXPIRES,
  }, await generateIdentity());
  const records = [offer];
  for (let i = 0; i < 20; i++) {
    records.push(await signRecord({
      type: "accord.approval", version: "0.1", coalition_id: i < 19 ? STREET : lastStreet,
      offer_id: offer.offer_id, expires_at: EXPIRES, max_price_minor: 890000, min_group: 15,
    }, await generateIdentity()));
  }
  const entries = await Promise.all(records.map(async (record, i) => ({
    seq: i + 1, record, received_at: AT,
    ack: await signRecord({
      type: "accord.ack", version: "0.1", coalition_id: STREET, seq: i + 1,
      record_hash: await sha256(canonicalize(record)), received_at: AT,
    }, relay),
  })));
  // The lie: settle as if every approval had been signed for the same street.
  const honest = await verifyAndSettle(offer, entries.slice(1, 20));
  const used = records.slice(1).sort((a, b) => (a.signer < b.signer ? -1 : 1));
  const settlement = await signRecord({
    type: "accord.settlement", version: "0.1", coalition_id: STREET, offer_id: offer.offer_id,
    outcome: "SETTLED", size: 20, price_minor: 850000, included: used.map((a) => a.signer),
    inputs_hash: await sha256(canonicalize({ offer, approvals: used })), deadline: "expiry", settled_at: AT,
  }, relay);
  assert.equal(honest.size, 19);

  const server = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url.endsWith("/log") ? { entries, settlements: [settlement] } : { relay_signer: relay.id }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const child = spawn(process.execPath, [CLI, STREET, `http://127.0.0.1:${server.address().port}`]);
    let output = "";
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    const code = await new Promise((resolve) => child.on("close", resolve));
    return { code, output };
  } finally {
    server.close();
  }
}

test("verify-coalition: 20 approvals for this street verify", async () => {
  const { code, output } = await verifyStreet(STREET);
  assert.equal(code, 0, output);
  assert.match(output, /Verified\./);
});

test("verify-coalition: a relay that counts another street's approval is caught", async () => {
  const { code, output } = await verifyStreet("street_b-0001");
  assert.equal(code, 1, output);
  assert.match(output, /FAIL {2}19 of 20 approvals are valid and signed for this coalition/);
  assert.match(output, /FAIL {2}recomputed SETTLED, 19 at 890000/);
});
