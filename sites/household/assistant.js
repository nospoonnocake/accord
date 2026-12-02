// A chat box on the website view for questions about the purchase: what is being bought,
// how the group price works, what you'd be committing to.
//
// This is a scripted helper, not an AI model. Every answer is built in this page from the
// signed offer and from what has happened in this session, and nothing typed here is sent
// or stored. That keeps the street page's one-destination promise intact (the private
// budget lives on this page, so a model provider must never be reachable from it).

import {h} from './viz/dom.js';
import {beat} from './viz/motion.js';
import {t} from './l10n.js';

/** What the helper can talk about. Each answer is a list of short paragraphs built from the facts. */
const TOPICS = [
  {
    id: 'what', ask: t('What exactly am I buying?'),
    keys: t('buying, buy, product, package, panel, battery, kwp, kwh, install, include, supplier, who sells, what is it, what do i get').split(',').map((k) => k.trim()),
    answer: (f) => [
      t('{product}, sold and installed by {supplier}.', {product: f.product, supplier: f.supplier}),
      t('It’s a group offer: the price per home depends on how many homes on your street buy together. The offer is open until {date}.', {date: f.closes}),
      t('The package and its prices come from an offer the supplier has signed. This page checked that signature before showing it to you.'),
    ],
  },
  {
    id: 'save', ask: t('How does this save me money?'),
    keys: t('save, saving, cheaper, price, cost, discount, money, tier, how much, pay less, worth').split(',').map((k) => k.trim()),
    answer: (f) => {
      const p = f.format;
      const first = f.tiers[0], last = f.tiers.at(-1);
      const out = [t('The supplier charges less per home as more homes buy together: {prices}.',
        {prices: f.tiers.map((tier) => t('{price} at {group} or more', {price: p(tier.price), group: tier.group})).join(', ')})];
      if (last.price < first.price) {
        out.push(t('That’s {saving} less per home at {n} homes than at {smallest}, or {total} across a street of {n}.',
          {saving: p(first.price - last.price), n: last.group, smallest: first.group, total: p((first.price - last.price) * last.group)}));
      }
      // Two whole sentences: how many have pledged (and the price that gives), then what one more tier would bring.
      const n = f.count;
      const pledged = f.price == null
        ? (n === 1 ? t('So far {n} household has pledged.', {n}) : t('So far {n} households have pledged.', {n}))
        : (n === 1 ? t('So far {n} household has pledged, which puts the price at {price} each.', {n, price: p(f.price)})
          : t('So far {n} households have pledged, which puts the price at {price} each.', {n, price: p(f.price)}));
      const ahead = !f.next ? t('That is the lowest price in the offer.')
        : f.next.need === 1 ? t('{n} more home and every home in the group pays {price}, including the ones who joined first.', {n: f.next.need, price: p(f.next.price)})
          : t('{n} more homes and every home in the group pays {price}, including the ones who joined first.', {n: f.next.need, price: p(f.next.price)});
      out.push(pledged + ' ' + ahead);
      out.push(t('You never pay more than the price you approve, and only if the group reaches the size you asked for.'));
      return out;
    },
  },
  {
    id: 'how', ask: t('How does it work?'),
    keys: t('how does it work, how it works, how do i, steps, process, pledge, approve, what happens, explain').split(',').map((k) => k.trim()),
    answer: (f) => [
      t('1. Set a private budget. It stays in this browser.'),
      t('2. Pledge: say the most you’d pay and the smallest group you’d join. This commits you to nothing.'),
      t('3. Approve: the same terms, now as a commitment tied to the supplier’s signed offer.'),
      t('4. When the offer closes on {date}, the largest group whose members all accept its size and price settles. Everyone in it pays the same price.', {date: f.closes}),
      t('5. You get a signed receipt, and your browser can work the result out again for itself.'),
    ],
  },
  {
    id: 'commit', ask: t('What am I committing to?'),
    keys: t('commit, obligat, bound, binding, contract, have to buy, locked in, tied').split(',').map((k) => k.trim()),
    answer: (f) => [
      t('A pledge commits you to nothing. It only shows the street what you’d accept.'),
      t('An approval is the commitment: you agree to buy at up to the price you choose, but only if at least your minimum number of households also approve by {date}.', {date: f.closes}),
      t('If the group that forms doesn’t meet your terms, you’re simply not in it.') +
        (f.approval ? ' ' + t('Yours says: up to {price}, if {n} or more households.', {price: f.format(f.approval.max), n: f.approval.min}) : ''),
    ],
  },
  {
    id: 'short', ask: t('What if not enough neighbours join?'),
    keys: t('not enough, too few, fewer, drop out, drops out, neighbour, neighbor, no deal, minimum, falls through, fail').split(',').map((k) => k.trim()),
    answer: (f) => [
      t('The supplier needs at least {n} homes. If no group that size has members who all accept its price and its size, there is no deal and nobody is committed.', {n: f.minGroup}),
      t('If a smaller group does work at a higher price, it settles without anyone whose terms it doesn’t meet. You are never moved to a price you didn’t approve.'),
    ],
  },
  {
    id: 'private', ask: t('Who can see my budget?'),
    keys: t('budget, ceiling, private, privacy, who can see, who sees, my data, share, personal, secret').split(',').map((k) => k.trim()),
    answer: () => [
      t('Nobody. Your budget stays in this browser and is never put in a record.'),
      t('What becomes public is only what you choose to sign: the price you’d accept and the smallest group you’d join.'),
      t('You can check that. After you set your budget, “Behind the scenes” lists every request this page has made.'),
      t('What you type in this chat stays on this page too.'),
    ],
  },
  {
    id: 'change', ask: t('Can I change my mind?'),
    keys: t('cancel, change my mind, undo, back out, refund, withdraw, reverse, regret').split(',').map((k) => k.trim()),
    answer: (f) => [
      t('Until you press Confirm, nothing is sent, and Cancel always backs out.'),
      t('A pledge can be replaced, and it commits you to nothing anyway.'),
      t('An approval can be replaced by a new one from you until the offer closes on {date}. The latest one counts. This demo has no separate withdraw button.', {date: f.closes}),
    ],
  },
  {
    id: 'trust', ask: t('Do I have to trust this site?'),
    keys: t('trust, safe, scam, secure, verify, prove, honest, cheat, relay, tamper, fraud').split(',').map((k) => k.trim()),
    answer: () => [
      t('Less than usual. Every record is signed, and the group’s result follows from the published records by a fixed rule.'),
      t('Once the group settles, your browser can download the records, check every signature and work the result out again. That’s step 6, Verify.'),
      t('What that can’t prove: that each key is a real household, or that every record received was published. If yours were left out, the signed acknowledgement you hold is your proof.'),
    ],
  },
  {
    id: 'status', ask: t('Where do things stand for me?'),
    keys: t('status, where am i, stand, what next, whats next, what now, so far, my pledge, my approval, my order, progress, have i, did i, am i in').split(',').map((k) => k.trim()),
    answer: (f) => {
      const p = f.format;
      const s = f.settlement;
      const n = f.count;
      if (s && !s.settled) return [t('The group closed without a deal: no group met everyone’s terms, so nobody is committed.')];
      if (s && s.included) return [t('The group settled: {n} households at {price} each, and your household is in it.', {n: s.size, price: p(s.price)}),
        f.verified ? t('Your browser has re-checked that result from the published records.') : t('You can check that yourself with Verify, on the receipt.')];
      if (s) return [t('The group settled at {n} households and {price} each, without your household.', {n: s.size, price: p(s.price)}),
        f.approval ? t('The settled price or size didn’t meet the terms you approved.') : t('You pledged but didn’t approve, and only approvals count.')];
      if (f.approval) return [t('You’ve approved: up to {price}, if at least {n} households confirm by {date}. It’s #{seq} in the public log.',
        {price: p(f.approval.max), n: f.approval.min, date: f.closes, seq: f.approval.seq}), t('Next, the group closes and settles.')];
      if (f.pledge) return [t('You’ve pledged: up to {price} in a group of {group} or more. It’s #{seq} in the public log, and it commits you to nothing.',
        {price: p(f.pledge.max), group: f.pledge.min, seq: f.pledge.seq}), t('To buy, approve the offer.')];
      if (f.budgetSet) return [t('You’ve set a private budget. Next, choose the terms you’d pledge.')];
      return [t('You’re looking at the offer.') + ' ' + (f.price == null
        ? (n === 1 ? t('{n} household has pledged so far.', {n}) : t('{n} households have pledged so far.', {n}))
        : (n === 1 ? t('{n} household has pledged so far, at {price} each.', {n, price: p(f.price)})
          : t('{n} households have pledged so far, at {price} each.', {n, price: p(f.price)}))), t('Join the group to carry on.')];
    },
  },
  {
    id: 'demo', ask: t('Is this real?'),
    keys: t('real, demo, simulat, fake, actually buy, charge, payment, card, test').split(',').map((k) => k.trim()),
    answer: (f) => [
      t('This is a demo. The {n} neighbours are simulated, the supplier is made up, and nothing is bought or charged.', {n: f.simulated}),
      t('The mechanics are real, though: real signatures, a real public log, and a settlement you can verify.'),
    ],
  },
];

/** The topic a typed question is most about, or null. Longer matching phrases count for more. */
function match(text) {
  const q = ' ' + text.toLowerCase().replace(/[^\p{L}\p{N}£ ]+/gu, ' ') + ' ';
  let best = null, score = 0;
  for (const topic of TOPICS) {
    const hit = topic.keys.reduce((n, key) => n + (q.includes(key) ? key.length : 0), 0);
    if (hit > score) { best = topic; score = hit; }
  }
  return best;
}

/**
 * :param mount: element to build the chat in (the website frame).
 * :param options: { facts: () => what is true about the offer and this session right now }.
 * :return: { enable(), ask(text) }.
 */
export function createAssistant(mount, {facts}) {
  const log = h('div', {class: 'chat-log', role: 'log', 'aria-live': 'polite'});
  const chips = h('div', {class: 'chat-chips'});
  const input = h('input', {type: 'text', class: 'chat-input', placeholder: t('Ask about this purchase'), 'aria-label': t('Your question'), autocomplete: 'off', maxlength: 200});
  const send = h('button', {type: 'button', class: 'chat-send', 'aria-label': t('Send your question'), text: '→'});
  const close = h('button', {type: 'button', class: 'chat-close', 'aria-label': t('Close the chat'), text: '×'});
  const panel = h('section', {class: 'chat-panel', hidden: true, 'aria-label': t('Questions about this purchase')},
    h('header', {class: 'chat-head'}, h('div', null, h('b', {text: t('Questions about this purchase')}),
      h('small', {text: t('A scripted helper, not an AI model. Nothing you type leaves this page.')})), close),
    log, chips, h('div', {class: 'chat-form'}, input, send));
  const launch = h('button', {type: 'button', class: 'chat-launch', 'aria-expanded': 'false', hidden: true},
    h('i', {'aria-hidden': 'true'}), t('Questions?'));
  mount.append(h('div', {class: 'chat fx'}, launch, panel));
  // The launcher sits in the shop's own header bar, beside its Demo tag, when the page has one.
  const head = document.querySelector('.site-head');
  if (head) head.insertBefore(launch, head.querySelector('em'));
  const asked = new Set();
  let started = false;
  let turn = 0;

  const bubble = (who, paragraphs) => {
    const node = h('div', {class: 'chat-msg is-' + who}, ...paragraphs.map((text) => h('p', {text})));
    log.append(node);
    log.scrollTop = log.scrollHeight;
    return node;
  };

  /** Offer the questions most useful next: where things stand once something has happened, then what hasn't been asked. */
  function suggest() {
    const f = facts();
    const order = ['save', 'what', 'how', 'commit', 'private', 'short', 'change', 'trust', 'demo'];
    if (f.pledge || f.settlement) order.unshift('status');
    const next = order.filter((id) => !asked.has(id)).slice(0, 4);
    chips.replaceChildren(...next.map((id) => {
      const topic = TOPICS.find((t) => t.id === id);
      return h('button', {type: 'button', class: 'chat-chip', text: topic.ask, onclick: () => ask(topic.ask, topic)});
    }));
  }

  async function ask(text, topic = match(text)) {
    const question = text.trim();
    if (!question) return;
    const mine = ++turn;
    bubble('you', [question]);
    const typing = bubble('bot', ['…']);
    typing.classList.add('is-typing');
    await beat(520);
    typing.remove();
    if (mine !== turn) return;
    if (topic) {
      asked.add(topic.id);
      bubble('bot', topic.answer(facts()));
    } else {
      bubble('bot', [t('I’m a scripted helper for this demo, so I only know about this purchase: what you’re buying, how the group price works and what you’d be committing to. Try one of the questions below.')]);
    }
    suggest();
  }

  function open() {
    panel.hidden = false;
    launch.hidden = true;
    launch.setAttribute('aria-expanded', 'true');
    if (!started) {
      started = true;
      bubble('bot', [t('Hi. Ask me about this purchase: what you’re buying, how buying with your street saves money, and what you’d be committing to.')]);
    }
    suggest();
    input.focus({preventScroll: true});
  }

  function shut() {
    panel.hidden = true;
    launch.hidden = false;
    launch.setAttribute('aria-expanded', 'false');
    launch.focus({preventScroll: true});
  }

  const submit = () => { const text = input.value; input.value = ''; ask(text); };
  launch.onclick = open;
  close.onclick = shut;
  send.onclick = submit;
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); submit(); }
    if (event.key === 'Escape') shut();
  });

  return {
    /** Show the launcher, once there is an offer to answer questions about. */
    enable() { launch.hidden = !panel.hidden; },
    ask,
  };
}
