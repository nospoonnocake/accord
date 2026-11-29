// Signing and verification with WebCrypto ECDSA P-256 / SHA-256.
//
// A signed record carries `signer_key` (the public JWK), `signer` (its RFC 7638 thumbprint)
// and `signature` (base64url, IEEE P1363 r||s as WebCrypto produces). The signature covers
// the canonical form of every field except `signature`, so `signer` and `signer_key` are
// signed too.

import { canonicalize, unsignedPart } from "./canonical.js";

const ALG = { name: "ECDSA", namedCurve: "P-256" };
const SIGN_ALG = { name: "ECDSA", hash: "SHA-256" };
const encoder = new TextEncoder();

/**
 * Encode bytes as base64url without padding.
 *
 * :param bytes: A Uint8Array or ArrayBuffer.
 * :return: The base64url string.
 */
export function toBase64Url(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const b of view) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Decode base64url (with or without padding) to bytes.
 *
 * :param text: The base64url string.
 * :return: A Uint8Array.
 */
export function fromBase64Url(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/**
 * SHA-256 of a string, as base64url.
 *
 * :param text: The string to hash.
 * :return: The digest, base64url.
 */
export async function sha256(text) {
  return toBase64Url(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

/**
 * The RFC 7638 thumbprint of a P-256 public JWK.
 *
 * :param jwk: The public JWK.
 * :return: The thumbprint, base64url.
 */
export async function thumbprint(jwk) {
  return sha256(canonicalize({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }));
}

/**
 * Generate a signing identity. The private key is non-extractable by default.
 *
 * :param extractable: Whether the private key may be exported (tests and demo seeding only).
 * :return: { privateKey, publicJwk, id }.
 */
export async function generateIdentity(extractable = false) {
  const pair = await crypto.subtle.generateKey(ALG, extractable, ["sign", "verify"]);
  const full = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const publicJwk = { crv: full.crv, kty: full.kty, x: full.x, y: full.y };
  return { privateKey: pair.privateKey, publicJwk, id: await thumbprint(publicJwk) };
}

/**
 * Rebuild a signing identity from a stored private JWK (relay and supplier keys kept as
 * deployment secrets). Browsers should use generateIdentity() instead.
 *
 * :param privateJwk: A P-256 private JWK including `d`.
 * :return: { privateKey, publicJwk, id }.
 */
export async function importIdentity(privateJwk) {
  const privateKey = await crypto.subtle.importKey("jwk", privateJwk, ALG, false, ["sign"]);
  const publicJwk = { crv: privateJwk.crv, kty: privateJwk.kty, x: privateJwk.x, y: privateJwk.y };
  return { privateKey, publicJwk, id: await thumbprint(publicJwk) };
}

/**
 * Generate a P-256 key pair and export the private half as a JWK (for ops scripts).
 *
 * :return: The private JWK.
 */
export async function generatePrivateJwk() {
  const pair = await crypto.subtle.generateKey(ALG, true, ["sign", "verify"]);
  const { crv, kty, x, y, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { crv, kty, x, y, d };
}

/**
 * Sign a record.
 *
 * :param record: The record without signer fields.
 * :param identity: From generateIdentity().
 * :return: A new record with signer, signer_key and signature.
 */
export async function signRecord(record, identity) {
  const body = { ...unsignedPart(record), signer: identity.id, signer_key: identity.publicJwk };
  const sig = await crypto.subtle.sign(SIGN_ALG, identity.privateKey, encoder.encode(canonicalize(body)));
  return { ...body, signature: toBase64Url(sig) };
}

/**
 * Verify a record's signature and that `signer` is the thumbprint of `signer_key`.
 * Never throws for bad input; returns false instead.
 *
 * :param record: A signed record.
 * :return: true if valid.
 */
export async function verifyRecord(record) {
  try {
    if (!record || typeof record.signature !== "string" || !record.signer_key) return false;
    if ((await thumbprint(record.signer_key)) !== record.signer) return false;
    const key = await crypto.subtle.importKey("jwk", { ...record.signer_key, ext: true }, ALG, false, ["verify"]);
    return await crypto.subtle.verify(
      SIGN_ALG,
      key,
      fromBase64Url(record.signature),
      encoder.encode(canonicalize(unsignedPart(record))),
    );
  } catch {
    return false;
  }
}
