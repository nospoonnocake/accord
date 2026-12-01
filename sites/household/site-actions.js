import {findOffers} from './find-offers.js';

const storageKey = 'accord.activeStreet';

// Only public identifiers cross from the private street page to the assistant.
export function rememberStreet(state) {
  try {
    if (state) sessionStorage.setItem(storageKey, JSON.stringify(state));
    else sessionStorage.removeItem(storageKey);
  } catch { /* The street still works when browser storage is unavailable. */ }
}

export function getStreetState() {
  try {
    const state = JSON.parse(sessionStorage.getItem(storageKey));
    if (state?.coalition_id && state.offer_id && state.signer) {
      return {active: true, coalition_id: state.coalition_id, offer_id: state.offer_id, signer: state.signer};
    }
  } catch { /* Missing or inaccessible tab context. */ }
  return {active: false};
}

export function registerActions(actions) {
  actions.register({
    name: 'find_offers', effect: 'read', availability: 'local-only',
    description: 'Find signed group solar offers through the NANDA Index and compare verified price tiers.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false}, execute: findOffers
  });
  actions.register({
    name: 'get_street_state', effect: 'read', availability: 'local-only',
    description: 'Read only the active coalition, offer and public signer identifiers for this browser tab.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false},
    execute: getStreetState
  });
}
