// The quickstart in README.md must keep working and printing what the README says.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const quickstart = fileURLToPath(new URL("../examples/quickstart.mjs", import.meta.url));

test("quickstart: conflicting conditions, then a fifth buyer settles everyone at £80", () => {
  const out = execFileSync(process.execPath, [quickstart], { encoding: "utf8" });
  assert.match(out, /^4 buyers: NO_DEAL$/m);
  assert.match(out, /^5 buyers: SETTLED, 5 at £80 each$/m);
  assert.match(out, /^records valid: true$/m);
  assert.match(out, /^signatures valid: true$/m);
  assert.match(out, /^after tampering: NO_DEAL, 0 at -; rejected: bad_signature$/m);
});
