// The guard: what an agent may sign for a person (protocol/semantics.md, R12). No page, no
// network and no model here: see sites/agent-limits.test.mjs.
//
// The person approves a card of limits for one call: the roles they would take, in order of
// preference, and the smallest group they would join. The agent then asks to commit them in a
// role. checkCommit() decides from the card, the signed call and the group's checked records,
// never from what the agent says, and the terms it returns are the only ones that get signed.

import {isPriced, settleRounds} from '../vendor/accord-core/index.js';

/** A refusal. `code` says which limit stopped it; the message is for the agent. */
export class Refused extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * The limits a card may hold for one call. They are refused, not repaired, unless the call is
 * already stricter than the person: then its own smallest group applies.
 *
 * :param offer: A verified call: an offer with roles and no prices.
 * :param input: { roles: role IDs, most wanted first, min_group }.
 * :return: { offer_id, roles, min_group }.
 */
export function readLimits(offer, {roles, min_group}) {
  if (isPriced(offer) || !offer.roles) throw new Refused('not_a_call', 'These limits are only for a call that has roles and no price. Money needs the person’s own signature.');
  const known = offer.roles.map(({id}) => id);
  if (!Array.isArray(roles) || !roles.length || new Set(roles).size !== roles.length || !roles.every((role) => known.includes(role))) {
    throw new Refused('unknown_role', 'roles must list one or more of these, each once, most wanted first: ' + known.join(', ') + '.');
  }
  if (!Number.isInteger(min_group) || min_group < 1 || min_group > 10000) throw new Refused('bad_group', 'min_group must be a whole number from 1 to 10000.');
  return {offer_id: offer.offer_id, roles: [...roles], min_group: Math.max(min_group, offer.min_group)};
}

/**
 * Try each role on the card against the people already in, by running the settlement rule.
 *
 * :param offer: The call.
 * :param approvals: The approvals that count (selectApprovals), without this person.
 * :param limits: From readLimits.
 * :return: { tried: [{ role, size, goes_ahead, missing }], role }. `role` is the first on the
 *   card that gets the person into a group that goes ahead. If none does, it is their first
 *   choice: they can still be early. size counts everyone who would have said yes.
 */
export function tryRoles(offer, approvals, {roles, min_group}) {
  const tried = roles.map((role) => {
    const me = {signer: 'me', role, min_group};
    const {missing, result} = settleRounds(offer, [...approvals, me]);
    return {role, size: approvals.length + 1, goes_ahead: result.included.includes(me.signer), missing};
  });
  return {tried, role: (tried.find(({goes_ahead}) => goes_ahead) || tried[0]).role};
}

/**
 * Decide whether the agent may commit the person, and to what.
 *
 * :param state: { offer, approvals, limits: the card, or null before the person approves it,
 *   committed: true once something has been signed under this card }.
 * :param request: What the agent asked for. Only { role } is allowed.
 * :return: { role, min_group }, the terms to sign. Throws Refused otherwise.
 */
export function checkCommit({offer, approvals, limits, committed}, request) {
  if (!limits) throw new Refused('not_approved', 'The person hasn’t approved any limits yet. Nothing can be signed.');
  if (limits.offer_id !== offer.offer_id) throw new Refused('other_offer', 'The approved limits are for another call.');
  const extra = Object.keys(request).filter((key) => key !== 'role');
  if (extra.length) throw new Refused('terms_not_yours', 'Only a role can be asked for. Everything else comes from the approved limits: ' + extra.join(', ') + ' refused.');
  if (!limits.roles.includes(request.role)) throw new Refused('role_not_allowed', 'The person didn’t agree to that role. Allowed: ' + limits.roles.join(', ') + '.');
  if (committed) throw new Refused('already_committed', 'One commitment is all these limits allow, and it has been made.');
  const {role} = tryRoles(offer, approvals, limits);
  if (request.role !== role) throw new Refused('not_preferred', 'The limits call for ' + role + ' here, not ' + request.role + '.');
  return {role, min_group: limits.min_group};
}
