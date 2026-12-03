// The organiser's page. It checks its own signed call in the visitor's browser, as any other
// page could, and shows what one more player would change by running Accord's settlement rule
// on the demo group. It sends nothing: the player signs on their own page.

import {offerHash, settleRounds, validateOffer, validateRecord, verifyRecord} from './vendor/accord-core/index.js';

const SIGNER = '7eN7syyzGytr1ZXPbmDAqCJ3FmJw80k4oOpYLnNBDsM';
const JOIN = 'https://accord-household.pages.dev/join';
// The simulated players the relay puts in a new demo group for this call (relay/src/coalition.js).
const DEMO = {tank: 4, healer: 3, damage: 32};
const HELP = {tank: 'Holds the front', healer: 'Keeps everyone alive', damage: 'Everything else'};
const PLURAL = {tank: 'tanks', healer: 'healers', damage: 'damage'};
// Where each role's windows are: columns, spacing and the first window. One more than the demo
// group fills, so there is always a dark window waiting for the visitor.
const WINDOWS = {
  tank: {columns: 2, x: 62, y: 308, dx: 34, dy: 34, slots: 5, shape: 'M-6 10v-20h12v20z'},
  healer: {columns: 2, x: 273, y: 136, dx: 38, dy: 58, slots: 4, shape: 'M-9 15v-20a9 9 0 0 1 18 0v20z'},
  damage: {columns: 11, x: 372, y: 330, dx: 17, dy: 30, slots: 33, shape: 'M-3.5 9v-18h7v18z'},
};
const el = (id) => document.getElementById(id);
const svg = (name, attributes) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
};

function draw(counts, added) {
  el('windows').replaceChildren(...Object.entries(WINDOWS).flatMap(([role, {columns, x, y, dx, dy, slots, shape}]) =>
    Array.from({length: slots}, (_, i) => svg('path', {
      d: shape,
      transform: `translate(${x + (i % columns) * dx} ${y + Math.floor(i / columns) * dy})`,
      class: `${role} ${i < counts[role] ? 'lit' : 'dark'}${role === added && i === counts[role] - 1 ? ' you' : ''}`,
    }))));
  el('counts').textContent = Object.entries(counts).map(([role, n]) => `${n} ${PLURAL[role]}`).join(' · ');
}

/** What the rule gives if the group were these players, each happy with the call's own minimum. */
function result(offer, counts) {
  const players = Object.entries(counts).flatMap(([role, n]) =>
    Array.from({length: n}, (_, i) => ({signer: `${role}-${i}`, min_group: offer.min_group, role})));
  return {total: players.length, ...settleRounds(offer, players)};
}

function choose(offer, hash, role) {
  const counts = {...DEMO, [role]: DEMO[role] + 1};
  const {total, missing, result: {outcome}} = result(offer, counts);
  const on = outcome === 'SETTLED';
  draw(counts, role);
  el('keep').dataset.open = String(on);
  el('outcome').dataset.on = String(on);
  el('outcome').textContent = on
    ? `The raid is on: ${total} players, ${counts.healer} of them healers.`
    : `${total} players said yes, and there’s no raid. ` + missing.map(({reason, have, need}) =>
      reason === 'size' ? `It has ${have} of ${need} players.` : `It has ${have} of the ${need} ${PLURAL[reason]} it needs.`).join(' ');
  const link = new URL(document.documentElement.dataset.join || JOIN);
  link.search = new URLSearchParams({offer: offer.offer_id, h: hash, demo: '1', role, min: String(offer.min_group)});
  el('join').href = link.href;
  el('join').removeAttribute('aria-hidden');
}

async function load() {
  const response = await fetch('offer.json', {cache: 'no-store'});
  if (!response.ok) throw new Error('The signed call could not be loaded. Try again in a minute.');
  const offer = await response.json();
  if (offer.signer !== SIGNER || !validateRecord(offer).ok || !validateOffer(offer).ok || !await verifyRecord(offer)) {
    throw new Error('This call failed its signature check, so it can’t be joined here.');
  }
  if (Date.now() > Date.parse(offer.expires_at)) throw new Error('This call has closed.');
  const hash = await offerHash(offer);
  el('terms').textContent = `"min_group": ${offer.min_group},\n"needs": ${JSON.stringify(offer.needs)}`;
  el('roles').replaceChildren(...offer.roles.map(({id, name}) => {
    const label = document.createElement('label');
    const input = Object.assign(document.createElement('input'), {type: 'radio', name: 'role', value: id});
    input.addEventListener('change', () => choose(offer, hash, id));
    const words = document.createElement('span');
    words.append(Object.assign(document.createElement('b'), {textContent: name}), Object.assign(document.createElement('small'), {textContent: HELP[id]}));
    label.className = id;
    label.append(input, words);
    return label;
  }));
  document.querySelector('#play fieldset').disabled = false;
  // A reload can restore the visitor's earlier choice.
  const chosen = document.querySelector('#roles input:checked');
  if (chosen) choose(offer, hash, chosen.value);
  el('status').textContent = 'Call checked in this browser: signed by Emberwick Raiders’ key. Nothing is signed or sent from this page. You sign on your own.';
}

// Scale the photo, and the keep on its monitor, to the space there is: beside the call on a wide
// page, with the monitor at the left; above it on a narrow one, from the monitor to the player.
function fit() {
  const {width, height} = el('keep').getBoundingClientRect();
  const wide = matchMedia('(min-width: 60rem)').matches;
  const scale = wide ? Math.max(height / 1333, width / 2600) : Math.max(width / 1190, height / 1000);
  el('photo').style.transform = wide ? `scale(${scale}) translate(-160px, ${(height / scale - 1333) / 2}px)` : `scale(${scale}) translate(-150px, -200px)`;
}
new ResizeObserver(fit).observe(el('keep'));

el('play').addEventListener('submit', (event) => event.preventDefault());
draw(DEMO);
load().catch((error) => { el('status').textContent = error.message; el('status').dataset.failed = 'true'; });
