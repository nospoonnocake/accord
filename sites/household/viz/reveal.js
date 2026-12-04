// Scroll-in reveals. Content is visible by default: only items below the fold when the page
// loads are held back, and only while motion is on. Everything is released at once if motion
// is turned off, the page is printed, or there is no IntersectionObserver.

import {motionOK, onMotionChange} from './motion.js';

/**
 * Reveal groups of elements as they scroll into view, each group staggered.
 *
 * :param selectors: CSS selectors; the items each one matches form a group, numbered 0, 1, 2…
 */
export function revealOnScroll(selectors) {
  const items = [];
  for (const selector of selectors) {
    document.querySelectorAll(selector).forEach((item, i) => {
      item.dataset.reveal = '';
      item.style.setProperty('--i', String(i));
      items.push(item);
    });
  }
  // 'in' plays the entrance; 'done' is the settled state, with no entrance rules, so hover
  // transitions are the element's own and unpausing never replays anything.
  const settle = (item) => { item.dataset.reveal = 'done'; };
  const release = (item) => { item.dataset.reveal = 'in'; setTimeout(() => settle(item), 2600); };
  const releaseAll = () => items.forEach(settle);
  if (!motionOK() || !('IntersectionObserver' in window)) return releaseAll();
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) if (entry.isIntersecting) { release(entry.target); io.unobserve(entry.target); }
  }, {rootMargin: '0px 0px -12% 0px'});
  for (const item of items) {
    if (item.getBoundingClientRect().top < innerHeight * 0.88) { release(item); continue; }
    item.dataset.reveal = 'pending';
    io.observe(item);
  }
  onMotionChange(() => { if (!motionOK()) { io.disconnect(); releaseAll(); } });
  addEventListener('beforeprint', releaseAll);
}
