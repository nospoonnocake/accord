#!/usr/bin/env node
// CrowdCheckout command line, for vendors.
//
//   node crowd-checkout.mjs keygen <key.jwk>
//       Make a signing key on this machine. It never leaves it: keep it out of your website
//       and out of version control. Prints your signer ID (public).
//   node crowd-checkout.mjs sign <terms.json> <key.jwk> <offer.json>
//       Sign your offer terms. Publish the result on your site as offer.json.
//   node crowd-checkout.mjs open <offer.json> [--relay URL]
//       Open the offer's public basket on the relay, so people can join. Safe to repeat.
//       The relay accepts offers only from signer IDs it has been told about.
//   node crowd-checkout.mjs advert <offer.json>
//       Print the entry to add to your NANDA Index listing, so agents can find the offer.
//
// terms.json is an Accord offer without the signature fields, for example:
//   { "offer_id": "offer-0001", "supplier": { "name": "…", "origin": "https://your.site" },
//     "package": { "id": "…", "description": "…" }, "currency": "GBP",
//     "tiers": [{ "min_group": 40, "price_minor": 12000 }], "min_group": 40,
//     "issued_at": "2026-12-02T12:00:00Z", "expires_at": "2027-01-31T23:59:00Z" }

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { advertiseOffer, generatePrivateJwk, importIdentity, signRecord, validateOffer, validateRecord } from "../../accord-core/src/index.js";
import { DEFAULT_RELAY, basketId, checkOffer } from "../src/basket.js";

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));

async function keygen(file) {
  if (!file) throw new Error("name the key file, e.g. vendor.jwk");
  if (existsSync(file)) throw new Error(`${file} exists; refusing to overwrite a key`);
  const jwk = await generatePrivateJwk();
  await writeFile(file, JSON.stringify(jwk), { mode: 0o600 });
  console.log(`Key written to ${file}. Keep it private.`);
  console.log(`Your signer ID: ${(await importIdentity(jwk)).id}`);
}

async function sign(termsFile, keyFile, outFile) {
  if (!termsFile || !keyFile || !outFile) throw new Error("usage: sign <terms.json> <key.jwk> <offer.json>");
  const { signature, signer, signer_key, ...terms } = await readJson(termsFile);
  const offer = { type: "accord.offer", version: "0.1", ...terms };
  const rules = validateOffer(offer);
  if (!rules.ok) throw new Error(`the terms aren't a valid offer: ${rules.errors.join("; ")}`);
  const signed = await signRecord(offer, await importIdentity(await readJson(keyFile)));
  const shape = validateRecord(signed);
  if (!shape.ok) throw new Error(`the signed offer doesn't match the schema: ${shape.errors.join("; ")}`);
  await writeFile(outFile, `${JSON.stringify(signed, null, 2)}\n`);
  const { hash } = await checkOffer(signed, signed.signer);
  console.log(`Signed ${signed.offer_id} -> ${outFile}`);
  console.log(`Signer ID: ${signed.signer}`);
  console.log(`Offer hash: ${hash}`);
}

async function open(offerFile, ...rest) {
  if (!offerFile) throw new Error("usage: open <offer.json> [--relay URL]");
  const at = rest.indexOf("--relay");
  const relay = (at >= 0 ? rest[at + 1] : DEFAULT_RELAY).replace(/\/$/, "");
  const offer = await readJson(offerFile);
  const check = await checkOffer(offer);
  if (!check.ok) throw new Error(`the offer failed its own check: ${check.problem}`);
  const response = await fetch(`${relay}/baskets`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ offer }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`the relay refused (${response.status} ${body.error ?? ""})`);
  console.log(`${response.status === 201 ? "Opened" : "Already open"}: ${relay}/coalitions/${basketId(check.hash)}`);
}

async function advert(offerFile) {
  if (!offerFile) throw new Error("usage: advert <offer.json>");
  console.log(JSON.stringify(await advertiseOffer(await readJson(offerFile)), null, 2));
}

const [command, ...args] = process.argv.slice(2);
const commands = { keygen, sign, open, advert };
if (!commands[command]) {
  console.error("Usage: crowd-checkout keygen <key.jwk> | sign <terms.json> <key.jwk> <offer.json> | open <offer.json> [--relay URL] | advert <offer.json>");
  process.exit(1);
}
commands[command](...args).catch((error) => {
  console.error(`ERROR: ${error.message}`);
  process.exit(1);
});
