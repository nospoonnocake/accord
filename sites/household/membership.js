// Joining a group, as the join page (join.js) and the agent page (agent/) both do it: calls to
// the relay, the two records a person signs, and the check on the relay's receipt for each.

import {canonicalize, isPriced, sha256, signRecord, verifyRecord} from './vendor/accord-core/index.js';
import {t} from './l10n.js';

const relay = 'https://accord-relay.accord-relay.workers.dev/v0';

export async function request(path, method = 'GET', body) {
  const response = await fetch(relay + path, {
    method, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    headers: body ? {'Content-Type': 'application/json'} : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(answer.error === 'rate_limited' ? t('The demo relay is busy. Please try again in a few minutes.')
      : answer.error || t('Relay returned HTTP {status}', {status: response.status}));
    error.status = response.status;
    throw error;
  }
  return answer;
}

/** The address of a group on the relay. */
export const groupPath = (coalitionId) => '/coalitions/' + encodeURIComponent(coalitionId);

/** Was the record refused for good? Rate limits, timeouts and server errors can be retried. */
export const refused = (error) => error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);

/**
 * A pledge and an approval at the chosen terms.
 *
 * :param group: { offer, coalitionId, identity }.
 * :param terms: { min, max (only if the offer has prices), role, needs }.
 * :param revision: Marks them as a change to earlier terms.
 */
export async function signTerms({offer, coalitionId, identity}, {max, min, role, needs}, revision) {
  const priced = isPriced(offer);
  const common = {version: '0.1', coalition_id: coalitionId, min_group: min, ...(role ? {role} : {}), ...(needs ? {needs} : {}), ...(revision ? {revision} : {})};
  return [
    await signRecord({...common, type: 'accord.pledge', package_id: offer.package.id, ...(priced ? {band_max_minor: max} : {})}, identity),
    await signRecord({...common, type: 'accord.approval', offer_id: offer.offer_id,
      expires_at: offer.expires_at, ...(priced ? {max_price_minor: max} : {})}, identity),
  ];
}

/** Send one signed record. Returns the relay's signed receipt for it, checked. */
export async function sendRecord({coalitionId, relaySigner}, record) {
  const {ack} = await request(groupPath(coalitionId) + '/records', 'POST', {record});
  if (ack?.type !== 'accord.ack' || ack.signer !== relaySigner || ack.coalition_id !== coalitionId ||
      ack.record_hash !== await sha256(canonicalize(record)) || !await verifyRecord(ack)) {
    throw new Error(t('The relay’s receipt does not verify.'));
  }
  return ack;
}
