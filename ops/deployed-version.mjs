// Report which commit each public site was deployed from, and how far it lags this checkout.
// Lag is reported, never failed on: the live checks then run from the deployed commit
// (ops/at-deployed.sh), so a test newer than the deploy can't fail it, while a broken public
// flow still does.
//
// Usage: node ops/deployed-version.mjs [household origin] [supplier origin]
//   defaults: https://accord-household.pages.dev  https://accord-supplier-a.pages.dev
// In GitHub Actions it also writes `household=<sha>` and `supplier=<sha>` to $GITHUB_OUTPUT
// (empty when the commit is unknown or not in this repository's history).

import { appendFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

const SITES = [
  { key: "household", url: process.argv[2] || "https://accord-household.pages.dev", folder: "sites/household" },
  { key: "supplier", url: process.argv[3] || "https://accord-supplier-a.pages.dev", folder: "sites/suppliers/supplier-a" },
];
const ACTIONS = Boolean(process.env.GITHUB_ACTIONS);
const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
const say = (level, text) => console.log(ACTIONS ? `::${level}::${text}` : `${level}: ${text}`);

const head = git("rev-parse", "HEAD").stdout.trim();
const outputs = [];

for (const site of SITES) {
  let commit = "";
  try {
    const response = await fetch(`${site.url}/version.json`, { cache: "no-store" });
    const type = response.headers.get("content-type") || "";
    if (!response.ok || !type.includes("json")) throw new Error(`no version.json (HTTP ${response.status})`);
    const version = await response.json();
    if (!/^[0-9a-f]{40}$/.test(version.commit || "")) throw new Error("version.json names no commit");
    if (git("cat-file", "-e", `${version.commit}^{commit}`).status !== 0) {
      say("warning", `${site.key}: deployed from ${version.commit.slice(0, 7)}, which isn't in this repository's history (deployed before it was pushed?). Live checks use this checkout instead.`);
    } else {
      commit = version.commit;
      if (version.dirty) say("warning", `${site.key}: deployed from ${commit.slice(0, 7)} with uncommitted changes in the site folder.`);
      if (commit === head) {
        console.log(`${site.key}: deployed from ${commit.slice(0, 7)}, the commit being checked.`);
      } else {
        const behind = Number(git("rev-list", "--count", `${commit}..${head}`).stdout.trim() || 0);
        const changed = git("diff", "--quiet", commit, head, "--", site.folder).status !== 0;
        say(changed ? "warning" : "notice",
          `${site.key}: deployed from ${commit.slice(0, 7)}, ${behind} commit${behind === 1 ? "" : "s"} behind ${head.slice(0, 7)}` +
          (changed ? `; ${site.folder} has changed since, so the site needs a redeploy.` : `; no changes to ${site.folder} since.`) +
          " Live checks run from the deployed commit.");
      }
    }
  } catch (error) {
    say("warning", `${site.key}: deployed version unknown (${error.message}). Live checks use this checkout instead.`);
  }
  outputs.push(`${site.key}=${commit}`);
}

if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, outputs.join("\n") + "\n");
else console.log(outputs.join("\n"));
