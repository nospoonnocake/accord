# Spec conformance (Open Agentic Web MVP spec §6)

Spec: Profile 0.2 (6 Nov 2026); 0.3 has no normative changes.

This page maps each conformance requirement to its evidence and marks what isn't covered yet.

Legend: ✅ shown and automated · 🟡 true but not yet shown · ❌ known gap

## Core requirements

| Requirement | Status | Evidence |
|---|---|---|
| Public conforming `.json` agent network | ✅ | `https://accord-household.pages.dev/agent-manifest.json` → `accord_household.network.json`; the reference `build_network.mjs --check` passes in CI |
| A `runtime` that runs the network in the browser | ✅ | `runtime/` (the upstream reference runtime, unchanged); CI's browser test runs it |
| An interface to interact with the network | ✅ | The household page's assistant, plus `/street` |
| Optional LLM/key settings interface | ✅ | The runtime settings panel |
| Interacts with the website, other sites, or is called by them | ✅ | Household → Harbourlight peer call; `check_partner.mjs` both ways, daily in CI |

## Interoperability checks (spec §6)

| # | Check | Status | Evidence / gap |
|---|---|---|---|
| 1 | Publish a **two-agent** HOCON network and a manifest from HTTPS | ✅ | Both Pages sites serve their manifest, HOCON and compiled network. The household front agent delegates to `street_status` and the supplier front agent delegates to `offer_explainer`. Check both builds with `build_network.mjs --check` and both origins with `check_partner.mjs`. |
| 2 | Run with the site's default router and model; also BYOK | 🟡 | The default router is OpenAI `gpt-4.1-mini`, which needs a key, so the default path is BYOK in practice. The spec allows a default that needs a key. Evidence still to come: a recorded run of the public household site with the default model and a visitor's own key, from discovery through the verified offer to the street |
| 3 | Call an **internal agent** and at least one **grounded capability** | ✅ | `node sites/check-local-offer.mjs --status` scripts model decisions in Chrome. The household calls `street_status`, reads the active street identifiers locally, and calls `get_coalition` on the live relay over MCP with consent. The supplier delegates to `offer_explainer` for its own `get_group_offer` site action. |
| 4 | After approval, load an exact named network from a second origin and run it locally | ✅ | Consent card → Harbourlight; CI browser test (declining shows nothing; allowing shows the supplier's signed offer from the action receipt, only after it verifies against the pinned supplier key, with a link to a street for that exact offer) |
| 5 | With a user key active, the second site never receives it and can't change the router | ✅ | `ops/check-interop.mjs`, in CI. With a sentinel key active, every request from every frame, including the supplier's out-of-process bridge, is captured, along with every message posted to the bridge. The key appears in none of them, and no request to the peer has an `Authorization` header. The supplier's manifest is changed to name a different router; every model call, household's and peer's, still uses the household's router |
| 6 | Private context absent at the peer unless a named field is allowed | ✅ | `ops/check-interop.mjs`. The household turn gets private context (`ceiling_minor`, `home_address`). The peer invocation's `sly_data` has no keys, and the values never appear in the peer's model input |
| 7 | Stop an invalid network, a composition cycle, an over-budget request and a denied origin with visible errors | ✅ | `ops/check-interop.mjs`, with fixture peers. Invalid network: chat shows "failed validation… missing tool". Cycle (household → peer → household): the runtime doesn't offer the household back to the peer, and the trace records `composition_skip` "already visited in this request" (visible in the developer trace, not the chat). Over budget: chat shows "already consulted for this query". Denied origin: chat shows "not in accord_household's allowed_peers; refusing to contact it", and the origin is never contacted |

How the interop test works: it stages both sites with the production headers, replaces **only** the model call with scripted replies (consent, policy, peer loading, the bridge and the supplier action all run for real), and for check 7 adds fixture peers to the agent's tools in the browser, because the household page allows the configured supplier network and read-only relay.
