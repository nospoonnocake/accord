# Changelog

## Unreleased

- **Offers without a price, and roles** (protocol rule R3a). An offer can leave out `currency` and `tiers`, and can list `roles` and what the group `needs` ("at least 4 healers"). Approvals and pledges name a `role` and can add their own `needs`. New functions: `isPriced`, `pledgeProblem` and `settleRounds`. A settled result without prices has `price_minor: null`. Version 0.1.0 refuses these records.
- **R6 restated**: start with everyone, drop whoever's conditions the group doesn't meet, and repeat. For offers with prices and no roles the result is the same as before. The 12 earlier vectors are unchanged, and three new ones cover roles.
- `settleTrace` throws for offers without prices or with roles. Use `settleRounds`, which works for every offer.
- **Withdrawal** (protocol rule R2a): a new record type, `accord.withdrawal`, takes its signer out of an offer before it closes, finally for that key. `selectApprovals` and `verifyAndSettle` now take an offer's approvals **and** withdrawals: use `settlementEntries(entries, offer, coalitionId)` instead of filtering for approvals. `withdrawnSigners` lists who has left.
- **Security:** a copy of an approval that its signer has since replaced, even with the signature rewritten into a second valid one, no longer brings the old terms back (R2). Pledges and approvals accept an optional `revision`, so a signer can return to earlier terms on purpose. Version 0.1.0 is affected, and rejects records with a `revision`.
- Three signed vectors cover these cases. The nine published ones are unchanged and give the same results.
- Discovery (protocol rule R11): `advertiseOffer`, `advertisedOffers`, `classifyAdvertisedOffer` and `agentView`, plus `EXTENSION_KEY` and `OFFER_TAG`. An index entry is treated as a hint: offers become joinable only from pinned suppliers after full verification, and no index text reaches a model. Adverts use camelCase field names (`offerId`, `offerHash`, …), because the NANDA Index stores extension keys that way.
- `offerHash(offer)` and `verifyOffer(offer, { trustedSigners, purpose, now })`: identify an offer by the hash of the complete signed record, and check it's a valid offer from a trusted supplier before it's shown as joinable (`approve`) or used to check a past settlement (`verify`). Protocol rule R10.
- The settlement schema's description of `inputs_hash` now says it covers the offer as well as the approvals; the hash itself is unchanged.
- `settleTrace(offer, approvals)`: the settlement search with every step recorded, for explaining or animating a result. `settle` is unchanged, and `settleTrace(...).result` always equals it.

## 0.1.0 (2026-11-30)

First tagged release. Record format version `"0.1"`.

- Records: `accord.offer`, `accord.pledge`, `accord.approval`, `accord.ack` and `accord.settlement`, with closed JSON Schemas (draft 2020-12).
- Signing: ECDSA P-256 over RFC 8785 canonical JSON. Signer IDs are RFC 7638 JWK thumbprints. Browser keys are non-extractable by default.
- Offer validation: tiers must not rise in price as the group grows.
- Settlement: deterministic largest-group search over signed approvals, with `inputs_hash` pinning the inputs used. The result doesn't depend on input order.
- Examples: `quickstart.mjs` (offline) and `verify-coalition.mjs` (checks a relay's public log).
