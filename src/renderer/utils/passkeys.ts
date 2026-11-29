import type { PasskeyAssertion, PasskeyCreation, PendingApproval, RegistrationOptions } from '../../shared/approvals';

/**
 * The browser's half of approving with a passkey: it makes a new passkey, or signs a challenge the machine made. Nothing
 * here decides anything; the machine checks the result itself. Windows Hello (in Edge or Chrome on the PC) and the
 * iPhone (Safari: Face ID or its code) both answer these calls.
 */

export function b64urlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (text.length % 4)) % 4);
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function bytesToB64url(buffer: ArrayBuffer): string {
  let text = '';
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** True when this page can ask for passkeys at all (a secure address and a browser that supports it). */
export function passkeysAvailable(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && typeof window.PublicKeyCredential !== 'undefined' && !!navigator.credentials;
}

/** True inside the File Shuttle desktop window (its Chromium may not offer Windows Hello). */
export function inDesktopWindow(): boolean {
  return /Electron\//.test(navigator.userAgent);
}

/** A passkey for a machine works only at the address the machine knows the hub by. */
export function onRightAddress(origin: string): boolean {
  return window.location.origin === origin;
}

/** Makes a new passkey on this device (asks for Windows Hello, Face ID or a PIN). */
export async function createPasskey(options: RegistrationOptions): Promise<PasskeyCreation> {
  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: { id: options.rpId, name: 'File Shuttle' },
      user: { id: b64urlToBytes(options.userId), name: options.label, displayName: options.label },
      challenge: b64urlToBytes(options.challenge),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      attestation: 'none',
      timeout: 300_000,
      excludeCredentials: options.excludeCredentials.map((id) => ({ type: 'public-key' as const, id: b64urlToBytes(id) })),
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('No passkey was made.');
  const response = credential.response as AuthenticatorAttestationResponse;
  return {
    id: bytesToB64url(credential.rawId),
    clientDataJSON: bytesToB64url(response.clientDataJSON),
    attestationObject: bytesToB64url(response.attestationObject),
  };
}

/** Signs one waiting request with a registered passkey on this device. */
export async function signRequest(pending: PendingApproval): Promise<PasskeyAssertion> {
  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge: b64urlToBytes(pending.challenge),
      rpId: pending.rpId,
      allowCredentials: pending.credentials.map((c) => ({ type: 'public-key' as const, id: b64urlToBytes(c.id) })),
      userVerification: 'required',
      timeout: 300_000,
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('No passkey answered.');
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: bytesToB64url(credential.rawId),
    authenticatorData: bytesToB64url(response.authenticatorData),
    clientDataJSON: bytesToB64url(response.clientDataJSON),
    signature: bytesToB64url(response.signature),
  };
}

/** A plain sentence for what went wrong with a passkey prompt. */
export function passkeyErrorMessage(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError') return 'The passkey prompt was closed, timed out, or this device has no passkey for this machine.';
  if (name === 'InvalidStateError') return 'This device already has a passkey for this machine.';
  if (name === 'NotSupportedError') return 'This browser or device cannot make or use passkeys here.';
  if (name === 'SecurityError') return 'The browser would not use a passkey at this address. Open the hub at its https address.';
  return err instanceof Error ? err.message : String(err);
}
