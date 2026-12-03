// Generate test/vectors/settlement.json: fixed, signed settlement cases with their expected
// results. The same file is checked by Node (test/vectors.test.js) and by headless Chrome
// running the browser copy of accord-core (ops/check-verify.mjs), and the relay's Worker
// settles with the same code, so every runtime must agree byte for byte.
//
//   node packages/accord-core/scripts/make-vectors.mjs
//
// Signatures use fresh keys, so re-running changes the file. Only regenerate on purpose,
// for example after a record format change, and review the diff of `expected`.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { generateIdentity, signRecord, verifyAndSettle } from "../src/index.js";

const EXPIRES = "2030-01-01T00:00:00Z";
const ON_TIME = "2029-12-01T12:00:00Z";
const LATE = "2030-01-01T00:00:01Z";

async function offerFor(id, tiers, minGroup) {
  return signRecord({
    type: "accord.offer", version: "0.1", offer_id: id,
    supplier: { name: "Vector Supplier (test)", origin: "https://supplier.example" },
    package: { id: "vector-package" }, currency: "GBP",
    tiers, min_group: minGroup, expires_at: EXPIRES,
  }, await generateIdentity());
}

async function approvals(offer, groups, receivedAt = ON_TIME) {
  const out = [];
  for (const { count, max, min } of groups) {
    for (let i = 0; i < count; i++) {
      const record = await signRecord({
        type: "accord.approval", version: "0.1", coalition_id: "vectors",
        offer_id: offer.offer_id, expires_at: offer.expires_at, max_price_minor: max, min_group: min,
      }, await generateIdentity());
      out.push({ record, received_at: receivedAt });
    }
  }
  return out;
}

const SOLAR = [{ min_group: 15, price_minor: 890000 }, { min_group: 20, price_minor: 850000 }];
const solar = await offerFor("vector-solar", SOLAR, 15);
const fibre = await offerFor("vector-fibre", [{ min_group: 25, price_minor: 3300 }, { min_group: 40, price_minor: 2800 }], 25);

// Published cases are kept as they are, keys and signatures included; only new names are added.
const target = fileURLToPath(new URL("../test/vectors/settlement.json", import.meta.url));
const published = JSON.parse(await readFile(target, "utf8").catch(() => '{"cases":[]}'));
const cases = [];
async function add(name, offer, entries) {
  const kept = published.cases.find((c) => c.name === name);
  if (kept) return cases.push(kept);
  const r = await verifyAndSettle(offer, entries);
  cases.push({
    name, offer, entries,
    expected: { outcome: r.outcome, size: r.size, price_minor: r.price_minor, included: r.included, inputs_hash: r.inputs_hash, rejected: r.rejected },
  });
}

await add("solar: 20 approve at £8,500 → 20 at £8,500", solar, await approvals(solar, [{ count: 20, max: 850000, min: 20 }]));
await add("solar: 19 authorise £8,900 → 19 at £8,900", solar, await approvals(solar, [{ count: 19, max: 890000, min: 15 }]));
await add("solar: 14 eligible → no deal", solar, await approvals(solar, [{ count: 14, max: 890000, min: 15 }, { count: 5, max: 850000, min: 15 }]));

const mixed = await approvals(solar, [{ count: 15, max: 890000, min: 15 }, { count: 5, max: 850000, min: 20 }]);
await add("solar: 15 flexible + 5 only at £8,500 → all 20 at £8,500", solar, mixed);
await add("solar: one flexible household withdraws → no deal", solar, mixed.slice(1));

const forged = await approvals(solar, [{ count: 19, max: 890000, min: 15 }]);
forged[0] = { ...forged[0], record: { ...forged[0].record, max_price_minor: 990000 } };
await add("solar: one approval altered after signing → rejected, 18 at £8,900", solar, forged);

const late = await approvals(solar, [{ count: 18, max: 890000, min: 15 }]);
late.push(...(await approvals(solar, [{ count: 2, max: 890000, min: 15 }], LATE)));
await add("solar: two late approvals ignored → 18 at £8,900", solar, late);

await add("broadband: 38 with conflicting conditions → no deal", fibre,
  await approvals(fibre, [{ count: 20, max: 3300, min: 25 }, { count: 10, max: 2800, min: 25 }, { count: 8, max: 3300, min: 40 }]));
await add("broadband: 40 → all at £28", fibre,
  await approvals(fibre, [{ count: 20, max: 3300, min: 25 }, { count: 12, max: 2800, min: 25 }, { count: 8, max: 3300, min: 40 }]));

const leaver = await generateIdentity();
const sign = (fields) => signRecord({ version: "0.1", coalition_id: "vectors", offer_id: solar.offer_id, ...fields }, leaver);
const terms = (max_price_minor, min_group, revision) => sign({ type: "accord.approval", expires_at: solar.expires_at, max_price_minor, min_group, ...(revision ? { revision } : {}) });
const others = await approvals(solar, [{ count: 14, max: 890000, min: 15 }, { count: 5, max: 850000, min: 20 }]);
const first = { record: await terms(890000, 15), received_at: ON_TIME };
const withdrawal = { record: await sign({ type: "accord.withdrawal" }), received_at: ON_TIME };
await add("solar: a signed withdrawal, then a copy of the old approval → still withdrawn, no deal", solar, [first, ...others, withdrawal, first]);
const strict = { record: await terms(850000, 25), received_at: ON_TIME };
await add("solar: terms changed, then a copy of the old approval → the changed terms stand, no deal", solar, [first, ...others, strict, first]);
await add("solar: terms changed and changed back with a new revision → 20 at £8,500", solar,
  [first, ...others, strict, { record: await terms(890000, 15, 2), received_at: ON_TIME }]);

const raid = await signRecord({
  type: "accord.offer", version: "0.1", offer_id: "vector-raid",
  supplier: { name: "Vector Organiser (test)", origin: "https://organiser.example" }, package: { id: "vector-raid" },
  min_group: 12, roles: [{ id: "tank", name: "Tank" }, { id: "healer", name: "Healer" }, { id: "damage", name: "Damage" }],
  needs: [{ role: "healer", min: 3 }], expires_at: EXPIRES,
}, await generateIdentity());
const players = async (count, role, extra = {}) => Promise.all(Array.from({ length: count }, async () => ({
  received_at: ON_TIME, record: await signRecord({
    type: "accord.approval", version: "0.1", coalition_id: "vectors", offer_id: raid.offer_id, expires_at: EXPIRES, min_group: 12, role, ...extra,
  }, await generateIdentity()),
})));
const eleven = [...await players(2, "healer"), ...await players(2, "tank"), ...await players(7, "damage")];
await add("raid, no price: 12 sign up with 2 healers of 3 → no raid", raid, [...eleven, ...await players(1, "damage")]);
await add("raid, no price: the 12th is a healer → all 12", raid, [...eleven, ...await players(1, "healer")]);
await add("raid, no price: a tank wants 15 people, so a healer who wants 3 tanks leaves too → 12 of 14", raid,
  [...eleven, ...await players(1, "healer"), ...await players(1, "tank", { min_group: 15 }), ...await players(1, "healer", { needs: [{ role: "tank", min: 3 }] })]);

await mkdir(fileURLToPath(new URL("../test/vectors/", import.meta.url)), { recursive: true });
await writeFile(target, JSON.stringify({ version: "0.1", generated: new Date().toISOString().slice(0, 10), cases }, null, 1) + "\n");
for (const c of cases) console.log(`${c.expected.outcome.padEnd(8)} ${String(c.expected.size).padStart(2)} ${String(c.expected.price_minor).padStart(6)}  ${c.name}`);
console.log(`wrote ${cases.length} cases to ${target}`);
