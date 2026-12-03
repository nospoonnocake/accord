// CrowdCheckout end to end, in headless Chrome, under the production security headers:
//
//   1. Two-line install: the venue example (a plain page, no agent) shows its signed offer,
//      checked in the browser, with tiers, a countdown note and a Join link.
//   2. A tampered offer.json is refused in the widget, with no Join link.
//   3. The buyer's join page checks the offer itself; a link whose hash doesn't match is refused.
//   4. Joining sends only a tier price: the private limit appears in no request from either page.
//   5. The visitor tips the demo group from 59 to 60; it settles at £95 with them included,
//      and the verifier recomputes the same result from the public log.
//   6. Coming back: if the relay's reply is lost and the tab is closed, reopening the page
//      sends the same signed records, and the buyer is counted once.
//   7. After settlement and after the offer's date, the buyer's place reopens with the result,
//      from this browser's saved copy and from the receipt link in a browser that never joined.
//   8. Changing and leaving: new terms replace the old ones under the same key, a withdrawal
//      takes the buyer out of the count, the price and the result, and joining again uses a new
//      key and counts once. Copies of their old approval, sent by someone else, change nothing.
//   9. Nothing saved in the browser holds the private limit or an extractable key, and a
//      public log without the buyer's acknowledged approval is reported, not shown as a result.
//
// Usage (repo root, Node 22, Chrome; set CHROME_PATH outside Windows):
//   node ops/check-crowd-checkout.mjs [--relay URL]
// With another relay it also joins a real (not demo) basket and comes back through the vendor's link.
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
    this.intercept = null;
    this.ws.onmessage = ({ data }) => this.onMessage(JSON.parse(data));
    await this.open();
  }

  /** Close this tab and open another: in the same browser, or (fresh) one with empty storage. */
  async open({ fresh = false } = {}) {
    const old = this.target;
    const context = fresh ? await this.send("Target.createBrowserContext") : {};
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank", ...context });
    this.target = targetId;
    this.page = (await this.send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
    for (const domain of ["Network", "Runtime", "Page", "Log"]) await this.send(`${domain}.enable`, {}, this.page);
    if (old) await this.send("Target.closeTarget", { targetId: old });
  }

  /** Hand each relay response to handler(event), which returns a CDP command to answer it with. */
  async onRelayResponse(handler) {
    this.intercept = handler;
    if (handler) await this.send("Fetch.enable", { patterns: [{ urlPattern: `${RELAY_ORIGIN}/*`, requestStage: "Response" }] }, this.page);
    else await this.send("Fetch.disable", {}, this.page);
  }

  async answer({ params, sessionId }) {
    const [method, extra] = (await this.intercept?.(params, sessionId)) || ["Fetch.continueRequest", {}];
    await this.send(method, { requestId: params.requestId, ...extra }, sessionId);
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
    } else if (m.method === "Fetch.requestPaused") {
      this.answer(m).catch(() => {});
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

  // ---- Coming back ----

  const joined = "!document.getElementById('joined-section').hidden && !document.getElementById('refresh').disabled";
  const join = async () => {
    await chrome.go(link.toString());
    await chrome.until("!document.getElementById('choose-section').hidden", "the join form");
    await chrome.evaluate(`(() => { const c = document.getElementById('ceiling'); c.value = '${LIMIT}'; c.dispatchEvent(new Event('input')); document.getElementById('join').click(); })()`);
  };

  // The relay stores the approval, but its reply never arrives.
  let lost = 0;
  await chrome.onRelayResponse((event) => event.request.method === "POST" && (event.request.postData || "").includes("accord.approval") && ++lost
    ? ["Fetch.failRequest", { errorReason: "ConnectionReset" }] : null);
  await join();
  await chrome.until(`${joined} && (${text("joined-heading")}) === 'Not confirmed yet'`, "the unconfirmed state");
  assert.equal(lost, 1);
  await chrome.open();
  await chrome.go(`${HOUSEHOLD}/join`);
  await chrome.until("!document.getElementById('saved-section').hidden", "the saved groups");
  const entries = await chrome.evaluate("[...document.querySelectorAll('#saved a')].map((a) => a.href)");
  assert.equal(entries.length, 2, "both demo groups joined here are listed");
  await chrome.go(entries[0]);
  await chrome.until(`${joined} && (${text("joined-heading")}) === "You’re in the group"`, "the reopened group");
  assert.match(await chrome.evaluate(text("joined-check")), /your signed approval is in the group’s public record/);
  assert.match(await chrome.evaluate(text("group-now")), /^60 joined/);
  const receipt = await chrome.evaluate("document.getElementById('receipt-url').value");
  const group = new URL(receipt).searchParams.get("group");
  const buyer = new URL(receipt).searchParams.get("buyer");
  const log = await (await fetch(`${RELAY}/coalitions/${group}/log`)).json();
  assert.equal(log.entries.filter((e) => e.record.signer === buyer).length, 2, "one pledge and one approval from this buyer");
  ok("a lost reply and a closed tab: reopening sent the same records again, and the buyer is counted once");

  const stored = await chrome.evaluate(`(async () => {
    const db = await new Promise((resolve) => { const o = indexedDB.open('accord'); o.onsuccess = () => resolve(o.result); });
    const all = await new Promise((resolve) => { const g = db.transaction('groups').objectStore('groups').getAll(); g.onsuccess = () => resolve(g.result); });
    db.close();
    return { text: JSON.stringify(all) + JSON.stringify({ ...localStorage }), extractable: all.map((g) => g.identity.privateKey.extractable) };
  })()`);
  for (const leak of [LIMIT, LIMIT_MINOR]) assert.ok(!stored.text.includes(leak) && !receipt.includes(leak), "the private limit is not saved or in the receipt link");
  assert.deepEqual(stored.extractable, [false, false]);
  ok("the saved copy and the receipt link hold no private limit, and the saved keys can't be exported");

  await chrome.evaluate("document.getElementById('close').click()");
  await chrome.until("!document.getElementById('result').hidden", "the second group to settle");
  await chrome.open();
  // A month after the offer's date.
  const later = `(() => { const Real = Date, shift = Real.parse('2027-03-01T12:00:00Z') - Real.now(); Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(Real.now() + shift); } static now() { return Real.now() + shift; } }; })()`;
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: later }, chrome.page);
  await chrome.go(receipt);
  await chrome.until("!document.getElementById('result').hidden", "the saved result");
  assert.match(await chrome.evaluate(text("result-text")), /60 people at £95 each\. You are in it\./);
  assert.match(await chrome.evaluate(text("joined-check")), /Worked out again in this browser .* same result/);
  await chrome.open({ fresh: true });
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: later }, chrome.page);
  await chrome.go(receipt);
  await chrome.until("!document.getElementById('result').hidden", "the result from the link alone");
  assert.match(await chrome.evaluate(text("result-text")), /60 people at £95 each\. You are in it\./);
  assert.equal(await chrome.evaluate("document.getElementById('from-link').hidden"), false);
  const unjoined = new URL(receipt);
  unjoined.searchParams.delete("buyer");
  await chrome.go(unjoined.toString());
  await chrome.until(`(${text("status")}).includes('Nobody can join it now')`, "the closed offer");
  assert.equal(await chrome.evaluate("document.getElementById('choose-section').hidden"), true);
  ok("after the offer's date, the result reopens from the saved copy and from the receipt link on a new device");

  // ---- Changing and leaving ----

  const state = (heading) => `${joined} && (${text("joined-heading")}) === "${heading}"`;
  const click = (id) => chrome.evaluate(`document.getElementById('${id}').click()`);
  const setLimit = (pounds) => chrome.evaluate(`(() => { const c = document.getElementById('ceiling'); c.value = '${pounds}'; c.dispatchEvent(new Event('input')); document.getElementById('join').click(); })()`);
  const link60 = async () => new URL(await chrome.evaluate("document.getElementById('receipt-url').value"));
  await chrome.open();
  await join();
  await chrome.until(state("You’re in the group"), "the join before a change");
  const firstKey = (await link60()).searchParams.get("buyer");
  const changing = (await link60()).searchParams.get("group");
  const publicLog = async () => (await (await fetch(`${RELAY}/coalitions/${changing}/log`)).json()).entries;
  const original = (await publicLog()).find((e) => e.record.type === "accord.approval" && e.record.signer === firstKey).record;
  await click("change");
  assert.equal(await chrome.evaluate("document.getElementById('ceiling').value"), "", "the old limit isn't kept on the page");
  await setLimit(99);
  await chrome.until(`${state("You’re in the group")} && (${text("joined-text")}).includes('up to £95')`, "the changed terms");
  assert.equal((await link60()).searchParams.get("buyer"), firstKey, "the same key and receipt link");
  assert.match(await chrome.evaluate(text("group-now")), /^60 joined/);
  ok("changed terms replace the old ones under the same key, and the buyer is still counted once");

  await click("withdraw");
  assert.equal(await chrome.evaluate("document.getElementById('confirm-withdraw').hidden"), false, "withdrawing asks first");
  await click("withdraw-yes");
  await chrome.until(state("You’ve withdrawn"), "the withdrawal");
  assert.match(await chrome.evaluate(text("group-now")), /^59 joined so far: £120 each/);
  assert.match(await chrome.evaluate(text("joined-check")), /your signed withdrawal is in the group’s public record/);
  // Anyone can read the old approval and send it again. The relay already has this one.
  const copy = await fetch(`${RELAY}/coalitions/${changing}/records`, { method: "POST", headers: { "Content-Type": "application/json", Origin: HOUSEHOLD }, body: JSON.stringify({ record: original }) });
  assert.equal((await copy.json()).duplicate, true);
  const leftLink = (await link60()).href;
  await chrome.open({ fresh: true });
  await chrome.go(leftLink);
  await chrome.until(state("You’ve withdrawn"), "the withdrawal from its link on a new device");
  ok("a withdrawal takes the buyer out of the count and the price, and shows from the receipt link too");

  await chrome.open();
  await chrome.go(leftLink);
  await chrome.until(state("You’ve withdrawn"), "the saved withdrawal");
  await click("rejoin");
  await setLimit(LIMIT);
  await chrome.until(state("You’re in the group"), "joining again");
  assert.notEqual((await link60()).searchParams.get("buyer"), firstKey, "a new key");
  assert.match(await chrome.evaluate(text("group-now")), /^60 joined/);
  await chrome.go(leftLink);
  await chrome.until(state("You’re in the group"), "the old link to open the place they have now");
  await click("withdraw");
  await click("withdraw-yes");
  await chrome.until(state("You’ve withdrawn"), "the second withdrawal");
  await click("close");
  await chrome.until("!document.getElementById('result').hidden", "the group to settle without them");
  assert.match(await chrome.evaluate(text("result-text")), /settled without you: 59 people at £120 each/);
  await chrome.go(await chrome.evaluate("document.getElementById('verify-link').href"));
  await chrome.until("(document.querySelector('.verdict')?.textContent || '').startsWith('Verified')", "the verifier on a group with withdrawals", 45000);
  assert.match(await chrome.evaluate("document.querySelector('#report-section').textContent"), /2 people signed withdrawals before the offer closed/);
  ok("joining again uses a new key and counts once; after leaving for good the group settles at 59, and the verifier agrees");

  // A relay that leaves the buyer's acknowledged approval out of its public record.
  await chrome.open();
  await join();
  await chrome.until(`${joined} && (${text("joined-heading")}) === "You’re in the group"`, "the third join");
  const mine = new URL(await chrome.evaluate("document.getElementById('receipt-url').value")).searchParams.get("buyer");
  await chrome.onRelayResponse(async (event, session) => {
    if (!event.request.url.endsWith("/log")) return null;
    const { body, base64Encoded } = await chrome.send("Fetch.getResponseBody", { requestId: event.requestId }, session);
    const published = JSON.parse(base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body);
    published.entries = published.entries.filter((e) => !(e.record.type === "accord.approval" && e.record.signer === mine));
    return ["Fetch.fulfillRequest", { responseCode: 200, responseHeaders: event.responseHeaders.filter((h) => !/^content-(encoding|length)$/i.test(h.name)),
      body: Buffer.from(JSON.stringify(published)).toString("base64") }];
  });
  await chrome.evaluate("document.getElementById('close').click()");
  await chrome.until("!document.getElementById('result').hidden", "the result with a dropped approval");
  assert.match(await chrome.evaluate(text("joined-check")), /Something doesn’t add up\. /);
  assert.match(await chrome.evaluate(text("result-text")), /could not be confirmed/);
  ok("a public record without the buyer's acknowledged approval is reported, and its result isn't shown as theirs");

  // A real basket, not a demo. Never on the deployed relay: its baskets are public and permanent.
  if (RELAY_ORIGIN !== LIVE_RELAY) {
    const offer = JSON.parse(await readFile(path.join(venue, "offer.json"), "utf8"));
    const opened = await fetch(`${RELAY}/baskets`, { method: "POST", headers: { "Content-Type": "application/json", Origin: HOUSEHOLD }, body: JSON.stringify({ offer }) });
    assert.ok(opened.ok, `the basket opens (HTTP ${opened.status})`);
    const before = (await opened.json()).pledges.count;
    link.searchParams.delete("demo");
    await chrome.open();
    await join();
    await chrome.until(`${joined} && (${text("joined-heading")}) === "You’re in the group"`, "joining the basket");
    await chrome.open();
    await chrome.go(link.toString());
    await chrome.until(`${joined} && (${text("joined-heading")}) === "You’re in the group"`, "the vendor's link to reopen the buyer's place");
    assert.match(await chrome.evaluate(text("joined-text")), /The group settles on 31 Jan 2027/);
    assert.equal(await chrome.evaluate("document.getElementById('choose-section').hidden && document.getElementById('close').hidden"), true);
    assert.match(await chrome.evaluate(text("group-now")), new RegExp(`^${before + 1} joined`));
    ok("a real basket: the vendor's own link reopens the buyer's place instead of letting them join twice");
  }

  assert.deepEqual(chrome.problems, [], "no script errors or CSP violations");
  ok("no script errors or CSP violations on any page");
  console.log(`\nAll ${step} CrowdCheckout checks passed against ${RELAY}`);
} finally {
  chrome.stop();
  for (const server of servers) server.close();
}
