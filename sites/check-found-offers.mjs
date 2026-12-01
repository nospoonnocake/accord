import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {EXTENSION_KEY, offerHash, tierPrice} from '../packages/accord-core/src/index.js';

// Use the two published files with a fixture index so discovery can run before
// either supplier is advertised. The browser runs its normal action and renderer.
export async function checkFoundOffers({call, evaluate, until, openHousehold}) {
  const offers = await Promise.all(['a','b'].map(async suffix => JSON.parse(
    await readFile(new URL('./suppliers/supplier-' + suffix + '/offer.json', import.meta.url), 'utf8'))));
  const ads = await Promise.all(offers.map(async offer => ({
    offer_id:offer.offer_id, offer_hash:await offerHash(offer), offer_url:offer.supplier.origin + '/offer.json',
    supplier_origin:offer.supplier.origin, supplier_signer:offer.signer, package_id:offer.package.id
  })));
  const unknown = 'https://unlisted.example';
  const marker = 'INDEX_DESCRIPTION_FIXTURE';
  const entry = {status:'active', tags:['accord-offer'], description:marker, extensions:{
    [EXTENSION_KEY]: {version:'0.1', role:'relay', relay:'https://accord-relay.accord-relay.workers.dev/v0',
      offers:[...ads, {...ads[0], supplier_origin:unknown, offer_url:unknown + '/offer.json'},
        {...ads[1], offer_hash:ads[0].offer_hash}]}
  }};
  await openHousehold();
  await evaluate(`(() => {
    const files = ${JSON.stringify(Object.fromEntries(offers.map(o => [o.supplier.origin + '/offer.json', o])))};
    window.discoveryRequests = [];
    window.fetch = async (url, options) => {
      window.discoveryRequests.push(String(url));
      if (String(url) === 'https://api.nandaindex.org/api/v1/search?q=accord-offer') return Response.json({results:[${JSON.stringify(entry)}]});
      if (files[url] && options.redirect === 'error' && options.credentials === 'omit') return Response.json(files[url]);
      throw new Error('Unexpected discovery destination');
    };
  })()`);
  await evaluate(`(async () => {
    const {LlmClient} = await import('./runtime/llm.js');
    window.discoveryInput=[];
    LlmClient.prototype.chat = async ({messages}) => {
      window.discoveryInput.push(messages);
      if (messages.at(-1).role === 'tool') return {content:'Compared offers.',toolCalls:[]};
      return {content:'',toolCalls:[{id:crypto.randomUUID(),type:'function',
        function:{name:'website_find_offers',arguments:'{}'}}]};
    };
    await window.__nsweb.engine.run('Compare solar suppliers.');
  })()`);
  const modelInput = await evaluate('JSON.stringify(window.discoveryInput)');
  for (const offer of offers) assert.ok(modelInput.includes(offer.supplier.name));
  assert.ok(!modelInput.includes(marker) && !modelInput.includes(unknown));
  assert.ok(!(await evaluate('window.discoveryRequests')).some(url => url.startsWith(unknown)));
  const issues = await evaluate('document.querySelector("#found-offers").textContent');
  assert.ok(issues.includes(unknown) && issues.includes('hash_mismatch'));
  const links = await evaluate('[...document.querySelectorAll("#found-offers a")].map(a=>a.href)');
  assert.equal(links.length,2);
  for (const [i, href] of links.entries()) {
    const offer = offers[i];
    assert.equal(new URL(href).searchParams.get('h'), ads[i].offer_hash);
    const summary = {coalition_id:'fixture-street', pledges:{count:19,simulated:19}, offers:[{offer,
      projection:{outcome:'SETTLED',size:19,price_minor:tierPrice(offer,19)}}]};
    const script = await call('Page.addScriptToEvaluateOnNewDocument', {source:`
      const realFetch=window.fetch;
      window.fetch=async (url,options)=>{
        if(String(url).endsWith('/v0/demo-coalitions')){
          if(JSON.parse(options.body).offer_id!==${JSON.stringify(offer.offer_id)}) throw new Error('Wrong offer requested');
          return Response.json(${JSON.stringify(summary)});
        }
        if(String(url).endsWith('/fixture-street/log')) return Response.json({entries:[]});
        return realFetch(url,options);
      };
    `});
    try {
      await call('Page.navigate',{url:href});
      await until(() => evaluate('Boolean(document.querySelector("#tour-start")?.getClientRects().length)'), 'chosen street');
      assert.ok((await evaluate('document.querySelector("#pdp-by").textContent')).includes(offer.supplier.name));
      assert.equal(await evaluate('document.querySelector("#price").textContent'), i === 0 ? '£8,900' : '£8,700');
    } finally { await call('Page.removeScriptToEvaluateOnNewDocument',script); }
  }
  console.log('PASS: both verified offers open the selected street; invalid and untrusted entries cannot join; index text stays outside model input.');
}
