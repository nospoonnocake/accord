// Unit tests for the check on what the household agent prepares (sites/household/prepare-terms.js).
// Run from the repo root: node --test sites/prepare-terms.test.mjs

import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

// The site ships plain browser modules with no package.json, so load the file as a module
// explicitly, with the core the site vendors a copy of.
const core = new URL('../packages/accord-core/src/index.js', import.meta.url).href;
const source = (await readFile(new URL('./household/prepare-terms.js', import.meta.url), 'utf8'));
const file = 'data:text/javascript;base64,' + Buffer.from(source.replace(/^import .*$/m, 'const {tierPrice} = globalThis.accordCore;')).toString('base64');
globalThis.accordCore = await import(core);
const {reviewChoice} = await import(file);

const offer = async (suffix) => JSON.parse(await readFile(new URL('./suppliers/supplier-' + suffix + '/offer.json', import.meta.url), 'utf8'));
const lumenfold = await offer('a');  // £8,900 from 15, £8,500 from 20
const sunmere = await offer('b');    // £8,700 from 12, £8,300 from 30
const offers = [lumenfold, sunmere];
const review = (of, min_group, expected_group) => reviewChoice(offers, {offer_id: of.offer_id, min_group, expected_group});

test('the price comes from the signed offer, and the best choice depends on the expected size', () => {
  for (const [best, other, min, expected, price, rival] of [
    [sunmere, lumenfold, 12, 19, 870000, 890000],
    [lumenfold, sunmere, 20, 20, 850000, 870000],
    [sunmere, lumenfold, 30, 35, 830000, 850000],
  ]) {
    const good = review(best, min, expected);
    assert.equal(good.price_minor, price);
    assert.equal(good.cheaper, null);
    assert.equal(good.unlikely, false);
    assert.deepEqual(good.others, [{offer: other, price_minor: rival}]);
    assert.equal(review(other, other.min_group, expected).cheaper.offer, best, 'the other supplier is called out as dearer');
  }
});

test('terms that need more homes than expected are flagged', () => {
  const strict = review(sunmere, 30, 20);
  assert.equal(strict.unlikely, true);
  assert.equal(strict.cheaper.offer, lumenfold);
});

test('an offer with no price at the expected size loses to one that has', () => {
  const early = review(lumenfold, 15, 13);
  assert.equal(early.expected_price_minor, null);
  assert.equal(early.cheaper.offer, sunmere);
  assert.deepEqual(review(sunmere, 12, 13).others, []);
});

test('an unverified offer or a made-up group size is refused', () => {
  assert.throws(() => reviewChoice(offers, {offer_id: 'offer-unknown', min_group: 20, expected_group: 20}), /not a verified offer/);
  assert.throws(() => reviewChoice([], {offer_id: lumenfold.offer_id, min_group: 20, expected_group: 20}), /not a verified offer/);
  assert.throws(() => review(lumenfold, 18, 20), /15, 20/);
  assert.throws(() => review(lumenfold, 1, 20), /15, 20/);
});
