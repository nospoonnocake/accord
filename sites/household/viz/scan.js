// The settlement scan: rule R6 drawn as a moving quadrant.
//
// x is group size, y is price (ordinal, so outliers can't flatten the plot). Each household
// is a dot at (the smallest group it accepts, the highest price it accepts). The supplier's
// tiers form a staircase. At each step of the search the cursor sits on the staircase at
// (s, tier price for s); exactly the dots left of and above the cursor qualify. The search
// settles at the first s where at least s dots are inside.
//
// Every frame is a pure function of (model, step index), driven by settleTrace output, so
// the picture can never disagree with the checked result.

import {h, place, s} from './dom.js';
import {createPlayer} from './motion.js';
import {t} from '../l10n.js';

// Hex-packed offsets, nearest first, for laying out a cluster of identical households.
const HEX = (() => {
  const pts = [];
  for (let q = -9; q <= 9; q++) for (let r = -9; r <= 9; r++) {
    const x = q + r / 2, y = r * Math.sqrt(3) / 2;
    pts.push([x, y, Math.hypot(x, y), Math.atan2(y, x)]);
  }
  pts.sort((a, b) => a[2] - b[2] || a[3] - b[3]);
  return pts.map(([x, y]) => [x, y]);
})();
const KIND_ORDER = {approval: 0, missing: 1, rejected: 2};
const REASON = {bad_signature: t('bad signature'), late: t('arrived late'), wrong_offer: t('other offer'), wrong_expiry: t('wrong expiry'), malformed: t('malformed'),
  withdrawn: t('withdrew'), replayed: t('old terms')};

/**
 * Create a scan widget. Append `.el` where it should appear, then call update(model).
 *
 * :param options: { compact = false, idPrefix, onStep } (idPrefix must be unique on the page;
 *   onStep(phase, step, result) is called whenever the search shows a new state).
 * :return: { el, update(model, { play = true }), replay(), finish() }.
 */
export function createScan({compact = false, tally: withTally = true, idPrefix = 'scan', onStep = null} = {}) {
  let model = null, geo = null, W = 0, H = 0;
  const dots = new Map();   // key -> { el, member, x, y }

  const caption = h('p', {class: 'scan-caption', 'aria-live': 'off'});
  const clipRect = s('rect');
  const hatchPattern = s('pattern', {id: idPrefix + '-hatch', width: 7, height: 7, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)'},
    s('line', {x1: 0, y1: 0, x2: 0, y2: 7, class: 'scan-hatch-line'}));
  const below = s('rect', {class: 'scan-below', fill: `url(#${idPrefix}-hatch)`});
  const belowLabel = s('text', {class: 'scan-note'});
  const grid = s('g', {class: 'scan-grid'});
  const axes = s('g', {class: 'scan-axes'});
  const stairs = s('path', {class: 'scan-stairs'});
  const stairLabels = s('g', {class: 'scan-stair-labels'});
  const region = s('rect', {class: 'scan-region'});
  const vline = s('line', {class: 'scan-vline'});
  const hline = s('line', {class: 'scan-hline'});
  const corner = s('circle', {class: 'scan-corner', r: 5.5});
  const cornerLabel = s('text', {class: 'scan-corner-label', x: 9, y: -10});
  const cursor = s('g', {class: 'scan-cursor'}, region, vline, hline);
  const marker = s('g', {class: 'scan-cursor scan-marker'}, corner, cornerLabel);
  const bracket = s('rect', {class: 'scan-bracket', rx: 10});
  const bracketLabel = s('text', {class: 'scan-bracket-label'});
  const dotLayer = s('g', {class: 'scan-dots'});
  const labelLayer = s('g', {class: 'scan-labels'});
  const claimLine = s('line', {class: 'scan-claim-line'});
  const claimRing = s('circle', {class: 'scan-claim-ring', r: 12});
  const claimText = s('text', {class: 'scan-claim-text'});
  const claim = s('g', {class: 'scan-claim'}, claimLine, claimRing, claimText);
  const stamp = s('text', {class: 'scan-stamp'});
  const tallyFill = s('rect', {class: 'scan-tally-fill', height: 8, rx: 4});
  const tallyNeed = s('line', {class: 'scan-tally-need', y1: -4, y2: 12});
  const tallyTrack = s('rect', {class: 'scan-tally-track', height: 8, rx: 4});
  const tallyText = s('text', {class: 'scan-tally-text', y: 8});
  const tally = s('g', {class: 'scan-tally'}, tallyTrack, tallyFill, tallyNeed, tallyText);
  const svg = s('svg', {class: 'scan-svg', role: 'img'},
    s('defs', null, hatchPattern, s('clipPath', {id: idPrefix + '-clip'}, clipRect)),
    grid, below, belowLabel, axes,
    s('g', {'clip-path': `url(#${idPrefix}-clip)`}, cursor),
    stairs, stairLabels, marker, bracket, bracketLabel, dotLayer, labelLayer, claim, stamp, compact || !withTally ? null : tally);
  const legend = h('ul', {class: 'scan-legend'});
  const scrub = h('input', {type: 'range', class: 'scan-scrub', min: 0, max: 0, value: 0, step: 1, 'aria-label': t('Step through the search')});
  const replayButton = h('button', {type: 'button', class: 'ghost scan-replay', text: t('Replay')});
  const controls = compact ? null : h('div', {class: 'scan-controls'}, h('label', null, t('Step') + ' ', scrub), replayButton);
  const el = h('div', {class: 'scan fx' + (compact ? ' compact' : ''), 'data-playing': '0', 'data-step': '0'},
    caption, svg, legend, controls);

  const steps = () => model?.trace.steps || [];
  const count = () => steps().length + 2;   // intro, each step, verdict
  const stepDelay = () => Math.round(Math.min(750, Math.max(150, 2600 / Math.max(1, steps().length))));
  const player = createPlayer({
    count,
    show,
    stepMs: (i) => i === 0 ? 550 : i === steps().length ? Math.max(450, stepDelay()) : stepDelay(),
    onState: (i, playing) => {
      el.dataset.playing = playing ? '1' : '0';
      el.dataset.step = String(i);
      scrub.value = String(i);
    },
  });
  scrub.addEventListener('input', () => player.seek(Number(scrub.value)));
  replayButton.addEventListener('click', () => player.play(0));

  // ---- Geometry -------------------------------------------------------------------

  function measure() {
    const width = el.clientWidth || el.parentElement?.clientWidth || 640;
    W = Math.round(Math.max(300, Math.min(width, 760)));
    H = compact ? 210 : W < 480 ? Math.round(W * .9) : Math.round(Math.min(400, Math.max(300, W * .52)));
  }

  function layout() {
    if (!model) return;
    measure();
    const narrow = W < 480;
    const m = {l: narrow ? 60 : 76, r: 22, t: compact ? 34 : withTally ? (narrow ? 58 : 66) : narrow ? 30 : 38, b: 36};
    const [lo, hi] = model.xDomain;
    const x = (v) => m.l + (v - lo) / Math.max(1, hi - lo) * (W - m.l - m.r);
    const ys = model.yValues;
    const band = (H - m.t - m.b) / Math.max(ys.length, 1);
    const y = (v) => {
      let i = ys.indexOf(v);
      if (i < 0) { i = ys.findIndex((p) => p > v); i = (i < 0 ? ys.length : i) - .5; }
      return H - m.b - band * (i + .5);
    };
    const r = compact || narrow ? 3.5 : 4.5;
    geo = {m, x, y, r, gap: r * 2.4, narrow};
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    el.style.setProperty('--scan-w', W + 'px');
    clipRect.setAttribute('x', m.l); clipRect.setAttribute('y', m.t);
    clipRect.setAttribute('width', W - m.l - m.r); clipRect.setAttribute('height', H - m.t - m.b);

    // Price gridlines and labels (tier prices emphasised).
    const tierPrices = new Set(model.tiers.map((t) => t.price_minor));
    grid.replaceChildren(...ys.flatMap((v) => [
      s('line', {x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: tierPrices.has(v) ? 'is-tier' : null}),
      s('text', {x: m.l - 10, y: y(v) + 4, class: 'scan-ylabel' + (tierPrices.has(v) ? ' is-tier' : ''), text: model.format(v)}),
    ]));

    // Group-size ticks: tier boundaries, the offer minimum and N.
    // Tier boundaries first; N only where there is room for its label.
    const kept = [];
    for (const v of [...new Set([model.offer.min_group, ...model.tiers.map((t) => t.min_group), model.n])]) {
      if (v >= lo && v <= hi && kept.every((k) => Math.abs(x(k) - x(v)) >= 36)) kept.push(v);
    }
    const tickEls = [];
    for (const v of kept) {
      tickEls.push(s('line', {x1: x(v), x2: x(v), y1: H - m.b, y2: H - m.b + 5}),
        s('text', {x: x(v), y: H - m.b + 18, class: 'scan-xlabel', text: v === model.n && v !== model.offer.min_group && !model.tiers.some((t) => t.min_group === v) ? t('everyone ({n})', {n: v}) : v}));
    }
    axes.replaceChildren(
      s('line', {x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b, class: 'scan-axis'}),
      ...tickEls,
      s('text', {x: W - m.r, y: H - 4, class: 'scan-axis-title end', text: t('smallest group accepted →')}),
      compact ? null : s('text', {x: 10, y: m.t - 14, class: 'scan-axis-title', text: t('↑ accepts up to')}),
    );

    // Below the supplier's minimum group nothing can settle.
    const edge = x(model.offer.min_group - .5);
    below.setAttribute('x', m.l); below.setAttribute('y', m.t);
    below.setAttribute('width', Math.max(0, edge - m.l)); below.setAttribute('height', H - m.t - m.b);
    belowLabel.setAttribute('x', m.l + 6); belowLabel.setAttribute('y', H - m.b - 8);
    belowLabel.textContent = edge - m.l > 120 ? t('below supplier minimum') : '';

    // Tier staircase.
    let d = '';
    model.tiers.forEach((t, i) => {
      const next = model.tiers[i + 1];
      d += (i ? ` V${y(t.price_minor)}` : `M${x(t.min_group)} ${y(t.price_minor)}`) + ` H${x(next ? next.min_group : hi)}`;
    });
    stairs.setAttribute('d', d);
    stairLabels.replaceChildren(...model.tiers.map((tier, i) => {
      const next = model.tiers[i + 1];
      const end = next ? x(next.min_group) : W - m.r;
      const roomy = end - x(tier.min_group) > 150;
      return s('text', {x: roomy ? (x(tier.min_group) + end) / 2 : end - 8, y: y(tier.price_minor) + (roomy ? -9 : 42),
        class: 'scan-tier-label' + (roomy ? '' : ' end'),
        text: compact ? tier.min_group + '+' : t('tier: {price} at {size}+', {price: model.format(tier.price_minor), size: tier.min_group})});
    }));

    // Cursor parts are drawn around (0, 0) and translated to (x(s), y(p)).
    // The box's edges sit on the cursor's own grid lines, so no second line runs beside them.
    const pad = 0;
    region.setAttribute('x', -W); region.setAttribute('y', -H);
    region.setAttribute('width', W + pad); region.setAttribute('height', H + pad);
    vline.setAttribute('y1', -H); vline.setAttribute('y2', H);
    hline.setAttribute('x1', -W); hline.setAttribute('x2', W);

    // Tally sits above the plot.
    if (!compact && withTally) {
      const tw = Math.max(90, Math.min(220, W - m.l - m.r - 190));
      geo.tw = tw;
      tally.style.transform = `translate(${m.l}px, ${16}px)`;
      tallyTrack.setAttribute('width', tw);
      tallyFill.setAttribute('width', tw);
      tallyText.setAttribute('x', tw + 12);
    }
    stamp.setAttribute('x', W - m.r);
    stamp.setAttribute('y', compact ? 16 : 26);

    placeDots();
  }

  // ---- Dots -----------------------------------------------------------------------

  function placeDots() {
    const {x, y, r, gap} = geo;
    const clusters = new Map();
    for (const member of model.members) {
      const key = member.min_group + '|' + member.max_price_minor;
      if (!clusters.has(key)) clusters.set(key, []);
      clusters.get(key).push(member);
    }
    const seen = new Map();
    const keep = new Set();
    const labels = [];
    for (const members of clusters.values()) {
      members.sort((a, b) => (a.signer === model.you) - (b.signer === model.you) ||
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.signer < b.signer ? -1 : a.signer > b.signer ? 1 : 0));
      const ax = x(members[0].min_group), ay = y(members[0].max_price_minor);
      let radius = 0;
      members.forEach((member, i) => {
        const [ox, oy] = HEX[Math.min(i, HEX.length - 1)];
        const px = ax + ox * gap, py = ay + oy * gap;
        radius = Math.max(radius, Math.hypot(px - ax, py - ay));
        const n = (seen.get(member.signer) || 0) + 1;
        seen.set(member.signer, n);
        const key = member.signer + (n > 1 ? '#' + n : '');
        keep.add(key);
        let dot = dots.get(key);
        if (!dot) {
          const circle = s('circle', {r, class: 'scan-dot is-entering'});
          place(circle, W + 12, py);
          dotLayer.append(circle);
          dot = {el: circle};
          dots.set(key, dot);
        }
        dot.el.setAttribute('r', member.signer === model.you ? r * 1.35 : r);
        Object.assign(dot, {member, x: px, y: py});
      });
      // Clear of the relay's claim ring (r 12) that can circle the settled point.
      const right = ax + Math.max(radius + r, 12) + 7;
      if (members.length > 6) labels.push(s('text', {x: ax, y: ay - radius - r - 7, class: 'scan-count', text: t('{n} households', {n: members.length})}));
      const you = members.find((mm) => mm.signer === model.you);
      // Under the dots, centred: clear of the tier line and its label, which sit above and to the right.
      if (you) labels.push(s('text', {x: ax, y: ay + radius + r + 16, class: 'scan-tag is-you', 'text-anchor': 'middle', text: t('You')}));
      const rejected = members.find((mm) => mm.kind === 'rejected');
      if (rejected) labels.push(s('text', {x: right, y: ay + (you ? 14 : 4), class: 'scan-tag is-rejected', text: REASON[rejected.reason] || t('rejected')}));
      if (members.some((mm) => mm.kind === 'missing')) labels.push(s('text', {x: right, y: ay + 18, class: 'scan-tag is-missing', text: t('not in this copy')}));
    }
    labelLayer.replaceChildren(...labels);
    for (const [key, dot] of dots) {
      if (keep.has(key)) continue;
      dots.delete(key);
      dot.el.classList.add('is-leaving');
      setTimeout(() => dot.el.remove(), 700);
    }
    // Flush styles so entering dots transition from the right edge, then move everything.
    void svg.getBoundingClientRect();
    for (const dot of dots.values()) {
      place(dot.el, dot.x, dot.y);
      dot.el.classList.remove('is-entering');
    }
    updateLegend();
  }

  // The dot states this chart actually draws: a search that stops at its first size shows only
  // its end state, a longer one every step's. The legend lists only those.
  function drawnStates() {
    const drawn = new Set();
    const {steps, result} = model.trace;
    const included = new Set(result.outcome === 'SETTLED' ? result.included : []);
    const active = model.members.filter((m) => m.kind !== 'rejected' && m.kind !== 'missing');
    for (const step of steps.length > 1 ? steps : steps.slice(-1)) {
      const q = new Set(step.qualifying), price = new Set(step.accept_price), size = new Set(step.accept_size);
      for (const m of active) {
        if (steps.length <= 1 && included.has(m.signer)) continue;
        if (q.has(m.signer)) drawn.add('is-in');
        else {
          if (!price.has(m.signer)) drawn.add('is-out-price');
          if (!size.has(m.signer)) drawn.add('is-out-size');
        }
      }
    }
    if (included.size) drawn.add('is-locked');
    return drawn;
  }

  function updateLegend() {
    const kinds = new Set(model.members.map((m) => m.kind));
    const drawn = drawnStates();
    const items = [
      drawn.has('is-in') ? ['is-in', t('accepts the price and the size')] : null,
      drawn.has('is-out-price') ? ['is-out-price', t('won’t pay this tier')] : null,
      drawn.has('is-out-size') ? ['is-out-size', t('needs a bigger group')] : null,
      drawn.has('is-locked') ? ['is-locked', t('in the settled group')] : null,
      model.you ? ['is-you', t('you')] : null,
      kinds.has('rejected') ? ['is-rejected', t('can’t count')] : null,
      kinds.has('missing') ? ['is-missing', t('missing from this copy')] : null,
    ].filter(Boolean);
    legend.replaceChildren(...items.map(([cls, text]) => h('li', {class: 'lg-' + cls},
      s('svg', {viewBox: '-7 -7 14 14', width: 14, height: 14, 'aria-hidden': 'true'}, s('circle', {r: 4.5, class: 'scan-dot ' + cls})), text)),
      // The hatched band is the group sizes below the supplier's smallest tier.
      h('li', null, s('svg', {viewBox: '0 0 14 14', width: 14, height: 14, 'aria-hidden': 'true'},
        s('rect', {width: 14, height: 14, fill: `url(#${idPrefix}-hatch)`, class: 'scan-below'})), t('too small for any tier')),
      // The ringed point where the search stops: the settled size and price.
      model.trace.result.outcome !== 'SETTLED' ? '' : h('li', null, s('svg', {viewBox: '-7 -7 14 14', width: 14, height: 14, 'aria-hidden': 'true'}, s('circle', {r: 4.5, class: 'scan-legend-result'})), t('settled size and price')));
  }

  // ---- States ---------------------------------------------------------------------

  function show(i) {
    if (!model || !geo) return;
    const all = steps();
    const last = count() - 1;
    const phase = i <= 0 ? 'intro' : i >= last ? 'verdict' : 'step';
    const step = phase === 'intro' ? all[0] : phase === 'step' ? all[i - 1] : all[all.length - 1];
    const result = model.trace.result;
    const included = new Set(result.included);
    el.dataset.phase = phase;
    el.dataset.outcome = result.outcome;
    el.dataset.size = String(result.size);
    el.dataset.price = result.price_minor == null ? '' : String(result.price_minor);
    scrub.max = String(last);
    // A search that settles at its first size has nothing to step through: no slider, no replay.
    if (controls) controls.hidden = model.trace.steps.length <= 1;

    const {x, y} = geo;
    const fallbackPrice = model.tiers[0]?.price_minor;
    const cx = x(step ? step.size : Math.max(model.n, model.xDomain[0]));
    const cy = y(step ? step.price_minor : fallbackPrice);
    place(cursor, cx, cy);
    place(marker, cx, cy);
    el.style.setProperty('--step', stepDelay() + 'ms');
    cornerLabel.textContent = step ? t('try {size} at {price}', {size: step.size, price: model.format(step.price_minor)}) : '';

    const price = step ? new Set(step.accept_price) : null;
    const size = step ? new Set(step.accept_size) : null;
    const q = step ? new Set(step.qualifying) : null;
    for (const {el: dot, member} of dots.values()) {
      const cls = ['scan-dot'];
      if (member.kind === 'rejected') cls.push('is-rejected');
      else if (member.kind === 'missing') cls.push('is-missing');
      else if (phase === 'verdict' && result.outcome === 'SETTLED' && included.has(member.signer)) cls.push('is-locked');
      else if (phase !== 'intro' && step) {
        if (q.has(member.signer)) cls.push('is-in');
        else {
          if (!price.has(member.signer)) cls.push('is-out-price');
          if (!size.has(member.signer)) cls.push('is-out-size');
        }
      }
      if (member.signer === model.you) cls.push('is-you');
      dot.setAttribute('class', cls.join(' '));
    }

    // Tally: how many qualify against how many are needed at this size.
    if (!compact && geo.tw) {
      const max = Math.max(model.n, ...all.map((st) => st.size), 1);
      const have = step && phase !== 'intro' ? step.qualifying.length : 0;
      tallyFill.style.transform = `scaleX(${Math.min(1, have / max)})`;
      tallyNeed.style.transform = `translateX(${(step ? step.size : model.n) / max * geo.tw}px)`;
      tally.classList.toggle('is-enough', Boolean(step && phase !== 'intro' && step.settles));
      tallyText.textContent = phase === 'intro' || !step
        ? (model.n === 1 ? t('{n} approval counts', {n: model.n}) : t('{n} approvals count', {n: model.n}))
        : t('Group of {size} at {price}: {count} accept', {count: have, size: step.size, price: model.format(step.price_minor)});
    }

    // Verdict decorations.
    const settled = phase === 'verdict' && result.outcome === 'SETTLED';
    if (settled) {
      const locked = [...dots.values()].filter((d) => included.has(d.member.signer) && d.member.kind === 'approval');
      // Wider on the right, so the box clears the stair riser that meets the settled point.
      const pad = geo.r + 6, padRight = pad + 14;
      const xs = locked.map((d) => d.x), ys = locked.map((d) => d.y);
      bracket.setAttribute('x', Math.min(...xs) - pad);
      bracket.setAttribute('y', Math.min(...ys) - pad);
      bracket.setAttribute('width', Math.max(...xs) - Math.min(...xs) + pad + padRight);
      bracket.setAttribute('height', Math.max(...ys) - Math.min(...ys) + pad * 2);
      // Named under its bottom-left corner, so a cluster's own count is not read as the group's size.
      bracketLabel.setAttribute('x', Math.min(...xs) - pad);
      bracketLabel.setAttribute('y', Math.max(...ys) + pad + 17);
      bracketLabel.textContent = geo.narrow ? '' : t('dashed box: the settled group of {n}', {n: result.size});
    }
    bracket.classList.toggle('is-on', settled);
    bracketLabel.classList.toggle('is-on', settled);
    stamp.textContent = phase !== 'verdict' || (geo.narrow && !compact) ? '' : result.outcome === 'SETTLED'
      ? t('SETTLED · {size} at {price}', {size: result.size, price: model.format(result.price_minor)}) : t('NO DEAL');
    stamp.setAttribute('class', 'scan-stamp' + (phase === 'verdict' ? (settled ? ' is-settled' : ' is-nodeal') : ''));

    const claimed = model.claimed;
    const claimDiffers = claimed && (claimed.outcome !== result.outcome || claimed.size !== result.size || claimed.price_minor !== result.price_minor);
    const showClaim = phase === 'verdict' && claimed?.outcome === 'SETTLED';
    claim.setAttribute('class', 'scan-claim' + (showClaim ? ' is-on' : '') + (claimDiffers ? ' is-false' : ' is-match'));
    if (showClaim) {
      const kx = x(claimed.size), ky = y(claimed.price_minor);
      claimRing.setAttribute('cx', kx); claimRing.setAttribute('cy', ky);
      // On the right of the plot the label would run into cluster tags ("You") and the edge: hang it left.
      // A false claim goes under the line, clear of the tier labels above it.
      const flip = kx > W * 0.55;
      claimText.setAttribute('x', flip ? kx - 16 : kx + 16); claimText.setAttribute('y', claimDiffers ? ky + 26 : ky - (flip ? 17 : 14));
      claimText.setAttribute('text-anchor', flip ? 'end' : 'start');
      claimText.textContent = claimDiffers ? t('relay claims {size} at {price}', {size: claimed.size, price: model.format(claimed.price_minor)}) : geo.narrow ? '' : t('result · matches the relay');
      claimLine.setAttribute('x1', kx); claimLine.setAttribute('y1', ky);
      claimLine.setAttribute('x2', claimDiffers ? cx : kx); claimLine.setAttribute('y2', claimDiffers ? cy : ky);
    }

    caption.textContent = captionFor(phase, step, result, claimDiffers ? claimed : null);
    onStep?.(phase, step, result);
    if (phase === 'verdict' || !svg.getAttribute('aria-label')) svg.setAttribute('aria-label', captionFor('verdict', all[all.length - 1], result, claimDiffers ? claimed : null));
  }

  function captionFor(phase, step, result, falseClaim) {
    const f = model.format;
    const n = model.n;
    if (phase === 'intro') {
      return n === 1 ? t('{n} approval counts. Start with everyone, then try smaller groups.', {n})
        : t('{n} approvals count. Start with everyone, then try smaller groups.', {n});
    }
    if (phase === 'step') {
      const values = {n: step.size, price: f(step.price_minor), accepting: step.qualifying.length, need: step.size};
      return step.settles ? t('Trying {n} households at {price}: {accepting} accept both the price and the size. Enough, so it settles.', values)
        : t('Trying {n} households at {price}: {accepting} accept both the price and the size. Need {need}, so try smaller.', values);
    }
    // A whole sentence of its own, added after the verdict when the relay's claim is false.
    const claimNote = falseClaim ? ' ' + t('The relay’s claim of {size} at {price} does not follow from these records.', {size: falseClaim.size, price: f(falseClaim.price_minor)}) : '';
    if (result.outcome === 'SETTLED' && model.trace.steps.length === 1) return t('Settles at the first size tried: all {n} accept {price}, so the search stops there.', {n: result.size, price: f(result.price_minor)}) + claimNote;
    if (result.outcome === 'SETTLED') return t('Settles: {n} households at {price} each.', {n: result.size, price: f(result.price_minor)}) + claimNote;
    if (!model.trace.steps.length) return t('Fewer approvals than the offer’s minimum group of {minimum}, so no size can settle.', {minimum: model.offer.min_group}) + claimNote;
    return t('No deal. No group size from {from} down to {minimum} has enough households, so nobody is committed.', {from: n, minimum: model.offer.min_group}) + claimNote;
  }

  // ---- Public API -----------------------------------------------------------------

  let observed = false;
  const resize = new ResizeObserver(() => {
    const before = W;
    measure();
    if (model && W !== before) { layout(); show(player.index); }
  });

  return {
    el,
    /** Render a new model. Persisting households move; new ones fly in; then the search replays. */
    update(next, {play = true} = {}) {
      if (!observed) { resize.observe(el); observed = true; }
      void el.getBoundingClientRect();
      model = next;
      layout();
      if (compact || !play) player.finish();
      else player.play(0);
    },
    replay: () => player.play(0),
    finish: () => player.finish(),
  };
}

