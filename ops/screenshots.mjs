// Capture the demo's key screens at fixed sizes, by driving the real flow in headless Chrome
// against the live relay. Use it for Devpost images and for before/after shots in UI PRs.
//
// Usage (repo root, Node 22, Chrome; set CHROME_PATH outside Windows):
//   node ops/screenshots.mjs            the deployed site
//   node ops/screenshots.mjs --local    this checkout, staged with production headers on
//                                       http://127.0.0.1:8081 (use this for a branch: the relay
//                                       only accepts writes from the live site and that origin)
//   --sizes desktop,mobile              which viewports (default both)
//   --still                             tick "Pause motion" first, for steady frames
//   --theme light                       the light theme (default: dark)
//   --lang fr                           the language: en, fr, de, pl or es (default: en)
//
// Writes PNGs to ops/.dist/screenshots/<site>-<timestamp>/ (gitignored) and prints the paths.
// Each size creates two demo streets on the relay (the street flow and the verifier).

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { serveStaged } from "./serve-staged.mjs";
import { waitForDevToolsPort } from "./chrome-port.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const local = args.includes("--local");
const still = args.includes("--still");
const theme = args.includes("--theme") ? args[args.indexOf("--theme") + 1] : "dark";
const lang = args.includes("--lang") ? args[args.indexOf("--lang") + 1] : "en";
const sizesArg = args[args.indexOf("--sizes") + 1];
const VIEWPORTS = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false },
  mobile: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
};
const sizes = (args.includes("--sizes") ? sizesArg.split(",") : Object.keys(VIEWPORTS));
for (const s of sizes) assert.ok(VIEWPORTS[s], `unknown size ${s}; use ${Object.keys(VIEWPORTS).join(", ")}`);

let server;
let base = "https://accord-household.pages.dev";
if (local) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "ops", "deploy.mjs"), "sites/household", "accord-household", "--dry-run", "--local", "--allow-dirty"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  server = await serveStaged(path.join(ROOT, "ops", ".dist", "accord-household"), 8081, "127.0.0.1");
  base = "http://127.0.0.1:8081";
}
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outDir = path.join(ROOT, "ops", ".dist", "screenshots", `${local ? "local" : "live"}-${theme}-${lang}-${stamp}`);
await mkdir(outDir, { recursive: true });

// ---- Headless Chrome over the DevTools protocol -----------------------------------

const profile = await mkdtemp(path.join(os.tmpdir(), "accord-shots-"));
const chrome = spawn(process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless", "--no-first-run", "--disable-extensions", "--hide-scrollbars", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
  { stdio: "ignore", windowsHide: true });
const devPort = await waitForDevToolsPort(profile, chrome);
const tab = (await (await fetch(`http://127.0.0.1:${devPort}/json/list`)).json()).find((t) => t.type === "page");
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let seq = 0;
const waiting = new Map();
ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } };
const cdp = (method, params = {}) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.result?.value;
async function until(expression, label, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(200)) {
    const value = await evaluate(expression);
    if (value) return value;
  }
  throw new Error(`timed out waiting for: ${label}`);
}
const visible = (id) => `(() => { const e = document.getElementById(${JSON.stringify(id)}); return e && !e.hidden && e.offsetParent !== null; })()`;
const idle = `!document.querySelector('#home button:disabled, .verify button:disabled')`;
const beat = (id) => `document.body.dataset.beat === ${JSON.stringify(id)}`;
const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const setValue = (id, value) => evaluate(`(() => { const e = document.getElementById(${JSON.stringify(id)});
  e.value = ${JSON.stringify(String(value))}; e.dispatchEvent(new Event('input', {bubbles: true})); e.dispatchEvent(new Event('change', {bubbles: true})); })()`);
/** Scroll an element near the top of the viewport (below the header), then let things settle. */
const show = async (selector, offset = 12) => {
  // The street page scrolls inside its website frame; the verifier scrolls the window.
  await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)});
    const frame = e.closest('#home');
    if (frame) { frame.scrollTop += e.getBoundingClientRect().top - frame.getBoundingClientRect().top - 60; return; }
    // scrollIntoView honours scroll-margin-top, so a heading lands below the verifier's sticky part list.
    e.scrollIntoView({block: 'start'}); })()`);
  await pause(1200);
};
const written = [];
async function shot(name, size) {
  const { data } = (await cdp("Page.captureScreenshot", { format: "png" })).result;
  const file = path.join(outDir, `${name}-${size}.png`);
  await writeFile(file, Buffer.from(data, "base64"));
  written.push(path.relative(ROOT, file));
}
// English strings a page asked for that its language file did not have (see l10n.js).
const untranslated = new Set();
async function noteUntranslated() {
  const seen = await evaluate(`location.protocol.startsWith('http') ? import('./l10n.js').then((m) => [...m.missing]).catch(() => []) : []`);
  for (const text of seen || []) untranslated.add(text);
}
async function open(url) {
  await noteUntranslated();
  await cdp("Page.navigate", { url });
  await until(`document.readyState === 'complete'`, `load ${url}`);
  // The theme and the language are saved choices (theme.js, lang.js). Save them, and load the page again if they were not already on.
  if (await evaluate(`(() => { const on = document.documentElement.dataset.theme === ${JSON.stringify(theme)}; const said = document.documentElement.dataset.lang === ${JSON.stringify(lang)}; localStorage.setItem('accord.theme', ${JSON.stringify(theme)}); localStorage.setItem('accord.lang', ${JSON.stringify(lang)}); return !on || !said; })()`)) {
    await cdp("Page.navigate", { url });
    await until(`document.readyState === 'complete'`, `load ${url}`);
  }
  if (still) await evaluate(`(() => { const p = document.getElementById('pause-scene'); if (p && !p.checked) p.click(); })()`);
}

try {
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  for (const size of sizes) {
    await cdp("Emulation.setDeviceMetricsOverride", VIEWPORTS[size]);

    // Street: 19 → private ceiling vs published terms → 20 → receipt.
    // The board shows one side at a time: the website, or what happened behind it.
    const site = () => click("#view-site");
    /** Step behind the scenes until a given beat is showing. */
    const stepTo = async (id) => {
      for (let i = 0; i < 40 && !(await evaluate(beat(id))); i++) { await click(".xr-continue"); await pause(250); }
      await pause(1300);
    };
    await open(`${base}/street`);
    await until(visible("tour-start"), "street opens with 19 neighbours");
    await pause(1500);
    await shot("01-product-page", size);

    await click("#guide-next"); // what the page did when it opened
    await stepTo("sigs");
    await shot("02-behind-the-page-load", size);

    await site();
    await click("#tour-start");
    await until(visible("ceiling"), "budget step");
    await setValue("ceiling", "9137");
    await click("#ceiling-next");
    await site();
    await until(visible("choices"), "terms step");
    await pause(900);
    await shot("02b-your-terms", size);
    // The page's own default terms: the highest price the budget covers, any group the supplier serves.
    await click("#review");
    await until(visible("preview"), "pledge ready to confirm");
    await pause(900);
    await shot("03-confirm-pledge", size);

    await click("#confirm");
    await until(`document.getElementById('count').textContent.trim() === '20' && ${idle}`, "count reaches 20");
    await stepTo("match");
    await shot("04-behind-the-acknowledgement", size);
    await site();
    await pause(1800); // let the price change settle
    await shot("05-in-the-group", size);

    await click("#approve-next");
    await until(visible("choices"), "approval terms");
    await click("#review");
    await until(visible("preview"), "approval ready to confirm");
    await click("#confirm");
    await until(visible("close"), "approval acknowledged");
    await click("#close");
    await until(visible("receipt"), "signed receipt");
    await click("#verify");
    // The "break it" panel appears once verification has passed, in whatever language the page is in.
    await until(`!document.getElementById('breakit').hidden`, "street verification");
    await stepTo("rule");
    await pause(4500); // let the search finish stepping
    await shot("06-behind-the-settlement-rule", size);
    await site();
    await show("#receipt");
    await shot("07-signed-receipt", size);

    // Verifier, opened from the receipt as a household would: this street's own records all
    // check out, then a tamper fails, then the deal-changes example.
    const ownStreet = await evaluate(`document.getElementById('verify-link').href`);
    await open(ownStreet);
    await until(`document.querySelector('#report-head .verdict.pass') && ${idle}`, "verified street");
    await show("#report-section");
    await shot("08-verify-all-checks-pass", size);

    await click('[data-tamper="price"]');
    await until(`document.querySelector('#report-head .verdict.fail') && ${idle}`, "tamper fails");
    await show("#report-section");
    await shot("09-verify-tamper-fails", size);

    await evaluate(`document.getElementById("more-scenarios").open = true`);
    await click("#sc-withdraw");
    await until(`document.querySelector('#sc-report .verdict') && ${idle}`, "withdrawal example");
    await show("#sc-heading");
    await shot("10-deal-changes-withdrawal", size);
    await noteUntranslated();
  }
} finally {
  ws.close();
  chrome.kill();
  server?.close();
}

console.log(`Wrote ${written.length} screenshots to ${path.relative(ROOT, outDir)}:`);
for (const f of written) console.log(`  ${f}`);
if (untranslated.size) {
  console.log(`
${untranslated.size} strings were shown in English because lang/${lang}.js has no translation for them:`);
  for (const text of untranslated) console.log(`  ${JSON.stringify(text)}`);
}
