export async function getGroupOffer() {
  const response = await fetch(new URL('./offer.json', import.meta.url), {cache: 'no-store'});
  if (!response.ok) throw new Error('The supplier offer could not be loaded.');
  const offer = await response.json();
  offer.supplier.origin = new URL(import.meta.url).origin;
  return offer;
}

export const offerAction = {
  name: 'get_group_offer',
  description: 'Read the published simulated solar package, supplier, price tiers and expiry.',
  effect: 'read',
  inputSchema: {type: 'object', properties: {}, additionalProperties: false},
  execute: getGroupOffer
};

export function registerActions(actions) {
  actions.register(offerAction);
}
