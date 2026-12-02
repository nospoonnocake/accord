import {getGroupOffer} from './site-actions.js';
import {displayOffer} from './offer-view.js';
import {t} from './l10n.js';

getGroupOffer().then(offer => displayOffer(offer, location.origin)).catch(error => {
  document.querySelector('#offer-status').textContent = error.message;
});
try {
  const {boot} = await import('./runtime/index.js');
  await boot('#agent-app');
  document.querySelector('#status').textContent = t('Choose your provider in AI model settings to ask about this offer.');
} catch {
  document.querySelector('#status').textContent = t('The assistant could not load.');
}
