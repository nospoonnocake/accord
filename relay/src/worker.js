// Accord relay: HTTP routes, CORS and the read-only MCP endpoint.
// State lives in one Coalition Durable Object per coalition (coalition.js).

import offerA from "../../protocol/examples/offer-supplier-a.signed.json";
import offerB from "../../protocol/examples/offer-supplier-b.signed.json";
import offerVenue from "../../protocol/examples/offer-venue.signed.json";
import offerRaid from "../../protocol/examples/offer-raid.signed.json";

// Signed offers a demo group can be created for. The first is the default, so a request
// with no body keeps working as before.
const DEMO_OFFERS = new Map([offerA, offerB, offerVenue, offerRaid].map((offer) => [offer.offer_id, offer]));
const DEFAULT_DEMO_OFFER = offerA.offer_id;
import { offerHash, sha256 } from "../../packages/accord-core/src/index.js";
import { handleMcp } from "./mcp.js";

export { Coalition, Limiter } from "./coalition.js";

const MAX_BODY = 8 * 1024;
// Coalition IDs. Baskets are named after their offer's hash (base64url), hence "_".
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

function corsHeaders(request, env, publicRead) {
  const origin = request.headers.get("Origin");
  const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim());
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version",
    "Access-Control-Expose-Headers": "Mcp-Session-Id",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
  if (origin && allowed.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  else if (publicRead) headers["Access-Control-Allow-Origin"] = "*";
  return headers;
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors },
  });
}

async function readJson(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
  try {
    return JSON.parse(text || "{}");
  } catch {
    throw Object.assign(new Error("invalid JSON"), { status: 400 });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const isPublicRead = request.method === "GET" || request.method === "OPTIONS";
    const cors = corsHeaders(request, env, isPublicRead);
    const coalition = (id) => env.COALITION.get(env.COALITION.idFromName(id));

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    try {
      // GET /
      if (parts.length === 0) {
        return json({
          service: "accord-relay",
          version: "0.1.0",
          docs: "Read-only MCP at POST /mcp. Signed records at POST /v0/coalitions/:id/records. Public log at GET /v0/coalitions/:id/log. Open a vendor's basket at POST /v0/baskets.",
        }, 200, cors);
      }

      // GET /.well-known/mcp/server-card.json: how agent registries (e.g. the NANDA Index)
      // find the read-only MCP endpoint. Built from the request's own origin, so a
      // self-hosted relay describes itself.
      if (url.pathname === "/.well-known/mcp/server-card.json" && request.method === "GET") {
        return json({
          $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
          name: "io.github.nospoonnocake/accord-relay",
          description: "Read-only MCP service for Accord coalitions: group status, settlements and receipts. Signed records only; no write tools.",
          version: "0.1.0",
          remotes: [{ type: "streamable-http", url: `${url.origin}/mcp` }],
        }, 200, cors);
      }

      // POST /mcp (read-only tools)
      if (parts[0] === "mcp" && parts.length === 1) {
        if (request.method !== "POST") return json({ error: "use POST" }, 405, cors);
        const body = await readJson(request);
        const messages = Array.isArray(body) ? body : [body];
        const replies = (await Promise.all(messages.map((m) => handleMcp(m, coalition)))).filter(Boolean);
        if (replies.length === 0) return new Response(null, { status: 202, headers: cors });
        return json(Array.isArray(body) ? replies : replies[0], 200, cors);
      }

      if (parts[0] !== "v0") return json({ error: "not_found" }, 404, cors);

      // POST /v0/demo-coalitions
      if (parts[1] === "demo-coalitions" && parts.length === 2 && request.method === "POST") {
        const ip = request.headers.get("CF-Connecting-IP") || "local";
        const limiter = env.LIMITER.get(env.LIMITER.idFromName(await sha256(`demo:${ip}`)));
        if (!(await limiter.hit(Number(env.DEMO_CREATES_PER_HOUR || 30), 3600_000))) {
          return json({ error: "rate_limited" }, 429, cors);
        }
        const body = await readJson(request);
        const offerId = body.offer_id ?? DEFAULT_DEMO_OFFER;
        const offer = typeof offerId === "string" ? DEMO_OFFERS.get(offerId) : undefined;
        if (!offer) return json({ error: "unknown_offer", details: { offers: [...DEMO_OFFERS.keys()] } }, 400, cors);
        const id = `demo-${crypto.randomUUID()}`;
        return json(await coalition(id).initDemo(id, offer), 201, cors);
      }

      // POST /v0/baskets {offer}: open the public group (a CrowdCheckout basket) for one signed
      // offer from a vendor the relay knows. Named after the offer's hash, so anyone holding
      // the offer can find its basket, and opening it twice returns the same one.
      if (parts[1] === "baskets" && parts.length === 2 && request.method === "POST") {
        const ip = request.headers.get("CF-Connecting-IP") || "local";
        const limiter = env.LIMITER.get(env.LIMITER.idFromName(await sha256(`basket:${ip}`)));
        if (!(await limiter.hit(Number(env.DEMO_CREATES_PER_HOUR || 30), 3600_000))) {
          return json({ error: "rate_limited" }, 429, cors);
        }
        const { offer } = await readJson(request);
        if (!offer || typeof offer !== "object" || offer.type !== "accord.offer") return json({ error: "offer_required" }, 400, cors);
        let hash;
        try {
          hash = await offerHash(offer);
        } catch {
          return json({ error: "malformed" }, 400, cors);
        }
        const id = `basket-${hash}`;
        const result = await coalition(id).initBasket(id, offer);
        if (result.error) return json({ error: result.error, details: result.details }, result.status || 400, cors);
        return json(result.summary, result.existed ? 200 : 201, cors);
      }

      // /v0/coalitions/:id[/...]
      if (parts[1] === "coalitions" && parts[2]) {
        const id = parts[2];
        if (!ID_PATTERN.test(id)) return json({ error: "bad_coalition_id" }, 400, cors);
        const stub = coalition(id);
        const rest = parts.slice(3);

        if (rest.length === 0 && request.method === "GET") {
          const s = await stub.summary();
          return s ? json(s, 200, cors) : json({ error: "unknown_coalition" }, 404, cors);
        }
        if (rest[0] === "log" && rest.length === 1 && request.method === "GET") {
          const log = await stub.log();
          return log ? json(log, 200, cors) : json({ error: "unknown_coalition" }, 404, cors);
        }
        if (rest[0] === "records" && rest.length === 1 && request.method === "POST") {
          const { record } = await readJson(request);
          if (!record || typeof record !== "object") return json({ error: "record_required" }, 400, cors);
          const result = await stub.submit(record);
          if (result.error) return json({ error: result.error, details: result.details }, result.status || 400, cors);
          return json(result, result.duplicate ? 200 : 201, cors);
        }
        if (rest[0] === "settlements" && rest.length === 2 && request.method === "GET") {
          const s = await stub.settlement(rest[1]);
          return s ? json(s, 200, cors) : json({ error: "unknown_offer" }, 404, cors);
        }
        if (rest[0] === "receipts" && rest.length === 3 && request.method === "GET") {
          const r = await stub.receipt(rest[1], rest[2]);
          return r ? json(r, 200, cors) : json({ error: "unknown_offer" }, 404, cors);
        }
        if (rest[0] === "demo-close" && rest.length === 2 && request.method === "POST") {
          const r = await stub.closeDemo(rest[1]);
          return r.error ? json({ error: r.error }, r.status || 400, cors) : json(r.settlement, 200, cors);
        }
      }
      return json({ error: "not_found" }, 404, cors);
    } catch (error) {
      return json({ error: error.status ? error.message : "internal_error" }, error.status || 500, cors);
    }
  },
};
