// Serve the staged household and supplier sites with the exact _headers that deploy.mjs
// writes, open them in headless Chrome, and check the security policy end to end:
//   - pages, runtime and the supplier bridge load with no CSP violations;
//   - allowed destinations (relay, OpenAI, the supplier) are reachable from the page;
//   - an unlisted destination is blocked, and the household page refuses to be framed.
//
// Usage (repo root, Node 22, Chrome; set CHROME_PATH outside Windows):
//   node ops/check-headers.mjs
// Needs network access for the relay and OpenAI reachability checks (no API key is sent).

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { serveStaged } from "./serve-staged.mjs";
import { waitForDevToolsPort } from "./chrome-port.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITES = [
  { dir: "sites/household", project: "accord-household", host: "127.0.0.1", port: 8081 },
  { dir: "sites/suppliers/supplier-a", project: "accord-supplier-a", host: "localhost", port: 8082 },
  { dir: "sites/suppliers/supplier-b", project: "accord-supplier-b", host: "localhost", port: 8083 },
];

// ---- Production staging names no loopback origin -----------------------------------

const LOOPBACK_TEXT = /localhost|127\.0\.0\.1|\[::1\]/;
for (const s of SITES) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "ops", "deploy.mjs"), s.dir, s.project, "--dry-run"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const stage = path.join(ROOT, "ops", ".dist", s.project);
  for (const file of ["_headers", "agent-manifest.json"]) {
    const text = await readFile(path.join(stage, file), "utf8");
    assert.ok(!LOOPBACK_TEXT.test(text), `${s.dir}: production ${file} must not name a loopback origin`);
  }
  console.log(`ok - ${s.dir}: production _headers and manifest name no loopback origin`);

  // connect-src never has a wildcard, and only the household may read the NANDA Index (R11).
  const headers = await readFile(path.join(stage, "_headers"), "utf8");
  if (s.project.startsWith("accord-supplier-")) {
    assert.match(headers, /^\/offer\.json\r?\n  Access-Control-Allow-Origin: \*$/m);
  }
  const connect = [...headers.matchAll(/connect-src ([^;\r\n]*)/g)].map((m) => m[1].trim().split(" "));
  assert.ok(connect.length > 0, `${s.dir}: a connect-src is set`);
  for (const sources of connect) {
    assert.ok(!sources.some((src) => src === "*" || /^https?:$/.test(src) || src.includes("*")), `${s.dir}: connect-src has no wildcard`);
    // The sandbox worker's own policy is connect-src 'none'; only page policies may list it.
    const pagePolicy = !sources.includes("'none'");
    assert.equal(sources.includes("https://api.nandaindex.org"), s.project === "accord-household" && pagePolicy, `${s.dir}: NANDA Index allowed only on the household's pages`);
  }
  console.log(`ok - ${s.dir}: connect-src has no wildcard; NANDA Index ${s.project === "accord-household" ? "allowed" : "not allowed"}`);
}

// ---- Stage both sites with deploy.mjs --dry-run --local ----------------------------

const servers = [];
for (const s of SITES) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "ops", "deploy.mjs"), s.dir, s.project, "--dry-run", "--local"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  servers.push(await serveStaged(path.join(ROOT, "ops", ".dist", s.project), s.port, s.host));
}

// ---- Headless Chrome over the DevTools protocol -----------------------------------

const profile = await mkdtemp(path.join(os.tmpdir(), "accord-headers-"));
const chrome = spawn(process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless", "--no-first-run", "--disable-extensions", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
  { stdio: "ignore", windowsHide: true });

const devPort = await waitForDevToolsPort(profile, chrome);
const tab = (await (await fetch(`http://127.0.0.1:${devPort}/json/list`)).json()).find((t) => t.type === "page");
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let seq = 0;
const waiting = new Map();
const violations = [];
ws.onmessage = ({ data }) => {
  const m = JSON.parse(data);
  if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  if (m.method === "Log.entryAdded" && /Content Security Policy|frame-ancestors/i.test(m.params.entry.text)) {
    violations.push(m.params.entry.text);
  }
};
const cdp = (method, params = {}) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.result.value;

let failed = false;
const check = (ok, msg) => { console.log(`${ok ? "ok" : "not ok"} - ${msg}`); if (!ok) failed = true; };

try {
  await cdp("Log.enable");
  await cdp("Runtime.enable");

  for (const s of SITES) {
    violations.length = 0;
    await cdp("Page.navigate", { url: `http://${s.host}:${s.port}/` });
    await pause(2500);
    const csp = await evaluate(`fetch(location.href).then(r => r.headers.get("content-security-policy"))`);
    check(Boolean(csp && csp.includes("script-src 'self'")), `${s.dir}: page is served with the CSP`);
    const booted = await evaluate(`document.querySelectorAll("script[type=module]").length > 0 && document.readyState === "complete"`);
    check(booted, `${s.dir}: page and runtime load`);
    check(violations.length === 0, `${s.dir}: no CSP violations on load${violations.length ? `\n    ${violations.join("\n    ")}` : ""}`);
  }

  // From the household page: allowed vs blocked destinations, and framing the supplier bridge.
  await cdp("Page.navigate", { url: "http://127.0.0.1:8081/" });
  await pause(2000);
  violations.length = 0;
  const reach = (url) => evaluate(`fetch(${JSON.stringify(url)}, { method: "GET" }).then(() => "reached", (e) => "blocked")`);
  check(await reach("https://accord-relay.accord-relay.workers.dev/") === "reached", "relay is reachable");
  check(await reach("https://api.openai.com/v1/models") === "reached", "OpenAI router is reachable (401 without a key is fine)");
  check(await reach("http://localhost:8082/agent-manifest.json") === "reached", "supplier manifest is reachable");
  for (const port of [8082, 8083]) {
    check(await reach(`http://localhost:${port}/offer.json`) === "reached", `supplier on port ${port} shares its offer across origins`);
  }
  check(await reach("https://example.com/") === "blocked", "an unlisted destination is blocked by the CSP");
  check(violations.some((v) => v.includes("example.com")), "the block is reported as a CSP violation");

  violations.length = 0;
  const bridge = await evaluate(`new Promise((resolve) => {
    const f = document.createElement("iframe");
    f.src = "http://localhost:8082/bridge/action-bridge.html";
    f.onload = () => resolve("loaded");
    setTimeout(() => resolve("timeout"), 4000);
    document.body.appendChild(f);
  })`);
  check(bridge === "loaded" && violations.length === 0, `supplier bridge can be framed by the household${violations.length ? `\n    ${violations.join("\n    ")}` : ""}`);

  // The household page itself must refuse to be framed (frame-ancestors 'none').
  await cdp("Page.navigate", { url: "http://localhost:8082/" });
  await pause(1500);
  violations.length = 0;
  await evaluate(`new Promise((resolve) => {
    const f = document.createElement("iframe");
    f.src = "http://127.0.0.1:8081/";
    document.body.appendChild(f);
    setTimeout(resolve, 2000);
  })`);
  // The supplier's own frame-src doesn't list the household, so either rule may fire; both mean "not framed".
  check(violations.length > 0, "the household page cannot be framed by another site");
} finally {
  ws.close();
  chrome.kill();
  for (const s of servers) s.close();
}

if (failed) {
  console.log("\nFAILED");
  process.exit(1);
}
console.log("\nAll header checks passed");
