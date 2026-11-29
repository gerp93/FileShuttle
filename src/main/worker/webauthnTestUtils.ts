import * as crypto from 'crypto';
import type { PasskeyAssertion, PasskeyCreation } from '../../shared/approvals';
import { b64urlEncode, rpIdOf } from './webauthn';

/**
 * A software passkey for tests: makes a real key pair and answers the way a browser and an authenticator do (the same
 * bytes `navigator.credentials.create` and `.get` hand back), so the worker's checks run on genuine data. No real device
 * is involved; what a person's Windows Hello or iPhone really sends was not exercised by these.
 */

type CborIn = number | string | Uint8Array | CborIn[] | Map<CborIn, CborIn>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}

export function cborEncode(value: CborIn): Buffer {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([head(3, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cborEncode)]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cborEncode(k), cborEncode(v)])]);
}

export interface SoftOptions {
  alg?: -7 | -257;
  origin: string;
  /** What the authenticator reports: both on by default. */
  userPresent?: boolean;
  userVerified?: boolean;
  /** Start of the signature counter; 0 means "keeps none" like a synced passkey. */
  counter?: number;
  /** Count up on every signature (a hardware key) instead of staying at `counter`. */
  countUp?: boolean;
}

export class SoftPasskey {
  readonly idBytes = crypto.randomBytes(32);
  readonly id = b64urlEncode(this.idBytes);
  readonly alg: -7 | -257;
  private readonly privateKey: crypto.KeyObject;
  private readonly publicJwk: crypto.JsonWebKey;
  counter: number;

  constructor(private readonly opts: SoftOptions) {
    this.alg = opts.alg ?? -7;
    this.counter = opts.counter ?? 0;
    const pair =
      this.alg === -7
        ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
        : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    this.privateKey = pair.privateKey;
    this.publicJwk = pair.publicKey.export({ format: 'jwk' });
  }

  private flags(extra = 0): number {
    return (this.opts.userPresent === false ? 0 : 0x01) | (this.opts.userVerified === false ? 0 : 0x04) | extra;
  }

  private authData(rpId: string, flags: number, withCredential: boolean): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const parts: Buffer[] = [crypto.createHash('sha256').update(rpId).digest(), Buffer.from([flags]), counter];
    if (withCredential) {
      const idLength = Buffer.alloc(2);
      idLength.writeUInt16BE(this.idBytes.length);
      parts.push(Buffer.alloc(16), idLength, this.idBytes, cborEncode(this.coseKey()));
    }
    return Buffer.concat(parts);
  }

  private coseKey(): Map<CborIn, CborIn> {
    const b = (s: string | undefined): Buffer => Buffer.from(s ?? '', 'base64url');
    return this.alg === -7
      ? new Map<CborIn, CborIn>([[1, 2], [3, -7], [-1, 1], [-2, b(this.publicJwk.x)], [-3, b(this.publicJwk.y)]])
      : new Map<CborIn, CborIn>([[1, 3], [3, -257], [-1, b(this.publicJwk.n)], [-2, b(this.publicJwk.e)]]);
  }

  private clientData(type: string, challenge: string, origin = this.opts.origin, extra: Record<string, unknown> = {}): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...extra }));
  }

  /** What `navigator.credentials.create` returns for this challenge. */
  create(challenge: string, tweak: { origin?: string; rpId?: string; type?: string } = {}): PasskeyCreation {
    const authData = this.authData(tweak.rpId ?? rpIdOf(this.opts.origin), this.flags(0x40), true);
    const attestationObject = cborEncode(new Map<CborIn, CborIn>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return {
      id: this.id,
      clientDataJSON: b64urlEncode(this.clientData(tweak.type ?? 'webauthn.create', challenge, tweak.origin)),
      attestationObject: b64urlEncode(attestationObject),
    };
  }

  /** What `navigator.credentials.get` returns for this challenge. */
  get(
    challenge: string,
    tweak: { origin?: string; rpId?: string; type?: string; clientExtra?: Record<string, unknown>; signWith?: SoftPasskey } = {}
  ): PasskeyAssertion {
    if (this.opts.countUp) this.counter += 1;
    const authData = this.authData(tweak.rpId ?? rpIdOf(this.opts.origin), this.flags(), false);
    const clientData = this.clientData(tweak.type ?? 'webauthn.get', challenge, tweak.origin, tweak.clientExtra);
    const signed = Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]);
    const key = (tweak.signWith ?? this).privateKey;
    return {
      id: this.id,
      authenticatorData: b64urlEncode(authData),
      clientDataJSON: b64urlEncode(clientData),
      signature: b64urlEncode(crypto.sign('sha256', signed, key)),
    };
  }
}
