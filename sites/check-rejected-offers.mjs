import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {generateIdentity, offerHash, signRecord, verifyRecord} from '../packages/accord-core/src/index.js';

// The two preview servers serve disposable copies. Only this test browser sees
// the fixture issuer and substituted relay response.
export async function checkRejectedOffers({household, supplier, openHousehold, requestOffer, call, evaluate, until}) {
  const offerPath = path.join(supplier, 'offer.json');
  const trustPath = path.join(household, 'trusted-offer.js');
  const original = await readFile(offerPath, 'utf8');
  const trust = await readFile(trustPath, 'utf8');
  const a = JSON.parse(original);
  const changed = {...a, tiers: a.tiers.map(tier => ({...tier, price_minor: tier.price_minor + 100}))};
  let script;
  await call('Page.enable', {});
  await call('Network.enable', {});
  await call('Network.setCacheDisabled', {cacheDisabled:true});
  try {
    await writeFile(offerPath, JSON.stringify(changed));
    await openHousehold();
    await requestOffer('allow');
    assert.match(await evaluate('document.querySelector("#offer-error")?.textContent || ""'), /signature/i);
    assert.equal(await evaluate('document.querySelector("#join-offer") === null'), true);

    const key = await generateIdentity();
    const discovered = await signRecord(a, key);
    const substituted = await signRecord(changed, key);
    assert.ok(await verifyRecord(discovered) && await verifyRecord(substituted));
    assert.equal(discovered.offer_id, substituted.offer_id);
    await writeFile(trustPath, trust.replace(a.signer, key.id));
    await writeFile(offerPath, JSON.stringify(discovered));
    await openHousehold();
    await requestOffer('allow');
    const join = await evaluate('document.querySelector("#join-offer").href');
    assert.equal(new URL(join).searchParams.get('h'), await offerHash(discovered));
    script = await call('Page.addScriptToEvaluateOnNewDocument', {source: `
      const fetchNormally = window.fetch;
      window.fetch = (url, options) => String(url).endsWith('/v0/demo-coalitions')
        ? Promise.resolve(Response.json({offers:[{offer:${JSON.stringify(substituted)}}]}))
        : fetchNormally(url, options);`});
    await call('Page.navigate', {url:join});
    await until(() => evaluate('document.querySelector("#message")?.textContent.includes("does not match")'), 'same-ID substitution');
    assert.equal(await evaluate('document.querySelector("#tour-start").getClientRects().length'), 0);
    console.log('PASS: rejected an altered supplier offer and a validly signed same-ID substitution.');
  } finally {
    if (script) await call('Page.removeScriptToEvaluateOnNewDocument', {identifier:script.identifier});
    await writeFile(trustPath, trust);
    await writeFile(offerPath, original);
  }
}
