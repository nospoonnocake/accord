// JSON Schemas (draft 2020-12) for every Accord record type. This file is the source of
// truth; `node packages/accord-core/scripts/export-schemas.mjs` writes the published copies
// to protocol/schemas/ (and `--check` fails if they're stale).
//
// Records are closed (additionalProperties: false): a field the protocol doesn't define is
// rejected rather than silently signed and stored. Money is integer minor units.

const BASE = "https://github.com/nospoonnocake/accord/protocol/schemas/";

const defs = {
  b64id: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$", description: "SHA-256 as base64url (key thumbprints and hashes)" },
  signature: { type: "string", pattern: "^[A-Za-z0-9_-]{86}$", description: "ECDSA P-256 signature, IEEE P1363, base64url" },
  signerKey: {
    type: "object",
    required: ["crv", "kty", "x", "y"],
    additionalProperties: false,
    properties: {
      crv: { const: "P-256" },
      kty: { const: "EC" },
      x: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$" },
      y: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$" },
    },
  },
  minor: { type: "integer", minimum: 1, maximum: 100000000, description: "Money in minor units (pence)" },
  groupSize: { type: "integer", minimum: 1, maximum: 100000 },
  time: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$", description: "UTC ISO 8601" },
  shortId: { type: "string", pattern: "^[A-Za-z0-9._-]{1,64}$" },
  version: { const: "0.1" },
  simulated: { type: "boolean", description: "True for demo households; part of the signed record" },
  label: { type: "string", minLength: 1, maxLength: 80 },
  role: { $ref: "#/$defs/shortId" },
  needs: {
    type: "array",
    minItems: 1,
    maxItems: 12,
    description: "At least this many people in each named role",
    items: {
      type: "object",
      required: ["role", "min"],
      additionalProperties: false,
      properties: { role: { $ref: "#/$defs/shortId" }, min: { $ref: "#/$defs/groupSize" } },
    },
  },
  revision: { type: "integer", minimum: 1, maximum: 1000000, description: "Makes a changed record different from every earlier one, so going back to earlier terms isn't mistaken for a replay" },
};

const signed = {
  signer: { $ref: "#/$defs/b64id" },
  signer_key: { $ref: "#/$defs/signerKey" },
  signature: { $ref: "#/$defs/signature" },
};
const signedRequired = ["signer", "signer_key", "signature"];

function schema(name, title, description, properties, required) {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `${BASE}${name}.schema.json`,
    title,
    description,
    type: "object",
    additionalProperties: false,
    required: [...required, ...signedRequired],
    properties: { ...properties, ...signed },
    $defs: defs,
  };
}

export const SCHEMAS = {
  "accord.pledge": schema("pledge", "Accord pledge",
    "A household's conditional commitment: in for this package if at least min_group join and, where there is a price, it is within its band. Reveals only the band maximum, min_group and any role and needs.",
    {
      type: { const: "accord.pledge" },
      version: { $ref: "#/$defs/version" },
      coalition_id: { $ref: "#/$defs/shortId" },
      package_id: { $ref: "#/$defs/shortId" },
      band_max_minor: { $ref: "#/$defs/minor" },
      min_group: { $ref: "#/$defs/groupSize" },
      role: { $ref: "#/$defs/role" },
      needs: { $ref: "#/$defs/needs" },
      revision: { $ref: "#/$defs/revision" },
      simulated: { $ref: "#/$defs/simulated" },
      label: { $ref: "#/$defs/label" },
    },
    ["type", "version", "coalition_id", "package_id", "min_group"]),

  "accord.offer": schema("offer", "Accord supplier offer",
    "What someone signs to invite a group: the smallest group, and optionally price tiers by group size, roles, and how many of a role the group needs. Not bound to a coalition. validateOffer checks what a schema can't: prices must not rise as min_group grows, currency and tiers come together or not at all, and needs name listed roles.",
    {
      type: { const: "accord.offer" },
      version: { $ref: "#/$defs/version" },
      offer_id: { $ref: "#/$defs/shortId" },
      supplier: {
        type: "object",
        required: ["name", "origin"],
        additionalProperties: false,
        properties: {
          name: { type: "string", minLength: 1, maxLength: 120 },
          origin: { type: "string", pattern: "^https?://[^/\\s]+$", maxLength: 200 },
        },
      },
      package: {
        type: "object",
        required: ["id"],
        additionalProperties: false,
        properties: {
          id: { $ref: "#/$defs/shortId" },
          description: { type: "string", maxLength: 300 },
        },
      },
      currency: { const: "GBP" },
      tiers: {
        type: "array",
        minItems: 1,
        maxItems: 10,
        items: {
          type: "object",
          required: ["min_group", "price_minor"],
          additionalProperties: false,
          properties: { min_group: { $ref: "#/$defs/groupSize" }, price_minor: { $ref: "#/$defs/minor" } },
        },
      },
      min_group: { $ref: "#/$defs/groupSize" },
      roles: {
        type: "array",
        minItems: 1,
        maxItems: 12,
        items: {
          type: "object",
          required: ["id", "name"],
          additionalProperties: false,
          properties: { id: { $ref: "#/$defs/shortId" }, name: { type: "string", minLength: 1, maxLength: 40 } },
        },
      },
      needs: { $ref: "#/$defs/needs" },
      issued_at: { $ref: "#/$defs/time" },
      expires_at: { $ref: "#/$defs/time" },
    },
    ["type", "version", "offer_id", "supplier", "package", "min_group", "expires_at"]),

  "accord.approval": schema("approval", "Accord approval",
    "One person's acceptance of one offer: in if at least min_group confirm by expires_at, at up to max_price_minor where the offer has prices, in the named role where it has roles, and only with the role counts in needs. Never contains the private ceiling.",
    {
      type: { const: "accord.approval" },
      version: { $ref: "#/$defs/version" },
      coalition_id: { $ref: "#/$defs/shortId" },
      offer_id: { $ref: "#/$defs/shortId" },
      expires_at: { $ref: "#/$defs/time" },
      max_price_minor: { $ref: "#/$defs/minor" },
      min_group: { $ref: "#/$defs/groupSize" },
      role: { $ref: "#/$defs/role" },
      needs: { $ref: "#/$defs/needs" },
      revision: { $ref: "#/$defs/revision" },
      simulated: { $ref: "#/$defs/simulated" },
      label: { $ref: "#/$defs/label" },
    },
    ["type", "version", "coalition_id", "offer_id", "expires_at", "min_group"]),

  "accord.withdrawal": schema("withdrawal", "Accord withdrawal",
    "A household leaves one offer in one coalition before it closes. Final for the signing key: none of its pledges or approvals for that offer count, whatever their order in the log.",
    {
      type: { const: "accord.withdrawal" },
      version: { $ref: "#/$defs/version" },
      coalition_id: { $ref: "#/$defs/shortId" },
      offer_id: { $ref: "#/$defs/shortId" },
    },
    ["type", "version", "coalition_id", "offer_id"]),

  "accord.ack": schema("ack", "Accord relay acknowledgement",
    "The relay's signed receipt for one record: proof that the relay had it at received_at.",
    {
      type: { const: "accord.ack" },
      version: { $ref: "#/$defs/version" },
      coalition_id: { $ref: "#/$defs/shortId" },
      seq: { type: "integer", minimum: 1 },
      record_hash: { $ref: "#/$defs/b64id" },
      received_at: { $ref: "#/$defs/time" },
    },
    ["type", "version", "coalition_id", "seq", "record_hash", "received_at"]),

  "accord.settlement": schema("settlement", "Accord settlement",
    "The relay's signed result of settlement rule R6 for one offer. Anyone can recompute it from the offer and the approvals in the public log; inputs_hash is the SHA-256 of the canonical offer together with the approvals used, so it identifies the whole input set.",
    {
      type: { const: "accord.settlement" },
      version: { $ref: "#/$defs/version" },
      coalition_id: { $ref: "#/$defs/shortId" },
      offer_id: { $ref: "#/$defs/shortId" },
      outcome: { enum: ["SETTLED", "NO_DEAL"] },
      size: { type: "integer", minimum: 0 },
      price_minor: { type: ["integer", "null"], minimum: 1, description: "null when there is no deal, or when the offer has no prices" },
      included: { type: "array", items: { $ref: "#/$defs/b64id" }, maxItems: 100000 },
      inputs_hash: { $ref: "#/$defs/b64id" },
      deadline: { enum: ["expiry", "demo_close"] },
      settled_at: { $ref: "#/$defs/time" },
    },
    ["type", "version", "coalition_id", "offer_id", "outcome", "size", "price_minor", "included", "inputs_hash", "deadline", "settled_at"]),
};

// ---- A small validator for the subset of JSON Schema used above --------------------

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (Number.isInteger(v)) return "integer";
  return typeof v;
}

function check(s, v, at, root, errors) {
  if (s.$ref) {
    const name = s.$ref.replace("#/$defs/", "");
    return check(root.$defs[name], v, at, root, errors);
  }
  if ("const" in s && v !== s.const) return errors.push(`${at}: must be ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(v)) return errors.push(`${at}: must be one of ${s.enum.join(", ")}`);
  if (s.type) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    const t = typeOf(v);
    if (!types.includes(t) && !(t === "integer" && types.includes("number"))) {
      return errors.push(`${at}: must be ${types.join(" or ")}${t === "number" ? " (whole number)" : ""}`);
    }
  }
  if (typeof v === "string") {
    if (s.minLength !== undefined && v.length < s.minLength) errors.push(`${at}: too short`);
    if (s.maxLength !== undefined && v.length > s.maxLength) errors.push(`${at}: too long`);
    if (s.pattern && !new RegExp(s.pattern).test(v)) errors.push(`${at}: wrong format`);
  }
  if (typeof v === "number") {
    if (s.minimum !== undefined && v < s.minimum) errors.push(`${at}: below ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) errors.push(`${at}: above ${s.maximum}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) errors.push(`${at}: needs at least ${s.minItems} items`);
    if (s.maxItems !== undefined && v.length > s.maxItems) errors.push(`${at}: at most ${s.maxItems} items`);
    if (s.items) v.forEach((item, i) => check(s.items, item, `${at}[${i}]`, root, errors));
  }
  if (typeOf(v) === "object") {
    for (const key of s.required || []) {
      if (!(key in v)) errors.push(`${at}.${key}: required`);
    }
    for (const [key, value] of Object.entries(v)) {
      if (s.properties && key in s.properties) check(s.properties[key], value, `${at}.${key}`, root, errors);
      else if (s.additionalProperties === false) errors.push(`${at}.${key}: not allowed`);
    }
  }
  return errors;
}

/**
 * Validate a record against the schema for its `type`.
 *
 * :param record: Any value.
 * :return: { ok, errors } with readable paths like "$.min_group: required".
 */
export function validateRecord(record) {
  const s = record && typeof record === "object" ? SCHEMAS[record.type] : undefined;
  if (!s) return { ok: false, errors: ["$.type: unknown record type"] };
  const errors = check(s, record, "$", s, []);
  return { ok: errors.length === 0, errors };
}
