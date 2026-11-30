// The X-ray stage: one board holding the places data lives (a private vault and a workbench
// in the browser; the relay's intake and public log; what this browser recomputes from the
// public records; the supplier's signed offer), with the browser boundary between the first
// two and a camera that frames the part a beat is about.
//
// apply(state) draws a state from scratch, so the timeline can play, step back and replay
// through one code path. Motion comes from CSS transitions between states; with motion off
// the same states arrive as cuts.
//
// Three truth levels are drawn differently and never mixed:
//   checked  - verified in this browser (solid, ✓)
//   relay    - taken from the relay as is (outlined)
//   code     - how the relay's published code behaves; the browser can't watch it (blueprint)

import {clip, h, s} from './dom.js';
import {motionOK} from './motion.js';
import {createRecordSheet, createToken} from './record-card.js';

const BOARD = {w: 2630, h: 700};
const R = {
  vault: {x: 20, y: 50, w: 280, h: 630},
  bench: {x: 320, y: 50, w: 440, h: 630},
  intake: {x: 810, y: 50, w: 400, h: 352},
  log: {x: 810, y: 418, w: 400, h: 262},
  audit: {x: 1250, y: 50, w: 440, h: 630},
  proj: {x: 1730, y: 50, w: 440, h: 630},
  offer: {x: 2210, y: 50, w: 400, h: 630},
};
const BOUNDARY = 785;
const FRAMES = {
  map: {x: 0, y: 0, w: 1230, h: 700},        // the browser, the boundary and the relay
  home: {x: 6, y: 42, w: 768, h: 646},       // vault and workbench
  send: {x: 306, y: 42, w: 918, h: 646},     // workbench, boundary, relay
  check: {x: 796, y: 42, w: 908, h: 646},    // relay and the verify panel
  rule: {x: 1236, y: 42, w: 948, h: 646},    // verify panel and the plot
  deal: {x: 1716, y: 42, w: 908, h: 646},    // the plot and the supplier's offer
};
const TOKEN = {w: 164, h: 34};
const TICK = {cols: 13, size: 28, left: 16, top: 108};
const SLOT_Y = 8;

const gatesFor = (kind) => [
  ['Seen these exact bytes before?', 'if so, return the same ack'],
  ['Room left in the log', ''],
  ['Closed schema', 'a record with an extra field stops here'],
  ['Signature verifies', ''],
  ['Right street', 'coalition id matches'],
  kind === 'approval' ? ['Approval rules', 'offer known, still open, on time, same expiry'] : ['Pledge rules', 'right package, whole numbers'],
  ['Append to the log, sign the ack', ''],
];

/**
 * :param mount: element to build the stage in.
 * :param options: { scan (compact scan widget), fullScan (stepping scan widget),
 *   ceiling: () => text or null, ledger: () => ledger snapshot or null,
 *   draft: () => { rows: [[key, value, bad]], errors } or null, sourceUrl,
 *   onContinue?: () => void (called when the reader clicks the stage or the arrow in the note) }.
 * :return: { el, setTape(tape, format), apply(state), refresh(), setRule(phase, step),
 *   progress({ index, count, limit }) }.
 */
export function createStage(mount, {scan, fullScan, ceiling, ledger, draft, sourceUrl, onContinue = null}) {
  let tape = null;
  let format = String;
  let current = null;
  let cam = {s: 1, tx: 0, ty: 0};
  let shownFrame = null;
  let sheetAct;
  let projKey = null;
  let tickKey = '';
  let calloutRun = 0;
  let ruleStep = null;
  let ruleEnd = false;

  // ---- Build -----------------------------------------------------------------------

  const place = (el, rect) => {
    el.style.left = rect.x + 'px'; el.style.top = rect.y + 'px';
    el.style.width = rect.w + 'px'; el.style.height = rect.h + 'px';
    return el;
  };
  const region = (name, title, tag, big, ...body) => place(h('section', {class: 'xr-region', 'data-region': name},
    h('header', null, title, tag),
    h('div', {class: 'xr-big', 'aria-hidden': 'true'}, h('span', {class: 'xr-glyph', 'data-glyph': name}), h('b', {text: big})),
    h('div', {class: 'xr-body'}, ...body)), R[name]);
  const heading = (text) => h('p', {class: 'xr-title', text});
  const truth = (level, text) => h('span', {class: 'xr-truth', 'data-truth': level, text});
  const fine = (text) => h('p', {class: 'xr-fine', text});
  /** Rows of term / value, each marked with how far the value can be trusted. */
  const rowsOf = (list) => list.filter(Boolean).map(([term, value, level, cls]) =>
    h('div', {'data-truth': level || null, class: cls || null}, h('dt', {text: term}), h('dd', null, value)));

  // Vault
  const ceilingValue = h('strong', {class: 'xr-ceiling'});
  const keyWrap = h('span', {class: 'xr-keywrap'}, s('svg', {class: 'xr-key', viewBox: '0 0 48 24', width: 48, height: 24, 'aria-hidden': 'true'},
    s('circle', {cx: 10, cy: 12, r: 7}), s('path', {d: 'M17 12h27M36 12v7M42 12v5'})));
  const keyFacts = h('ul', {class: 'xr-facts'});
  const keyBlock = h('div', {class: 'xr-block xr-keyblock'}, h('p', {class: 'xr-k', text: 'Signing key'}), keyWrap, keyFacts);
  const tray = h('div', {class: 'xr-tray'});
  const trayBlock = h('div', {class: 'xr-block'}, h('p', {class: 'xr-k', text: 'Receipts kept'}), tray);
  const vault = region('vault', heading('Vault'), truth('private', 'never leaves this browser'), 'Vault',
    h('div', {class: 'xr-block'}, h('p', {class: 'xr-k', text: 'Private ceiling'}), ceilingValue,
      fine('Checked in this page against the tier you pick. No record has a field for it.')), keyBlock, trayBlock);

  // Workbench: the record being built, or the ledger, a draft, or a settlement that came back
  const benchKind = h('span', {class: 'xr-kind'});
  const sheet = createRecordSheet();
  const ledgerList = h('ol', {class: 'xr-requests'});
  const ledgerFacts = h('dl', {class: 'xr-rows'});
  const ledgerDoor = h('code', {class: 'xr-door'});
  const ledgerEl = h('div', {class: 'xr-pane'}, h('p', {class: 'xr-k', text: 'Every request this page has made'}), ledgerList, ledgerFacts,
    h('p', {class: 'xr-k', text: 'The only place this page may send to'}), ledgerDoor);
  const draftList = h('dl', {class: 'rs-fields'});
  const draftErrors = h('p', {class: 'xr-refused'});
  const draftEl = h('div', {class: 'xr-pane'}, h('p', {class: 'xr-k', text: 'A neighbour’s valid pledge, plus one field'}), draftList,
    h('p', {class: 'xr-k', text: 'What the schema check says'}), draftErrors,
    fine('Run here with the same check the relay runs first. This draft is never signed or sent.'));
  const settleRows = h('dl', {class: 'xr-rows'});
  const settleEl = h('div', {class: 'xr-pane'}, h('p', {class: 'xr-k', text: 'What the relay published'}), settleRows);
  const bench = region('bench', heading('Workbench'), benchKind, 'Workbench',
    h('span', {class: 'xr-slot xr-slot-out', 'aria-hidden': 'true'}), sheet.el, ledgerEl, draftEl, settleEl);
  const panes = {record: sheet.el, ledger: ledgerEl, draft: draftEl, settlement: settleEl};

  // Relay intake (published code, drawn as a blueprint), or the closed box of settlement
  const intakeTitle = heading('Intake');
  const gateList = h('ol', {class: 'xr-gates'});
  const source = h('a', {class: 'xr-source', href: sourceUrl, target: '_blank', rel: 'noopener', text: 'coalition.js › submit'});
  const gatePane = h('div', {class: 'xr-pane'},
    h('p', {class: 'xr-fine'}, 'The order the relay’s code checks a record in. Your browser can’t watch it; the signed ack is the evidence. ', source), gateList);
  const box = h('div', {class: 'xr-box', 'data-box': 'idle'}, h('i', {class: 'xr-box-lid'}),
    h('b', {text: 'The settlement rule runs here'}), h('span', {text: 'inside the relay'}));
  const boxPane = h('div', {class: 'xr-pane'}, box,
    h('p', {class: 'xr-fine'}, 'Approvals go in, one signed result comes out. Nothing in between is visible from your browser. ',
      h('a', {class: 'xr-source', href: sourceUrl, target: '_blank', rel: 'noopener', text: 'coalition.js › settleOffer'})));
  const intake = region('intake', intakeTitle, truth('code', 'published code'), 'Intake',
    h('span', {class: 'xr-slot xr-slot-in', 'aria-hidden': 'true'}), gatePane, boxPane);

  // Public log
  const logCount = h('span', {class: 'xr-kind'});
  const relayKey = h('p', {class: 'xr-fine'});
  const tickBox = h('div', {class: 'xr-ticks'});
  const log = region('log', heading('Public log'), logCount, 'Public log', relayKey, tickBox,
    h('ul', {class: 'xr-legend'},
      h('li', null, h('i', {class: 'xr-tick', 'data-type': 'offer'}), 'offer'),
      h('li', null, h('i', {class: 'xr-tick', 'data-type': 'pledge'}), 'pledge'),
      h('li', null, h('i', {class: 'xr-tick', 'data-type': 'approval'}), 'approval'),
      h('li', null, h('i', {class: 'xr-tick', 'data-type': 'pledge', 'data-ok': '1'}), 'checked here'),
      h('li', null, h('i', {class: 'xr-tick', 'data-type': 'pledge', 'data-ok': '1', 'data-mine': '1'}), 'yours')));
  tickBox.style.left = TICK.left + 'px';
  tickBox.style.top = TICK.top + 'px';

  // Verify: the checks this browser runs on a settled street
  const banner = h('p', {class: 'xr-banner', hidden: true});
  const stageRow = (n, title) => {
    const detail = h('p', {class: 'xr-stage-detail'});
    const li = h('li', {'data-stage': n}, h('i', {class: 'xr-stage-mark', text: n}), h('div', null, h('b', {text: title}), detail));
    return {li, detail};
  };
  const stages = [
    stageRow(1, 'Download the log'), stageRow(2, 'Check every signature'), stageRow(3, 'Match the acknowledgements'),
    stageRow(4, 'Run the settlement rule'), stageRow(5, 'Find your own records'),
  ];
  const ruleLine = (code) => { const value = h('em'); return {el: h('div', null, h('code', {text: code}), value), value}; };
  const rule = {
    n: ruleLine('N = approvals that count'),
    s: ruleLine('for s = N down to the minimum'),
    p: ruleLine('  p = tier price for a group of s'),
    q: ruleLine('  Q = those with max ≥ p and min ≤ s'),
    ok: ruleLine('  if |Q| ≥ s: settle Q at p'),
    none: ruleLine('otherwise: no deal'),
  };
  const ruleBox = h('div', {class: 'xr-rule'}, ...Object.values(rule).map((line) => line.el));
  const auditCompare = h('dl', {class: 'xr-compare'});
  stages[3].li.lastElementChild.append(ruleBox, auditCompare);
  const audit = region('audit', heading('Verify'), truth('checked', 'recomputed here'), 'Verify',
    banner, h('ol', {class: 'xr-stages'}, ...stages.map((st) => st.li)));

  // Projection and the settlement search
  const projNote = h('p', {class: 'xr-fine'});
  const introList = h('ol', {class: 'xr-read'},
    h('li', null, h('b', {text: 'Each dot'}), ' is a household, placed at the terms it signed: the smallest group it accepts and the highest price.'),
    h('li', null, h('b', {text: 'The stair line'}), ' is the supplier’s price for each group size.'),
    h('li', null, h('b', {text: 'The shaded corner'}), ' holds every household that accepts that price and that size. Enough dots inside, and the group settles.'));
  const compare = h('dl', {class: 'xr-compare'});
  const fullWrap = h('div', {class: 'xr-fullscan'}, fullScan?.el);
  const proj = region('proj', heading('The rule, plotted'), truth('checked', 'computed here'), 'The rule',
    projNote, scan.el, fullWrap, compare, introList);

  // The supplier's signed offer
  const offerRows = h('dl', {class: 'xr-rows'});
  const offerSeal = h('div', {class: 'xr-check'}, h('i', {class: 'rs-seal'}), h('span'));
  const offerRule = h('div', {class: 'xr-check'}, h('i', {class: 'xr-okmark', text: '✓'}), h('span'));
  const offer = region('offer', heading('Signed offer'), h('span', {class: 'xr-kind', text: 'accord.offer'}), 'Offer',
    offerRows, offerSeal, offerRule);

  // Wires, boundary and travelling records
  const sealPath = s('path', {class: 'xr-sealpath', pathLength: 1});
  const wires = s('svg', {class: 'xr-wires', viewBox: `0 0 ${BOARD.w} ${BOARD.h}`, width: BOARD.w, height: BOARD.h, 'aria-hidden': 'true'},
    s('line', {class: 'xr-boundary', x1: BOUNDARY, x2: BOUNDARY, y1: 8, y2: BOARD.h - 8}),
    s('path', {class: 'xr-wire xr-wire-out', d: `M${R.bench.x + R.bench.w} ${R.bench.y + SLOT_Y + TOKEN.h / 2}H${R.intake.x}`}),
    s('path', {class: 'xr-wire xr-wire-back', d: `M${R.log.x} ${R.log.y + 200}H${R.bench.x + R.bench.w}`}));
  // Drawn above the regions: the line from the key in the vault to the seal it makes.
  const over = s('svg', {class: 'xr-wires xr-over', viewBox: `0 0 ${BOARD.w} ${BOARD.h}`, width: BOARD.w, height: BOARD.h, 'aria-hidden': 'true'}, sealPath);
  const record = createToken('household');
  const ackToken = createToken('relay');
  const settleToken = createToken('relay');
  const board = place(h('div', {class: 'xr-board', 'data-lod': 'detail'},
    wires,
    h('p', {class: 'xr-col xr-col-home', text: 'Your browser'}),
    h('p', {class: 'xr-col xr-col-relay', text: 'Public relay'}),
    h('p', {class: 'xr-col xr-col-check', text: 'Recomputed in your browser'}),
    h('p', {class: 'xr-col xr-col-offer', text: 'Supplier'}),
    h('span', {class: 'xr-boundary-label', text: 'browser boundary'}),
    vault, bench, intake, log, audit, proj, offer, over, record.el, ackToken.el, settleToken.el), {x: 0, y: 0, w: BOARD.w, h: BOARD.h});
  // The note for each beat: what happened, how far it can be trusted, and the way on.
  const note = h('p');
  const chip = h('span', {class: 'xr-truth', hidden: true});
  const counter = h('span', {class: 'xr-callout-count'});
  const goLabel = h('span', {text: 'Continue'});
  const go = h('button', {type: 'button', class: 'xr-continue'}, goLabel, h('b', {'aria-hidden': 'true', text: '→'}));
  const callout = h('div', {class: 'xr-callout', role: 'status', 'aria-live': 'polite'}, note,
    h('div', {class: 'xr-callout-foot'}, chip, counter, go));
  const view = h('div', {class: 'xr-view'}, board, callout);
  // A click anywhere on the stage moves on, except on something that does a job of its own.
  view.addEventListener('click', (event) => {
    if (go.disabled) return;
    if (!event.target.closest('.xr-continue') && event.target.closest('a, button, input, select, summary, label')) return;
    onContinue?.();
  });
  const el = h('div', {class: 'xr fx'}, view);
  mount.replaceChildren(el);
  const regions = {vault, bench, intake, log, audit, proj, offer};

  // ---- Geometry ----------------------------------------------------------------------

  /** Position of a node on the board, in board units (layout offsets ignore the camera). */
  function boardPos(node) {
    let x = 0, y = 0;
    for (let n = node; n && n !== board; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
    return {x, y};
  }
  const narrow = () => view.clientWidth < 560;
  const tickPos = (i) => ({
    x: R.log.x + TICK.left + (i % TICK.cols) * TICK.size + TICK.size / 2,
    y: R.log.y + TICK.top + Math.floor(i / TICK.cols) * TICK.size + TICK.size / 2,
  });
  const beside = (rect, node, side, dy = 22) => ({x: side === 'r' ? rect.x + rect.w : rect.x, y: boardPos(node).y + dy, side});

  const ANCHOR = {
    map: () => ({x: FRAMES.map.w / 2, y: BOARD.h + 6, side: 'b'}),
    vault: () => ({x: R.vault.x + R.vault.w, y: R.vault.y + 120, side: 'r'}),
    key: () => ({x: R.vault.x + R.vault.w / 2, y: boardPos(keyBlock).y + keyBlock.offsetHeight + 4, side: 'b'}),
    tray: () => ({x: R.vault.x + R.vault.w / 2, y: boardPos(trayBlock).y + trayBlock.offsetHeight + 4, side: 'b'}),
    row: (name) => beside(R.bench, sheet.row(name), 'l', 26),
    benchTop: () => ({x: R.bench.x + R.bench.w, y: R.bench.y + 110, side: 'r'}),
    benchMid: () => ({x: R.bench.x + R.bench.w, y: R.bench.y + 250, side: 'r'}),
    ledger: () => beside(R.bench, ledgerFacts, 'l', 40),
    door: () => beside(R.bench, ledgerDoor, 'l', 14),
    draft: () => beside(R.bench, draftErrors, 'l', 14),
    out: () => ({x: R.bench.x + R.bench.w - TOKEN.w - 16, y: R.bench.y + SLOT_Y + TOKEN.h / 2, side: 'l'}),
    flight: () => ({x: BOUNDARY, y: R.bench.y + SLOT_Y + TOKEN.h + 8, side: 'b'}),
    intake: () => ({x: R.intake.x, y: R.intake.y + 210, side: 'l'}),
    log: () => ({x: R.log.x, y: R.log.y + 120, side: 'l'}),
    ack: () => beside(R.bench, sheet.row('ack'), 'r', 30),
    proj: () => ({x: R.proj.x + R.proj.w, y: R.proj.y + 190, side: 'r'}),
    compare: () => beside(R.proj, compare, 'r', 30),
    offer: () => ({x: R.offer.x, y: R.offer.y + 150, side: 'l'}),
    offerSeal: () => beside(R.offer, offerSeal, 'l', 16),
    offerRule: () => beside(R.offer, offerRule, 'l', 16),
    stage: (n) => beside(R.audit, stages[n - 1].li, 'l', 18),
    rule: () => ({x: R.audit.x + R.audit.w / 2, y: R.audit.y + R.audit.h - 8, side: 't'}),
    verdict: () => beside(R.audit, auditCompare, 'r', 24),
    receipt: () => beside(R.audit, stages[4].li, 'l', 20),
  };

  function setCamera(name) {
    const rect = FRAMES[name] || {x: R[name].x - 10, y: R[name].y - 34, w: R[name].w + 20, h: R[name].h + 44};
    const vw = view.clientWidth, vh = view.clientHeight;
    if (!vw || !vh) return false;
    const sc = Math.min(vw / rect.w, vh / rect.h, 1.3);
    // Stacked under the household view, a region sits at the top of its window, not floating mid-way.
    const top = narrow() ? 8 : Math.max(0, (vh - rect.h * sc) / 2);
    const next = {s: sc, tx: (vw - rect.w * sc) / 2 - rect.x * sc, ty: top - rect.y * sc};
    const moved = Math.abs(next.s - cam.s) > .001 || Math.abs(next.tx - cam.tx) > .5 || Math.abs(next.ty - cam.ty) > .5;
    cam = next;
    board.style.transform = `translate(${cam.tx.toFixed(1)}px, ${cam.ty.toFixed(1)}px) scale(${cam.s.toFixed(4)})`;
    board.dataset.lod = name === 'map' ? 'overview' : 'detail';
    // Regions the camera isn't on can't take focus, so tabbing never drags the stage sideways.
    for (const [key, node] of Object.entries(regions)) {
      const r = R[key];
      node.inert = !(r.x < rect.x + rect.w && r.x + r.w > rect.x && r.y < rect.y + rect.h && r.y + r.h > rect.y);
    }
    return moved;
  }

  function setCallout(st, moved) {
    const mine = ++calloutRun;
    const text = st.say || '';
    callout.classList.remove('is-on');
    if (!text) { note.textContent = ''; return; }
    const show = () => {
      if (mine !== calloutRun) return;
      note.textContent = text;
      chip.hidden = !st.truth;
      chip.dataset.truth = st.truth || '';
      chip.textContent = {checked: 'checked here', relay: 'relay says', code: 'published code'}[st.truth] || '';
      if (narrow()) {
        callout.classList.add('is-docked');
        callout.style.transform = '';
      } else {
        callout.classList.remove('is-docked');
        const a = typeof st.at === 'function' ? st.at(ANCHOR) : ANCHOR[st.at || 'map']();
        const sx = a.x * cam.s + cam.tx, sy = a.y * cam.s + cam.ty;
        const w = callout.offsetWidth, hgt = callout.offsetHeight, gap = 14;
        const vw = view.clientWidth, vh = view.clientHeight;
        let left = a.side === 'l' ? sx - w - gap : a.side === 'r' ? sx + gap : sx - w / 2;
        let top = a.side === 't' ? sy - hgt - gap : a.side === 'b' ? sy + gap : sy - hgt / 2;
        left = Math.min(Math.max(8, left), vw - w - 8);
        top = Math.min(Math.max(8, top), vh - hgt - 8);
        callout.dataset.side = a.side;
        callout.style.setProperty('--ax', Math.min(Math.max(16, sx - left), w - 16) + 'px');
        callout.style.setProperty('--ay', Math.min(Math.max(14, sy - top), hgt - 14) + 'px');
        callout.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
      }
      callout.classList.add('is-on');
    };
    // Let the camera arrive before the note appears beside the thing it points at.
    if (motionOK() && !narrow()) setTimeout(show, moved ? 560 : 140); else show();
  }

  // ---- Drawing -----------------------------------------------------------------------

  const outcome = (r) => r?.outcome === 'SETTLED' ? r.size + ' at ' + format(r.price_minor) : 'no deal';

  function drawVault(st, act) {
    const set = ceiling();
    ceilingValue.textContent = set || 'Not set yet';
    ceilingValue.classList.toggle('is-unset', !set);
    const facts = ['ECDSA P-256'];
    if (tape?.keyExtractable != null) facts.push('extractable: ' + tape.keyExtractable);
    if (tape?.signer) facts.push('signer id ' + clip(tape.signer, 8, 4));
    facts.push('in memory only; gone when this tab closes');
    keyFacts.replaceChildren(...facts.map((text) => h('li', {text})));
    const kept = (tape?.receipts || []).filter((r) => r.ack !== act?.ack || st.ack === 'kept');
    const key = kept.map((r) => r.ack.seq).join(',');
    if (tray.dataset.key !== key) {
      const fresh = tray.dataset.key != null && key.length > tray.dataset.key.length;
      tray.dataset.key = key;
      tray.replaceChildren(...kept.map((r, i) => {
        const token = createToken('relay');
        token.set({label: 'ack #' + r.ack.seq, hash: r.ack.record_hash});
        token.el.classList.add('is-still');
        if (fresh && i === kept.length - 1) token.el.classList.add('is-new');
        return token.el;
      }), ...(kept.length ? [] : [fine('None yet.')]));
    }
  }

  function drawLedger() {
    const L = ledger?.();
    if (!L) return;
    const recent = L.requests.slice(-5);
    ledgerList.replaceChildren(
      ...(L.requests.length > recent.length ? [h('li', {class: 'is-more', text: '+ ' + (L.requests.length - recent.length) + ' earlier'})] : []),
      ...recent.map((r) => h('li', {'data-state': r.state}, h('b', {text: r.method}), h('span', {text: clip(r.path, 30, 12)}),
        h('em', {text: r.state === 'pending' ? 'in flight' : r.bytes ? r.bytes + ' bytes' : 'no body'}))));
    ledgerFacts.replaceChildren(...rowsOf([
      ['Logged by this page', L.requests.length + (L.pending ? ' (' + L.pending + ' in flight)' : '')],
      ['Seen by the browser', L.seen + ' in its own resource timing', L.bypass ? 'bad' : 'checked'],
      ['Blocked by the policy', String(L.blocked)],
      ['Values equal to your ceiling', L.hits === 0 ? 'none' : L.isPublic ? L.hits + ', a tier price you chose to publish' : String(L.hits),
        L.hits === 0 ? 'checked' : L.isPublic ? null : 'bad'],
    ]));
    ledgerDoor.textContent = L.door || 'no connect-src policy found';
  }

  function drawDraft() {
    const d = draft?.();
    draftList.replaceChildren(...(d?.rows || []).map(([key, value, bad]) =>
      h('div', {class: 'rs-field' + (bad ? ' is-bad' : '')}, h('dt', {text: key}), h('dd', {text: value}))));
    draftErrors.textContent = d ? (d.errors.length ? d.errors.join(' · ') : 'accepted') : 'No published pledge to try this on yet.';
  }

  function drawSettlement() {
    const S = tape?.settlement;
    if (!S) return settleRows.replaceChildren();
    const r = S.record;
    const settled = r.outcome === 'SETTLED';
    settleRows.replaceChildren(...rowsOf([
      ['Outcome', settled ? 'SETTLED' : 'NO DEAL', 'relay'],
      settled ? ['Group', r.size + ' households', 'relay'] : null,
      settled ? ['Price', format(r.price_minor) + ' each', 'relay'] : null,
      ['Included', r.included.length + ' keys · yours ' + (S.included ? 'is' : 'is not') + ' among them', 'relay'],
      ['Inputs hash', clip(r.inputs_hash || '—', 12, 4), 'relay', 'is-mono'],
      r.deadline ? ['Closed by', r.deadline === 'demo_close' ? 'a demo close, not a real expiry' : r.deadline, 'relay'] : null,
      ['Signature', 'the relay’s key ' + clip(r.signer, 6, 4) + (S.sigOk ? ' · verifies' : ' · does not verify'), S.sigOk ? 'checked' : 'bad'],
    ]));
  }

  function drawBench(st, act) {
    const mode = panes[st.bench] ? st.bench : 'record';
    for (const [key, node] of Object.entries(panes)) node.hidden = key !== mode;
    if (sheetAct !== act) {
      sheetAct = act;
      sheet.fill(act, format);
      record.set({label: act?.kind || 'record', hash: act?.hash});
      gateList.replaceChildren(...gatesFor(act?.kind).map(([name, hint], i) => {
        const li = h('li', null, h('i', {class: 'xr-gate-mark', 'aria-hidden': 'true'}), h('span', null, name, hint ? h('small', {text: hint}) : null));
        li.style.setProperty('--i', i);
        return li;
      }));
    }
    benchKind.textContent = mode === 'ledger' ? 'network ledger' : mode === 'draft' ? 'a draft, never sent'
      : mode === 'settlement' ? 'accord.settlement' : st.fields === 'was' && tape?.previous ? 'accord.' + tape.previous.kind
        : act ? 'accord.' + act.kind : 'empty';
    if (mode === 'ledger') drawLedger();
    if (mode === 'draft') drawDraft();
    if (mode === 'settlement') drawSettlement();
    sheet.fields(st.fields || 'none', act, tape?.previous || null, motionOK());
    sheet.sortedTag.classList.toggle('is-on', st.fields === 'sorted');
    sheet.row('fields').classList.toggle('is-on', Boolean(st.fields) && st.fields !== 'none');
    sheet.row('bytes').classList.toggle('is-on', Boolean(st.bytes));
    sheet.row('seal').classList.toggle('is-on', Boolean(st.seal));
    sheet.row('hash').classList.toggle('is-on', Boolean(st.hash));
    const matched = st.ack === 'match' || st.ack === 'kept';
    sheet.ack(matched ? act?.ack : null);
    sheet.row('ack').classList.toggle('is-on', matched);
    sheet.row('ack').classList.toggle('is-ok', matched);
    sheet.row('hash').classList.toggle('is-ok', matched);
    sheet.eq.classList.toggle('is-on', matched);
    if (st.fx === 'sealing' && act && mode === 'record') {
      const a = boardPos(keyWrap), b = boardPos(sheet.row('seal').querySelector('.rs-seal'));
      const x1 = a.x + 44, y1 = a.y + 12, x2 = b.x, y2 = b.y + 12;
      sealPath.setAttribute('d', `M${x1} ${y1}C${x1 + 90} ${y1} ${x2 - 110} ${y2} ${x2} ${y2}`);
    }
  }

  function drawIntake(st) {
    const boxed = st.intake === 'box';
    gatePane.hidden = boxed;
    boxPane.hidden = !boxed;
    intakeTitle.textContent = boxed ? 'Settlement' : 'Intake';
    box.dataset.box = st.box || 'idle';
  }

  function drawLog(st, act) {
    const audited = Boolean(st.auditLog && tape?.audit);
    let list;
    if (audited) list = tape.audit.ticks;
    else {
      list = [...(tape?.log || [])];
      const have = new Set(list.map((t) => t.seq));
      for (const r of tape?.receipts || []) if (!have.has(r.ack.seq)) list.push({seq: r.ack.seq, type: 'accord.' + r.kind, mine: true, ok: true});
    }
    const mine = act?.ack?.seq;
    const shown = list.filter((t) => audited || !(t.seq === mine && !st.docked)).sort((a, b) => a.seq - b.seq);
    const checked = st.sigs !== false;
    const hot = new Set(st.fx === 'receipt' ? (tape?.audit?.receipt?.held || []).map((r) => r.seq) : []);
    const key = shown.map((t) => t.seq + (t.gone ? 'x' : '') + (checked && t.ok ? 'k' : '') + (hot.has(t.seq) ? 'h' : '')).join(',');
    if (key !== tickKey) {
      const grew = tickKey !== '' && shown.length > tickKey.split(',').length;
      tickKey = key;
      tickBox.replaceChildren(...shown.map((t, i) => {
        const tick = h('i', {
          class: 'xr-tick' + (grew && t.seq === mine ? ' is-new' : '') + (hot.has(t.seq) ? ' is-hot' : ''),
          'data-type': t.type.replace('accord.', ''), 'data-mine': t.mine ? '1' : null,
          'data-ok': checked && t.ok ? '1' : null, 'data-gone': t.gone ? '1' : null, text: t.seq,
        });
        tick.style.setProperty('--i', i);
        return tick;
      }));
    }
    const present = shown.filter((t) => !t.gone).length;
    logCount.textContent = shown.length ? present + ' records' : 'loading';
    relayKey.textContent = tape?.relaySigner
      ? 'Relay key ' + clip(tape.relaySigner, 6, 4) + ', first seen when this street was created. Not pinned.' : '';
    const at = shown.findIndex((t) => t.seq === mine);
    return tickPos(at >= 0 ? at : shown.length);
  }

  function drawTokens(st, act, dock) {
    const y = R.bench.y + SLOT_Y;
    const outSlot = {x: R.bench.x + R.bench.w - TOKEN.w - 12, y};
    const inSlot = {x: R.intake.x + 12, y: R.intake.y + SLOT_Y};
    const move = (token, p) => {
      token.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) scale(${p.k ?? 1})`;
      token.el.style.opacity = p.o;
    };
    const tick = {x: dock.x - TOKEN.w / 2, y: dock.y - TOKEN.h / 2, o: 0, k: .25};
    move(record, {
      ready: {...outSlot, o: 1}, flight: {x: BOUNDARY - TOKEN.w / 2, y, o: 1}, intake: {...inSlot, o: 1}, log: tick,
    }[st.token] || {...outSlot, o: 0});
    record.el.classList.toggle('is-flight', st.token === 'flight');
    record.el.classList.toggle('is-failed', Boolean(act?.failed) && st.token === 'ready');

    ackToken.set({label: act?.ack ? 'ack #' + act.ack.seq : 'ack', hash: act?.ack?.record_hash});
    const slot = boardPos(sheet.row('ack'));
    move(ackToken, st.ack === 'back' ? {x: slot.x + 2, y: slot.y + 26, o: 1}
      : st.ack === 'match' || st.ack === 'kept' ? {x: slot.x + 2, y: slot.y + 26, o: 0} : tick);

    // The settlement: out of the relay's closed box, across the boundary, onto the workbench.
    settleToken.set({label: 'settlement', hash: tape?.settlement?.record.inputs_hash});
    move(settleToken, st.result === 'out' ? {...inSlot, o: 1} : st.result === 'home' ? {...outSlot, o: 1}
      : {x: R.intake.x + R.intake.w / 2 - TOKEN.w / 2, y: R.intake.y + 170, o: 0, k: .4});
  }

  function drawOffer(st) {
    const o = tape?.offer;
    if (!o) return offerRows.replaceChildren(...rowsOf([['Offer', 'loading']]));
    const tiers = [...o.tiers].sort((a, b) => a.min_group - b.min_group);
    const expires = new Date(o.expires_at).toLocaleString('en-GB', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC'}) + ' UTC';
    offerRows.replaceChildren(...rowsOf([
      ['From', o.supplier.name],
      ['For', o.package.description],
      ...tiers.map((t) => ['At ' + t.min_group + '+ homes', format(t.price_minor) + ' each', null, 'is-tier']),
      ['Smallest group', String(o.min_group)],
      ['Open until', expires],
      ['Signer', clip(o.signer, 8, 4), null, 'is-mono'],
    ]));
    offerSeal.lastChild.textContent = 'Signature verifies, and the signer is the key this page has pinned for ' + o.supplier.name + '.';
    offerRule.lastChild.textContent = 'Price never rises as the group grows: ' + tiers.map((t) => format(t.price_minor) + ' at ' + t.min_group + '+').join(', ') + '.';
    offerSeal.classList.toggle('is-on', (st.offer ?? 2) >= 1);
    offerRule.classList.toggle('is-on', (st.offer ?? 2) >= 2);
  }

  function drawProj(st, act) {
    const effect = act?.effect;
    const street = tape?.street;
    const report = tape?.audit;
    const audited = st.proj === 'audit';
    scan.el.hidden = audited;
    fullWrap.hidden = !audited;
    fullWrap.classList.toggle('is-waiting', audited && (st.audit || 0) < 4);
    const key = [st.proj, act?.hash || '', Boolean(effect), street?.id || 0, audited ? report?.id + ':' + ((st.audit || 0) >= 4) : ''].join('|');
    if (key !== projKey) {
      projKey = key;
      if (effect && (st.proj === 'without' || st.proj === 'with')) scan.update(effect[st.proj]);
      if (street && st.proj === 'street') scan.update(street.model);
      if (audited && report && (st.audit || 0) >= 4) fullScan?.update(report.model);
    }
    projNote.textContent = audited ? 'The settlement rule, run in this page over the approvals in the log.'
      : 'The settlement rule, run in this page over the published terms.';
    const rows = [];
    const agree = (ok) => [ok ? '=' : '≠', ok ? 'they agree' : 'they differ', ok ? 'checked' : 'bad'];
    if (effect && st.proj === 'without') rows.push(['Before yours', outcome(effect.before), 'checked']);
    if (effect && st.proj === 'with') {
      rows.push(['Computed here', outcome(effect.after), 'checked']);
      if (effect.relay) rows.push(['Relay’s summary', outcome(effect.relay), 'relay'], agree(effect.agrees));
    }
    if (street && st.proj === 'street') {
      rows.push(['Computed here', outcome(street.computed), 'checked'], ['Relay’s summary', outcome(street.relay), 'relay'], agree(street.agrees));
    }
    compare.replaceChildren(...rowsOf(rows));
    introList.hidden = !st.intro;
    [...introList.children].forEach((li, i) => li.classList.toggle('is-on', st.intro === i + 1 || st.intro === 9));
  }

  /** The rule's code with the values of the step the plot is showing. */
  function drawRule() {
    const report = tape?.audit;
    const step = ruleStep;
    rule.n.value.textContent = report ? 'N = ' + report.counted : '';
    rule.s.el.firstChild.textContent = 'for s = N down to ' + (tape?.offer?.min_group ?? 'the minimum');
    rule.s.value.textContent = step ? 's = ' + step.size : '';
    rule.p.value.textContent = step ? 'p = ' + format(step.price_minor) : '';
    rule.q.value.textContent = step ? '|Q| = ' + step.qualifying.length : '';
    rule.ok.value.textContent = step ? step.qualifying.length + (step.settles ? ' ≥ ' : ' < ') + step.size + (step.settles ? ' · settles' : ' · try smaller') : '';
    rule.ok.el.dataset.ok = step ? (step.settles ? '1' : '0') : '';
    const none = Boolean(report) && ruleEnd && report.computed.outcome !== 'SETTLED';
    rule.none.value.textContent = none ? 'no size held' : '';
    rule.none.el.dataset.ok = none ? '0' : '';
  }

  /** What check 5 found: every record this browser holds an acknowledgement for, against the log. */
  function receiptLine(c) {
    const seqs = c.held.map((r) => '#' + r.seq).join(' and ');
    const many = c.held.length > 1;
    if (c.status === 'none') return 'This browser sent nothing, so it holds no acknowledgement.';
    if (c.status === 'missing') return 'You hold ack #' + c.seq + ' for your ' + c.kind + ', signed by the relay. This log has no #' + c.seq + '.';
    const found = 'Your ' + (many ? 'acks ' : 'ack ') + seqs + ' → the same ' + (many ? 'entries' : 'entry') + ' in the log, same ' + (many ? 'hashes' : 'hash');
    if (c.status === 'pledge') return found + '. A pledge doesn’t count at settlement, so you’re outside this group by choice.';
    return found + (c.included ? ' · your key is in the settled group' : ' · your terms weren’t met, so you’re outside the group');
  }

  function drawAudit(st) {
    const report = tape?.audit || null;
    const at = st.audit || 0;
    banner.hidden = !report?.hypothetical;
    banner.textContent = report?.hypothetical ? 'Hypothetical · a local copy · ' + report.hypothetical.note : '';
    const failed = (n) => Boolean(report?.problems.some((p) => p.stage === n));
    const details = report ? [
      report.records + ' records, ' + report.settlements + ' settlement' + (report.settlements === 1 ? '' : 's') +
        (report.gone ? ' · ' + report.gone + ' taken out of this copy' : '') + (report.contains ? '' : ' · this offer or receipt is not in it'),
      report.sigOk + ' of ' + report.records + ' signatures verify',
      report.ackBad ? report.ackBad + ' of ' + report.approvals + ' approvals don’t match their acknowledgement'
        : report.approvals + ' approvals match the relay’s acknowledgements',
      'The same function the relay runs, over ' + report.counted + ' approvals.',
      receiptLine(report.receipt),
    ] : Array(5).fill('Nothing to check yet.');
    stages.forEach(({li, detail}, i) => {
      const n = i + 1;
      // The rule's verdict waits for the comparison that follows it.
      const done = n === 4 ? at >= 5 : at >= n;
      li.classList.toggle('is-on', at >= n);
      li.dataset.ok = report && done ? (failed(n) ? '0' : '1') : '';
      detail.textContent = details[i];
    });
    ruleBox.hidden = at < 4;
    const rows = [];
    if (report && at >= 5) {
      const same = report.sameResult && report.sameInputs;
      rows.push(['Computed here', outcome(report.computed), 'checked']);
      if (report.claim) {
        rows.push([report.claimSigned ? 'Relay signed' : 'A relay could publish', outcome(report.claim), 'relay'],
          ['Inputs hash', clip(report.computed.inputs_hash || '—', 8, 0) + (report.sameInputs ? ' = ' : ' ≠ ') + clip(report.claim.inputs_hash || '—', 8, 0),
            report.sameInputs ? 'checked' : 'bad', 'is-mono'],
          [same ? '=' : '≠', same ? 'same result from the same inputs' : 'they differ', same ? 'checked' : 'bad']);
      }
    }
    auditCompare.replaceChildren(...rowsOf(rows));
    drawRule();
  }

  function apply(st) {
    current = st;
    const act = tape?.act || null;
    drawVault(st, act);
    drawBench(st, act);
    drawIntake(st);
    const dock = drawLog(st, act);
    drawTokens(st, act, dock);
    drawOffer(st);
    drawProj(st, act);
    drawAudit(st);
    board.dataset.token = st.token || 'none';
    board.dataset.gates = st.gates ? (act?.duplicate ? 'dup' : 'pass') : 'off';
    board.dataset.ack = st.ack || 'none';
    board.dataset.result = st.result || 'none';
    board.dataset.fx = st.fx || '';
    const focus = st.focus || Object.keys(regions);
    for (const [key, node] of Object.entries(regions)) node.classList.toggle('is-dim', !focus.includes(key));
    const frame = narrow() ? (st.m || focus[0] || 'bench') : (st.frame || 'map');
    const moved = setCamera(frame) && shownFrame !== null;
    shownFrame = frame;
    setCallout(st, moved);
  }

  /** Frame the current beat again for the size the stage has now. */
  function refit() {
    if (!current || !shownFrame) return;
    // A stage that crosses the narrow threshold frames one region instead of a pair, and back.
    const focus = current.focus || Object.keys(regions);
    shownFrame = narrow() ? (current.m || focus[0] || 'bench') : (current.frame || 'map');
    setCamera(shownFrame);
    setCallout(current, false);
  }
  new ResizeObserver(refit).observe(view);
  // Some embedders deliver window resizes without a resize observation; listen for both.
  addEventListener('resize', refit);

  return {
    el,
    setTape(next, fmt) { tape = next; format = fmt; },
    apply,
    /** Redraw the vault, ledger and log in place, after the ceiling input or the log changes. */
    refresh() {
      if (!current) return;
      const act = tape?.act || null;
      drawVault(current, act);
      if (current.bench === 'ledger') drawLedger();
      if (current.bench === 'draft') drawDraft();
      drawLog(current, act);
    },
    refit,
    /** Where the reader is in the sequence: sets the count and what the arrow in the note does. */
    progress({index, count, limit}) {
      const last = index >= count - 1;
      const waiting = !last && index >= limit;
      counter.textContent = count > 1 ? (index + 1) + ' of ' + count : '';
      go.disabled = waiting;
      go.classList.toggle('is-waiting', waiting);
      goLabel.textContent = waiting ? 'Waiting for the relay' : last ? 'Back to the website' : 'Continue';
      view.classList.toggle('can-continue', !waiting);
    },
    /** Follow the settlement search as the plot steps through it. */
    setRule(phase, step) {
      ruleStep = phase === 'intro' ? null : step || null;
      ruleEnd = phase === 'verdict';
      drawRule();
    },
  };
}
