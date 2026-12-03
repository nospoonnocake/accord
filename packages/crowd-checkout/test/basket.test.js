import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { generateIdentity, signRecord } from "../../accord-core/src/index.js";
import { basketId, basketView, checkOffer, demoSummary, joinUrl, joinsOverTime, readBasket } from "../src/basket.js";

const venue = JSON.parse(readFileSync(new URL("../../../protocol/examples/offer-venue.signed.json", import.meta.url), "utf8"));
const NOW = Date.parse("2026-12-10T12:00:00Z");
const summaryWith = (count, settlement = null) => ({ pledges: { count }, offers: [{ offer: venue, settlement }] });

test("checkOffer accepts the signed venue offer and pins its signer", async () => {
  const open = await checkOffer(venue);
  assert.equal(open.ok, true);
  assert.equal((await checkOffer(venue, venue.signer)).hash, open.hash);
  const other = await checkOffer(venue, (await generateIdentity()).id);
  assert.equal(other.ok, false);
  assert.match(other.problem, /trusted/);
});

test("checkOffer refuses a tampered or self-signed offer", async () => {
  const tampered = await checkOffer({ ...venue, tiers: [{ min_group: 2, price_minor: 100 }] });
  assert.equal(tampered.ok, false);
  const { signature, signer, signer_key, ...terms } = venue;
  const forged = await signRecord(terms, await generateIdentity());
  assert.equal((await checkOffer(forged)).ok, true, "a valid signature by anyone passes without a pin");
  assert.equal((await checkOffer(forged, venue.signer)).ok, false, "but not when the vendor's signer is pinned");
});

test("basketView: below the first tier, nobody has a price yet", () => {
  const view = basketView(venue, summaryWith(12), NOW);
  assert.equal(view.open, true);
  assert.equal(view.price, null);
  assert.deepEqual(view.next, { min_group: 40, price_minor: 12000, reached: false, need: 28 });
  assert.equal(view.closed, false);
});

test("basketView: between tiers, the price is the reached tier and next says how many more", () => {
  const view = basketView(venue, summaryWith(59), NOW);
  assert.equal(view.price, 12000);
  assert.equal(view.next.need, 1);
  assert.equal(view.next.price_minor, 9500);
  assert.deepEqual(view.tiers.map((t) => t.reached), [true, false]);
});

test("demoSummary shows the offer with that many simulated members, and says they are simulated", () => {
  const summary = demoSummary(venue, 59);
  assert.deepEqual([summary.demo, summary.pledges.simulated], [true, 59]);
  assert.equal(basketView(venue, summary, NOW).next.need, 1);
});

test("basketView: not open yet, past the deadline, and settled", () => {
  assert.equal(basketView(venue, null, NOW).open, false);
  assert.equal(basketView(venue, summaryWith(3), Date.parse("2027-02-01T00:00:00Z")).closed, true);
  const settled = basketView(venue, summaryWith(60, { outcome: "SETTLED", size: 60, price_minor: 9500 }), NOW);
  assert.equal(settled.closed, true);
  assert.equal(settled.settlement.size, 60);
});

test("joinsOverTime counts each member once, at their first pledge", () => {
  const entry = (signer, at, type = "accord.pledge") => ({ record: { type, signer }, received_at: at });
  const points = joinsOverTime({ entries: [
    { record: venue, received_at: "2026-12-01T00:00:00Z" },
    entry("a", "2026-12-02T00:00:00Z"), entry("a", "2026-12-02T01:00:00Z", "accord.approval"),
    entry("b", "2026-12-03T00:00:00Z"), entry("a", "2026-12-04T00:00:00Z"),
  ] });
  assert.deepEqual(points.map((p) => p.count), [1, 2]);
});

test("joinsOverTime steps down when a member withdraws, and up when someone joins after", () => {
  const entry = (signer, type = "accord.pledge") => ({ record: { type, signer }, received_at: "2026-12-02T00:00:00Z" });
  const points = joinsOverTime({ entries: [entry("a"), entry("b"), entry("a", "accord.withdrawal"), entry("a", "accord.withdrawal"), entry("z", "accord.withdrawal"), entry("c")] });
  assert.deepEqual(points.map((p) => p.count), [1, 2, 1, 2]);
});

test("joinUrl carries only the offer ID, its hash and the demo flag", () => {
  const url = new URL(joinUrl("https://buyer.example/join", { offer_id: "offer-1", hash: "abc_-", demo: true }));
  assert.deepEqual([...url.searchParams.keys()].sort(), ["demo", "h", "offer"]);
  assert.equal(url.searchParams.get("h"), "abc_-");
});

test("readBasket reads the offer, then the basket named after its hash", async () => {
  const { hash } = await checkOffer(venue);
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    if (url.endsWith("offer.json")) return Response.json(venue);
    if (url.endsWith("/log")) return Response.json({ entries: [] });
    return Response.json(summaryWith(5));
  };
  const state = await readBasket({ offerUrl: "https://venue.example/offer.json", relay: "https://relay.example/v0/", fetch });
  assert.equal(state.check.ok, true);
  assert.equal(state.summary.pledges.count, 5);
  assert.equal(asked[1], `https://relay.example/v0/coalitions/${basketId(hash)}`);
});

test("readBasket treats a missing basket as not open, and never asks the relay about a bad offer", async () => {
  const notOpen = await readBasket({ offerUrl: "o", fetch: async (url) =>
    url === "o" ? Response.json(venue) : new Response("{}", { status: 404 }) });
  assert.equal(notOpen.summary, null);
  assert.equal(notOpen.groupError, undefined);
  const down = await readBasket({ offerUrl: "o", fetch: async (url) =>
    url === "o" ? Response.json(venue) : new Response("{}", { status: 503 }) });
  assert.equal(down.check.ok, true, "the offer is still shown when the relay can't be read");
  assert.equal(down.groupError, "HTTP 503");
  const asked = [];
  const bad = await readBasket({ offerUrl: "o", signer: "someone-else", fetch: async (url) => { asked.push(url); return Response.json(venue); } });
  assert.equal(bad.check.ok, false);
  assert.deepEqual(asked, ["o"]);
});
