const pounds = new Intl.NumberFormat('en-GB', {style: 'currency', currency: 'GBP',
  minimumFractionDigits: 0, maximumFractionDigits: 2});

export function displayOffer(offer, origin) {
  const expectedIssuer = origin === 'http://localhost:8082' ? 'https://accord-supplier-a.pages.dev' : origin;
  if (offer?.type !== 'accord.offer' || offer.supplier?.origin !== expectedIssuer ||
      offer.package?.id !== 'solar-4kw-battery-5kwh' || offer.currency !== 'GBP' ||
      !Array.isArray(offer.tiers) || !offer.tiers.length ||
      !offer.tiers.every(t => Number.isSafeInteger(t.price_minor) && t.price_minor > 0 &&
                               Number.isSafeInteger(t.min_group) && t.min_group > 0)) {
    throw new Error('The supplier returned an unrecognised offer.');
  }
  const fragment = document.createDocumentFragment();
  function line(tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    fragment.append(node);
  }
  line('h3', offer.supplier.name);
  line('p', offer.supplier.origin);
  line('p', offer.package.description);
  for (const tier of offer.tiers) {
    line('p', pounds.format(tier.price_minor / 100) + ' per household if at least ' + tier.min_group + ' households join');
  }
  line('p', 'Minimum group size: ' + offer.min_group);
  line('p', 'Expires ' + new Intl.DateTimeFormat('en-GB', {dateStyle: 'medium', timeStyle: 'short',
    timeZone: 'UTC'}).format(new Date(offer.expires_at)) + ' UTC');
  document.querySelector('#offer').replaceChildren(fragment);
  document.querySelector('#offer-status').textContent = (offer.signature ? 'Signed' : 'Unsigned') + ' example offer · No purchase or pledge';
}
