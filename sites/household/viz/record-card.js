// The signed record as one object, drawn the same way wherever it appears: a token (type,
// short hash, a seal dot) when it travels or sits in a tray, and a sheet when it is being
// built. The edge colour says who signed it.

import {clip, h} from './dom.js';
import {animate} from './motion.js';
import {t} from '../l10n.js';

/**
 * A small travelling record.
 *
 * :param role: 'household' or 'relay'.
 * :return: { el, set({ label, hash }) }.
 */
export function createToken(role) {
  const label = h('b');
  const hash = h('code');
  const el = h('div', {class: 'rc-token', 'data-role': role, 'aria-hidden': 'true'}, h('i', {class: 'rc-seal'}), label, hash);
  return {
    el,
    set({label: text, hash: value}) {
      label.textContent = text;
      hash.textContent = value ? clip(value, 6, 0) : '';
    },
  };
}

const TERMS = new Set(['max_price_minor', 'band_max_minor', 'min_group']);
// An approval carries the pledge's terms under two new names.
const WAS = {offer_id: 'package_id', max_price_minor: 'band_max_minor'};

/** A field's value as shown on a record: long ids clipped, money given in pounds too. */
export function describe(key, value, format) {
  if (key === 'signer_key') return t('public key (EC P-256)');
  if (key === 'signer') return clip(value, 10, 4);
  if (key === 'max_price_minor' || key === 'band_max_minor' || key === 'price_minor') return value + '  (' + format(value) + ')';
  if (key === 'coalition_id') return clip(value, 13, 4);
  return String(value);
}

/**
 * The record on the workbench: fields, the bytes that get signed, the signature, the hash,
 * and the relay's acknowledgement beside it.
 *
 * :return: { el, row(step), fill(act, format), fields(mode, act, previous, moving), ack(ack) }.
 */
export function createRecordSheet() {
  const list = h('dl', {class: 'rs-fields'});
  const bytes = h('code', {class: 'rs-bytes'});
  const bytesMeta = h('span', {class: 'rs-meta'});
  const sig = h('code');
  const hash = h('code');
  const ackLine = h('p', {class: 'rs-ackline'});
  const ackHash = h('code');
  const step = (name, n, label, ...body) => h('div', {class: 'rs-row', 'data-step': name},
    h('p', {class: 'rs-k'}, h('b', {text: n}), label), ...body);
  const sortedTag = h('span', {class: 'rs-tag', text: t('sorted · canonical JSON')});
  const rows = {
    fields: step('fields', '1', h('span', null, t('What you agree to') + ' ', sortedTag), list),
    bytes: step('bytes', '2', t('The exact bytes signed'), bytes, bytesMeta),
    seal: step('seal', '3', t('Your signature · ECDSA P-256'), h('div', {class: 'rs-line'}, h('i', {class: 'rs-seal'}), sig)),
    hash: step('hash', '4', t('Its fingerprint · SHA-256 hash'), h('div', {class: 'rs-line'}, h('i', {class: 'rs-hashmark', text: '#'}), hash)),
    ack: step('ack', '5', t('The relay’s stamped acknowledgement'), ackLine, h('div', {class: 'rs-line'}, h('i', {class: 'rs-hashmark', text: '#'}), ackHash)),
  };
  const eq = h('div', {class: 'rs-eq', 'aria-hidden': 'true'}, h('b', {text: '='}), h('span', {text: t('same hash · checked here')}));
  // The record in one plain sentence first; the technical rows follow for anyone who wants them.
  const plain = h('p', {class: 'rs-plain'});
  const el = h('div', {class: 'rs'}, plain, rows.fields, rows.bytes, rows.seal, rows.hash, eq, rows.ack);
  let format = String;
  let shown = null;   // { key, source, nodes }

  /** The parts below the fields: bytes, signature, hash. */
  function fill(act, fmt) {
    format = fmt;
    const price = act ? act.record.band_max_minor ?? act.record.max_price_minor : null;
    plain.textContent = act && price != null
      ? t('In plain words: you accept {price} for groups of {n} or more, sealed with a key that never leaves this tab.', {price: (fmt || String)(price), n: act.record.min_group}) : '';
    bytes.textContent = act ? clip(act.signedBytes, 96, 0) : '';
    bytesMeta.textContent = act ? t('{n} bytes', {n: act.signedLength}) : '';
    sig.textContent = act ? clip(act.record.signature, 20, 6) : '';
    hash.textContent = act ? clip(act.hash, 16, 6) : '';
  }

  function build(source) {
    const nodes = new Map();
    for (const key of Object.keys(source.record).filter((k) => k !== 'signature')) {
      const note = source.notes?.[key];
      nodes.set(key, h('div', {class: 'rs-field' + (TERMS.has(key) ? ' is-terms' : '') + (note ? ' is-noted' : '')},
        h('dt', {text: key}), h('dd', null, describe(key, source.record[key], format), note ? h('small', {class: 'rs-note', text: note}) : null)));
    }
    return nodes;
  }

  /**
   * Show the fields in one of four states: 'none' (dim placeholder), 'was' (the record this
   * one grew from), 'raw' (as the page wrote them) or 'sorted' (canonical order). With
   * `moving`, rows slide to their new places, and renamed ones are marked as they land.
   */
  function fields(mode, act, previous, moving) {
    const source = mode === 'was' ? previous || act : act;
    if (!source) {
      shown = null;
      list.replaceChildren(h('div', {class: 'rs-field'}, h('dt', {text: t('No record yet')}), h('dd', {text: t('you’ll build one at step 3')})));
      return;
    }
    const key = (mode === 'sorted' ? 'sorted' : 'raw') + '|' + source.hash;
    if (shown?.key === key) return;
    const before = shown ? new Map([...shown.nodes].map(([k, node]) => [k, node.offsetTop])) : null;
    const nodes = shown?.source === source ? shown.nodes : build(source);
    const names = [...nodes.keys()];
    list.replaceChildren(...(mode === 'sorted' ? [...names].sort() : names).map((k) => nodes.get(k)));
    if (moving && before) {
      for (const [k, node] of nodes) {
        const from = before.get(k) ?? before.get(WAS[k]);
        if (from == null) { animate(node, [{opacity: 0, transform: 'translateX(-12px)'}, {opacity: 1, transform: 'none'}], {duration: 600, easing: 'cubic-bezier(.2,.8,.2,1)'}); continue; }
        const dy = from - node.offsetTop;
        if (dy) animate(node, [{transform: `translateY(${dy}px)`}, {transform: 'none'}], {duration: 620, easing: 'cubic-bezier(.65,0,.35,1)'});
      }
    }
    shown = {key, source, nodes};
  }

  function ack(value) {
    ackLine.textContent = value
      ? t('#{seq} in the log · received {time}', {seq: value.seq, time: value.received_at.replace('T', ' ').replace(/\.\d+Z|Z$/, ' UTC')})
      : t('Nothing has come back yet.');
    ackHash.textContent = value ? clip(value.record_hash, 16, 6) : '—';
  }

  return {el, row: (name) => rows[name], eq, fill, fields, ack, sortedTag};
}
