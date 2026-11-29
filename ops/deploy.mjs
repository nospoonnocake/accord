// Stage an agentic site and deploy it to its own Cloudflare Pages project (its own origin).
//
// Usage:
//   node ops/deploy.mjs <site folder> <pages project name> [--dry-run] [--create]
//
//   --dry-run  Stage the files and write _headers, but deploy nothing.
//   --create   Create the Pages project first (only needed once per project).
//
// Before the first real deploy, Jack runs `npx wrangler@4.169.1 login` once, in his own
// terminal. This script never reads .env or any API key.
//
// Headers follow the skill's references/bundle_and_hosting.md ("Static hosting") and match
// what scripts/serve_site.mjs sends locally:
//   - Access-Control-Allow-Origin: * only on the public agent files the manifest names.
//   - The coded-tool worker CSP on runtime/sandbox-worker.js.
//   - No X-Frame-Options or frame-ancestors anywhere, because partners load bridge/ in a
//     hidden frame.
// The page-level CSP comes later (task C7), when partner origins and the relay are known.

import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WRANGLER = "wrangler@4.169.1";
const WORKER_CSP = "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'";
const OPS_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * List the public agent files of a site, using the same rules as serve_site.mjs.
 *
 * :param siteDir: The site folder.
 * :return: URL paths that need the CORS header.
 */
async function publicPaths(siteDir) {
  const paths = new Set(["/agent-manifest.json", "/links.json", "/agent-mcp.json"]);
  const manifestFile = path.join(siteDir, "agent-manifest.json");
  if (!existsSync(manifestFile)) {
    throw new Error(`No agent-manifest.json in ${siteDir}. Build the site first.`);
  }
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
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
 * Build the Cloudflare Pages _headers file.
 *
 * :param corsPaths: URL paths that get the CORS header.
 * :return: The file's text.
 */
function headersFile(corsPaths) {
  const lines = ["/*", "  X-Content-Type-Options: nosniff", "  Referrer-Policy: no-referrer", ""];
  for (const p of corsPaths) {
    lines.push(p, "  Access-Control-Allow-Origin: *", "");
  }
  lines.push("/runtime/sandbox-worker.js", `  Content-Security-Policy: ${WORKER_CSP}`, "");
  return lines.join("\n");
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
  const corsPaths = await publicPaths(stage);
  await writeFile(path.join(stage, "_headers"), headersFile(corsPaths));
  console.log(`Staged ${siteDir} -> ${stage}`);
  console.log(`CORS on: ${corsPaths.join(", ")}`);

  if (flags.has("--dry-run")) {
    console.log("Dry run: nothing deployed.");
    return;
  }
  if (flags.has("--create")) {
    // --force keeps classic Pages (a <project>.pages.dev origin). Without it, wrangler 4.169
    // delegates to Workers static assets and fails to find the staged folder.
    wrangler(["pages", "project", "create", project, "--production-branch", "main", "--force"]);
  }
  wrangler(["pages", "deploy", stage, "--project-name", project, "--branch", "main", "--commit-dirty=true"]);
  console.log(`Deployed. Expected URL: https://${project}.pages.dev`);
}

main().catch((error) => {
  console.error(`ERROR: ${error.message}`);
  process.exit(1);
});
