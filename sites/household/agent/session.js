// What the agent page knows and can do: find a call, hold the approved limits, and commit the
// person inside them. The model reaches this only through agent-actions.js, and the page's own
// buttons use the same functions, so both meet the same guard (limits.js).
//
// The signing key is made here when something is first signed, is never readable by any
// script, and is never passed to the model.

import {agentView, classifyAdvertisedOffer, generateIdentity, isPriced, offerHash, selectApprovals, settlementEntries, validateRecord, verifyRecord} from '../vendor/accord-core/index.js';
import {audit} from '../audit.js';
import {readJson, searchIndex} from '../find-offers.js';
import {groupPath, request, sendRecord, signTerms} from '../membership.js';
import {addGroup, updateGroup} from '../saved-groups.js';
import {checkTrustedOffer, trustedSuppliers} from '../trusted-offer.js';
import {pounds, t} from '../l10n.js';
import {checkCommit, readLimits, Refused, tryRoles} from './limits.js';

// The organisers whose calls this page may read. Each is also pinned to its signing key in
// trusted-offer.js, and named in the site's Content-Security-Policy (ops/deploy.mjs).
const ORGANISERS = ['https://accord-raid.pages.dev'];

let calls = [];          // [{ offer, hash }], verified
let call = null;         // the one on the card
let limits = null;       // the approved card
let group = null;        // { coalitionId, relaySigner, demo }
let member = null;       // the saved group, once something is signed (saved-groups.js)
let listener = () => {};

/** Be told what happens, as ({ type, ...details }). One listener: the page. */
export const watch = (callback) => { listener = callback; };
export const state = () => ({call, limits, group, member, found: calls[0]});

/**
 * Look for calls for people: in the NANDA Index, or at the known organisers if none is listed
 * there. Either way only a call signed by its pinned organiser is returned.
 *
 * :return: agentView's description of them, which holds no unverified text.
 */
export async function findCalls() {
  const ours = (ad) => ORGANISERS.includes(ad.supplier_origin);
  let results = await searchIndex(ours).catch(() => []);
  let source = 'index';
  if (!results.some(({state}) => state === 'joinable')) {
    source = 'organiser';
    results = await Promise.all(ORGANISERS.map(async (origin) => {
      const offer = await readJson(origin + '/offer.json').catch(() => { throw new Error(t('The organiser’s site could not be read. Try again.')); });
      return classifyAdvertisedOffer({offer_id: offer.offer_id, offer_hash: await offerHash(offer), package_id: offer.package?.id, supplier_origin: origin,
        supplier_signer: trustedSuppliers.find((pinned) => pinned.origin === origin).signer}, {trusted: trustedSuppliers, fetchOffer: () => offer});
    }));
  }
  results = results.filter(({state, offer}) => state !== 'joinable' || (!isPriced(offer) && offer.roles));
  calls = results.filter(({state}) => state === 'joinable').map(({offer, hash}) => ({offer, hash}));
  if (!calls.length) throw new Error(t('No call for players passed its signature check.'));
  listener({type: 'found', source, call: calls[0]});
  return agentView(results);
}

/** Put limits on the card for the person to edit and approve. Approves and signs nothing. */
export function proposeLimits({offer_id, roles, min_group, left_out}) {
  if (limits) throw new Refused('already_approved', 'The person has already approved their limits. Only they can start again.');
  const found = calls.find(({offer}) => offer.offer_id === offer_id);
  if (!found) throw new Refused('unknown_offer', 'That is not a verified call. Use an offer_id returned by website_find_calls.');
  const proposed = readLimits(found.offer, {roles, min_group});
  call = found;
  listener({type: 'proposed', call, limits: proposed, left_out});
  return {shown_to_person: true, approved: false, ...proposed,
    ...(min_group < proposed.min_group ? {note: 'The call itself needs ' + proposed.min_group + ', so the card says that.'} : {}),
    next: 'Only the person can approve the card.'};
}

/** The person approved the card, as it now reads. Called by the page's button and nothing else. */
export async function approveLimits({offer, hash}, input) {
  await checkTrustedOffer(offer);
  const approved = readLimits(offer, input);
  const summary = await request('/demo-coalitions', 'POST', {offer_id: offer.offer_id});
  const served = summary.offers?.[0]?.offer;
  if (!served || await checkTrustedOffer(served) !== hash) throw new Error(t('This group does not match the offer you opened. Return to the vendor’s site to check its terms.'));
  call = {offer, hash};
  group = {coalitionId: summary.coalition_id, relaySigner: summary.relay_signer};
  limits = approved;
  return limits;
}

/** The approvals that count in the group's public log, each signature checked here. */
async function approvals() {
  const {entries} = await request(groupPath(group.coalitionId) + '/log');
  const valid = await Promise.all(settlementEntries(entries, call.offer, group.coalitionId).map(async (entry) =>
    validateRecord(entry.record).ok && await verifyRecord(entry.record) ? entry : null));
  return selectApprovals(call.offer, valid.filter(Boolean), {coalitionId: group.coalitionId}).approvals;
}

const others = (all) => all.filter(({signer}) => signer !== member?.identity.id);

/** Try each role on the card against the group as it is now. Sends nothing. */
export async function checkRoles() {
  if (!limits) throw new Refused('not_approved', 'The person hasn’t approved any limits yet.');
  const people = others(await approvals());
  const {tried, role} = tryRoles(call.offer, people, limits);
  listener({type: 'tried', tried, people});
  return {tried, role};
}

/**
 * Commit the person in a role, if the approved limits allow it. Whoever asks, the model or a
 * button, the terms that are signed come from checkCommit.
 *
 * :param asked: { role }, unchecked.
 * :return: { signed: true, role, min_group, people, goes_ahead }.
 */
export async function commit(asked) {
  const all = limits ? await approvals() : [];
  let terms;
  try {
    terms = checkCommit({offer: call?.offer || calls[0]?.offer || {}, approvals: others(all), limits, committed: Boolean(member)}, asked);
  } catch (error) {
    listener({type: 'refused', code: error.code, asked});
    throw error;
  }
  // Nothing may be awaited between the check and this line: it is what allows only one.
  member = {coalition_id: group.coalitionId, offer_id: call.offer.offer_id, hash: call.hash, demo: true, relay_signer: group.relaySigner,
    name: call.offer.package.description, expires_at: call.offer.expires_at, joined_at: new Date().toISOString(),
    identity: {id: null}, records: [], acks: [], past: []};
  member.identity = await generateIdentity();
  member.records = await signTerms({offer: call.offer, coalitionId: group.coalitionId, identity: member.identity}, {min: terms.min_group, role: terms.role});
  // Saved before it is sent, so a lost reply can be retried, here or on the join page.
  member.saved = await addGroup({...member}).catch(() => false);
  listener({type: 'signed', terms});
  return resend();
}

/**
 * Send what was signed and isn't confirmed yet, then say where that leaves the person. The same
 * records are never counted twice. Returns what commit does.
 */
export async function resend() {
  for (const record of member.records.slice(member.acks.length)) {
    member.acks = [...member.acks, await sendRecord(group, record)];
    const {saved, ...entry} = member;
    if (saved) await updateGroup(entry).catch(() => {});
  }
  const people = await approvals();
  const {role, min_group} = member.records.at(-1);
  const {tried: [{goes_ahead, missing}]} = tryRoles(call.offer, others(people), {roles: [role], min_group});
  listener({type: 'committed', terms: {role, min_group}, people, goes_ahead, missing});
  return {signed: true, role, min_group, people: people.length, goes_ahead, missing};
}

/** Close the demo group, and work its result out again here from the public records. */
export async function closeGroup() {
  const path = groupPath(group.coalitionId);
  const claim = await request(path + '/demo-close/' + encodeURIComponent(call.offer.offer_id), 'POST');
  const log = await request(path + '/log');
  const receipts = member.acks.map((ack, i) => ({kind: member.records[i].type.replace('accord.', ''), ack}));
  const report = await audit({coalition: {coalition_id: group.coalitionId, relay_signer: group.relaySigner}, offer: call.offer, log, claim,
    receipts, signer: member.identity.id, format: pounds});
  return {claim, report, included: Boolean(claim.included?.includes(member.identity.id))};
}
