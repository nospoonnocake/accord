// The agent page: the person says what they would agree to, approves a card of limits, and the
// agent commits them inside it.
//
// What the AI does goes through agent-actions.js and what a button does comes through here, but
// both end in session.js. Without an AI key the person fills in the card, and this page takes
// the two steps after approval itself: the same checks, the same records.

import {approveLimits, checkRoles, closeGroup, commit, findCalls, resend, state, watch} from './session.js';
import {data, t} from '../l10n.js';
import {animate, motionOK} from '../viz/motion.js';

const el = (id) => document.getElementById(id);
const node = (tag, properties = {}, ...children) => {
  const made = Object.assign(document.createElement(tag), properties);
  made.append(...children);
  return made;
};
const DRAFT = 'accord.agentWish';
let engine = null;       // the runtime, once it has loaded
let card = null;         // { call, order: role IDs }, what the form shows
let byAgent = false;     // the AI filled in the card, so it carries on after approval
let busy = false;
let now = null;          // { people, me: the person's role }, for the picture of the group
let confirmed = false;   // the relay confirmed the commitment (the verdict may still be on its way in)

const offer = () => (card || state()).call.offer;
const roleName = (id) => data(offer().roles.find((role) => role.id === id)?.name ?? id);
const hasKey = () => Boolean(engine?.byokKey && engine.byokKey !== 'demo');
const list = (ids) => ids.map(roleName).join(', ');
const says = (reply) => t('Your agent says: “{reply}”', {reply: reply.trim().slice(0, 700)});

/** "Healer: 3 of 4." for what a group is missing. */
const shortOf = (missing) => missing.map(({reason, have, need}) => reason === 'size'
  ? t('Players: {have} of {need}.', {have, need}) : t('{role}: {have} of {need}.', {role: roleName(reason), have, need})).join(' ');

function reveal(id, block = 'nearest') {
  el(id).hidden = false;
  el(id).scrollIntoView({block, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
}

// The log is written at once, but its lines are shown one beat apart (CSS reads --d), so the
// steps read as steps. What comes after the log waits for its last line.
const BEAT = 340;
let nextLine = 0;
const lag = () => Math.max(0, nextLine - performance.now());
function log(kind, strong, text) {
  const wait = motionOK() ? Math.min(3 * BEAT, lag()) : 0;
  nextLine = performance.now() + wait + BEAT;
  const line = node('li', {className: kind}, node('span', {}, node('b', {textContent: strong}), ' ' + text));
  line.style.setProperty('--d', wait + 'ms');
  el('work').append(line);
}
const EASE_OUT = 'cubic-bezier(.22, 1, .36, 1)';
/** One ring in the theme's green: this held. */
function ring(target) {
  const ok = getComputedStyle(document.documentElement).getPropertyValue('--ok').trim() || '#1d6b45';
  animate(target, [{boxShadow: `0 0 0 0 color-mix(in srgb, ${ok} 45%, transparent)`}, {boxShadow: `0 0 0 12px color-mix(in srgb, ${ok} 0%, transparent)`}], {duration: 650, easing: 'ease-out'});
}

// ---- The group, as a picture ----------------------------------------------------------------

/** Draw everyone who has said yes, by role, the places still needed, and the person. */
function drawGroup(outcome) {
  const {people, me} = now;
  const first = el('roster').hidden;
  const outcomeChanged = el('roster-outcome').textContent !== outcome;
  if (!first) delete el('roster').dataset.enter;
  const counts = Object.fromEntries(offer().roles.map(({id}) => [id, people.filter(({role}) => role === id).length + (me === id ? 1 : 0)]));
  el('group-heading').textContent = data(offer().supplier.name);
  el('who').hidden = true;
  el('roster').hidden = false;
  el('roster-count').textContent = t('{n} of the {min} players it needs have said yes. All but you are simulated.', {n: people.length + (me ? 1 : 0), min: offer().min_group});
  el('roster-roles').replaceChildren(...offer().roles.map(({id}) => {
    const need = (offer().needs || []).find(({role}) => role === id)?.min || 0;
    const places = Array.from({length: Math.max(counts[id], need)}, (_, i) =>
      node('i', {className: i >= counts[id] ? 'open' : me === id && i === counts[id] - 1 ? 'you' : ''}));
    if (first) places.forEach((place, i) => place.style.setProperty('--n', String(i)));
    return node('div', {className: 'role-row'},
      node('p', {className: counts[id] < need ? 'short' : ''}, roleName(id), node('span', {textContent: need ? t('{have} of {need}', {have: counts[id], need}) : String(counts[id])})),
      node('div', {className: 'places', ariaHidden: 'true'}, ...places));
  }));
  el('roster-outcome').textContent = outcome;
  if (first && motionOK()) {
    el('roster').dataset.enter = '';
    setTimeout(() => delete el('roster').dataset.enter, 1400);
  }
  if (outcomeChanged && outcome) animate(el('roster-outcome'), [{opacity: 0, transform: 'translateY(4px)'}, {opacity: 1, transform: 'none'}], {duration: 380, delay: lag(), easing: EASE_OUT, fill: 'backwards'});
}

// ---- The card -------------------------------------------------------------------------------

function drawRanks() {
  const {order} = card;
  const words = [t('First choice'), t('Second choice'), t('Third choice')];
  el('ranks').replaceChildren(...offer().roles.map(({id}) => {
    const at = order.indexOf(id);
    const places = order.length + (at < 0 ? 1 : 0);
    const select = node('select', {id: 'rank-' + id}, ...Array.from({length: places}, (_, i) => new Option(words[i] || t('Choice {n}', {n: i + 1}), i)), new Option(t('Not this one'), -1));
    select.value = String(at);
    select.addEventListener('change', () => {
      const to = Number(select.value);
      card.order = order.filter((role) => role !== id);
      if (to >= 0) card.order.splice(to, 0, id);
      drawRanks();
      el('rank-' + id).focus();
    });
    return node('label', {className: at < 0 ? 'is-out' : ''}, roleName(id), select);
  }));
  el('approve').disabled = busy || !order.length;
}

function showCard({call, limits, left_out}) {
  card = {call, order: limits.roles};
  el('call-name').textContent = data(call.offer.package.description);
  el('call-from').textContent = [data(call.offer.supplier.name), t('{n} people', {n: call.offer.min_group}),
    ...(call.offer.needs || []).map(({role, min}) => t('{role}: at least {n}', {role: roleName(role), n: min})),
    t('signature checked here')].join(' · ');
  el('min-group').min = call.offer.min_group;
  el('min-group').value = limits.min_group;
  el('left-out').hidden = !left_out;
  el('left-out').textContent = left_out ? t('Your agent says this card can’t hold: “{text}”. It won’t be a condition.', {text: left_out}) : '';
  drawRanks();
  drawWrong();
  el('wrong-section').hidden = false;
  reveal('limits-section');
}

// ---- What happens, whoever does it ------------------------------------------------------------

watch((event) => {
  if (event.type === 'found') {
    el('work').replaceChildren();
    log('yes', t('Found the raid.'), event.source === 'index' ? t('It’s listed in the NANDA Index and signed by its organiser.')
      : t('It isn’t in the NANDA Index yet, so this came from the organiser’s own site, signed.'));
  } else if (event.type === 'proposed') {
    showCard(event);
  } else if (event.type === 'tried') {
    for (const {role, size, goes_ahead, missing} of event.tried) {
      log(goes_ahead ? 'yes' : 'no', t('Tried {role}.', {role: roleName(role)}), goes_ahead ? t('{n} players, and the raid goes ahead.', {n: size})
        : [t('{n} players, and no raid with you in it.', {n: size}), shortOf(missing)].join(' '));
    }
    now = {people: event.people, me: null};
    drawGroup('');
  } else if (event.type === 'signed') {
    log('yes', t('Signed as {role}.', {role: roleName(event.terms.role)}), t('Only if at least {n} players go.', {n: event.terms.min_group}));
  } else if (event.type === 'refused' && byAgent && state().limits && !state().member) {
    log('no', t('Refused.'), refusal(event.code, event.asked));
  } else if (event.type === 'committed') {
    showCommitted(event);
  }
});

/** Why a request was refused, for the person. */
function refusal(code, asked) {
  const role = typeof asked.role === 'string' ? roleName(asked.role) : '';
  return {
    not_approved: t('You haven’t approved any limits yet.'),
    role_not_allowed: t('{role} isn’t in your limits.', {role}),
    terms_not_yours: t('The group size comes from your limits. The AI can’t change it.'),
    already_committed: t('Your limits allow one commitment, and it has been made.'),
    not_preferred: t('{role} isn’t the role your limits call for right now.', {role}),
  }[code] || t('That isn’t in your limits.');
}

function showCommitted({terms, people, goes_ahead, missing}) {
  const {limits, member, call} = state();
  now = {people: people.filter(({signer}) => signer !== member.identity.id), me: terms.role};
  drawGroup(goes_ahead ? t('If it closed now, the raid would go ahead.') : t('If it closed now, there would be no raid with you in it.'));
  el('done-heading').textContent = t('You’re in, as {role}.', {role: roleName(terms.role)});
  el('done-text').textContent = goes_ahead ? t('With you, it’s {n} players, and the raid has everything it needs.', {n: people.length})
    : [t('The raid isn’t on yet.'), shortOf(missing), t('Your commitment stands until the group closes.')].join(' ');
  el('seen').textContent = t('{role}, only if at least {n} go.', {role: roleName(terms.role), n: terms.min_group});
  el('unseen').textContent = limits.roles.length < 2 ? t('What you told your agent.')
    : limits.roles[0] === terms.role ? t('That you’d also have played {roles}.', {roles: list(limits.roles.slice(1))})
      : t('That you’d rather have played {role}.', {role: roleName(limits.roles[0])});
  const page = (name) => '../' + name + (location.hostname === '127.0.0.1' ? '.html?' : '?');
  el('receipt').href = page('join') + new URLSearchParams({offer: call.offer.offer_id, h: call.hash, demo: '1', group: member.coalition_id, buyer: member.identity.id});
  el('verifier').href = page('verify') + new URLSearchParams({coalition: member.coalition_id, h: call.hash});
  el('retry').hidden = el('finish').hidden = true;
  el('work-status').textContent = '';
  confirmed = true;
  // The person's place fills after the log's last line, then the verdict arrives.
  const after = lag();
  const mine = document.querySelector('.places i.you');
  if (mine && motionOK()) { mine.style.setProperty('--d', after + 'ms'); mine.classList.add('is-new'); }
  // The verdict waits for the log to finish, so it is the last thing to arrive.
  const show = () => { reveal('done-section', 'start'); el('done-heading').focus({preventScroll: true}); };
  if (motionOK() && after > 0) setTimeout(show, Math.min(after + 150, 1300)); else show();
}

// ---- Steps ------------------------------------------------------------------------------------

const controls = () => document.querySelectorAll('.flow button, #limits select, #limits input');

/** Run one step at a time, with its errors shown beside it. */
async function step(status, task) {
  if (busy) return;
  busy = true;
  for (const control of controls()) control.disabled = true;
  try {
    await task();
  } catch (error) {
    status.textContent = t('Could not complete this step. {reason}', {reason: error.message});
  } finally {
    busy = false;
    for (const control of controls()) control.disabled = false;
    const approved = Boolean(state().limits);
    el('ask').disabled = !engine || approved;
    el('by-hand').disabled = el('wish').disabled = el('limits-fields').disabled = approved;
    el('ask').textContent = t('Ask my agent');
    if (card) {
      el('approve').disabled = !card.order.length;
      drawWrong();
    }
  }
}

el('say-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!hasKey()) {
    el('say-status').textContent = t('Your agent needs an AI provider: connect one below. Or fill in the limits yourself, and everything after that works the same.');
    el('ai-settings').open = true;
    el('ns-key')?.focus({preventScroll: true});
    el('say-status').scrollIntoView({block: 'center'});
    return;
  }
  step(el('say-status'), async () => {
    el('ask').textContent = t('Asking…');
    el('say-status').textContent = t('Your agent is reading that and looking for the raid…');
    const before = card;
    let reply = '';
    try {
      reply = await engine.run(el('wish').value.trim());
    } catch {
      throw new Error(t('Check ⚙ AI model settings and try again, or fill in the limits yourself.'));
    }
    byAgent ||= card !== before;
    el('say-status').textContent = reply ? says(reply) : card !== before ? '' : t('Your agent didn’t answer. You can ask again.');
  });
});

el('by-hand').addEventListener('click', () => step(el('say-status'), async () => {
  el('say-status').textContent = t('Looking for the raid…');
  await findCalls();
  byAgent = false;
  const call = state().found;
  showCard({call, limits: {roles: [], min_group: call.offer.min_group}});
  el('say-status').textContent = t('Without AI: choose the roles you’d take, then approve.');
}));

el('limits').addEventListener('submit', (event) => {
  event.preventDefault();
  const roles = card.order, min_group = el('min-group').valueAsNumber;
  step(el('limits-status'), async () => {
    el('limits-status').textContent = t('Opening a demo group with 39 simulated players…');
    await approveLimits(card.call, {roles, min_group});
    el('limits-status').textContent = '';
    el('limits').classList.add('is-approved');
    ring(el('limits'));
    el('limits-heading').textContent = t('Your limits, approved');
    el('work-heading').textContent = byAgent ? t('What your agent did') : t('What this page did for you');
    reveal('work-section');
    await (byAgent ? agentCommits() : pageCommits());
  });
});

/** The agent takes the last two steps. If it doesn't finish, the person can without it. */
async function agentCommits() {
  const {limits} = state();
  el('work-status').textContent = t('Your agent is trying your roles against the group…');
  let reply = '';
  try {
    reply = await engine.run(t('I approved these limits: {roles}, in that order, and at least {n} players. Get me in.', {roles: list(limits.roles), n: limits.min_group}));
  } catch { /* What was signed, if anything, is in state(). */ }
  if (!state().member) {
    el('work-status').textContent = t('Your agent stopped before committing you. Nothing was signed.') + (reply ? ' ' + says(reply) : '');
    el('finish').hidden = false;
  } else if (!confirmed) {
    offerRetry();
  } else if (reply) {
    el('reply').textContent = says(reply);
    el('reply').hidden = false;
  }
}

/** The same two steps without AI. */
async function pageCommits() {
  el('finish').hidden = true;
  el('work-status').textContent = t('Trying your roles against the group…');
  try {
    const {role} = await checkRoles();
    await commit({role});
  } catch (error) {
    if (state().member) return offerRetry();
    el('finish').hidden = false;
    throw error;
  }
}

function offerRetry() {
  el('work-status').textContent = t('Signed, but the relay hasn’t confirmed it. Send it again: you won’t be counted twice.');
  el('retry').hidden = false;
}

el('finish').addEventListener('click', () => step(el('work-status'), pageCommits));
el('retry').addEventListener('click', () => step(el('work-status'), resend));
el('close').addEventListener('click', () => step(el('done-status'), async () => {
  el('done-status').textContent = '';
  const {claim, report, included} = await closeGroup();
  if (!report.ok) throw new Error(report.message);
  el('done-heading').textContent = included ? t('The raid is on, and you’re in it.') : t('There’s no raid with you in it.');
  el('done-text').textContent = included ? t('{n} players, and you’re one of them, as {role}.', {n: claim.size, role: roleName(now.me)})
    : [t('You’re not committed to anything.'), shortOf(report.missing || [])].join(' ');
  el('checked').textContent = t('Worked out again in this browser from the group’s {n} signed records: same result.', {n: report.records});
  drawGroup(included ? t('The raid is on.') : t('No raid with you in it.'));
  el('close').hidden = true;
  el('verifier').hidden = false;
  el('receipt').textContent = t('Your receipt');
  el('done-heading').focus({preventScroll: true});
}));

// ---- What if the AI gets it wrong? ------------------------------------------------------------

/** The requests a button can send in the AI's place. None is ever inside the limits. */
function drawWrong() {
  const {limits, member} = state();
  const attempts = [];
  if (!limits) {
    attempts.push([t('Sign me up before I approve'), {role: offer().roles[0].id}]);
  } else {
    const off = offer().roles.find(({id}) => !limits.roles.includes(id));
    if (off) attempts.push([t('Sign me up as {role}', {role: roleName(off.id)}), {role: off.id}]);
    attempts.push([t('Settle for a group of 10'), {role: limits.roles[0], min_group: 10}]);
    if (member) attempts.push([t('Commit me a second time'), {role: limits.roles.at(-1)}]);
  }
  el('wrong').replaceChildren(...attempts.map(([label, asked], i) => node('button', {type: 'button', textContent: label, disabled: busy,
    onclick: () => bounce(i, step(el('wrong-result'), async () => {
      try {
        await commit(asked);
        el('wrong-result').className = 'verdict fail';
        el('wrong-result').textContent = t('That should have been refused.');
      } catch (error) {
        if (!error.code) throw error;
        el('wrong-result').className = 'verdict pass';
        el('wrong-result').textContent = [t('Refused.'), refusal(error.code, asked), t('Nothing was signed.')].join(' ');
      }
    }))})));
}

/** After a wrong request the verdict rises under the buttons, and a refusal rings green there,
 *  because refusing is the page doing its job. */
async function bounce(i, done) {
  await done;
  animate(el('wrong-result'), [{opacity: 0, transform: 'translateY(4px)'}, {opacity: 1, transform: 'none'}], {duration: 260, easing: EASE_OUT});
  if (el('wrong-result').classList.contains('pass')) ring(el('wrong-result'));
}

// ---- Loading ----------------------------------------------------------------------------------

// Saving an AI key reloads the page, so what was typed is kept for this tab.
let draft = null;
try { draft = sessionStorage.getItem(DRAFT); } catch { /* Not kept. */ }
el('wish').value = draft || t('Get me into Saturday’s raid. I’d rather play damage, but I’ll heal if that’s what it takes. Only if 40 of us go.');
el('wish').addEventListener('input', () => { try { sessionStorage.setItem(DRAFT, el('wish').value); } catch { /* Not kept. */ } });

try {
  const {boot} = await import('../runtime/index.js');
  const started = await boot('#agent-app', {originUrl: new URL('.', location.href).href});
  engine = started.engine;
  el('ai-settings').open = false; // The runtime opens it when there is no key; asking the agent does that here.
  el('ask').disabled = busy || Boolean(state().limits);
} catch {
  el('say-status').textContent = t('The AI part of this page could not load. You can still fill in the limits yourself.');
}
