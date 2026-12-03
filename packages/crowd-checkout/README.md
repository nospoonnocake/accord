# CrowdCheckout

A drop-in group basket for a vendor's own website, built on the [Accord Coalition Protocol](../../README.md).

Some prices only work at volume: a private gig, a bulk order, a seat-based service sold to enterprises. CrowdCheckout lets a vendor offer that price to a group of individuals instead. The vendor publishes a signed offer with price tiers by group size and a deadline. People, or their agents, join. If enough join by the deadline, everyone in the group is committed at the best price the group reached. If not, nobody is. Version 0.1 records the commitment; it doesn’t take payment.

**Try it:** [Larkspur Hall](https://accord-venue.pages.dev/), a simulated venue: £120 each once 40 people join, £95 at 60.

## Install on your page

```html
<script type="module" src="vendor/crowd-checkout/crowd-checkout.js"></script>
<crowd-checkout offer="offer.json" signer="…your signer ID…"></crowd-checkout>
```

Serve `crowd-checkout.js`, `basket.js` and [accord-core](../accord-core/README.md) from your own site. In this repo, `node ops/sync-core.mjs <site>` then `node ops/sync-checkout.mjs <site>` copy them into `<site>/vendor/`.

| Attribute | Meaning |
| --- | --- |
| `offer` | URL of your signed offer (default `offer.json`) |
| `signer` | Your signer ID. Recommended: an offer signed by any other key is refused |
| `relay` | The Accord relay (default: the public demo relay) |
| `join` | The buyer's join page (default: the Accord household site's `/join`) |
| `demo` | Join opens a demo group with simulated members, which the visitor completes. Give it that group's size (`demo="59"`) to show the basket at that point, labelled as simulated |
| `crowd` | Draw one figure per place up to the last tier (200 at most), instead of a progress bar |
| `chart` | Also draw joins over time |
| `one`, `many` | What one buyer is called (default `person`, `people`) |
| `locale` | For numbers, money and dates (default: the page's `lang`) |
| `theme` | `light` or `dark` to override the system theme |

Restyle it with CSS custom properties on the element: `--cc-accent`, `--cc-on-accent`, `--cc-ink`, `--cc-muted`, `--cc-line`, `--cc-card`, `--cc-good`, `--cc-font`, `--cc-radius`. It fires `crowd-checkout:update` with the basket's state after every refresh (every 30 seconds while the page is visible).

## Publish an offer

```sh
node bin/crowd-checkout.mjs keygen vendor.jwk                    # once; keep the key private
node bin/crowd-checkout.mjs sign terms.json vendor.jwk offer.json # publish offer.json on your site
node bin/crowd-checkout.mjs open offer.json                      # open the public basket
node bin/crowd-checkout.mjs advert offer.json                    # your NANDA Index entry, for agents
```

`terms.json` is an Accord offer without its signature: `offer_id`, `supplier` (`name`, `origin`), `package` (`id`, `description`), `currency`, `tiers` (`min_group`, `price_minor`, prices never rising as the group grows), `min_group`, `issued_at` and `expires_at`. The relay opens baskets only for vendor keys it lists; on the public relay, ask the project to add yours, or run your own relay.

## What each side can see

| | Sees |
| --- | --- |
| **The vendor's page** | The signed offer and the relay's public record of the group. It never asks for, and never receives, anyone's limit |
| **The buyer's page** | Everything above, plus the buyer's own limit, which never leaves it. It checks the offer against pinned vendor keys and the hash in the link before showing Join |
| **The relay** | Signed records: each member's tier price and minimum group size. Not their limit, name or address |
| **Anyone** | The public log, from which the result can be recomputed (the [verifier](https://accord-household.pages.dev/verify) does this in a browser) |

## Coming back for the result

A real group can stay open for weeks, so the buyer's page keeps their place:

- **In the same browser,** the vendor's Join link reopens their place instead of letting them join twice, and `/join` on its own lists their groups. The browser stores the signed terms, the relay's receipts and a signing key that can't be exported. It never stores their limit.
- **On another device,** or if the browser's data is cleared, the receipt link shows the same result from the public record. It holds only public identifiers. Anyone who has it can tell which entry in the record is theirs, so it's worth keeping private.
- **Before showing a result,** the page works it out again from the group's signed records. If the relay acknowledged the buyer's approval and the record doesn't contain it, the page says so.

## Changing terms or leaving

Until the group closes, a buyer can sign new terms or withdraw from their own page. New terms replace the old ones under the same key and receipt link. A withdrawal is a signed record: the basket's count and price move at once, and nobody can undo it with a copy of the old approval. Joining again afterwards uses a new key. The other members are never moved beyond the price and group size they signed for. After the group closes, nothing can change.

## Not in v0.1


- **Payment.** A joined pledge is a signed, conditional commitment, not money. The next step is a card hold that is only charged if the group closes.
- **Hosted vendor accounts.** Vendors keep their own key, and joining the public relay's vendor list is manual.
- **Platform plugins** for Shopify or WooCommerce.
- **Consumer law.** Pre-order and cancellation rules vary by country; a vendor using this for real sales needs to meet them.
- **Translation of the basket itself.** It is English with locale-aware numbers and dates; the buyer's join page is in five languages.

## Tests

```sh
npm --prefix packages/crowd-checkout test   # basket state, offer checks, join links
node ops/check-crowd-checkout.mjs           # headless Chrome, end to end against the relay
```
