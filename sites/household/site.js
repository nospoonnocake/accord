import {connectSupplier, requestText} from './peer.js';
import {displayOffer, displayDiscoveredOffers, displayPrepared} from './offer-view.js';
import {findOffers} from './find-offers.js';
import {setExpectedHomes} from './site-actions.js';
import {pounds, t} from './l10n.js';
import {animate, motionOK} from './viz/motion.js';
import {revealOnScroll} from './viz/reveal.js';

const status = document.querySelector('#status');
const offerStatus = document.querySelector('#offer-status');
const offerPanel = document.querySelector('#offer');
const request = document.querySelector('#request');
const rail = document.querySelector('#offer-steps');
const searchButton = document.querySelector('#find-offers');
document.addEventListener('accord:searching', () => {
  searchButton.disabled = true;
  document.querySelector('#found-offers').replaceChildren();
  document.querySelector('#offer-compare').replaceChildren();
  document.querySelector('#find-status').textContent = t('Searching the NANDA Index…');
});
document.addEventListener('accord:offers', ({detail}) => {
  displayDiscoveredOffers(detail);
  searchButton.disabled = false;
});
document.addEventListener('accord:search-error', () => {
  document.querySelector('#find-status').textContent = t('The offer index could not be read. Try again.');
  searchButton.disabled = false;
});
const prepared = document.querySelector('#prepared');
const prepareStatus = document.querySelector('#prepare-status');
document.addEventListener('accord:prepared', ({detail}) => {
  displayPrepared(detail);
  prepareStatus.textContent = t('Terms ready for you to review. Nothing has been signed.');
});
searchButton.addEventListener('click', () => findOffers().catch(() => {}));
// The assistant is optional and needs a key, so its panel stays folded until asked for: from
// its own button, a link to #get-offer, or for a visitor who has already connected a provider.
const fold = document.querySelector('#assistant-fold');
// Opening the assistant also opens the "The agent side" entry around it.
const openAssistant = () => { fold.open = true; fold.closest('details.explore')?.setAttribute('open', ''); };
const openFoldForHash = () => { if (location.hash === '#get-offer') openAssistant(); };
openFoldForHash();
addEventListener('hashchange', openFoldForHash);
const blocks = ['#step-connect', '#step-request', '#step-chat', '#step-offer'].map((id) => document.querySelector(id));

// ---- The street graphic: what the twentieth home does to the price -------------------------
// The figures are the demo offer's two tiers, as the page copy states them.

const deal = document.querySelector('#deal');
// The page's HTML says £8,900 in English form; write it the way the page's language writes money.
document.querySelector('#deal-figure').textContent = pounds(890000);
document.querySelectorAll('#deal li > b').forEach((b, i) => { b.textContent = pounds([890000, 850000][i]); });
const EASE_OUT = 'cubic-bezier(.22, 1, .36, 1)';
let counting = 0;
/** Count the big figure from one price to the other. The real price is in the text at once;
 *  only a painted copy (data-counting, drawn by CSS) moves, so readers and checks never see a
 *  figure in between. */
function countFigure(figure, from, to) {
  cancelAnimationFrame(counting);
  delete figure.dataset.counting;
  if (!motionOK()) return;
  const start = performance.now() + 60, span = 650;
  const frame = (now) => {
    const k = Math.min(1, Math.max(0, (now - start) / span));
    const eased = 1 - (1 - k) ** 3;
    figure.dataset.counting = pounds(Math.round((from + (to - from) * eased) / 1000) * 1000);
    if (k < 1) counting = requestAnimationFrame(frame);
    else delete figure.dataset.counting;
  };
  figure.dataset.counting = pounds(from);
  counting = requestAnimationFrame(frame);
}
document.querySelector('#deal-join').addEventListener('click', (event) => {
  const joined = deal.dataset.joined !== 'true';
  deal.dataset.joined = String(joined);
  event.currentTarget.setAttribute('aria-pressed', String(joined));
  event.currentTarget.textContent = joined ? t('Back to 19 homes') : t('Preview with your home as the 20th');
  document.querySelector('#deal-count').textContent = joined ? '20' : '19';
  document.querySelector('#deal-figure').textContent = pounds(joined ? 850000 : 890000);
  document.querySelector('#deal-top').classList.toggle('is-reached', joined);
  document.querySelector('#deal-top-state').textContent = joined ? t('Reached') : t('Needs 1 more');
  document.querySelector('#deal-result').textContent = joined
    ? t('With 20 homes, every household pays £8,500 instead of £8,900. Just a preview: nothing is signed.')
    : t('One more home and every household pays £8,500 instead of £8,900.');
  countFigure(document.querySelector('#deal-figure'), joined ? 890000 : 850000, joined ? 850000 : 890000);
  animate(document.querySelector('#deal-count'), [{transform: `translateY(${joined ? 60 : -60}%)`, opacity: 0}, {transform: 'none', opacity: 1}], {duration: 320, easing: EASE_OUT});
  animate(document.querySelector('#deal-top-state'), [{transform: 'translateX(6px)', opacity: 0}, {transform: 'none', opacity: 1}], {duration: 360, delay: 150, easing: EASE_OUT, fill: 'backwards'});
  animate(document.querySelector('#deal-result'), [{transform: 'translateY(4px)', opacity: 0}, {transform: 'none', opacity: 1}], {duration: 380, delay: 420, easing: EASE_OUT, fill: 'backwards'});
});

// Below the hero, a few groups arrive as they scroll in; the rest of the page simply is there.
revealOnScroll(['.how-steps > li', '.limits-mock', '.demo-cards > .demo-card', '.tour-shots > .tour-shot']);
// The hero's entrance runs once: after it, unpausing motion doesn't play it again.
setTimeout(() => { document.body.dataset.entered = ''; }, 1200);

// ---- The four steps: connect, ask, approve, check -----------------------------------------

const order = ['connect', 'request', 'approve', 'offer'];

/**
 * Mark where the visitor is in the four steps.
 *
 * :param step: The step they are on, or 'done' when the offer is shown.
 * :param state: 'current' (default) or 'error' for the step they are on.
 */
function progress(step, state = 'current') {
  const at = step === 'done' ? order.length : order.indexOf(step);
  [...rail.children].forEach((item, index) => {
    item.dataset.state = index < at ? 'done' : index === at ? state : 'todo';
    blocks[index].dataset.state = item.dataset.state;
    if (index === at) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
  document.querySelector('#agent-app').dataset.step = step;
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches ||
  document.querySelector('#pause-scene').checked;

/** Bring an element into view and move focus to it, so the next thing to do is never off screen. */
function reveal(element, block = 'center') {
  if (!element) return;
  if (!element.matches('input, button, a[href], select, summary')) element.tabIndex = -1;
  element.scrollIntoView({block, behavior: calm() ? 'auto' : 'smooth'});
  element.focus({preventScroll: true});
}

try {
  const {boot} = await import('./runtime/index.js');
  const {engine} = await boot('#agent-app');
  const app = document.querySelector('#agent-app');
  const settings = document.querySelector('#ai-settings');
  const hasKey = () => Boolean(engine.byokKey && engine.byokKey !== 'demo');
  const supplierName = Object.values(engine.top.network.linkLabels || {})[0] || t('the supplier');
  let declined = false;

  connectSupplier(engine, location.origin, async (offer) => {
    try {
      await displayOffer(offer);
      progress('done');
    } catch (error) {
      progress('offer', 'error');
      throw error;
    } finally {
      reveal(offerPanel.querySelector('h4'), 'start');
    }
  });

  // The runtime draws its permission card in the chat. Bring it into view, and keep the steps
  // and the status line in step with the visitor's answer.
  const ask = engine.onConsent;
  engine.onConsent = async (info) => {
    const answer = ask(info);
    // A permission card must never wait inside a folded panel.
    openAssistant();
    // The chat is folded away until a provider is connected; a permission card must never be hidden.
    if (app.dataset.step === 'connect') progress('request');
    const card = [...app.querySelectorAll('#ns-msgs .ns-consent')].at(-1);
    if (card) {
      card.setAttribute('role', 'group');
      card.setAttribute('aria-label', t('Permission request'));
      // Focus goes to the card, not to Allow, so a stray Enter cannot approve the contact.
      reveal(card);
    }
    if (info.kind !== 'network' || info.requestText !== requestText) return answer;
    progress('approve');
    offerStatus.textContent = t('Waiting for you: allow or decline the contact in step 3.');
    const decision = await answer;
    if (decision === 'decline') {
      declined = true;
      progress('request');
      offerStatus.textContent = t('You declined, so nothing was sent to {supplier}. Request again when you are ready.', {supplier: info.peerLabel});
    } else {
      progress('offer');
      offerStatus.textContent = t('Allowed. Waiting for the signed offer from {supplier}…', {supplier: info.peerLabel});
    }
    return decision;
  };

  // The runtime's own wording, adjusted where it repeats this page or reads as a developer console.
  const badge = app.querySelector('.ns-llmbadge');
  const greeting = app.querySelector('#ns-msgs > .ns-msg.bot');
  const technical = app.querySelector('#ns-devtoggle');
  if (technical) {
    technical.textContent = t('Technical log');
    document.querySelector('#who').append(technical);
  }
  // The list of who takes part is redrawn as agents start and finish, so its role labels are
  // reworded as they appear.
  const roles = new Map([['your concierge', t('your assistant, in this page')],
    ['partner network', t('supplier’s agent, loaded from its website')]]);
  const list = app.querySelector('#ns-anodes');
  const reword = () => {
    for (const role of list.querySelectorAll('.ns-arole')) {
      if (roles.has(role.textContent)) role.textContent = roles.get(role.textContent);
    }
  };
  if (list) {
    new MutationObserver(reword).observe(list, {childList: true, subtree: true});
    reword();
  }
  if (hasKey()) {
    openAssistant();
    progress('request');
    status.textContent = t('Connected. The assistant uses your own AI provider key, saved in this browser.');
    if (badge && /awaiting verification/.test(badge.textContent)) badge.textContent = t('AI provider set');
    if (greeting) greeting.textContent = t('I can ask {supplier} for its group offer: use Request group offer in step 2. After the guided demo I can also read your street’s count and price from the relay.', {supplier: supplierName});
  } else {
    progress('connect');
    offerStatus.textContent = t('Available once an AI provider is connected in step 1.');
    status.textContent = t('Not connected yet. Connect a provider or paste a key below. The key is saved in this browser, and your messages go to the provider you choose.');
    if (badge) {
      badge.className = 'ns-llmbadge pending';
      badge.textContent = t('Not connected');
    }
    if (greeting) greeting.textContent = t('I can ask {supplier} for its group offer once an AI provider is connected in step 1.', {supplier: supplierName});
    const hint = app.querySelector('#ns-profile-hint');
    if (hint && hint.textContent.trim().startsWith('To start,')) {
      hint.textContent = '';
      hint.className = 'ns-hint';
    }
  }

  /** Without a provider, say so beside the button used and bring step 1 into view. */
  function needsProvider(note) {
    progress('connect');
    note.textContent = t('This needs an AI provider first: connect one in step 1. The guided demo at the top of the page needs none.');
    settings.open = true;
    const block = document.querySelector('#step-connect');
    block.classList.add('is-nudged');
    setTimeout(() => block.classList.remove('is-nudged'), 2600);
    block.scrollIntoView({block: 'start', behavior: calm() ? 'auto' : 'smooth'});
    app.querySelector('#ns-key')?.focus({preventScroll: true});
  }

  const says = (reply) => t('Your assistant says: “{reply}”', {reply: reply.trim().slice(0, 600)});

  // Let the assistant compare the offers and prepare terms. It only fills in a suggestion:
  // the price, the comparison and the link come from this page (site-actions.js).
  const prepare = document.querySelector('#prepare');
  prepare.disabled = false;
  document.querySelector('#prepare-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!hasKey()) return needsProvider(prepareStatus);
    const homes = document.querySelector('#expected').valueAsNumber;
    prepare.disabled = request.disabled = true;
    prepared.replaceChildren();
    if (app.dataset.step === 'connect') progress('request');
    prepareStatus.textContent = t('Your assistant is comparing the signed offers…');
    setExpectedHomes(homes);
    let failed = false, reply = '';
    try {
      reply = await engine.run('I expect about ' + homes + ' homes to join. Compare the group solar offers and prepare the best terms for me to review.');
    } catch {
      failed = true;
    } finally {
      setExpectedHomes(null);
      prepare.disabled = request.disabled = false;
    }
    const card = prepared.querySelector('.prepared-card');
    if (card) {
      // The assistant's own words, marked as such. The comparison above them is the page's.
      if (reply) card.querySelector('#prepared-check').after(Object.assign(document.createElement('p'),
        {className: 'prepared-reply', textContent: says(reply)}));
      reveal(card.querySelector('h4'), 'start');
    } else {
      prepareStatus.textContent = failed ? t('The request failed. Check ⚙ AI model settings in step 1 and try again.')
        : t('Your assistant didn’t prepare any terms. You can ask again.') + (reply ? ' ' + says(reply) : '');
    }
  });

  request.disabled = false;
  request.addEventListener('click', async () => {
    if (!hasKey()) return needsProvider(offerStatus);
    prepare.disabled = request.disabled = true;
    request.textContent = t('Asking…');
    declined = false;
    offerPanel.replaceChildren();
    progress('request');
    offerStatus.textContent = t('Asking your assistant to contact {supplier}…', {supplier: supplierName});
    try {
      const reply = await engine.run(requestText);
      if (!offerPanel.childElementCount && !declined) {
        progress('request');
        offerStatus.textContent = t('No supplier offer came back. You can request it again.') + (reply ? ' ' + says(reply) : '');
      }
    } catch {
      if (!offerPanel.childElementCount) {
        progress('request', 'error');
        offerStatus.textContent = t('The request failed. Check ⚙ AI model settings in step 1 and try again.');
      }
    } finally {
      prepare.disabled = request.disabled = false;
      request.textContent = offerPanel.querySelector('#join-offer') ? t('Request the offer again') : t('Request group offer');
    }
  });
} catch {
  status.textContent = t('The assistant could not load. Reload the page to try again. The guided demo does not need it.');
}
