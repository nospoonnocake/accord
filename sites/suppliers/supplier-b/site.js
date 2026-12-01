import {getGroupOffer} from './site-actions.js';
import {displayOffer} from './offer-view.js';

getGroupOffer().then(offer => displayOffer(offer, location.origin)).catch(error => {
  document.querySelector('#offer-status').textContent = error.message;
});
try {
  const {boot} = await import('./runtime/index.js');
  await boot('#agent-app');
  document.querySelector('#status').textContent = 'Choose your provider in AI model settings to ask about this offer.';
} catch {
  document.querySelector('#status').textContent = 'The assistant could not load.';
}
