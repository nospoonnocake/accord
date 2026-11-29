# Accord relay: design sketch (v0)

Owner: Claude · Follows `protocol/semantics.md` · Approved approach: MCP server on Cloudflare Workers (DECISIONS.md, 29 Nov).

## Shape

- **Cloudflare Worker + one Durable Object per coalition.** The Durable Object gives each coalition a single, ordered, consistent event log, plus an alarm at `expires_at` that runs settlement (R6) with no browser open.
- **No LLM, no keys from visitors, no PII.** It stores only signed records, acks and settlements.
- **Deterministic logic is `packages/accord-core`.** The relay, the browser and the verifier all run the same code, so "anyone can recompute" is literally the same function.

## Interfaces

### 1. MCP endpoint `POST /mcp`, read-oriented (for agents)

The runtime's client (`runtime/mcp.js`) speaks Streamable HTTP, protocol `2025-06-18`: `initialize`, `notifications/initialized`, `tools/list`, `tools/call`, with an `Mcp-Session-Id` header.

| Tool | Input | Returns |
|---|---|---|
| `get_coalition` | `coalition_id` | Package, region, bands, threshold, current distinct pledge count |
| `get_offers` | `coalition_id` | Signed offers, with status (`open` / `provisional` / `settled` / `expired`) |
| `get_settlement` | `offer_id` | Signed settlement, or "pending until <time>" |
| `get_receipt` | `offer_id`, `signer` | Included or not, size, price |
**The MCP endpoint is read-only. There is no write tool on it at all** (agreed with Astra, 29 Nov). That's stronger than filtering tool names in the household's MCP descriptor, because a misconfigured descriptor still can't expose a write. The household page submits pledges and approvals from **site code** to the plain HTTP endpoint below, after the signing site action and user confirmation. This mirrors the commerce demo's rule that agents have no authorisation or settlement power. If another agentic site later needs to write, it gets a separate `/mcp-write` endpoint that accepts only signed records. It's out of scope for now.

**19 simulated households** (agreed with Astra): each has its own throwaway key, and `"simulated": true` is inside the signed record. All 19 run through the same verifier as the visitor's pledge. **Each demo run gets its own coalition**, seeded with the 19, so one visitor's pledge never changes the next visitor's starting count.

### 2. Plain HTTP (for site code and verifiers)

- `POST /v0/records`: submit one signed record. Returns an `accord.ack` or a rejection reason. Called by page code only.
- `POST /v0/demo-coalitions`: create a fresh demo coalition seeded with the 19 signed simulated pledges. Rate-limited.
- `GET /v0/coalitions/:id/log`: the full ordered log as JSON, public and cacheable, used by the verifier page.

### CORS

- Allow only our origins (household and supplier Pages origins, plus loopback in dev).
- Allow headers `Content-Type, Accept, Mcp-Session-Id`, and **expose** `Mcp-Session-Id`, because the browser client reads it.
- The public log `GET` may use `*`.

## Limits and abuse

- Per-coalition and per-IP rate limits on writes (Durable Object counters).
- A maximum record size (4 KB) and a maximum number of approvals per offer.
- Signatures are verified before anything is stored, so invalid records never enter the log.

## Build order

1. `accord-core`: canonicalise, sign/verify (WebCrypto), validate, the R6 settle function, and the frozen tests passing in Node.
2. Worker + Durable Object with the plain HTTP endpoints, run locally with `wrangler dev`.
3. The MCP endpoint wrapping the same handlers. Check it with the runtime's MCP client against a test network.
4. Deploy as `accord-relay` (workers.dev). The household's `allowed_peers` / MCP descriptor gets the relay origin (request to Astra).

