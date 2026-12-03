// One Durable Object per coalition: an ordered, append-only log of signed records, the
// relay's signed acks, and settlements. No LLM, no visitor keys, no personal data.
// Rules: protocol/semantics.md. Logic: packages/accord-core (the same code verifiers run).

import { DurableObject } from "cloudflare:workers";
import {
  approvalProblem,
  canonicalize,
  generateIdentity,
  importIdentity,
  isPriced,
  pledgeProblem,
  projectFromPledges,
  settlementEntries,
  sha256,
  signRecord,
  validateOffer,
  validateRecord,
  verifyAndSettle,
  verifyRecord,
  withdrawnSigners,
} from "../../packages/accord-core/src/index.js";

const VERSION = "0.1";
// The offer is one record and each person adds two (pledge and approval), so 1200 allows 599 people.
const MAX_ENTRIES = 1200;
const SIMULATED_HOUSEHOLDS = 19;
const SOLAR_PACKAGE = "solar-4kw-battery-5kwh";
const MAX_SIMULATED = 99;

/**
 * The roles a demo group's simulated members take: one fewer than the offer needs of each role
 * it needs, four of every other role, and everyone else in the last of those. So one more person
 * reaches the group size, and only the right role makes the group work.
 */
function demoRoles(offer, count) {
  const need = new Map((offer.needs || []).map(({ role, min }) => [role, min]));
  const free = offer.roles.filter(({ id }) => !need.has(id)).map(({ id }) => id);
  const taken = offer.roles.flatMap(({ id }) => Array(need.has(id) ? need.get(id) - 1 : 4).fill(id));
  return Array.from({ length: count }, (_, i) => taken[i] ?? free.at(-1) ?? offer.roles.at(-1).id);
}

export class Coalition extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
  }

  async relayIdentity() {
    if (!this.relay) this.relay = await importIdentity(JSON.parse(this.env.RELAY_KEY));
    return this.relay;
  }

  async meta() {
    return (await this.ctx.storage.get("meta")) || null;
  }

  async entries() {
    const map = await this.ctx.storage.list({ prefix: "e:" });
    return [...map.values()];
  }

  // ---- Creation ------------------------------------------------------------------

  /**
   * Create a demo coalition: the given signed offer plus simulated members, each with its
   * own throwaway key, a signed pledge and a signed approval, all labelled simulated.
   *
   * The solar street has 19 households, so the visitor is the 20th. Any other offer gets one
   * fewer member than its largest tier (or, without prices, its smallest group) needs, so the
   * visitor's join reaches it. Members take roles where the offer has them.
   */
  async initDemo(coalitionId, offer) {
    if (await this.meta()) throw new Error("coalition already exists");
    const solar = offer.package.id === SOLAR_PACKAGE;
    const priced = isPriced(offer);
    const tiers = priced ? [...offer.tiers].sort((a, b) => a.min_group - b.min_group) : [{ min_group: offer.min_group }];
    const seed = solar
      ? { count: SIMULATED_HOUSEHOLDS, band: 900000, price: 890000, group: 15, label: "Simulated household" }
      : { count: Math.min(MAX_SIMULATED, tiers.at(-1).min_group - 1), band: tiers[0].price_minor,
        price: tiers[0].price_minor, group: offer.min_group, label: "Simulated member" };
    const meta = {
      coalition_id: coalitionId,
      package_id: offer.package.id,
      demo: true,
      created_at: new Date().toISOString(),
    };
    await this.ctx.storage.put("meta", meta);
    await this.ctx.storage.put("seq", 0);
    await this.append(offer);
    const roles = offer.roles ? demoRoles(offer, seed.count) : [];
    for (let i = 1; i <= seed.count; i++) {
      const member = await generateIdentity();
      const common = { version: VERSION, coalition_id: coalitionId, simulated: true, label: `${seed.label} ${i}`,
        ...(offer.roles ? { role: roles[i - 1] } : {}) };
      await this.append(await signRecord({
        ...common,
        type: "accord.pledge",
        package_id: meta.package_id,
        ...(priced ? { band_max_minor: seed.band } : {}),
        min_group: seed.group,
      }, member));
      await this.append(await signRecord({
        ...common,
        type: "accord.approval",
        offer_id: offer.offer_id,
        expires_at: offer.expires_at,
        ...(priced ? { max_price_minor: seed.price } : {}),
        min_group: seed.group,
      }, member));
    }
    await this.scheduleAlarm();
    return this.summary();
  }

  /**
   * Open a vendor's basket: a real (not demo) coalition for one signed offer, with nobody in
   * it yet. It settles when the offer expires. Opening an existing basket returns it.
   *
   * :return: { summary, existed } or { error, status }.
   */
  async initBasket(coalitionId, offer) {
    if (await this.meta()) return { summary: await this.summary(), existed: true };
    const shape = validateRecord(offer);
    if (!shape.ok) return { error: "schema", details: shape.errors.slice(0, 10), status: 400 };
    if (!(await verifyRecord(offer))) return { error: "bad_signature", status: 400 };
    const allowed = String(this.env.SUPPLIER_IDS || "").split(",").map((s) => s.trim());
    if (!allowed.includes(offer.signer)) return { error: "unknown_supplier", status: 403 };
    if (!validateOffer(offer).ok) return { error: "invalid_offer", status: 400 };
    if (Date.now() > Date.parse(offer.expires_at)) return { error: "late", status: 400 };
    const meta = {
      coalition_id: coalitionId,
      package_id: offer.package.id,
      demo: false,
      basket: true,
      created_at: new Date().toISOString(),
    };
    await this.ctx.storage.put("meta", meta);
    await this.ctx.storage.put("seq", 0);
    await this.append(offer);
    await this.scheduleAlarm();
    return { summary: await this.summary(), existed: false };
  }

  // ---- Writes --------------------------------------------------------------------

  /** Append a record that has already been checked, with a signed ack. */
  async append(record) {
    const seq = ((await this.ctx.storage.get("seq")) || 0) + 1;
    const received_at = new Date().toISOString();
    const recordHash = await sha256(canonicalize(record));
    const ack = await signRecord({
      type: "accord.ack",
      version: VERSION,
      coalition_id: (await this.meta()).coalition_id,
      seq,
      record_hash: recordHash,
      received_at,
    }, await this.relayIdentity());
    const entry = { seq, record, received_at, ack };
    await this.ctx.storage.put({ seq, [`e:${String(seq).padStart(6, "0")}`]: entry, [`h:${recordHash}`]: seq });
    return entry;
  }

  /**
   * Check and append one signed record from a client. Returns { ack } or { error }.
   */
  async submit(record) {
    const meta = await this.meta();
    if (!meta) return { error: "unknown_coalition", status: 404 };
    // A replay is the exact same record (hash of its canonical form), not merely the same
    // signature: a tampered copy that reuses the signature must fail verification below.
    let recordHash;
    try {
      recordHash = await sha256(canonicalize(record));
    } catch {
      return { error: "malformed", status: 400 };
    }
    const known = await this.ctx.storage.get(`h:${recordHash}`);
    if (known) {
      const entry = await this.ctx.storage.get(`e:${String(known).padStart(6, "0")}`);
      return { ack: entry.ack, duplicate: true };
    }
    // Leaving must stay possible in a full group. It adds at most one entry per member.
    if (record?.type !== "accord.withdrawal" && ((await this.ctx.storage.get("seq")) || 0) >= MAX_ENTRIES) return { error: "coalition_full", status: 409 };
    const shape = validateRecord(record);
    if (!shape.ok) return { error: "schema", details: shape.errors.slice(0, 10), status: 400 };
    if (!(await verifyRecord(record))) return { error: "bad_signature", status: 400 };
    if (record.type !== "accord.offer" && record.coalition_id !== meta.coalition_id) {
      return { error: "wrong_coalition", status: 400 };
    }
    const problem = await this.problemWith(record, meta);
    if (problem) return { error: problem, status: 400 };
    const entry = await this.append(record);
    if (record.type === "accord.offer") await this.scheduleAlarm();
    return { ack: entry.ack };
  }

  async problemWith(record, meta) {
    const now = Date.now();
    if (record.type === "accord.pledge") {
      if (record.package_id !== meta.package_id) return "wrong_package";
      const problems = (await this.offers()).map((offer) => pledgeProblem(record, offer));
      if (problems.length && !problems.includes(null)) return problems[0];
      if (await this.hasLeft(record.signer)) return "withdrawn";
      return null;
    }
    if (record.type === "accord.approval") {
      const offer = (await this.offers()).find((o) => o.offer_id === record.offer_id);
      if (!offer) return "unknown_offer";
      if (await this.ctx.storage.get(`s:${offer.offer_id}`)) return "already_settled";
      if (now > Date.parse(offer.expires_at)) return "late";
      if (withdrawnSigners(offer, await this.entries()).has(record.signer)) return "withdrawn";
      return approvalProblem(record, offer);
    }
    if (record.type === "accord.withdrawal") {
      const entries = await this.entries();
      const offer = entries.map((e) => e.record).find((r) => r.type === "accord.offer" && r.offer_id === record.offer_id);
      if (!offer) return "unknown_offer";
      if (await this.ctx.storage.get(`s:${offer.offer_id}`)) return "already_settled";
      if (now > Date.parse(offer.expires_at)) return "late";
      if (withdrawnSigners(offer, entries).has(record.signer)) return "withdrawn";
      const joined = entries.some(({ record: r }) => r.signer === record.signer && (r.type === "accord.pledge" || r.type === "accord.approval"));
      return joined ? null : "not_a_member";
    }
    if (record.type === "accord.offer") {
      const allowed = String(this.env.SUPPLIER_IDS || "").split(",").map((s) => s.trim());
      if (!allowed.includes(record.signer)) return "unknown_supplier";
      if (!validateOffer(record).ok) return "invalid_offer";
      if (record.package.id !== meta.package_id) return "wrong_package";
      if ((await this.offers()).some((o) => o.offer_id === record.offer_id)) return "duplicate_offer";
      if (now > Date.parse(record.expires_at)) return "late";
      return null;
    }
    return "unsupported_type";
  }

  // ---- Reads ---------------------------------------------------------------------

  async offers() {
    return (await this.entries()).filter((e) => e.record.type === "accord.offer").map((e) => e.record);
  }

  /** Signers who withdrew from every offer here, so their pledges no longer count. */
  leavers(entries) {
    const left = entries.filter((e) => e.record.type === "accord.offer").map((e) => withdrawnSigners(e.record, entries));
    return new Set([...(left[0] || [])].filter((signer) => left.every((set) => set.has(signer))));
  }

  async hasLeft(signer) {
    return this.leavers(await this.entries()).has(signer);
  }

  /** Latest pledge per signer, in log order, without those who have left. */
  pledges(entries) {
    const left = this.leavers(entries);
    const bySigner = new Map();
    for (const { record } of entries) {
      if (record.type === "accord.pledge" && !left.has(record.signer)) bySigner.set(record.signer, record);
    }
    return [...bySigner.values()];
  }

  async summary() {
    const meta = await this.meta();
    if (!meta) return null;
    const entries = await this.entries();
    const pledges = this.pledges(entries);
    const offers = [];
    for (const offer of await this.offers()) {
      const settlement = (await this.ctx.storage.get(`s:${offer.offer_id}`)) || null;
      const left = withdrawnSigners(offer, entries);
      const projection = projectFromPledges(offer, pledges.filter((p) => !left.has(p.signer)));
      const expired = Date.now() > Date.parse(offer.expires_at);
      const status = settlement ? "settled" : expired ? "expired" : projection.outcome === "SETTLED" ? "provisional" : "open";
      offers.push({ offer, status, projection, settlement });
    }
    return {
      ...meta,
      relay_signer: (await this.relayIdentity()).id,
      pledges: {
        count: pledges.length,
        simulated: pledges.filter((p) => p.simulated === true).length,
        ...(pledges.some((p) => p.role) ? { roles: pledges.reduce((all, p) => ({ ...all, [p.role]: (all[p.role] || 0) + 1 }), {}) } : {}),
      },
      offers,
    };
  }

  async log() {
    const meta = await this.meta();
    if (!meta) return null;
    const settlements = [...(await this.ctx.storage.list({ prefix: "s:" })).values()];
    return { coalition: meta, entries: await this.entries(), settlements };
  }

  async settlement(offerId) {
    const offer = (await this.offers()).find((o) => o.offer_id === offerId);
    if (!offer) return null;
    const settled = await this.ctx.storage.get(`s:${offerId}`);
    return settled || { status: "pending", settles_at: offer.expires_at };
  }

  /** A household's receipt: the settlement, and whether its key is included. */
  async receipt(offerId, signer) {
    const s = await this.settlement(offerId);
    if (!s || s.status === "pending") return s;
    return { ...s, signer, included: s.included.includes(signer) };
  }

  // ---- Settlement ----------------------------------------------------------------

  async settleOffer(offer, deadline) {
    const existing = await this.ctx.storage.get(`s:${offer.offer_id}`);
    if (existing) return existing;
    const meta = await this.meta();
    const entries = settlementEntries(await this.entries(), offer, meta.coalition_id)
      .map((e) => ({ record: e.record, received_at: e.received_at }));
    const result = await verifyAndSettle(offer, entries, { coalitionId: meta.coalition_id });
    const record = await signRecord({
      type: "accord.settlement",
      version: VERSION,
      coalition_id: meta.coalition_id,
      offer_id: offer.offer_id,
      outcome: result.outcome,
      size: result.size,
      price_minor: result.price_minor,
      included: result.included,
      inputs_hash: result.inputs_hash,
      deadline,
      settled_at: new Date().toISOString(),
    }, await this.relayIdentity());
    await this.ctx.storage.put(`s:${offer.offer_id}`, record);
    return record;
  }

  /** Demo only: close the approval window now ("simulated deadline"), then settle. */
  async closeDemo(offerId) {
    const meta = await this.meta();
    if (!meta || !meta.demo) return { error: "not_a_demo_coalition", status: 400 };
    const offer = (await this.offers()).find((o) => o.offer_id === offerId);
    if (!offer) return { error: "unknown_offer", status: 404 };
    return { settlement: await this.settleOffer(offer, "demo_close") };
  }

  async scheduleAlarm() {
    const pending = [];
    for (const o of await this.offers()) {
      if (!(await this.ctx.storage.get(`s:${o.offer_id}`))) pending.push(Date.parse(o.expires_at));
    }
    if (pending.length) await this.ctx.storage.setAlarm(Math.min(...pending) + 1000);
  }

  async alarm() {
    for (const o of await this.offers()) {
      if (Date.now() > Date.parse(o.expires_at)) await this.settleOffer(o, "expiry");
    }
    await this.scheduleAlarm();
  }
}

/** Fixed-window counter keyed by a hashed client address. */
export class Limiter extends DurableObject {
  async hit(limit, windowMs) {
    const now = Date.now();
    const state = (await this.ctx.storage.get("w")) || { start: now, count: 0 };
    if (now - state.start > windowMs) Object.assign(state, { start: now, count: 0 });
    state.count += 1;
    await this.ctx.storage.put("w", state);
    return state.count <= limit;
  }
}
