import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalize } from "../src/index.js";

test("keys are sorted recursively with no whitespace", () => {
  assert.equal(canonicalize({ b: 1, a: { d: [2, 1], c: "x" } }), '{"a":{"c":"x","d":[2,1]},"b":1}');
});

test("floats and unsafe integers are refused", () => {
  assert.throws(() => canonicalize({ price: 8500.5 }));
  assert.throws(() => canonicalize({ n: 2 ** 60 }));
});

test("undefined fields are dropped, null is kept", () => {
  assert.equal(canonicalize({ a: undefined, b: null }), '{"b":null}');
});
