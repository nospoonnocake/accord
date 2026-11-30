# Accord

**Accord is an open protocol for AI agents on independent websites to coordinate conditional group agreements.** Participants sign the terms they’re willing to accept, and anyone can independently verify the settlement against the published records.

**Agents discover opportunities. People authorise commitments. Accord verifies agreements.**

Neighbourhood solar purchasing is the first working demonstration. With 19 simulated households, the projected price is £8,900 per installation. Join as the twentieth and it drops to £8,500. Your exact budget stays in the private field in your browser. You decide whether to approve the advertised price and group size.

## Try the public demo

**Become the twentieth household.** Open [the demo street](https://accord-household.pages.dev/street). The relay creates a fresh group with 19 labelled simulated neighbours. Enter a private ceiling, review your public pledge, and watch the projected price change. Approval is a separate choice. Close the demo window using the on-page button to see the signed settlement and whether your household was included. This flow requires no AI provider key.

**Ask the supplier through the agent.** To see the cross-site agent exchange:

1. Open the [household site](https://accord-household.pages.dev/) and enter your provider key under **AI model settings**. The demo defaults to OpenAI with `gpt-4.1-mini`. Your chat messages go to your selected provider, so keep addresses and personal budgets out of chat.
2. Select **Request group offer**. The consent card shows the supplier and the exact request for a 4 kWp solar installation with a 5 kWh battery.
3. Select **Allow** to see Harbourlight Solar’s terms. The household page reads the prices directly from the supplier’s action receipt. The example quotes **£8,900 per household for 15 or more homes** and **£8,500 for 20 or more**.

Harbourlight is a simulated supplier. The agent exchange displays an unsigned example quote. The demo street uses a signed supplier offer and simulated buying commitments. You can also inspect the terms directly on the [supplier site](https://accord-supplier-a.pages.dev/).

## How group approval works

The protocol extends the offer demo with conditional pledges and signed approvals. Each household screens an offer against its exact ceiling locally. Its approval names the offer, the highest **advertised tier price** it accepts, and the smallest group it will join.

At expiry, the settlement algorithm finds the largest group whose members all accept its size and price. If only 19 of 20 pledging households approve, the remaining 19 can settle at £8,900 only if all 19 accepted that price and group size. If just 14 qualify at that tier, nobody is committed. The same conditions could apply to a neighbourhood broadband installation or a group equipment order.

### What verification establishes

A signature attributes a record to a signing key and makes changes to its contents detectable. Deterministic settlement lets an independent reader take the published offer and approvals and reproduce the participants, group size and price. One person can control several keys. A relay can also omit a submitted record and publish a result consistent with the remaining inputs. Real-world household uniqueness and log completeness are outside those guarantees.

| Component | Role |
| --- | --- |
| [Household site](sites/household/) | Requests supplier terms through the browser agent runtime and displays the receipt after consent. |
| [Supplier site](sites/suppliers/supplier-a/) | Publishes Harbourlight’s price tiers through a read-only site action. |
| [Protocol core](packages/accord-core/) | Dependency-free JavaScript for P-256 signing, offer validation and deterministic settlement. |
| [Protocol rules](protocol/semantics.md) | Defines the public records, consent conditions and settlement examples. |
| [Relay design](relay/DESIGN.md) | A Cloudflare Durable Object stores each street’s signed records and settles its group offer. |

## Run the checks

From the repository root, use Node.js 22 or newer to run the protocol tests. No package installation or API key is needed.

```sh
npm --prefix packages/accord-core test
```

The cross-site browser test uses Chrome, two local origins, and scripted model replies. It exercises the consent card and the supplier’s actual read action. For a fresh checkout, fetch the organisers’ test tools at the revision used by this project.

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
