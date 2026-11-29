import { describe, expect, it } from 'vitest';
import { cborDecode, newChallenge, verifyAssertion, verifyRegistration, WebAuthnError, b64urlEncode, rpIdOf } from './webauthn';
import { cborEncode, SoftPasskey } from './webauthnTestUtils';

const ORIGIN = 'https://holocron.example.ts.net:8765';

function register(soft: SoftPasskey, challenge = newChallenge()) {
  const created = soft.create(challenge);
  const passkey = verifyRegistration({ ...created, challenge, origin: ORIGIN });
  return { passkey, stored: { id: passkey.id, publicKey: passkey.publicKey, alg: passkey.alg, rpId: rpIdOf(ORIGIN), origin: ORIGIN, signCount: passkey.signCount } };
}

describe('the rp id', () => {
  it('is the host name without the port', () => {
    expect(rpIdOf(ORIGIN)).toBe('holocron.example.ts.net');
    expect(rpIdOf('https://localhost:8765')).toBe('localhost');
  });
});

describe('cbor', () => {
  it('reads what the encoder wrote', () => {
    const value = new Map<number | string, unknown>([[1, 2], [-3, new Uint8Array([1, 2, 3])], ['a', ['x', 300, -1000]]]);
    const { value: out, length } = cborDecode(cborEncode(value as never));
    expect(length).toBe(cborEncode(value as never).length);
    expect((out as Map<unknown, unknown>).get(1)).toBe(2);
    expect(Array.from((out as Map<unknown, Uint8Array>).get(-3) as Uint8Array)).toEqual([1, 2, 3]);
    expect((out as Map<unknown, unknown>).get('a')).toEqual(['x', 300, -1000]);
  });

  it('refuses data that is cut short, nested too deep or of an unsupported kind', () => {
    expect(() => cborDecode(Buffer.from([0x44, 1, 2]))).toThrow(WebAuthnError);
    expect(() => cborDecode(Buffer.from(Array(20).fill(0x81)))).toThrow(WebAuthnError);
    expect(() => cborDecode(Buffer.from([0xf9, 0, 0]))).toThrow(WebAuthnError); // a float
    expect(() => cborDecode(Buffer.alloc(0))).toThrow(WebAuthnError);
  });
});

describe.each([-7, -257] as const)('a passkey with algorithm %i', (alg) => {
  it('registers and then signs', () => {
    const soft = new SoftPasskey({ alg, origin: ORIGIN });
    const { stored, passkey } = register(soft);
    expect(passkey.alg).toBe(alg);
    const challenge = newChallenge();
    expect(verifyAssertion(stored, soft.get(challenge), challenge)).toEqual({ signCount: 0 });
  });

  it('refuses a signature made by another key, and one for another challenge', () => {
    const soft = new SoftPasskey({ alg, origin: ORIGIN });
    const other = new SoftPasskey({ alg, origin: ORIGIN });
    const { stored } = register(soft);
    const challenge = newChallenge();
    expect(() => verifyAssertion(stored, soft.get(challenge, { signWith: other }), challenge)).toThrow(/not valid/);
    expect(() => verifyAssertion(stored, soft.get(newChallenge()), challenge)).toThrow(/another request/);
  });
});

describe('checking a signature', () => {
  const soft = new SoftPasskey({ origin: ORIGIN });
  const { stored } = register(soft);

  it('refuses another origin, another site name, another kind of ceremony and a cross-origin request', () => {
    const c = newChallenge();
    expect(() => verifyAssertion(stored, soft.get(c, { origin: 'https://evil.example' }), c)).toThrow(/came from/);
    expect(() => verifyAssertion(stored, soft.get(c, { rpId: 'evil.example' }), c)).toThrow(/another site name/);
    expect(() => verifyAssertion(stored, soft.get(c, { type: 'webauthn.create' }), c)).toThrow(/not a "webauthn.get"/);
    expect(() => verifyAssertion(stored, soft.get(c, { clientExtra: { crossOrigin: true } }), c)).toThrow(/another site/);
  });

  it('wants the person present and verified', () => {
    const c = newChallenge();
    const noUv = new SoftPasskey({ origin: ORIGIN, userVerified: false });
    const keyedNoUv = { ...stored, id: noUv.id };
    // The key does not matter for this check: presence and verification are read before the signature.
    expect(() => verifyAssertion({ ...keyedNoUv, publicKey: stored.publicKey }, noUv.get(c), c)).toThrow(/face, fingerprint or PIN/);
    const noUp = new SoftPasskey({ origin: ORIGIN, userPresent: false });
    expect(() => verifyAssertion(stored, noUp.get(c), c)).toThrow(/not present/);
  });

  it('refuses garbage without crashing', () => {
    const c = newChallenge();
    expect(() => verifyAssertion(stored, { authenticatorData: 'AAAA', clientDataJSON: b64urlEncode(Buffer.from('{}')), signature: 'AAAA' }, c)).toThrow(WebAuthnError);
    expect(() => verifyAssertion(stored, { authenticatorData: '!!', clientDataJSON: '??', signature: '' }, c)).toThrow(WebAuthnError);
  });

  it('wants a counter that goes up when the passkey keeps one, and accepts zero from one that keeps none', () => {
    const hw = new SoftPasskey({ origin: ORIGIN, counter: 5, countUp: true });
    const { stored: hwStored } = register(hw);
    const c = newChallenge();
    const first = hw.get(c);
    const { signCount } = verifyAssertion({ ...hwStored, signCount: 5 }, first, c);
    expect(signCount).toBe(6);
    // A replay of the same signature (or a cloned key) does not pass the counter.
    expect(() => verifyAssertion({ ...hwStored, signCount }, first, c)).toThrow(/counter/);
    // A passkey that keeps no counter reports zero every time.
    expect(verifyAssertion({ ...stored, signCount: 0 }, soft.get(c), c)).toEqual({ signCount: 0 });
  });

  it('refuses a stored key of a kind it does not accept', () => {
    const c = newChallenge();
    expect(() => verifyAssertion({ ...stored, alg: -8 }, soft.get(c), c)).toThrow(/kind this app does not accept/);
  });
});

describe('checking a new passkey', () => {
  it('refuses another origin, another site name, a wrong credential id and a wrong challenge', () => {
    const soft = new SoftPasskey({ origin: ORIGIN });
    const c = newChallenge();
    expect(() => verifyRegistration({ ...soft.create(c, { origin: 'https://evil.example' }), challenge: c, origin: ORIGIN })).toThrow(/came from/);
    expect(() => verifyRegistration({ ...soft.create(c, { rpId: 'evil.example' }), challenge: c, origin: ORIGIN })).toThrow(/another site name/);
    expect(() => verifyRegistration({ ...soft.create(c), id: b64urlEncode(Buffer.from('other')), challenge: c, origin: ORIGIN })).toThrow(/does not match/);
    expect(() => verifyRegistration({ ...soft.create(newChallenge()), challenge: c, origin: ORIGIN })).toThrow(/another request/);
    expect(() => verifyRegistration({ ...soft.create(c, { type: 'webauthn.get' }), challenge: c, origin: ORIGIN })).toThrow(/not a "webauthn.create"/);
  });

  it('wants the person to have been present and verified', () => {
    const c = newChallenge();
    expect(() => verifyRegistration({ ...new SoftPasskey({ origin: ORIGIN, userVerified: false }).create(c), challenge: c, origin: ORIGIN })).toThrow(/face, fingerprint or PIN/);
    expect(() => verifyRegistration({ ...new SoftPasskey({ origin: ORIGIN, userPresent: false }).create(c), challenge: c, origin: ORIGIN })).toThrow(/not present/);
  });

  it('refuses attestation data that is damaged', () => {
    const soft = new SoftPasskey({ origin: ORIGIN });
    const c = newChallenge();
    const created = soft.create(c);
    expect(() => verifyRegistration({ ...created, attestationObject: b64urlEncode(Buffer.from([0xa0])), challenge: c, origin: ORIGIN })).toThrow(WebAuthnError);
    expect(() => verifyRegistration({ ...created, attestationObject: created.attestationObject.slice(0, 60), challenge: c, origin: ORIGIN })).toThrow(WebAuthnError);
  });
});
