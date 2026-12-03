import {isPriced, verifyOffer} from './vendor/accord-core/index.js';
import {t} from './l10n.js';

export const trustedSuppliers = [
  {origin: 'https://accord-supplier-a.pages.dev', signer: 'MlGN3JTP71Vbjva4BNu83Ftwg1I607Hb8HaAoK4arK4'},
  {origin: 'https://accord-supplier-b.pages.dev', signer: 'lvN8QrKbg9uT9R-jk8f0ezhJfZmRJO7g8J6sJMp3Jp0'},
  {origin: 'https://accord-venue.pages.dev', signer: 'dR20fPQguwC21tvO6FQAj7oTAjjZTq9nHnJcXLS2ZOc'},
  {origin: 'https://accord-raid.pages.dev', signer: '7eN7syyzGytr1ZXPbmDAqCJ3FmJw80k4oOpYLnNBDsM'}
];

export async function checkJoinableOffer(offer) {
  const result = await verifyOffer(offer, {trustedSigners: trustedSuppliers.map(s => s.signer), purpose: 'approve'});
  if (!result.ok) throw new Error(t('Supplier offer verification failed: {problem}', {problem: result.problems[0].message}));
  if (!trustedSuppliers.some(s => s.origin === offer.supplier.origin && s.signer === offer.signer) ||
      offer.package.id !== 'solar-4kw-battery-5kwh' || offer.currency !== 'GBP')
    throw new Error(t('The supplier offer does not match this solar package.'));
  return result.hash;
}

/**
 * Check any offer this site will let a visitor join from a vendor's basket (join page): a
 * valid signature from a pinned key, published for its own origin, in pounds if it has prices
 * at all, and, for a new approval, not expired.
 *
 * :param offer: The offer record.
 * :param purpose: 'approve' to join it, 'verify' to show a group that may already have closed.
 * :return: Its hash. Throws a readable error otherwise.
 */
export async function checkTrustedOffer(offer, purpose = 'approve') {
  const result = await verifyOffer(offer, {trustedSigners: trustedSuppliers.map(s => s.signer), purpose});
  if (!result.ok) throw new Error(t('Supplier offer verification failed: {problem}', {problem: result.problems[0].message}));
  if (!trustedSuppliers.some(s => s.origin === offer.supplier.origin && s.signer === offer.signer) || (isPriced(offer) && offer.currency !== 'GBP'))
    throw new Error(t('This offer is not from a vendor this site knows.'));
  return result.hash;
}
