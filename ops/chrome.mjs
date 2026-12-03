// Shared by the browser checks that follow a visitor across sites (check-crowd-checkout.mjs,
// check-raid.mjs): staging a site, and headless Chrome over the DevTools protocol.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { waitForDevToolsPort } from "./chrome-port.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "ops", ".dist");

/** Stage a site as deploy.mjs would, without deploying it. Returns the staged folder. */
export async function stage(site, project, ...flags) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "ops", "deploy.mjs"), site, project, "--dry-run", ...flags], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return path.join(DIST, project);
}

/** Replace text in a staged file. */
export async function rewrite(file, pairs) {
  let text = await readFile(file, "utf8");
  for (const [from, to] of pairs) text = text.split(from).join(to);
  await writeFile(file, text);
}

export class Chrome {
  /** :param relayOrigin: The relay whose responses onRelayResponse() can change. */
  constructor(relayOrigin) {
    this.relayOrigin = relayOrigin;
  }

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
    if (handler) await this.send("Fetch.enable", { patterns: [{ urlPattern: `${this.relayOrigin}/*`, requestStage: "Response" }] }, this.page);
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
