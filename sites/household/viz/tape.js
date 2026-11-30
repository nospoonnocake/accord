// The tape: what really happened in this session, captured once so every scene can be
// replayed from it with no network. It holds public things only. The private ceiling is
// never written here; the vault reads it from the input when it draws.

import {canonicalize, sha256} from '../vendor/accord-core/index.js';

const byteLength = (text) => new TextEncoder().encode(text).length;

export function createTape() {
  return {
    signer: null,          // this browser's public signer id
    keyExtractable: null,  // read from the CryptoKey itself
    relaySigner: null,     // as the relay reported it when the street was created
    offer: null,           // the supplier's signed offer
    log: [],               // [{ seq, type, mine, ok }] from the last log read; ok = signature checked here
    street: null,          // this browser's own projection from the pledges, beside the relay's summary
    act: null,             // the record being signed or sent right now
    previous: null,        // the record before it, which an approval is shown growing out of
    receipts: [],          // [{ kind, ack, terms }] relay acknowledgements this browser holds, with what was signed
    settlement: null,      // { record, sigOk, included, approvals } once the relay has settled
    audit: null,           // the latest report from audit.js, on the published records or a local copy
  };
}

/**
 * Everything the sign beats show, taken from a signed record.
 *
 * :param kind: 'pledge' or 'approval'.
 * :param record: The signed record.
 * :return: { kind, record, signedBytes, signedLength, wireLength, hash, attempts, failed,
 *   duplicate, ack, effect }.
 */
export async function captureAct(kind, record) {
  // The signature covers the canonical form of every field except itself (crypto.js signRecord).
  const {signature, ...body} = record;
  const signedBytes = canonicalize(body);
  // The hash the relay acknowledges covers the whole signed record, signature included.
  const wire = canonicalize(record);
  return {
    kind, record, signedBytes,
    signedLength: byteLength(signedBytes), wireLength: byteLength(wire), hash: await sha256(wire),
    attempts: 0, failed: false, duplicate: false, ack: null, effect: null,
  };
}

/** The public shape of a log, for the log strip. */
export function logTicks(entries, signer) {
  return entries.map(({seq, record}) => ({seq, type: record.type, mine: record.signer === signer}));
}
