// Copy the signed supplier offer into the supplier site, so the site publishes exactly the
// record the relay seeds demo streets with (protocol/semantics.md, R10: same bytes everywhere).
//
// Usage: node ops/sync-offer.mjs           copy it
//        node ops/sync-offer.mjs --check   exit 1 if the site's copy differs (for CI)
//
// The source of truth is protocol/examples/offer-supplier-a.signed.json, which the relay
// bundles. The site copy is generated: never edit it by hand. Changing or re-signing the offer
// means a new offer_id (R10). Bytes are compared with LF line endings, so a Windows
// checkout (CRLF) isn't reported as different; the deployed copy is compared by canonical
// hash in ops/check-offer-chain.mjs.

import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(ROOT, "protocol", "examples", "offer-supplier-a.signed.json");
const TARGET = path.join(ROOT, "sites", "suppliers", "supplier-a", "offer.json");

const lf = (text) => text.replace(/\r\n/g, "\n");
const wanted = lf(await readFile(SOURCE, "utf8"));
const rel = (p) => path.relative(ROOT, p);

if (process.argv.includes("--check")) {
  const have = existsSync(TARGET) ? lf(await readFile(TARGET, "utf8")) : null;
  if (have !== wanted) {
    console.log(`ERROR: ${rel(TARGET)} differs from ${rel(SOURCE)}; run node ops/sync-offer.mjs`);
    process.exit(1);
  }
  console.log(`OK: ${rel(TARGET)} is the signed offer, byte for byte`);
} else {
  await writeFile(TARGET, wanted);
  console.log(`Copied ${rel(SOURCE)} -> ${rel(TARGET)}`);
}
