# Accord

Accord helps neighbours negotiate a group price for solar panels and battery storage. A household can ask an independent supplier what it would charge for a street of 15 or 20 homes before anyone shares an address or commits to buying.

## Try the public demo

1. Open the [household site](https://accord-household.pages.dev/) and enter your provider key under **AI model settings**. The demo defaults to OpenAI with `gpt-4.1-mini`. Your chat messages go to your selected provider, so keep addresses and personal budgets out of chat.
2. Select **Request group offer**. The consent card shows the supplier and the exact request for a 4 kWp solar installation with a 5 kWh battery.
3. Select **Allow** to see Harbourlight Solar’s terms. The household page reads the prices directly from the supplier’s action receipt. The example quotes **£8,900 per household for 15 or more homes** and **£8,500 for 20 or more**.

Harbourlight is a simulated supplier. The public demo displays an unsigned example offer and makes no purchase or pledge. You can also inspect the terms directly on the [supplier site](https://accord-supplier-a.pages.dev/).

## How group approval works

The protocol extends the offer demo with conditional pledges and signed approvals. Each household screens an offer against its exact ceiling locally. Its approval names the offer, the highest **advertised tier price** it accepts, and the smallest group it will join.

At expiry, the settlement algorithm finds the largest group whose members all accept its size and price. If 20 approve and one drops out, the remaining 19 can settle at £8,900 only if all 19 accepted that price and group size. If just 14 qualify at that tier, nobody is committed. Anyone with the published signed inputs can recompute the result. This verifies the calculation against those records. A relay that omits an approval presents a separate completeness problem.

| Component | Role |
| --- | --- |
| [Household site](sites/household/) | Requests supplier terms through the browser agent runtime and displays the receipt after consent. |
| [Supplier site](sites/suppliers/supplier-a/) | Publishes Harbourlight’s price tiers through a read-only site action. |
| [Protocol core](packages/accord-core/) | Dependency-free JavaScript for P-256 signing, offer validation and deterministic settlement. |
| [Protocol rules](protocol/semantics.md) | Defines the public records, consent conditions and settlement examples. |
| [Relay design](relay/DESIGN.md) | Describes how coalition records persist and settlement runs after household browsers close. Relay integration with the public demo is in development. |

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

Keep ports `8081` and `8082` free. Set `CHROME_PATH` to your Chrome executable on macOS, Linux, or a Windows installation outside the default path. For an interactive local session, see the [two-site launch commands](coordination/HANDOFF-C0.md).
