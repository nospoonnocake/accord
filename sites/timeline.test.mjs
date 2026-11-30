// Unit tests for the walkthrough timeline (sites/household/viz/timeline.js).
// Run from the repo root: node --test sites/timeline.test.mjs

import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

// The site ships plain browser modules with no package.json, so load the file as a module
// explicitly rather than rely on Node guessing its type.
const source = await readFile(new URL('./household/viz/timeline.js', import.meta.url));
const {beatMs, createTimeline} = await import('data:text/javascript;base64,' + source.toString('base64'));

/** A hand-cranked clock, so no test waits on real time. */
function harness({motion = true, auto = true} = {}) {
  let t = 0;
  let seq = 0;
  const timers = new Map();
  const shown = [];
  const states = [];
  const flags = {motion};
  const tl = createTimeline({
    render: (k) => shown.push(k),
    onState: (s) => states.push(s),
    motionOK: () => flags.motion,
    auto: () => auto,
    setTimer: (fn, ms) => { timers.set(++seq, {fn, at: t + ms}); return seq; },
    clearTimer: (id) => timers.delete(id),
    now: () => t,
  });
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      const due = [...timers].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      t = due[1].at;
      due[1].fn();
    }
    t = end;
  };
  return {tl, shown, states, advance, flags, pending: () => timers.size};
}
const beats = (n, ms = 100) => Array.from({length: n}, (_, i) => ({id: 'b' + i, ms}));

test('plays every beat in order and stops at the end', () => {
  const {tl, shown, advance, pending} = harness();
  tl.load(beats(4));
  tl.play(0);
  assert.deepEqual(shown, [0]);
  advance(1000);
  assert.deepEqual(shown, [0, 1, 2, 3]);
  assert.equal(tl.playing, false);
  assert.equal(pending(), 0);
});

test('never passes the limit until it is raised', () => {
  const {tl, shown, advance} = harness();
  tl.load(beats(6), {limit: 2});
  tl.play(0);
  advance(5000);
  assert.deepEqual(shown, [0, 1, 2]);
  assert.equal(tl.index, 2);
  tl.next();
  tl.finish();
  assert.equal(tl.index, 2, 'stepping and skipping stop at the gate too');
});

test('raising the limit resumes, after what is left of the held beat', () => {
  const {tl, shown, advance} = harness();
  tl.load(beats(5, 1000), {limit: 1});
  tl.play(0);
  advance(1000);            // beat 1 shown at t=1000 and held
  advance(300);             // held for 300 of its 1000 ms
  tl.setLimit(4);
  advance(699);
  assert.equal(tl.index, 1, 'the held beat keeps its minimum time on screen');
  advance(1);
  assert.equal(tl.index, 2);
  advance(5000);
  assert.deepEqual(shown, [0, 1, 2, 3, 4]);
});

test('a beat held longer than its length moves on at once when released', () => {
  const {tl, advance} = harness();
  tl.load(beats(3, 500), {limit: 0});
  tl.play(0);
  advance(9000);
  tl.setLimit(2);
  advance(0);
  assert.equal(tl.index, 1);
});

test('with motion off, play cuts straight to the limit', () => {
  const {tl, shown, pending} = harness({motion: false});
  tl.load(beats(6), {limit: 3});
  tl.play(0);
  assert.deepEqual(shown, [3]);
  assert.equal(pending(), 0);
  tl.setLimit(5);
  assert.deepEqual(shown, [3, 5]);
});

test('reached resolves when its beat is shown, including when skipped over', async () => {
  const {tl, advance} = harness();
  tl.load(beats(5));
  const mid = tl.reached('b2');
  const end = tl.reached('b4');
  tl.play(0);
  advance(250);
  assert.equal(await mid, true);
  tl.finish();
  assert.equal(await end, true);
  assert.equal(await tl.reached('b0'), true, 'already passed');
  assert.equal(await tl.reached('nope'), false);
});

test('loading a new sequence cancels timers and releases waiters as not reached', async () => {
  const {tl, shown, advance, pending} = harness();
  tl.load(beats(5));
  tl.play(0);
  const never = tl.reached('b4');
  tl.load(beats(2));
  assert.equal(pending(), 0);
  assert.equal(await never, false);
  advance(5000);
  assert.deepEqual(shown, [0], 'the old sequence draws nothing more');
  assert.equal(tl.index, -1);
});

test('seek clamps and stops playback; replay starts again from the first beat', () => {
  const {tl, shown, advance} = harness();
  tl.load(beats(4));
  tl.play(0);
  tl.seek(99);
  assert.equal(tl.index, 3);
  tl.prev();
  tl.prev();
  assert.equal(tl.index, 1);
  advance(5000);
  assert.equal(tl.index, 1, 'a seek leaves the timeline paused');
  tl.replay();
  advance(5000);
  assert.deepEqual(shown.slice(-4), [0, 1, 2, 3]);
});

test('lowering the limit below the current beat steps back to it', () => {
  const {tl} = harness();
  tl.load(beats(6));
  tl.seek(4);
  tl.setLimit(2);
  assert.equal(tl.index, 2);
});

test('state reports the gate, the lock and whether it is playing', () => {
  const {tl, states, advance} = harness();
  tl.load(beats(3), {limit: 1});
  tl.lock(true);
  tl.play(0);
  assert.equal(states.at(-1).playing, true);
  assert.equal(states.at(-1).locked, true);
  advance(1000);
  assert.deepEqual({index: states.at(-1).index, limit: states.at(-1).limit, playing: states.at(-1).playing}, {index: 1, limit: 1, playing: false});
});

test('stepped by the reader: play shows one beat and waits, with or without motion', () => {
  for (const motion of [true, false]) {
    const {tl, shown, advance, pending} = harness({auto: false, motion});
    tl.load(beats(5), {limit: 2});
    tl.play(0);
    advance(60000);
    assert.deepEqual(shown, [0]);
    assert.equal(pending(), 0);
    tl.next();
    tl.next();
    tl.next();
    assert.equal(tl.index, 2, 'stepping stops at the limit');
    tl.setLimit(4);
    advance(60000);
    assert.equal(tl.index, 2, 'raising the limit does not move a stepped timeline');
    tl.next();
    assert.equal(tl.index, 3);
  }
});

test('a beat lasts long enough to read its caption', () => {
  assert.equal(beatMs('one two three'), 1400);
  assert.equal(beatMs(Array(20).fill('word').join(' ')), 5200);
  assert.equal(beatMs('short', 3000), 3000);
});
