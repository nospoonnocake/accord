# Accord threat model (v0.1)

Rules: `protocol/semantics.md` · Code: `packages/accord-core`, `relay/`

Accord lets households that don't trust each other, or the suppliers, form a buying group without handing their budget or address to a broker. This page says what it protects, against whom, and **what it doesn't**. Every "stopped" claim links to a test that runs in CI.

## What we protect

| Asset | Where it lives | Who must never get it |
|---|---|---|
| A household's **exact price ceiling** | A local form field in the household's browser; used only to screen offers locally | Neighbours, suppliers, the relay, the LLM provider |
| The visitor's **LLM key** | The browser, on the household origin only (spec §4) | Peer sites (suppliers), the relay, any other origin |
| **What a household agreed to** (band, authorised price, minimum group) | Signed records in the public log | Nobody may alter it, or forge one in the household's name |
| **The settlement outcome** | The relay's signed settlement | Nobody may misstate the size, price or who's included |

## Who we defend against

- **A malicious or curious supplier:** wants buyers' limits, wants to tip a group over its threshold, or wants to change its offer after people approve.
- **A dishonest or faulty relay:** could alter, drop, reorder or invent records, or announce a false result.
- **A malicious peer network:** its instructions run in the household's browser as model input (spec §5, "untrusted instructions").
- **Another script or site:** wants the visitor's key or records.
- **The model itself:** may hallucinate prices or try to act without the user.

## Threats and controls

### Stopped (by construction, and tested)

| Threat | Control | Test |
|---|---|---|
| Forged or altered pledge or approval | ECDSA P-256 signature over canonical JSON; the signer ID is the key's thumbprint | `settle.test.js`: forged approval, swapped signer; smoke: tampered pledge |
| Replay to inflate the count ("19 becomes 20") | One record per key; the relay matches the hash of the whole record | `settle.test.js`: replayed approval; smoke: replay keeps the count at 20 |
| **Old terms brought back:** someone resubmits a household's earlier public approval after it changed its terms or withdrew, as is or with the signature rewritten into a second valid one (possible for ECDSA without the key) | A repeat is recognised by its signed content, so replaced terms never return (R2). A withdrawal is final for its key wherever it sits in the log (R2a), and the relay refuses later records from that key | `settle.test.js`: exact copies and rewritten signatures after a change and after a withdrawal; three signed vectors; smoke: refused after withdrawing |
| Approval lifted from another street that uses the same offer, to inflate the count | Every approval is signed for one `coalition_id`. The relay refuses others, and settlement and every verifier count only approvals for the coalition being checked | `settle.test.js`: approval for another coalition; `verify-cli.test.js`: a relay that counts one and signs the result is caught |
| Extra data riding inside a signed record (an address, the ceiling) | Closed JSON Schemas, checked by the relay before the signature and again by `verifyAndSettle` | `schemas.test.js`; `settle.test.js`: extra field in a signed offer or approval; smoke: signed pledge with `address` rejected |
| Supplier changes its offer after approvals | Offers are signed; approvals bind to `offer_id` and `expires_at` | `settle.test.js`: tampered offer |
| **Offer swap:** the street, relay or a receipt uses a different offer from the one the household was shown, including a different offer validly signed under the same `offer_id` | An offer is identified by the hash of the complete signed record, signature included (R10). The household verifies the discovered offer, the street refuses a relay offer whose full hash differs, and the approval preview, receipt and `/verify` all show the same hash. Changing or re-signing an offer means a new `offer_id` | `offer.test.js`: same-ID substitution, re-signing; `sites/check-rejected-offers.mjs` (browser): altered supplier record and same-ID substitution refused before joining; `ops/check-offer-chain.mjs`: supplier offer → street → receipt → recomputed log, one hash; `ops/check-verify.mjs`: a shortened hash isn't accepted |
| Offer from an unknown supplier key, or a supplier origin rewritten in transit | Households pin the supplier signer ID (the relay's `SUPPLIER_IDS`); `supplier.origin` is part of the signed body | `offer.test.js`: untrusted key, rewritten origin. The relay also refuses offers from keys outside `SUPPLIER_IDS` (`unknown_supplier`; enforced, not yet covered by the smoke test) |
| Supplier site and relay drift apart | The supplier site publishes the relay's signed offer byte for byte | CI: `ops/sync-offer.mjs --check`; live: `ops/check-offer-chain.mjs` against the deployed supplier |
| **A vendor's page reads the buyer's limit** (CrowdCheckout): script on the vendor's site sees anything typed into it | The basket on the vendor's site is read-only and never asks for a limit. Join opens the buyer's own page (the household site's `/join`), which reads the offer from the relay, checks it against pinned vendor keys and the hash in the link, and sends only a tier price at or under the limit | `check-crowd-checkout.mjs` (headless Chrome, production headers): the venue page sends nothing; the limit typed on the join page appears in no request from either page; a link with a mismatched hash is refused |
| **A buyer loses their place** (CrowdCheckout): the reply is lost or the tab closes, so they join again as a second signer, or can't tell later whether they were included | The join page saves the signed records, the relay's acks and a non-extractable key in the browser before sending, and only ever resends those same records. A receipt link with public identifiers reopens the result from the log elsewhere. The private limit is not stored. Two browsers or cleared storage can still make two signers: see the limits below | `check-crowd-checkout.mjs`: an approval whose reply was lost is counted once after the tab is closed and reopened; the stored copy holds no limit and no exportable key; the result reopens after the offer's date from the saved copy and from the link in an empty browser; a log without the buyer's acknowledged approval is reported instead of shown as a result |
| **A fake vendor basket**: someone opens a relay group for an offer the vendor never signed, or edits a published `offer.json` | The relay opens a basket only for a validly signed offer from a listed vendor key, named after the offer's full hash; the element refuses an offer whose signature fails or, when the page pins one, whose signer differs | `smoke.mjs`: unknown vendor (403), tampered offer and missing offer refused; `basket.test.js`: self-signed offer refused when the signer is pinned; `check-crowd-checkout.mjs`: a tampered `offer.json` gets no Join link |
| **Spoofed index entry** (R11): an agent index advertises a fake offer, a lookalike supplier site, or a trusted name with another key | An index entry is a hint. Only a pinned supplier signer and origin pair is fetched at all; the fetched offer must then verify, match the advertised offer ID, origin, package and full hash | `discovery.test.js`: unpinned or mismatched pairs are untrusted and never fetched; altered, re-signed, wrong-package, wrong-origin, wrong-ID, expired and mismatched offers are invalid. `check-found-offers.mjs` (household page in Chrome): an unlisted supplier is shown as not trusted and never contacted, a pinned supplier with a mismatched hash gets no join link, and each verified offer opens a street on that exact offer. `check-discovery.mjs` checks the live NANDA entry daily in CI |
| **Prompt injection through index text** (R11) | Index names and descriptions never reach the model: it gets `agentView`, which holds only fields from verified offers and counts the rest | `discovery.test.js`: an injection string in the entry and in an untrusted offer never appears in the agent's view. `check-found-offers.mjs`: the household agent calls `find_offers`, and the index description and the untrusted supplier's address never reach the model's input |
| **The agent prepares bad terms** (R12): the model picks a dearer offer, invents a price or a group size, or is talked into committing | It has no tool that signs, pledges or joins, and no key or limit. It supplies an offer ID and a group size; the page takes the price from the verified offer, refuses anything else, and compares the choice with the other verified offers. The person enters their limit on a page with no agent, and signs there | `prepare-terms.test.mjs`; `check-prepared-terms.mjs` (Chrome, scripted model, live relay): a made-up size and offer are refused, a dearer choice is flagged against the visitor's own number, nothing goes to the relay until the person signs, and their limit is in no request |
| **The agent commits the person to something they didn't agree to** (R12): the model misunderstands, is hijacked by text it reads, or just claims it's done | Only for offers without prices. The person approves a card of limits with a button the model can't press. The page holds the key and checks every request against the card: the offer's hash, the role, their group size, and one commitment only. The page says they're in only after the relay's receipt verifies, whatever the model says | `agent-limits.test.mjs`; `check-agent.mjs` (Chrome, scripted model, live relay): a commitment before approval, the wrong role, a smaller group, a preferred role that doesn't work and a second commitment are all refused; a model that says it's done without signing is not believed |
| **The agent shows the person the wrong limits** (R12): it reads “I'd rather not heal” as “healer first” | Not prevented. The card shows the limits in plain words, editable, before anything can be signed, and the person can withdraw until the group closes (R2) | The card's fields are what is checked and signed; `check-agent.mjs` reads them back |
| Discovery widening what the page can reach | The household's `connect-src` gains one fixed origin (`https://api.nandaindex.org`); untrusted suppliers are never contacted | `ops/check-headers.mjs`: no wildcard in any `connect-src`; the NANDA Index allowed only on the household's pages |
| **A group that looks complete but can't work** (R3a): an organiser or relay claims a raid is on without enough healers, or edits someone's role | The needs are in the organiser's signed offer, each role is in its owner's signed approval, and R6 is recomputed by everyone | `roles.test.js`: a forged role doesn't count, 40 people with 3 healers is no deal; `check-raid.mjs`: an edited role, an inflated result and a tampered call are caught |
| Supplier offer whose price rises with group size (makes settlement ambiguous) | `validateOffer` rule R3; relay rejects | `settle.test.js`: rising tiers |
| Late approvals counted | Approvals after `expires_at` are rejected by the relay and ignored by settlement | `settle.test.js`: late approval |
| Relay announces a false result | Settlement is deterministic (R6); anyone re-runs it from the public log, and `inputs_hash` pins the inputs | Smoke: independent recompute matches; the street page verifies in the browser and catches a modified log |
| Model invents a price or offer | Prices shown come from the verified signed offer in the action receipt, never from model text | CI browser test: the offer card reads the action receipt and shows it only after `verifyOffer` passes |
| Model submits on the user's behalf | The relay's MCP endpoint has no write tool; page code submits only after the user confirms the exact record | Smoke: MCP lists 3 read-only tools |
| Key exfiltration by an injected script | CSP: `script-src 'self'`; `connect-src` limited to the site, its peers, the relay and the listed LLM routers | `ops/check-headers.mjs`: `example.com` blocked |
| Clickjacking the household page | `frame-ancestors 'none'` (except `bridge/`) | `ops/check-headers.mjs` |
| Peer receives the key or private context, or swaps the router | The runtime sends the key only to the selected router (spec §4); no `sly_data` is passed to peers; a peer's declared router is ignored | `ops/check-interop.mjs` (checks 5 and 6) |

### Detected, not prevented

| Threat | What happens |
|---|---|
| **Relay drops a valid approval** and publishes a result consistent with the rest | Signatures can't show an omission. But the relay signs an `accord.ack` for every record it accepts, so **the omitted household holds proof the relay had its approval**. Its page can compare the receipt with its ack and flag the omission publicly |
| Relay withholds the log or goes offline | Visible to everyone; nothing settles. Records already acknowledged stay provable |

### Not stopped (stated limits)

| Limit | Why | What we do instead |
|---|---|---|
| **One person controlling many keys** (fake households) | A signature proves which key signed, not that a home exists. There's no identity layer | Say so. Real deployments would need two separate things: agent identity, for example through a registry such as NANDA's, and an independent proof-of-residence check for the household itself. Both are outside this version |
| **Roles are self-declared, and nobody has to turn up** (R3a) | A signature shows that a key claimed "healer", not that the person can heal, and nothing records what happened after the deal | Say so on the organiser's page. Proof of skill or attendance would need someone trusted to sign it, which is outside this version |
| **Without a price there is little to keep private** | The role and conditions a person signs are public, under a key and not a name | The join page says "signed and public" before they sign |
| **Leaving at the last moment** | Anyone can withdraw until the offer closes, so a group can shrink just before it settles, on purpose or not | Nobody is ever committed beyond the price and group size they signed (R6), so the result is a worse deal within their terms or no deal. Deposits or a cut-off for withdrawals would need payments, which are out of scope |
| **Information each round reveals** | Publishing a band, a projection or an outcome leaks something; even one rejected offer does | Bands are coarse; the exact ceiling never leaves the device. We claim *controlled disclosure*, not zero leakage |
| **Truthful reporting** | The tier rule isn't designed to make suppliers or households reveal true values | Like the commerce arbiter demo, we claim a deterministic, verifiable rule, not an incentive-compatible mechanism |
| **What the LLM provider sees** | Anything typed in the chat goes to the visitor's chosen provider | The page says so next to the chat box; the ceiling is a form field, not chat text |
| **Malicious peer instructions** influencing the household's model | Spec §5: peer definitions are untrusted model input | Writes need user confirmation in page code; prices come from signed data, so a manipulated model can mislead in chat but can't commit the household |
| **Payment and supplier liability** | Out of scope | A settlement is a signed agreement to buy, not a payment |
| **An index or relay leaving offers out** (R11) | Discovery shows what an index returns; it can't prove nothing was omitted | Say so. Everything shown is checkable; completeness isn't claimed. A household can compare several indexes or relays |
| **Relay availability** | A single relay instance | Cloudflare Durable Objects; open-source relay so anyone can run another |

## Trust boundaries at a glance

```
Household browser (ceiling, key, signing key)  ──signed records only──▶  Relay (log, acks, settlement)
        │                                                                    ▲
        │ consent card, then the peer network runs locally                   │ signed offers
        ▼                                                                    │
Supplier network (untrusted instructions)  ◀── shared read action (offer.json) ── Supplier site
        │   the household verifies the signed offer (pinned key) and compares its full hash with the relay's
        │
        └── model calls go only to the visitor's chosen LLM router (CSP-enforced)
```
