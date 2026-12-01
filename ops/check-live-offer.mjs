// Check that the deployed supplier site and the deployed relay hold the same signed offer
// (protocol/semantics.md, R10). Creates one demo street on the relay.
//
// Usage: node ops/check-live-offer.mjs [supplier origin] [relay origin]
//   defaults: https://accord-supplier-a.pages.dev  https://accord-relay.accord-relay.workers.dev
//
// Both copies must verify against the pinned supplier key and have the same full offer hash
// (SHA-256 of the canonical signed record), which is what a household page compares.

import { offerHash, verifyOffer } from "../packages/accord-core/src/index.js";

const SUPPLIER = (process.argv[2] || "https://accord-supplier-a.pages.dev").replace(/\/$/, "");
const RELAY = (process.argv[3] || "https://accord-relay.accord-relay.workers.dev").replace(/\/$/, "");
// The household site pins the same key (sites/household/trusted-offer.js), as does the
// relay's SUPPLIER_IDS.
const HARBOURLIGHT = "MlGN3JTP71Vbjva4BNu83Ftwg1I607Hb8HaAoK4arK4";

let failed = false;
const check = (ok, msg, detail) => {
  console.log(`${ok ? "ok" : "not ok"} - ${msg}`);
  if (!ok) {
    failed = true;
    if (detail !== undefined) console.log(`    ${JSON.stringify(detail)}`);
    if (process.env.GITHUB_ACTIONS) console.log(`::error::${msg}`);
  }
};

async function getJson(url, init) {
  const response = await fetch(url, { cache: "no-store", ...init });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

try {
  const published = await getJson(`${SUPPLIER}/offer.json`);
  const street = await getJson(`${RELAY}/v0/demo-coalitions`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  const held = street.offers?.[0]?.offer;

  const a = await verifyOffer(published, { trustedSigners: [HARBOURLIGHT], purpose: "approve" });
  check(a.ok, "the supplier site's offer.json is a valid, unexpired offer signed by the pinned key", a.problems);
  const b = held ? await verifyOffer(held, { trustedSigners: [HARBOURLIGHT], purpose: "approve" }) : null;
  check(Boolean(b?.ok), `the relay's offer in a fresh demo street (${street.coalition_id}) is valid and signed by the pinned key`, b?.problems);

  const ha = a.hash ?? await offerHash(published).catch(() => null);
  const hb = held ? b.hash : null;
  check(Boolean(ha) && ha === hb, "both copies have the same full offer hash", { supplier: ha, relay: hb });
  console.log(`offer ${published.offer_id} · ${ha}`);
} catch (error) {
  check(false, `could not read both copies: ${error.message}`);
}
process.exit(failed ? 1 : 0);
