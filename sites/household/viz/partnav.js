// Sticky part navigation: marks the part currently in view, and dims links to parts that
// aren't shown yet (for example "Try to cheat" before a settlement has been checked).

/** :param nav: the <nav> element holding links to section ids. */
export function createPartNav(nav) {
  const links = [...nav.querySelectorAll('a[href^="#"]')];
  const parts = links.map((link) => ({link, section: document.getElementById(link.hash.slice(1))})).filter((p) => p.section);
  const visible = new Set();

  const mark = () => {
    for (const {link, section} of parts) {
      link.classList.toggle('is-locked', section.hidden);
      if (section.hidden) link.setAttribute('aria-disabled', 'true'); else link.removeAttribute('aria-disabled');
    }
    // The current part is the first section (in page order) with any of it in the reading band.
    const current = parts.find((p) => visible.has(p.section) && !p.section.hidden);
    for (const {link} of parts) link.setAttribute('aria-current', String(link === current?.link));
  };

  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) visible.add(entry.target); else visible.delete(entry.target);
    }
    mark();
  }, {rootMargin: '-20% 0px -60% 0px'});
  const mo = new MutationObserver(mark);
  for (const {section} of parts) {
    io.observe(section);
    mo.observe(section, {attributes: true, attributeFilter: ['hidden']});
  }
  for (const {link, section} of parts) {
    link.addEventListener('click', (event) => { if (section.hidden) event.preventDefault(); });
  }
  mark();
}
