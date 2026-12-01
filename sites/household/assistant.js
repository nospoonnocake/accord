// A chat box on the website view for questions about the purchase: what is being bought,
// how the group price works, what you'd be committing to.
//
// This is a scripted helper, not an AI model. Every answer is built in this page from the
// signed offer and from what has happened in this session, and nothing typed here is sent
// or stored. That keeps the street page's one-destination promise intact (the private
// budget lives on this page, so a model provider must never be reachable from it).

import {h} from './viz/dom.js';
import {beat} from './viz/motion.js';

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

/** What the helper can talk about. Each answer is a list of short paragraphs built from the facts. */
const TOPICS = [
  {
    id: 'what', ask: 'What exactly am I buying?',
    keys: ['buying', 'buy', 'product', 'package', 'panel', 'battery', 'kwp', 'kwh', 'install', 'include', 'supplier', 'who sells', 'what is it', 'what do i get'],
    answer: (f) => [
      `${f.product}, sold and installed by ${f.supplier}.`,
      `It’s a group offer: the price per home depends on how many homes on your street buy together. The offer is open until ${f.closes}.`,
      'The package and its prices come from an offer the supplier has signed. This page checked that signature before showing it to you.',
    ],
  },
  {
    id: 'save', ask: 'How does this save me money?',
    keys: ['save', 'saving', 'cheaper', 'price', 'cost', 'discount', 'money', 'tier', 'how much', 'pay less', 'worth'],
    answer: (f) => {
      const p = f.format;
      const first = f.tiers[0], last = f.tiers.at(-1);
      const out = [`The supplier charges less per home as more homes buy together: ${f.tiers.map((t) => p(t.price) + ' at ' + t.group + ' or more').join(', ')}.`];
      if (last.price < first.price) {
        out.push(`That’s ${p(first.price - last.price)} less per home at ${last.group} homes than at ${first.group}, or ${p((first.price - last.price) * last.group)} across a street of ${last.group}.`);
      }
      out.push(`So far ${plural(f.count, 'household has', 'households have')} pledged` + (f.price == null ? '.' : `, which puts the price at ${p(f.price)} each.`) +
        (f.next ? ` ${plural(f.next.need, 'more home', 'more homes')} and every home in the group pays ${p(f.next.price)}, including the ones who joined first.` : ' That is the lowest price in the offer.'));
      out.push('You never pay more than the price you approve, and only if the group reaches the size you asked for.');
      return out;
    },
  },
  {
    id: 'how', ask: 'How does it work?',
    keys: ['how does it work', 'how it works', 'how do i', 'steps', 'process', 'pledge', 'approve', 'what happens', 'explain'],
    answer: (f) => [
      '1. Set a private budget. It stays in this browser.',
      '2. Pledge: say the most you’d pay and the smallest group you’d join. This commits you to nothing.',
      '3. Approve: the same terms, now as a commitment tied to the supplier’s signed offer.',
      `4. When the offer closes on ${f.closes}, the largest group whose members all accept its size and price settles. Everyone in it pays the same price.`,
      '5. You get a signed receipt, and your browser can work the result out again for itself.',
    ],
  },
  {
    id: 'commit', ask: 'What am I committing to?',
    keys: ['commit', 'obligat', 'bound', 'binding', 'contract', 'have to buy', 'locked in', 'tied'],
    answer: (f) => [
      'A pledge commits you to nothing. It only shows the street what you’d accept.',
      `An approval is the commitment: you agree to buy at up to the price you choose, but only if at least your minimum number of households also approve by ${f.closes}.`,
      'If the group that forms doesn’t meet your terms, you’re simply not in it.' +
        (f.approval ? ` Yours says: up to ${f.format(f.approval.max)}, if ${f.approval.min} or more households.` : ''),
    ],
  },
  {
    id: 'short', ask: 'What if not enough neighbours join?',
    keys: ['not enough', 'too few', 'fewer', 'drop out', 'drops out', 'neighbour', 'neighbor', 'no deal', 'minimum', 'falls through', 'fail'],
    answer: (f) => [
      `The supplier needs at least ${f.minGroup} homes. If no group that size has members who all accept its price and its size, there is no deal and nobody is committed.`,
      'If a smaller group does work at a higher price, it settles without anyone whose terms it doesn’t meet. You are never moved to a price you didn’t approve.',
    ],
  },
  {
    id: 'private', ask: 'Who can see my budget?',
    keys: ['budget', 'ceiling', 'private', 'privacy', 'who can see', 'who sees', 'my data', 'share', 'personal', 'secret'],
    answer: () => [
      'Nobody. Your budget stays in this browser and is never put in a record.',
      'What becomes public is only what you choose to sign: the price you’d accept and the smallest group you’d join.',
      'You can check that. After you set your budget, “Behind the scenes” lists every request this page has made.',
      'What you type in this chat stays on this page too.',
    ],
  },
  {
    id: 'change', ask: 'Can I change my mind?',
    keys: ['cancel', 'change my mind', 'undo', 'back out', 'refund', 'withdraw', 'reverse', 'regret'],
    answer: (f) => [
      'Until you press Confirm, nothing is sent, and Cancel always backs out.',
      'A pledge can be replaced, and it commits you to nothing anyway.',
      `An approval can be replaced by a new one from you until the offer closes on ${f.closes}. The latest one counts. This demo has no separate withdraw button.`,
    ],
  },
  {
    id: 'trust', ask: 'Do I have to trust this site?',
    keys: ['trust', 'safe', 'scam', 'secure', 'verify', 'prove', 'honest', 'cheat', 'relay', 'tamper', 'fraud'],
    answer: () => [
      'Less than usual. Every record is signed, and the group’s result follows from the published records by a fixed rule.',
      'Once the group settles, your browser can download the records, check every signature and work the result out again. That’s step 6, Verify.',
      'What that can’t prove: that each key is a real household, or that every record received was published. If yours were left out, the signed acknowledgement you hold is your proof.',
    ],
  },
  {
    id: 'status', ask: 'Where do things stand for me?',
    keys: ['status', 'where am i', 'stand', 'what next', 'whats next', 'what now', 'so far', 'my pledge', 'my approval', 'my order', 'progress', 'have i', 'did i', 'am i in'],
    answer: (f) => {
      const p = f.format;
      const s = f.settlement;
      if (s && !s.settled) return ['The group closed without a deal: no group met everyone’s terms, so nobody is committed.'];
      if (s && s.included) return [`The group settled: ${s.size} households at ${p(s.price)} each, and your household is in it.`,
        f.verified ? 'Your browser has re-checked that result from the published records.' : 'You can check that yourself with Verify, on the receipt.'];
      if (s) return [`The group settled at ${s.size} households and ${p(s.price)} each, without your household.`,
        f.approval ? 'The settled price or size didn’t meet the terms you approved.' : 'You pledged but didn’t approve, and only approvals count.'];
      if (f.approval) return [`You’ve approved: up to ${p(f.approval.max)}, if at least ${f.approval.min} households confirm by ${f.closes}. It’s #${f.approval.seq} in the public log.`, 'Next, the group closes and settles.'];
      if (f.pledge) return [`You’ve pledged: up to ${p(f.pledge.max)} in a group of ${f.pledge.min} or more. It’s #${f.pledge.seq} in the public log, and it commits you to nothing.`, 'To buy, approve the offer.'];
      if (f.budgetSet) return ['You’ve set a private budget. Next, choose the terms you’d pledge.'];
      return [`You’re looking at the offer. ${plural(f.count, 'household has', 'households have')} pledged so far` + (f.price == null ? '.' : `, at ${p(f.price)} each.`), 'Join the group to carry on.'];
    },
  },
  {
    id: 'demo', ask: 'Is this real?',
    keys: ['real', 'demo', 'simulat', 'fake', 'actually buy', 'charge', 'payment', 'card', 'test'],
    answer: (f) => [
      `This is a demo. The ${f.simulated} neighbours are simulated, the supplier is made up, and nothing is bought or charged.`,
      'The mechanics are real, though: real signatures, a real public log, and a settlement you can verify.',
    ],
  },
];

/** The topic a typed question is most about, or null. Longer matching phrases count for more. */
function match(text) {
  const q = ' ' + text.toLowerCase().replace(/[^a-z0-9£ ]+/g, ' ') + ' ';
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
  const input = h('input', {type: 'text', class: 'chat-input', placeholder: 'Ask about this purchase', 'aria-label': 'Your question', autocomplete: 'off', maxlength: 200});
  const send = h('button', {type: 'button', class: 'chat-send', 'aria-label': 'Send your question', text: '→'});
  const close = h('button', {type: 'button', class: 'chat-close', 'aria-label': 'Close the chat', text: '×'});
  const panel = h('section', {class: 'chat-panel', hidden: true, 'aria-label': 'Questions about this purchase'},
    h('header', {class: 'chat-head'}, h('div', null, h('b', {text: 'Questions about this purchase'}),
      h('small', {text: 'A scripted helper, not an AI model. Nothing you type leaves this page.'})), close),
    log, chips, h('div', {class: 'chat-form'}, input, send));
  const launch = h('button', {type: 'button', class: 'chat-launch', 'aria-expanded': 'false', hidden: true},
    h('i', {'aria-hidden': 'true'}), 'Questions?');
  mount.append(h('div', {class: 'chat fx'}, launch, panel));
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
      bubble('bot', ['I’m a scripted helper for this demo, so I only know about this purchase: what you’re buying, how the group price works and what you’d be committing to. Try one of the questions below.']);
    }
    suggest();
  }

  function open() {
    panel.hidden = false;
    launch.hidden = true;
    launch.setAttribute('aria-expanded', 'true');
    if (!started) {
      started = true;
      bubble('bot', ['Hi. Ask me about this purchase: what you’re buying, how buying with your street saves money, and what you’d be committing to.']);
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
