// List every piece of English text the household site shows, and check the translations
// against that list.
//
// English is the source and the key (see sites/household/l10n.js). The strings come from two
// places:
//   - the scripts: the first argument of every t('…') call, read from the source;
//   - the pages: the text in the HTML, split into units by l10n.js itself, run in headless
//     Chrome over each page's markup without running the page.
//
// Usage (repo root, Node 22, Chrome; set CHROME_PATH outside Windows):
//   node ops/l10n-keys.mjs            write sites/household/lang/keys.json
//   node ops/l10n-keys.mjs --site sites/suppliers/supplier-a
//                                     the same for another site (its index.html only)
//   node ops/l10n-keys.mjs --check    fail if keys.json is stale, or if a language file is
//                                     missing a string, has one the site no longer uses, or
//                                     has a translation whose {values} or <1>tags</1> differ
//                                     from the English
//
// A language file is sites/household/lang/<code>.js: `export default { "English": "…" }`,
// written as JSON after the `export default`. A value may be an object of plural forms.

import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { waitForDevToolsPort } from "./chrome-port.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const siteArg = process.argv.includes("--site") ? process.argv[process.argv.indexOf("--site") + 1] : "sites/household";
const SITE = path.resolve(ROOT, siteArg);
const SITE_NAME = path.relative(ROOT, SITE).split(path.sep).join("/");
const PAGES = SITE_NAME === "sites/household" ? ["index.html", "street.html", "verify.html", "join.html", "agent/index.html"] : ["index.html"];
const LANGUAGES = ["fr", "de", "pl", "es"];
const check = process.argv.includes("--check");
const problems = [];

// ---- Strings in the scripts ------------------------------------------------------------------

async function scripts(dir = SITE, found = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (["vendor", "runtime", "lang", "bridge"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await scripts(full, found);
    else if (entry.name.endsWith(".js")) found.push(full);
  }
  return found;
}

/** Read one string literal starting at `at`; returns [value, index after it] or null. */
function literal(source, at) {
  const quote = source[at];
  if (!"'\"`".includes(quote)) return null;
  for (let i = at + 1; i < source.length; i++) {
    if (source[i] === "\\") i++;
    else if (quote === "`" && source[i] === "$" && source[i + 1] === "{") return null;
    else if (source[i] === quote) return [new Function("return " + source.slice(at, i + 1))(), i + 1];
  }
  return null;
}

const where = new Map(); // key -> Set of files
const note = (key, file) => where.set(key, (where.get(key) || new Set()).add(file));
for (const file of await scripts()) {
  const name = path.relative(SITE, file).replace(/\\/g, "/");
  // Comments are left out, so an example of t() in a comment is not taken for a string of the site.
  const source = (await readFile(file, "utf8")).replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " ")).replace(/^\s*\/\/.*$/gm, "");
  for (const match of source.matchAll(/(?<![\w$.])t\(\s*/g)) {
    const read = literal(source, match.index + match[0].length);
    const line = source.slice(0, match.index).split("\n").length;
    const after = read && source.slice(read[1]).match(/^\s*([,)])/);
    // l10n.js itself also passes on text it has read from the page, which is listed below.
    if (read && after) note(read[0], name);
    else if (name !== "l10n.js") problems.push(`${name}:${line}: t() must be given one plain string literal`);
  }
}

// ---- Strings in the pages ---------------------------------------------------------------------

const TYPES = { ".js": "text/javascript", ".html": "text/html" };
const server = http.createServer(async (request, response) => {
  const name = decodeURIComponent(new URL(request.url, "http://x").pathname).slice(1);
  if (name === "__keys.html") return response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><html lang=\"en\" data-lang=\"en\"><body></body></html>");
  try {
    const body = await readFile(path.join(SITE, name));
    response.writeHead(200, { "content-type": TYPES[path.extname(name)] || "application/octet-stream" }).end(body);
  } catch { response.writeHead(404).end(); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(path.join(os.tmpdir(), "accord-l10n-"));
const chrome = spawn(process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ["--headless", "--no-first-run", "--disable-extensions", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
  { stdio: "ignore", windowsHide: true });
try {
  const port = await waitForDevToolsPort(profile, chrome);
  const tab = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const waiting = new Map();
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } };
  const cdp = (method, params = {}) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  await cdp("Page.enable");
  const loaded = new Promise((resolve) => { const prior = ws.onmessage; ws.onmessage = (event) => { prior(event); if (JSON.parse(event.data).method === "Page.loadEventFired") resolve(); }; });
  await cdp("Page.navigate", { url: `${origin}/__keys.html` });
  await loaded;
  const result = (await cdp("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(async () => {
    const {keysOf} = await import('/l10n.js');
    const out = {};
    for (const page of ${JSON.stringify(PAGES)}) {
      const html = await (await fetch('/' + page)).text();
      out[page] = keysOf(new DOMParser().parseFromString(html, 'text/html'));
    }
    return out;
  })()` })).result;
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  for (const [page, keys] of Object.entries(result.result.value)) for (const key of keys) note(key, page);
  ws.close();
} finally {
  chrome.kill();
  server.close();
}

// ---- Write, or check ---------------------------------------------------------------------------

const keys = [...where].map(([key, files]) => ({ key, where: [...files].sort() }))
  .sort((a, b) => a.where[0].localeCompare(b.where[0]) || a.key.localeCompare(b.key));
const listing = JSON.stringify(keys, null, 1) + "\n";
const target = path.join(SITE, "lang", "keys.json");
const marks = (text) => [...String(text).matchAll(/\{\w+\}|<\/?\d+\/?>/g)].map((m) => m[0]).sort().join(" ");

if (!check) {
  if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
  await writeFile(target, listing);
  console.log(`Wrote ${SITE_NAME}/lang/keys.json: ${keys.length} strings`);
} else {
  const current = await readFile(target, "utf8").catch(() => "");
  if (current.replace(/\r\n/g, "\n") !== listing) problems.push("lang/keys.json is out of date. Run: node ops/l10n-keys.mjs");
  for (const code of LANGUAGES) {
    let dictionary;
    try {
      const text = await readFile(path.join(SITE, "lang", `${code}.js`), "utf8");
      dictionary = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    } catch (error) { problems.push(`lang/${code}.js: cannot be read as JSON after "export default" (${error.message})`); continue; }
    const absent = keys.filter(({ key }) => !(key in dictionary));
    if (absent.length) problems.push(`lang/${code}.js: ${absent.length} strings have no translation, for example: ${absent.slice(0, 3).map(({ key }) => JSON.stringify(key)).join(", ")}`);
    const stale = Object.keys(dictionary).filter((key) => !where.has(key));
    if (stale.length) problems.push(`lang/${code}.js: ${stale.length} entries are no longer used, for example: ${stale.slice(0, 3).map((key) => JSON.stringify(key)).join(", ")}`);
    for (const { key } of keys) {
      const value = dictionary[key];
      for (const form of value && typeof value === "object" ? Object.values(value) : value == null ? [] : [value]) {
        if (marks(form) !== marks(key)) problems.push(`lang/${code}.js: the {values} or <tags> differ from the English in ${JSON.stringify(key)}`);
      }
    }
  }
  if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
  console.log(`OK: ${SITE_NAME}: ${keys.length} strings, translated into ${LANGUAGES.join(", ")}.`);
}
