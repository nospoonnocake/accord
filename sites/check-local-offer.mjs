// Run from the repo root with Node 22 and Chrome. Set CHROME_PATH outside Windows.
import assert from 'node:assert/strict';
import {checkStreetStatus} from './check-street-status.mjs';
import {spawn} from 'node:child_process';
import {cp, mkdtemp, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';

const profile = await mkdtemp(path.join(os.tmpdir(), 'accord-browser-'));
const scripts = '.upstream/skills/agentify-website/scripts/';
const children = [];
function start(command, args) {
  const child = spawn(command, args, {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  children.push(child);
  return child;
}
async function until(check, label) {
  for (let i = 0; i < 120; i++) {
    const value = await check();
    if (value) return value;
    await pause(150);
  }
  throw new Error('Timed out waiting for ' + label);
}
async function serve(folder, port, host) {
  const child = start(process.execPath, [scripts + 'serve_site.mjs',folder,'--port',port,'--open-as',host]);
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', code => reject(new Error('Preview server exited: ' + code)));
    child.once('error', reject);
  });
}
const publicStreet = process.argv.includes('--public-street');
const streetTest = process.argv.includes('--street');
const household = streetTest ? path.join(profile, 'household') : 'sites/household';
const supplier = streetTest ? path.join(profile, 'supplier') : 'sites/suppliers/supplier-a';
let discoveredStreet;
let ws;
try {
  if (!publicStreet) {
    if (streetTest) {
      await cp('sites/household', household, {recursive:true});
      await cp('sites/suppliers/supplier-a', supplier, {recursive:true});
    }
    await serve(household,'8081','127.0.0.1');
    await serve(supplier,'8082','localhost');
    if (streetTest) await serve('sites/suppliers/supplier-b','8083','localhost');
    for (const args of [['http://localhost:8082/lumenfold','--origin','http://127.0.0.1:8081'],
                        ...(streetTest ? [['http://localhost:8083/sunmere','--origin','http://127.0.0.1:8081']] : []),
                        ['http://127.0.0.1:8081/accord_household']]) {
      const child = start(process.execPath, [scripts + 'check_partner.mjs', ...args]);
      child.stdout.pipe(process.stdout);
      child.stderr.pipe(process.stderr);
      assert.equal(await new Promise(resolve => child.once('exit', resolve)), 0);
    }
  }
  start(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless','--disable-background-networking','--disable-extensions','--no-first-run',
     '--remote-debugging-port=0','--user-data-dir=' + profile,'about:blank']);
  const port = await until(async () => {
    try { return (await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]; }
    catch { return false; }
  }, 'test browser');
  const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve,reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  };
  async function call(method, params, sessionId) {
    const id = ++seq;
    const reply = new Promise(resolve => pending.set(id, resolve));
    ws.send(JSON.stringify({id,method,params,sessionId}));
    const response = await reply;
    if (response.error) throw new Error(response.error.message);
    return response.result;
  }
  async function evaluate(expression, sessionId) {
    const result = await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true}, sessionId);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  if (!publicStreet) {
    async function openHousehold() {
      await call('Page.navigate',{url:'http://127.0.0.1:8081/'});
      await until(() => evaluate('Boolean(window.__nsweb && !document.querySelector("#request").disabled)'), 'household runtime');
      // Replace only model inference. The consent UI, registry, iframe and supplier action run normally.
      await evaluate(`(async () => {
        const {LlmClient} = await import('./runtime/llm.js');
        const {requestText} = await import('./peer.js');
        window.__nsweb.engine.byokKey = 'local-test-placeholder';
        LlmClient.prototype.chat = async ({tools, messages}) => {
          if (messages.at(-1).role === 'tool') return {content:'Scripted explanation',toolCalls:[]};
          const names = tools.map(t => t.function.name);
          const name = names.includes('offer_explainer') ? 'offer_explainer' :
            names.includes('website_get_group_offer') ? 'website_get_group_offer' : 'lumenfold';
          return {content:'',toolCalls:[{id:crypto.randomUUID(),type:'function',function:{
            name, arguments:JSON.stringify(name === 'website_get_group_offer' ? {} : {request:requestText})}}]};
        };
      })()`);
    }
    async function requestOffer(choice) {
      await evaluate('document.querySelector("#request").click()');
      await until(() => evaluate('Boolean(document.querySelector(".ns-consent-actions"))'), 'consent card');
      await evaluate('document.querySelector("[data-d=' + choice + ']").click()');
      await until(() => evaluate('!document.querySelector("#request").disabled'), 'completed request');
    }
    await openHousehold();
    for (const choice of ['decline','allow']) {
      await requestOffer(choice);
      const card = await evaluate('document.querySelector("#offer").textContent');
      if (choice === 'decline') assert.equal(card,'');
      else {
        discoveredStreet = await evaluate('document.getElementById("join-offer").href');
        assert.equal(new URL(discoveredStreet).searchParams.get('h'),
          await evaluate('document.getElementById("discovered-offer-reference").title'));
        for (const term of ['Lumenfold Solar (simulated)','https://accord-supplier-a.pages.dev','£8,500','20 households','£8,900','15 households','31 Jan 2027, 23:59 UTC'])
          assert.ok(card.includes(term), 'Missing term: ' + term + ' in ' + card);
      }
    }
    console.log('PASS: declined request displays no terms; approved peer read displays the supplier receipt.');
    if (process.argv.includes('--status')) await checkStreetStatus({call, evaluate, until});
    if (streetTest) {
      const {checkRejectedOffers} = await import('./check-rejected-offers.mjs');
      await checkRejectedOffers({household, supplier, openHousehold, requestOffer, call, evaluate, until});
      const {checkFoundOffers} = await import('./check-found-offers.mjs');
      await checkFoundOffers({call, evaluate, until, openHousehold});
      const {checkPreparedTerms} = await import('./check-prepared-terms.mjs');
      await checkPreparedTerms({call, evaluate, until, openHousehold});
    }
  }
  if (process.argv.includes('--street') || publicStreet) {
    const {checkStreet} = await import('./check-street.mjs');
    await checkStreet({call, evaluate, until, publicSite: publicStreet, discoveredStreet});
  }
} finally {
  ws?.close();
  for (const child of children.reverse()) if (child.exitCode === null) child.kill();
}
