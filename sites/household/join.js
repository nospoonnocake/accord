// Join a vendor's group offer: the buyer's side of a CrowdCheckout basket.
//
// A vendor's <crowd-checkout> links here with ?offer=<offer ID>&h=<offer hash>, and &demo=1
// for a demo group. This page:
//   1. reads the offer from the relay (the basket, or a new demo group) and checks it here:
//      a pinned vendor key, the vendor's own origin, the same hash the link carried;
//   2. asks for the most the visitor would pay, which never leaves this browser;
//   3. signs a pledge and an approval with a fresh key made here, at a tier price at or under
//      that limit, and sends them to the relay;
//   4. shows the group, and in a demo lets the visitor close it and check the result.
//
// Coming back. The signed records and the key are saved in this browser before anything is
// sent (saved-groups.js), so the same offer link, or a reload, reopens the buyer's place, and
// a lost reply is retried with the identical records instead of a second signer. After
// joining, the page's address is also a receipt link (&group=<group ID>&buyer=<public key
// ID>): opened on another device, it shows the same receipt from the public record alone.
// With no offer in the address, the page lists the groups joined in this browser.
//
// Terms prepared by an agent. &min=<group size> preselects one of the offer's own tiers, and
// that is all a link can do: the price comes from the signed offer, the limit is typed here,
// and nothing is signed until the buyer confirms. The agent isn't on this page.
//
// Offers without prices. An organiser's call (R3a) has no price, so there is no limit to keep
// private: the visitor picks a role and their conditions, and all of it is public once signed.
//
// Changing and leaving, until the group closes. New terms are a new pledge and approval from
// the same key, with a revision number so they can't be confused with a copy of old ones (R2).
// A withdrawal is final for its key (R2a), so joining again afterwards uses a new one.

import {canonicalize, generateIdentity, isPriced, sha256, signRecord, tierPrice, verifyRecord, withdrawnSigners} from './vendor/accord-core/index.js';
import {audit} from './audit.js';
import {addGroup, removeGroup, savedGroup, savedGroups, updateGroup} from './saved-groups.js';
import {checkTrustedOffer} from './trusted-offer.js';
import {data, locale, pounds, t} from './l10n.js';

const relay = 'https://accord-relay.accord-relay.workers.dev/v0';
const HASH = /^[A-Za-z0-9_-]{43}$/;
const DEMO_GROUP = /^demo-[0-9a-f-]{36}$/;
const el = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const demo = query.get('demo') === '1';

let offer, hash, coalitionId, relaySigner, identity, busy = false, failed = false;
// The buyer this page is showing: { signer, records, acks, kept } once they have joined.
// records: everything they signed here, in order; acks: the relay's receipts for the first of
// them, so records without an ack still have to be sent. past: the same for keys they left with.
// kept: 'saved' in this browser, 'unsaved' if it couldn't be, 'link' from a receipt link.
let member = null;

async function request(path, method = 'GET', body) {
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

const route = () => '/coalitions/' + encodeURIComponent(coalitionId);
const day = (date) => new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeZone: 'UTC'}).format(new Date(date));
const closes = () => day(offer.expires_at);
const tiers = () => [...offer.tiers].sort((a, b) => a.min_group - b.min_group);
const roleName = (id) => data(offer.roles?.find((role) => role.id === id)?.name ?? id);
/** "Healer: at least 4" for each of a record's role conditions. */
const needsText = (needs) => (needs || []).map((need) => t('{role}: at least {n}', {role: roleName(need.role), n: need.min})).join(', ');

// ---- 1. The offer --------------------------------------------------------------------

async function load() {
  const offerId = query.get('offer');
  const expected = query.get('h');
  const group = query.get('group');
  const buyer = query.get('buyer');
  if (!offerId && !expected && await listSaved()) return;
  if (query.getAll('offer').length !== 1 || query.getAll('h').length !== 1 || !offerId || !HASH.test(expected || '') ||
      (buyer !== null && !HASH.test(buyer)) || (demo && group !== null && !DEMO_GROUP.test(group))) {
    throw new Error(t('This link is incomplete. Open the offer again from the vendor’s site.'));
  }
  let summary;
  if (demo && group === null) {
    el('status').textContent = t('Opening a demo group with simulated members…');
    summary = await request('/demo-coalitions', 'POST', {offer_id: offerId});
  } else {
    try {
      summary = await request('/coalitions/' + encodeURIComponent(demo ? group : 'basket-' + expected));
    } catch (error) {
      if (error.status === 404) throw new Error(t('This group isn’t open yet. The vendor opens it when the offer starts.'));
      throw error;
    }
  }
  offer = summary.offers?.[0]?.offer;
  if (!offer) throw new Error(t('The relay did not return an offer.'));
  // An expired offer still has to open here, or nobody could come back for the result.
  // join() checks the date again before signing anything.
  hash = await checkTrustedOffer(offer, 'verify');
  if (offer.offer_id !== offerId || hash !== expected) {
    throw new Error(t('This group does not match the offer you opened. Return to the vendor’s site to check its terms.'));
  }
  coalitionId = summary.coalition_id;
  relaySigner = summary.relay_signer;
  if (!isPriced(offer)) {
    el('kicker').textContent = t('Your side');
    el('title').textContent = t('Join this group');
    el('intro').textContent = t('An organiser’s site sent you here. You choose your role and your conditions on this page, and sign them with a key made in your own browser.');
    el('leave-text').textContent = t('Leave this group? You won’t be committed. If it gets too small, or loses a role it needs, it may not go ahead.');
  }
  showOffer(summary);
  el('status').textContent = t('Offer checked in this browser: signed by {vendor}.', {vendor: data(offer.supplier.name)});

  const saved = await savedGroup(coalitionId).catch(() => undefined);
  // A link from before they left and joined again is still theirs.
  const theirs = saved && [saved.identity.id, ...(saved.past || []).map((was) => was.records[0].signer)];
  if (saved && (buyer === null || theirs.includes(buyer))) {
    restore(saved);
    await refresh();
  } else if (buyer !== null) {
    member = {signer: buyer, records: [], acks: [], past: [], kept: 'link'};
    await refresh();
  } else if (summary.offers[0].settlement || Date.now() > Date.parse(offer.expires_at)) {
    el('status').textContent = t('This offer closed on {date}. Nobody can join it now.', {date: closes()});
  } else {
    setUpTerms();
  }
}

/** Show the groups joined in this browser. Returns false if there are none. */
async function listSaved() {
  const groups = await savedGroups().catch(() => []);
  if (!groups.length) return false;
  el('saved').replaceChildren(...groups.map((group) => {
    const item = document.createElement('li');
    const link = Object.assign(document.createElement('a'), {textContent: data(group.name),
      href: receiptLink({...group, signer: group.identity.id})});
    const about = Object.assign(document.createElement('span'), {className: 'state',
      textContent: (group.demo ? t('Demo group') + ' · ' : '') + t('closes {date}', {date: day(group.expires_at)})});
    item.append(link, about);
    return item;
  }));
  el('saved-section').hidden = false;
  el('status').textContent = t('Open a group to see whether you’re in it, and at what price.');
  return true;
}

function restore(saved) {
  identity = saved.identity;
  relaySigner = saved.relay_signer;
  member = {signer: saved.identity.id, records: saved.records, acks: saved.acks, past: saved.past || [], kept: 'saved', saved};
}

/** The address that reopens this receipt anywhere. It holds only public identifiers. */
function receiptLink({offer_id, hash, coalition_id, demo, signer}) {
  const url = new URL(location.pathname, location.origin);
  url.search = new URLSearchParams({offer: offer_id, h: hash, ...(demo ? {demo: '1'} : {}), group: coalition_id, buyer: signer});
  return url.href;
}

function showOffer(summary) {
  const count = summary.pledges.count;
  el('offer-kicker').textContent = demo
    ? t('Demo group · {n} simulated members', {n: summary.pledges.simulated})
    : t('Group offer · closes {date}', {date: closes()});
  el('offer-heading').textContent = data(offer.package.description);
  el('offer-from').textContent = t('from {vendor}', {vendor: data(offer.supplier.name)});
  const row = (strong, rest, have, need) => {
    const item = document.createElement('li');
    const what = document.createElement('span');
    what.append(Object.assign(document.createElement('b'), {textContent: strong}), ' ' + rest);
    const state = Object.assign(document.createElement('span'), {className: 'state',
      textContent: have >= need ? t('Reached') : t('Needs {n} more', {n: need - have})});
    if (have >= need) item.className = 'reached';
    item.append(what, state);
    return item;
  };
  el('tiers').replaceChildren(...isPriced(offer)
    ? tiers().map((tier) => row(pounds(tier.price_minor), t('each at {n}+', {n: tier.min_group}), count, tier.min_group))
    : [row(t('{n} people', {n: offer.min_group}), t('({n} so far)', {n: count}), count, offer.min_group),
      ...(offer.needs || []).map(({role, min}) => {
        const have = summary.pledges.roles?.[role] || 0;
        return row(t('{role}: at least {n}', {role: roleName(role), n: min}), t('({n} so far)', {n: have}), have, min);
      })]);
  const now = tierPrice(offer, count);
  el('group-now').textContent = summary.offers[0]?.settlement ? t('{n} joined. The group has closed.', {n: count})
    : !isPriced(offer) ? (summary.offers[0]?.projection.outcome === 'SETTLED'
      ? t('{n} joined so far. If the group closed now, it would go ahead.', {n: count})
      : t('{n} joined so far. If the group closed now, it wouldn’t go ahead.', {n: count}))
    : now === null
    ? t('{n} joined so far. Nobody pays unless at least {min} join.', {n: count, min: offer.min_group})
    : t('{n} joined so far: {price} each if the group closed now.', {n: count, price: pounds(now)});
  el('offer-meta').textContent = t('Offer {id} · hash {hash}… · checked in this browser', {id: offer.offer_id, hash: hash.slice(0, 12)});
  el('offer-section').hidden = false;
}

// ---- 2. The visitor's terms -------------------------------------------------------------

/** The tier a link suggests, if it is one of this offer's and the buyer hasn't joined. */
function suggestion() {
  if (member || query.getAll('min').length !== 1) return null;
  if (isPriced(offer)) return tiers().find((tier) => tier.min_group >= offer.min_group && String(tier.min_group) === query.get('min')) || null;
  const role = query.get('role') || undefined;
  if (String(offer.min_group) !== query.get('min') || (offer.roles ? !offer.roles.some(({id}) => id === role) : role)) return null;
  return {min_group: offer.min_group, role};
}

/** The fields of an offer without prices: a role, and conditions at or above the offer's own. */
function setUpRoles() {
  el('ceiling-field').hidden = true;
  el('ceiling').required = false;
  el('minimum').replaceChildren(...[0, 5, 10].map((more) => new Option(t('{n} people', {n: offer.min_group + more}), offer.min_group + more)));
  el('role-field').hidden = !offer.roles;
  if (!offer.roles) return;
  el('role').replaceChildren(new Option(t('Choose your role'), ''), ...offer.roles.map(({id}) => new Option(roleName(id), id)));
  const [need] = offer.needs || [];
  el('need-field').hidden = !need;
  if (!need) return;
  el('need-label').textContent = t('Only with at least this many as {role}', {role: roleName(need.role)});
  el('need').replaceChildren(...[0, 1, 2].map((more) => new Option(need.min + more, need.min + more)));
}

function setUpTerms() {
  const suggested = suggestion();
  el('suggested').hidden = el('suggested-check').hidden = !suggested;
  if (isPriced(offer)) {
    el('minimum').replaceChildren(...tiers().filter((tier) => tier.min_group >= offer.min_group)
      .map((tier) => new Option(t('{n} people', {n: tier.min_group}), tier.min_group)));
    el('ceiling').placeholder = String(tiers()[0].price_minor / 100);
  } else setUpRoles();
  for (const id of ['ceiling', 'minimum', 'role', 'need']) el(id).addEventListener('input', preview);
  if (suggested) {
    el('minimum').value = String(suggested.min_group);
    if (suggested.role) el('role').value = suggested.role;
    el('intro').textContent = !isPriced(offer)
      ? t('This link suggests terms for you to review. You decide on this page, in your own browser. Whoever prepared the link can’t sign for you.')
      : t('This link suggests terms for you to review. You choose the most you’d pay on this page, in your own browser. Whoever prepared the link can’t see it, and can’t sign for you.');
    el('suggested').textContent = suggested.role ? t('Suggested: join as {role}, only if at least {n} join.', {role: roleName(suggested.role), n: suggested.min_group})
      : !isPriced(offer) ? t('Suggested: join only if at least {n} do.', {n: suggested.min_group})
      : t('Suggested: up to {price} each, only if at least {n} join. Enter your own limit to check it.',
      {price: pounds(suggested.price_minor), n: suggested.min_group});
  }
  el('choose-section').hidden = false;
  preview();
}

/**
 * What would be sent: the highest tier price at or under the private limit, or null. Never more
 * than the price at the smallest group they'd join: no larger group pays more than that, so a
 * higher figure would only tell the public record about their limit.
 */
function terms() {
  if (!isPriced(offer)) {
    const [need] = offer.needs || [];
    if (offer.roles && !el('role').value) return null;
    const min = Number(el('need').value);
    // Their own role condition is signed only if it asks for more than the offer already does.
    return {min: Number(el('minimum').value), ...(offer.roles ? {role: el('role').value} : {}),
      ...(need && min > need.min ? {needs: [{role: need.role, min}]} : {})};
  }
  const ceiling = Math.round(el('ceiling').valueAsNumber * 100);
  if (!Number.isFinite(ceiling) || ceiling <= 0) return null;
  const prices = tiers().map((tier) => tier.price_minor).filter((price) => price <= ceiling);
  const min = Number(el('minimum').value);
  return {ceiling, max: prices.length ? Math.min(Math.max(...prices), tierPrice(offer, min)) : null, min};
}

function preview() {
  const chosen = terms();
  el('join').disabled = !chosen || chosen.max === null || busy;
  const about = chosen && {role: chosen.role && roleName(chosen.role), n: chosen.min, date: closes()};
  el('preview').textContent = !isPriced(offer) ? (!chosen ? t('Choose your role. Nothing is sent until you sign.')
      : (chosen.role ? t('Signed and public: you’re in as {role}, only if at least {n} join by {date}.', about)
        : t('Signed and public: you’re in, only if at least {n} join by {date}.', about)) +
        (chosen.needs ? ' ' + t('Also needed: {needs}.', {needs: needsText(chosen.needs)}) : ''))
    : !chosen ? t('Enter the most you’d pay. It stays in this browser.')
    : chosen.max === null ? t('{limit} is below every price in this offer, so there is nothing to join at that limit.', {limit: pounds(chosen.ceiling)})
      : t('Sent to the relay, signed: up to {price} each, only if at least {n} join by {date}. Kept here: your limit of {limit}.',
        {price: pounds(chosen.max), n: chosen.min, date: closes(), limit: pounds(chosen.ceiling)});
  const suggested = suggestion();
  el('suggested-check').textContent = !suggested || !chosen || chosen.max === null ? ''
    : chosen.max === suggested.price_minor && chosen.min === suggested.min_group && chosen.role === suggested.role && !chosen.needs ? t('These are the suggested terms.')
      : t('These are not the suggested terms. What you choose here is what you sign.');
}

// ---- 3. Join -----------------------------------------------------------------------------

/** A pledge and an approval at the chosen terms. A revision marks them as a change. */
async function signTerms({max, min, role, needs}, revision) {
  const priced = isPriced(offer);
  const common = {version: '0.1', coalition_id: coalitionId, min_group: min, ...(role ? {role} : {}), ...(needs ? {needs} : {}), ...(revision ? {revision} : {})};
  return [
    await signRecord({...common, type: 'accord.pledge', package_id: offer.package.id, ...(priced ? {band_max_minor: max} : {})}, identity),
    await signRecord({...common, type: 'accord.approval', offer_id: offer.offer_id,
      expires_at: offer.expires_at, ...(priced ? {max_price_minor: max} : {})}, identity),
  ];
}

async function join() {
  const chosen = terms();
  if (!chosen || chosen.max === null) return;
  await checkTrustedOffer(offer);
  if (member) await latest();
  if (member && !hasLeft()) return add(await signTerms(chosen, member.records.length));
  const before = member && {member, identity};
  const past = member ? [...member.past, {records: member.records, acks: member.acks}] : [];
  if (member) identity = null; // A withdrawal is final for its key.
  identity ||= await generateIdentity();
  const group = {coalition_id: coalitionId, offer_id: offer.offer_id, hash, demo, relay_signer: relaySigner,
    name: offer.package.description, expires_at: offer.expires_at, joined_at: new Date().toISOString(),
    identity, records: await signTerms(chosen), acks: [], past};
  // Saved before it is sent: if the reply is lost or the tab closes now, the same records can
  // be sent again. If another tab got here first, its terms stand.
  const added = await (past.length ? updateGroup(group).then(() => true) : addGroup(group)).catch(() => null);
  const earlier = added === false ? await savedGroup(coalitionId) : null;
  if (earlier) restore(earlier);
  else member = {signer: identity.id, records: group.records, acks: [], past, kept: added ? 'saved' : 'unsaved', saved: added ? group : null};
  try {
    await refresh();
  } catch (error) {
    // Joining again was refused: they are back to having left, with the receipt for it.
    if (!member && before) {
      ({member, identity} = before);
      await persist();
      el('choose-section').hidden = true;
      await refresh();
    }
    throw error;
  }
  if (earlier) el('status').textContent = t('You had already joined this group in this browser, so your earlier terms stand.');
  el('joined-heading').focus?.();
}

/** Take up whatever another tab has signed since, so two tabs can't sign conflicting changes. */
async function latest() {
  const saved = member.kept === 'saved' && await savedGroup(coalitionId).catch(() => null);
  if (saved && (saved.identity.id !== member.signer || saved.records.length > member.records.length)) {
    restore(saved);
    await refresh();
    throw new Error(t('You changed this in another tab. Here is the latest.'));
  }
}

async function withdraw() {
  await latest();
  await add([await signRecord({type: 'accord.withdrawal', version: '0.1', coalition_id: coalitionId, offer_id: offer.offer_id}, identity)]);
}

/** Save newly signed records, then send them. */
async function add(records) {
  member.records = [...member.records, ...records];
  await persist();
  await refresh();
  el('joined-heading').focus?.();
}

async function persist() {
  if (!member.saved) return;
  member.saved = {...member.saved, records: member.records, acks: member.acks};
  await updateGroup(member.saved).catch(() => {});
}

const hasLeft = () => member.records.at(-1)?.type === 'accord.withdrawal' && member.acks.length === member.records.length;

/** Send whatever the relay hasn't acknowledged. Identical records are never counted twice. */
async function deliver() {
  for (let i = member.acks.length; i < member.records.length; i++) {
    const record = member.records[i];
    const {ack} = await request(route() + '/records', 'POST', {record});
    if (ack?.type !== 'accord.ack' || ack.signer !== relaySigner || ack.coalition_id !== coalitionId ||
        ack.record_hash !== await sha256(canonicalize(record)) || !await verifyRecord(ack)) {
      throw new Error(t('The relay’s receipt does not verify.'));
    }
    member.acks = [...member.acks, ack];
    await persist();
  }
}

/** Was the record refused for good? Rate limits, timeouts and server errors can be retried. */
const refused = (error) => error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);

async function refresh() {
  let problem = null;
  if (member.acks.length < member.records.length) {
    try {
      await deliver();
    } catch (error) {
      if (!refused(error)) {
        showUnconfirmed();
        throw error;
      }
      problem = ['late', 'already_settled'].includes(error.message) ? new Error(t('The group has already closed, so nothing can change now.')) : error;
      // What the relay refused doesn't count. Whatever it accepted before that still does.
      member.records = member.records.slice(0, member.acks.length);
      if (!member.records.some((record) => record.type === 'accord.approval')) {
        // Not in the group, so there is nothing to come back to: let them choose again.
        if (member.saved) await removeGroup(coalitionId).catch(() => {});
        member = null;
        el('joined-section').hidden = true;
        if (Date.now() <= Date.parse(offer.expires_at)) setUpTerms();
        throw problem;
      }
      await persist();
    }
  }
  // In this order, so a group that settles in between is in the log if it is in the summary.
  const summary = await request(route());
  const log = await request(route() + '/log');
  showOffer(summary);
  const settlement = summary.offers[0]?.settlement || null;
  const published = log.entries.map((entry) => entry.record)
    .filter((record) => record.offer_id === offer.offer_id && record.signer === member.signer);
  const approval = (member.records.length ? member.records : published).filter((record) => record.type === 'accord.approval').at(-1);
  if (!approval) throw new Error(t('This group has no signed approval from the buyer in this link.'));
  const receipts = [...member.past, member].flatMap(({records, acks}) =>
    acks.map((ack, i) => ({kind: records[i].type.replace('accord.', ''), ack})));
  const report = await audit({coalition: {coalition_id: coalitionId, relay_signer: relaySigner}, offer, log, claim: settlement,
    receipts, signer: member.signer, format: pounds});
  const signed = [];
  for (const entry of log.entries) if (entry.record.type === 'accord.withdrawal' && await verifyRecord(entry.record)) signed.push(entry);
  const left = hasLeft() || withdrawnSigners(offer, signed, {coalitionId}).has(member.signer);
  showJoined(approval, settlement, report, left);
  if (problem) throw problem;
}

function showUnconfirmed() {
  const leaving = member.records.at(-1).type === 'accord.withdrawal';
  el('choose-section').hidden = true;
  el('joined-heading').textContent = t('Not confirmed yet');
  el('joined-text').textContent = leaving
    ? t('Your withdrawal is signed, but the relay hasn’t confirmed it, so you may still be in the group. Check again to send it.')
    : member.kept === 'saved'
      ? t('Your signed terms are saved here, but the relay hasn’t confirmed them. Check again to send the same terms; you won’t be counted twice.')
      : t('The relay hasn’t confirmed your terms. Keep this page open and check again to send the same terms; you won’t be counted twice.');
  for (const id of ['joined-meta', 'joined-check']) el(id).textContent = '';
  for (const id of ['close', 'receipt', 'result', 'result-text', 'from-link', 'options', 'rejoin']) el(id).hidden = true;
  el('refresh').hidden = false;
  el('joined-section').hidden = false;
}

function showJoined(approval, settlement, report, left) {
  const priced = isPriced(offer);
  const terms = {price: priced && pounds(approval.max_price_minor), n: approval.min_group, role: approval.role && roleName(approval.role)};
  const fromLink = member.kept === 'link';
  const over = Boolean(settlement) || Date.now() > Date.parse(offer.expires_at);
  el('choose-section').hidden = true;
  el('joined-heading').textContent = left ? t('You’ve withdrawn') : settlement || fromLink ? t('Your receipt') : t('You’re in the group');
  el('joined-text').textContent = left ? t('You left this group before it closed, so you’re not committed to anything.')
    : !priced ? (approval.role ? t('You agreed to come as {role} if at least {n} join.', terms) : t('You agreed to come if at least {n} join.', terms)) +
      (approval.needs ? ' ' + t('Also needed: {needs}.', {needs: needsText(approval.needs)}) : '')
    : fromLink ? t('You agreed to pay up to {price} each if at least {n} join.', terms)
    : t('You agreed to pay up to {price} each if at least {n} join. Your limit never left this browser.', terms);
  if (!settlement && over) el('joined-text').textContent += ' ' + t('The offer has closed and the relay is working out the result. Check again in a minute.');
  else if (!settlement && !demo && !left) el('joined-text').textContent += ' ' + t('The group settles on {date}. Come back to this page to see the result.', {date: closes()});
  el('joined-meta').textContent = member.acks.length
    ? t('Receipt #{seq} from the relay · your key for this group {key}…', {seq: member.acks.at(-1).seq, key: member.signer.slice(0, 12)})
    : t('Your key for this group {key}…', {key: member.signer.slice(0, 12)});
  el('close').hidden = !demo || over || fromLink;
  el('options').hidden = over || fromLink || left;
  el('confirm-withdraw').hidden = true;
  el('rejoin').hidden = over || fromLink || !left;
  el('refresh').hidden = Boolean(settlement) && report.ok;

  // The relay's answer is shown as a result only if the public record gives the same one here.
  for (const id of ['result', 'result-text']) el(id).hidden = !settlement;
  el('joined-check').className = report.ok ? 'note' : 'verdict fail';
  el('joined-check').textContent = !report.ok ? t('Something doesn’t add up. {reason}', {reason: report.message})
    : settlement ? t('Worked out again in this browser from the group’s {n} signed records: same result.', {n: report.records})
      : left ? t('Checked just now: your signed withdrawal is in the group’s public record.')
        : t('Checked just now: your signed approval is in the group’s public record.');
  if (settlement) showResult(settlement, report, left);

  const link = receiptLink({offer_id: offer.offer_id, hash, coalition_id: coalitionId, demo, signer: member.signer});
  // Reloading or changing language now reopens this receipt instead of starting again.
  history.replaceState(null, '', link);
  el('receipt-url').value = link;
  el('receipt-note').textContent = !priced ? (member.kept === 'saved'
    ? t('Saved in this browser. To open your receipt on another device, or if this browser’s data is cleared, keep this link.')
    : t('This browser couldn’t save your place. Keep this link: it’s your way back to this receipt.'))
    : member.kept === 'saved' ? t('Saved in this browser. To open your receipt on another device, or if this browser’s data is cleared, keep this link. It doesn’t contain your limit.')
    : t('This browser couldn’t save your place. Keep this link: it’s your way back to this receipt. It doesn’t contain your limit.');
  el('receipt').hidden = fromLink;
  el('from-link').hidden = !fromLink;
  const own = new URL(location.pathname, location.origin);
  own.search = new URLSearchParams({offer: offer.offer_id, h: hash, ...(demo ? {demo: '1'} : {}), ...(demo && !settlement ? {group: coalitionId} : {})});
  el('join-yourself').href = own.href;
  own.searchParams.delete('group');
  el('again').hidden = !demo || !settlement || !offer.roles;
  el('again-link').href = own.href;
  el('saved-link').href = location.pathname;
  el('joined-section').hidden = false;
}

// ---- 4. The result -----------------------------------------------------------------------

async function close() {
  await request(route() + '/demo-close/' + encodeURIComponent(offer.offer_id), 'POST');
  await refresh();
}

/** Why a group without a deal fell short: "40 people said yes. Healer: 3 of 4." */
function shortfall({counted, missing}) {
  return t('{n} said yes, but the group still fell short.', {n: counted}) + ' ' + missing.map(({reason, have, need}) =>
    reason === 'size' ? t('People: {have} of {need}.', {have, need}) : t('{role}: {have} of {need}.', {role: roleName(reason), have, need})).join(' ') +
    ' ' + t('Nobody is committed.');
}

function showResult(settlement, report, left) {
  const checked = report.ok;
  const included = settlement.included?.includes(member.signer);
  el('result-text').textContent = !checked ? t('The relay’s result could not be confirmed.')
    : settlement.outcome !== 'SETTLED' ? (isPriced(offer) ? t('No deal. Nobody is committed.') : shortfall(report))
      : !isPriced(offer) ? (left ? t('It’s going ahead without you, with {n} people.', {n: settlement.size})
        : included ? t('It’s going ahead: {n} people, and you’re one of them.', {n: settlement.size})
          : t('It’s going ahead with {n} people, without you: your conditions weren’t met.', {n: settlement.size}))
      : left ? t('The group settled without you: {n} people at {price} each.', {n: settlement.size, price: pounds(settlement.price_minor)})
      : included ? t('The group settled: {n} people at {price} each. You are in it.', {n: settlement.size, price: pounds(settlement.price_minor)})
        : t('The group settled: {n} people at {price} each, without you: that size or price is outside your terms.', {n: settlement.size, price: pounds(settlement.price_minor)});
  el('result-text').className = 'verdict ' + (checked && settlement.outcome === 'SETTLED' && included ? 'pass' : 'info');
  const verifier = location.hostname === '127.0.0.1' ? './verify.html' : './verify';
  el('verify-link').href = verifier + '?' + new URLSearchParams({coalition: coalitionId, h: hash});
}

/** Open the terms form again: to change terms, or to join again after leaving. */
function chooseAgain() {
  setUpTerms();
  const current = hasLeft() ? null : member.records.filter((record) => record.type === 'accord.approval').at(-1);
  if (current) el('minimum').value = String(current.min_group);
  if (current?.role) el('role').value = current.role;
  if (current?.needs) el('need').value = String(current.needs[0].min);
  el('ceiling').value = ''; // It was never saved.
  el('choose-heading').textContent = current ? t('Your new terms') : t('Your terms');
  el('join').textContent = current ? t('Sign new terms') : t('Sign and join');
  el('keep').hidden = false;
  el('joined-section').hidden = true;
  preview();
  el(isPriced(offer) ? 'ceiling' : offer.roles ? 'role' : 'minimum').focus();
}

function keepTerms() {
  el('choose-section').hidden = true;
  el('joined-section').hidden = false;
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(el('receipt-url').value);
    el('receipt-copy').textContent = t('Copied');
  } catch {
    el('receipt-url').select();
    el('receipt-copy').textContent = t('Select and copy the link');
  }
}

// ---- Wiring ------------------------------------------------------------------------------

async function step(task) {
  if (busy) return;
  busy = true;
  if (failed) el('status').textContent = t('Offer checked in this browser: signed by {vendor}.', {vendor: data(offer.supplier.name)});
  failed = false;
  for (const button of document.querySelectorAll('main button')) button.disabled = true;
  try {
    await task();
  } catch (error) {
    failed = true;
    el('status').textContent = t('Could not complete this step. {reason}', {reason: error.message});
  } finally {
    busy = false;
    for (const button of document.querySelectorAll('main button')) button.disabled = false;
    if (!el('choose-section').hidden) preview();
  }
}

el('join').addEventListener('click', () => step(join));
el('refresh').addEventListener('click', () => step(refresh));
el('close').addEventListener('click', () => step(close));
el('change').addEventListener('click', chooseAgain);
el('rejoin').addEventListener('click', chooseAgain);
el('keep').addEventListener('click', keepTerms);
el('withdraw').addEventListener('click', () => { el('confirm-withdraw').hidden = false; el('stay').focus(); });
el('stay').addEventListener('click', () => { el('confirm-withdraw').hidden = true; el('withdraw').focus(); });
el('withdraw-yes').addEventListener('click', () => step(withdraw));
el('receipt-copy').addEventListener('click', copyLink);
el('joined-heading').tabIndex = -1;

try {
  await load();
} catch (error) {
  el('status').textContent = error.message;
}
