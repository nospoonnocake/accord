import assert from 'node:assert/strict';

// Optional real-relay exercise for sites/check-local-offer.mjs --street.
export async function checkStreet({call, evaluate, until, publicSite}) {
  const click = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').click()');
  const text = id => evaluate('document.getElementById(' + JSON.stringify(id) + ').textContent');
  const visible = id => until(() => evaluate('Boolean(document.getElementById(' + JSON.stringify(id) + ')?.getClientRects().length)'), id);
  const origin = publicSite ? 'https://accord-household.pages.dev' : 'http://127.0.0.1:8081';
  await call('Page.navigate', {url:origin + '/street.html'});
  await visible('ceiling');
  assert.equal(await text('count'),'19');
  assert.equal(await text('price'),'£8,900');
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
  await click('review');
  await visible('cancel');
  await click('cancel');
  assert.equal(await evaluate('window.bodies.length'),2);
  await click('review');
  await visible('confirm');
  await click('confirm');
  await visible('close');
  await click('close');
  await visible('receipt');
  assert.match(await text('result'), /20 households settled at £8,500 each. Your household is included/);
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
