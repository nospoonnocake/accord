// The check on what the household agent prepares (no page, no network: see
// sites/prepare-terms.test.mjs).
//
// The agent names an offer, the smallest group to join and how many homes are expected. It
// never supplies a price: that comes from the signed offer's own tier. Its choice is then
// compared with every other verified offer, so a poor one is shown as poor.

import {tierPrice} from './vendor/accord-core/index.js';

/**
 * Work out the terms an agent's choice means, and how they compare.
 *
 * :param offers: The verified offers the agent could choose from.
 * :param choice: { offer_id, min_group, expected_group }, as the agent gave them.
 * :return: { offer, min_group, expected_group, price_minor (the most the buyer would agree to
 *   pay), expected_price_minor (the price at the expected size, or null), others: [{ offer,
 *   price_minor }] at the expected size, cheapest first, cheaper: the first of those that
 *   beats this offer, or null, unlikely: true if the group must be larger than expected }.
 *   Throws an error the agent can act on if the choice isn't in a verified offer.
 */
export function reviewChoice(offers, {offer_id, min_group, expected_group}) {
  const offer = offers.find((candidate) => candidate.offer_id === offer_id);
  if (!offer) throw new Error('That is not a verified offer. Use an offer_id returned by website_find_offers.');
  const sizes = offer.tiers.map((tier) => tier.min_group).filter((size) => size >= offer.min_group).sort((a, b) => a - b);
  if (!sizes.includes(min_group)) throw new Error('min_group must be one of this offer’s group sizes: ' + sizes.join(', ') + '.');
  const expected = tierPrice(offer, expected_group);
  const others = offers.filter((other) => other !== offer)
    .map((other) => ({offer: other, price_minor: tierPrice(other, expected_group)}))
    .filter((other) => other.price_minor !== null)
    .sort((a, b) => a.price_minor - b.price_minor);
  return {
    offer, min_group, expected_group,
    price_minor: tierPrice(offer, min_group),
    expected_price_minor: expected,
    others,
    cheaper: others.length && (expected === null || others[0].price_minor < expected) ? others[0] : null,
    unlikely: min_group > expected_group,
  };
}
