// Read-only MCP endpoint (Streamable HTTP, protocol 2025-06-18), as the browser runtime's
// client in runtime/mcp.js expects. There is deliberately no write tool: pledges and
// approvals are submitted by page code after the user confirms (relay/DESIGN.md).

const PROTOCOL_VERSION = "2025-06-18";

const TOOLS = [
  {
    name: "get_coalition",
    description: "Read a buying group's public state: package, how many households have pledged (and how many are simulated), and each supplier offer with its status and projected group price.",
    inputSchema: {
      type: "object",
      properties: { coalition_id: { type: "string", description: "The coalition ID." } },
      required: ["coalition_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_settlement",
    description: "Read the signed settlement for one offer, or when it will settle if still pending.",
    inputSchema: {
      type: "object",
      properties: { coalition_id: { type: "string" }, offer_id: { type: "string" } },
      required: ["coalition_id", "offer_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_receipt",
    description: "Check whether one household (by signer ID) was included in a settled offer, and at what price and group size.",
    inputSchema: {
      type: "object",
      properties: { coalition_id: { type: "string" }, offer_id: { type: "string" }, signer: { type: "string" } },
      required: ["coalition_id", "offer_id", "signer"],
      additionalProperties: false,
    },
  },
];

/** A compact, model-friendly view of a coalition summary (no keys or signatures). */
function coalitionView(s) {
  return {
    coalition_id: s.coalition_id,
    package_id: s.package_id,
    demo: s.demo,
    households_pledged: s.pledges.count,
    of_which_simulated: s.pledges.simulated,
    ...(s.pledges.roles ? { roles_pledged: s.pledges.roles } : {}),
    offers: s.offers.map((o) => ({
      offer_id: o.offer.offer_id,
      supplier: o.offer.supplier && o.offer.supplier.name,
      tiers: o.offer.tiers,
      min_group: o.offer.min_group,
      ...(o.offer.roles ? { roles: o.offer.roles, needs: o.offer.needs } : {}),
      expires_at: o.offer.expires_at,
      status: o.status,
      projected_group_size: o.projection.size,
      projected_price_minor: o.projection.price_minor,
      settlement: o.settlement && { outcome: o.settlement.outcome, size: o.settlement.size, price_minor: o.settlement.price_minor },
    })),
  };
}

async function callTool(name, args, coalition) {
  const stub = coalition(args.coalition_id);
  if (name === "get_coalition") {
    const s = await stub.summary();
    return s ? coalitionView(s) : { error: "unknown coalition" };
  }
  if (name === "get_settlement") {
    return (await stub.settlement(args.offer_id)) || { error: "unknown offer" };
  }
  if (name === "get_receipt") {
    return (await stub.receipt(args.offer_id, args.signer)) || { error: "unknown offer" };
  }
  throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
}

/**
 * Handle one JSON-RPC message.
 *
 * :param msg: The parsed request.
 * :param coalition: (id) => Durable Object stub.
 * :return: A JSON-RPC response object, or null for notifications.
 */
export async function handleMcp(msg, coalition) {
  const reply = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(-32600, "Invalid request");
  if (msg.id === undefined) return null; // notification, e.g. notifications/initialized

  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "accord-relay", version: "0.1.0" },
        instructions: "Read-only view of Accord buying groups. Prices are in minor units (pence). This server cannot pledge, approve or buy anything.",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const { name, arguments: args = {} } = msg.params || {};
      if (typeof args.coalition_id !== "string" || !args.coalition_id) return fail(-32602, "coalition_id is required");
      try {
        const data = await callTool(name, args, coalition);
        return reply({
          content: [{ type: "text", text: JSON.stringify(data) }],
          structuredContent: data,
          isError: Boolean(data && data.error),
        });
      } catch (error) {
        return fail(error.code || -32603, error.message);
      }
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}
