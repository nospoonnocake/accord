// Tiny element builders. The page CSP blocks inline style attributes, so `style` is refused
// here: set styles through el.style / style.setProperty, which the CSP allows.

const SVG = 'http://www.w3.org/2000/svg';

function build(el, attrs, children) {
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'style') throw new Error('Inline style attributes are blocked by the page CSP');
    if (key === 'text') el.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

/** HTML element. */
export const h = (tag, attrs, ...children) => build(document.createElement(tag), attrs, children);

/** SVG element. */
export const s = (tag, attrs, ...children) => build(document.createElementNS(SVG, tag), attrs, children);

/** Set an SVG/HTML element's CSS translate (CSSOM, so CSP-safe and transitionable). */
export function place(el, x, y) {
  el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
}

/** Short hash/signature display: first n chars, ellipsis, last m. */
export const clip = (text, n = 8, m = 4) => text.length <= n + m + 1 ? text : text.slice(0, n) + '…' + (m ? text.slice(-m) : '');
