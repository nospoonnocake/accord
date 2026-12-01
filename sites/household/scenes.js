// The X-ray's script: which beats each scene plays, what each one changes on the stage, and
// what it says. Every number in a caption is formatted from the tape, never typed here.
//
// A beat: { id, set (state it changes, kept by later beats), frame (camera, desktop),
// focus (regions left undimmed), m (the region framed on a narrow screen), at (where the
// note points), fx (a one-beat effect), truth, say, motion (ms its movement needs) }.

import {beatMs} from './viz/timeline.js';
import {data, t} from './l10n.js';

const CORE = ['vault', 'bench', 'intake', 'log'];
const BASE = {
  fields: 'none', bytes: false, seal: false, hash: false, token: 'none', gates: false, docked: true, ack: 'none',
  proj: 'live', bench: 'record', intake: 'gates', box: 'idle', result: 'none', sigs: true, offer: 2, audit: 0, auditLog: false,
};
const SIGNED = {fields: 'sorted', bytes: true, seal: true, hash: true};

/** Where the stage rests between scenes: the last record built, the settlement if there is one, the last check. */
const rest = (tape) => ({
  ...BASE,
  ...(tape.act?.ack ? {...SIGNED, ack: 'kept'} : {}),
  ...(tape.settlement ? {bench: 'settlement', result: 'home', intake: 'box', box: 'done'} : {}),
  ...(tape.audit ? {audit: 9} : {}),
});

export const text = (beat, tape) => typeof beat.say === 'function' ? beat.say(tape) : beat.say;

/** The full stage state at beat k: every earlier beat's changes, then this beat's note. */
export function fold(beats, k, tape) {
  const state = {};
  let frame, focus, m;
  for (let i = 0; i <= k; i++) {
    const b = beats[i];
    Object.assign(state, b.set);
    frame = b.frame ?? frame;
    focus = b.focus ?? focus;
    m = b.m ?? (b.focus ? b.focus[0] : m);
  }
  const beat = beats[k];
  return {...state, frame, focus, m, id: beat.id, fx: beat.fx || '', at: beat.at, truth: beat.truth || '', say: text(beat, tape)};
}

/** Give each beat a length that follows its caption as it reads now. */
const timed = (tape) => (beat) => Object.defineProperty(beat, 'ms', {get: () => beatMs(text(beat, tape) || '', beat.motion || 0)});
const settled = (r) => r.outcome === 'SETTLED';

// ---- Building, sending and acknowledging one record ---------------------------------------

/**
 * :param ctx: { tape, format }.
 * :param kind: 'pledge' or 'approval'.
 */
export function actBeats({tape, format}, kind) {
  const B = timed(tape);
  const deal = (r) => ({size: r.size, price: format(r.price_minor)});
  const pledge = kind === 'pledge';
  const start = {...BASE, docked: false, proj: 'without'};
  // Stepped by the reader, so each beat is one idea and there are as few as the story allows.
  const build = pledge ? [
    B({id: 'fields', frame: 'home', focus: ['bench'], set: {...start, fields: 'raw'}, at: (A) => A.row('fields'),
      say: t('Before you confirmed, your browser wrote your pledge as a record: your terms, plus your public signer id and key.')}),
    B({id: 'sorted', set: {fields: 'sorted', bytes: true}, at: (A) => A.row('bytes'), motion: 1100,
      say: (tape) => t('It sorted the keys into canonical JSON, so every implementation signs the same {n} bytes.', {n: tape.act.signedLength})}),
    B({id: 'seal', focus: ['bench', 'vault'], m: 'bench', set: {seal: true}, fx: 'sealing', at: 'key', motion: 1500,
      say: t('Your key signed those bytes. It works from inside the vault and can’t be exported.')}),
  ] : [
    // An approval is shown growing out of the pledge, so the difference is the thing you watch.
    B({id: 'was', frame: 'home', focus: ['bench'], set: {...start, fields: 'was'}, at: (A) => A.row('fields'),
      say: t('Start from your pledge. An approval carries the same terms, tied to one signed offer.')}),
    B({id: 'fields', set: {fields: 'raw'}, at: (A) => A.row('fields'), motion: 1500,
      say: t('Two fields are renamed and one is added: the offer’s id and its expiry. That tie is what makes this a commitment.')}),
    B({id: 'seal', focus: ['bench', 'vault'], m: 'bench', set: {...SIGNED, hash: false}, fx: 'sealing', at: 'key', motion: 1800,
      say: t('Then the same steps as before: sorted into canonical JSON and signed by your key.')}),
  ];
  return [
    ...build,
    B({id: 'gate', focus: ['bench', 'vault'], m: 'bench', set: {hash: true, token: 'ready'}, at: 'out',
      say: t('The signed record was hashed and held here. All of this happened before you confirmed, and nothing had left this browser.')}),
    B({id: 'flight', frame: 'send', focus: ['bench', 'intake'], m: 'intake', set: {token: 'flight'}, at: 'flight', motion: 1400,
      say: (tape) => tape.act.failed ? t('It was sent, but no acknowledgement came back. Retry on the page sends the identical signed bytes, so it can’t count twice.')
        : t('When you confirmed, only the signed record crossed the boundary: {n} bytes. The ceiling stayed in the vault.', {n: tape.act.wireLength})}),
    B({id: 'intake', focus: ['intake'], set: {token: 'intake', gates: true}, at: 'intake', truth: 'code', motion: 3400,
      say: (tape) => tape.act.duplicate ? t('The relay had seen these exact bytes, so it returned the same acknowledgement. Nothing is counted twice.')
        : pledge ? t('The relay’s published code checks every record in this order before logging it.')
          : t('The same checks, plus the approval rules: the offer is known, still open, and its expiry matches.')}),
    B({id: 'dock', focus: ['log', 'intake'], m: 'log', set: {token: 'log', docked: true}, at: 'log', motion: 1800,
      say: (tape) => tape.act.duplicate ? t('Your record was already in the public log, as #{seq}.', {seq: tape.act.ack?.seq})
        : t('It passed. Your record is now #{seq} in the public log.', {seq: tape.act.ack?.seq})}),
    B({id: 'ack', focus: ['log', 'bench'], m: 'bench', set: {ack: 'back'}, at: 'ack', motion: 1600,
      say: t('The relay signed an acknowledgement and sent it back: this hash, this time, this place in the log.')}),
    B({id: 'match', frame: 'home', focus: ['bench', 'vault'], m: 'bench', set: {ack: 'kept'}, at: 'ack', truth: 'checked', motion: 1600,
      say: pledge ? t('Checked here: the acknowledged hash equals yours and the relay’s signature verifies. Your browser keeps it as proof the relay had your record.')
        : t('Checked here, and kept. This one matters most: it proves the relay had your approval before the group settled.')}),
    // The first time the plot appears, say how to read it before using it.
    ...(pledge ? [
      B({id: 'plot', frame: 'deal', focus: ['proj'], set: {proj: 'without', intro: 9}, at: 'proj',
        say: t('What did your pledge change? This plot shows it: a dot for each household at the terms it signed, the supplier’s price steps, and a shaded corner for everyone who accepts a given price and size.')}),
    ] : []),
    B({id: 'before', frame: 'deal', focus: ['proj'], set: {proj: 'without', intro: 0}, at: 'compare', motion: 1800,
      say: (tape) => {
        const e = tape.act.effect;
        if (pledge) {
          if (!e) return t('The projection is the settlement rule run over everyone’s pledges.');
          return settled(e.before) ? t('The projection is the settlement rule run over everyone’s pledges. Before yours: {size} at {price}.', deal(e.before))
            : t('The projection is the settlement rule run over everyone’s pledges. Before yours: no deal.');
        }
        if (!e) return t('When the group settles, only approvals count.');
        return settled(e.before) ? t('When the group settles, only approvals count. Before yours: {size} at {price}.', deal(e.before))
          : t('When the group settles, only approvals count. Before yours: no deal.');
      }}),
    B({id: 'effect', set: {proj: 'with'}, at: 'compare', truth: 'checked', motion: 1800,
      say: (tape) => {
        const e = tape.act.effect;
        if (!e) return t('The website now shows the relay’s updated summary.');
        if (!pledge) {
          return settled(e.after) ? t('With yours, computed here: {size} at {price}, if the group closed now.', deal(e.after))
            : t('With yours, computed here: no deal, if the group closed now.');
        }
        return (settled(e.after) ? t('With yours, computed here: {size} at {price}.', deal(e.after)) : t('With yours, computed here: no deal.')) +
          (e.relay ? (e.agrees ? ' ' + t('The relay’s summary says the same.') : ' ' + t('The relay’s summary says otherwise.')) : '');
      }}),
  ];
}

// ---- The relay settles: a closed box --------------------------------------------------------

/** :param ctx: { tape, format }. Needs tape.settlement. */
export function settleBeats({tape, format}) {
  const B = timed(tape);
  const claim = (r) => ({n: r.size, price: format(r.price_minor)});
  return [
    B({id: 'window', frame: 'send', focus: ['log'], set: {...rest(tape), bench: 'record', result: 'none', intake: 'box', box: 'idle'}, at: 'log',
      say: (tape) => tape.settlement.approvals === 1
        ? t('The window is closed. The {n} approval in the log are all that can count now.', {n: tape.settlement.approvals})
        : t('The window is closed. The {n} approvals in the log are all that can count now.', {n: tape.settlement.approvals})}),
    B({id: 'box', focus: ['intake'], set: {box: 'run'}, at: 'intake', truth: 'code', motion: 2400,
      say: t('The relay runs its settlement rule over them. Your browser can’t watch this happen.')}),
    B({id: 'out', focus: ['intake', 'bench'], m: 'intake', set: {box: 'done', result: 'out'}, at: 'intake', truth: 'relay', motion: 1500,
      say: t('Out comes one record: a settlement, signed by the relay.')}),
    B({id: 'sealed', focus: ['bench'], set: {result: 'home', bench: 'settlement'}, at: 'benchTop', truth: 'checked', motion: 1600,
      say: (tape) => tape.settlement.sigOk ? t('It crosses to your browser. Checked here: the relay’s signature on it verifies.')
        : t('It crosses to your browser. Its signature does not verify.')}),
    B({id: 'claim', at: 'benchMid', truth: 'relay',
      say: (tape) => {
        const r = tape.settlement.record;
        if (tape.settlement.included) {
          return settled(r) ? t('Inside is the relay’s claim: {n} households at {price}, your household included. You haven’t checked it yet.', claim(r))
            : t('Inside is the relay’s claim: no deal, your household included. You haven’t checked it yet.');
        }
        return settled(r) ? t('Inside is the relay’s claim: {n} households at {price}, your household not included. You haven’t checked it yet.', claim(r))
          : t('Inside is the relay’s claim: no deal, your household not included. You haven’t checked it yet.');
      }}),
  ];
}

// ---- Verify: open the box ------------------------------------------------------------------

/** :param ctx: { tape, format }. Needs tape.audit (a report from audit.js). */
export function verifyBeats({tape, format}) {
  const B = timed(tape);
  const deal = (r) => ({size: r.size, price: format(r.price_minor)});
  const R = () => tape.audit;
  const lead = R().hypothetical ? R().hypothetical.title + ' ' : '';
  return [
    B({id: 'download', frame: 'check', focus: ['log', 'audit'], m: 'audit',
      set: {...rest(tape), audit: 1, auditLog: true, sigs: false, proj: 'audit'}, at: (A) => A.stage(1),
      say: () => {
        const n = R().records, settlements = R().settlements;
        if (R().hypothetical) return lead + (n === 1 ? t('This copy of the log has {n} record.', {n}) : t('This copy of the log has {n} records.', {n}));
        if (n === 1) {
          return lead + (settlements === 1 ? t('Your browser downloads the whole log again: {n} record and {settlements} settlement.', {n, settlements})
            : t('Your browser downloads the whole log again: {n} record and {settlements} settlements.', {n, settlements}));
        }
        return lead + (settlements === 1 ? t('Your browser downloads the whole log again: {n} records and {settlements} settlement.', {n, settlements})
          : t('Your browser downloads the whole log again: {n} records and {settlements} settlements.', {n, settlements}));
      }}),
    B({id: 'signatures', set: {audit: 2, sigs: true}, at: (A) => A.stage(2), truth: 'checked', motion: 1700,
      say: () => R().sigOk === R().records ? t('Every one of the {n} signatures verifies.', {n: R().records})
        : t('{n} of the {total} signatures don’t verify.', {n: R().records - R().sigOk, total: R().records})}),
    B({id: 'acks', set: {audit: 3}, at: (A) => A.stage(3), truth: 'checked',
      say: () => !R().ackBad ? t('Each of the {n} approvals matches the relay’s own acknowledgement: same hash, same order, same arrival time.', {n: R().approvals})
        : R().ackBad === 1 ? t('{n} approval doesn’t match the relay’s own acknowledgement.', {n: R().ackBad})
          : t('{n} approvals don’t match the relay’s own acknowledgement.', {n: R().ackBad})}),
    B({id: 'rule', frame: 'rule', focus: ['audit', 'proj'], m: 'proj', set: {audit: 4}, at: 'rule', truth: 'checked', motion: 5200,
      say: t('Now the settlement rule, run here. Start with everyone, then try smaller groups until one holds.')}),
    B({id: 'compare', focus: ['audit'], set: {audit: 5}, at: 'verdict', truth: 'checked', motion: 1800,
      say: () => {
        const r = R();
        const computed = settled(r.computed) ? t('Computed here: {size} at {price}.', deal(r.computed)) : t('Computed here: no deal.');
        if (!r.claim) return computed;
        if (r.sameResult && r.sameInputs) {
          return computed + ' ' + (r.claimSigned ? t('The same result, from the same inputs, as the relay signed.')
            : t('The same result, from the same inputs, as a relay could publish.'));
        }
        if (r.claimSigned) {
          return computed + ' ' + (settled(r.claim) ? t('What the relay signed says {size} at {price}. They differ.', deal(r.claim))
            : t('What the relay signed says no deal. They differ.'));
        }
        return computed + ' ' + (settled(r.claim) ? t('What a relay could publish says {size} at {price}. They differ.', deal(r.claim))
          : t('What a relay could publish says no deal. They differ.'));
      }}),
    B({id: 'receipt', frame: 'check', focus: ['audit', 'log'], m: 'audit', set: {audit: 6}, fx: 'receipt', at: 'receipt', truth: 'checked', motion: 1800,
      say: () => {
        const c = R().receipt;
        const found = () => {
          const acks = c.held.map((r) => '#' + r.seq).reduce((list, last) => t('{list} and {last}', {list, last}));
          return c.held.length > 1 ? t('You hold acks {acks}, and those entries are in the log with the same hashes.', {acks})
            : t('You hold ack {ack}, and that entry is in the log with the same hash.', {ack: acks});
        };
        if (c.status === 'ok') return t('Last, your own records.') + ' ' + found();
        if (c.status === 'missing') {
          return c.kind === 'pledge'
            ? t('You hold ack #{seq} for your pledge, signed by the relay, and the log has no #{seq}. Only you can show this, and the ack is the proof.', {seq: c.seq})
            : t('You hold ack #{seq} for your approval, signed by the relay, and the log has no #{seq}. Only you can show this, and the ack is the proof.', {seq: c.seq});
        }
        if (c.status === 'pledge') return t('Last, your own record.') + ' ' + found() + ' ' + t('A pledge doesn’t count at settlement, so you’re outside this group by choice.');
        return t('This browser holds no acknowledgement to check.');
      }}),
    B({id: 'verdict', focus: ['audit'], set: {audit: 7}, at: 'receipt',
      say: () => !R().claim ? (settled(R().computed) ? t('With that neighbour missing, the rule gives {size} at {price}.', deal(R().computed))
        : t('With that neighbour missing, the rule gives no deal.'))
        : R().ok ? (R().hypothetical ? t('Every check passes on this copy.') : t('Every check passes. You didn’t have to trust the relay.'))
          : R().hypothetical ? t('Caught. {reason}', {reason: R().message}) : t('This fails. {reason}', {reason: R().message})}),
  ];
}

// ---- Scenes that aren't building a record ---------------------------------------------------

/**
 * :param ctx: { tape, format, ceilingHits: () => { hits, isPublic } }.
 * :param name: 'offer' (what the page did when it opened) or 'ceiling' (where the budget stays).
 */
export function sceneBeats({tape, format, ceilingHits}, name) {
  const B = timed(tape);
  const still = rest(tape);

  if (name === 'offer') {
    const S = tape.street;
    const beats = [
      B({id: 'map', frame: 'map', focus: CORE, m: 'vault', set: {...still, sigs: !S, offer: 0, proj: S ? 'street' : 'live'}, at: 'map',
        say: t('Where data lives. Left of the dashed line is your browser: a private vault and a workbench. Right of it is public: the relay and its log.')}),
      B({id: 'key', frame: 'home', focus: ['vault'], at: 'key', truth: 'checked',
        say: (tape) => t('Your browser has made a signing key for this street.') + (tape.keyExtractable === false ? ' ' + t('The private half can’t be exported.') : '')}),
    ];
    if (S) beats.push(
      B({id: 'log', frame: 'send', focus: ['log'], at: 'log', truth: 'relay',
        say: () => S.total === 1
          ? t('It asked the relay for a fresh street. The log holds {n} record: the supplier’s offer, then a pledge and an approval from each of {neighbours} neighbours.', {n: S.total, neighbours: S.neighbours})
          : t('It asked the relay for a fresh street. The log holds {n} records: the supplier’s offer, then a pledge and an approval from each of {neighbours} neighbours.', {n: S.total, neighbours: S.neighbours})}),
      B({id: 'sigs', set: {sigs: true}, at: 'log', truth: 'checked', motion: 1800,
        say: () => S.ok === S.total ? t('Checked here: all {n} signatures verify.', {n: S.total}) : t('Checked here: {count} of {total} signatures verify.', {count: S.ok, total: S.total})}),
      B({id: 'keys', at: 'log', truth: 'code',
        say: t('The relay made these neighbours’ keys itself, for the demo. A key proves who signed, not that a home exists.')}));
    beats.push(
      B({id: 'offer', frame: 'deal', focus: ['offer'], set: {offer: 1, sigs: true}, at: 'offerSeal', truth: 'checked', motion: 1500,
        say: (tape) => t('{supplier}’s offer is signed by the key this page has pinned for it.', {supplier: data(tape.offer.supplier.name)})}),
      B({id: 'tiers', set: {offer: 2}, at: 'offerRule', truth: 'checked',
        say: t('Its price never rises as the group grows. The relay refuses an offer whose price does.')}));
    if (S) beats.push(
      B({id: 'street', focus: ['proj'], at: 'compare',
        say: () => (settled(S.computed)
          ? t('The settlement rule over the {n} pledges, computed here: {size} at {price}.', {n: S.pledges, size: S.computed.size, price: format(S.computed.price_minor)})
          : t('The settlement rule over the {n} pledges, computed here: no deal.', {n: S.pledges})) +
          (S.agrees ? ' ' + t('The relay’s summary says the same.') : ' ' + t('The relay’s summary says otherwise.'))}));
    beats.push(
      B({id: 'agent', frame: 'send', focus: ['log'], at: 'log', truth: 'code',
        say: t('An agent can read this street through three read-only tools. It can’t sign. Only this page can, and only when you say so.')}));
    return beats;
  }

  if (name === 'ceiling') return [
    B({id: 'vault', frame: 'home', focus: ['vault'], set: {...still, bench: 'ledger'}, at: 'vault',
      say: t('Your ceiling lives in the vault. The page compares it with the tier you pick. No record has a field for it.')}),
    B({id: 'ledger', focus: ['bench'], at: 'ledger', truth: 'checked',
      say: () => {
        const c = ceilingHits();
        return t('Every request this page has made so far.') + ' ' + (c.hits === 0 ? t('Your ceiling is in none of them.')
          : c.isPublic ? t('A value equal to your ceiling appears, because it matches a tier price you chose to publish.')
            : t('A value equal to your ceiling appears in them.'));
      }}),
    B({id: 'door', at: 'door',
      say: t('The page’s security policy allows one destination: the relay. The browser blocks anything else.')}),
    B({id: 'draft', set: {bench: 'draft'}, at: 'draft', truth: 'checked', motion: 1400,
      say: t('Could a record smuggle it out? Take a neighbour’s valid pledge and add one field. The schema refuses it, before any signature is looked at.')}),
    B({id: 'limit', focus: ['vault', 'bench'], m: 'bench', set: {bench: 'ledger'}, at: 'ledger',
      say: t('This is what this page sent in this session, not a proof about all code. Your browser’s network tools show the same list.')}),
  ];

  return [];
}
