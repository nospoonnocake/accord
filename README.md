# Accord Coalition Protocol

[![CI](https://github.com/nospoonnocake/accord/actions/workflows/ci.yml/badge.svg)](https://github.com/nospoonnocake/accord/actions/workflows/ci.yml)

> **When AI agents act for different people, those people should be able to agree on something together without handing a platform, a broker or a model more than the terms they chose to sign.**

**Accord is an open protocol for that: a commitment layer for agents on independent websites.** Each person signs a conditional commitment (“I’m in at up to £8,500 if at least 20 join”), a relay only keeps the signed records, and a fixed rule that anyone can rerun decides who is in.

**People set the limits. Their agents act inside them. Accord verifies the agreement.**

**It’s a protocol for products to use, not a product.** The sites here are examples of what can be built on it. A street buys solar panels, fans book a band, and 40 players agree to a raid with no money involved. All three use the same records, relay, settlement rule and verifier.

[![The household demo's home page: “Group deals your neighbours can trust”, a short explanation of Accord, links to try the demo street or check a settled one yourself, and a street with 19 homes pledged at £8,900, one short of £8,500.](sites/images/accord-dark-cut-header.png)](https://accord-household.pages.dev/)

## Why Accord is different

Agents usually act for one person. Agreements between many people usually run through a middleman: a platform or organiser who sees everyone’s limits, decides the outcome and asks to be trusted. With Accord, no middleman makes that decision. Each person’s limit stays on their own device, only the condition they accept is published, and anyone can recompute the outcome from the signed records. When conditions conflict (one will pay £8,900, another only £8,500, a third joins only if 20 homes do), Accord settles the largest group that satisfies everyone included, or there’s no deal.

**The main example is neighbourhood solar.** With 19 simulated households, the projected price is £8,900 per installation. Join as the twentieth and it drops to £8,500. Your exact budget stays in a private field in your browser, and you decide whether to approve the advertised price and group size. The same code settles a community broadband deal, a concert booking and a game raid. Accord covers agreements where each commitment depends on who else joins, on terms you can state as “at least”: how many people, at what price, and how many in each role.

![How it works, in three steps: the supplier signs an offer with a price for every group size, each household signs the price and group size it accepts, and a public rule settles it that anyone can re-run. Below: why counting sign-ups isn't enough, and what each household keeps after it settles.](sites/images/accord-dark-cut-group-deal.png)

## Try the public demo

**Send your agent.** A raid needs 40 players, at least 4 of them healers. 39 simulated players have said yes, 3 of them healers. Open [your agent](https://accord-household.pages.dev/agent/) and tell it what you’d agree to: “I’d rather play damage, but I’ll heal if that’s what it takes. Only if 40 of us go.”

1. **It shows you a card of limits:** the roles you’d take, in order, and the smallest group you’d join. Change anything that’s wrong, then approve. Nothing can be signed before that.
2. **It works out what the group needs.** It finds the signed call and tries your roles against everyone who has said yes. With you as damage it’s 40 players and no raid. With you as a healer, the raid is on.
3. **The page signs, not the AI.** It holds your key and checks each request against your card. The group sees “healer, if at least 40 go”. It never sees that you’d rather have played damage.
4. **Try to make it go wrong.** Buttons send the requests a confused or hijacked AI might send: a role you didn’t choose, a smaller group, a second commitment. Each is refused, with the reason.

The AI runs on your own provider key, and what you type goes to that provider. With no key, fill in the card yourself and the rest works the same. This works only for calls with no price: where money is involved, you sign the exact terms yourself ([rule R12](protocol/semantics.md)).

**Become the twentieth household.** Open [the demo street](https://accord-household.pages.dev/street). The relay creates a fresh group with 19 labelled simulated neighbours, and the page walks you through six steps on one board. The board has two sides, shown one at a time. **On the website** is the page a household would use: what is being bought and from whom, the group on your street, an order summary, and a clear confirm and cancel at every decision. **Behind the scenes** opens after each thing you do and shows what the browser and the relay did, one step per click: a note pops up beside the thing it describes, and a click anywhere (or →) moves on, with Back if you want to see a step again. Each value is marked as checked in this browser, reported by the relay, or the relay’s published code. The website never waits on the explanation: it moves on as soon as the relay answers.

- **Find a group.** A product page with the group on your street. Behind it: your browser makes a signing key, downloads the street’s log and checks all 39 signatures in it, checks the supplier’s offer against a pinned key, and recomputes the projection itself beside the relay’s summary.
- **Private ceiling.** Set your real budget on a price ruler. A network ledger lists every request the page has made, searches what was sent for your ceiling, and shows the one host the page’s policy allows. A draft record with an extra field is refused by the same schema check the relay runs.
- **Pledge and approval.** You choose terms and confirm an order summary. Behind the scenes, the record was built before you confirmed (sorted into canonical JSON, signed by a key that stays in the vault, hashed) and held until you did; then it is followed through the order of checks in the relay’s published code and into the public log. The relay’s signed acknowledgement is checked against your hash and kept. The approval is shown growing out of the pledge, so the tie to the signed offer is the thing you watch.
- **Settle.** Close the demo window with the on-page button. The relay is drawn as a closed box: approvals in, one signed claim out.
- **Verify.** Your browser downloads the log again and runs five checks: the records, every signature, the acknowledgements, the settlement rule beside its own code, and whether every record you hold an acknowledgement for, your pledge and your approval, is really there. Then break a local copy three ways and watch which check catches it, including the one only you can prove: a relay that dropped your approval before settling.

Approval is a separate choice from pledging, and you can finish without it. This flow requires no AI provider key.

**Bring someone with you.** After you pledge, the page gives you a link to your street. Whoever opens it joins the same street from their own browser, with their own key, and can pledge and approve before the group closes. On the receipt, **What if neighbours walked away?** takes just enough approvals out of a local copy to drop the group below the supplier’s minimum, so you can see a deal fall through: no deal, and nobody is committed.

**Check the result yourself.** The [verifier](https://accord-household.pages.dev/verify) opens on a street the relay settled earlier (20 homes at £8,500) and recomputes it in your browser, with nothing to click first: every signature, the relay’s acknowledgements and the settlement rule. Then try to cheat: lower one approval’s price, inflate the published result or hide an approval, and watch verification fail: an evidence chain shows which hash link breaks, and an animated settlement search shows the group the records really support. See **what happens when the deal changes**: one neighbour withdrawing can collapse a deal that a simple counter would still show as “19 in”. The same page settles a second, unrelated deal (community broadband) with exactly the same code, and a what-if lab lets you set up conflicting households yourself.

**Ask the supplier through the agent.** To see the cross-site agent exchange:

1. Open the [household site](https://accord-household.pages.dev/) and scroll to **Ask the supplier through an AI assistant**. In step 1, connect a provider or enter your key under **AI model settings**. The demo defaults to OpenAI with `gpt-4.1-mini`. Your chat messages go to your selected provider, so keep addresses and personal budgets out of chat.
2. In step 2, select **Request group offer**. The page scrolls to the permission card in step 3, which shows the supplier and the exact request for a 4 kWp solar installation with a 5 kWh battery.
3. Select **Allow**. The household page checks the offer’s signature against the supplier key it pins, then shows Lumenfold Solar’s terms in step 4: **£8,900 per household for 15 or more homes** and **£8,500 for 20 or more**. If the check fails, no terms are shown.
4. **Join a group for this offer** opens the demo street with the offer’s ID and hash. The street page refuses to start if its offer has a different hash.

**Let the agent choose, then you sign.** In the same panel, say how many homes you expect to join and select **Compare and prepare terms**. Your agent searches the NANDA Index, compares the verified offers (Sunmere is cheaper at 19 homes, Lumenfold at 20, Sunmere again at 30) and prepares terms. The page takes the price from the signed offer, checks the choice against the other offers itself, and says so if another is cheaper. **Review and sign** opens the join page with the terms filled in. You enter your limit there, where the agent can’t see it, and what you choose is what gets signed. The agent has no tool that can sign or join ([rule R12](protocol/semantics.md)).

Lumenfold is a simulated supplier, and the neighbours on the demo street are simulated. You can also inspect the terms directly on the [supplier site](https://accord-supplier-a.pages.dev/).

**Languages and themes.** The household and supplier sites are in English, French, German, Polish and Spanish, and the household site has a light and a dark theme. It starts in the browser’s language and the system’s theme; the header menu and button change them, and the choice is kept in that browser. English is the source text. The four translations are in each site’s `lang/` folder and were machine-made, so a native reader’s corrections are welcome. The assistant panels (the agent runtime’s own interface) and the AI model’s replies are not translated. After changing any text, run `node ops/l10n-keys.mjs` (add `--site sites/suppliers/supplier-a` or `supplier-b` for a supplier) to list what needs translating; CI fails while a string has no translation.

## CrowdCheckout: a group basket for any vendor's site

[CrowdCheckout](packages/crowd-checkout/README.md) packages Accord for sellers. A vendor whose price only works at volume (a private gig, a bulk order, a seat-based service) publishes a signed offer with price tiers by group size and adds two lines of HTML to their own page:

```html
<script type="module" src="vendor/crowd-checkout/crowd-checkout.js"></script>
<crowd-checkout offer="offer.json" signer="…your signer ID…"></crowd-checkout>
```

[![The Larkspur Hall example page: “Book the band together.” over a photo of a concert crowd, and a CrowdCheckout basket with a demo group of 59 simulated people: £120 each is reached, £95 each needs one more, and the button says “Join as number 60”.](sites/images/accord-dark-cut-crowdcheckout.png)](https://accord-venue.pages.dev/)

The basket checks the offer's signature in the visitor's browser, then shows the tiers, how many have joined (from the relay's public record), what the next tier needs and the time left. **Join never happens inside the vendor's page.** Script on a vendor's site could read anything typed into it, so Join opens the buyer's own page, where they choose the most they'd pay; only a tier price is sent. They can close the tab and come back later: the same browser remembers their place, and a receipt link opens the result on any other device. Until the group closes, they can sign new terms or withdraw. Agents join the same group through the relay.

- **Try it:** [Larkspur Hall](https://accord-venue.pages.dev/) is a simulated venue booking a band: £120 each once 40 people join, £95 at 60. Its demo group has 59 simulated fans, so you can be the 60th, then check the result in the verifier.
- **The solar suppliers use it too:** [Lumenfold](https://accord-supplier-a.pages.dev/) and [Sunmere](https://accord-supplier-b.pages.dev/) show their offers with the same element.
- **For vendors:** `crowd-checkout keygen`, `sign`, `open` and `advert` make a signing key that stays on your machine, sign your terms, open the public basket on the relay and print your NANDA Index entry.

Not in v0.1: taking payment (a joined pledge is a signed, conditional commitment, not money; a card hold charged only if the group closes is the next step), hosted vendor accounts, and platform plugins.

## Same protocol, no money: the raid

A raid needs 40 players, at least 4 of them healers. 39 simulated players have said yes, 3 of them healers. [Pick a role](https://accord-raid.pages.dev/):

- **As damage:** 40 people have said yes, and there is no raid. It is still a healer short, and nobody is committed.
- **As a healer:** the raid is on, and anyone can check why.

[![The raid organiser’s page: “Forty players. Four healers. Or nobody goes.” beside a player at a monitor showing an invented fantasy game. 39 simulated players have said yes, “Healer” is chosen, and the page says “The raid is on: 40 players, 4 of them healers.”](sites/images/accord-raid.png)](https://accord-raid.pages.dev/)

A poll would say “40 yes” both times. The organiser’s page publishes a signed call with no price in it, and you sign your role and conditions on your own page. From there it is the same receipt, withdrawal, public log and verifier as the solar street. The group and the game are invented. Roles are self-declared, and Accord settles who agreed, not who turned up. This is the raid the [agent page](https://accord-household.pages.dev/agent/) joins for you. ([Site](sites/raid/), [rules R3a and R6](protocol/semantics.md).)

## What you could build on it

| Idea | What people sign | Status |
| --- | --- | --- |
| Group orders, shared bookings, energy tariffs | “Up to £X if at least N join” | **Works today:** the solar, broadband and concert examples |
| Raids, scratch teams and bands | “I’ll play this role if at least N come, with enough in each role” | **Works today:** the raid example |
| Volunteer days | “I’ll come if at least 12 do, with 2 first-aiders” | **Works today**, with the same fields |
| Open-source sprints | “I’ll work on this if two reviewers and a maintainer do too” | **Works today** for who commits. Checking the work needs an extension |
| Pooled research data | “I’ll share mine if at least 50 others do” | **Works today** for the agreement. Moving the data safely needs an extension |
| Finding a time that suits the group | “Any Saturday, if at least 10 can make the same one” | **Needs an extension:** one offer has one set of terms |
| Crowdfunding to a target | “I’ll give £X if the total reaches £Y” | **Needs an extension:** groups are counted by people, not by amount |
| Limited places | “At most 12 people” | **Needs an extension:** with maximums there can be several equally good groups, so the rule would need a fair way to choose |

## How group approval works

The protocol extends the offer demo with conditional pledges and signed approvals. Each household screens an offer against its exact ceiling locally. Its approval names the offer, the highest **advertised tier price** it accepts, and the smallest group it will join.

At expiry, the settlement algorithm finds the largest group whose members all accept its size and price. If only 19 of 20 pledging households approve, the remaining 19 can settle at £8,900 only if all 19 accepted that price and group size. If just 14 qualify at that tier, nobody is committed.

The rule isn’t specific to solar. In the broadband example, a provider offers £33 a month if 25 homes join and £28 if 40 do. Of 38 homes, 10 will only pay £28 and 8 join only if 40 do, so no group of 25 or more agrees at either price: no deal. Two more homes that accept £28 make 40, and then all 40 settle at £28. The same `accord-core` settles both, unchanged ([tests](packages/accord-core/test/broadband.test.js)).

### Where data goes

```mermaid
flowchart LR
  subgraph B["Household browser"]
    C["Exact ceiling<br/>(never leaves the page)"]
    K["Signing key<br/>(non-extractable)"]
    A["Household agent"]
  end
  S["Supplier site<br/>signed offer, read-only action"]
  R["Accord relay<br/>signed records, acks, settlement"]
  V["Verifier<br/>any browser, same accord-core"]
  L["Visitor's chosen LLM provider"]
  A -- "after consent: supplier's agent runs locally" --> S
  A -- "chat only" --> L
  K -- "signed pledge and approval, after the user confirms" --> R
  R -- "public signed log" --> V
```

The supplier’s agent never receives the visitor’s key or private context, and can’t change which model provider is used ([conformance evidence](protocol/CONFORMANCE.md)). The relay never sees the ceiling, only the advertised tier and minimum group size each household signs. The [threat model](protocol/THREAT-MODEL.md) lists what is stopped, what is only detected, and what is out of scope.

### What verification establishes

A signature attributes a record to a signing key and makes changes to its contents detectable. Deterministic settlement lets an independent reader take the published offer and approvals and reproduce the participants, group size and price. One person can control several keys. A relay can also omit a submitted record and publish a result consistent with the remaining inputs. Real-world household uniqueness and log completeness are outside those guarantees.

| Component | Role |
| --- | --- |
| [Household site](sites/household/) | Requests supplier terms through the browser agent runtime and displays the receipt after consent. Finds and compares signed offers advertised in the NANDA Index, joining only those from suppliers it already trusts. |
| [Agent page](sites/household/agent/) | A person’s own agent for calls without a price. The AI fills in a card of limits; after approval, [`limits.js`](sites/household/agent/limits.js) decides what may be signed. |
| Supplier sites: [Lumenfold](sites/suppliers/supplier-a/), [Sunmere](sites/suppliers/supplier-b/) | Two independent simulated suppliers, each on its own website with its own brand and signing key, publishing a signed offer and its price tiers through a read-only site action. Each page shows its offer with the same `<crowd-checkout>` element vendors can use, and opens a demo street on that exact record. |
| [Raid organiser’s site](sites/raid/) | A simulated gaming group. Publishes a signed call with roles and no price, checks it in the visitor’s browser, and links to the visitor’s own page to sign. |
| [Protocol core](packages/accord-core/README.md) | Dependency-free JavaScript for P-256 signing, offer validation and deterministic settlement. Reusable on its own: quickstart, API and examples. |
| [Protocol rules](protocol/semantics.md) | Defines the public records, consent conditions and settlement examples. |
| [Relay](relay/API.md) | A Cloudflare Durable Object stores each street’s signed records and settles its group offer. HTTP and read-only MCP interface in [API.md](relay/API.md), internals in [DESIGN.md](relay/DESIGN.md). Agents can find the MCP service through its [server card](https://accord-relay.accord-relay.workers.dev/.well-known/mcp/server-card.json) and the [NANDA Index entry](https://api.nandaindex.org/api/v1/index/accord-relay) (`accord-relay`). |
| [Verifier](sites/household/verify.html) | Recomputes any settlement in the browser, animates the settlement search from `settleTrace`, and demonstrates tampering. |

## What we test

Every push runs these in [CI](.github/workflows/ci.yml); the live checks also run daily against the deployed sites and relay. Each site publishes the commit it was built from (`/version.json`); the live checks run from that commit, and CI reports separately how far each site lags `main`.

| Area | What is checked | Where |
| --- | --- | --- |
| Settlement rule | 20 approve at £8,500 → 20 settle at £8,500 · 19 authorise £8,900 → 19 settle at £8,900 · only 14 qualify → no deal · everyone requiring 20 → no deal · input order doesn’t change the result | [`settle.test.js`](packages/accord-core/test/settle.test.js) |
| Attacks | Replayed approval doesn’t inflate the count · an old approval, even with its signature rewritten, can’t undo a withdrawal or bring back replaced terms · forged or altered approval rejected · signer swapped · late approval · approval for another offer · tampered offer · offer whose price rises with group size | [`settle.test.js`](packages/accord-core/test/settle.test.js) |
| Second domain | Broadband: 38 homes → no deal, 40 → all at £28, using the same code | [`broadband.test.js`](packages/accord-core/test/broadband.test.js) |
| Properties | 3,000 random coalitions per property, all seeded: matches a brute-force reference · every included household accepts the final price and size, and nobody eligible is left out · record order never matters · one more flexible household never shrinks the group or raises the price · forged approvals never change a signed result | [`properties.test.js`](packages/accord-core/test/properties.test.js) |
| No price, and roles | 40 people with 3 healers is no raid, and 4 healers make it one · a forged role or an unexpected price doesn’t count · on 4,000 random groups, the rule finds the same largest group as trying every possible subset, and for priced offers it matches the earlier rule | [`roles.test.js`](packages/accord-core/test/roles.test.js) |
| Same result everywhere | 15 fixed signed cases (including a withdrawal that collapses a deal, attempts to undo one, a forgery and late approvals), reproduced exactly by Node and by headless Chrome running the browser copy. The relay’s Worker settles with the same code, and the smoke test and verifier compare its settlements byte for byte | [`vectors.test.js`](packages/accord-core/test/vectors.test.js), [`check-verify.mjs`](ops/check-verify.mjs) |
| Record format | Closed schemas: a signed record carrying an extra field (an address, a ceiling) is rejected · canonical JSON | [`schemas.test.js`](packages/accord-core/test/schemas.test.js), [`canonical.test.js`](packages/accord-core/test/canonical.test.js) |
| Relay | Tampered pledge rejected · replay keeps the count · extra field rejected · settlement recomputed independently · MCP exposes only read tools · vendor baskets open once per offer and refuse unknown vendors · a withdrawal moves the count and price back and is final for its key | [`smoke.mjs`](relay/test/smoke.mjs), against the live relay |
| Browser security | Page CSP blocks other origins · no framing · key never reaches the supplier · private context stays home · invalid, cyclic, over-budget and unapproved peers stopped with visible errors | [`check-headers.mjs`](ops/check-headers.mjs), [`check-interop.mjs`](ops/check-interop.mjs) |
| Walkthrough timeline | Stepped by the reader, one beat per press, with or without motion · never runs ahead of what has happened (a request still in flight holds it) · auto-play, where used, keeps each beat on screen for its minimum time | [`timeline.test.mjs`](sites/timeline.test.mjs) |
| Verifier page | The example street verifies on load, before any click · a fresh street passes all 9 checks · each tamper fails for the right reason · a shared link re-verifies and shows the offer’s full hash, computed in the page; a receipt link’s hash must match in full · what happens when the deal changes (20 → £8,500; one withdraws → no deal; five re-approve → 19 at £8,900) · broadband 38 → no deal, 40 → £28 · the animated scan, evidence chain and what-if lab end in the same results | [`check-verify.mjs`](ops/check-verify.mjs), on every push and daily against the live site |
| Signed-offer chain | The offer discovered on the supplier’s origin, the relay street’s offer, the approval preview, the receipt and `/verify` are one record with one full hash · an altered offer, an untrusted key, a re-signed offer and a different offer validly signed under the same ID are all told apart · the supplier site’s `offer.json` is the relay’s signed offer byte for byte · recomputing the public log with the discovered offer reproduces the settlement | [`offer.test.js`](packages/accord-core/test/offer.test.js), [`check-offer-chain.mjs`](ops/check-offer-chain.mjs) (this checkout and the deployed supplier), [`check-rejected-offers.mjs`](sites/check-rejected-offers.mjs), [`sync-offer.mjs`](ops/sync-offer.mjs) |
| Offer discovery | An index entry is only a hint: unknown suppliers are never contacted, an offer whose signature, origin, package or hash doesn’t match is refused, and index text never reaches the model · both verified offers open a street on that exact record · the live NANDA entry advertises exactly the signed offers, each served by its supplier and used by the relay | [`discovery.test.js`](packages/accord-core/test/discovery.test.js), [`check-found-offers.mjs`](sites/check-found-offers.mjs), [`check-discovery.mjs`](ops/check-discovery.mjs) against the live index |
| Agent-prepared terms | The price comes from the signed offer, not the model · a dearer choice, or one needing more homes than expected, is flagged · an unverified offer or made-up group size is refused · the agent has no tool that commits, and nothing reaches the relay until the person signs · the person’s limit is in no request and overrides the suggestion · the group settles with them in it | [`prepare-terms.test.mjs`](sites/prepare-terms.test.mjs), [`check-prepared-terms.mjs`](sites/check-prepared-terms.mjs) |
| Agent acting inside approved limits | Nothing is signed before the person approves · the first role that works is signed · a role that isn’t in the limits, a smaller group, another offer, a preferred role that doesn’t work and a second commitment are refused, whether a model or a button asks · priced offers are refused · a model that only says it’s done isn’t believed · the first choice is in no record or request · a lost reply isn’t counted twice | [`agent-limits.test.mjs`](sites/agent-limits.test.mjs), [`check-agent.mjs`](ops/check-agent.mjs) |
| CrowdCheckout | Basket state, tiers and next-tier counts · a tampered or self-signed offer is refused when the vendor's key is pinned · a missing basket shows as not open · join links carry only the offer ID, hash and demo flag · relay baskets open under the offer hash and refuse unknown vendors and tampered offers · in headless Chrome under production headers: the plain venue page shows the verified offer, a tampered `offer.json` gets no Join link, the join page refuses a mismatched hash, the private limit appears in no request, the visitor tips the demo group to 60 at £95, which the verifier recomputes, and a buyer who closes the tab can return: a lost reply is retried without counting them twice, the result reopens after the offer's date from the same browser or a receipt link, a public record missing their approval is reported, and they can change terms, withdraw and join again without being counted twice | [`basket.test.js`](packages/crowd-checkout/test/basket.test.js), [`smoke.mjs`](relay/test/smoke.mjs), [`check-crowd-checkout.mjs`](ops/check-crowd-checkout.mjs) |
| Raid, end to end | The organiser’s page checks its call and sends nothing, and a tampered call is refused · as damage: 40 yeses, no raid, and the verifier shows why · as a healer: it goes ahead, with no price in any record · editing a healer’s role, inflating the result or hiding an approval is caught · a player who asks for more healers than there are is dropped · changing role and withdrawing | [`check-raid.mjs`](ops/check-raid.mjs) |
| Cross-site agent and street flow | Consent card, supplier network loaded from its own origin, offer read from the supplier’s action receipt and shown only once its signature verifies · household delegates to `street_status`, which reads the live relay over MCP · a lost acknowledgement is retried without double counting · the street page reproduces the signed settlement and catches a modified log | [`check-local-offer.mjs`](sites/check-local-offer.mjs); the reference `check_partner.mjs`, daily against both live sites |

## Run the checks

From the repository root, use Node.js 22 or newer to run the protocol tests. No package installation or API key is needed.

```sh
npm --prefix packages/accord-core test
```

The cross-site browser test uses Chrome, two local origins, and scripted model replies. It exercises the consent card and the supplier’s actual read action. For a fresh checkout, fetch the Open Agentic Web reference tools at the revision used by this project.

```sh
git clone https://github.com/cognizant-ai-labs/agentic-web.git .upstream
git -C .upstream checkout 90d561d6185d3b5625f9d8055da4d259074af745
node sites/check-local-offer.mjs
```

Keep ports `8081` and `8082` free. Set `CHROME_PATH` to your Chrome executable on macOS, Linux, or a Windows installation outside the default path.

For an interactive local session, serve the two sites on different origins with the reference server, which sends the CORS headers a cross-site call needs:

```sh
node .upstream/skills/agentify-website/scripts/serve_site.mjs sites/household --port 8081 --open-as 127.0.0.1
node .upstream/skills/agentify-website/scripts/serve_site.mjs sites/suppliers/supplier-a --port 8082 --open-as localhost
```

## How Accord was built

Accord was built with the assistance of Anthropic Claude Opus 5.5 and Fable 5.2 and OpenAI Astra 6.2, for research, design review, coding and testing. Every change runs through the checks above.
