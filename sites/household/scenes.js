// The X-ray's script: which beats each scene plays, what each one changes on the stage, and
// what it says. Every number in a caption is formatted from the tape, never typed here.
//
// A beat: { id, set (state it changes, kept by later beats), frame (camera, desktop),
// focus (regions left undimmed), m (the region framed on a narrow screen), at (where the
// note points), fx (a one-beat effect), truth, say, motion (ms its movement needs) }.

import {beatMs} from './viz/timeline.js';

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
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

// ---- Building, sending and acknowledging one record ---------------------------------------

/**
 * :param ctx: { tape, format }.
 * :param kind: 'pledge' or 'approval'.
 */
export function actBeats({tape, format}, kind) {
  const B = timed(tape);
  const result = (r) => r.outcome === 'SETTLED' ? r.size + ' at ' + format(r.price_minor) : 'no deal';
  const pledge = kind === 'pledge';
  const start = {...rest(tape), ...BASE, docked: false, proj: 'without'};
  const build = pledge ? [
    B({id: 'fields', frame: 'home', focus: ['bench'], set: {...start, fields: 'raw'}, at: (A) => A.row('fields'),
      say: 'Your pledge as the page wrote it, plus your public signer id and key.'}),
    B({id: 'sorted', set: {fields: 'sorted'}, at: (A) => A.row('fields'), motion: 1100,
      say: 'The keys are sorted into canonical JSON, so every implementation signs identical bytes.'}),
    B({id: 'bytes', set: {bytes: true}, at: (A) => A.row('bytes'),
      say: (t) => `These ${t.act.signedLength} bytes are exactly what gets signed.`}),
    B({id: 'seal', focus: ['bench', 'vault'], m: 'bench', set: {seal: true}, fx: 'sealing', at: 'key', motion: 1500,
      say: 'Your key signs them. It works from inside the vault and can’t be exported.'}),
    B({id: 'hash', focus: ['bench'], set: {hash: true}, at: (A) => A.row('hash'),
      say: 'The signed record is hashed. The hash covers the terms and the signature.'}),
  ] : [
    // An approval is shown growing out of the pledge, so the difference is the thing you watch.
    B({id: 'was', frame: 'home', focus: ['bench'], set: {...start, fields: 'was'}, at: (A) => A.row('fields'),
      say: 'Start from your pledge. An approval carries the same terms, tied to one signed offer.'}),
    B({id: 'fields', set: {fields: 'raw'}, at: (A) => A.row('fields'), motion: 1500,
      say: 'Two fields are renamed and one is added: the offer’s id and its expiry. That tie is what makes this a commitment.'}),
    B({id: 'seal', focus: ['bench', 'vault'], m: 'bench', set: SIGNED, fx: 'sealing', at: 'key', motion: 1800,
      say: 'Then the same steps as before: sorted, signed by your key, hashed.'}),
  ];
  return [
    ...build,
    B({id: 'gate', focus: ['bench', 'vault'], m: 'bench', set: {token: 'ready'}, at: 'out',
      say: (t) => t.act.failed ? 'No acknowledgement came back. Retry sends the identical signed bytes.'
        : 'Signed and ready. Nothing has left this browser. Send or decline on the left.'}),
    B({id: 'flight', frame: 'send', focus: ['bench', 'intake'], m: 'intake', set: {token: 'flight'}, at: 'flight', motion: 1400,
      say: (t) => `Only the signed record crosses the boundary: ${t.act.wireLength} bytes. The ceiling stays in the vault.`}),
    B({id: 'intake', focus: ['intake'], set: {token: 'intake', gates: true}, at: 'intake', truth: 'code', motion: 3400,
      say: (t) => t.act.duplicate ? 'The relay has seen these exact bytes, so it returns the same acknowledgement. Nothing is counted twice.'
        : pledge ? 'The relay’s published code checks every record in this order before logging it.'
          : 'The same checks, plus the approval rules: the offer is known, still open, and its expiry matches.'}),
    B({id: 'dock', focus: ['log', 'intake'], m: 'log', set: {token: 'log', docked: true}, at: 'log', motion: 1800,
      say: (t) => t.act.duplicate ? `Your record is already in the public log, as #${t.act.ack?.seq}.`
        : `It passed. Your record is now #${t.act.ack?.seq} in the public log.`}),
    B({id: 'ack', focus: ['log', 'bench'], m: 'bench', set: {ack: 'back'}, at: 'ack', motion: 1600,
      say: 'The relay signs an acknowledgement: this hash, this time, this place in the log.'}),
    B({id: 'match', focus: ['bench'], set: {ack: 'match'}, at: 'ack', truth: 'checked',
      say: 'Checked here: the acknowledged hash equals yours, and the relay’s signature verifies.'}),
    B({id: 'kept', frame: 'home', focus: ['vault', 'bench'], m: 'vault', set: {ack: 'kept'}, at: 'tray', motion: 1600,
      say: pledge ? 'Your browser keeps the acknowledgement. If your record were ever left out, this is your proof.'
        : 'This one matters most: it proves the relay had your approval before the group settled.'}),
    B({id: 'before', frame: 'deal', focus: ['proj'], set: {proj: 'without'}, at: 'compare', motion: 1800,
      say: (t) => {
        const lead = pledge ? 'The projection is the settlement rule run over everyone’s pledges.' : 'When the group settles, only approvals count.';
        return t.act.effect ? `${lead} Before yours: ${result(t.act.effect.before)}.` : lead;
      }}),
    B({id: 'effect', set: {proj: 'with'}, at: 'compare', truth: 'checked', motion: 1800,
      say: (t) => {
        const e = t.act.effect;
        if (!e) return 'The street on the left now shows the relay’s updated summary.';
        if (!pledge) return `With yours, computed here: ${result(e.after)}, if the window closed now.`;
        return `With yours, computed here: ${result(e.after)}.` + (e.relay ? (e.agrees ? ' The relay’s summary says the same.' : ' The relay’s summary says otherwise.') : '');
      }}),
  ];
}

// ---- The relay settles: a closed box --------------------------------------------------------

/** :param ctx: { tape, format }. Needs tape.settlement. */
export function settleBeats({tape, format}) {
  const B = timed(tape);
  const claim = (r) => r.outcome === 'SETTLED' ? r.size + ' households at ' + format(r.price_minor) : 'no deal';
  return [
    B({id: 'window', frame: 'send', focus: ['log'], set: {...rest(tape), bench: 'record', result: 'none', intake: 'box', box: 'idle'}, at: 'log',
      say: (t) => `The window is closed. The ${plural(t.settlement.approvals, 'approval', 'approvals')} in the log are all that can count now.`}),
    B({id: 'box', focus: ['intake'], set: {box: 'run'}, at: 'intake', truth: 'code', motion: 2400,
      say: 'The relay runs its settlement rule over them. Your browser can’t watch this happen.'}),
    B({id: 'out', focus: ['intake', 'bench'], m: 'intake', set: {box: 'done', result: 'out'}, at: 'intake', truth: 'relay', motion: 1500,
      say: 'Out comes one record: a settlement, signed by the relay.'}),
    B({id: 'sealed', focus: ['bench'], set: {result: 'home', bench: 'settlement'}, at: 'benchTop', truth: 'checked', motion: 1600,
      say: (t) => t.settlement.sigOk ? 'It crosses to your browser. Checked here: the relay’s signature on it verifies.'
        : 'It crosses to your browser. Its signature does not verify.'}),
    B({id: 'claim', at: 'benchMid', truth: 'relay',
      say: (t) => `Inside is the relay’s claim: ${claim(t.settlement.record)}, your household ${t.settlement.included ? 'included' : 'not included'}. You haven’t checked it yet.`}),
  ];
}

// ---- Verify: open the box ------------------------------------------------------------------

/** :param ctx: { tape, format }. Needs tape.audit (a report from audit.js). */
export function verifyBeats({tape, format}) {
  const B = timed(tape);
  const result = (r) => r.outcome === 'SETTLED' ? r.size + ' at ' + format(r.price_minor) : 'no deal';
  const R = () => tape.audit;
  const lead = R().hypothetical ? R().hypothetical.title + ' ' : '';
  return [
    B({id: 'download', frame: 'check', focus: ['log', 'audit'], m: 'audit',
      set: {...rest(tape), audit: 1, auditLog: true, sigs: false, proj: 'audit'}, at: (A) => A.stage(1),
      say: () => lead + (R().hypothetical ? `This copy of the log has ${plural(R().records, 'record', 'records')}.`
        : `Your browser downloads the whole log again: ${plural(R().records, 'record', 'records')} and ${plural(R().settlements, 'settlement', 'settlements')}.`)}),
    B({id: 'signatures', set: {audit: 2, sigs: true}, at: (A) => A.stage(2), truth: 'checked', motion: 1700,
      say: () => R().sigOk === R().records ? `Every one of the ${R().records} signatures verifies.`
        : `${R().records - R().sigOk} of the ${R().records} signatures don’t verify.`}),
    B({id: 'acks', set: {audit: 3}, at: (A) => A.stage(3), truth: 'checked',
      say: () => R().ackBad ? `${plural(R().ackBad, 'approval doesn’t', 'approvals don’t')} match the relay’s own acknowledgement.`
        : `Each of the ${R().approvals} approvals matches the relay’s own acknowledgement: same hash, same order, same arrival time.`}),
    B({id: 'rule', frame: 'rule', focus: ['audit', 'proj'], m: 'proj', set: {audit: 4}, at: 'rule', truth: 'checked', motion: 5200,
      say: 'Now the settlement rule, run here. Start with everyone, then try smaller groups until one holds.'}),
    B({id: 'compare', focus: ['audit'], set: {audit: 5}, at: 'verdict', truth: 'checked', motion: 1800,
      say: () => {
        const r = R();
        if (!r.claim) return `Computed here: ${result(r.computed)}.`;
        const theirs = r.claimSigned ? 'the relay signed' : 'a relay could publish';
        return r.sameResult && r.sameInputs ? `Computed here: ${result(r.computed)}. The same result, from the same inputs, as ${theirs}.`
          : `Computed here: ${result(r.computed)}. What ${theirs} says ${result(r.claim)}. They differ.`;
      }}),
    B({id: 'receipt', frame: 'check', focus: ['audit', 'log'], m: 'audit', set: {audit: 6}, fx: 'receipt', at: 'receipt', truth: 'checked', motion: 1800,
      say: () => {
        const c = R().receipt;
        if (c.status === 'ok') return `Last, your own record. You hold ack #${c.seq}; entry #${c.seq} is in the log with the same hash.`;
        if (c.status === 'missing') return `You hold ack #${c.seq}, signed by the relay, and the log has no #${c.seq}. Only you can show this, and the ack is the proof.`;
        if (c.status === 'pledge') return 'You hold the ack for your pledge only. Pledges don’t count at settlement, so you’re outside this group by choice.';
        return 'This browser holds no acknowledgement to check.';
      }}),
    B({id: 'verdict', focus: ['audit'], set: {audit: 7}, at: 'receipt',
      say: () => !R().claim ? `With that neighbour missing, the rule gives ${result(R().computed)}.`
        : R().ok ? (R().hypothetical ? 'Every check passes on this copy.' : 'Every check passes. You didn’t have to trust the relay.')
          : (R().hypothetical ? 'Caught. ' : 'This fails. ') + R().message}),
  ];
}

// ---- Scenes that aren't building a record ---------------------------------------------------

/**
 * :param ctx: { tape, format, ceilingHits: () => { hits, isPublic } }.
 * :param name: scene name from street.js.
 * :param options: { intro: show how to read the plot, kind: 'pledge' | 'approval' }.
 */
export function sceneBeats({tape, format, ceilingHits}, name, {intro = false, kind = 'pledge'} = {}) {
  const B = timed(tape);
  const still = rest(tape);
  const result = (r) => r.outcome === 'SETTLED' ? r.size + ' at ' + format(r.price_minor) : 'no deal';
  const records = (t) => t.log.length ? plural(t.log.length, 'record', 'records') : 'every record';

  if (name === 'loading') return [
    B({id: 'loading', frame: 'map', focus: CORE, m: 'log', set: still, at: 'map', say: 'Opening a fresh street on the relay.'}),
  ];

  if (name === 'offer') {
    const S = tape.street;
    const beats = [
      B({id: 'map', frame: 'map', focus: CORE, m: 'vault', set: {...still, sigs: !S, offer: 0, proj: S ? 'street' : 'live'}, at: 'map',
        say: 'Where data lives. Left of the dashed line is your browser: a private vault and a workbench. Right of it is public: the relay and its log.'}),
      B({id: 'key', frame: 'home', focus: ['vault'], at: 'key', truth: 'checked',
        say: (t) => 'Your browser has made a signing key for this street.' + (t.keyExtractable === false ? ' The private half can’t be exported.' : '')}),
    ];
    if (S) beats.push(
      B({id: 'log', frame: 'send', focus: ['log'], at: 'log', truth: 'relay',
        say: () => `It asked the relay for a fresh street. The log holds ${plural(S.total, 'record', 'records')}: the supplier’s offer, then a pledge and an approval from each of ${S.neighbours} neighbours.`}),
      B({id: 'sigs', set: {sigs: true}, at: 'log', truth: 'checked', motion: 1800,
        say: () => S.ok === S.total ? `Checked here: all ${S.total} signatures verify.` : `Checked here: ${S.ok} of ${S.total} signatures verify.`}),
      B({id: 'keys', at: 'log', truth: 'code',
        say: 'The relay made these neighbours’ keys itself, for the demo. A key proves who signed, not that a home exists.'}));
    beats.push(
      B({id: 'offer', frame: 'deal', focus: ['offer'], set: {offer: 1, sigs: true}, at: 'offerSeal', truth: 'checked', motion: 1500,
        say: (t) => `${t.offer.supplier.name}’s offer is signed by the key this page has pinned for it.`}),
      B({id: 'tiers', set: {offer: 2}, at: 'offerRule', truth: 'checked',
        say: 'Its price never rises as the group grows. The relay refuses an offer whose price does.'}));
    if (S) beats.push(
      B({id: 'street', focus: ['proj'], at: 'compare',
        say: () => `The settlement rule over the ${S.pledges} pledges, computed here: ${result(S.computed)}.` +
          (S.agrees ? ' The relay’s summary says the same.' : ' The relay’s summary says otherwise.')}));
    beats.push(
      B({id: 'agent', frame: 'send', focus: ['log'], at: 'log', truth: 'code',
        say: 'An agent can read this street through three read-only tools. It can’t sign. Only this page can, and only when you say so.'}));
    return beats;
  }

  if (name === 'ceiling') return [
    B({id: 'vault', frame: 'home', focus: ['vault'], set: {...still, bench: 'ledger'}, at: 'vault',
      say: 'Your ceiling lives in the vault. The page compares it with the tier you pick. No record has a field for it.'}),
    B({id: 'ledger', focus: ['bench'], at: 'ledger', truth: 'checked',
      say: () => {
        const c = ceilingHits();
        return 'Every request this page has made so far. ' + (c.hits === 0 ? 'Your ceiling is in none of them.'
          : c.isPublic ? 'A value equal to your ceiling appears, because it matches a tier price you chose to publish.'
            : 'A value equal to your ceiling appears in them.');
      }}),
    B({id: 'door', at: 'door',
      say: 'The page’s security policy allows one destination: the relay. The browser blocks anything else.'}),
    B({id: 'draft', set: {bench: 'draft'}, at: 'draft', truth: 'checked', motion: 1400,
      say: 'Could a record smuggle it out? Take a neighbour’s valid pledge and add one field. The schema refuses it, before any signature is looked at.'}),
    B({id: 'limit', focus: ['vault', 'bench'], m: 'bench', set: {bench: 'ledger'}, at: 'ledger',
      say: 'This is what this page sent in this session, not a proof about all code. Your browser’s network tools show the same list.'}),
  ];

  if (name === 'terms') {
    const base = {frame: 'deal', focus: ['proj'], at: 'proj'};
    const live = kind === 'approval' ? 'The same plot, now over approvals: the records that count when the group settles.'
      : 'Change your terms on the left and watch your dot move.';
    if (!intro) return [B({id: 'live', ...base, set: {...still, intro: 0}, say: live})];
    return [
      B({id: 'dots', ...base, set: {...still, intro: 1}, say: 'Each dot is a household, placed at the terms it signed.'}),
      B({id: 'stairs', set: {intro: 2}, at: 'proj', say: 'The stair line is the supplier’s price for each group size.'}),
      B({id: 'corner', set: {intro: 3}, at: 'proj', say: 'The shaded corner holds everyone who accepts that price and that size. Enough dots inside, and the group settles.'}),
      B({id: 'live', set: {intro: 0}, at: 'proj', say: live}),
    ];
  }

  return [
    B({id: 'log', frame: 'send', focus: ['log'], set: still, at: 'log',
      say: (t) => `The public log holds ${records(t)}. When the window closes, the relay settles from the approvals in it.`}),
  ];
}
