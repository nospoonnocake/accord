# accord-core

The deterministic core of the [Accord Coalition Protocol](../../README.md): canonical signed records, offer validation and group settlement. Use it to let many participants make **conditional** commitments to one deal ("I'll pay up to £X if at least N join"), and to let anyone check the outcome from the signed records alone.

- **No dependencies.** Plain ES modules on WebCrypto. They run unchanged in browsers, Node 22+ and Cloudflare Workers.
- **Deterministic.** Same records in any order → same result and the same input hash. No clock, no randomness in settlement.
- **Verifiable.** Every record is ECDSA P-256 signed over RFC 8785 canonical JSON; a signer ID is the key's RFC 7638 thumbprint.

Version 0.1.0. Record format `"version": "0.1"`. Licence Apache-2.0.

## Quickstart

```js
import { generateIdentity, signRecord, verifyAndSettle } from "./accord-core/src/index.js";

// A supplier signs tiered prices: £100 each for 3+ buyers, £80 each for 5+.
const offer = await signRecord({
  type: "accord.offer", version: "0.1", offer_id: "bulk-order-001",
  supplier: { name: "Example Supplier", origin: "https://supplier.example" },
  package: { id: "standing-desk" }, currency: "GBP",
  tiers: [{ min_group: 3, price_minor: 10000 }, { min_group: 5, price_minor: 8000 }],
  min_group: 3, expires_at: "2030-01-01T00:00:00Z",
}, await generateIdentity());

// Each buyer signs only the highest tier price it accepts and the smallest group it joins.
const approve = async (max_price_minor, min_group) => ({
  received_at: "2029-12-01T12:00:00Z",
  record: await signRecord({
    type: "accord.approval", version: "0.1", coalition_id: "office-park-desks",
    offer_id: offer.offer_id, expires_at: offer.expires_at, max_price_minor, min_group,
  }, await generateIdentity()),
});

const entries = [await approve(10000, 3), await approve(10000, 3), await approve(8000, 3), await approve(10000, 5)];
(await verifyAndSettle(offer, entries)).outcome;        // "NO_DEAL": at £100 only two qualify

entries.push(await approve(8000, 3));
const result = await verifyAndSettle(offer, entries);   // SETTLED, size 5, price_minor 8000
```

The runnable version, which also verifies and tampers with a record, is [`examples/quickstart.mjs`](examples/quickstart.mjs). A test runs it on every push:

```sh
node packages/accord-core/examples/quickstart.mjs
```

```text
4 buyers: NO_DEAL
5 buyers: SETTLED, 5 at £80 each
records valid: true
signatures valid: true
inputs hash: …
after tampering: NO_DEAL, 0 at -; rejected: bad_signature
```

To verify a real coalition on a relay from the command line:

```sh
node packages/accord-core/examples/verify-coalition.mjs <coalition id>
```

## Installing

The package isn't on npm yet. Either:

- **Vendor it** (recommended for sites with a strict CSP). Copy `src/` into your site, or from this repository run `node ops/sync-core.mjs <your site folder>`, which writes `vendor/accord-core/` and can check it stays in sync (`--check`).
- **Import it from a pinned tag** in the browser or Deno:
  `import { verifyAndSettle } from "https://cdn.jsdelivr.net/gh/nospoonnocake/accord@v0.1.0/packages/accord-core/src/index.js";`
  Pin the tag, and add the CDN to your page's `script-src`.

## The settlement rule

An offer has price tiers that never rise as the group grows. Each approval says *"I accept up to `max_price_minor`, in a group of at least `min_group`."* At settlement:

1. Keep approvals that are well formed, validly signed, for this offer and on time. A later approval from the same key replaces its earlier one.
2. Start with everyone. Drop anyone whose own conditions this group doesn't meet (its size, its price, or how many it has in a role), and repeat until nobody is dropped.
3. If the group that's left meets the offer's minimums, **settle**: all of them are included, at that size's price. If not: **no deal**, and nobody is committed.

That finds the one largest group whose members' conditions are all met ([why there is only one](../../protocol/semantics.md)).

**Prices are optional, and so are roles.** Leave out `currency` and `tiers`, and nobody signs a price. Add `roles` and `needs`, and the group only settles with enough people in each role:

```js
const call = { ...offer, min_group: 40, roles: [{ id: "healer", name: "Healer" }, { id: "damage", name: "Damage" }],
  needs: [{ role: "healer", min: 4 }] };                                    // unsigned, without currency or tiers
const yes = { ...approval, min_group: 40, role: "healer" };                 // without max_price_minor
```

Every condition is "at least". Maximums aren't supported, because with them there can be several equally good groups. The full rules, including pledges, projections and edge cases, are in [`protocol/semantics.md`](../../protocol/semantics.md). JSON Schemas for every record are in [`protocol/schemas/`](../../protocol/schemas/).

## API

All functions are named exports of `src/index.js`. Amounts are integers in minor units (pence). Async functions are marked.

| Function | Returns | Purpose |
| --- | --- | --- |
| **Identity and signing** | | |
| `generateIdentity(extractable = false)` async | `{ privateKey, publicJwk, id }` | New P-256 key. Non-extractable by default, so browser code can sign but not export it. `id` is the signer ID |
| `importIdentity(privateJwk)` async | `{ privateKey, publicJwk, id }` | Load a key kept as a deployment secret (suppliers, relays) |
| `generatePrivateJwk()` async | private JWK | Make a key for ops scripts to store |
| `signRecord(record, identity)` async | signed record | Adds `signer`, `signer_key` and `signature` |
| `verifyRecord(record)` async | `boolean` | Checks the signature, and that `signer` is the thumbprint of `signer_key`. Never throws |
| **Records** | | |
| `validateRecord(record)` | `{ ok, errors }` | Checks against the closed schema for its `type`. Extra fields are rejected, so nothing rides inside a signature |
| `SCHEMAS` | object | The JSON Schemas, keyed by record type |
| `canonicalize(value)` | `string` | RFC 8785 canonical JSON (integers only) |
| `unsignedPart(record)` | object | The record without `signature`, which is what gets signed |
| `sha256(text)` async, `thumbprint(jwk)` async, `toBase64Url(bytes)`, `fromBase64Url(text)` | | Helpers |
| **Offers and settlement** | | |
| `offerHash(offer)` async | base64url hash | SHA-256 of the complete signed offer, signature included. Compare copies of an offer by this, never by `offer_id` alone |
| `verifyOffer(offer, { trustedSigners, purpose, now })` async | `{ ok, hash, offer_id, signer, expires_at, problems }` | Before showing an offer as joinable (`purpose: "approve"`, fails once expired) or checking a past settlement (`purpose: "verify"`, ignores the clock): schema, tier rule, signature, and a signer from `trustedSigners`. Problem codes: `not_canonical`, `schema`, `invalid_offer`, `unsigned`, `bad_signature`, `untrusted_signer`, `expired`. Never throws for a bad record |
| `advertiseOffer(offer)` async | `{ offerId, offerHash, offerUrl, supplierOrigin, supplierSigner, packageId }` | The advertisement for one signed offer, in the camelCase form an index entry stores (rule R11) |
| `advertisedOffers(entry)` | `{ offers, ignored }` | The offers an agent-index entry advertises under `EXTENSION_KEY` (rule R11). Malformed entries are ignored, never repaired. Returns the protocol's snake_case names. Everything returned is still only a claim |
| `classifyAdvertisedOffer(ad, { trusted, fetchOffer, now })` async | `{ state, ad, offer?, hash?, problems }` | `joinable`, `untrusted` or `invalid`. Fetches (through your `fetchOffer`) only from a pinned `{ signer, origin }` pair, then checks the signature, expiry, offer ID, origin, package and the advertised hash |
| `agentView(results)` | `{ joinable, untrusted, invalid }` | What a model may be told: fields from verified offers only; untrusted and invalid results are counted, never described |
| `validateOffer(offer)` | `{ ok, errors }` | Structure plus the tier rule: prices never rise with group size, and the smallest tier starts at `min_group` |
| `isPriced(offer)` | `boolean` | Whether the offer has prices |
| `tierPrice(offer, size)` | `price_minor` or `null` | The tier price for a group of `size`; `null` if the offer has no prices |
| `approvalProblem(approval, offer)` | reason or `null` | Why an approval can't count (structure only) |
| `pledgeProblem(pledge, offer)` | reason or `null` | Why a pledge doesn't fit an offer |
| `selectApprovals(offer, entries, { coalitionId })` | `{ approvals, rejected }` | Rule 1 above, on `[{ record, received_at }]` in log order. Signatures must already be checked. With `coalitionId`, approvals signed for another coalition are rejected |
| `settlementEntries(entries, offer, coalitionId)` | entries | The log entries settlement depends on: the offer's approvals and withdrawals. Pass these to `verifyAndSettle` |
| `withdrawnSigners(offer, entries, { coalitionId })` | `Set` of signer IDs | Who withdrew in time. Signatures must already be checked |
| `settle(offer, approvals)` | `{ outcome, size, price_minor, included }` | Rules 2 and 3 above. Pure |
| `settleRounds(offer, approvals)` | `{ rounds, missing, result }` | `settle` with each round: the size, price and role counts, who was dropped and which condition failed. `missing` says which of the offer's own minimums weren't met. Pure; works for every offer |
| `settleTrace(offer, approvals)` | `{ n, min_group, steps, result }` | For offers with prices and no roles: the same result as `settle`, found by trying each group size, with its tier price and who accepts the price, the size, and both. Pure; for drawing a settlement as a chart. Throws for other offers |
| `projectFromPledges(offer, pledges)` | as `settle` | The provisional price if pledges became approvals. Commits nobody |
| `verifyAndSettle(offer, entries, { coalitionId, requireOfferSignature = true })` async | settle result + `offer_id`, `inputs_hash`, `rejected` | Everything at once: validates the offer, checks every signature and closed schema, selects, settles, and hashes the inputs used |

`outcome` is `"SETTLED"`, `"NO_DEAL"` or, from `verifyAndSettle`, `"INVALID_OFFER"` or `"MIXED_COALITIONS"` (both with `errors`).

One signed offer can serve many coalitions, and an approval counts only in the one it names. **Pass `coalitionId` when you check a coalition's log.** Without it, approvals that name different coalitions give `"MIXED_COALITIONS"` instead of being added together.

## What it does and doesn't prove

A valid signature shows which key signed a record and that it hasn't changed. Recomputing shows a published result follows from the published records. It does **not** show that each key is a distinct real person, or that a relay published every record it received. A participant can keep the relay's signed acknowledgement as proof of submission. See the [threat model](../../protocol/THREAT-MODEL.md).

## Using it with a relay

The reference relay (Cloudflare Workers) stores records, signs acknowledgements and settlements, and serves a read-only MCP endpoint for agents. Its HTTP and MCP interface is in [`relay/API.md`](../../relay/API.md).

## Tests

```sh
npm --prefix packages/accord-core test
```

This covers:
- the acceptance cases and attacks (replay, forgery, swapped signer, late, wrong offer, rising tiers, tampered offer);
- schemas and canonical JSON;
- offers without prices and groups that need roles, compared with every possible subset;
- the broadband example and the quickstart;
- **property tests** over thousands of seeded random coalitions, checked against a brute-force reference;
- **fixed signed vectors** in `test/vectors/settlement.json`, which the browser copy must also reproduce exactly. `scripts/make-vectors.mjs` regenerates them; only do that deliberately, and review the `expected` diff.
