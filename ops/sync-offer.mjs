// Copy each signed supplier offer into its supplier site, so every site publishes exactly the
// record the relay seeds demo streets with (protocol/semantics.md, R10: same bytes everywhere).
//
// Usage: node ops/sync-offer.mjs           copy them
//        node ops/sync-offer.mjs --check   exit 1 if any site's copy differs (for CI)
//
// The sources of truth are protocol/examples/offer-supplier-*.signed.json, which the relay
// bundles. Site copies are generated: never edit them by hand. Changing or re-signing an offer
// means a new offer_id (R10). A supplier site that doesn't exist yet is skipped with a note.
// Bytes are compared with LF line endings, so a Windows checkout (CRLF) isn't reported as
// different; deployed copies are compared by canonical hash in ops/check-offer-chain.mjs.

import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OFFERS = [
  { source: "protocol/examples/offer-supplier-a.signed.json", site: "sites/suppliers/supplier-a" },
  { source: "protocol/examples/offer-supplier-b.signed.json", site: "sites/suppliers/supplier-b" },
  { source: "protocol/examples/offer-venue.signed.json", site: "sites/suppliers/venue" },
  { source: "protocol/examples/offer-raid.signed.json", site: "sites/raid" },
];

const check = process.argv.includes("--check");
const lf = (text) => text.replace(/\r\n/g, "\n");
let stale = false;

for (const { source, site } of OFFERS) {
  const siteDir = path.join(ROOT, site);
  const target = path.join(siteDir, "offer.json");
  const rel = path.relative(ROOT, target);
  if (!existsSync(siteDir)) {
    console.log(`skip: ${site} doesn't exist yet`);
    continue;
  }
  const wanted = lf(await readFile(path.join(ROOT, source), "utf8"));
  if (check) {
    const have = existsSync(target) ? lf(await readFile(target, "utf8")) : null;
    if (have !== wanted) {
      stale = true;
      console.log(`ERROR: ${rel} differs from ${source}; run node ops/sync-offer.mjs`);
    } else {
      console.log(`OK: ${rel} is the signed offer, byte for byte`);
    }
  } else {
    await writeFile(target, wanted);
    console.log(`Copied ${source} -> ${rel}`);
  }
}
if (stale) process.exit(1);
