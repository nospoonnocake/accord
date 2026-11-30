// Motion gate and step player shared by every animated widget.
//
// Widgets are state-driven: show(i) renders state i (classes, attributes, text) and CSS
// transitions supply the motion between states. With reduced motion, or "Pause motion"
// ticked, the player jumps straight to the last state through the same code path, so the
// static view always carries the same information as the animation.

const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const pauseBox = () => document.getElementById('pause-scene');

/** True when animations should run. */
export const motionOK = () => !reduce.matches && !pauseBox()?.checked;

/** Call fn whenever the motion preference changes. */
export function onMotionChange(fn) {
  reduce.addEventListener('change', fn);
  pauseBox()?.addEventListener('change', fn);
}

/**
 * Step through states 0..count()-1.
 *
 * :param count: () => number of states.
 * :param show: (i) => void, idempotent render of state i.
 * :param stepMs: (i) => delay before moving from state i to i+1.
 * :param onState: optional (i, playing) => void after every state change.
 * :return: { play(from), stop(), finish(), seek(i), index, playing }.
 */
export function createPlayer({count, show, stepMs, onState}) {
  let i = 0, timer = null, token = 0;
  const render = (k, playing) => { i = k; show(k); onState?.(k, playing); };
  const stop = () => { clearTimeout(timer); timer = null; token++; };
  const finish = () => { stop(); render(Math.max(0, count() - 1), false); };
  function play(from = 0) {
    stop();
    if (!motionOK()) return finish();
    const mine = token;
    const tick = () => {
      if (mine !== token) return;
      if (i >= count() - 1) { timer = null; return onState?.(i, false); }
      timer = setTimeout(() => { if (mine === token) { render(i + 1, true); tick(); } }, stepMs(i));
    };
    render(from, true);
    tick();
  }
  onMotionChange(() => { if (!motionOK() && timer) finish(); });
  return {
    play, stop, finish,
    seek(k) { stop(); render(Math.min(Math.max(0, k), count() - 1), false); },
    get index() { return i; },
    get playing() { return timer !== null; },
  };
}

/** Wait ms when motion is on; resolve at once otherwise. */
export const beat = (ms) => motionOK() ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();

/** Run el.animate only when motion is on. Returns the Animation or null. */
export function animate(el, keyframes, options) {
  if (!motionOK() || !el.animate) return null;
  return el.animate(keyframes, options);
}
