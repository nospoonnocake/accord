# Accord protocol semantics (v0)

Source of truth for behaviour; the JSON Schemas in `protocol/schemas/` follow this file, not the other way round.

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
| `accord.pledge` | household | `package_id`, `band_max_minor` (top of the household's chosen price band), `min_group`; optional `revision`, `simulated`, `label` | the band and min size only |
| `accord.offer` | supplier | `offer_id`, package, `tiers[]` (min_group, price_minor), `min_group`, `expires_at`. **No `coalition_id`**: one signed offer can serve many coalitions. | public |
| `accord.approval` | household | `offer_id`, `expires_at`, `max_price_minor`, `min_group`; optional `revision` | the authorised price and min size; **never the private ceiling** |
| `accord.withdrawal` | household | `offer_id` | that this key left the offer before it closed |
| `accord.ack` | relay | hash of the received record, `received_at` | public |
| `accord.settlement` | relay | `offer_id`, outcome (`SETTLED` / `NO_DEAL`), size, price, included signers, hash of the input set | public |

**Schemas (frozen with this file):** each record type has a closed JSON Schema in `protocol/schemas/` (draft 2020-12). The source of truth is `packages/accord-core/src/schemas.js`, exported with `scripts/export-schemas.mjs`; CI fails if they differ. A field the schema doesn't define is rejected, even in a validly signed record, so nothing extra (an address, the private ceiling) can ride along. The relay checks the schema before the signature and returns `{ "error": "schema", "details": [...] }`. The rule that tier prices don't rise with group size can't be expressed in a schema, so it's checked separately by `validateOffer`.

**Private and never sent anywhere:** the exact ceiling, the household's free-text needs, address. Anything typed in the chat goes to the visitor's chosen LLM provider; the UI says so next to the chat box.

## 3. Rules

**R1. Validity.** A record is valid only if its signature verifies, its `coalition_id` exists, and (for approvals) its `offer_id` exists and it arrives before `expires_at`. It must also match the closed schema for its type, and it counts only in the coalition it names: one offer can serve many coalitions, so a verifier must check `coalition_id` as well as `offer_id`. Invalid records are rejected and never counted.

**R2. One per key.** At most one pledge per key per coalition, and at most one approval per key per offer. Exact replays are ignored. A second, *different* record from the same key replaces the first until the relevant deadline (pledges: until the provisional offer; approvals: until expiry). The counter always shows distinct keys.

A replay is recognised by what was signed, not by the signature: an ECDSA signature can be rewritten into a second valid one without the key, and approvals are public. So an approval whose content (every field except `signature`) repeats one that the same key has since replaced is ignored, and can't bring the old terms back. A household that really does return to earlier terms adds or raises `revision`, which makes the content new. `revision` has no other meaning; log order decides which record is latest.

**R2a. Withdrawal.** Until an offer expires, a household can sign an `accord.withdrawal` for it. A withdrawal received by `expires_at` is **final for that key, offer and coalition**: none of the key's pledges or approvals for the offer count, whether they come before or after it in the log. That makes the result independent of where the withdrawal sits, so neither a replay nor a reordering can undo it. The relay stops counting the key at once, refuses further records from it for the offer, and refuses a withdrawal once the offer has settled or expired. To join again, a household uses a new key. The other approvals are unchanged: the group is settled by R6 over those that remain, so nobody pays more, or joins a smaller group, than they signed for. `inputs_hash` covers the offer and the approvals used, not the withdrawals; a hidden withdrawal is exposed the same way as a hidden approval, by the household's `accord.ack` (R9).

**R3. Tiers.** An offer's tiers, sorted by `min_group` descending, must have non-decreasing prices as `min_group` falls (i.e. bigger group → same or lower price). The relay rejects offers that break this.

**R4. Provisional offer.** Run R6 over the pledges, treating each `band_max_minor` as an authorised price (`projectFromPledges` in accord-core). If that projection settles, the offer is provisional at the projected size and price and the approval window opens. A projection commits nobody.

**R4a. Demo deadline.** In demo coalitions only, the page may close the approval window early. The resulting settlement carries `deadline: "demo_close"`; real coalitions settle only at `expires_at` (`deadline: "expiry"`).

**R5. Approval meaning.** The Accept button text: "I agree to buy at up to £{max_price} if at least {min_group} households confirm by {expires_at}." The browser screens the offer against the private ceiling first; the household chooses `max_price_minor` (≤ ceiling) and `min_group`.

**R6. Settlement at expiry** (relay, deterministic, no browser needed):

```
N = distinct valid approvals for offer, without withdrawn keys
for s = N down to offer.min_group:
    p = price of the tier with the largest min_group <= s
    Q = approvals with max_price_minor >= p and min_group <= s
    if |Q| >= s: return SETTLED(size=|Q|, price=p, included=Q)
return NO_DEAL
```

Because of R3, the first `s` that succeeds has `|Q| = s`, so every qualifying household is included.

**R7. Supplier promise.** A signed offer commits the supplier to honour the tier matching the settled size for approvals received before `expires_at`.

**R8. Receipts.** Each household can fetch the settlement and see the final size, price and whether its key is in `included`.

**R9. Verification.** Anyone can take the published offer, approvals and settlement and re-run R6. Signatures expose altered records; re-running exposes a wrong result. **Limit:** omission of a valid approval or withdrawal is only detectable by the household it belongs to, through its `accord.ack`. The settlement's `inputs_hash` is `sha256(canonicalize({ offer, approvals }))` over the complete offer and the approvals used (sorted by signer), so it identifies the whole input set, not the approvals alone.

**R10. Offer identity and trust.** The offer a household discovers, the offer it approves and the offer its receipt names must be the same record.

- **Offer hash.** An offer is identified by `sha256(canonicalize(offer))` over the complete signed record, signature included (base64url; `offerHash` in accord-core). Wherever two copies meet (the supplier site's `offer.json`, the relay's coalition summary, the approval preview, the receipt, the verifier), they are compared by the full hash. An interface may show a shortened hash; a comparison never uses one.
- **One record per `offer_id`.** Changing an offer's terms, or re-signing it, means issuing a new `offer_id`. P-256 signatures are randomised, so re-signing the same terms produces a different hash. A second record under an existing `offer_id` is therefore a substitution, never an update, even when both signatures are valid.
- **Same bytes everywhere.** The supplier site publishes the signed record unchanged. Which origin served it is transport, not content: `supplier.origin` is part of the signed body and is never rewritten.
- **Trusted signers.** A household page accepts an offer only from a supplier signer ID it pins (for the public demo, the IDs in the relay's `SUPPLIER_IDS`). A valid signature from any other key is rejected.
- **Two time modes.** `verifyOffer` takes a `purpose`:
  - `approve`, before showing an offer as joinable or signing an approval: the offer fails once the current time is past `expires_at`.
  - `verify`, when checking a past settlement: the current time is ignored. Whether each approval was on time is decided by the relay's recorded `received_at` (R1), so a deal that settled before expiry still verifies afterwards.
- **Problems** (`verifyOffer(...).problems[].code`): `not_canonical`, `schema`, `invalid_offer` (R3 and structure), `unsigned`, `bad_signature`, `untrusted_signer`, `expired` (`approve` only). Any problem means the offer is refused: the page says why and offers nothing to join or approve. A hash mismatch between two copies is refused the same way.

**R11. Discovering offers.** A household may learn about offers from an agent index such as the NANDA Index. **An index entry is a hint, never evidence**: anyone can register one, and nothing in it is trusted until the household has checked it.

- **Advertisement.** A relay's index entry carries the tag `accord-offer` and, under the extension key `io.github.nospoonnocake.accord`, an object `{ version: "0.1", role: "relay", relay, offers: [...] }`. Each offer entry gives `offerId`, `offerHash` (the R10 hash), `offerUrl`, `supplierOrigin`, `supplierSigner` and `packageId` (`advertiseOffer` in accord-core). These are camelCase, unlike the rest of the protocol, because indexes such as NANDA store extension keys that way: an entry saved with `offer_id` comes back as `offerId`. Below, the advertised fields are named in the protocol's own snake_case. `offer_url` must be HTTPS on `supplier_origin`. At most 20 offers per entry; anything malformed is ignored, not repaired (`advertisedOffers` in accord-core).
- **Three states** (`classifyAdvertisedOffer`):
  - `joinable`: `supplier_signer` and `supplier_origin` are a pair the household pins; the record fetched from `offer_url` passes `verifyOffer` in `approve` mode against that signer; its `offer_id`, `supplier.origin` and `package.id` match the advertisement; and its full hash equals `offer_hash`.
  - `untrusted`: the pair isn't pinned. **Nothing is fetched**, so the page needs no network access to unknown sites.
  - `invalid`: the pair is pinned, but the fetch fails or any check above fails. The problem codes say which.
- **Trust is never widened by discovery.** Adding a supplier means pinning its signer and origin, allowing its origin as a peer, and adding its signer to the relay's `SUPPLIER_IDS`: a reviewed change, never something an index entry causes.
- **Index text never reaches the model.** Names, descriptions and other free text in an index entry are untrusted input. The household agent receives only fields derived from verified records (`agentView`): state, offer ID, supplier name and tiers from the **verified** offer, expiry, hash and problem codes. Untrusted and invalid entries are counted, not described.
- **Limit (stated):** an index or a relay can leave an offer out of its results. Discovery can't prove completeness; it can only make what it does show checkable.

**R12. Agents prepare, people sign.** An agent may choose an offer and suggest terms. It never holds a signing key or the household's private limit.

- **What an agent supplies.** An offer ID and the smallest group to join, which must be one of that offer's tier sizes. The price is that tier's price, read from the verified offer (R10, R11), never from the agent.
- **Handover link.** `/join?offer=<offer_id>&h=<offer hash>&min=<group size>` (with `&demo=1` for a demo group). It carries only public terms, so any agent may build one. The join page checks the offer and the hash itself, preselects the group size, and ignores a `min` the offer doesn't have.
- **The person decides.** The limit is entered on the join page, which runs no agent. Nothing can be signed until it is entered, and the terms signed are the ones chosen there, whether or not they match the suggestion. The page shows which.
- **Limit (stated):** an agent can leave out an offer or suggest poor terms. The household page compares its choice with the other verified offers it found and says when one is cheaper, but it can't know about offers nobody advertised.

## 4. Frozen acceptance tests

All run with every household browser closed (relay-only):

1. 20 approvals at max £8,500, min group ≤ 20 → `SETTLED`, size 20, £8,500.
2. 19 approvals at max £8,900, min group ≤ 19 → `SETTLED`, size 19, £8,900.
3. 14 approvals eligible at the £8,900 tier (offer min group 15) → `NO_DEAL`.

Additional tests: exact replay ignored; forged signature rejected; approval after expiry rejected; offer with rising tiers rejected; 5 of 19 authorising only £8,500 → `NO_DEAL` (worked example); all 19 requiring min group 20 → `NO_DEAL`.

Withdrawal tests (R2, R2a): a withdrawal counts wherever it is in the log; a copy of the old approval, including one with a rewritten signature, neither undoes a withdrawal nor brings back replaced terms; returning to earlier terms with a new `revision` counts; a late or forged withdrawal, or one for another offer or coalition, changes nothing.

Offer tests (R10): the published offer verifies against its pinned signer; an altered offer fails its signature; a validly signed offer from an untrusted key is refused; an unsigned offer is refused; an expired offer can't be approved but still verifies for a deal settled on time; a re-signed offer, or a different offer under the same `offer_id` signed by the same trusted key, verifies on its own but has a different hash.

Discovery tests (R11): a pinned, valid advertised offer is joinable; an unpinned one is untrusted and never fetched; a pinned one whose record is altered, re-signed, expired, from another origin, for another package or under a different hash is invalid; a malformed advertisement is ignored; the agent's view contains no index free text.

Prepared-terms tests (R12): the price comes from the signed offer; the best choice changes with the expected size; a dearer choice and one that needs more homes than expected are flagged; an unverified offer or a made-up group size is refused; the person's limit is in no request and overrides the suggestion.

## 5. Out of scope (stated in the threat model)

Identity (one person, many keys), payment, real supplier liability, outcome privacy beyond bands (each round reveals something).
