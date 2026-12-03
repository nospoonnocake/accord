import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {EXTENSION_KEY, advertiseOffer} from '../packages/accord-core/src/index.js';

// The agent prepares, the person signs. Only the model's replies and the index are scripted:
// the action, the page's own comparison, the join page and the relay run for real.
const LIMIT = '8637.41';   // typed on the join page only
const LIMIT_MINOR = '863741';

export async function checkPreparedTerms({call, evaluate, until, openHousehold}) {
  const offers = await Promise.all(['a', 'b'].map(async suffix => JSON.parse(
    await readFile(new URL('./suppliers/supplier-' + suffix + '/offer.json', import.meta.url), 'utf8'))));
  const entry = {status: 'active', tags: ['accord-offer'], extensions: {[EXTENSION_KEY]: {version: '0.1', role: 'relay',
    relay: 'https://accord-relay.accord-relay.workers.dev/v0', offers: await Promise.all(offers.map(advertiseOffer))}}};
  const text = (id) => `document.getElementById('${id}').textContent`;

  /** Ask through the page's form. The scripted model searches, then makes these choices in turn. */
  async function prepare(homes, choices) {
    await openHousehold();
    await evaluate(`(async () => {
      const files = ${JSON.stringify(Object.fromEntries(offers.map(o => [o.supplier.origin + '/offer.json', o])))};
      window.sent = [];
      window.fetch = async (url, options) => {
        window.sent.push(String(url) + ' ' + (options?.body || ''));
        if (String(url) === 'https://api.nandaindex.org/api/v1/search?q=accord-offer') return Response.json({results: [${JSON.stringify(entry)}]});
        if (files[url]) return Response.json(files[url]);
        throw new Error('Unexpected destination: ' + url);
      };
      const {LlmClient} = await import('./runtime/llm.js');
      const steps = [['website_find_offers', {}], ...${JSON.stringify(choices)}.map(c => ['website_prepare_terms', c])];
      window.seen = [];
      LlmClient.prototype.chat = async ({messages, tools}) => {
        window.seen.push(JSON.stringify(messages));
        window.toolNames = tools.map(t => t.function.name);
        const next = steps.shift();
        if (!next) return {content: 'Prepared.', toolCalls: []};
        return {content: '', toolCalls: [{id: crypto.randomUUID(), type: 'function', function: {name: next[0], arguments: JSON.stringify(next[1])}}]};
      };
      document.getElementById('expected').value = '${homes}';
      document.getElementById('prepare-form').requestSubmit();
    })()`);
    await until(() => evaluate('!document.getElementById("prepare").disabled && window.seen.length > 1'), 'the prepared terms');
  }

  const [lumenfold, sunmere] = offers;
  // A good choice, after one with a group size the offer doesn't have.
  await prepare(20, [{offer_id: lumenfold.offer_id, min_group: 18, expected_group: 20}, {offer_id: lumenfold.offer_id, min_group: 20, expected_group: 20}]);
  const seen = await evaluate('window.seen.at(-1)');
  assert.match(seen, /must be one of this offer’s group sizes: 15, 20/);
  assert.match(seen, /signed\\+":false/);
  assert.equal(await evaluate(text('prepared-terms')), 'Up to £8,500 each, only if at least 20 homes join.');
  assert.match(await evaluate(text('prepared-check')), /none is cheaper at 20 homes/);
  assert.match(await evaluate('document.querySelector(".prepared-reply").textContent'), /Your assistant says: “Prepared\.”/);
  const link = await evaluate('document.getElementById("review-terms").href');
  assert.deepEqual([...new URL(link).searchParams.keys()], ['offer', 'h', 'demo', 'min'], 'the link holds only public terms');
  assert.ok(!(await evaluate('window.toolNames')).some(name => /sign|pledge|approve|join/.test(name)), 'the agent has no tool that commits');
  assert.ok(!(await evaluate('window.sent')).some(request => request.includes('/v0/')), 'preparing sends nothing to the relay');

  // A poor choice is shown as poor, against the number the visitor gave, not the model's.
  await prepare(25, [{offer_id: sunmere.offer_id, min_group: 30, expected_group: 30}]);
  const warned = await evaluate(text('prepared-check'));
  assert.match(warned, /Lumenfold Solar \(simulated\) is cheaper at 25 homes: £8,500/);
  assert.match(warned, /need 30 homes, more than the 25 you expect/);

  // An offer that was never verified gets no card.
  await prepare(20, [{offer_id: 'offer-made-up', min_group: 20, expected_group: 20}]);
  assert.equal(await evaluate('document.getElementById("prepared").childElementCount'), 0);
  assert.match(await evaluate(text('prepare-status')), /didn’t prepare any terms/);
  console.log('PASS: the agent prepares terms only from verified offers; a dearer choice is flagged; nothing is signed or sent.');

  // The person reviews, with a limit the agent never sees, and signs.
  const setLimit = (value) => evaluate(`(() => { const c = document.getElementById('ceiling'); c.value = '${value}'; c.dispatchEvent(new Event('input')); })()`);
  const form = () => until(() => evaluate('document.getElementById("choose-section")?.hidden === false'), 'the join form');
  const record = await call('Page.addScriptToEvaluateOnNewDocument', {source: `window.sent = [];
    const realFetch = window.fetch; window.fetch = (url, options) => { window.sent.push(String(url) + ' ' + (options?.body || '')); return realFetch(url, options); };`});
  try {
    await call('Page.navigate', {url: link});
    await form();
    assert.equal(await evaluate('document.getElementById("minimum").value'), '20');
    assert.equal(await evaluate('document.getElementById("ceiling").value'), '');
    assert.equal(await evaluate('document.getElementById("join").disabled'), true, 'nothing can be signed before a limit is entered');
    assert.match(await evaluate(text('suggested')), /up to £8,500 each, only if at least 20 join/);
    // With this limit and a smaller group allowed, the person's terms differ from the agent's.
    await setLimit(9000);
    assert.equal(await evaluate(text('suggested-check')), 'These are the suggested terms.');
    await evaluate(`(() => { const m = document.getElementById('minimum'); m.value = '15'; m.dispatchEvent(new Event('input')); })()`);
    assert.match(await evaluate(text('suggested-check')), /not the suggested terms/);
    await evaluate(`(() => { const m = document.getElementById('minimum'); m.value = '20'; m.dispatchEvent(new Event('input')); })()`);
    await setLimit(8000);
    assert.equal(await evaluate('document.getElementById("join").disabled'), true, 'a limit under every price overrides the suggestion');
    await setLimit(LIMIT);
    await evaluate('document.getElementById("join").click()');
    await until(() => evaluate('!document.getElementById("close").hidden && !document.getElementById("close").disabled'), 'the signed terms');
    const sent = await evaluate('window.sent');
    assert.ok(sent.some(r => r.includes('"accord.approval"') && r.includes('"max_price_minor":850000') && r.includes('"min_group":20')));
    assert.ok(!sent.some(r => r.includes(LIMIT) || r.includes(LIMIT_MINOR)), 'the private limit is in no request');
    await evaluate('document.getElementById("close").click()');
    await until(() => evaluate('!document.getElementById("result").hidden'), 'the result');
    assert.match(await evaluate(text('result-text')), /20 people at £8,500 each\. You are in it\./);

    // A group size the offer doesn't have is not a suggestion.
    const odd = new URL(link);
    odd.searchParams.set('min', '17');
    await call('Page.navigate', {url: odd.href});
    await form();
    assert.equal(await evaluate('document.getElementById("suggested").hidden'), true);
  } finally { await call('Page.removeScriptToEvaluateOnNewDocument', record); }
  console.log('PASS: the buyer reviewed the prepared terms, entered a limit the agent never saw, signed, and the group settled with them in it.');
}
