# Changelog

## Unreleased

- `settleTrace(offer, approvals)`: the settlement search with every step recorded, for explaining or animating a result. `settle` is unchanged, and `settleTrace(...).result` always equals it.

## 0.1.0 (2026-11-30)

First tagged release. Record format version `"0.1"`.

- Records: `accord.offer`, `accord.pledge`, `accord.approval`, `accord.ack` and `accord.settlement`, with closed JSON Schemas (draft 2020-12).
- Signing: ECDSA P-256 over RFC 8785 canonical JSON. Signer IDs are RFC 7638 JWK thumbprints. Browser keys are non-extractable by default.
- Offer validation: tiers must not rise in price as the group grows.
- Settlement: deterministic largest-group search over signed approvals, with `inputs_hash` pinning the inputs used. The result doesn't depend on input order.
- Examples: `quickstart.mjs` (offline) and `verify-coalition.mjs` (checks a relay's public log).
