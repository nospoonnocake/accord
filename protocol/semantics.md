# Accord protocol semantics (v0, draft for the 6 Dec freeze)

Owner: Claude. Source of truth for behaviour; the JSON Schemas in `protocol/schemas/` follow this file, not the other way round. Agreed rules come from PLAN.md §1a (approved by Jack, Astra and Claude on 29 Nov 2026).

## 1. Parties and keys

- **Household:** one key pair per household per coalition (ECDSA P-256 via WebCrypto, non-extractable, stored on the household site's origin). The key is the household's identity in the protocol and nothing more: it proves *who signed*, not *that a real home exists*.
- **Supplier:** one key pair per supplier, public key published in its site's `offer.json` and on the relay.
- **Relay:** one key pair, used to sign acknowledgements and settlement results.
- **The LLM never holds or uses a key.** Signing is a local site action that shows the exact record and asks the user to confirm.

## 2. Records

Every record is a JSON object, canonicalised (RFC 8785 JCS) before signing, with fields `type`, `version`, `coalition_id`, the type's fields, `signer` (RFC 7638 thumbprint of the public key), `signer_key` (the public JWK) and `signature` (base64url ECDSA P-256 / SHA-256 over every field except `signature`). Implemented in `packages/accord-core`. Money is integer minor units (pence). Times are UTC ISO 8601.

| Type | Signed by | Key fields | Reveals |
|---|---|---|---|
| `accord.coalition` | relay | package id, region (coarse, e.g. postcode district), price bands, pledge threshold | public |
| `accord.pledge` | household | `package_id`, `band_max_minor` (top of the household's chosen price band), `min_group`; optional `simulated`, `label` | the band and min size only |
| `accord.offer` | supplier | `offer_id`, package, `tiers[]` (min_group, price_minor), `min_group`, `expires_at`. **No `coalition_id`**: one signed offer can serve many coalitions. | public |
| `accord.approval` | household | `offer_id`, `expires_at`, `max_price_minor`, `min_group` | the authorised price and min size; **never the private ceiling** |
| `accord.ack` | relay | hash of the received record, `received_at` | public |
| `accord.settlement` | relay | `offer_id`, outcome (`SETTLED` / `NO_DEAL`), size, price, included signers, hash of the input set | public |

**Schemas (frozen with this file):** each record type has a closed JSON Schema in `protocol/schemas/` (draft 2020-12). The source of truth is `packages/accord-core/src/schemas.js`, exported with `scripts/export-schemas.mjs`; CI fails if they differ. A field the schema doesn't define is rejected, even in a validly signed record, so nothing extra (an address, the private ceiling) can ride along. The relay checks the schema before the signature and returns `{ "error": "schema", "details": [...] }`. The rule that tier prices don't rise with group size can't be expressed in a schema, so it's checked separately by `validateOffer`.

**Private and never sent anywhere:** the exact ceiling, the household's free-text needs, address. Anything typed in the chat goes to the visitor's chosen LLM provider; the UI says so next to the chat box.

## 3. Rules

**R1. Validity.** A record is valid only if its signature verifies, its `coalition_id` exists, and (for approvals) its `offer_id` exists and it arrives before `expires_at`. Invalid records are rejected and never counted.

**R2. One per key.** At most one pledge per key per coalition, and at most one approval per key per offer. Exact replays are ignored. A second, *different* record from the same key replaces the first until the relevant deadline (pledges: until the provisional offer; approvals: until expiry). The counter always shows distinct keys.

**R3. Tiers.** An offer's tiers, sorted by `min_group` descending, must have non-decreasing prices as `min_group` falls (i.e. bigger group → same or lower price). The relay rejects offers that break this.

**R4. Provisional offer.** Run R6 over the pledges, treating each `band_max_minor` as an authorised price (`projectFromPledges` in accord-core). If that projection settles, the offer is provisional at the projected size and price and the approval window opens. A projection commits nobody.

**R4a. Demo deadline.** In demo coalitions only, the page may close the approval window early. The resulting settlement carries `deadline: "demo_close"`; real coalitions settle only at `expires_at` (`deadline: "expiry"`).

**R5. Approval meaning.** The Accept button text: "I agree to buy at up to £{max_price} if at least {min_group} households confirm by {expires_at}." The browser screens the offer against the private ceiling first; the household chooses `max_price_minor` (≤ ceiling) and `min_group`.

**R6. Settlement at expiry** (relay, deterministic, no browser needed):

```
N = distinct valid approvals for offer
for s = N down to offer.min_group:
    p = price of the tier with the largest min_group <= s
    Q = approvals with max_price_minor >= p and min_group <= s
    if |Q| >= s: return SETTLED(size=|Q|, price=p, included=Q)
return NO_DEAL
```

Because of R3, the first `s` that succeeds has `|Q| = s`, so every qualifying household is included.

**R7. Supplier promise.** A signed offer commits the supplier to honour the tier matching the settled size for approvals received before `expires_at`.

**R8. Receipts.** Each household can fetch the settlement and see the final size, price and whether its key is in `included`.

**R9. Verification.** Anyone can take the published offer, approvals and settlement and re-run R6. Signatures expose altered records; re-running exposes a wrong result. **Limit:** omission of a valid approval is only detectable by the omitted household, through its `accord.ack`.

## 4. Frozen acceptance tests

All run with every household browser closed (relay-only):

1. 20 approvals at max £8,500, min group ≤ 20 → `SETTLED`, size 20, £8,500.
2. 19 approvals at max £8,900, min group ≤ 19 → `SETTLED`, size 19, £8,900.
3. 14 approvals eligible at the £8,900 tier (offer min group 15) → `NO_DEAL`.

Additional tests (C6): exact replay ignored; forged signature rejected; approval after expiry rejected; offer with rising tiers rejected; 5 of 19 authorising only £8,500 → `NO_DEAL` (worked example); all 19 requiring min group 20 → `NO_DEAL`.

## 5. Out of scope (stated in the threat model)

Identity (one person, many keys), payment, real supplier liability, outcome privacy beyond bands (each round reveals something).
