// How a demo street is seeded for an offer. Pure, so it runs in Node tests as well as the Worker.
//
// A demo street starts one home short of the offer's best price: 19 neighbours for an offer
// whose lowest price needs 20 homes, 29 for one that needs 30. So whichever offer a visitor
// opens, their home is the one that drops the price for everyone. Each simulated neighbour
// accepts any of the offer's prices (up to its highest) in any group the supplier serves.

/** Most neighbours a street is seeded with: each adds two records, and the log holds 300. */
export const MAX_NEIGHBOURS = 100;

/**
 * :param offer: A validated accord.offer.
 * :return: { count, pledge: { band_max_minor, min_group }, approval: { max_price_minor, min_group } }.
 */
export function demoNeighbours(offer) {
  const tiers = [...offer.tiers].sort((a, b) => a.min_group - b.min_group);
  const best = tiers.at(-1);
  const highest = Math.max(...tiers.map((tier) => tier.price_minor));
  const count = Math.min(MAX_NEIGHBOURS, Math.max(offer.min_group, best.min_group - 1));
  return {
    count,
    // A pledge names a price band: the highest price, rounded up to the next £500.
    pledge: { band_max_minor: Math.ceil(highest / 50000) * 50000, min_group: offer.min_group },
    approval: { max_price_minor: highest, min_group: offer.min_group },
  };
}
