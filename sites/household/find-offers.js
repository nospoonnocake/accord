import {advertisedOffers, agentView, classifyAdvertisedOffer, OFFER_TAG} from './vendor/accord-core/index.js';
import {trustedSuppliers} from './trusted-offer.js';

export async function readJson(url) {
  const response = await fetch(url, {credentials: 'omit', referrerPolicy: 'no-referrer',
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000)});
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

let pending;
let verified = [];

/** The offers that passed every check in the last search, as [{ offer, hash }]. */
export const verifiedOffers = () => verified;

/**
 * Read the index and check the offers it advertises (R11).
 *
 * :param wanted: (ad) => whether to look at this advertised offer.
 * :return: classifyAdvertisedOffer's result for each.
 */
export async function searchIndex(wanted) {
  const index = await readJson('https://api.nandaindex.org/api/v1/search?q=' + OFFER_TAG);
  if (!Array.isArray(index?.results)) throw new Error('Missing index results.');
  const ads = new Map();
  for (const entry of index.results) {
    if (entry?.status !== 'active' || !Array.isArray(entry.tags) || !entry.tags.includes(OFFER_TAG)) continue;
    for (const ad of advertisedOffers(entry).offers) {
      if (!wanted(ad)) continue;
      ads.set(JSON.stringify(ad), ad);
      if (ads.size === 20) break;
    }
    if (ads.size === 20) break;
  }
  return Promise.all([...ads.values()].map(ad =>
    classifyAdvertisedOffer(ad, {trusted: trustedSuppliers, fetchOffer: readJson})));
}

async function search() {
  const results = await searchIndex((ad) => ad.package_id === 'solar-4kw-battery-5kwh');
  verified = results.filter((result) => result.state === 'joinable').map(({offer, hash}) => ({offer, hash}));
  document.dispatchEvent(new CustomEvent('accord:offers', {detail: results}));
  return agentView(results);
}

export function findOffers() {
  if (!pending) {
    verified = [];
    document.dispatchEvent(new Event('accord:searching'));
    pending = search().catch(() => {
      document.dispatchEvent(new Event('accord:search-error'));
      throw new Error('The offer index could not be read. Try again.');
    }).finally(() => { pending = undefined; });
  }
  return pending;
}
