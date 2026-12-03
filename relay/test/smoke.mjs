// End-to-end smoke test of the relay over HTTP, as the visitor-as-20th demo uses it.
// Usage: node relay/test/smoke.mjs [base URL]   (default http://127.0.0.1:8787)

import assert from "node:assert/strict";
import { generateIdentity, offerHash, settlementEntries, signRecord, validateRecord, verifyAndSettle, verifyRecord } from "../../packages/accord-core/src/index.js";
import { readFileSync } from "node:fs";

const venueOffer = JSON.parse(readFileSync(new URL("../../protocol/examples/offer-venue.signed.json", import.meta.url), "utf8"));

const raidOffer = JSON.parse(readFileSync(new URL("../../protocol/examples/offer-raid.signed.json", import.meta.url), "utf8"));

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

// ---- CrowdCheckout baskets: one public group per vendor offer --------------------------

const basketId = `basket-${await offerHash(venueOffer)}`;
const opened = await call("POST", "/v0/baskets", { offer: venueOffer });
assert.ok([200, 201].includes(opened.status), JSON.stringify(opened.data));
assert.equal(opened.data.coalition_id, basketId);
assert.equal(opened.data.demo, false);
assert.equal(opened.data.offers[0].offer.offer_id, venueOffer.offer_id);
const again = await call("POST", "/v0/baskets", { offer: venueOffer });
assert.equal(again.status, 200);
assert.equal(again.data.coalition_id, basketId);
const read = await call("GET", `/v0/coalitions/${basketId}`, undefined, "https://example.org");
assert.equal(read.status, 200);
assert.equal(read.headers.get("access-control-allow-origin"), "*");
ok("a vendor's basket opens under its offer hash, reopening returns the same one, anyone can read it");

const { signature: _s, signer: _r, signer_key: _k, ...unsignedVenue } = venueOffer;
const selfMade = await signRecord(unsignedVenue, await generateIdentity());
const unknownVendor = await call("POST", "/v0/baskets", { offer: selfMade });
assert.equal(unknownVendor.status, 403);
assert.equal(unknownVendor.data.error, "unknown_supplier");
const tampered = await call("POST", "/v0/baskets", { offer: { ...venueOffer, tiers: [{ min_group: 2, price_minor: 100 }] } });
assert.equal(tampered.status, 400);
assert.equal(tampered.data.error, "bad_signature");
const noOffer = await call("POST", "/v0/baskets", {});
assert.equal(noOffer.status, 400);
assert.equal(noOffer.data.error, "offer_required");
ok("baskets refuse an unknown vendor, a tampered offer and a missing offer");

const venue = await call("POST", "/v0/demo-coalitions", { offer_id: venueOffer.offer_id });
assert.equal(venue.status, 201, JSON.stringify(venue.data));
assert.equal(venue.data.pledges.simulated, 59);
assert.equal(venue.data.offers[0].projection.price_minor, 12000);
const fan = await generateIdentity();
const venueTerms = { version: "0.1", coalition_id: venue.data.coalition_id, min_group: 40 };
for (const record of [
  { ...venueTerms, type: "accord.pledge", package_id: venueOffer.package.id, band_max_minor: 9500 },
  { ...venueTerms, type: "accord.approval", offer_id: venueOffer.offer_id, expires_at: venueOffer.expires_at, max_price_minor: 9500 },
]) {
  const sent = await call("POST", `/v0/coalitions/${venue.data.coalition_id}/records`, { record: await signRecord(record, fan) });
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
}
const gig = await call("POST", `/v0/coalitions/${venue.data.coalition_id}/demo-close/${venueOffer.offer_id}`);
assert.equal(gig.data.outcome, "SETTLED");
assert.equal(gig.data.size, 60);
assert.equal(gig.data.price_minor, 9500);
assert.ok(gig.data.included.includes(fan.id));
ok("venue demo: 59 simulated members, the visitor is the 60th, everyone settles at £95");

// Withdrawing: the count and price move back, nothing from that key counts again, and the
// settlement leaves it out.
const open = (await call("POST", "/v0/demo-coalitions")).data;
const records = `/v0/coalitions/${open.coalition_id}/records`;
const leaver = await generateIdentity();
const street = { version: "0.1", coalition_id: open.coalition_id };
const approve = (max_price_minor, min_group, extra = {}) => signRecord({ ...street, type: "accord.approval", offer_id: offer.offer_id, expires_at: offer.expires_at, max_price_minor, min_group, ...extra }, leaver);
const early = await call("POST", records, { record: await signRecord({ ...street, type: "accord.withdrawal", offer_id: offer.offer_id }, leaver) });
assert.equal(early.data.error, "not_a_member");
const joinedAs = [await signRecord({ ...street, type: "accord.pledge", package_id: offer.package.id, band_max_minor: 900000, min_group: 15 }, leaver), await approve(890000, 15)];
for (const record of joinedAs) assert.equal((await call("POST", records, { record })).status, 201);
assert.equal((await call("POST", records, { record: await approve(850000, 20, { revision: 2 }) })).status, 201, "changed terms are accepted");
s = (await call("GET", `/v0/coalitions/${open.coalition_id}`)).data;
assert.deepEqual([s.pledges.count, s.offers[0].projection.price_minor], [20, 850000]);
const leaving = await signRecord({ ...street, type: "accord.withdrawal", offer_id: offer.offer_id }, leaver);
const gone = await call("POST", records, { record: leaving });
assert.equal(gone.status, 201, JSON.stringify(gone.data));
assert.ok(await verifyRecord(gone.data.ack));
assert.equal((await call("POST", records, { record: leaving })).data.duplicate, true);
s = (await call("GET", `/v0/coalitions/${open.coalition_id}`)).data;
assert.deepEqual([s.pledges.count, s.offers[0].projection.size, s.offers[0].projection.price_minor], [19, 19, 890000]);
assert.equal((await call("POST", records, { record: await approve(890000, 15, { revision: 3 }) })).data.error, "withdrawn");
const afterwards = await call("POST", `/v0/coalitions/${open.coalition_id}/demo-close/${offer.offer_id}`);
assert.deepEqual([afterwards.data.size, afterwards.data.included.includes(leaver.id)], [19, false]);
const tooLate = await call("POST", records, { record: await signRecord({ ...street, type: "accord.withdrawal", offer_id: offer.offer_id }, leaver) });
assert.equal(tooLate.data.error, "already_settled");
const leftLog = (await call("GET", `/v0/coalitions/${open.coalition_id}/log`)).data;
const recomputed = await verifyAndSettle(offer, settlementEntries(leftLog.entries, offer, open.coalition_id), { coalitionId: open.coalition_id });
assert.equal(recomputed.inputs_hash, afterwards.data.inputs_hash);
ok("withdrawal: 20 back to 19 at £8,900, final for that key, refused after settling, and the log recomputes to the same result");

// No price, and roles: 39 simulated players with 3 healers of the 4 the raid needs.
for (const [role, outcome] of [["damage", "NO_DEAL"], ["healer", "SETTLED"]]) {
  const raid = await call("POST", "/v0/demo-coalitions", { offer_id: raidOffer.offer_id });
  assert.equal(raid.status, 201, JSON.stringify(raid.data));
  assert.equal(raid.data.pledges.count, 39);
  assert.deepEqual(raid.data.pledges.roles, { tank: 4, healer: 3, damage: 32 });
  const player = await generateIdentity();
  const path = `/v0/coalitions/${raid.data.coalition_id}`;
  const terms = { version: "0.1", coalition_id: raid.data.coalition_id, min_group: 40, role };
  const yes = { ...terms, type: "accord.approval", offer_id: raidOffer.offer_id, expires_at: raidOffer.expires_at };
  const send = async (record) => (await call("POST", `${path}/records`, { record: await signRecord(record, player) })).data;
  assert.equal((await send({ ...yes, role: "bard" })).error, "unknown_role");
  assert.equal((await send({ ...yes, max_price_minor: 100 })).error, "malformed");
  assert.ok((await send({ ...terms, type: "accord.pledge", package_id: raidOffer.package.id })).ack);
  assert.ok((await send(yes)).ack);
  const result = (await call("POST", `${path}/demo-close/${raidOffer.offer_id}`)).data;
  assert.deepEqual([result.outcome, result.size, result.price_minor, result.included.includes(player.id)], [outcome, outcome === "SETTLED" ? 40 : 0, null, outcome === "SETTLED"]);
  assert.ok(validateRecord(result).ok && await verifyRecord(result));
  const raidLog = (await call("GET", `${path}/log`)).data;
  const again = await verifyAndSettle(raidOffer, settlementEntries(raidLog.entries, raidOffer, raid.data.coalition_id), { coalitionId: raid.data.coalition_id });
  assert.equal(again.inputs_hash, result.inputs_hash);
}
ok("raid demo, no price: as damage the 40th player makes no raid, as a healer all 40 are in, and the log recomputes to both");

const stranger = await call("POST", `/v0/coalitions/${id}/records`, { record: pledge }, "https://evil.example");
assert.equal(stranger.headers.get("access-control-allow-origin"), null);
ok("POST from an unlisted origin gets no CORS grant");

console.log(`\nAll ${step} smoke checks passed against ${BASE}`);
