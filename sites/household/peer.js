export const requestText = 'Request the group offer for solar-4kw-battery-5kwh.';
const publicPeer = 'https://accord-supplier-a.pages.dev';
const localPeer = 'http://localhost:8082';

export function connectSupplier(engine, householdOrigin, showOffer) {
  const supplier = householdOrigin === 'http://127.0.0.1:8081' ? localPeer : publicPeer;
  const network = engine.top.network;
  if (supplier === localPeer) {
    const agent = network.getAgentSpec(network.findFrontMan());
    agent.tools = [localPeer + '/harbourlight'];
    network.linkLabels[agent.tools[0]] = network.linkLabels[publicPeer + '/harbourlight'];
  }

  // Check every request, even when the visitor has remembered consent for this host.
  const requestConsent = engine.requestConsent.bind(engine);
  engine.requestConsent = info => {
    if (info.kind !== 'network' || info.peerOrigin !== new URL(supplier).host ||
        info.requestText !== requestText) return Promise.resolve('decline');
    return requestConsent(info);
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
