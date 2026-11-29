import * as crypto from 'crypto';

/**
 * The worker's own WebAuthn checks (passkeys), written against the W3C Web Authentication spec with nothing but Node's
 * crypto: reading a new passkey's public key out of its attestation, and checking a sign-in signature. The worker does
 * this itself, so a hub that has been broken into cannot approve anything by saying it was approved.
 *
 * Only what this app needs: attestation is not checked (the passkey is registered by someone at the machine's own
 * approval, so "none" is asked for), keys are ES256 (-7) or RS256 (-257), and an assertion is accepted only when the
 * person was present and verified (face, fingerprint or PIN).
 */

export const ALG_ES256 = -7;
export const ALG_RS256 = -257;
export type PasskeyAlg = typeof ALG_ES256 | typeof ALG_RS256;

export class WebAuthnError extends Error {}

// ---- base64url ---------------------------------------------------------------------------------------------------

export function b64urlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

export function b64urlDecode(text: string): Buffer {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new WebAuthnError('Not base64url.');
  return Buffer.from(text, 'base64url');
}

// ---- a small CBOR reader (RFC 8949): what attestation objects and COSE keys use ----------------------------------

type Cbor = number | bigint | string | boolean | null | undefined | Uint8Array | Cbor[] | Map<Cbor, Cbor>;

interface Reader {
  buf: Uint8Array;
  pos: number;
}

function need(r: Reader, n: number): void {
  if (n < 0 || r.pos + n > r.buf.length) throw new WebAuthnError('The data is cut short.');
}

function readLength(r: Reader, info: number): number {
  if (info < 24) return info;
  const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0;
  if (!size) throw new WebAuthnError('Unsupported CBOR length.');
  need(r, size);
  let n = 0n;
  for (let i = 0; i < size; i++) n = (n << 8n) | BigInt(r.buf[r.pos + i]);
  r.pos += size;
  if (n > 0x7fffffffn) throw new WebAuthnError('A CBOR item is too large.');
  return Number(n);
}

function readItem(r: Reader, depth: number): Cbor {
  if (depth > 8) throw new WebAuthnError('The CBOR data is nested too deeply.');
  need(r, 1);
  const head = r.buf[r.pos++];
  const major = head >> 5;
  const info = head & 31;
  switch (major) {
    case 0:
      return readLength(r, info);
    case 1:
      return -1 - readLength(r, info);
    case 2:
    case 3: {
      const n = readLength(r, info);
      need(r, n);
      const slice = r.buf.subarray(r.pos, r.pos + n);
      r.pos += n;
      return major === 2 ? new Uint8Array(slice) : Buffer.from(slice).toString('utf8');
    }
    case 4: {
      const n = readLength(r, info);
      if (n > 1000) throw new WebAuthnError('A CBOR list is too long.');
      const out: Cbor[] = [];
      for (let i = 0; i < n; i++) out.push(readItem(r, depth + 1));
      return out;
    }
    case 5: {
      const n = readLength(r, info);
      if (n > 1000) throw new WebAuthnError('A CBOR map is too large.');
      const out = new Map<Cbor, Cbor>();
      for (let i = 0; i < n; i++) {
        const key = readItem(r, depth + 1);
        out.set(key, readItem(r, depth + 1));
      }
      return out;
    }
    case 7:
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      if (info === 23) return undefined;
      throw new WebAuthnError('Unsupported CBOR value.');
    default:
      throw new WebAuthnError('Unsupported CBOR type.');
  }
}

/** Reads one CBOR item from the start of `bytes`; returns it and how many bytes it took. */
export function cborDecode(bytes: Uint8Array): { value: Cbor; length: number } {
  const r: Reader = { buf: bytes, pos: 0 };
  const value = readItem(r, 0);
  return { value, length: r.pos };
}

// ---- authenticator data ------------------------------------------------------------------------------------------

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

export interface AuthData {
  rpIdHash: Buffer;
  flags: number;
  signCount: number;
  /** Present when the data carries a new credential (registration). */
  credential?: { id: Buffer; coseKey: Cbor; coseLength: number };
}

export function parseAuthData(data: Uint8Array): AuthData {
  if (data.length < 37) throw new WebAuthnError('The authenticator data is too short.');
  const buf = Buffer.from(data);
  const out: AuthData = { rpIdHash: buf.subarray(0, 32), flags: buf[32], signCount: buf.readUInt32BE(33) };
  if (out.flags & FLAG_AT) {
    if (buf.length < 55) throw new WebAuthnError('The credential data is too short.');
    const idLength = buf.readUInt16BE(53);
    if (idLength < 1 || idLength > 1023 || buf.length < 55 + idLength) throw new WebAuthnError('The credential id is not usable.');
    const id = buf.subarray(55, 55 + idLength);
    const { value, length } = cborDecode(buf.subarray(55 + idLength));
    out.credential = { id, coseKey: value, coseLength: length };
  }
  return out;
}

function sha256(data: Uint8Array | string): Buffer {
  return crypto.createHash('sha256').update(data).digest();
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** The relying party id for a hub address: its host name (the port is not part of it). */
export function rpIdOf(origin: string): string {
  return new URL(origin).hostname;
}

// ---- clientDataJSON ----------------------------------------------------------------------------------------------

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
}

function readClientData(raw: Buffer): ClientData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new WebAuthnError('The client data is not readable.');
  }
  if (typeof parsed !== 'object' || parsed === null) throw new WebAuthnError('The client data is not readable.');
  const o = parsed as Record<string, unknown>;
  if (typeof o.type !== 'string' || typeof o.challenge !== 'string' || typeof o.origin !== 'string') {
    throw new WebAuthnError('The client data is missing fields.');
  }
  return { type: o.type, challenge: o.challenge, origin: o.origin, crossOrigin: o.crossOrigin === true };
}

function checkClientData(raw: Buffer, type: string, challenge: string, origin: string): void {
  const data = readClientData(raw);
  if (data.type !== type) throw new WebAuthnError(`The browser says this was a "${data.type}", not a "${type}".`);
  if (data.crossOrigin) throw new WebAuthnError('The request came from another site.');
  const a = Buffer.from(data.challenge);
  const b = Buffer.from(challenge);
  if (!sameBytes(a, b)) throw new WebAuthnError('This signature is for another request (the challenge does not match).');
  if (data.origin !== origin) throw new WebAuthnError(`The request came from ${data.origin}, not from this machine's hub (${origin}).`);
}

// ---- registration ------------------------------------------------------------------------------------------------

export interface NewPasskey {
  id: string;
  /** The public key as SPKI DER, base64url. */
  publicKey: string;
  alg: PasskeyAlg;
  signCount: number;
}

function coseToPublicKey(cose: Cbor): { key: crypto.KeyObject; alg: PasskeyAlg } {
  if (!(cose instanceof Map)) throw new WebAuthnError('The public key is not readable.');
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (kty === 2 && alg === ALG_ES256) {
    const crv = cose.get(-1);
    const x = cose.get(-2);
    const y = cose.get(-3);
    if (crv !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
      throw new WebAuthnError('The ES256 key is not a P-256 key.');
    }
    const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64urlEncode(x), y: b64urlEncode(y) }, format: 'jwk' });
    return { key, alg: ALG_ES256 };
  }
  if (kty === 3 && alg === ALG_RS256) {
    const n = cose.get(-1);
    const e = cose.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array) || n.length < 256 || n.length > 1024 || e.length < 1 || e.length > 8) {
      throw new WebAuthnError('The RS256 key is not usable (it must be at least 2048 bits).');
    }
    const key = crypto.createPublicKey({ key: { kty: 'RSA', n: b64urlEncode(n), e: b64urlEncode(e) }, format: 'jwk' });
    return { key, alg: ALG_RS256 };
  }
  throw new WebAuthnError('This passkey uses a kind of key this app does not accept (it takes ES256 and RS256).');
}

/**
 * Checks a new passkey the way a registration must be checked and returns its public key. The challenge is the one the
 * worker made for this registration, the origin is the hub's address, and the person must have been present and
 * verified at the device. The attestation statement is not checked: whoever approves the registration decides.
 */
export function verifyRegistration(input: {
  id: string;
  clientDataJSON: string;
  attestationObject: string;
  challenge: string;
  origin: string;
}): NewPasskey {
  checkClientData(b64urlDecode(input.clientDataJSON), 'webauthn.create', input.challenge, input.origin);
  const { value } = cborDecode(b64urlDecode(input.attestationObject));
  if (!(value instanceof Map)) throw new WebAuthnError('The attestation is not readable.');
  const authDataRaw = value.get('authData');
  if (!(authDataRaw instanceof Uint8Array)) throw new WebAuthnError('The attestation has no authenticator data.');
  const auth = parseAuthData(authDataRaw);
  if (!sameBytes(auth.rpIdHash, sha256(rpIdOf(input.origin)))) throw new WebAuthnError('The passkey was made for another site name.');
  if (!(auth.flags & FLAG_UP)) throw new WebAuthnError('The person was not present when the passkey was made.');
  if (!(auth.flags & FLAG_UV)) throw new WebAuthnError('The passkey was not unlocked with a face, fingerprint or PIN.');
  if (!auth.credential) throw new WebAuthnError('The attestation carries no credential.');
  const credentialId = b64urlEncode(auth.credential.id);
  if (credentialId !== input.id) throw new WebAuthnError('The credential id does not match.');
  const { key, alg } = coseToPublicKey(auth.credential.coseKey);
  return { id: credentialId, publicKey: key.export({ type: 'spki', format: 'der' }).toString('base64url'), alg, signCount: auth.signCount };
}

// ---- assertion ---------------------------------------------------------------------------------------------------

export interface StoredPasskey {
  id: string;
  publicKey: string;
  alg: number;
  rpId: string;
  origin: string;
  signCount: number;
}

/**
 * Checks a sign-in signature for one request: the credential is a registered one, the browser says it was a
 * `webauthn.get` for exactly this challenge from the registered address, the authenticator data is for the registered
 * host name with the person present and verified, the signature is valid for the stored public key, and the signature
 * counter (when the passkey keeps one) went up. Returns the new counter. Throws a WebAuthnError saying what is wrong.
 */
export function verifyAssertion(
  passkey: StoredPasskey,
  input: { authenticatorData: string; clientDataJSON: string; signature: string },
  challenge: string
): { signCount: number } {
  const clientDataRaw = b64urlDecode(input.clientDataJSON);
  checkClientData(clientDataRaw, 'webauthn.get', challenge, passkey.origin);
  const authDataRaw = b64urlDecode(input.authenticatorData);
  const auth = parseAuthData(authDataRaw);
  if (!sameBytes(auth.rpIdHash, sha256(passkey.rpId))) throw new WebAuthnError('The signature is for another site name.');
  if (!(auth.flags & FLAG_UP)) throw new WebAuthnError('The person was not present.');
  if (!(auth.flags & FLAG_UV)) throw new WebAuthnError('The passkey was not unlocked with a face, fingerprint or PIN.');
  let key: crypto.KeyObject;
  try {
    key = crypto.createPublicKey({ key: b64urlDecode(passkey.publicKey), format: 'der', type: 'spki' });
  } catch {
    throw new WebAuthnError('The stored public key cannot be read.');
  }
  if (passkey.alg !== ALG_ES256 && passkey.alg !== ALG_RS256) throw new WebAuthnError('The stored key is of a kind this app does not accept.');
  const signed = Buffer.concat([authDataRaw, sha256(clientDataRaw)]);
  let valid = false;
  try {
    valid = crypto.verify('sha256', signed, key, b64urlDecode(input.signature));
  } catch {
    valid = false;
  }
  if (!valid) throw new WebAuthnError('The signature is not valid for the registered passkey.');
  // A counter of zero on both sides means the passkey keeps none (synced passkeys report zero). Otherwise it must go up.
  if ((passkey.signCount !== 0 || auth.signCount !== 0) && auth.signCount <= passkey.signCount) {
    throw new WebAuthnError('The passkey\'s signature counter did not go up, which can mean it was copied.');
  }
  return { signCount: auth.signCount };
}

/** A fresh random challenge (base64url). */
export function newChallenge(): string {
  return b64urlEncode(crypto.randomBytes(32));
}
