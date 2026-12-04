// The raid example end to end, in headless Chrome, under the production security headers:
//
//   1. The organiser's page checks its signed call in the browser, and shows what the rule
//      gives for each role. It sends nothing. A tampered call is refused.
//   2. Joining as damage makes 40 people and no raid: the join page says why, and the verifier
//      recomputes it from the public log.
//   3. Joining as a healer makes the raid go ahead, and the verifier agrees. No record in the
//      whole group has a price.
//   4. Each way to cheat in the verifier is caught, including a healer's role being edited.
//   5. A player who asks for more healers than there are is left out, and the rule says so.
//   6. Changing role and withdrawing work as they do with prices.
//
// Usage (repo root, Node 22, Chrome; set CHROME_PATH outside Windows):
//   node ops/check-raid.mjs [--relay URL]
// The default relay is the deployed one. Creates four demo groups per run.

import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Chrome, rewrite, stage } from "./chrome.mjs";
import { serveStaged } from "./serve-staged.mjs";

const LIVE_RELAY = "https://accord-relay.accord-relay.workers.dev";
const at = process.argv.indexOf("--relay");
const RELAY = (at > 0 ? process.argv[at + 1] : `${LIVE_RELAY}/v0`).replace(/\/$/, "");
const RELAY_ORIGIN = new URL(RELAY).origin;
const HOUSEHOLD = "http://127.0.0.1:8081";   // an origin the relay accepts writes from
const RAID = "http://localhost:8088";
const TAMPERED = "http://localhost:8089";

let step = 0;
const ok = (message) => console.log(`ok ${++step} - ${message}`);
const text = (id) => `document.getElementById('${id}')?.innerText || ''`;

const raid = await stage("sites/raid", "raid-site", "--plain");
const household = await stage("sites/household", "raid-household", "--local");
await rewrite(path.join(raid, "index.html"), [['<html lang="en-GB">', `<html lang="en-GB" data-join="${HOUSEHOLD}/join">`]]);
if (RELAY_ORIGIN !== LIVE_RELAY) {
  for (const file of ["membership.js", "join.js", "join.html", "verify.js", "verify.html", "_headers"]) {
    await rewrite(path.join(household, file), [[`${LIVE_RELAY}/v0`, RELAY], [LIVE_RELAY, RELAY_ORIGIN]]);
  }
}
const tampered = `${raid}-tampered`;
await rm(tampered, { recursive: true, force: true });
await cp(raid, tampered, { recursive: true });
const changed = JSON.parse(await readFile(path.join(tampered, "offer.json"), "utf8"));
changed.needs[0].min = 3;
await writeFile(path.join(tampered, "offer.json"), JSON.stringify(changed));

const servers = await Promise.all([serveStaged(raid, 8088, "localhost"), serveStaged(tampered, 8089, "localhost"), serveStaged(household, 8081, "127.0.0.1")]);
const chrome = new Chrome(RELAY_ORIGIN);
const click = (id) => chrome.evaluate(`document.getElementById('${id}').click()`);
const set = (id, value) => chrome.evaluate(`(() => { const e = document.getElementById('${id}'); e.value = '${value}'; e.dispatchEvent(new Event('input')); })()`);
const state = (heading) => `!document.getElementById('joined-section').hidden && !document.getElementById('refresh').disabled && (${text("joined-heading")}) === "${heading}"`;

try {
  await chrome.start();

  // ---- The organiser's page ----

  await chrome.go(`${RAID}/`);
  await chrome.until(`(${text("status")}).includes('Call checked in this browser')`, "the signed call");
  const pick = async (role) => {
    await chrome.evaluate(`document.querySelector('#roles input[value=${role}]').click()`);
    await chrome.until(`(() => { const on = [...document.querySelectorAll('.screen')].filter((i) => i.naturalWidth && getComputedStyle(i).opacity === '1'); return on.length === 1 && on[0].classList.contains('${role}'); })()`, `the ${role}'s screen`);
    return { outcome: await chrome.evaluate(text("outcome")), counts: await chrome.evaluate(text("counts")), link: new URL(await chrome.evaluate("document.getElementById('join').href")) };
  };
  const damage = await pick("damage");
  assert.match(damage.outcome, /40 players said yes, and there’s no raid\. It has 3 of the 4 healers it needs\./);
  assert.equal(damage.counts, "4 tanks · 3 healers · 33 damage");
  const healer = await pick("healer");
  assert.match(healer.outcome, /The raid is on: 40 players, 4 of them healers\./);
  assert.equal(healer.counts, "4 tanks · 4 healers · 32 damage");
  assert.ok(chrome.requests.every((r) => r.url.startsWith(RAID) && !r.body), "the organiser's page talks only to its own origin and sends nothing");
  assert.equal(await chrome.evaluate("/£|\\$|€/.test(document.body.innerText)"), false, "no price on the page");
  ok("the organiser's page checks its call and runs the rule for each role, sending nothing");

  await chrome.go(`${TAMPERED}/`);
  await chrome.until(`(${text("status")}).includes('failed its signature check')`, "the tampered call to be refused");
  assert.equal(await chrome.evaluate("document.querySelector('#play fieldset').disabled && !document.getElementById('join').href"), true);
  ok("a call with one fewer healer is refused, with no way to join");

  // ---- Joining ----

  const open = async (link) => {
    await chrome.go(link.href);
    await chrome.until("!document.getElementById('choose-section').hidden", "the join form");
  };
  const settle = async () => {
    await chrome.until("!document.getElementById('close').hidden && !document.getElementById('close').disabled", "the close button");
    await click("close");
    await chrome.until("!document.getElementById('result').hidden", "the group to settle");
    assert.match(await chrome.evaluate(text("joined-check")), /Worked out again in this browser .* same result/);
    return chrome.evaluate(text("result-text"));
  };
  const verify = async () => {
    await chrome.go(await chrome.evaluate("document.getElementById('verify-link').href"));
    await chrome.until("(document.querySelector('.verdict')?.textContent || '').startsWith('Verified')", "the verifier", 45000);
    return { verdict: await chrome.evaluate("document.querySelector('.verdict').textContent"), report: await chrome.evaluate("document.getElementById('report').textContent"),
      rows: await chrome.evaluate("[...document.querySelectorAll('#report .rounds tbody tr')].map((r) => [...r.cells].map((c) => c.textContent))") };
  };
  const tamper = async (kind) => {
    await chrome.evaluate(`document.querySelector('[data-tamper=${kind}]').click()`);
    await chrome.until(`!document.querySelector('button:disabled') && (document.querySelector('#report-head .verdict')?.textContent || '').startsWith('Tampering caught')`, `the ${kind} tamper to be caught`, 45000);
    return chrome.evaluate(text("tamper-note"));
  };

  await open(damage.link);
  assert.equal(await chrome.evaluate("document.getElementById('ceiling-field').hidden && !document.getElementById('role-field').hidden"), true, "a role, and no price limit");
  assert.match(await chrome.evaluate(text("tiers")), /Healer: at least 4/);
  assert.match(await chrome.evaluate(text("suggested")), /join as Damage/);
  await chrome.evaluate("document.getElementById('join').click()");
  await chrome.until(state("You’re in the group"), "joining as damage");
  assert.match(await chrome.evaluate(text("group-now")), /40 joined so far\. If the group closed now, it wouldn’t go ahead\./);
  assert.match(await settle(), /40 said yes, but the group still fell short\. Healer: 3 of 4\. Nobody is committed\./);
  const none = await verify();
  assert.deepEqual(none.rows, [["1", "40", "4", "3", "33", "Nobody"]]);
  assert.match(none.report, /Healer: 3 of 4/);
  assert.match(await tamper("price"), /role from Tank to Healer/);
  ok("as damage: 40 people said yes and there is no raid, and the verifier shows why");

  await open(healer.link);
  await click("join");
  await chrome.until(state("You’re in the group"), "joining as a healer");
  assert.match(await chrome.evaluate(text("group-now")), /40 joined so far\. If the group closed now, it would go ahead\./);
  assert.match(await settle(), /It’s going ahead: 40 people, and you’re one of them\./);
  const group = new URL(await chrome.evaluate("document.getElementById('receipt-url').value")).searchParams.get("group");
  const log = await (await fetch(`${RELAY}/coalitions/${group}/log`)).text();
  assert.ok(!/max_price_minor|band_max_minor|currency|tiers/.test(log), "no record in the group has a price");
  const on = await verify();
  assert.match(on.verdict, /Recomputed a group of 40 people, which matches/);
  assert.deepEqual(on.rows, [["1", "40", "4", "4", "32", "Nobody"]]);
  ok("as a healer: the raid goes ahead with 40 people and no price in any record, and the verifier agrees");

  assert.match(await tamper("price"), /role from Healer to Tank/);
  assert.match(await tamper("settlement"), /claim the group goes ahead with 41 people/);
  await tamper("omit");
  await click("restore");
  await chrome.until("(document.querySelector('#report-head .verdict')?.textContent || '').startsWith('Verified')", "the restored records");
  ok("editing a healer’s role, inflating the result and hiding an approval are each caught");

  // ---- Conditions, changing and leaving ----

  await open(healer.link);
  await set("need", 5);
  assert.match(await chrome.evaluate(text("preview")), /Also needed: Healer: at least 5\./);
  assert.match(await chrome.evaluate(text("suggested-check")), /not the suggested terms/);
  await click("join");
  await chrome.until(state("You’re in the group"), "joining with a condition");
  assert.match(await settle(), /40 said yes, but the group still fell short\. People: 39 of 40\. Healer: 3 of 4\./);
  const dropped = await verify();
  assert.deepEqual(dropped.rows, [["1", "40", "4", "4", "32", "1 (wanted more as Healer: 1)"], ["2", "39", "4", "3", "32", "39 (wanted a bigger group: 39)"], ["3", "0", "0", "0", "0", "Nobody"]]);
  ok("a healer who asks for five healers is dropped, and the rounds show what that does to the group");

  await open(damage.link);
  await click("join");
  await chrome.until(state("You’re in the group"), "joining before a change");
  await click("change");
  assert.equal(await chrome.evaluate("document.getElementById('role').value"), "damage", "their role is still chosen");
  await set("role", "healer");
  await click("join");
  await chrome.until(`${state("You’re in the group")} && (${text("joined-text")}).includes('as Healer')`, "the changed role");
  assert.match(await chrome.evaluate(text("group-now")), /40 joined so far\. If the group closed now, it would go ahead\./);
  await click("withdraw");
  await click("withdraw-yes");
  await chrome.until(state("You’ve withdrawn"), "the withdrawal");
  assert.match(await chrome.evaluate(text("group-now")), /39 joined so far\. If the group closed now, it wouldn’t go ahead\./);
  ok("changing role and withdrawing both change what the group would do");

  assert.deepEqual(chrome.problems, [], "no script errors or CSP violations");
  ok("no script errors or CSP violations on any page");
  console.log(`\nAll ${step} raid checks passed against ${RELAY}`);
} catch (error) {
  console.error(await chrome.evaluate("location.href + '\\n' + document.body.innerText.slice(0, 1500)").catch(() => ""));
  throw error;
} finally {
  chrome.stop();
  for (const server of servers) server.close();
}
