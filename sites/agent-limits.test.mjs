// The guard that decides what an agent may sign for a person (semantics R12).
// Usage: node --test sites/agent-limits.test.mjs

import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {checkCommit, readLimits, Refused, tryRoles} from './household/agent/limits.js';

const read = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const raid = await read('./raid/offer.json');
const solar = await read('./suppliers/supplier-a/offer.json');
const people = (counts, min_group = 40) => Object.entries(counts).flatMap(([role, n]) =>
  Array.from({length: n}, (_, i) => ({signer: role + i, role, min_group})));
const almost = people({tank: 4, healer: 3, damage: 32});
const limits = readLimits(raid, {roles: ['damage', 'healer'], min_group: 40});
const refuses = (code, task) => assert.throws(task, (error) => error instanceof Refused && error.code === code);
const ask = (request, state = {}) => checkCommit({offer: raid, approvals: almost, limits, committed: false, ...state}, request);

test('it finds the role that makes the group work, in the person’s order', () => {
  const {tried, role} = tryRoles(raid, almost, limits);
  assert.equal(role, 'healer');
  assert.deepEqual(tried, [
    {role: 'damage', size: 40, goes_ahead: false, missing: [{reason: 'healer', have: 3, need: 4}]},
    {role: 'healer', size: 40, goes_ahead: true, missing: []},
  ]);
  // With enough healers already, the same person gets their first choice.
  assert.equal(tryRoles(raid, people({healer: 4, damage: 35}), limits).role, 'damage');
  // Too early for any role to work: their first choice, and what is missing.
  const early = tryRoles(raid, people({damage: 5}), limits);
  assert.equal(early.role, 'damage');
  assert.deepEqual(early.tried[0].missing, [{reason: 'size', have: 6, need: 40}, {reason: 'healer', have: 0, need: 4}]);
});

test('a bigger smallest group counts: the raid can go ahead without them', () => {
  const picky = readLimits(raid, {roles: ['damage'], min_group: 60});
  const [only] = tryRoles(raid, people({healer: 4, damage: 40}), picky).tried;
  assert.equal(only.goes_ahead, false);
});

test('the signed terms are the card’s, and only the card’s', () => {
  assert.deepEqual(ask({role: 'healer'}), {role: 'healer', min_group: 40});
  assert.deepEqual(ask({role: 'healer'}, {limits: readLimits(raid, {roles: ['healer'], min_group: 40})}), {role: 'healer', min_group: 40});
});

test('each way for an agent to overstep is refused, with its own reason', () => {
  refuses('not_approved', () => ask({role: 'healer'}, {limits: null}));
  refuses('role_not_allowed', () => ask({role: 'tank'}));
  refuses('role_not_allowed', () => ask({}));
  refuses('terms_not_yours', () => ask({role: 'healer', min_group: 10}));
  refuses('terms_not_yours', () => ask({role: 'healer', needs: []}));
  refuses('not_preferred', () => ask({role: 'damage'}));
  refuses('not_preferred', () => ask({role: 'healer'}, {approvals: people({healer: 4, damage: 35})}));
  refuses('already_committed', () => ask({role: 'healer'}, {committed: true}));
  refuses('other_offer', () => ask({role: 'healer'}, {offer: {...raid, offer_id: 'offer-raid-0002'}}));
  // Overstepping is named first even after a commitment, so the reason given is the real one.
  refuses('role_not_allowed', () => ask({role: 'tank'}, {committed: true}));
});

test('a card can only hold what the call has', () => {
  for (const roles of [[], ['bard'], ['healer', 'healer'], 'healer', undefined]) refuses('unknown_role', () => readLimits(raid, {roles, min_group: 40}));
  for (const min_group of [0, 40.5, '40', NaN, 10001, undefined]) refuses('bad_group', () => readLimits(raid, {roles: ['healer'], min_group}));
  // The raid itself needs 40, so someone happy with 10 is signed up for 40, never for less.
  assert.equal(readLimits(raid, {roles: ['healer'], min_group: 10}).min_group, 40);
  assert.equal(readLimits(raid, {roles: ['healer'], min_group: 45}).min_group, 45);
});

test('an agent can’t be given limits for anything with a price', () => {
  refuses('not_a_call', () => readLimits(solar, {roles: ['healer'], min_group: 20}));
});
