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
import {data, locale, t} from '../l10n.js';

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
/** How far, in board units, a region must reach into the frame to count as on camera. */
const IN_FRAME = 40;
/** Room left under a region for the note docked along the bottom on a narrow screen, in pixels. */
const DOCK_H = 140;

const gatesFor = (kind) => [
  [t('Seen these exact bytes before?'), t('if so, return the same ack')],
  [t('Room left in the log'), ''],
  [t('Closed schema'), t('a record with an extra field stops here')],
  [t('Signature verifies'), ''],
  [t('Right street'), t('coalition id matches')],
  kind === 'approval' ? [t('Approval rules'), t('offer known, still open, on time, same expiry')] : [t('Pledge rules'), t('right package, whole numbers')],
  [t('Append to the log, sign the ack'), ''],
];
/** What a record's kind is called on the token that carries it. */
const KIND = {pledge: t('pledge'), approval: t('approval')};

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
  /** A translated sentence as nodes, with the words between <1> and </1> in bold, wherever the language puts them. */
  const lead = (text) => {
    const [before, bold, after] = text.split(/<\/?1>/);
    return after == null ? [text] : [before, h('b', {text: bold}), after].filter(Boolean);
  };
  /** Rows of term / value, each marked with how far the value can be trusted. */
  const rowsOf = (list) => list.filter(Boolean).map(([term, value, level, cls]) =>
    h('div', {'data-truth': level || null, class: cls || null}, h('dt', {text: term}), h('dd', null, value)));

  // Vault
  const ceilingValue = h('strong', {class: 'xr-ceiling'});
  const keyWrap = h('span', {class: 'xr-keywrap'}, s('svg', {class: 'xr-key', viewBox: '0 0 48 24', width: 48, height: 24, 'aria-hidden': 'true'},
    s('circle', {cx: 10, cy: 12, r: 7}), s('path', {d: 'M17 12h27M36 12v7M42 12v5'})));
  const keyFacts = h('ul', {class: 'xr-facts'});
  const keyBlock = h('div', {class: 'xr-block xr-keyblock'}, h('p', {class: 'xr-k', text: t('Signing key')}), keyWrap, keyFacts);
  const tray = h('div', {class: 'xr-tray'});
  const trayBlock = h('div', {class: 'xr-block'}, h('p', {class: 'xr-k', text: t('Receipts kept')}), tray);
  const vault = region('vault', heading(t('Vault')), truth('private', t('never leaves this browser')), t('Vault'),
    h('div', {class: 'xr-block'}, h('p', {class: 'xr-k', text: t('Your budget')}), ceilingValue,
      fine(t('Checked in this page against the tier you pick. No record has a field for it.'))), keyBlock, trayBlock);

  // Workbench: the record being built, or the ledger, a draft, or a settlement that came back
  const benchKind = h('span', {class: 'xr-kind'});
  const sheet = createRecordSheet();
  const ledgerList = h('ol', {class: 'xr-requests'});
  const ledgerFacts = h('dl', {class: 'xr-rows'});
  const ledgerDoor = h('code', {class: 'xr-door'});
  const ledgerEl = h('div', {class: 'xr-pane'}, h('p', {class: 'xr-k', text: t('Every request this page has made')}), ledgerList, ledgerFacts,
    h('p', {class: 'xr-k', text: t('The only place this page may send to')}), ledgerDoor);
  const draftList = h('dl', {class: 'rs-fields'});
  const draftErrors = h('p', {class: 'xr-refused'});
  const draftEl = h('div', {class: 'xr-pane'}, h('p', {class: 'xr-k', text: t('A neighbour’s valid pledge, plus one field')}), draftList,
    h('p', {class: 'xr-k', text: t('What the schema check says')}), draftErrors,
    fine(t('Run here with the same check the relay runs first. This draft is never signed or sent.')));
  const settleRows = h('dl', {class: 'xr-rows'});
  const settleEl = h('div', {class: 'xr-pane'}, h('p', {class: 'xr-k', text: t('What the relay published')}), settleRows);
  const bench = region('bench', heading(t('Workbench')), benchKind, t('Workbench'),
    h('span', {class: 'xr-slot xr-slot-out', 'aria-hidden': 'true'}), sheet.el, ledgerEl, draftEl, settleEl);
  const panes = {record: sheet.el, ledger: ledgerEl, draft: draftEl, settlement: settleEl};

  // Relay intake (published code, drawn as a blueprint), or the closed box of settlement
  const intakeTitle = heading(t('Intake'));
  const gateList = h('ol', {class: 'xr-gates'});
  const source = h('a', {class: 'xr-source', href: sourceUrl, target: '_blank', rel: 'noopener', text: 'coalition.js › submit'});
  const gatePane = h('div', {class: 'xr-pane'},
    h('p', {class: 'xr-fine'}, t('The order the relay’s code checks a record in. Your browser can’t watch it; the signed ack is the evidence.') + ' ', source), gateList);
  const box = h('div', {class: 'xr-box', 'data-box': 'idle'}, h('i', {class: 'xr-box-lid'}),
    h('b', {text: t('The settlement rule runs here')}), h('span', {text: t('inside the relay')}));
  const boxPane = h('div', {class: 'xr-pane'}, box,
    h('p', {class: 'xr-fine'}, t('Approvals go in, one signed result comes out. Nothing in between is visible from your browser.') + ' ',
      h('a', {class: 'xr-source', href: sourceUrl, target: '_blank', rel: 'noopener', text: 'coalition.js › settleOffer'})));
  const intake = region('intake', intakeTitle, truth('code', t('published code')), t('Intake'),
    h('span', {class: 'xr-slot xr-slot-in', 'aria-hidden': 'true'}), gatePane, boxPane);

  // Public log
  const logCount = h('span', {class: 'xr-kind'});
  const relayKey = h('p', {class: 'xr-fine'});
  const tickBox = h('div', {class: 'xr-ticks'});
  const log = region('log', heading(t('Public log')), logCount, t('Public log'), relayKey, tickBox,
    h('ul', {class: 'xr-legend'},
      // Each entry is a log number; the key shows how each kind of entry is set.
      h('li', null, h('i', {class: 'xr-tick', 'data-type': 'offer', text: '1'}), t('offer')),
      h('li', null, h('i', {class: 'xr-tick', 'data-type': 'pledge', text: '2'}), t('pledge')),
      h('li', null, h('i', {class: 'xr-tick', 'data-type': 'approval', text: '3'}), t('approval')),
      h('li', {class: 'xr-legend-mine', hidden: true}, h('i', {class: 'xr-tick', 'data-type': 'pledge', 'data-ok': '1', 'data-mine': '1', text: '40'}), t('yours'))));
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
    stageRow(1, t('Download the log')), stageRow(2, t('Check every signature')), stageRow(3, t('Match the acknowledgements')),
    stageRow(4, t('Run the settlement rule')), stageRow(5, t('Find your own records')),
  ];
  const ruleLine = (code) => { const value = h('em'); return {el: h('div', null, h('code', {text: code}), value), value}; };
  const rule = {
    n: ruleLine(t('Approvals that count')),
    s: ruleLine(t('Try a group of')),
    p: ruleLine('  ' + t('Price for that size')),
    q: ruleLine('  ' + t('Who accepts that price and size')),
    ok: ruleLine('  ' + t('Enough of them?')),
    none: ruleLine(t('If no size works: no deal')),
  };
  const ruleBox = h('div', {class: 'xr-rule'}, ...Object.values(rule).map((line) => line.el));
  const auditCompare = h('dl', {class: 'xr-compare'});
  stages[3].li.lastElementChild.append(ruleBox, auditCompare);
  const audit = region('audit', heading(t('Verify')), truth('checked', t('recomputed here')), t('Verify'),
    banner, h('ol', {class: 'xr-stages'}, ...stages.map((st) => st.li)));

  // Projection and the settlement search
  const projNote = h('p', {class: 'xr-fine'});
  const introList = h('ol', {class: 'xr-read'},
    h('li', null, lead(t('<1>Each dot</1> is a household, placed at the terms it signed: the smallest group it accepts and the highest price.'))),
    h('li', null, lead(t('<1>The stair line</1> is the supplier’s price for each group size.'))),
    h('li', null, lead(t('<1>The shaded corner</1> holds every household that accepts that price and that size. Enough dots inside, and the group settles.'))));
  const compare = h('dl', {class: 'xr-compare'});
  const fullWrap = h('div', {class: 'xr-fullscan'}, fullScan?.el);
  const proj = region('proj', heading(t('The rule, plotted')), truth('checked', t('computed here')), t('The rule'),
    projNote, scan.el, fullWrap, compare, introList);

  // The supplier's signed offer
  const offerRows = h('dl', {class: 'xr-rows'});
  const offerSeal = h('div', {class: 'xr-check'}, h('i', {class: 'rs-seal'}), h('span'));
  const offerRule = h('div', {class: 'xr-check'}, h('i', {class: 'xr-okmark', text: '✓'}), h('span'));
  const offer = region('offer', heading(t('Signed offer')), h('span', {class: 'xr-kind', text: 'accord.offer'}), t('Offer'),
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
    h('p', {class: 'xr-col xr-col-home', text: t('Your browser')}),
    h('p', {class: 'xr-col xr-col-relay', text: t('Public relay')}),
    h('p', {class: 'xr-col xr-col-check', text: t('Recomputed in your browser')}),
    h('p', {class: 'xr-col xr-col-offer', text: t('Supplier')}),
    h('span', {class: 'xr-boundary-label', text: t('browser boundary')}),
    vault, bench, intake, log, audit, proj, offer, over, record.el, ackToken.el, settleToken.el), {x: 0, y: 0, w: BOARD.w, h: BOARD.h});
  // The note for each beat: what happened, how far it can be trusted, and the way on.
  const note = h('p');
  const chip = h('span', {class: 'xr-truth', hidden: true});
  const counter = h('span', {class: 'xr-callout-count'});
  const goLabel = h('span', {text: t('Continue')});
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

  const frameRect = (name) => FRAMES[name] || {x: R[name].x - 10, y: R[name].y - 34, w: R[name].w + 20, h: R[name].h + 44};
  function setCamera(name) {
    const rect = frameRect(name);
    const vw = view.clientWidth, vh = view.clientHeight;
    if (!vw || !vh) return false;
    // A single region may be drawn larger than a multi-region frame, so it fills the stage.
    const sc = Math.min(vw / rect.w, vh / rect.h, FRAMES[name] ? 1.3 : 1.7);
    // Stacked under the household view, a region sits at the top of its window, not floating mid-way.
    // The note docks along the bottom there, so centre the region in the space above it.
    // A single region framed on its own starts at the top; a multi-region frame is centred.
    const top = narrow() ? Math.max(8, (vh - DOCK_H - rect.h * sc) / 3) : Math.max(0, (vh - rect.h * sc) / 2);
    const next = {s: sc, tx: (vw - rect.w * sc) / 2 - rect.x * sc, ty: top - rect.y * sc};
    const moved = Math.abs(next.s - cam.s) > .001 || Math.abs(next.tx - cam.tx) > .5 || Math.abs(next.ty - cam.ty) > .5;
    cam = {...next, frame: name};
    board.style.transform = `translate(${cam.tx.toFixed(1)}px, ${cam.ty.toFixed(1)}px) scale(${cam.s.toFixed(4)})`;
    board.dataset.lod = name === 'map' ? 'overview' : 'detail';
    // The boundary's label only reads whole when the frame has room either side of the line.
    board.classList.toggle('boundary-off', !(rect.x + 30 < BOUNDARY && rect.x + rect.w - 30 > BOUNDARY));
    // Regions the camera isn't on can't take focus, so tabbing never drags the stage sideways,
    // and they fade out, so a neighbour cut off at the frame's edge never reads as broken.
    for (const [key, node] of Object.entries(regions)) {
      const r = R[key];
      const overlap = Math.min(r.x + r.w, rect.x + rect.w) - Math.max(r.x, rect.x) > IN_FRAME
        && Math.min(r.y + r.h, rect.y + rect.h) - Math.max(r.y, rect.y) > IN_FRAME;
      node.inert = !overlap;
      node.classList.toggle('is-off', !overlap);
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
      chip.textContent = {checked: t('checked here'), relay: t('relay says'), code: t('published code')}[st.truth] || '';
      if (narrow()) {
        // Under the region the camera is on, so the note sits with what it describes instead
        // of across a gap at the bottom of the window.
        callout.classList.add('is-docked');
        const rect = cam.frame && frameRect(cam.frame);
        const below = rect ? (rect.y + rect.h) * cam.s + cam.ty + 10 : Infinity;
        const room = view.clientHeight - callout.offsetHeight - 8;
        callout.style.transform = below < room ? `translateY(${(below - room).toFixed(1)}px)` : '';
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

  const outcome = (r) => r?.outcome === 'SETTLED' ? t('{size} at {price}', {size: r.size, price: format(r.price_minor)}) : t('no deal');

  function drawVault(st, act) {
    const set = ceiling();
    ceilingValue.textContent = set || t('Not set yet');
    ceilingValue.classList.toggle('is-unset', !set);
    const facts = [];
    if (tape?.signer) facts.push(t('signer id {id}', {id: clip(tape.signer, 8, 4)}));
    if (tape?.keyExtractable === false) facts.push(t('can’t be copied out of this browser'));
    facts.push(t('in memory only; gone when this tab closes'));
    keyFacts.replaceChildren(...facts.map((text) => h('li', {text})));
    const kept = (tape?.receipts || []).filter((r) => r.ack !== act?.ack || st.ack === 'kept');
    const key = kept.map((r) => r.ack.seq).join(',');
    if (tray.dataset.key !== key) {
      const fresh = tray.dataset.key != null && key.length > tray.dataset.key.length;
      tray.dataset.key = key;
      tray.replaceChildren(...kept.map((r, i) => {
        const token = createToken('relay');
        token.set({label: t('ack #{seq}', {seq: r.ack.seq}), hash: r.ack.record_hash});
        token.el.classList.add('is-still');
        if (fresh && i === kept.length - 1) token.el.classList.add('is-new');
        return token.el;
      }), ...(kept.length ? [] : [fine(t('None yet.'))]));
    }
  }

  function drawLedger() {
    const L = ledger?.();
    if (!L) return;
    const recent = L.requests.slice(-5);
    ledgerList.replaceChildren(
      ...(L.requests.length > recent.length ? [h('li', {class: 'is-more', text: t('+ {n} earlier', {n: L.requests.length - recent.length})})] : []),
      ...recent.map((r) => h('li', {'data-state': r.state}, h('b', {text: r.method}), h('span', {text: clip(r.path, 30, 12)}),
        h('em', {text: r.state === 'pending' ? t('in flight') : r.bytes ? t('{n} bytes', {n: r.bytes}) : t('no body')}))));
    ledgerFacts.replaceChildren(...rowsOf([
      [t('Logged by this page'), L.pending ? t('{count} ({pending} in flight)', {count: L.requests.length, pending: L.pending}) : String(L.requests.length)],
      [t('Seen by the browser'), t('{count} in its own resource timing', {count: L.seen}), L.bypass ? 'bad' : 'checked'],
      [t('Blocked by the policy'), String(L.blocked)],
      [t('Values equal to your ceiling'), L.hits === 0 ? t('none') : L.isPublic ? t('{count}, a tier price you chose to publish', {count: L.hits}) : String(L.hits),
        L.hits === 0 ? 'checked' : L.isPublic ? null : 'bad'],
    ]));
    ledgerDoor.textContent = L.door || t('no connect-src policy found');
  }

  function drawDraft() {
    const d = draft?.();
    draftList.replaceChildren(...(d?.rows || []).map(([key, value, bad]) =>
      h('div', {class: 'rs-field' + (bad ? ' is-bad' : '')}, h('dt', {text: key}), h('dd', {text: value}))));
    draftErrors.textContent = d ? (d.errors.length ? d.errors.join(' · ') : t('accepted')) : t('No published pledge to try this on yet.');
  }

  function drawSettlement() {
    const S = tape?.settlement;
    if (!S) return settleRows.replaceChildren();
    const r = S.record;
    const settled = r.outcome === 'SETTLED';
    settleRows.replaceChildren(...rowsOf([
      [t('Outcome'), settled ? t('SETTLED') : t('NO DEAL'), 'relay'],
      settled ? [t('Group'), t('{n} households', {n: r.size}), 'relay'] : null,
      settled ? [t('Price'), t('{price} each', {price: format(r.price_minor)}), 'relay'] : null,
      [t('Included'), S.included ? t('{n} keys · yours is among them', {n: r.included.length})
        : t('{n} keys · yours is not among them', {n: r.included.length}), 'relay'],
      [t('Inputs hash'), clip(r.inputs_hash || '—', 12, 4), 'relay', 'is-mono'],
      r.deadline ? [t('Closed by'), r.deadline === 'demo_close' ? t('a demo close, not a real expiry') : r.deadline, 'relay'] : null,
      [t('Signature'), S.sigOk ? t('the relay’s key {key} · verifies', {key: clip(r.signer, 6, 4)})
        : t('the relay’s key {key} · does not verify', {key: clip(r.signer, 6, 4)}), S.sigOk ? 'checked' : 'bad'],
    ]));
  }

  function drawBench(st, act) {
    const mode = panes[st.bench] ? st.bench : 'record';
    for (const [key, node] of Object.entries(panes)) node.hidden = key !== mode;
    if (sheetAct !== act) {
      sheetAct = act;
      sheet.fill(act, format);
      record.set({label: KIND[act?.kind] || act?.kind || t('record'), hash: act?.hash});
      gateList.replaceChildren(...gatesFor(act?.kind).map(([name, hint], i) => {
        const li = h('li', null, h('i', {class: 'xr-gate-mark', 'aria-hidden': 'true'}), h('span', null, name, hint ? h('small', {text: hint}) : null));
        li.style.setProperty('--i', i);
        return li;
      }));
    }
    benchKind.textContent = mode === 'ledger' ? t('network ledger') : mode === 'draft' ? t('a draft, never sent')
      : mode === 'settlement' ? 'accord.settlement' : st.fields === 'was' && tape?.previous ? 'accord.' + tape.previous.kind
        : act ? 'accord.' + act.kind : t('empty');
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
    intakeTitle.textContent = boxed ? t('Settlement') : t('Intake');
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
    logCount.textContent = shown.length ? t('{n} records', {n: present}) : t('loading');
    relayKey.textContent = tape?.relaySigner
      ? t('Every offer, pledge and approval is a signed entry here, kept in order by the relay, a shared server.') : '';
    const mineKey = log.querySelector('.xr-legend-mine');
    if (mineKey) mineKey.hidden = !shown.some((t) => t.seq === mine);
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

    ackToken.set({label: act?.ack ? t('ack #{seq}', {seq: act.ack.seq}) : t('ack'), hash: act?.ack?.record_hash});
    const slot = boardPos(sheet.row('ack'));
    move(ackToken, st.ack === 'back' ? {x: slot.x + 2, y: slot.y + 26, o: 1}
      : st.ack === 'match' || st.ack === 'kept' ? {x: slot.x + 2, y: slot.y + 26, o: 0} : tick);

    // The settlement: out of the relay's closed box, across the boundary, onto the workbench.
    settleToken.set({label: t('settlement'), hash: tape?.settlement?.record.inputs_hash});
    move(settleToken, st.result === 'out' ? {...inSlot, o: 1} : st.result === 'home' ? {...outSlot, o: 1}
      : {x: R.intake.x + R.intake.w / 2 - TOKEN.w / 2, y: R.intake.y + 170, o: 0, k: .4});
  }

  function drawOffer(st) {
    const o = tape?.offer;
    if (!o) return offerRows.replaceChildren(...rowsOf([[t('Offer'), t('loading')]]));
    const tiers = [...o.tiers].sort((a, b) => a.min_group - b.min_group);
    const expires = new Date(o.expires_at).toLocaleString(locale, {dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC'}) + ' UTC';
    offerRows.replaceChildren(...rowsOf([
      [t('From'), data(o.supplier.name)],
      [t('For'), data(o.package.description)],
      ...tiers.map((tier) => [t('At {n}+ homes', {n: tier.min_group}), t('{price} each', {price: format(tier.price_minor)}), null, 'is-tier']),
      [t('Smallest group'), String(o.min_group)],
      [t('Open until'), expires],
      [t('Signer'), clip(o.signer, 8, 4), null, 'is-mono'],
    ]));
    offerSeal.lastChild.textContent = t('Signature verifies, and the signer is the key this page has pinned for {supplier}.', {supplier: data(o.supplier.name)});
    offerRule.lastChild.textContent = t('Price never rises as the group grows: {prices}.',
      {prices: tiers.map((tier) => t('{price} at {group}+', {price: format(tier.price_minor), group: tier.min_group})).join(', ')});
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
    projNote.textContent = audited ? t('Each dot is a home: up is the most it will pay, right is the smallest group it needs. A home accepts any tier below and to the right of its dot. The rule tries the largest group first and settles at the first one enough homes accept.')
      : t('The settlement rule, run in this page over the published terms.');
    const rows = [];
    const agree = (ok) => [ok ? '=' : '≠', ok ? t('they agree') : t('they differ'), ok ? 'checked' : 'bad'];
    if (effect && st.proj === 'without') rows.push([t('Before yours'), outcome(effect.before), 'checked']);
    if (effect && st.proj === 'with') {
      rows.push([t('Computed here'), outcome(effect.after), 'checked']);
      if (effect.relay) rows.push([t('Relay’s summary'), outcome(effect.relay), 'relay'], agree(effect.agrees));
    }
    if (street && st.proj === 'street') {
      rows.push([t('Computed here'), outcome(street.computed), 'checked'], [t('Relay’s summary'), outcome(street.relay), 'relay'], agree(street.agrees));
    }
    compare.replaceChildren(...rowsOf(rows));
    introList.hidden = !st.intro;
    [...introList.children].forEach((li, i) => li.classList.toggle('is-on', st.intro === i + 1 || st.intro === 9));
  }

  /** The rule's code with the values of the step the plot is showing. */
  function drawRule() {
    const report = tape?.audit;
    const step = ruleStep;
    // The rule in words, biggest group first: each line's value is the step the plot shows.
    rule.n.value.textContent = report ? String(report.counted) : '';
    rule.s.value.textContent = step ? t('{n} homes', {n: step.size}) : '';
    rule.p.value.textContent = step ? format(step.price_minor) : '';
    rule.q.value.textContent = step ? String(step.qualifying.length) : '';
    rule.ok.value.textContent = !step ? '' : step.settles ? t('{count} ≥ {size} · settles', {count: step.qualifying.length, size: step.size})
      : t('{count} < {size} · try smaller', {count: step.qualifying.length, size: step.size});
    rule.ok.el.dataset.ok = step ? (step.settles ? '1' : '0') : '';
    const none = Boolean(report) && ruleEnd && report.computed.outcome !== 'SETTLED';
    rule.none.value.textContent = none ? t('no size held') : '';
    rule.none.el.dataset.ok = none ? '0' : '';
  }

  /** What check 5 found: every record this browser holds an acknowledgement for, against the log. */
  function receiptLine(c) {
    if (c.status === 'none') return t('This browser sent nothing, so it holds no acknowledgement.');
    if (c.status === 'missing') {
      return c.kind === 'approval' ? t('You hold ack #{seq} for your approval, signed by the relay. This log has no #{seq}.', {seq: c.seq})
        : t('You hold ack #{seq} for your pledge, signed by the relay. This log has no #{seq}.', {seq: c.seq});
    }
    // One whole line for each case: one ack or several, then what it means for this household.
    const many = c.held.length > 1;
    const seq = c.held[0].seq;
    const seqs = c.held.map((r) => '#' + r.seq).reduce((list, last) => t('{list} and {last}', {list, last}));
    if (c.status === 'pledge') {
      return many ? t('Your acks {seqs} → the same entries in the log, same hashes. A pledge doesn’t count at settlement, so you’re outside this group by choice.', {seqs})
        : t('Your ack #{seq} → the same entry in the log, same hash. A pledge doesn’t count at settlement, so you’re outside this group by choice.', {seq});
    }
    if (c.included) {
      return many ? t('Your acks {seqs} → the same entries in the log, same hashes · your key is in the settled group', {seqs})
        : t('Your ack #{seq} → the same entry in the log, same hash · your key is in the settled group', {seq});
    }
    return many ? t('Your acks {seqs} → the same entries in the log, same hashes · your terms weren’t met, so you’re outside the group', {seqs})
      : t('Your ack #{seq} → the same entry in the log, same hash · your terms weren’t met, so you’re outside the group', {seq});
  }

  function drawAudit(st) {
    const report = tape?.audit || null;
    const at = st.audit || 0;
    banner.hidden = !report?.hypothetical;
    banner.textContent = report?.hypothetical ? t('Hypothetical · a local copy · {note}', {note: report.hypothetical.note}) : '';
    const failed = (n) => Boolean(report?.problems.some((p) => p.stage === n));
    const details = report ? [
      (report.settlements === 1 ? t('{records} records, {n} settlement', {records: report.records, n: report.settlements})
        : t('{records} records, {n} settlements', {records: report.records, n: report.settlements})) +
        (report.gone ? ' · ' + t('{n} taken out of this copy', {n: report.gone}) : '') + (report.contains ? '' : ' · ' + t('this offer or receipt is not in it')),
      t('{count} of {total} signatures verify', {count: report.sigOk, total: report.records}),
      report.ackBad ? t('{count} of {total} approvals don’t match their acknowledgement', {count: report.ackBad, total: report.approvals})
        : t('{n} approvals match the relay’s acknowledgements', {n: report.approvals}),
      t('The same function the relay runs, over {n} approvals.', {n: report.counted}),
      receiptLine(report.receipt),
    ] : Array(5).fill(t('Nothing to check yet.'));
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
      rows.push([t('Computed here'), outcome(report.computed), 'checked']);
      if (report.claim) {
        rows.push([report.claimSigned ? t('Relay signed') : t('A relay could publish'), outcome(report.claim), 'relay'],
          [t('Inputs hash'), clip(report.computed.inputs_hash || '—', 8, 0) + (report.sameInputs ? ' = ' : ' ≠ ') + clip(report.claim.inputs_hash || '—', 8, 0),
            report.sameInputs ? 'checked' : 'bad', 'is-mono'],
          [same ? '=' : '≠', same ? t('same result from the same inputs') : t('they differ'), same ? 'checked' : 'bad']);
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
      counter.textContent = count > 1 ? t('{step} of {count}', {step: index + 1, count}) : '';
      go.disabled = waiting;
      go.classList.toggle('is-waiting', waiting);
      goLabel.textContent = waiting ? t('Waiting for the relay') : last ? t('Back to the website') : t('Continue');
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
