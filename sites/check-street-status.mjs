import assert from 'node:assert/strict';

// Script only the model's tool choices. Both browser actions and the relay run normally.
export async function checkStreetStatus({call, evaluate, until}) {
  const home = 'http://127.0.0.1:8081/';
  assert.deepEqual(await evaluate("(async () => (await import('./site-actions.js')).getStreetState())()"), {active:false});
  await call('Page.navigate', {url: home + 'street.html'});
  await until(() => evaluate('document.querySelector("#count")?.textContent === "19"'), 'active street');
  await call('Page.navigate', {url: home});
  await until(() => evaluate('Boolean(window.__nsweb && !document.querySelector("#request").disabled)'), 'household network');
  await evaluate(`(async () => {
    const {LlmClient} = await import('./runtime/llm.js');
    const engine = window.__nsweb.engine;
    window.statusTools = [];
    LlmClient.prototype.chat = async ({tools, messages}) => {
      const names = tools.map(t => t.function.name);
      const last = messages.at(-1);
      const invoke = (name, args) => {
        window.statusTools.push(name);
        return {content:'',toolCalls:[{id:crypto.randomUUID(),type:'function',
          function:{name,arguments:JSON.stringify(args)}}]};
      };
      if (last.role !== 'tool') {
        if (names.includes('street_status')) return invoke('street_status', {request:'Read my street.'});
        return invoke('website_get_street_state', {});
      }
      if (last.name === 'website_get_street_state') {
        const {coalition_id} = JSON.parse(last.content).result;
        return invoke('mcp_get_coalition', {coalition_id});
      }
      return {content:last.content,toolCalls:[]};
    };
    window.statusAnswer = engine.run('How many neighbours have pledged?');
  })()`);
  for (const phase of ['relay discovery','relay read']) {
    await until(() => evaluate('Boolean(document.querySelector(".ns-consent-actions"))'), phase);
    await evaluate('document.querySelector("[data-d=allow]").click()');
  }
  const answer = await evaluate('window.statusAnswer');
  const state = await evaluate("(async () => (await import('./site-actions.js')).getStreetState())()");
  assert.deepEqual(await evaluate('window.statusTools'), ['street_status','website_get_street_state','mcp_get_coalition']);
  assert.ok(answer.includes(state.coalition_id), answer);
  assert.match(answer,/households_pledged.{1,8}19/);
  assert.match(answer,/projected_price_minor.{1,8}890000/);
  for (const choices of [['decline'], ['allow', 'decline']]) {
    await evaluate("window.statusTools = []; window.statusAnswer = window.__nsweb.engine.run('Read my street.'); true");
    for (const choice of choices) {
      await until(() => evaluate('Boolean(document.querySelector(".ns-consent-actions"))'), 'relay consent');
      await evaluate('document.querySelector("[data-d=' + choice + ']").click()');
    }
    assert.match(await evaluate('window.statusAnswer'), /declined relay access/i);
  }
  console.log('PASS: household delegated to street_status and read the active coalition from the relay over MCP.');
}
