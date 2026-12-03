// Stage an agentic site and deploy it to its own Cloudflare Pages project (its own origin).
//
// Usage:
//   node ops/deploy.mjs <site folder> <pages project name> [--dry-run] [--create] [--allow-dirty]
//
//   --dry-run  Stage the files and write _headers, but deploy nothing.
//   --create   Create the Pages project first (only needed once per project).
//   --local    With --dry-run only: keep loopback peers (localhost test supplier) in the
//              staged manifest and CSP. Without it, they are removed before publishing.
//   --plain    A plain vendor site with no agent (no agent-manifest.json), such as the
//              CrowdCheckout venue example: no peers, and CORS on /offer.json only.
//
// Before the first real deploy, run `npx wrangler@4.169.1 login` once in your own
// terminal. This script never reads .env or any API key.
//
// It refuses to deploy a site folder with uncommitted changes, so only committed work is
// published. --allow-dirty overrides.
//
// Headers (Cloudflare Pages `_headers`), following the skill's bundle_and_hosting.md
// ("Static hosting") and spec §4 ("deploy a restrictive Content Security Policy"):
//   - Access-Control-Allow-Origin: * only on the public agent files the manifest names.
//   - A page CSP on every path: scripts only from this origin, no plugins, no <base>, and
//     network access only to this origin, the manifest's allowed peers, the Accord relay
//     and the LLM routers the runtime offers. Any script that did run could not send the
//     visitor's key anywhere else.
//   - frame-ancestors 'none' everywhere except bridge/, which partners load in a hidden frame.
//   - The coded-tool worker keeps its own, stricter CSP (the page CSP is detached there).

import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WRANGLER = "wrangler@4.169.1";
const WORKER_CSP = "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'";
const OPS_DIR = path.dirname(fileURLToPath(import.meta.url));
const RELAY_ORIGIN = "https://accord-relay.accord-relay.workers.dev";
// The routers the runtime's settings panel offers (runtime/ui.js, otari-connect.js,
// openrouter-connect.js). A router not listed here is blocked by the CSP on purpose.
const LLM_ROUTERS = [
  "https://api.openai.com",
  "https://openrouter.ai",
  "https://api.otari.ai",
  "https://eu.api.otari.ai",
  "https://otari.ai",
  "https://api.anthropic.com",
  "https://generativelanguage.googleapis.com",
  "https://api.groq.com",
];

/**
 * Read a site's manifest.
 *
 * :param siteDir: The site folder.
 * :return: The parsed agent-manifest.json.
 */
async function readManifest(siteDir, plain = false) {
  const manifestFile = path.join(siteDir, "agent-manifest.json");
  if (plain) {
    if (existsSync(manifestFile)) throw new Error(`${siteDir} has an agent-manifest.json; deploy it without --plain.`);
    return { plain: true, allowed_peers: [] };
  }
  if (!existsSync(manifestFile)) {
    throw new Error(`No agent-manifest.json in ${siteDir}. Build the site first.`);
  }
  return JSON.parse(await readFile(manifestFile, "utf8"));
}

// Fixed, CORS-enabled origins a site may read besides its peers, the relay and the LLM
// routers. The household reads the NANDA Index to discover offers (protocol rule R11);
// offers themselves are only fetched from pinned supplier origins, which are already peers, and
// from the raid's organiser, whose site has no agent to be a peer with.
// Never a wildcard: widening connect-src would let an injected script send the key anywhere.
const EXTRA_CONNECT = { "accord-household": ["https://api.nandaindex.org", "https://accord-raid.pages.dev"] };

const LOOPBACK = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * A copy of a manifest without loopback peers, for publishing. The local test peer
 * (http://localhost:8082) is only reachable on a developer's machine, so the public
 * manifest and CSP should not name it.
 *
 * :param manifest: The site's manifest.
 * :return: The manifest with loopback origins removed from allowed_peers.
 */
export function forProduction(manifest) {
  if (!Array.isArray(manifest.allowed_peers)) return manifest;
  return { ...manifest, allowed_peers: manifest.allowed_peers.filter((p) => !LOOPBACK.test(p)) };
}

/**
 * The page Content-Security-Policy for a site.
 *
 * :param manifest: The site's manifest (its allowed_peers become connect-src and frame-src).
 * :param framable: Whether other sites may frame this path (bridge/ only).
 * :param project: The Pages project name, for EXTRA_CONNECT (optional).
 * :return: The policy string.
 */
export function pageCsp(manifest, framable, project) {
  const peers = (Array.isArray(manifest.allowed_peers) ? manifest.allowed_peers : [])
    .filter((p) => /^https?:\/\/[^/]+$/.test(p));
  const connect = ["'self'", ...peers, RELAY_ORIGIN, ...LLM_ROUTERS, ...(EXTRA_CONNECT[project] || [])];
  const directives = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect.join(" ")}`,
    `frame-src ${peers.length ? peers.join(" ") : "'none'"}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ];
  if (!framable) directives.push("frame-ancestors 'none'");
  return directives.join("; ");
}

/**
 * List the public agent files of a site, using the same rules as serve_site.mjs.
 *
 * :param manifest: The site's manifest.
 * :return: URL paths that need the CORS header.
 */
function publicPaths(manifest) {
  if (manifest.plain) return ["/offer.json"];
  const paths = new Set(["/agent-manifest.json", "/links.json", "/agent-mcp.json"]);
  for (const entry of Array.isArray(manifest.networks) ? manifest.networks : []) {
    const file = entry && typeof entry.hocon === "string" ? entry.hocon : "";
    if (file && !/^[a-z][a-z0-9+.-]*:/i.test(file)) {
      paths.add(`/${file.replace(/^(\.\/|\/)+/, "")}`);
    }
  }
  const match = String((manifest.linking || {}).protocol || "").match(/^([a-z][a-z0-9-]*)-link\/v1$/);
  if (match) {
    paths.add(`/.well-known/${match[1]}.json`);
    paths.add(`/.well-known/${match[1]}-agent.json`);
  }
  return [...paths].sort();
}

/**
 * Build the Cloudflare Pages _headers file. "! Name" detaches a header set by an earlier,
 * broader rule (Pages syntax), so bridge/ and the worker get their own policy instead of
 * two policies that would both be enforced.
 *
 * :param manifest: The site's manifest.
 * :param project: The Pages project name, for EXTRA_CONNECT (optional).
 * :return: The file's text.
 */
export function headersFile(manifest, project) {
  const lines = [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  Referrer-Policy: no-referrer",
    "  Strict-Transport-Security: max-age=31536000",
    "  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    `  Content-Security-Policy: ${pageCsp(manifest, false, project)}`,
    "",
    "/bridge/*",
    "  ! Content-Security-Policy",
    `  Content-Security-Policy: ${pageCsp(manifest, true, project)}`,
    "",
  ];
  for (const p of publicPaths(manifest)) {
    lines.push(p, "  Access-Control-Allow-Origin: *", "");
  }
  if (project === "accord-supplier-a" || project === "accord-supplier-b") {
    lines.push("/offer.json", "  Access-Control-Allow-Origin: *", "");
  }
  lines.push(
    "/runtime/sandbox-worker.js",
    "  ! Content-Security-Policy",
    `  Content-Security-Policy: ${WORKER_CSP}`,
    "",
  );
  return lines.join("\n");
}

/**
 * Refuse to deploy a site folder with uncommitted changes.
 *
 * :param siteDir: The site folder.
 */
function assertClean(siteDir) {
  const result = spawnSync("git", ["status", "--porcelain", "--", siteDir], { encoding: "utf8" });
  if (result.status !== 0) throw new Error("git status failed; is this a git checkout?");
  if (result.stdout.trim()) {
    throw new Error(`${siteDir} has uncommitted changes:\n${result.stdout}Commit them first, or pass --allow-dirty.`);
  }
}

/**
 * The commit a deploy is built from, and whether the site folder differs from it.
 *
 * :param siteDir: The site folder.
 * :return: { commit, dirty }. commit is null outside a git checkout.
 */
function sourceVersion(siteDir) {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
  if (head.status !== 0) return { commit: null, dirty: true };
  const status = spawnSync("git", ["status", "--porcelain", "--", siteDir], { encoding: "utf8" });
  return { commit: head.stdout.trim(), dirty: status.status !== 0 || Boolean(status.stdout.trim()) };
}

/**
 * Warn when the commit being deployed isn't on origin/main, so CI can't check out the
 * deployed version (it then falls back to main's checks and says so).
 *
 * :param commit: The commit being deployed.
 */
function warnIfUnpushed(commit) {
  if (!commit) return;
  const pushed = spawnSync("git", ["merge-base", "--is-ancestor", commit, "origin/main"], { encoding: "utf8" });
  if (pushed.status !== 0) {
    console.warn(`WARNING: ${commit.slice(0, 7)} is not on origin/main yet. Push it, so CI can run the checks for the deployed version.`);
  }
}

/**
 * Run wrangler through npx and stop on failure.
 *
 * :param args: Arguments after the wrangler package name.
 */
function wrangler(args) {
  const result = spawnSync("npx", ["--yes", WRANGLER, ...args], { stdio: "inherit", shell: true });
  if (result.status !== 0) {
    throw new Error(`wrangler ${args[0]} ${args[1] || ""} failed (exit ${result.status}).`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const [siteArg, project] = args.filter((a) => !a.startsWith("--"));
  if (!siteArg || !project || !/^[a-z0-9-]+$/.test(project)) {
    console.error("Usage: node ops/deploy.mjs <site folder> <pages project name> [--dry-run] [--create]");
    process.exit(1);
  }
  const siteDir = path.resolve(siteArg);
  const stage = path.join(OPS_DIR, ".dist", project);

  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  await cp(siteDir, stage, {
    recursive: true,
    filter: (src) => !/(^|[\\/])(\.env.*|node_modules|\.git)$/.test(src),
  });
  // --local keeps loopback peers, for the local header test that serves both sites on
  // localhost. It is refused for a real deploy, so the public site never names them.
  if (flags.has("--local") && !flags.has("--dry-run")) {
    console.error("--local is only for --dry-run staging; a real deploy always drops loopback peers.");
    process.exit(1);
  }
  let manifest = await readManifest(stage, flags.has("--plain"));
  if (!flags.has("--local") && !manifest.plain) {
    manifest = forProduction(manifest);
    await writeFile(path.join(stage, "agent-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  }
  await writeFile(path.join(stage, "_headers"), headersFile(manifest, project));
  // version.json names the commit this build came from. CI's live job reads it, runs the
  // checks from that commit, and reports separately how far the site lags main.
  const version = sourceVersion(siteArg);
  await writeFile(path.join(stage, "version.json"),
    JSON.stringify({ site: project, commit: version.commit, dirty: version.dirty, staged_at: new Date().toISOString() }, null, 2) + "\n");
  console.log(`Staged ${siteDir} -> ${stage} (commit ${version.commit ? version.commit.slice(0, 7) : "unknown"}${version.dirty ? ", with uncommitted changes" : ""})`);
  console.log(`CORS on: ${publicPaths(manifest).join(", ")}`);
  console.log(`Page CSP: ${pageCsp(manifest, false, project)}`);

  if (flags.has("--dry-run")) {
    console.log("Dry run: nothing deployed.");
    return;
  }
  if (!flags.has("--allow-dirty")) assertClean(siteArg);
  warnIfUnpushed(version.commit);
  if (flags.has("--create")) {
    // --force keeps classic Pages (a <project>.pages.dev origin). Without it, wrangler 4.169
    // delegates to Workers static assets and fails to find the staged folder.
    wrangler(["pages", "project", "create", project, "--production-branch", "main", "--force"]);
  }
  const commitArgs = version.commit ? ["--commit-hash", version.commit] : [];
  wrangler(["pages", "deploy", stage, "--project-name", project, "--branch", "main", ...commitArgs, "--commit-dirty=true"]);
  console.log(`Deployed. Expected URL: https://${project}.pages.dev`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`ERROR: ${error.message}`);
    process.exit(1);
  });
}
