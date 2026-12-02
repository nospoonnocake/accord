// The demo street seeding rule, against both published supplier offers. No network.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { tierPrice } from "../../packages/accord-core/src/index.js";
import { demoNeighbours, MAX_NEIGHBOURS } from "../src/demo.js";

const offer = async (site) => JSON.parse(await readFile(new URL(`../../sites/suppliers/${site}/offer.json`, import.meta.url), "utf8"));

test("Lumenfold: 19 neighbours at up to £8,900 from 15 homes, as before", async () => {
  const plan = demoNeighbours(await offer("supplier-a"));
  assert.deepEqual(plan, { count: 19, pledge: { band_max_minor: 900000, min_group: 15 }, approval: { max_price_minor: 890000, min_group: 15 } });
});

test("Sunmere: 29 neighbours, so the 30th home reaches the lowest price", async () => {
  const sunmere = await offer("supplier-b");
  const plan = demoNeighbours(sunmere);
  assert.equal(plan.count, 29);
  assert.ok(tierPrice(sunmere, plan.count + 1) < tierPrice(sunmere, plan.count));
  assert.equal(plan.approval.max_price_minor, tierPrice(sunmere, sunmere.min_group));
  assert.equal(plan.approval.min_group, sunmere.min_group);
});

test("every offer: the street is never below the supplier's minimum and fits the log", () => {
  for (const tiers of [[{ min_group: 2, price_minor: 100 }], [{ min_group: 5, price_minor: 300 }, { min_group: 500, price_minor: 200 }]]) {
    const plan = demoNeighbours({ min_group: tiers[0].min_group, tiers });
    assert.ok(plan.count >= tiers[0].min_group && plan.count <= MAX_NEIGHBOURS);
  }
});
