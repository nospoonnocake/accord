// Evidence chain for the verifier: what this browser holds or computed (left) against what
// the relay signed (right), joined by the hash that must match. Tampering breaks the link
// it touches, and only that link, so the reason verification fails is visible.

import {clip, h} from './dom.js';
import {t} from '../l10n.js';

/**
 * :return: { el, update(input) } where input is
 *   { mode: 'published'|'price'|'settlement'|'omit', entry, index, recordHash, recordSigOk,
 *     ackSigOk, before, terms (the approval's price or role, as text), priced, settlement,
 *     settlementSigOk, computed, approvals, format }.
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
  // `said` is the whole sentence a screen reader gets for this link, matching or not.
  function link(label, left, right, ok, why, said) {
    return h('div', {class: 'ev-link', 'data-ok': ok ? '1' : '0'},
      h('span', {class: 'ev-link-label', text: label}),
      h('span', {class: 'ev-wire', 'aria-hidden': 'true'}, h('i', {class: 'ev-half left'}), h('b', {class: 'ev-eq', text: ok ? '=' : '≠'}), h('i', {class: 'ev-half right'})),
      h('span', {class: 'ev-hashes mono'}, h('span', {text: clip(left || '—', 10, 0)}), ' ', h('span', {text: clip(right || '—', 10, 0)})),
      h('span', {class: 'sr-only', text: said}),
      why && !ok ? h('span', {class: 'ev-why', text: why}) : null);
  }
  // `people` words a deal that isn't per home (a CrowdCheckout basket) in people.
  const result = (r, f, people) => r?.outcome !== 'SETTLED' ? t('No deal')
    : r.price_minor == null ? t('{n} people', {n: r.size})
    : people ? t('{n} people at {price}', {n: r.size, price: f(r.price_minor)})
    : t('{n} households at {price}', {n: r.size, price: f(r.price_minor)});

  function update(input) {
    const {mode, entry, index = 0, recordHash, recordSigOk, ackSigOk, before, terms, priced = true, settlement, settlementSigOk, computed, approvals, format: f, people = false} = input;
    const ack = entry?.ack;
    const contentOk = Boolean(ack && ack.record_hash === recordHash);
    const sameResult = computed.outcome === settlement.outcome && computed.size === settlement.size && computed.price_minor === settlement.price_minor;
    const sameInputs = computed.inputs_hash === settlement.inputs_hash;
    const label = priced ? t('Highest price') : t('Role');
    const priceRow = mode === 'price' && before != null
      ? row(label, h('span', null, h('s', {text: before}), ' → ', h('strong', {text: terms})), {bad: true, extra: h('span', {class: 'ev-tag', text: t('altered')})})
      : row(label, terms);

    const recordCard = card(ack ? t('Approval {number} · log entry #{seq}', {number: index + 1, seq: ack.seq}) : t('Approval {number} · held here', {number: index + 1}), 'home',
      row(t('Signer'), clip(entry.record.signer, 8, 4), {mono: true}),
      priceRow,
      row(t('Smallest group'), String(entry.record.min_group)),
      row(t('Signature'), tick(recordSigOk, people ? t('member key') : t('household key'), t('does not verify')), {bad: !recordSigOk}));
    const ackCard = card(ack ? t('Relay acknowledgement #{seq}', {seq: ack.seq}) : t('Relay acknowledgement'), 'relay',
      row(t('Received'), ack ? ack.received_at.replace('T', ' ').replace(/\.\d+Z|Z$/, ' UTC') : '—'),
      row(t('Fingerprint'), clip(ack?.record_hash || '—', 10, 0), {mono: true}),
      row(t('Signature'), tick(ackSigOk, t('relay key'), t('does not verify'))));
    const computedCard = card(t('Recomputed here'), 'home',
      row(t('Result'), h('strong', {text: result(computed, f, people)}), {bad: !sameResult}),
      row(t('From'), t('{n} approvals that count', {n: approvals})),
      row(t('Inputs hash'), clip(computed.inputs_hash || '—', 10, 0), {mono: true}));
    const publishedCard = card(t('Relay published'), 'relay',
      row(t('Result'), h('strong', {text: result(settlement, f, people)}), {bad: mode === 'settlement'}),
      row(t('Signature'), tick(settlementSigOk, t('relay key'), t('does not verify')), {bad: !settlementSigOk}),
      row(t('Inputs hash'), clip(settlement.inputs_hash || '—', 10, 0), {mono: true}));
    const why = !sameInputs && !sameResult ? t('different approvals, different result')
      : !sameInputs ? t('different approvals') : !sameResult ? t('different result') : '';
    const contentSaid = contentOk ? t('content hash matches.') : t('content hash does not match: record changed after the relay received it.');
    const resultSaid = sameInputs && sameResult ? t('inputs and result matches.')
      : !sameInputs && !sameResult ? t('inputs and result does not match: different approvals, different result.')
      : !sameInputs ? t('inputs and result does not match: different approvals.') : t('inputs and result does not match: different result.');

    el.dataset.mode = mode;
    el.replaceChildren(
      h('p', {class: 'ev-title viz-label', text: t('Evidence chain · what you hold against what the relay signed')}),
      h('div', {class: 'ev-chain'}, recordCard, link(t('content hash'), recordHash, ack?.record_hash, contentOk, t('record changed after the relay received it'), contentSaid), ackCard),
      h('div', {class: 'ev-chain'}, computedCard, link(t('inputs and result'), computed.inputs_hash, settlement.inputs_hash, sameInputs && sameResult, why, resultSaid), publishedCard),
      h('p', {class: 'ev-foot', text: footFor(mode, priced, contentOk, sameInputs, sameResult, settlementSigOk)}));
    if (lastMode !== null && lastMode !== mode) {
      el.classList.remove('is-changing');
      void el.offsetWidth;
      el.classList.add('is-changing');
    }
    lastMode = mode;
  }

  function footFor(mode, priced, contentOk, sameInputs, sameResult, sigOk) {
    if (mode === 'price' && !priced) return t('Changing one word breaks that record’s signature and its acknowledged hash, and the recomputed group no longer matches the published one.');
    if (mode === 'price') return t('Changing one number breaks that record’s signature and its acknowledged hash, and the recomputed group no longer matches the published one.');
    if (mode === 'settlement') return t('The approvals are untouched, so their links hold. The inflated result breaks the relay’s own signature, and recomputing gives the real answer.');
    if (mode === 'omit') return t('Every remaining record and acknowledgement still verifies. Only the set of inputs changed, so the inputs hash and the result no longer match.');
    return contentOk && sameInputs && sameResult && sigOk ? t('Every link holds: the records are the ones the relay acknowledged, and they produce exactly the result it signed.') : '';
  }

  return {el, update};
}
