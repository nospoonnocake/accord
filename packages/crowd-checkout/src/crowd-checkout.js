// <crowd-checkout>: a group basket for a vendor's own website.
//
//   <script type="module" src="vendor/crowd-checkout/crowd-checkout.js"></script>
//   <crowd-checkout offer="offer.json" signer="…your signer ID…"></crowd-checkout>
//
// It reads the vendor's signed offer and the relay's public record of the group, and shows
// the price tiers, how many have joined, what the next tier needs and the time left. It
// checks the offer's signature in the visitor's browser.
//
// It never asks anyone for their price limit. Join opens the buyer's own page, where the
// limit is chosen and stays: script on a vendor's site could read anything typed into it.
//
// Attributes:
//   offer    URL of the signed offer (default "offer.json")
//   signer   the vendor's signer ID; if set, an offer signed by any other key is refused
//   relay    the Accord relay (default: the public demo relay)
//   join     the buyer's join page (default: the Accord household site's /join)
//   demo     present: Join opens a demo group with simulated members, which the visitor
//            completes, instead of the real basket. Give it that group's size (demo="59")
//            to show the basket as the visitor will find it, labelled as simulated
//   crowd    present: draw one figure per place up to the last tier (200 at most), not a bar
//   chart    present: also draw joins over time
//   one, many   what one buyer is called (default "person", "people")
//   locale   for numbers, money and dates (default: the page's lang)
//
// Style it with CSS custom properties on the element: --cc-accent, --cc-on-accent, --cc-ink,
// --cc-muted, --cc-line, --cc-card, --cc-good, --cc-font, --cc-radius.

import { DEFAULT_JOIN, DEFAULT_RELAY, basketView, demoSummary, joinUrl, joinsOverTime, readBasket } from "./basket.js";

const REFRESH_MS = 30_000;
const CROWD_MAX = 200;
const CROWD_COLUMNS = 20;
const SVG = "http://www.w3.org/2000/svg";

// Internal custom properties are named --cc_* so a page that sets --cc-line: var(--line) (its
// own --line) can't create a cycle with them.
const STYLE = `
:host { display: block; font: 1rem/1.5 var(--cc-font, system-ui, sans-serif); color: var(--cc-ink, #14222e);
  --cc_a: var(--cc-accent, #0a6c84); --cc_on_a: var(--cc-on-accent, #fff); --cc_muted: var(--cc-muted, #4c6070);
  --cc_line: var(--cc-line, #c9d5dd); --cc_card: var(--cc-card, #fff); --cc_good: var(--cc-good, #17703f); --cc_r: var(--cc-radius, .6rem) }
@media (prefers-color-scheme: dark) { :host(:not([theme="light"])) { color: var(--cc-ink, #eaf4fa); --cc_a: var(--cc-accent, #8beefa);
  --cc_on_a: var(--cc-on-accent, #05202d); --cc_muted: var(--cc-muted, #b5c7d4); --cc_line: var(--cc-line, #35576f);
  --cc_card: var(--cc-card, #0d2438); --cc_good: var(--cc-good, #5fd69b) } }
:host([theme="dark"]) { color: var(--cc-ink, #eaf4fa); --cc_a: var(--cc-accent, #8beefa); --cc_on_a: var(--cc-on-accent, #05202d);
  --cc_muted: var(--cc-muted, #b5c7d4); --cc_line: var(--cc-line, #35576f); --cc_card: var(--cc-card, #0d2438); --cc_good: var(--cc-good, #5fd69b) }
.card { background: var(--cc_card); border: 1px solid var(--cc_line); border-radius: var(--cc_r); padding: clamp(1rem, 4vw, 1.5rem); overflow-wrap: anywhere }
.kicker { margin: 0; color: var(--cc_muted); font-size: .85rem; letter-spacing: .02em }
h3 { margin: .15rem 0 .2rem; font-size: 1.25rem; line-height: 1.25 }
.from { margin: 0 0 1rem; color: var(--cc_muted) }
.price { margin: 0; font-size: clamp(1.8rem, 6vw, 2.4rem); font-weight: 700; line-height: 1.1 }
.price small { font-size: 1rem; font-weight: 450; color: var(--cc_muted) }
.count { margin: .4rem 0 .6rem }
.bar { position: relative; height: .7rem; border-radius: 1rem; background: color-mix(in srgb, var(--cc_line) 60%, transparent); overflow: hidden }
.bar > span { position: absolute; inset: 0 auto 0 0; background: var(--cc_a); border-radius: inherit; transition: width .4s }
@media (prefers-reduced-motion: reduce) { .bar > span { transition: none } }
.crowd { margin: .2rem 0 0 }
.crowd .in { fill: var(--cc_a) } .crowd .free { fill: none; stroke: var(--cc_muted); stroke-width: 1; opacity: .55 }
.crowd .you { fill: none; stroke: var(--cc_a); stroke-width: 1.6; stroke-dasharray: 2.4 1.8 }
ul { list-style: none; margin: 1rem 0; padding: 0; display: grid; gap: .4rem }
li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .2rem 1rem; padding: .55rem .7rem; border: 1px solid var(--cc_line); border-radius: calc(var(--cc_r) * .7) }
li b { font-size: 1.05rem }
li .state { color: var(--cc_muted); font-size: .9rem }
li.reached { border-color: var(--cc_good) }
li.reached .state { color: var(--cc_good); font-weight: 600 }
.next { margin: 0 0 1rem; font-weight: 600 }
.join { display: inline-block; background: var(--cc_a); color: var(--cc_on_a); text-decoration: none; font-weight: 650;
  padding: .75rem 1.3rem; border-radius: calc(var(--cc_r) * .7) }
.join:focus-visible, a:focus-visible { outline: 3px solid var(--cc_a); outline-offset: 3px }
.note, .meta { color: var(--cc_muted); font-size: .85rem; margin: .7rem 0 0 }
.meta a { color: inherit }
.problem { color: var(--cc-bad, #b3261e); font-weight: 600 }
svg { display: block; width: 100%; height: auto; margin: 1rem 0 0 }
svg .axis { stroke: var(--cc_line) } svg .line { stroke: var(--cc_a); fill: none; stroke-width: 2.5 }
svg .goal { stroke: var(--cc_muted); stroke-dasharray: 4 4 } svg text { fill: var(--cc_muted); font-size: 11px }
`;

function node(tag, attributes, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value == null || value === false) continue;
    if (name === "text") element.textContent = value;
    else element.setAttribute(name, value === true ? "" : value);
  }
  element.append(...children.filter((child) => child != null));
  return element;
}

function svg(tag, attributes = {}) {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

export class CrowdCheckout extends HTMLElement {
  static observedAttributes = ["offer", "signer", "relay", "join", "demo", "crowd", "chart", "one", "many", "locale"];

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    this.body = node("div", { class: "card", part: "card", "aria-live": "polite", "aria-busy": "true" },
      node("p", { class: "kicker", text: "Group offer" }), node("p", { text: "Loading…" }));
    this.root.append(style, this.body);
  }

  connectedCallback() {
    this.started = true;
    this.load();
    this.timer = setInterval(() => { if (document.visibilityState === "visible") this.load(); }, REFRESH_MS);
  }

  disconnectedCallback() {
    this.started = false;
    clearInterval(this.timer);
  }

  attributeChangedCallback(_name, before, after) {
    // Attributes present at upgrade also arrive here; only later changes need a reload.
    if (this.started && this.isConnected && before !== after) this.load();
  }

  get locale() {
    return this.getAttribute("locale") || document.documentElement.lang || "en-GB";
  }

  /** Read the offer and the basket again and redraw. Resolves to the state drawn. */
  async load() {
    const run = (this.run = (this.run || 0) + 1);
    let state;
    try {
      state = await readBasket({
        offerUrl: new URL(this.getAttribute("offer") || "offer.json", document.baseURI).toString(),
        relay: this.getAttribute("relay") || DEFAULT_RELAY,
        signer: this.getAttribute("signer") || undefined,
      });
    } catch (error) {
      state = { error };
    }
    if (run !== this.run) return this.state;
    this.state = state;
    this.draw(state);
    this.dispatchEvent(new CustomEvent("crowd-checkout:update", { bubbles: true, composed: true,
      detail: state.error || !state.check?.ok ? { ok: false } : { ok: true, ...basketView(state.offer, this.summaryFor(state)) } }));
    return state;
  }

  /** How many simulated members the page says the demo group starts with, or null. */
  get demoSize() {
    const size = this.getAttribute("demo");
    return size && /^[1-9]\d{0,2}$/.test(size) ? Number(size) : null;
  }

  summaryFor(state) {
    return this.demoSize ? demoSummary(state.offer, this.demoSize) : state.summary;
  }

  draw(state) {
    const money = (minor, currency) => new Intl.NumberFormat(this.locale, { style: "currency", currency,
      currencyDisplay: "narrowSymbol", minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(minor / 100);
    const date = (ms) => new Intl.DateTimeFormat(this.locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(ms));
    const one = this.getAttribute("one") || "person";
    const many = this.getAttribute("many") || "people";
    const people = (n) => `${new Intl.NumberFormat(this.locale).format(n)} ${n === 1 ? one : many}`;
    this.body.setAttribute("aria-busy", "false");

    if (state.error) {
      this.body.replaceChildren(node("p", { class: "kicker", text: "Group offer" }),
        node("p", { class: "problem", text: `This group offer could not be shown: ${state.error.message}.` }));
      return;
    }
    const { offer, check } = state;
    if (!check.ok) {
      this.body.replaceChildren(node("p", { class: "kicker", text: "Group offer" }),
        node("p", { class: "problem", text: `This offer failed its signature check (${check.problem}), so it can't be joined here.` }));
      return;
    }

    const view = basketView(offer, this.summaryFor(state));
    const simulated = this.demoSize;
    const goal = view.next ?? view.tiers.at(-1);
    const shownPrice = view.price ?? view.tiers[0].price_minor;
    const demo = this.hasAttribute("demo");
    const parts = [
      node("p", { class: "kicker", text: `${simulated ? "Demo group" : "Group offer"} · signature checked in your browser` }),
      node("h3", { text: offer.package.description }),
      node("p", { class: "from", text: `from ${offer.supplier.name}` }),
      node("p", { class: "price" }, money(shownPrice, offer.currency), node("small", { text: ` per ${one}${view.price ? "" : `, once ${view.tiers[0].min_group} join`}` })),
    ];

    if (!view.open) {
      parts.push(node("p", { class: "count", text: state.groupError
        ? "The group's progress can't be read right now. The offer above is still checked."
        : "The group hasn't opened yet." }));
    } else {
      const places = view.tiers.at(-1).min_group;
      parts.push(node("p", { class: "count", text: simulated
        ? `${simulated} simulated ${simulated === 1 ? one : many} joined so far` : `${people(view.count)} joined so far` }));
      if (this.hasAttribute("crowd") && places <= CROWD_MAX) {
        parts.push(this.crowd(view.count, places));
      } else {
        const bar = node("span");
        bar.style.width = `${Math.min(100, (view.count / goal.min_group) * 100)}%`;
        parts.push(node("div", { class: "bar", role: "img", "aria-label": `${view.count} of ${goal.min_group}` }, bar));
      }
    }

    parts.push(node("ul", { "aria-label": "Price tiers" }, ...view.tiers.map((tier) => node("li", { class: tier.reached ? "reached" : null },
      node("span", null, node("b", { text: money(tier.price_minor, offer.currency) }), ` each at ${tier.min_group}+`),
      node("span", { class: "state", text: !view.open ? "" : tier.reached ? "Reached" : `Needs ${tier.need} more` })))));

    if (view.settlement) {
      parts.push(node("p", { class: "next", text: view.settlement.outcome === "SETTLED"
        ? `Closed: ${people(view.settlement.size)} at ${money(view.settlement.price_minor, offer.currency)} each.`
        : "Closed without a deal. Nobody is committed." }));
    } else if (view.closed) {
      parts.push(node("p", { class: "next", text: "This offer has closed." }));
    } else {
      if (view.open && view.next) {
        const saving = view.price ? view.price - view.next.price_minor : null;
        parts.push(node("p", { class: "next", text: saving
          ? `${view.next.need} more and everyone pays ${money(saving, offer.currency)} less.`
          : `${view.next.need} more and the deal is on at ${money(view.next.price_minor, offer.currency)} each.` }));
      }
      parts.push(node("a", { class: "join", part: "join", href: joinUrl(this.getAttribute("join") || DEFAULT_JOIN,
        { offer_id: offer.offer_id, hash: check.hash, demo }), text: simulated ? `Join as number ${simulated + 1}` : demo ? "Try joining (demo group)" : "Join the group" }));
      parts.push(node("p", { class: "note", text: `Nobody pays unless at least ${offer.min_group} join by ${date(view.closesAt)}. ` +
        "You choose the most you'd pay on your own page; this site never sees it." }));
    }

    if (this.hasAttribute("chart") && !simulated && state.log && joinsOverTime(state.log).length) parts.push(this.chart(joinsOverTime(state.log), goal.min_group));

    const meta = node("p", { class: "meta" }, `Offer ${offer.offer_id} · hash ${check.hash.slice(0, 12)}…`);
    if (state.logUrl) meta.append(" · ", node("a", { href: state.logUrl, text: simulated ? "the real group's public record" : "public record" }));
    parts.push(meta);
    this.body.replaceChildren(...parts);
  }

  /** One figure per place up to the last tier: joined, the next one to join, and still free. */
  crowd(count, places) {
    const cell = 16, row = 21, columns = Math.min(CROWD_COLUMNS, places);
    const figure = svg("svg", { class: "crowd", viewBox: `0 0 ${columns * cell} ${Math.ceil(places / columns) * row}`, role: "img",
      "aria-label": `${Math.min(count, places)} of ${places} places taken` });
    for (let i = 0; i < places; i++) {
      const x = (i % columns) * cell + cell / 2, y = Math.floor(i / columns) * row;
      figure.append(svg("path", { class: i < count ? "in" : i === count ? "you" : "free",
        d: `M${x - 3.4} ${y + 5.2}a3.4 3.4 0 1 0 6.8 0a3.4 3.4 0 1 0 -6.8 0z M${x - 6} ${y + 18}v-2.2a6 5.8 0 0 1 12 0v2.2z` }));
    }
    return figure;
  }

  /** Joins over time as a step line, with the next tier's size as a dashed goal. */
  chart(points, goal) {
    const width = 320, height = 120, pad = 18;
    const figure = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img",
      "aria-label": points.length ? `Joins over time: ${points.at(-1).count} so far, goal ${goal}` : "No joins yet" });
    const top = Math.max(goal, ...points.map((point) => point.count));
    const y = (n) => height - pad - (n / top) * (height - 2 * pad);
    figure.append(svg("line", { class: "axis", x1: pad, x2: width - pad, y1: height - pad, y2: height - pad }),
      svg("line", { class: "goal", x1: pad, x2: width - pad, y1: y(goal), y2: y(goal) }));
    const label = svg("text", { x: pad, y: y(goal) - 4 });
    label.textContent = `${goal}`;
    figure.append(label);
    if (points.length) {
      const start = points[0].at, end = Math.max(Date.now(), start + 1);
      const x = (at) => pad + ((at - start) / (end - start)) * (width - 2 * pad);
      let d = `M ${x(start)} ${y(0)}`;
      for (const point of points) d += ` H ${x(point.at).toFixed(1)} V ${y(point.count).toFixed(1)}`;
      d += ` H ${width - pad}`;
      figure.append(svg("path", { class: "line", d }));
    }
    return figure;
  }
}

if (!customElements.get("crowd-checkout")) customElements.define("crowd-checkout", CrowdCheckout);
