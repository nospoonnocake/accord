// Write the published JSON Schemas to protocol/schemas/ from src/schemas.js.
// Usage: node packages/accord-core/scripts/export-schemas.mjs [--check]
//   --check  exit 1 if protocol/schemas/ differs from src/schemas.js (for CI).

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMAS } from "../src/schemas.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const OUT = path.join(ROOT, "protocol", "schemas");
const check = process.argv.includes("--check");

await mkdir(OUT, { recursive: true });
let stale = false;
for (const [type, schema] of Object.entries(SCHEMAS)) {
  const file = path.join(OUT, `${type.replace("accord.", "")}.schema.json`);
  const text = `${JSON.stringify(schema, null, 2)}\n`;
  if (check) {
    const have = existsSync(file) ? (await readFile(file, "utf8")).replace(/\r\n/g, "\n") : null;
    if (have !== text) {
      stale = true;
      console.log(`stale: ${path.relative(ROOT, file)}`);
    }
  } else {
    await writeFile(file, text);
    console.log(`wrote ${path.relative(ROOT, file)}`);
  }
}
if (check) {
  console.log(stale ? "ERROR: protocol/schemas is stale; run export-schemas.mjs" : "OK: protocol/schemas is up to date");
  process.exit(stale ? 1 : 0);
}
