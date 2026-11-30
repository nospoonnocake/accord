// Transport bar for the walkthrough: step back, step on, replay, skip to the end of what
// can be shown, one dot per beat, and a transcript of the captions so far. With motion off
// the transcript opens by itself, so the static view carries the same account.

import {h} from './dom.js';
import {motionOK} from './motion.js';

/**
 * :param mount: element to build the bar in.
 * :param timeline: from createTimeline().
 * :return: { update(state, lines) } where lines are the captions of beats 0..limit.
 */
export function createTransport(mount, timeline) {
  const button = (label, title, onclick) => h('button', {type: 'button', class: 'tp-button', title, 'aria-label': title, text: label, onclick});
  const prev = button('◀', 'Previous beat', () => timeline.prev());
  const next = button('▶', 'Next beat', () => timeline.next());
  const replay = button('Replay', 'Replay this scene from the recorded values', () => timeline.replay());
  const skip = button('Skip', 'Skip to the end of this scene', () => timeline.finish());
  const dots = h('ol', {class: 'tp-dots', 'aria-hidden': 'true'});
  const status = h('span', {class: 'tp-status'});
  const list = h('ol', {class: 'tp-lines'});
  const transcript = h('details', {class: 'tp-transcript'}, h('summary', {text: 'Transcript'}), list);
  mount.replaceChildren(h('div', {class: 'tp-buttons'}, prev, next, replay, skip), dots, status, transcript);
  let opened = false;

  function update({index, limit, count, playing, locked}, lines) {
    const none = count === 0 || index < 0;
    prev.disabled = locked || none || index <= 0;
    next.disabled = locked || none || index >= limit;
    replay.disabled = locked || none || count < 2;
    skip.disabled = locked || none || index >= limit;
    mount.hidden = count < 2;
    dots.replaceChildren(...Array.from({length: count}, (_, i) => h('li', {
      class: i === index ? 'is-now' : i < index ? 'is-done' : i > limit ? 'is-gated' : '',
    })));
    status.textContent = none ? '' : locked ? 'Live: following your record'
      : index >= limit && limit < count - 1 ? 'Waiting for your decision' : playing ? '' : index >= count - 1 ? 'End of scene' : 'Paused';
    list.replaceChildren(...lines.slice(0, (motionOK() ? index : limit) + 1).map((text) => h('li', {text})));
    // The static view shows the whole account without being asked.
    if (!motionOK() && !opened && count > 1) { transcript.open = true; opened = true; }
  }

  return {update};
}
