// What-if lab: edit groups of households and watch the same settlement function decide.
// Unsigned and local: nothing is sent anywhere.

import {settleTrace} from '../vendor/accord-core/index.js';
import {h} from './dom.js';
import {scanModel} from './model.js';
import {createScan} from './scan.js';

const MAX_GROUPS = 5;

/**
 * :param mount: { presets, groups, result, scan } container elements.
 * :param options: { offer, prices: [price_minor], presets: [{ label, groups }], format }.
 */
export function createLab(mount, {offer, prices, presets, format}) {
  const scan = createScan({idPrefix: 'scan-lab'});
  mount.scan.append(scan.el);
  let groups = structuredClone(presets[0].groups);
  let timer = null;

  mount.presets.replaceChildren(...presets.map((preset) => h('button', {
    type: 'button', class: 'ghost', text: preset.label,
    onclick: () => { groups = structuredClone(preset.groups); renderRows(); settle(true); },
  })));

  function renderRows() {
    const rows = groups.map((g, i) => h('div', {class: 'lab-row'},
      h('label', null, 'Households', h('input', {type: 'number', min: 0, max: 60, step: 1, value: g.count,
        oninput: (e) => change(i, 'count', e.target.valueAsNumber)})),
      h('label', null, 'Will pay up to', h('select', {onchange: (e) => change(i, 'max_price_minor', Number(e.target.value))},
        ...prices.map((p) => {
          const option = h('option', {value: p, text: format(p)});
          option.selected = p === g.max_price_minor;
          return option;
        }))),
      h('label', null, 'Only if the group is at least', h('input', {type: 'number', min: 1, max: 60, step: 1, value: g.min_group,
        oninput: (e) => change(i, 'min_group', e.target.valueAsNumber)})),
      groups.length > 1 ? h('button', {type: 'button', class: 'ghost lab-remove', 'aria-label': 'Remove group ' + (i + 1), text: 'Remove',
        onclick: () => { groups.splice(i, 1); renderRows(); settle(true); }}) : null));
    const add = groups.length < MAX_GROUPS ? h('button', {type: 'button', class: 'ghost', text: 'Add a group',
      onclick: () => { groups.push({count: 1, max_price_minor: prices[0], min_group: offer.min_group}); renderRows(); settle(true); }}) : null;
    mount.groups.replaceChildren(...rows, add);
  }

  function change(i, key, value) {
    if (!Number.isSafeInteger(value) || value < (key === 'count' ? 0 : 1)) return;
    groups[i][key] = value;
    clearTimeout(timer);
    timer = setTimeout(() => settle(true), 280);
  }

  function settle(play) {
    const approvals = groups.flatMap((g, gi) => Array.from({length: g.count}, (_, i) => ({
      signer: 'g' + gi + '-' + String(i).padStart(2, '0'), max_price_minor: g.max_price_minor, min_group: g.min_group,
    })));
    const trace = settleTrace(offer, approvals);
    const r = trace.result;
    const last = trace.steps[trace.steps.length - 1];
    mount.result.textContent = r.outcome === 'SETTLED'
      ? 'SETTLED: ' + r.size + ' households at ' + format(r.price_minor) + ' each' +
        (r.size < approvals.length ? ', and ' + (approvals.length - r.size) + ' left out because their conditions aren’t met.' : '.')
      : !last ? 'NO DEAL: ' + approvals.length + ' households is below the supplier’s minimum of ' + offer.min_group + '.'
      : 'NO DEAL: tried every size from ' + approvals.length + ' down to ' + offer.min_group + '. At ' + last.size + ' households and ' +
        format(last.price_minor) + ', only ' + last.qualifying.length + ' accept both.';
    scan.update(scanModel({offer, approvals, trace, format}), {play});
  }

  renderRows();
  settle(false);
}
