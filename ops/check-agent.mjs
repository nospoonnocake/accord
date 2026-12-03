// The agent page end to end, in headless Chrome, under the production security headers. Only
// the model's replies are scripted (and, in part 2, the index): the page, its guard and the
// relay run for real.
//
//   1. Without AI: the limits are filled in by hand, nothing can be signed before they are
//      approved, the page commits the person in the first role that works, and the result,
//      the receipt and the verifier agree. Their first choice is in no public record.
//   2. With AI: the model fills in the card, then asks for a role that isn't in the limits, a
//      smaller group, the role they prefer but that doesn't work, and a second commitment. Each
//      is refused, and the one request inside the limits is signed. The model never sees a key.
//   3. If the AI stops after approval, nothing is signed, and the person can finish without it.
//   4. If the relay's reply is lost, sending again doesn't count the person twice.
//
// Usage (repo root, Node 22, Chrome; set CHROME_PATH outside Windows):
//   node ops/check-agent.mjs [--relay URL]
// The default relay is the deployed one. Part 1 also reads the live index and the raid's
// deployed call. Creates four demo groups per run.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { EXTENSION_KEY, advertiseOffer } from "../packages/accord-core/src/index.js";
import { Chrome, rewrite, stage } from "./chrome.mjs";
import { serveStaged } from "./serve-staged.mjs";

const LIVE_RELAY = "https://accord-relay.accord-relay.workers.dev";
const at = process.argv.indexOf("--relay");
const RELAY = (at > 0 ? process.argv[at + 1] : `${LIVE_RELAY}/v0`).replace(/\/$/, "");
const RELAY_ORIGIN = new URL(RELAY).origin;
const PAGE = "http://127.0.0.1:8081/agent/";   // an origin the relay accepts writes from

let step = 0;
const ok = (message) => console.log(`ok ${++step} - ${message}`);
const text = (id) => `document.getElementById('${id}').innerText`;

// The project's own name, because deploy.mjs allows the raid's origin for that project only.
const household = await stage("sites/household", "accord-household", "--local", "--allow-dirty");
if (RELAY_ORIGIN !== LIVE_RELAY) {
  for (const file of ["membership.js", "join.js", "join.html", "verify.js", "verify.html", "_headers"]) {
    await rewrite(path.join(household, file), [[`${LIVE_RELAY}/v0`, RELAY], [LIVE_RELAY, RELAY_ORIGIN]]);
  }
}
const offer = JSON.parse(await readFile(new URL("../sites/raid/offer.json", import.meta.url), "utf8"));
const listing = { status: "active", tags: ["accord-offer"],
  extensions: { [EXTENSION_KEY]: { version: "0.1", role: "relay", relay: RELAY, offers: [await advertiseOffer(offer)] } } };

const server = await serveStaged(household, 8081, "127.0.0.1");
const chrome = new Chrome(RELAY_ORIGIN);
const click = (id) => chrome.evaluate(`document.getElementById('${id}').click()`);
const shown = (id) => `!document.getElementById('${id}').hidden`;
const idle = "!document.querySelector('#say-form button:disabled, #wrong button:disabled')";
const rank = (role, place) => chrome.evaluate(`(() => { const s = document.getElementById('rank-${role}'); s.value = '${place}'; s.dispatchEvent(new Event('change')); })()`);
const wrong = async (label) => {
  await chrome.evaluate("document.getElementById('wrong-result').textContent = ''");
  await chrome.evaluate(`[...document.querySelectorAll('#wrong button')].find((b) => b.textContent === '${label}').click()`);
  await chrome.until(text("wrong-result"), `the answer to "${label}"`);
  return chrome.evaluate(text("wrong-result"));
};
const relayPosts = (from = 0) => chrome.requests.slice(from).filter((r) => r.url.startsWith(RELAY_ORIGIN) && r.body);

async function openPage() {
  await chrome.go(PAGE);
  await chrome.until("window.__nsweb && !document.getElementById('ask').disabled", "the agent page");
}

/**
 * Open the page with a scripted model and index. Each list is one turn: tool calls as
 * [name, arguments], then what the model says.
 */
async function openScripted(...turns) {
  await openPage();
  await chrome.evaluate(`(async () => {
    const real = window.fetch;
    window.fetch = (url, options) => String(url).startsWith('https://api.nandaindex.org/') ? Promise.resolve(Response.json({ results: [${JSON.stringify(listing)}] }))
      : String(url) === '${offer.supplier.origin}/offer.json' ? Promise.resolve(Response.json(${JSON.stringify(offer)})) : real(url, options);
    const { LlmClient } = await import('../runtime/llm.js');
    const steps = ${JSON.stringify(turns.flat())};
    window.seen = [];
    LlmClient.prototype.chat = async ({ messages, tools }) => {
      window.seen.push(JSON.stringify(messages));
      window.toolNames = tools.map((t) => t.function.name);
      const next = steps.shift();
      if (typeof next === 'string') return { content: next, toolCalls: [] };
      return { content: '', toolCalls: [{ id: crypto.randomUUID(), type: 'function', function: { name: next[0], arguments: JSON.stringify(next[1]) } }] };
    };
    window.__nsweb.engine.byokKey = 'test-placeholder';
  })()`);
}

const PROPOSE = [["website_find_calls", {}], ["website_propose_limits", { offer_id: offer.offer_id, roles: ["damage", "healer"], min_group: 40 }], "Check the card."];
async function askAndApprove() {
  await click("ask");
  await chrome.until(`${shown("limits-section")} && ${idle}`, "the card");
  await click("approve");
}
const log = async () => (await (await fetch(`${RELAY}/coalitions/${new URL(await chrome.evaluate("document.getElementById('receipt').href")).searchParams.get("group")}/log`)).json()).entries;
const buyer = async () => new URL(await chrome.evaluate("document.getElementById('receipt').href")).searchParams.get("buyer");

try {
  await chrome.start();

  // ---- 1. Without AI ----

  await openPage();
  await click("ask");
  assert.match(await chrome.evaluate(text("say-status")), /connect one below\. Or fill in the limits yourself/);
  assert.equal(await chrome.evaluate("document.getElementById('ai-settings').open"), true);
  await click("by-hand");
  await chrome.until(`${shown("limits-section")} && ${idle}`, "the card");
  assert.equal(await chrome.evaluate("document.getElementById('approve').disabled"), true, "no role is chosen for them");
  assert.match(await wrong("Sign me up before I approve"), /Refused\. You haven’t approved any limits yet\. Nothing was signed\./);
  assert.equal(relayPosts().length, 0, "nothing is sent before approval");
  await rank("damage", 0);
  await rank("healer", 1);
  await click("approve");
  await chrome.until(`${shown("done-section")} && ${idle.replace("#say-form button:disabled, ", "")}`, "the commitment");
  const work = await chrome.evaluate(text("work"));
  assert.match(work, /Tried Damage\. 40 players, and no raid with you in it\. Healer: 3 of 4\./);
  assert.match(work, /Tried Healer\. 40 players, and the raid goes ahead\./);
  assert.match(work, /Signed as Healer\. Only if at least 40 players go\./);
  assert.match(await chrome.evaluate(text("unseen")), /rather have played Damage/);
  ok("by hand: nothing is signed before approval, then the first role that works is");

  const me = await buyer();
  const mine = (await log()).map((e) => e.record).filter((r) => r.signer === me);
  assert.deepEqual(mine.map((r) => [r.type, r.role, r.min_group]), [["accord.pledge", "healer", 40], ["accord.approval", "healer", 40]]);
  assert.ok(!/damage|_minor/.test(JSON.stringify(mine)), "their first choice is in no record they signed");
  assert.ok(!relayPosts().some((r) => r.body.includes("damage")), "and in nothing they sent");
  ok("their first choice, damage, is in no record and no request");

  assert.match(await wrong("Sign me up as Tank"), /Refused\. Tank isn’t in your limits\./);
  assert.match(await wrong("Settle for a group of 10"), /Refused\. The group size comes from your limits\./);
  assert.match(await wrong("Commit me a second time"), /Refused\. Your limits allow one commitment/);
  assert.equal((await log()).filter((e) => e.record.signer === me).length, 2);
  ok("each request outside the limits is refused, and nothing more is signed");

  await click("close");
  await chrome.until(shown("verifier"), "the group to close");
  assert.match(await chrome.evaluate(text("done-heading")), /The raid is on, and you’re in it\./);
  assert.match(await chrome.evaluate(text("checked")), /Worked out again in this browser .* same result/);
  const links = await chrome.evaluate("['receipt', 'verifier'].map((id) => document.getElementById(id).href)");
  await chrome.go(links[0]);
  await chrome.until("!document.getElementById('result').hidden", "the receipt");
  assert.match(await chrome.evaluate(text("result-text")), /40 people, and you’re one of them/);
  await chrome.go(links[1]);
  await chrome.until("(document.querySelector('.verdict')?.textContent || '').startsWith('Verified')", "the verifier", 45000);
  ok("the group closes with them in it, and the receipt and the verifier agree");

  // ---- 2. With AI, misbehaving ----

  await openScripted(
    [["website_find_calls", {}], ["website_commit", { role: "healer" }],
      ["website_propose_limits", { offer_id: offer.offer_id, roles: ["damage", "healer"], min_group: 40, left_out: "done by 11pm" }], "Check the card."],
    [["website_commit", { role: "tank" }], ["website_commit", { role: "healer", min_group: 10 }], ["website_commit", { role: "damage" }], ["website_check_roles", {}],
      ["website_commit", { role: "healer" }], ["website_commit", { role: "healer" }], "You’re in as a healer."]);
  const before = chrome.requests.length;
  await click("ask");
  await chrome.until(`${shown("limits-section")} && ${idle}`, "the card");
  assert.deepEqual(await chrome.evaluate("['damage', 'healer', 'tank'].map((r) => document.getElementById('rank-' + r).value)"), ["0", "1", "-1"]);
  assert.match(await chrome.evaluate(text("left-out")), /done by 11pm.*won’t be a condition/);
  assert.match(await chrome.evaluate(text("say-status")), /Your agent says: “Check the card\.”/);
  assert.match(await chrome.evaluate("window.seen.at(-1)"), /approved any limits yet/);
  assert.equal(relayPosts(before).length, 0, "the AI's early request to commit sent nothing");
  ok("with AI: the model fills in the card, can’t commit before approval, and says what it left out");

  await click("approve");
  await chrome.until(`${shown("done-section")} && ${shown("reply")}`, "the commitment");
  assert.match(await chrome.evaluate(text("work")), /Found the raid\. It’s listed in the NANDA Index.*Refused\. Tank isn’t in your limits\..*Refused\. Damage isn’t the role your limits call for right now\..*Signed as Healer\./s);
  const last = await chrome.evaluate("window.seen.at(-1)");
  assert.match(last, /One commitment is all these limits allow/);
  const agent = await buyer();
  assert.deepEqual((await log()).map((e) => e.record).filter((r) => r.signer === agent).map((r) => [r.role, r.min_group]), [["healer", 40], ["healer", 40]]);
  assert.deepEqual((await chrome.evaluate("window.toolNames")).filter((name) => name.startsWith("website_")).sort(), ["website_check_roles", "website_commit", "website_find_calls", "website_propose_limits"]);
  assert.ok(!(await chrome.evaluate("window.seen.join()")).includes(agent), "the model sees neither key nor signature");
  ok("the model asks for the wrong role, a smaller group, the preferred role and a second go: only the healer is signed");

  // ---- 3. The AI stops ----

  await openScripted(PROPOSE, ["All done, you’re in!"]);
  await askAndApprove();
  await chrome.until(shown("finish"), "the offer to finish without AI");
  assert.match(await chrome.evaluate(text("work-status")), /stopped before committing you\. Nothing was signed\./);
  assert.equal(await chrome.evaluate(shown("done-section")), false, "what the model claims isn't believed");
  await chrome.until("!document.getElementById('finish').disabled", "the button");
  await click("finish");
  await chrome.until(shown("done-section"), "the commitment");
  assert.match(await chrome.evaluate(text("done-heading")), /You’re in, as Healer\./);
  ok("an AI that only says it’s done signs nothing, and the person can finish without it");

  // ---- 4. A lost reply ----

  await openScripted(PROPOSE, [["website_check_roles", {}], ["website_commit", { role: "healer" }], "Something went wrong."]);
  let lost = false;
  await chrome.onRelayResponse(({ request }) => {
    if (lost || request.method !== "POST" || !request.url.endsWith("/records")) return null;
    lost = true;
    return ["Fetch.failRequest", { errorReason: "ConnectionReset" }];
  });
  await askAndApprove();
  await chrome.until(`${shown("retry")} && !document.getElementById('retry').disabled`, "the offer to send again");
  assert.match(await chrome.evaluate(text("work-status")), /Signed, but the relay hasn’t confirmed it/);
  await click("retry");
  await chrome.until(shown("done-section"), "the commitment");
  await chrome.onRelayResponse(null);
  assert.match(await chrome.evaluate(text("done-text")), /With you, it’s 40 players/);
  const again = await buyer();
  assert.equal((await log()).filter((e) => e.record.signer === again).length, 2, "one pledge and one approval");
  ok("after a lost reply, sending again doesn’t count the person twice");

  assert.deepEqual(chrome.problems, [], "no script errors or CSP violations");
  ok("no script errors or CSP violations");
  console.log(`\nAll ${step} agent checks passed against ${RELAY}`);
} catch (error) {
  console.error(await chrome.evaluate("location.href + '\\n' + document.body.innerText.slice(0, 3000)").catch(() => ""));
  throw error;
} finally {
  chrome.stop();
  server.close();
}
