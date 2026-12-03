// Serve a staged site folder (ops/.dist/<project>) with the headers from its _headers file,
// applied the way Cloudflare Pages does (rules in order, "! Name" detaches). Used by
// ops/check-headers.mjs and for local checks under the production CSP.
//
// Usage as a script: node ops/serve-staged.mjs <staged folder> <port> [host]

import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2" };

/** Parse a Pages _headers file into [{ pattern: RegExp, ops: [[name, value|null]] }]. */
export function parseHeaders(text) {
  const rules = [];
  let rule = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) {
      const re = new RegExp(`^${line.trim().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
      rules.push((rule = { pattern: re, ops: [] }));
    } else if (line.trim().startsWith("!")) {
      rule.ops.push([line.trim().slice(1).trim().toLowerCase(), null]);
    } else {
      const i = line.indexOf(":");
      rule.ops.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]);
    }
  }
  return rules;
}

/** Headers for a path, applying rules in order the way Pages does (detach with "!"). */
export function headersFor(rules, urlPath) {
  const out = {};
  for (const r of rules) {
    if (!r.pattern.test(urlPath)) continue;
    for (const [name, value] of r.ops) {
      if (value === null) delete out[name];
      else out[name] = value;
    }
  }
  return out;
}

export async function serveStaged(stageDir, port, host) {
  const stage = path.resolve(stageDir);
  const rules = parseHeaders(await readFile(path.join(stage, "_headers"), "utf8"));
  const server = http.createServer(async (req, res) => {
    let urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let file = path.join(stage, urlPath);
    try {
      if ((await stat(file)).isDirectory()) file = path.join(file, "index.html");
    } catch {
      // Pages serves /x for x.html
      file = `${file}.html`;
    }
    if (!file.startsWith(stage)) return res.writeHead(403).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store", ...headersFor(rules, urlPath) });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  await new Promise((resolve) => server.listen(port, host === "localhost" ? "127.0.0.1" : host, resolve));
  return server;
}


if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, port, host = "127.0.0.1"] = process.argv.slice(2);
  await serveStaged(path.resolve(dir), Number(port), host);
  console.log(`Serving ${dir} with its _headers on http://${host}:${port}/`);
}
