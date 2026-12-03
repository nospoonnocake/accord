# Accord relay API (v0)

The reference relay stores each coalition's signed records in order, signs an acknowledgement for every record it accepts, settles offers at expiry, and publishes everything for anyone to re-check. It never sees a participant's exact budget, AI provider key or personal data: only signed records.

Public instance: `https://accord-relay.accord-relay.workers.dev`

The relay is a convenience, not a trust anchor. Anything it publishes can be checked with [`accord-core`](../packages/accord-core/README.md) or the [browser verifier](https://accord-household.pages.dev/verify).

## What you can do with the public relay today

| You are… | You can | How |
| --- | --- | --- |
| An **agent or agentic site** | Read a coalition's state, settlement or one household's receipt | Read-only MCP, below |
| A **verifier** (anyone) | Re-check any coalition | `GET …/log`, then `verifyAndSettle`; or `examples/verify-coalition.mjs` |
| A **participant page** | Submit a signed pledge or approval that the user confirmed | `POST …/records` |
| **Trying it out** | Create a demo coalition: a signed offer plus simulated members (19 households for solar, 59 fans for the venue, 39 players for the raid) | `POST /v0/demo-coalitions` |
| A **vendor** using [CrowdCheckout](../packages/crowd-checkout/README.md) | Open the public basket for your signed offer | `POST /v0/baskets` |

**Limits of v0.1:**
- The public relay creates demo coalitions and **baskets**: one real coalition per signed offer, which settles when the offer expires. It accepts offers only from vendor keys it lists (`SUPPLIER_IDS`).
- Browsers can POST only from listed origins (`ALLOWED_ORIGINS`). Reads are open to any origin. The list includes `http://127.0.0.1:8081` and `http://localhost:8082` so CI can run this repo's pages against the live relay. The list is a browser rule, not access control: clients outside a browser ignore it, so writes are protected by signature checks, not by origin.
- For your own deals, run your own instance (below).

## HTTP

All bodies are JSON. Coalition IDs match `^[A-Za-z0-9_-]{8,64}$`.

| Method and path | Body or result |
| --- | --- |
| `GET /v0/coalitions/:id` | Summary: package, pledge count (how many are simulated, and how many in each role if the offer has roles), `relay_signer`, and each offer with `status` (`open`, `provisional`, `settled`, `expired`), `projection` and `settlement` |
| `GET /v0/coalitions/:id/log` | `{ coalition, entries: [{ seq, record, received_at, ack }], settlements }`, everything in order |
| `GET /v0/coalitions/:id/settlements/:offer_id` | The signed `accord.settlement`, or `{ status: "pending", settles_at }` |
| `GET /v0/coalitions/:id/receipts/:offer_id/:signer` | The settlement plus `included: true/false` for that signer |
| `POST /v0/coalitions/:id/records` | `{ "record": <signed pledge, approval, withdrawal or offer> }` → `201 { ack }`. An identical resubmission → `200 { ack, duplicate: true }`. Otherwise `4xx { error, details? }` |
| `POST /v0/demo-coalitions` | `{ "offer_id"? }` → `201` summary of a new demo coalition for that bundled offer (default: Lumenfold). Rate-limited to 300 per IP per hour (`429 { error: "rate_limited" }`) |
| `POST /v0/baskets` | `{ "offer": <signed offer> }` → `201` summary of the offer's basket, coalition ID `basket-<offer hash>`, or `200` if it is already open. Refused: `offer_required`, `malformed`, `schema`, `bad_signature`, `unknown_supplier` (403), `invalid_offer`, `late`. Rate-limited like demo coalitions |
| `POST /v0/coalitions/:id/demo-close/:offer_id` | Demo only: close the approval window now and settle. The settlement says `deadline: "demo_close"` |

**Submitting a record.** The relay checks, in order: the closed schema, the signature, the coalition, then type-specific rules (package, offer exists and isn't settled, on time, supplier allowed, tiers valid). Rejections are `schema`, `bad_signature`, `wrong_coalition`, `wrong_package`, `unknown_offer`, `already_settled`, `late`, `withdrawn` (this key has left the offer, which is final), `not_a_member` (a withdrawal from a key that never joined), `unknown_supplier`, `invalid_offer`, `unknown_role` (an approval or pledge whose role or needs aren't in the offer), `duplicate_offer`, `coalition_full` and `unsupported_type`.

**If a response is lost, resend the same signed bytes.** A resubmission is recognised by the hash of the whole record and returns the original `ack`. It's never counted twice.

**Check every ack.** It's an `accord.ack` signed by `relay_signer`, with `record_hash` = `sha256(canonicalize(record))`, a `seq` and `received_at`. Keep it: it proves the relay received your record, so it can't be silently dropped from a settlement.

```js
import { canonicalize, generateIdentity, sha256, signRecord, verifyRecord } from "./accord-core/src/index.js";

const relay = "https://accord-relay.accord-relay.workers.dev/v0";
const street = await (await fetch(`${relay}/demo-coalitions`, { method: "POST" })).json();
const offer = street.offers[0].offer;

const me = await generateIdentity();
// Show the user these exact terms and get their confirmation before signing and sending.
const approval = await signRecord({
  type: "accord.approval", version: "0.1", coalition_id: street.coalition_id,
  offer_id: offer.offer_id, expires_at: offer.expires_at,
  max_price_minor: 850000, min_group: 20,
}, me);

const res = await fetch(`${relay}/coalitions/${street.coalition_id}/records`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ record: approval }),
});
const { ack } = await res.json();
const genuine = ack.signer === street.relay_signer &&
  ack.record_hash === await sha256(canonicalize(approval)) && await verifyRecord(ack);
```

From a browser this works only on a listed origin. From a server or a script it works from anywhere.

## MCP (read-only, for agents)

`POST /mcp`, Streamable HTTP, protocol `2025-06-18`: `initialize`, `notifications/initialized`, `tools/list`, `tools/call`, with the `Mcp-Session-Id` header (exposed to browsers by CORS).

| Tool | Arguments | Returns |
| --- | --- | --- |
| `get_coalition` | `coalition_id` | Package, pledge count (simulated, and by role), each offer's tiers or its roles and needs, status and projected size and price |
| `get_settlement` | `coalition_id`, `offer_id` | The settlement, or when it will settle |
| `get_receipt` | `coalition_id`, `offer_id`, `signer` | Whether that signer is included, at what size and price |

**Discovery.** `GET /.well-known/mcp/server-card.json` returns the MCP server card for this endpoint, built from the relay's own origin. The public relay is listed in the [NANDA Index](https://api.nandaindex.org/api/v1/index/accord-relay) as `accord-relay`, with that card. The listing proves who registered it, not that the service is up; the smoke test checks that.

**There is no write tool, by design.** An agent can find and explain a deal; only page code can submit a record, after the person confirms it. A misconfigured agent therefore can't commit anyone.

```sh
curl -s https://accord-relay.accord-relay.workers.dev/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_coalition","arguments":{"coalition_id":"<id>"}}}'
```

For an Open Agentic Web network, declare the endpoint in the site's MCP descriptor and add the relay origin to the page's `connect-src`.

## Run your own relay

The relay is a Cloudflare Worker with one Durable Object per coalition, on the free plan.

1. `node ops/keys.mjs init` creates local keys (`.secrets/`, gitignored) and `relay/.dev.vars` for `wrangler dev`.
2. In `relay/wrangler.toml`, set `ALLOWED_ORIGINS` to your sites and `SUPPLIER_IDS` to your suppliers' signer IDs.
3. `node ops/keys.mjs relay-secret` stores the relay's signing key as the `RELAY_KEY` secret.
4. `npx wrangler@4.169.1 deploy` from `relay/`.
5. `node relay/test/smoke.mjs <your relay URL>` runs the end-to-end checks.

In v0.1, new coalitions are created through the demo route, seeded with the bundled example offer. A general "create coalition" route for real deals isn't built yet. Until it is, a deployment for real use needs that route added in `relay/src/worker.js` and `coalition.js`.

Design notes: [`relay/DESIGN.md`](DESIGN.md).
