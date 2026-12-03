// Check the settlement verifier page end to end in headless Chrome, against the live relay:
//   - "Create and settle a demo street" produces a street whose 9 checks all pass and whose
//     recomputed result matches the relay's signed settlement;
//   - each local tamper (lower a price, inflate the result, hide an approval) fails
//     verification, and "Restore" verifies again;
//   - a shared ?coalition=<id> link re-verifies the same street on a fresh load, shows the
//     full offer hash computed in the page, and compares a receipt's ?h= in full;
//   - the broadband example gives no deal for 38 homes and 40 homes at £28 for 40;
//   - the animated settlement scan, evidence chain and what-if lab end in the same results;
//   - no CSP violations or page errors.
//
// Usage (repo root, Node 22, Chrome; set CHROME_PATH outside Windows):
//   node ops/check-verify.mjs                 the deployed site (https://accord-household.pages.dev)
//   node ops/check-verify.mjs --local         this checkout, staged with production headers on
//                                             http://127.0.0.1:8081 (an origin the relay allows)
// Creates one demo street on the relay per run.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { serveStaged } from "./serve-staged.mjs";
import { waitForDevToolsPort } from "./chrome-port.mjs";
import { offerHash } from "../packages/accord-core/src/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const local = process.argv.includes("--local");
let server;
let base = "https://accord-household.pages.dev";
if (local) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "ops", "deploy.mjs"), "sites/household", "accord-household", "--dry-run", "--local", "--allow-dirty"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  server = await serveStaged(path.join(ROOT, "ops", ".dist", "accord-household"), 8081, "127.0.0.1");
  base = "http://127.0.0.1:8081";
}

// ---- Headless Chrome over the DevTools protocol -----------------------------------

const profile = await mkdtemp(path.join(os.tmpdir(), "accord-verify-"));
const chrome = spawn(process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless", "--no-first-run", "--disable-extensions", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
  { stdio: "ignore", windowsHide: true });

const devPort = await waitForDevToolsPort(profile, chrome);
const tab = (await (await fetch(`http://127.0.0.1:${devPort}/json/list`)).json()).find((t) => t.type === "page");
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let seq = 0;
const waiting = new Map();
const problems = [];
ws.onmessage = ({ data }) => {
  const m = JSON.parse(data);
  if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  const entry = m.method === "Log.entryAdded" ? m.params.entry : null;
  // Chrome requests /favicon.ico on its own; the local static server 404s it, Pages doesn't.
  if (entry && (entry.level === "error" || /Content Security Policy/i.test(entry.text)) && !/\/favicon\.ico$/.test(entry.url || "")) {
    problems.push(entry.text + (entry.url ? ` (${entry.url})` : ""));
  }
  if (m.method === "Runtime.exceptionThrown") problems.push(m.params.exceptionDetails.text);
};
const cdp = (method, params = {}) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.result?.value;

/** Poll a page expression until it returns a truthy value (or time out with null). */
async function until(expression, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(250)) {
    const value = await evaluate(expression);
    if (value) return value;
  }
  return null;
}

const STATE = (target) => `(() => {
  // The main report shows its verdict and checks above the tamper buttons, in #report-head.
  const root = document.getElementById(${JSON.stringify(target + "-head")}) || document.getElementById(${JSON.stringify(target)});
  const v = root.querySelector('.verdict');
  if (!v || document.querySelector('button:disabled')) return null;
  return { verdict: v.textContent, pass: v.classList.contains('pass'),
    checks: root.querySelectorAll('.checks li').length,
    failed: [...root.querySelectorAll('.checks li.fail')].map(li => li.textContent),
    stale: v.dataset.stale === '1' };
})()`;

/** Click a button and wait for the report in `target` to be re-rendered (a new verdict element). */
async function clickAndRead(selector, target) {
  await evaluate(`(document.querySelector('#${target}-head .verdict') || document.querySelector('#${target} .verdict'))?.setAttribute('data-stale', '1')`);
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  return until(`(() => { const s = ${STATE(target)}; return s && !s.stale ? s : null; })()`);
}

/** Wait for a report's settlement scan to finish playing, then read its final state. */
const SCAN = (target) => until(`(() => {
  const scan = document.querySelector('#${target} .scan');
  if (!scan || scan.dataset.playing !== '0' || scan.dataset.phase !== 'verdict') return null;
  const dots = (cls) => scan.querySelectorAll('.scan-dots .scan-dot' + cls).length;
  return { outcome: scan.dataset.outcome, size: scan.dataset.size, locked: dots('.is-locked'),
    missing: dots('.is-missing'), rejected: dots('.is-rejected'),
    links: [...document.querySelectorAll('#${target} .ev-link')].map((l) => l.dataset.ok).join('') };
})()`, 15000);

let failed = false;
const check = (ok, msg, detail) => {
  console.log(`${ok ? "ok" : "not ok"} - ${msg}`);
  if (!ok) {
    failed = true;
    if (detail) console.log("    " + JSON.stringify(detail));
    // In GitHub Actions, also raise an annotation: annotations are readable through the public
    // API without signing in, unlike job logs.
    if (process.env.GITHUB_ACTIONS) {
      const text = `${msg}${detail ? ` :: ${JSON.stringify(detail)}` : ""}`.slice(0, 900).replace(/%/g, "%25").replace(/\r?\n/g, "%0A");
      console.log(`::error title=check-verify (${base})::${text}`);
    }
  }
};

try {
  await cdp("Log.enable");
  await cdp("Runtime.enable");
  await cdp("Page.enable");

  await cdp("Page.navigate", { url: `${base}/verify` });
  check(Boolean(await until(`document.getElementById('create') && document.readyState === 'complete'`)), `verify page loads from ${base}`);

  // 0. With no street in the address, a street the relay settled earlier verifies on its own.
  const sample = await until(`(() => { const s = ${STATE("report")}; return s && !document.getElementById('create').disabled ? s : null; })()`);
  check(sample?.pass === true && sample.checks === 9 && /Verified\. Recomputed 20 households at £8,500/.test(sample.verdict || ""),
    "the example street verifies on load, before any click: 20 households at £8,500", sample);

  // 0a. That street already sits at the best tier, so inflating it must claim more than is real.
  const sampleInflated = await clickAndRead('[data-tamper="settlement"]', "report");
  check(sampleInflated?.pass === false && sampleInflated.failed.length === 2 &&
    /edited result claims “21 households at £8,500”, but the signed records give 20 households at £8,500/.test(sampleInflated.verdict),
    "tamper: inflating the example street, already at the best tier, is caught too", sampleInflated);

  // 1. A fresh demo street, settled by the relay, verifies.
  const fresh = await clickAndRead("#create", "report");
  check(fresh?.pass === true && fresh.checks === 9 && fresh.failed.length === 0,
    "fresh demo street: all 9 checks pass", fresh);
  check(/Verified\. Recomputed 19 households at £8,900/.test(fresh?.verdict || ""),
    "recomputed result matches the relay: 19 households at £8,900", fresh?.verdict);
  const freshScan = await SCAN("report");
  check(freshScan?.outcome === "SETTLED" && freshScan.size === "19" && freshScan.locked === 19 && freshScan.links === "11",
    "scan locks the same 19 households, and every evidence link holds", freshScan);
  const url = await evaluate("location.href");
  check(/[?&]coalition=demo-[A-Za-z0-9-]+/.test(url), "the page URL names the coalition, so it can be shared", url);

  // 2. Each tamper fails, for the right reason.
  const price = await clickAndRead('[data-tamper="price"]', "report");
  check(price?.pass === false &&
    price.failed.some((t) => /invalid signature/.test(t)) &&
    price.failed.some((t) => /acknowledgement/.test(t)) &&
    price.failed.some((t) => /differs from the published settlement/.test(t)),
    "tamper: a lowered approval price breaks its signature and ack, and the result changes", price);
  const priceScan = await SCAN("report");
  check(priceScan?.locked === 18 && priceScan.rejected === 1 && priceScan.links === "00",
    "tamper view: the altered approval can't count, 18 lock, both evidence links break", priceScan);

  const inflated = await clickAndRead('[data-tamper="settlement"]', "report");
  check(inflated?.pass === false &&
    inflated.failed.some((t) => /Settlement signature does not verify/.test(t)) &&
    inflated.failed.some((t) => /differs/.test(t)),
    "tamper: an inflated published result fails the relay's signature", inflated);

  const omitted = await clickAndRead('[data-tamper="omit"]', "report");
  check(omitted?.pass === false && omitted.failed.length === 1 && /differs/.test(omitted.failed[0]),
    "tamper: a hidden approval leaves every signature valid but the result no longer matches", omitted);
  const omitScan = await SCAN("report");
  check(omitScan?.missing === 1 && omitScan.locked === 18 && omitScan.links === "10",
    "tamper view: the hidden approval shows as missing; only the inputs link breaks", omitScan);

  const restored = await clickAndRead("#restore", "report");
  check(restored?.pass === true && restored.failed.length === 0, "restore: the published records verify again", restored);

  // 3. The shared link re-verifies the same street on a fresh load.
  await cdp("Page.navigate", { url });
  const shared = await until(STATE("report"));
  check(shared?.pass === true && shared.checks === 9, "shared ?coalition= link verifies the same street on a fresh load", shared);

  // 3a. Offer identity (R10): the page computes the full offer hash itself, and a receipt
  // link carrying the approved hash (?h=) is compared in full.
  const signedOffer = JSON.parse(await readFile(path.join(ROOT, "protocol", "examples", "offer-supplier-a.signed.json"), "utf8"));
  const expectedHash = await offerHash(signedOffer);
  const shownHash = await evaluate(`document.getElementById('offer-hash').textContent`);
  check(shownHash === expectedHash, "the verifier computes the same full offer hash as the signed offer file", { shownHash, expectedHash });
  const matchFor = async (h) => {
    await cdp("Page.navigate", { url: `${url}&h=${encodeURIComponent(h)}` });
    await until(STATE("report"));
    return until(`(() => { const m = document.getElementById('offer-match'); return m && !m.hidden && m.dataset.match ? m.dataset.match : null; })()`);
  };
  check(await matchFor(expectedHash) === "true", "a fresh tab with the approved hash confirms it's the same offer");
  check(await matchFor(expectedHash.slice(0, 12)) === "false", "a shortened hash is not accepted as a match");

  // 4. Second domain: broadband, signed and settled in the browser.
  // Parts 3–5 sit in the "More scenarios" fold; open it as a reader would.
  await evaluate(`document.getElementById("more-scenarios").open = true`);
  const bb38 = await clickAndRead("#bb-38", "bb-report");
  check(/no deal/i.test(bb38?.verdict || "") && bb38.failed.length === 0, "broadband: 38 homes with conflicting conditions, no deal", bb38);
  const bb40 = await clickAndRead("#bb-40", "bb-report");
  check(/40 households at £28\/month/.test(bb40?.verdict || "") && bb40.failed.length === 0,
    "broadband: 40 homes settle at £28/month", bb40);
  const bbScan = await SCAN("bb-report");
  check(bbScan?.outcome === "SETTLED" && bbScan.locked === 40, "broadband scan: all 40 lock at £28", bbScan);

  // 5. What-if lab: the frozen worked example (5 of 19 only accept £8,500) is no deal.
  await evaluate(`[...document.querySelectorAll('#lab-presets button')].find((b) => b.textContent.startsWith('Five')).click()`);
  const lab = await until(`/no deal/i.test(document.getElementById('lab-result').textContent) && document.getElementById('lab-result').textContent`);
  check(Boolean(lab), "what-if lab: five households holding out for £8,500 means no deal", lab);

  // 5. What happens when the deal changes: the same 20 neighbours, three situations.
  const all20 = await clickAndRead("#sc-all", "sc-report");
  check(/20 households at £8,500/.test(all20?.verdict || "") && all20.failed.length === 0,
    "deal changes: all 20 approve, 20 settle at £8,500", all20);
  const withdrawn = await clickAndRead("#sc-withdraw", "sc-report");
  check(/no deal/i.test(withdrawn?.verdict || "") && withdrawn.failed.length === 0,
    "deal changes: one flexible neighbour withdraws, no deal", withdrawn);
  const revised = await clickAndRead("#sc-revise", "sc-report");
  check(/19 households at £8,900/.test(revised?.verdict || "") && revised.failed.length === 0,
    "deal changes: five re-approve at £8,900, 19 settle at £8,900 (latest approval counts)", revised);

  // 6. The fixed signed vectors, run by the browser copy of accord-core in this page.
  const vectors = JSON.parse(await readFile(path.join(ROOT, "packages/accord-core/test/vectors/settlement.json"), "utf8")).cases;
  const browser = await evaluate(`import('./vendor/accord-core/index.js').then(async (core) => {
    const cases = ${JSON.stringify(vectors)};
    const out = [];
    for (const c of cases) {
      const r = await core.verifyAndSettle(c.offer, c.entries);
      const got = { outcome: r.outcome, size: r.size, price_minor: r.price_minor, included: r.included, inputs_hash: r.inputs_hash, rejected: r.rejected };
      out.push(core.canonicalize(got) === core.canonicalize(c.expected) ? null : c.name);
    }
    return out;
  })`);
  const mismatches = (browser || ["(evaluation failed)"]).filter(Boolean);
  check(Array.isArray(browser) && mismatches.length === 0,
    `browser accord-core reproduces all ${vectors.length} signed settlement vectors exactly`, mismatches);

  check(problems.length === 0, "no CSP violations or page errors", problems);
} finally {
  ws.close();
  chrome.kill();
  server?.close();
}

if (failed) {
  console.log("\nFAILED");
  process.exit(1);
}
console.log("\nAll verifier checks passed");
