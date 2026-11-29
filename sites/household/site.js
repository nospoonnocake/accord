import {connectSupplier, requestText} from './peer.js';
import {displayOffer} from './offer-view.js';

const status = document.querySelector('#status');
const offerStatus = document.querySelector('#offer-status');
const offerPanel = document.querySelector('#offer');
const request = document.querySelector('#request');
try {
  const {boot} = await import('./runtime/index.js');
  const {engine} = await boot('#agent-app');
  connectSupplier(engine, location.origin, displayOffer);
  status.textContent = 'Choose your provider in AI model settings. Each supplier request uses your selected provider.';
  request.disabled = false;
  request.addEventListener('click', async () => {
    if (!engine.byokKey || engine.byokKey === 'demo') {
      offerStatus.textContent = 'Add your provider key and model in AI model settings, then request the offer.';
      return;
    }
    request.disabled = true;
    offerPanel.replaceChildren();
    offerStatus.textContent = 'Requesting the offer. Review the supplier consent prompt below.';
    try {
      await engine.run(requestText);
      if (!offerPanel.childElementCount) offerStatus.textContent = 'No supplier offer received. You can request it again.';
    } catch {
      if (!offerPanel.childElementCount) offerStatus.textContent = 'The offer request failed. Check your provider settings and retry.';
    } finally {
      request.disabled = false;
    }
  });
} catch {
  status.textContent = 'The household agent could not load. Reload to try again.';
}
