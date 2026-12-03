// Accord signing keys for the relay and the simulated suppliers.
//
// Usage:
//   node ops/keys.mjs init
//       Create .secrets/relay.jwk and .secrets/supplier-a.jwk if they don't exist (never
//       overwrites), and write relay/.dev.vars for `wrangler dev`. Prints public IDs only.
//   node ops/keys.mjs sign-offer <offer.json> <supplier key name> <out.json>
//       Sign a supplier offer with .secrets/<name>.jwk.
//   node ops/keys.mjs relay-secret
//       Upload the relay key to the deployed Worker as the RELAY_KEY secret (via wrangler).
//
// Private keys live only in .secrets/ (gitignored) and in Cloudflare's secret store.

import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generatePrivateJwk, importIdentity, signRecord, validateOffer } from "../packages/accord-core/src/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRETS = path.join(ROOT, ".secrets");
const KEYS = ["relay", "supplier-a", "supplier-b", "venue", "raid"];

async function loadKey(name) {
  return JSON.parse(await readFile(path.join(SECRETS, `${name}.jwk`), "utf8"));
}

async function init() {
  await mkdir(SECRETS, { recursive: true });
  for (const name of KEYS) {
    const file = path.join(SECRETS, `${name}.jwk`);
    if (!existsSync(file)) {
      await writeFile(file, JSON.stringify(await generatePrivateJwk()), { mode: 0o600 });
      console.log(`created ${name}`);
    }
    console.log(`${name} id: ${(await importIdentity(await loadKey(name))).id}`);
  }
  await writeFile(path.join(ROOT, "relay", ".dev.vars"), `RELAY_KEY=${JSON.stringify(await loadKey("relay"))}\n`);
  console.log("wrote relay/.dev.vars");
}

async function signOffer(offerFile, keyName, outFile) {
  const raw = JSON.parse(await readFile(offerFile, "utf8"));
  const { signature, signer, signer_key, coalition_id, ...offer } = raw;
  offer.version = "0.1";
  const check = validateOffer(offer);
  if (!check.ok) throw new Error(`offer invalid: ${check.errors.join("; ")}`);
  const signed = await signRecord(offer, await importIdentity(await loadKey(keyName)));
  await writeFile(outFile, `${JSON.stringify(signed, null, 2)}\n`);
  console.log(`signed ${offer.offer_id} as ${signed.signer} -> ${outFile}`);
}

function relaySecret() {
  const result = spawnSync(
    "npx",
    ["--yes", "wrangler@4.169.1", "secret", "put", "RELAY_KEY"],
    {
      cwd: path.join(ROOT, "relay"),
      input: readFileSync(path.join(SECRETS, "relay.jwk"), "utf8").trim(),
      stdio: ["pipe", "inherit", "inherit"],
      shell: true,
    },
  );
  if (result.status !== 0) throw new Error("wrangler secret put failed");
}

const [command, ...args] = process.argv.slice(2);
const commands = {
  init: () => init(),
  "sign-offer": () => signOffer(...args),
  "relay-secret": () => relaySecret(),
};
if (!commands[command]) {
  console.error("Usage: node ops/keys.mjs init | sign-offer <offer.json> <key> <out.json> | relay-secret");
  process.exit(1);
}
Promise.resolve(commands[command]()).catch((error) => {
  console.error(`ERROR: ${error.message}`);
  process.exit(1);
});
