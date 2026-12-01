// Private-ceiling ruler: a price line with the supplier's tier prices on it and the
// household's ceiling as a draggable marker. Tiers at or below the ceiling can be published;
// tiers above it are blocked by the page. Nothing here is sent anywhere.

import {h} from './dom.js';
import {t} from '../l10n.js';

/**
 * :param mount: element to build the ruler in.
 * :param input: the #ceiling number input (pounds). Kept in sync both ways.
 * :param options: { tiers: [{ min_group, price_minor }], format(minor), onChange(minor) }.
 * :return: { update(), value() } where value() is the ceiling in minor units, or NaN.
 */
export function createCeilingRuler(mount, input, {tiers, format, onChange}) {
  const prices = tiers.map((t) => t.price_minor);
  const step = 5000;                                  // £50
  const lo = Math.floor((Math.min(...prices) - 60000) / step) * step;
  const hi = Math.ceil((Math.max(...prices) + 60000) / step) * step;
  const pct = (minor) => Math.min(100, Math.max(0, (minor - lo) / (hi - lo) * 100));

  const afford = h('div', {class: 'ruler-afford'});
  const badgeValue = h('b');
  const mark = h('div', {class: 'ruler-mark'}, h('span', {class: 'ruler-badge'}, h('span', {class: 'lock', 'aria-hidden': 'true'}), badgeValue));
  const ticks = [...tiers].sort((a, b) => a.price_minor - b.price_minor).map((tier) => {
    const node = h('div', {class: 'ruler-tier'},
      h('i', {class: 'tick'}), h('span', {class: 'price', text: format(tier.price_minor)}),
      h('span', {class: 'sub', text: t('{n}+ homes', {n: tier.min_group})}), h('span', {class: 'state'}));
    node.style.left = pct(tier.price_minor) + '%';
    return {tier, node};
  });
  const range = h('input', {type: 'range', class: 'ruler-range', min: lo / 100, max: hi / 100, step: step / 100,
    'aria-label': t('Private ceiling in pounds')});
  const root = h('div', {class: 'ruler fx'},
    h('div', {class: 'ruler-track'}, afford, ...ticks.map((t) => t.node), mark),
    range,
    h('div', {class: 'ruler-ends', 'aria-hidden': 'true'}, h('span', {text: format(lo)}), h('span', {text: format(hi)})));
  mount.replaceChildren(root);

  const value = () => Math.round(input.valueAsNumber * 100);

  function update() {
    const minor = value();
    const ok = Number.isFinite(minor) && minor > 0;
    const at = ok ? pct(minor) : 0;
    // Until a figure is set there is no ceiling to mark, and no tier is allowed or blocked yet.
    root.classList.toggle('is-unset', !ok);
    mark.style.left = at + '%';
    afford.style.width = at + '%';
    mark.classList.toggle('is-off-scale', ok && (minor < lo || minor > hi));
    badgeValue.textContent = ok ? format(minor) : '—';
    range.setAttribute('aria-valuetext', ok ? format(minor) : t('not set'));
    if (ok && document.activeElement !== range) range.value = String(Math.min(hi, Math.max(lo, minor)) / 100);
    for (const {tier, node} of ticks) {
      const within = ok && tier.price_minor <= minor;
      node.classList.toggle('is-ok', within);
      node.classList.toggle('is-over', ok && !within);
      node.querySelector('.state').replaceChildren(...(ok ? [within ? '✓' : '✕', h('span', {class: 'word', text: ' ' + (within ? t('allowed') : t('blocked'))})] : []));
    }
    onChange?.(ok ? minor : NaN);
  }

  range.addEventListener('input', () => {
    input.value = range.value;
    update();
  });
  input.addEventListener('input', update);
  update();
  return {update, value};
}
