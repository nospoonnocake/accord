import {getStreetState} from './site-actions.js';
export const requestText = 'Request the group offer for solar-4kw-battery-5kwh.';
const relayUrl = 'https://accord-relay.accord-relay.workers.dev/mcp';
const relayReads = new Map([
  ['get_coalition', ['coalition_id']],
  ['get_settlement', ['coalition_id', 'offer_id']],
  ['get_receipt', ['coalition_id', 'offer_id', 'signer']]
]);
const publicPeer = 'https://accord-supplier-a.pages.dev';
const localPeer = 'http://localhost:8082';

export function connectSupplier(engine, householdOrigin, showOffer) {
  const supplier = householdOrigin === 'http://127.0.0.1:8081' ? localPeer : publicPeer;
  const network = engine.top.network;
  if (supplier === localPeer) {
    const agent = network.getAgentSpec(network.findFrontMan());
    agent.tools = agent.tools.map(ref => ref === publicPeer + '/harbourlight' ? localPeer + '/harbourlight' : ref);
    network.linkLabels[localPeer + '/harbourlight'] = network.linkLabels[publicPeer + '/harbourlight'];
  }

  // Check every request, even when the visitor has remembered consent for this host.
  const requestConsent = engine.requestConsent.bind(engine);
  engine.requestConsent = async info => {
    if (info.kind === 'mcp' && info.peerOrigin === new URL(relayUrl).host && getStreetState().active) {
      // End this tool invocation with an explicit reason the front agent can report.
      if (await requestConsent(info) === 'decline')
        throw new Error('You declined relay access. Street status and price are unavailable.');
      return 'allow';
    }
    if (info.kind !== 'network' || info.peerOrigin !== new URL(supplier).host ||
        info.requestText !== requestText) return Promise.resolve('decline');
    return requestConsent(info);
  };

  const resolveMcp = engine.resolveMcp.bind(engine);
  engine.resolveMcp = async (ref, ...rest) => {
    const client = await resolveMcp(ref, ...rest);
    if (client.url !== relayUrl) return client;
    return {
      url: client.url,
      listTools: async span => (await client.listTools(span)).filter(tool => relayReads.has(tool.name)),
      callTool(name, args, span) {
        const keys = relayReads.get(name);
        const state = getStreetState();
        if (!state.active || !keys || Object.keys(args).length !== keys.length ||
            !keys.every(key => args[key] === state[key])) {
          throw new Error('Use the active street identifiers returned by get_street_state.');
        }
        return client.callTool(name, args, span);
      }
    };
  };

  // The registry receives the structured result directly from the supplier bridge.
  const execute = engine.actions.execute.bind(engine.actions);
  engine.actions.execute = async (...args) => {
    const receipts = await execute(...args);
    for (const receipt of receipts || []) {
      if (receipt.action === supplier + '/harbourlight#get_group_offer' && receipt.status === 'succeeded') {
        showOffer(receipt.result, supplier);
      }
    }
    return receipts;
  };
}
