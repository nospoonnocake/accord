// Evidence chain for the verifier: what this browser holds or computed (left) against what
// the relay signed (right), joined by the hash that must match. Tampering breaks the link
// it touches, and only that link, so the reason verification fails is visible.

import {clip, h} from './dom.js';

/**
 * :return: { el, update(input) } where input is
 *   { mode: 'published'|'price'|'settlement'|'omit', entry, index, recordHash, recordSigOk,
 *     ackSigOk, before, settlement, settlementSigOk, computed, approvals, format }.
 */
export function createEvidence() {
  const el = h('div', {class: 'evidence fx', 'data-mode': 'published'});
  let lastMode = null;

  function card(title, tone, ...rows) {
    return h('div', {class: 'ev-card ' + tone}, h('p', {class: 'viz-label', text: title}), h('dl', null, ...rows));
  }
  function row(term, value, {bad = false, mono = false, extra = null} = {}) {
    return h('div', {class: 'ev-row' + (bad ? ' is-tampered' : '')},
      h('dt', {text: term}), h('dd', {class: mono ? 'mono' : null}, value, extra));
  }
  const tick = (ok, yes, no) => h('span', {class: 'ev-badge ' + (ok ? 'ok' : 'bad'), text: (ok ? '✓ ' : '✗ ') + (ok ? yes : no)});
  function link(label, left, right, ok, why) {
    return h('div', {class: 'ev-link', 'data-ok': ok ? '1' : '0'},
      h('span', {class: 'ev-link-label', text: label}),
      h('span', {class: 'ev-wire', 'aria-hidden': 'true'}, h('i', {class: 'ev-half left'}), h('b', {class: 'ev-eq', text: ok ? '=' : '≠'}), h('i', {class: 'ev-half right'})),
      h('span', {class: 'ev-hashes mono'}, h('span', {text: clip(left || '—', 10, 0)}), ' ', h('span', {text: clip(right || '—', 10, 0)})),
      h('span', {class: 'sr-only', text: ok ? label + ' matches.' : label + ' does not match' + (why ? ': ' + why : '') + '.'}),
      why && !ok ? h('span', {class: 'ev-why', text: why}) : null);
  }
  const result = (r, f) => r?.outcome === 'SETTLED' ? r.size + ' households at ' + f(r.price_minor) : 'No deal';

  function update(input) {
    const {mode, entry, index = 0, recordHash, recordSigOk, ackSigOk, before, settlement, settlementSigOk, computed, approvals, format: f} = input;
    const ack = entry?.ack;
    const contentOk = Boolean(ack && ack.record_hash === recordHash);
    const sameResult = computed.outcome === settlement.outcome && computed.size === settlement.size && computed.price_minor === settlement.price_minor;
    const sameInputs = computed.inputs_hash === settlement.inputs_hash;
    const priceText = h('span', null, f(entry.record.max_price_minor));
    const priceRow = mode === 'price' && before != null
      ? row('Highest price', h('span', null, h('s', {text: f(before)}), ' → ', h('strong', {text: f(entry.record.max_price_minor)})), {bad: true, extra: h('span', {class: 'ev-tag', text: 'altered'})})
      : row('Highest price', priceText);

    const recordCard = card('Approval ' + (index + 1) + ' · held here', 'home',
      row('Signer', clip(entry.record.signer, 8, 4), {mono: true}),
      priceRow,
      row('Smallest group', String(entry.record.min_group)),
      row('Signature', tick(recordSigOk, 'household key', 'does not verify'), {bad: !recordSigOk}));
    const ackCard = card('Relay acknowledgement' + (ack ? ' #' + ack.seq : ''), 'relay',
      row('Received', ack ? ack.received_at.replace('T', ' ').replace(/\.\d+Z|Z$/, ' UTC') : '—'),
      row('Content hash', clip(ack?.record_hash || '—', 10, 0), {mono: true}),
      row('Signature', tick(ackSigOk, 'relay key', 'does not verify')));
    const computedCard = card('Recomputed here', 'home',
      row('Result', h('strong', {text: result(computed, f)}), {bad: !sameResult}),
      row('From', approvals + ' approvals that count'),
      row('Inputs hash', clip(computed.inputs_hash || '—', 10, 0), {mono: true}));
    const publishedCard = card('Relay published', 'relay',
      row('Result', h('strong', {text: result(settlement, f)}), {bad: mode === 'settlement'}),
      row('Signature', tick(settlementSigOk, 'relay key', 'does not verify'), {bad: !settlementSigOk}),
      row('Inputs hash', clip(settlement.inputs_hash || '—', 10, 0), {mono: true}));
    const why = [!sameInputs && 'different approvals', !sameResult && 'different result'].filter(Boolean).join(', ');

    el.dataset.mode = mode;
    el.replaceChildren(
      h('p', {class: 'ev-title viz-label', text: 'Evidence chain · what you hold against what the relay signed'}),
      h('div', {class: 'ev-chain'}, recordCard, link('content hash', recordHash, ack?.record_hash, contentOk, 'record changed after the relay received it'), ackCard),
      h('div', {class: 'ev-chain'}, computedCard, link('inputs and result', computed.inputs_hash, settlement.inputs_hash, sameInputs && sameResult, why), publishedCard),
      h('p', {class: 'ev-foot', text: footFor(mode, contentOk, sameInputs, sameResult, settlementSigOk)}));
    if (lastMode !== null && lastMode !== mode) {
      el.classList.remove('is-changing');
      void el.offsetWidth;
      el.classList.add('is-changing');
    }
    lastMode = mode;
  }

  function footFor(mode, contentOk, sameInputs, sameResult, sigOk) {
    if (mode === 'price') return 'Changing one number breaks that record’s signature and its acknowledged hash, and the recomputed group no longer matches the published one.';
    if (mode === 'settlement') return 'The approvals are untouched, so their links hold. The inflated result breaks the relay’s own signature, and recomputing gives the real answer.';
    if (mode === 'omit') return 'Every remaining record and acknowledgement still verifies. Only the set of inputs changed, so the inputs hash and the result no longer match.';
    return contentOk && sameInputs && sameResult && sigOk ? 'Every link holds: the records are the ones the relay acknowledged, and they produce exactly the result it signed.' : '';
  }

  return {el, update};
}
