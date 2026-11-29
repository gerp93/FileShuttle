/**
 * Approving a widening with a passkey, as the hub, the hub page and the worker share it: the shapes that travel
 * between them, and the checks that a received shape is what it says. Plain data and pure functions only (no fs, no
 * Node, no Electron), so the page can use it too.
 *
 * How it goes (see docs/plans/worker-only-hub.md):
 *   1. A change that gives a machine more access is asked of the worker. The worker writes down exactly what would
 *      change, makes a fresh challenge (one use, valid 5 minutes) and answers "needs approval" with a PendingApproval.
 *   2. The owner approves on a device that holds a registered passkey (WebAuthn: Windows Hello, an iPhone). The
 *      browser signs the challenge; the hub only carries the signature to the worker.
 *   3. The worker checks the signature itself against the public key it stored when the passkey was registered, and
 *      only then applies the change it wrote down (never one the hub describes now).
 */
import type { SettingsOutcome } from './workerSettings';

/** A pending request is dropped after this long. */
export const APPROVAL_TTL_MS = 5 * 60 * 1000;

/** What the hub shows of a registered passkey. The public key stays on the worker. */
export interface ApproverView {
  /** The credential id (base64url). */
  id: string;
  label: string;
  addedAt: string;
  /** The hub address the passkey was made for. */
  origin: string;
}

/** A request waiting for approval, as the worker reports it. */
export interface PendingApproval {
  id: string;
  /** `change`: a setting that gives more access. `addApprover`: a new passkey waiting to be accepted. */
  kind: 'change' | 'addApprover';
  /** A sentence, worded by the worker, saying exactly what will change. */
  describe: string;
  /** A short code that the hub page and the machine both show, so the same request can be recognised (and confirmed on the machine). */
  code: string;
  createdAt: string;
  expiresAt: string;
  /** The fresh challenge to sign (base64url). */
  challenge: string;
  /** The relying party id and the address a passkey for this machine belongs to (the hub's host name, and its origin). */
  rpId: string;
  origin: string;
  /** The passkeys that may approve it. Empty means none is registered yet: the request is confirmed on the machine. */
  credentials: { id: string; label: string }[];
}

/** What a browser needs to make a new passkey for this machine. */
export interface RegistrationOptions {
  id: string;
  label: string;
  challenge: string;
  /** Random bytes naming the user inside the authenticator (base64url). */
  userId: string;
  rpId: string;
  origin: string;
  expiresAt: string;
  /** Passkeys already registered, so the device does not register the same one twice. */
  excludeCredentials: string[];
}

/** A signature from `navigator.credentials.get`, every field base64url. */
export interface PasskeyAssertion {
  id: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}

/** A new passkey from `navigator.credentials.create`, every field base64url. */
export interface PasskeyCreation {
  id: string;
  clientDataJSON: string;
  attestationObject: string;
}

/** Everything the hub may ask of the worker about approvals. */
export type ApprovalOp =
  | { op: 'list' }
  | { op: 'recent' }
  | { op: 'submit'; id: string; assertion: PasskeyAssertion }
  | { op: 'deny'; id: string }
  | { op: 'registerBegin'; label: string }
  | { op: 'registerFinish'; id: string; credential: PasskeyCreation };

export type ApprovalResult =
  | { op: 'list'; pending: PendingApproval[] }
  | { op: 'recent'; lines: string[] }
  | { op: 'registerBegin'; registration: RegistrationOptions }
  | { op: 'outcome'; outcome: SettingsOutcome };

// ---- reading what comes from the other side ---------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const B64URL = /^[A-Za-z0-9_-]+$/;
const MAX_FIELD = 20_000;

function b64(value: unknown, max = MAX_FIELD): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max && B64URL.test(value) ? value : null;
}

function text(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
}

export function parseAssertion(value: unknown): PasskeyAssertion | null {
  if (!isObject(value)) return null;
  const id = b64(value.id, 1400);
  const authenticatorData = b64(value.authenticatorData, 2000);
  const clientDataJSON = b64(value.clientDataJSON, 4000);
  const signature = b64(value.signature, 2000);
  return id && authenticatorData && clientDataJSON && signature ? { id, authenticatorData, clientDataJSON, signature } : null;
}

export function parseCreation(value: unknown): PasskeyCreation | null {
  if (!isObject(value)) return null;
  const id = b64(value.id, 1400);
  const clientDataJSON = b64(value.clientDataJSON, 4000);
  const attestationObject = b64(value.attestationObject, 16_000);
  return id && clientDataJSON && attestationObject ? { id, clientDataJSON, attestationObject } : null;
}

/** A passkey label as typed on the page: plain text, trimmed, not empty, not long. */
export function cleanLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const label = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return label.length >= 1 && label.length <= 60 ? label : null;
}

/** Checks an approval request from the hub page. */
export function parseApprovalOp(value: unknown): ApprovalOp | null {
  if (!isObject(value)) return null;
  switch (value.op) {
    case 'list':
      return { op: 'list' };
    case 'recent':
      return { op: 'recent' };
    case 'submit': {
      const id = text(value.id, 100);
      const assertion = parseAssertion(value.assertion);
      return id && assertion ? { op: 'submit', id, assertion } : null;
    }
    case 'deny': {
      const id = text(value.id, 100);
      return id ? { op: 'deny', id } : null;
    }
    case 'registerBegin': {
      const label = cleanLabel(value.label);
      return label ? { op: 'registerBegin', label } : null;
    }
    case 'registerFinish': {
      const id = text(value.id, 100);
      const credential = parseCreation(value.credential);
      return id && credential ? { op: 'registerFinish', id, credential } : null;
    }
  }
  return null;
}

export function parsePending(value: unknown): PendingApproval | null {
  if (!isObject(value)) return null;
  const id = text(value.id, 100);
  const describe = text(value.describe, 1000);
  const code = text(value.code, 40);
  const createdAt = text(value.createdAt, 100);
  const expiresAt = text(value.expiresAt, 100);
  const challenge = b64(value.challenge, 200);
  const rpId = text(value.rpId, 300);
  const origin = text(value.origin, 300);
  if (!id || !describe || !code || !createdAt || !expiresAt || !challenge || !rpId || !origin) return null;
  if (value.kind !== 'change' && value.kind !== 'addApprover') return null;
  if (!Array.isArray(value.credentials) || value.credentials.length > 50) return null;
  const credentials: { id: string; label: string }[] = [];
  for (const c of value.credentials) {
    if (!isObject(c)) return null;
    const cid = b64(c.id, 1400);
    const label = text(c.label, 100);
    if (!cid || !label) return null;
    credentials.push({ id: cid, label });
  }
  return { id, kind: value.kind, describe, code, createdAt, expiresAt, challenge, rpId, origin, credentials };
}

export function parseRegistrationOptions(value: unknown): RegistrationOptions | null {
  if (!isObject(value)) return null;
  const id = text(value.id, 100);
  const label = text(value.label, 100);
  const challenge = b64(value.challenge, 200);
  const userId = b64(value.userId, 200);
  const rpId = text(value.rpId, 300);
  const origin = text(value.origin, 300);
  const expiresAt = text(value.expiresAt, 100);
  if (!id || !label || !challenge || !userId || !rpId || !origin || !expiresAt) return null;
  if (!Array.isArray(value.excludeCredentials) || value.excludeCredentials.length > 50) return null;
  const excludeCredentials: string[] = [];
  for (const c of value.excludeCredentials) {
    const cid = b64(c, 1400);
    if (!cid) return null;
    excludeCredentials.push(cid);
  }
  return { id, label, challenge, userId, rpId, origin, expiresAt, excludeCredentials };
}

export function parseApproverViews(value: unknown): ApproverView[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) return null;
  const out: ApproverView[] = [];
  for (const a of value) {
    if (!isObject(a)) return null;
    const id = b64(a.id, 1400);
    const label = text(a.label, 100);
    const addedAt = text(a.addedAt, 100);
    const origin = text(a.origin, 300);
    if (!id || !label || !addedAt || !origin) return null;
    out.push({ id, label, addedAt, origin });
  }
  return out;
}
