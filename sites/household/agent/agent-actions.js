// The agent's four actions, offered to the model as website_* tools. None takes a price, a
// group size to sign, a key or an address, and only `commit` can sign: see limits.js for what
// it allows. The card's approval is not an action, so no model can give it.

import {checkRoles, commit, findCalls, proposeLimits} from './session.js';

const none = {type: 'object', properties: {}, additionalProperties: false};

export function registerActions(actions) {
  actions.register({
    name: 'find_calls', effect: 'read', availability: 'local-only',
    description: 'Find open calls for people, such as a raid, and check their signatures. Returns each call’s offer_id, smallest group, roles and what it needs.',
    inputSchema: none, execute: findCalls,
  });
  actions.register({
    name: 'propose_limits', effect: 'read', availability: 'local-only',
    description: 'Show the person a card with the limits you understood, to edit and approve. Signs nothing.',
    inputSchema: {type: 'object', properties: {
      offer_id: {type: 'string', minLength: 1, maxLength: 64, description: 'From website_find_calls.'},
      roles: {type: 'array', minItems: 1, maxItems: 12, items: {type: 'string', minLength: 1, maxLength: 64},
        description: 'IDs of only the roles the person would accept, most wanted first.'},
      min_group: {type: 'integer', minimum: 1, maximum: 10000, description: 'The smallest group they would join. The call’s own min_group if they gave no number.'},
      left_out: {type: 'string', maxLength: 200, description: 'Any condition they gave that a role and a group size can’t express, in a few words. Leave out if there is none.'},
    }, required: ['offer_id', 'roles', 'min_group'], additionalProperties: false}, execute: proposeLimits,
  });
  actions.register({
    name: 'check_roles', effect: 'read', availability: 'local-only',
    description: 'After approval: try each role on the card, in order, against everyone who has said yes. Returns whether the group would go ahead with the person in it, and what is missing. Signs nothing.',
    inputSchema: none, execute: async () => ({tried: (await checkRoles()).tried}),
  });
  actions.register({
    name: 'commit', effect: 'write', availability: 'local-only',
    description: 'After website_check_roles: commit the person in one role. The page signs only if the role is inside the approved limits, and refuses with a reason otherwise.',
    inputSchema: {type: 'object', properties: {role: {type: 'string', minLength: 1, maxLength: 64, description: 'A role ID from the approved card.'}},
      required: ['role'], additionalProperties: false}, execute: commit,
  });
}
