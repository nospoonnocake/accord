import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {canonicalize, sha256} from '../packages/accord-core/src/index.js';

// Optional real-relay exercise for sites/check-local-offer.mjs --street.
export async function checkStreet({call, evaluate, until, publicSite, discoveredStreet}) {
  const click = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').click()');
  const text = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').textContent');
  const visible = id => until(() => evaluate('Boolean(document.getElementById(' + JSON.stringify(id) + ')?.getClientRects().length)'), id);
  const origin = publicSite ? 'https://accord-household.pages.dev' : 'http://127.0.0.1:8081';
  await call('Page.enable', {});
  await call('Page.addScriptToEvaluateOnNewDocument', {source: `
    window.projections = [];
    document.addEventListener('accord:projection', event => window.projections.push(event.detail));
  `});
  const street = new URL(discoveredStreet || '/street.html', origin);
  let expectedHash;
  if (!publicSite) {
    const source = new URL('../protocol/examples/offer-supplier-a.signed.json', import.meta.url);
    const offer = JSON.parse(await readFile(source, 'utf8'));
    expectedHash = await sha256(canonicalize(offer));
    assert.equal(street.searchParams.get('offer'), offer.offer_id);
    assert.equal(street.searchParams.get('h'), expectedHash);
    street.searchParams.set('h', expectedHash.slice(0, 12));
    await call('Page.navigate', {url:street.href});
    await until(() => evaluate('document.querySelector("#message")?.textContent.includes("does not match")'), 'offer mismatch');
    assert.equal(await evaluate('document.querySelector("#tour-start").getClientRects().length'), 0);
    street.searchParams.set('h', expectedHash);
  }
  await call('Page.navigate', {url:street.href});
  await visible('tour-start');
  await click('tour-start');
  await visible('ceiling');
  assert.equal(await text('count'),'19');
  assert.equal(await text('price'),'£8,900');
  const joined = () => evaluate('document.querySelectorAll("#members .joined").length');
  assert.equal(await joined(), 19);
  await evaluate(`window.bodies = []; window.accepted = []; const realFetch = window.fetch;
    window.fetch = async (path, opts) => {
      if (opts?.body) window.bodies.push(opts.body);
      const response = await realFetch(path, opts);
      if (String(path).endsWith('/records')) {
        window.accepted.push(response.status);
        if (window.accepted.length === 1) throw new Error('Simulated lost acknowledgement');
      }
      return response;
    };`);
  await evaluate('document.querySelector("#ceiling").value = "8301.37"');
  await click('review');
  await until(async () => (await text('message')).includes('exceeds'), 'local ceiling check');
  await evaluate('document.querySelector("#ceiling").value = "9137.42"');
  await click('review');
  await visible('cancel');
  assert.equal(await text('private-limit'),'£9,137.42');
  assert.equal(await text('public-limit'),'Up to £8,500, in a group of 20+');
  await click('cancel');
  assert.equal(await text('count'),'19');
  assert.equal(await evaluate('window.bodies.length'),0);
  await click('review');
  await visible('confirm');
  await click('confirm');
  await visible('retry');
  await click('retry');
  await visible('skip');
  assert.deepEqual(await evaluate('window.accepted'),[201,200]);
  assert.ok(await evaluate('window.bodies[0] === window.bodies[1]'));
  assert.equal(await text('count'),'20');
  assert.equal(await text('price'),'£8,500');
  assert.equal(await joined(),20);
  assert.match(await text('previous'), /19 households at £8,900/);
  await click('review');
  await visible('cancel');
  if (expectedHash) {
    await visible('approval-offer-reference');
    assert.equal(await evaluate('document.getElementById("approval-offer-reference").title'), expectedHash);
  }
  await click('cancel');
  assert.equal(await evaluate('window.bodies.length'),2);
  await click('review');
  await visible('confirm');
  await click('confirm');
  await visible('close');
  await click('close');
  await visible('receipt');
  if (expectedHash) {
    await visible('receipt-offer-reference');
    assert.equal(await evaluate('document.getElementById("receipt-offer-reference").title'), expectedHash);
  }
  assert.deepEqual(await evaluate('window.projections'), [
    {previous:null, current:{count:19, priceMinor:890000}},
    {previous:{count:19, priceMinor:890000}, current:{count:20, priceMinor:850000}}
  ]);
  assert.match(await text('result'), /20 households settled at £8,500 each. Your household is included/);
  const logUrl = new URL(await evaluate('document.getElementById("log").href'));
  const verifierUrl = new URL(await evaluate('document.getElementById("verify-link").href'));
  assert.equal(verifierUrl.origin,origin);
  assert.equal(verifierUrl.pathname,publicSite ? '/verify' : '/verify.html');
  assert.equal(verifierUrl.searchParams.get('coalition'),logUrl.pathname.split('/').at(-2));
  const approvedHash = expectedHash || await evaluate('document.getElementById("approval-offer-reference").title');
  assert.equal(verifierUrl.searchParams.get('h'), approvedHash);
  const {targetId} = await call('Target.createTarget', {url:'about:blank'});
  try {
    const {sessionId} = await call('Target.attachToTarget', {targetId, flatten:true});
    await call('Page.navigate', {url:verifierUrl.href}, sessionId);
    await until(() => evaluate('Boolean(document.querySelector("#report-head .verdict.pass"))', sessionId), 'fresh-tab settlement');
    assert.equal(await evaluate('window.opener === null', sessionId), true);
    assert.equal(await evaluate('document.querySelector("#offer-match").dataset.match', sessionId), 'true');
    assert.equal(await evaluate('document.querySelector("#offer-hash").textContent', sessionId), approvedHash);
    const loggedHash = await evaluate(`(async () => {
      const {offerHash} = await import('./vendor/accord-core/index.js');
      const log = await (await fetch(document.getElementById('raw-log').href)).json();
      const offerId = document.getElementById('offer-ref').textContent;
      const entry = log.entries.find(({record}) => record.type === 'accord.offer' && record.offer_id === offerId);
      return offerHash(entry.record);
    })()`, sessionId);
    assert.equal(loggedHash, approvedHash);
    console.log('PASS: a fresh tab verified the settlement and matched the full approved offer hash to the signed log.');
  } finally {
    await call('Target.closeTarget', {targetId});
  }
  await click('verify');
  await until(async () => (await text('verification')).includes('same 20 households qualify at £8,500'), 'local recomputation');
  // Remove one approval from the test browser's copy. The real public log stays intact.
  await evaluate(`const normalFetch = window.fetch; window.fetch = async (...args) => {
    const response = await normalFetch(...args);
    if (!String(args[0]).endsWith('/log')) return response;
    const log = await response.json();
    log.entries.splice(log.entries.findIndex(e => e.record.type === 'accord.approval'), 1);
    return Response.json(log);
  }`);
  await click('verify');
  await until(async () => (await text('verification')).includes('different settlement'), 'mismatching inputs');
  assert.doesNotMatch(await evaluate('JSON.stringify(window.bodies)'),/9137|913742|8301/);
  console.log('PASS: lost acknowledgement; identical signed pledge retried. Count stayed at 20.');
  console.log('PASS: browser reproduced the signed settlement and detected a mismatch in a modified local copy of the log.');
}
