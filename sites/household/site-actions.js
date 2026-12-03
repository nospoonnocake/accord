import {findOffers, verifiedOffers} from './find-offers.js';
import {reviewChoice} from './prepare-terms.js';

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

// How many homes the visitor said they expect, while a request from the page's own form runs.
// Their number is used, whatever the agent passes on.
let expectedHomes = null;
export function setExpectedHomes(n) { expectedHomes = n; }

/**
 * Put terms in front of the visitor. Nothing is signed or sent: the page shows a card whose
 * link opens the join page, where the visitor enters their limit and decides. The agent isn't
 * on that page.
 */
async function prepareTerms(choice) {
  if (!verifiedOffers().length) await findOffers();
  const found = verifiedOffers();
  const review = reviewChoice(found.map(({offer}) => offer), {...choice, expected_group: expectedHomes ?? choice.expected_group});
  const {hash} = found.find(({offer}) => offer === review.offer);
  document.dispatchEvent(new CustomEvent('accord:prepared', {detail: {...review, hash}}));
  return {
    shown_for_review: true, signed: false, supplier: review.offer.supplier.name, offer_id: review.offer.offer_id,
    up_to_minor: review.price_minor, min_group: review.min_group, expected_group: review.expected_group,
    price_at_expected_minor: review.expected_price_minor,
    cheaper_offer: review.cheaper && {offer_id: review.cheaper.offer.offer_id, supplier: review.cheaper.offer.supplier.name,
      price_at_expected_minor: review.cheaper.price_minor},
    next: 'Only the visitor can continue, with Review and sign.',
  };
}

export function registerActions(actions) {
  actions.register({
    name: 'find_offers', effect: 'read', availability: 'local-only',
    description: 'Find signed group solar offers through the NANDA Index and compare verified price tiers.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false}, execute: findOffers
  });
  actions.register({
    name: 'prepare_terms', effect: 'read', availability: 'local-only',
    description: 'Show the visitor terms to review for one verified offer. Signs and sends nothing. The price comes from the signed offer.',
    inputSchema: {type: 'object', properties: {
      offer_id: {type: 'string', minLength: 1, maxLength: 64, description: 'From website_find_offers.'},
      min_group: {type: 'integer', minimum: 1, maximum: 10000, description: 'Smallest group to join: one of the offer’s tier sizes.'},
      expected_group: {type: 'integer', minimum: 1, maximum: 10000, description: 'How many homes the visitor expects to join.'}
    }, required: ['offer_id', 'min_group', 'expected_group'], additionalProperties: false}, execute: prepareTerms
  });
  actions.register({
    name: 'get_street_state', effect: 'read', availability: 'local-only',
    description: 'Read only the active coalition, offer and public signer identifiers for this browser tab.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false},
    execute: getStreetState
  });
}
