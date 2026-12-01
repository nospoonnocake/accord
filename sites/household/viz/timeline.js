// Beat timeline for the walkthrough. Pure logic: no DOM, no clock of its own.
//
// A sequence is a list of beats. render(k) must draw state k from scratch (idempotent), so
// playing, stepping back, seeking and replaying all go through the same code. The timeline
// never passes `limit`: a request in flight holds it there until the page raises the limit.
// By default the reader sets the pace: play() shows a beat and waits to be stepped. With
// auto() true it advances by itself, and with motion off as well it cuts straight to the limit.

/**
 * :param options: { render(index, beat), onState?({ index, limit, count, playing, locked, beat }),
 *   motionOK?() => boolean, auto?() => boolean (advance without being stepped; default true),
 *   setTimer?, clearTimer?, now?() => ms }.
 * :return: { load, play, replay, next, prev, seek, finish, setLimit, lock, reached, indexOf,
 *   index, limit, count, playing, locked }.
 */
export function createTimeline({
  render, onState, motionOK = () => true, auto = () => true,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id), now = () => Date.now(),
}) {
  let beats = [];
  let index = -1;
  let limit = -1;
  let timer = null;
  let token = 0;
  let shownAt = 0;
  let locked = false;
  let waiters = [];

  const clamp = (k, hi) => Math.min(Math.max(0, k), hi);
  const emit = (playing) => onState?.({index, limit, count: beats.length, playing, locked, beat: beats[index] || null});

  function show(k, playing) {
    index = k;
    shownAt = now();
    render(k, beats[k]);
    const due = waiters.filter((w) => w.at <= k);
    waiters = waiters.filter((w) => w.at > k);
    for (const w of due) w.resolve(true);
    emit(playing);
  }

  function stop() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    token++;
  }

  /** Advance from the current beat to the limit, waiting out what is left of each beat. */
  function run() {
    const mine = token;
    const step = () => {
      if (mine !== token) return;
      if (index >= limit) { timer = null; return emit(false); }
      const wait = Math.max(0, beats[index].ms - (now() - shownAt));
      timer = setTimer(() => {
        if (mine !== token) return;
        timer = null;
        show(index + 1, index + 1 < limit);
        step();
      }, wait);
    };
    step();
  }

  /** Replace the sequence. Anything waiting on the old one is told it never arrived. */
  function load(next, {limit: to = next.length - 1} = {}) {
    stop();
    for (const w of waiters) w.resolve(false);
    waiters = [];
    beats = next;
    index = -1;
    limit = beats.length ? clamp(to, beats.length - 1) : -1;
    emit(false);
  }

  function play(from = index + 1) {
    stop();
    if (!beats.length) return;
    if (!auto()) return show(clamp(from, limit), false);
    if (!motionOK()) return show(limit, false);
    show(clamp(from, limit), true);
    run();
  }

  /** Move the gate. Raising it resumes play from where the timeline was held. */
  function setLimit(to) {
    if (!beats.length) return;
    limit = clamp(to, beats.length - 1);
    if (index > limit) { stop(); return show(limit, false); }
    if (index < 0 || !auto()) return emit(false);
    if (!motionOK()) { stop(); return show(limit, false); }
    if (timer === null && index < limit) { token++; emit(true); run(); } else emit(timer !== null);
  }

  function seek(k) {
    if (!beats.length) return;
    stop();
    show(clamp(k, limit), false);
  }

  /** Resolves true once the beat with this id has been shown, false if the sequence is replaced first. */
  function reached(id) {
    const at = beats.findIndex((b) => b.id === id);
    if (at < 0) return Promise.resolve(false);
    if (index >= at) return Promise.resolve(true);
    return new Promise((resolve) => waiters.push({at, resolve}));
  }

  return {
    load, play, setLimit, seek, reached,
    replay: () => play(0),
    next: () => seek(index + 1),
    prev: () => seek(index - 1),
    finish: () => seek(limit),
    lock(on) { locked = Boolean(on); emit(timer !== null); },
    indexOf: (id) => beats.findIndex((b) => b.id === id),
    get index() { return index; },
    get limit() { return limit; },
    get count() { return beats.length; },
    get playing() { return timer !== null; },
    get locked() { return locked; },
  };
}

/** A beat lasts at least as long as its motion and as long as its caption takes to read. */
export const beatMs = (text, motionMs = 0) => Math.round(Math.max(motionMs, 1400, String(text).trim().split(/\s+/).length * 260));
