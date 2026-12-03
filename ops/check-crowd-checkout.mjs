// CrowdCheckout end to end, in headless Chrome, under the production security headers:
//
//   1. Two-line install: the venue example (a plain page, no agent) shows its signed offer,
//      checked in the browser, with tiers, a countdown note and a Join link.
//   2. A tampered offer.json is refused in the widget, with no Join link.
//   3. The buyer's join page checks the offer itself; a link whose hash doesn't match is refused.
//   4. Joining sends only a tier price: the private limit appears in no request from either page.
//   5. The visitor tips the demo group from 59 to 60; it settles at £95 with them included,
//      and the verifier recomputes the same result from the public log.
//
// Usage (repo root, Node 22, Chrome; set CHROME_PATH outside Windows):
//   node ops/check-crowd-checkout.mjs [--relay URL]
// The default relay is the deployed one. --relay points the staged copies at another (such as
// `wrangler dev` on http://127.0.0.1:8787/v0); the source folders are never modified.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { serveStaged } from "./serve-staged.mjs";
import { waitForDevToolsPort } from "./chrome-port.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "ops", ".dist");
const LIVE_RELAY = "https://accord-relay.accord-relay.workers.dev";
const at = process.argv.indexOf("--relay");
const RELAY = (at > 0 ? process.argv[at + 1] : `${LIVE_RELAY}/v0`).replace(/\/$/, "");
const RELAY_ORIGIN = new URL(RELAY).origin;
const HOUSEHOLD = "http://127.0.0.1:8081";   // an origin the relay accepts writes from
const VENUE = "http://localhost:8086";
const TAMPERED = "http://localhost:8087";
// The private limit typed on the join page. It must never appear in any request.
const LIMIT = "137.13";
const LIMIT_MINOR = "13713";

let step = 0;
const ok = (message) => console.log(`ok ${++step} - ${message}`);

// ---- Fixtures --------------------------------------------------------------------------

async function stage(site, project, ...flags) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "ops", "deploy.mjs"), site, project, "--dry-run", ...flags], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return path.join(DIST, project);
}

async function rewrite(file, pairs) {
  let text = await readFile(file, "utf8");
  for (const [from, to] of pairs) text = text.split(from).join(to);
  await writeFile(file, text);
}

async function fixtures() {
  const venue = await stage("sites/suppliers/venue", "crowd-venue", "--plain");
  const household = await stage("sites/household", "crowd-household", "--local");
  const relayPairs = RELAY_ORIGIN === LIVE_RELAY ? [] : [[`${LIVE_RELAY}/v0`, RELAY], [LIVE_RELAY, RELAY_ORIGIN]];
  // The element's attributes are the vendor's to set: point Join at the local household.
  await rewrite(path.join(venue, "index.html"), [[' demo="59" crowd>', ` demo="59" crowd join="${HOUSEHOLD}/join" relay="${RELAY}">`]]);
  await rewrite(path.join(venue, "_headers"), relayPairs);
  for (const file of ["join.js", "join.html", "verify.js", "verify.html", "_headers"]) await rewrite(path.join(household, file), relayPairs);
  const tampered = path.join(DIST, "crowd-venue-tampered");
  await rm(tampered, { recursive: true, force: true });
  await cp(venue, tampered, { recursive: true });
  const offer = JSON.parse(await readFile(path.join(tampered, "offer.json"), "utf8"));
  offer.tiers[1].price_minor = 100;
  await writeFile(path.join(tampered, "offer.json"), JSON.stringify(offer, null, 2));
  return { venue, household, tampered };
}

// ---- Browser ---------------------------------------------------------------------------

class Chrome {
  async start() {
    this.profile = await mkdtemp(path.join(os.tmpdir(), "accord-checkout-"));
    this.proc = spawn(process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
      ["--headless", "--no-first-run", "--disable-extensions", "--remote-debugging-port=0", `--user-data-dir=${this.profile}`, "about:blank"],
      { stdio: "ignore", windowsHide: true });
    const port = await waitForDevToolsPort(this.profile, this.proc);
    const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    this.ws = new WebSocket(webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = reject; });
    this.seq = 0;
    this.waiting = new Map();
    this.requests = [];
    this.problems = [];
    this.ws.onmessage = ({ data }) => this.onMessage(JSON.parse(data));
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank" });
    this.page = (await this.send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    for (const domain of ["Network", "Runtime", "Page", "Log"]) await this.send(`${domain}.enable`, {}, this.page);
  }

  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  onMessage(m) {
    if (m.id && this.waiting.has(m.id)) {
      this.waiting.get(m.id)(m);
      this.waiting.delete(m.id);
    } else if (m.method === "Network.requestWillBeSent") {
      const r = m.params.request;
      this.requests.push({ page: m.params.documentURL, url: r.url, headers: JSON.stringify(r.headers), body: r.postData || "" });
    } else if (m.method === "Runtime.exceptionThrown") {
      this.problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    } else if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && /Content Security Policy/.test(m.params.entry.text)) {
      this.problems.push(m.params.entry.text);
    }
  }

  async go(url) {
    await this.send("Page.navigate", { url }, this.page);
    await pause(300);
  }

  async evaluate(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, this.page);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }

  async until(expression, label, ms = 30000) {
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (await this.evaluate(expression).catch(() => false)) return;
      await pause(200);
    }
    throw new Error(`Timed out waiting for ${label}`);
  }

  stop() {
    try { this.ws.close(); } catch {}
    this.proc.kill();
  }
}

// ---- Checks ----------------------------------------------------------------------------

const card = "document.querySelector('crowd-checkout')?.shadowRoot?.querySelector('.card')?.innerText || ''";
const joinHref = "document.querySelector('crowd-checkout')?.shadowRoot?.querySelector('a.join')?.href || ''";
const text = (id) => `document.getElementById('${id}')?.innerText || ''`;

const { venue, household, tampered } = await fixtures();
const servers = await Promise.all([serveStaged(venue, 8086, "localhost"), serveStaged(tampered, 8087, "localhost"), serveStaged(household, 8081, "127.0.0.1")]);
const chrome = new Chrome();
try {
  await chrome.start();

  await chrome.go(`${VENUE}/`);
  await chrome.until(`(${card}).includes('signature checked')`, "the venue basket");
  const shown = await chrome.evaluate(card);
  for (const part of ["Larkspur Hall (simulated)", "£120 each at 40+", "£95 each at 60+", "59 simulated people", "1 more and everyone pays £25 less", "Nobody pays unless at least 40 join"]) assert.ok(shown.includes(part), `basket shows "${part}"`);
  const link = new URL(await chrome.evaluate(joinHref));
  assert.equal(link.origin + link.pathname, `${HOUSEHOLD}/join`);
  assert.deepEqual([...link.searchParams.keys()].sort(), ["demo", "h", "offer"]);
  assert.equal(link.searchParams.get("offer"), "offer-venue-0001");
  const venueRequests = chrome.requests.filter((r) => r.page.startsWith(VENUE));
  assert.ok(venueRequests.every((r) => r.url.startsWith(VENUE) || r.url.startsWith(RELAY)), "the venue page talks only to its own origin and the relay");
  assert.ok(venueRequests.every((r) => !r.body), "the venue page sends nothing (GET only)");
  ok("two-line install: the venue page shows the signed offer, checked in the browser, and links to the buyer's page");

  await chrome.go(`${TAMPERED}/`);
  await chrome.until(`(${card}).includes('failed its signature check')`, "the tampered offer to be refused");
  assert.equal(await chrome.evaluate(joinHref), "");
  ok("a tampered offer.json is refused in the widget, with no Join link");

  const wrong = new URL(link);
  wrong.searchParams.set("h", "A".repeat(43));
  await chrome.go(wrong.toString());
  await chrome.until(`(${text("status")}).includes('does not match')`, "a mismatched hash to be refused");
  assert.equal(await chrome.evaluate("document.getElementById('choose-section').hidden"), true);
  ok("the join page refuses a link whose hash doesn't match the offer it reads");

  chrome.requests.length = 0;
  await chrome.go(link.toString());
  await chrome.until("!document.getElementById('choose-section').hidden", "the join form");
  assert.match(await chrome.evaluate(text("offer-kicker")), /59 simulated members/);
  await chrome.evaluate(`(() => { const c = document.getElementById('ceiling'); c.value = '${LIMIT}'; c.dispatchEvent(new Event('input')); })()`);
  assert.match(await chrome.evaluate(text("preview")), /up to £120 each/);
  await chrome.evaluate("document.getElementById('join').click()");
  await chrome.until("!document.getElementById('joined-section').hidden", "the join to be acknowledged");
  const writes = chrome.requests.filter((r) => r.body);
  assert.ok(writes.some((r) => r.body.includes('"max_price_minor":12000')), "the approval carries the tier price");
  for (const r of chrome.requests) {
    for (const leak of [LIMIT, LIMIT_MINOR]) {
      assert.ok(!r.url.includes(leak) && !r.headers.includes(leak) && !r.body.includes(leak), `the private limit leaked in a request to ${r.url}`);
    }
  }
  ok(`joining sent only the tier price (£120); the private limit (£${LIMIT}) is in none of ${chrome.requests.length} requests`);

  // The page refreshes the group after joining; its buttons are live again once that is done.
  await chrome.until("!document.getElementById('close').hidden && !document.getElementById('close').disabled", "the close button");
  await chrome.evaluate("document.getElementById('close').click()");
  await chrome.until("!document.getElementById('result').hidden", "the demo group to settle").catch(async (error) => {
    throw new Error(`${error.message} (page status: ${await chrome.evaluate(text("status"))})`);
  });
  assert.match(await chrome.evaluate(text("result-text")), /60 people at £95 each\. You are in it\./);
  const verifier = await chrome.evaluate("document.getElementById('verify-link').href");
  await chrome.go(verifier);
  await chrome.until("(document.querySelector('.verdict')?.textContent || '').startsWith('Verified')", "the verifier", 45000);
  assert.match(await chrome.evaluate("document.querySelector('.verdict').textContent"), /Recomputed 60 people at £95/);
  ok("the visitor tipped the group to 60; it settled at £95 with them in it, and the verifier recomputes it");

  assert.deepEqual(chrome.problems, [], "no script errors or CSP violations");
  ok("no script errors or CSP violations on any page");
  console.log(`\nAll ${step} CrowdCheckout checks passed against ${RELAY}`);
} finally {
  chrome.stop();
  for (const server of servers) server.close();
}
