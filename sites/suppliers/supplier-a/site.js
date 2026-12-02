// The offer itself is shown by <crowd-checkout> (vendor/crowd-checkout), from offer.json.
try {
  const {boot} = await import('./runtime/index.js');
  await boot('#agent-app');
  document.querySelector('#status').textContent = 'Choose your provider in AI model settings to ask about this offer.';
} catch {
  document.querySelector('#status').textContent = 'The assistant could not load.';
}
