// End-to-end smoke test of the relay over HTTP, as the visitor-as-20th demo uses it.
// Usage: node relay/test/smoke.mjs [base URL]   (default http://127.0.0.1:8787)

import assert from "node:assert/strict";
import { generateIdentity, signRecord, validateRecord, verifyAndSettle, verifyRecord } from "../../packages/accord-core/src/index.js";

const BASE = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const ORIGIN = "http://127.0.0.1:8081";
let step = 0;
const ok = (msg) => console.log(`ok ${++step} - ${msg}`);

async function call(method, path, body, origin = ORIGIN) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Origin: origin },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, data: text ? JSON.parse(text) : null };
}

const created = await call("POST", "/v0/demo-coalitions");
assert.equal(created.status, 201, JSON.stringify(created.data));
const c = created.data;
const id = c.coalition_id;
const offerView = c.offers[0];
const offer = offerView.offer;
assert.equal(c.pledges.count, 19);
assert.equal(c.pledges.simulated, 19);
assert.equal(offerView.status, "provisional");
assert.equal(offerView.projection.size, 19);
assert.equal(offerView.projection.price_minor, 890000);
ok(`demo coalition ${id}: 19 simulated pledges, provisional at 19 for £8,900`);

const me = await generateIdentity();
const pledge = await signRecord({
  type: "accord.pledge", version: "0.1", coalition_id: id,
  package_id: offer.package.id, band_max_minor: 860000, min_group: 20,
}, me);
const p = await call("POST", `/v0/coalitions/${id}/records`, { record: pledge });
assert.equal(p.status, 201, JSON.stringify(p.data));
assert.ok(await verifyRecord(p.data.ack), "ack must be signed by the relay");
assert.ok(validateRecord(p.data.ack).ok, "ack must match its schema");
assert.equal(p.headers.get("access-control-allow-origin"), ORIGIN);
ok("visitor pledge accepted with a relay-signed ack");

let s = (await call("GET", `/v0/coalitions/${id}`)).data;
assert.equal(s.pledges.count, 20);
assert.equal(s.offers[0].projection.size, 20);
assert.equal(s.offers[0].projection.price_minor, 850000);
ok("projection moved to 20 households at £8,500");

const replay = await call("POST", `/v0/coalitions/${id}/records`, { record: pledge });
assert.equal(replay.status, 200);
assert.equal(replay.data.duplicate, true);
s = (await call("GET", `/v0/coalitions/${id}`)).data;
assert.equal(s.pledges.count, 20);
ok("replayed pledge is a duplicate; count stays 20");

const forged = await call("POST", `/v0/coalitions/${id}/records`, { record: { ...pledge, band_max_minor: 999999 } });
assert.equal(forged.status, 400);
assert.equal(forged.data.error, "bad_signature");
ok("tampered pledge rejected (bad_signature)");

const leaky = await signRecord({
  type: "accord.pledge", version: "0.1", coalition_id: id,
  package_id: offer.package.id, band_max_minor: 860000, min_group: 20, address: "12 Harbour Row",
}, await generateIdentity());
const shaped = await call("POST", `/v0/coalitions/${id}/records`, { record: leaky });
assert.equal(shaped.status, 400);
assert.equal(shaped.data.error, "schema");
assert.ok(shaped.data.details.includes("$.address: not allowed"));
ok("validly signed pledge with an extra field (an address) rejected by schema");

const approval = await signRecord({
  type: "accord.approval", version: "0.1", coalition_id: id,
  offer_id: offer.offer_id, expires_at: offer.expires_at, max_price_minor: 850000, min_group: 20,
}, me);
const a = await call("POST", `/v0/coalitions/${id}/records`, { record: approval });
assert.equal(a.status, 201, JSON.stringify(a.data));
ok("visitor approval accepted");

const init = await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } } });
assert.equal(init.data.result.protocolVersion, "2025-06-18");
const note = await call("POST", "/mcp", { jsonrpc: "2.0", method: "notifications/initialized" });
assert.equal(note.status, 202);
const tools = (await call("POST", "/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" })).data.result.tools.map((t) => t.name);
assert.deepEqual(tools.sort(), ["get_coalition", "get_receipt", "get_settlement"]);
const view = (await call("POST", "/mcp", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_coalition", arguments: { coalition_id: id } } })).data.result.structuredContent;
assert.equal(view.households_pledged, 20);
assert.equal(view.offers[0].projected_price_minor, 850000);
ok("MCP is read-only (3 tools, no write) and reports 20 at £8,500");

const settled = await call("POST", `/v0/coalitions/${id}/demo-close/${offer.offer_id}`);
assert.equal(settled.status, 200, JSON.stringify(settled.data));
assert.equal(settled.data.outcome, "SETTLED");
assert.equal(settled.data.size, 20);
assert.equal(settled.data.price_minor, 850000);
assert.ok(settled.data.included.includes(me.id));
assert.ok(await verifyRecord(settled.data), "settlement must be signed by the relay");
assert.ok(validateRecord(settled.data).ok, "settlement must match its schema");
ok("demo close settles 20 at £8,500, visitor included, relay-signed");

const log = (await call("GET", `/v0/coalitions/${id}/log`, undefined, "https://example.org")).data;
const entries = log.entries
  .filter((e) => e.record.type === "accord.approval" && e.record.offer_id === offer.offer_id)
  .map((e) => ({ record: e.record, received_at: e.received_at }));
const mine = await verifyAndSettle(offer, entries);
assert.equal(mine.inputs_hash, settled.data.inputs_hash);
assert.deepEqual(mine.included, settled.data.included);
ok("independent verifier recomputes the same result and inputs_hash from the public log");

const late = await call("POST", `/v0/coalitions/${id}/records`, { record: await signRecord({ ...approval, signature: undefined, signer: undefined, signer_key: undefined }, await generateIdentity()) });
assert.equal(late.status, 400);
assert.equal(late.data.error, "already_settled");
ok("approval after settlement rejected");

const card = await call("GET", "/.well-known/mcp/server-card.json");
assert.equal(card.status, 200);
assert.equal(card.data.$schema, "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json");
assert.match(card.data.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
assert.deepEqual(card.data.remotes, [{ type: "streamable-http", url: `${BASE}/mcp` }]);
ok("MCP server card points registries at the read-only /mcp endpoint");

const sunmere = await call("POST", "/v0/demo-coalitions", { offer_id: "offer-supplier-b-0001" });
assert.equal(sunmere.status, 201);
const sunmereOffer = sunmere.data.offers[0].offer;
assert.equal(sunmereOffer.offer_id, "offer-supplier-b-0001");
assert.equal(sunmereOffer.signer, "lvN8QrKbg9uT9R-jk8f0ezhJfZmRJO7g8J6sJMp3Jp0");
assert.ok(await verifyRecord(sunmereOffer));
const unknownOffer = await call("POST", "/v0/demo-coalitions", { offer_id: "offer-nobody-0001" });
assert.equal(unknownOffer.status, 400);
assert.equal(unknownOffer.data.error, "unknown_offer");
ok("a demo street can be created for the second supplier's signed offer; an unknown offer is refused");

const stranger = await call("POST", `/v0/coalitions/${id}/records`, { record: pledge }, "https://evil.example");
assert.equal(stranger.headers.get("access-control-allow-origin"), null);
ok("POST from an unlisted origin gets no CORS grant");

console.log(`\nAll ${step} smoke checks passed against ${BASE}`);
