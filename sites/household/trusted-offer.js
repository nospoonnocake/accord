import {verifyOffer} from './vendor/accord-core/index.js';
import {t} from './l10n.js';

const lumenfoldKey = 'MlGN3JTP71Vbjva4BNu83Ftwg1I607Hb8HaAoK4arK4';

export async function checkJoinableOffer(offer) {
  const result = await verifyOffer(offer, {trustedSigners: [lumenfoldKey], purpose: 'approve'});
  if (!result.ok) throw new Error(t('Supplier offer verification failed: {problem}', {problem: result.problems[0].message}));
  if (offer.supplier.origin !== 'https://accord-supplier-a.pages.dev' ||
      offer.package.id !== 'solar-4kw-battery-5kwh' || offer.currency !== 'GBP')
    throw new Error(t('The supplier offer does not match this solar package.'));
  return result.hash;
}
