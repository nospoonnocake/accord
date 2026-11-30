// Fixed signed settlement vectors (test/vectors/settlement.json). Node must reproduce each
// expected result exactly. ops/check-verify.mjs checks the same file in headless Chrome with
// the browser copy of accord-core, so a runtime difference shows up as a failing case.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyAndSettle, validateRecord } from "../src/index.js";

const { cases } = JSON.parse(readFileSync(new URL("./vectors/settlement.json", import.meta.url), "utf8"));

test("vectors: the file has the expected cases", () => {
  assert.ok(cases.length >= 9);
});

for (const c of cases) {
  test(`vector: ${c.name}`, async () => {
    assert.ok(validateRecord(c.offer).ok, "the offer matches its schema");
    const r = await verifyAndSettle(c.offer, c.entries);
    assert.deepEqual(
      { outcome: r.outcome, size: r.size, price_minor: r.price_minor, included: r.included, inputs_hash: r.inputs_hash, rejected: r.rejected },
      c.expected,
    );
  });
}
