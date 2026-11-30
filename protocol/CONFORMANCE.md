# Spec conformance evidence (MVP spec §6 and the submission requirements)

Owner: Claude · 2026-11-29 · Spec: Profile 0.2 (6 Nov 2026), the version the rules pin; 0.3 has no normative changes.

The rules make conformance a **pass/fail gate** before any scoring (Stage One, rules §6). This page maps each requirement to evidence, and marks what's missing.

Legend: ✅ shown and automated · 🟡 true but not yet shown · ❌ gap

## Submission requirements (Stage One)

| Requirement | Status | Evidence |
|---|---|---|
| Public conforming `.json` agent network | ✅ | `https://accord-household.pages.dev/agent-manifest.json` → `accord_household.network.json`; the organisers' `build_network.mjs --check` passes in CI |
| A `runtime` that runs the network in the browser | ✅ | `runtime/` (upstream reference runtime, unchanged); CI's browser test runs it |
| An interface to interact with the network | ✅ | The household page's assistant, plus `/street` |
| Optional LLM/key settings interface | ✅ | Runtime settings panel; Jack's live test on 29 Nov |
| Interacts with the website, other sites, or is called by them | ✅ | Household → Harbourlight peer call (live test 29 Nov); `check_partner.mjs` both ways, daily in CI |

## Interoperability checks (spec §6)

| # | Check | Status | Evidence / gap |
|---|---|---|---|
| 1 | Publish a **two-agent** HOCON network and a manifest from HTTPS | ❌ | Both networks have **one** agent (`household_agent`, `supplier_agent`). **Fix (Astra):** see "Proposed fix" below |
| 2 | Run with the site's default router and model; also BYOK | 🟡 | The default router is OpenAI `gpt-4.1-mini`, but it needs a key, so the "default" path is BYOK in practice. The spec allows a default that needs a key, but the demo only shows BYOK. **Show:** the settings panel with the default model preselected, then a changed model |
| 3 | Call an **internal agent** and at least one **grounded capability** (MCP or local site action) | ❌ household / 🟡 supplier | The household has no internal agent, no MCP and no site action (the UI shows "No website actions connected"). The supplier has one site action but no internal agent. **Fix:** below |
| 4 | After approval, load an exact named network from a second origin and run it locally | ✅ | Consent card → Harbourlight (live, 29 Nov); CI browser test (decline shows nothing, allow shows the receipt) |
| 5 | With a user key active, the second site never receives it and can't change the router | ✅ | `ops/check-interop.mjs`, in CI. With a sentinel key active, every request from every frame, including the supplier's out-of-process bridge, is captured, along with every message posted to the bridge. The key appears in none of them, and no request to the peer has an `Authorization` header. The supplier's manifest is changed to name a different router; every model call, household's and peer's, still uses the household's router |
| 6 | Private context absent at the peer unless a named field is allowed | ✅ | `ops/check-interop.mjs`. The household turn gets private context (`ceiling_minor`, `home_address`). The peer invocation's `sly_data` has no keys, and the values never appear in the peer's model input |
| 7 | Stop an invalid network, a composition cycle, an over-budget request and a denied origin with visible errors | ✅ | `ops/check-interop.mjs`, with fixture peers. Invalid network: chat shows "failed validation… missing tool". Cycle (household → peer → household): the runtime doesn't offer the household back to the peer, and the trace records `composition_skip` "already visited in this request" (visible in the developer trace, not the chat). Over budget: chat shows "already consulted for this query". Denied origin: chat shows "not in accord_household's allowed_peers; refusing to contact it", and the origin is never contacted |

How the interop test works: it stages both sites with the production headers, replaces **only** the model call with scripted replies (consent, policy, peer loading, the bridge and the supplier action all run for real), and for check 7 adds fixture peers to the agent's tools in the browser, because the household page otherwise allows only the supplier.

## Proposed fix for checks 1 and 3 (request to Astra)

Add an internal agent and a grounded capability to the household network. Both fit the product:

- **`street_status` internal agent**, called by `household_agent`. It answers "how many neighbours are in, what's the price now, did it settle?" **only** from relay MCP tools, never from its own guesses.
- **Grounded capability, MCP:** the relay's read-only MCP endpoint, `https://accord-relay.accord-relay.workers.dev/mcp`, restricted to `get_coalition`, `get_settlement` and `get_receipt`. No write tool exists there at all. The relay is already in the household's `connect-src`.
- **Grounded capability, site action (optional, also good):** a read action `get_street_state` that returns the page's current coalition ID, the projection and the visitor's own signer ID. Then `street_status` knows *which* coalition to query without the model inventing an ID.
- **Supplier:** add a second agent, e.g. `offer_explainer`, called by the front agent and using the existing `get_group_offer` action. That gives the supplier a two-agent network with a grounded capability too.

After the change: `build_network.mjs --check` and `check_partner.mjs` still pass; CI checks both.

## Order of work

1. Astra: the two-agent networks plus MCP and site action (closes ❌ 1 and 3).
2. ~~Claude: automate checks 5, 6 and 7~~. Done (`ops/check-interop.mjs`, 15 checks, in CI).
3. Jack: one live BYOK recording that shows check 2.
4. Official validator: add it to CI the day the organisers publish it.
