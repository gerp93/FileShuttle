import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  APPROVAL_TTL_MS,
  type ApproverView,
  type PasskeyAssertion,
  type PasskeyCreation,
  type PendingApproval,
  type RegistrationOptions,
} from '../../shared/approvals';
import type { SettingsChange, SettingsOutcome, WorkerSettingsView } from '../../shared/workerSettings';
import { loadWorkerConfig, saveApproverCounter, saveApprovers, type ApproverRecord } from './workerConfig';
import { validateHubUrl } from './hubClient';
import type { WorkerLog } from './workerLog';
import { b64urlEncode, newChallenge, rpIdOf, verifyAssertion, verifyRegistration, WebAuthnError } from './webauthn';

/**
 * Requests that wait for someone to say yes: a change that gives this machine more access, or a new passkey that wants
 * to become an approver. They live in `approvals.json` in the worker's data folder (so a person at the machine can
 * confirm one from another process, and a restart does not lose a request that still has time).
 *
 * A request is approved in one of two ways, and only these:
 *   - a signature from a registered passkey, checked here (see webauthn.ts), for exactly this request's challenge;
 *   - the person at this machine confirming it with its code (the command line, or the tray menu on Windows).
 * What is applied is what this file recorded when the request was made, never what the hub says later.
 *
 * Nothing secret is logged: not a signature, not a key.
 */

const FILE = 'approvals.json';
const MAX_PENDING = 20;
const MAX_CREATIONS = 5;
/** A request that gets this many bad signatures is dropped. */
const MAX_ATTEMPTS = 5;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

interface StoredPending {
  id: string;
  kind: 'change' | 'addApprover';
  code: string;
  describe: string;
  createdAt: string;
  expiresAt: string;
  challenge: string;
  attempts: number;
  change?: SettingsChange;
  /** For `addApprover`: the passkey that waits, already checked, with the counter it reported. */
  approver?: { id: string; label: string; publicKey: string; alg: number; rpId: string; origin: string; signCount: number };
}

interface StoredCreation {
  id: string;
  label: string;
  challenge: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
}

interface Store {
  pending: StoredPending[];
  creations: StoredCreation[];
}

export interface ApprovalDeps {
  dataDir: string;
  log: WorkerLog;
  /** The settings as the worker has them now. */
  view: () => WorkerSettingsView;
  /** Applies a change that was approved (it is sorted again against the settings of the moment). */
  applyApproved: (change: SettingsChange, via: string) => SettingsOutcome;
  /** Called after a passkey or a person at the machine approved something that gave the machine more access. */
  onWidened?: (text: string) => void;
  now?: () => Date;
}

function newCode(): string {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

function isStoredPending(value: unknown): value is StoredPending {
  if (typeof value !== 'object' || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    (o.kind === 'change' || o.kind === 'addApprover') &&
    typeof o.code === 'string' &&
    typeof o.describe === 'string' &&
    typeof o.expiresAt === 'string' &&
    typeof o.challenge === 'string' &&
    typeof o.attempts === 'number'
  );
}

export class Approvals {
  constructor(private readonly deps: ApprovalDeps) {}

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  // ---- the file --------------------------------------------------------------------------------------------------

  private load(): Store {
    let store: Store = { pending: [], creations: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.deps.dataDir, FILE), 'utf8')) as Partial<Store>;
      store = {
        pending: Array.isArray(raw.pending) ? raw.pending.filter(isStoredPending) : [],
        creations: Array.isArray(raw.creations) ? (raw.creations as StoredCreation[]).filter((c) => typeof c?.id === 'string' && typeof c.expiresAt === 'string') : [],
      };
    } catch {
      // No file, or one that cannot be read: nothing is waiting.
    }
    const t = this.now().getTime();
    const live = (e: { expiresAt: string }): boolean => new Date(e.expiresAt).getTime() > t;
    return { pending: store.pending.filter(live), creations: store.creations.filter(live) };
  }

  private save(store: Store): void {
    fs.mkdirSync(this.deps.dataDir, { recursive: true, mode: 0o700 });
    const file = path.join(this.deps.dataDir, FILE);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(store)}\n`, { mode: 0o600 });
    fs.renameSync(temp, file);
  }

  // ---- where the hub is --------------------------------------------------------------------------------------------

  /** The hub's address as this worker is paired with it, or null. A passkey is made for this address and no other. */
  private hubOrigin(): string | null {
    try {
      const config = loadWorkerConfig({ FILESHUTTLE_WORKER_DATA_DIR: this.deps.dataDir });
      return config.hubUrl ? validateHubUrl(config.hubUrl) : null;
    } catch {
      return null;
    }
  }

  private approvers(): ApproverRecord[] {
    return loadWorkerConfig({ FILESHUTTLE_WORKER_DATA_DIR: this.deps.dataDir }).approvers;
  }

  // ---- what is shown -----------------------------------------------------------------------------------------------

  private publicView(p: StoredPending, origin: string, approvers: ApproverRecord[]): PendingApproval {
    return {
      id: p.id,
      kind: p.kind,
      describe: p.describe,
      code: p.code,
      createdAt: p.createdAt,
      expiresAt: p.expiresAt,
      challenge: p.challenge,
      rpId: rpIdOf(origin),
      origin,
      credentials: approvers.filter((a) => a.origin === origin).map((a) => ({ id: a.id, label: a.label })),
    };
  }

  /** The requests that wait now. */
  list(): PendingApproval[] {
    const origin = this.hubOrigin();
    if (!origin) return [];
    const approvers = this.approvers();
    return this.load().pending.map((p) => this.publicView(p, origin, approvers));
  }

  /** The approvers as the hub may see them. */
  approverViews(): ApproverView[] {
    return this.approvers().map((a) => ({ id: a.id, label: a.label, addedAt: a.addedAt, origin: a.origin }));
  }

  private outcome(kind: SettingsOutcome['outcome'], message: string, pending?: PendingApproval): SettingsOutcome {
    return { outcome: kind, message, settings: this.deps.view(), ...(pending ? { pending } : {}) };
  }

  private waitingMessage(pending: PendingApproval): string {
    return pending.credentials.length > 0
      ? `Waiting for approval to ${pending.describe}. Approve it with one of this machine's passkeys, or on the machine itself with the code ${pending.code}. It expires in 5 minutes.`
      : `Waiting for approval to ${pending.describe}. No passkey is registered for this machine yet, so confirm it on the machine itself with the code ${pending.code}. It expires in 5 minutes.`;
  }

  // ---- making a request --------------------------------------------------------------------------------------------

  private makePending(store: Store, fields: Pick<StoredPending, 'kind' | 'describe'> & Partial<StoredPending>): StoredPending {
    const created = this.now();
    const pending: StoredPending = {
      id: crypto.randomUUID(),
      code: newCode(),
      createdAt: created.toISOString(),
      expiresAt: new Date(created.getTime() + APPROVAL_TTL_MS).toISOString(),
      challenge: newChallenge(),
      attempts: 0,
      ...fields,
    };
    store.pending.push(pending);
    return pending;
  }

  /**
   * A change that gives more access: writes down exactly what would change and waits. Asking for the same change again
   * replaces the waiting request with a fresh challenge and a fresh 5 minutes.
   */
  requestChange(change: SettingsChange, describe: string): SettingsOutcome {
    const origin = this.hubOrigin();
    if (!origin) return this.outcome('refused', 'This machine is not paired with a hub, so there is nobody to ask. Change it on the machine itself.');
    const store = this.load();
    const key = JSON.stringify(change);
    store.pending = store.pending.filter((p) => !(p.kind === 'change' && JSON.stringify(p.change) === key));
    if (store.pending.length >= MAX_PENDING) {
      return this.outcome('refused', 'Too many requests are waiting for approval on this machine. Deny some, or wait for them to expire.');
    }
    const pending = this.makePending(store, { kind: 'change', describe, change });
    this.save(store);
    this.deps.log.write('request', `hub asked to ${describe}: waiting for approval (code ${pending.code})`);
    const view = this.publicView(pending, origin, this.approvers());
    return this.outcome('needs_approval', this.waitingMessage(view), view);
  }

  /** Starts a new passkey: the challenge and details the browser needs. */
  registerBegin(label: string): RegistrationOptions | { refused: string } {
    const origin = this.hubOrigin();
    if (!origin) return { refused: 'This machine is not paired with a hub, so a passkey cannot be made for it.' };
    const store = this.load();
    if (store.creations.length >= MAX_CREATIONS) store.creations.shift();
    const created = this.now();
    const creation: StoredCreation = {
      id: crypto.randomUUID(),
      label,
      challenge: newChallenge(),
      userId: b64urlEncode(crypto.randomBytes(16)),
      createdAt: created.toISOString(),
      expiresAt: new Date(created.getTime() + APPROVAL_TTL_MS).toISOString(),
    };
    store.creations.push(creation);
    this.save(store);
    this.deps.log.write('request', `a passkey "${label}" is being made for this machine`);
    return {
      id: creation.id,
      label,
      challenge: creation.challenge,
      userId: creation.userId,
      rpId: rpIdOf(origin),
      origin,
      expiresAt: creation.expiresAt,
      excludeCredentials: this.approvers().filter((a) => a.origin === origin).map((a) => a.id),
    };
  }

  /**
   * The new passkey came back from the browser. It is checked, then it waits like any widening: adding a way to approve
   * is itself a widening, so it needs an existing passkey's signature or the person at the machine.
   */
  registerFinish(id: string, credential: PasskeyCreation): SettingsOutcome {
    const origin = this.hubOrigin();
    const store = this.load();
    const creation = store.creations.find((c) => c.id === id);
    if (!origin || !creation) return this.outcome('refused', 'That passkey request is not waiting any more (it expires after 5 minutes). Start again.');
    // One use: whatever happens next, this challenge is spent.
    store.creations = store.creations.filter((c) => c !== creation);
    let passkey;
    try {
      passkey = verifyRegistration({ ...credential, challenge: creation.challenge, origin });
    } catch (err) {
      this.save(store);
      const reason = err instanceof WebAuthnError ? err.message : 'It could not be read.';
      this.deps.log.write('refused', `new passkey "${creation.label}" refused: ${reason}`);
      return this.outcome('refused', `The new passkey was not accepted: ${reason}`);
    }
    if (this.approvers().some((a) => a.id === passkey.id)) {
      this.save(store);
      return this.outcome('unchanged', 'That passkey is already registered for this machine.');
    }
    if (store.pending.length >= MAX_PENDING) {
      this.save(store);
      return this.outcome('refused', 'Too many requests are waiting for approval on this machine. Deny some, or wait for them to expire.');
    }
    const describe = `add the passkey "${creation.label}" as a way to approve changes`;
    const pending = this.makePending(store, {
      kind: 'addApprover',
      describe,
      approver: { id: passkey.id, label: creation.label, publicKey: passkey.publicKey, alg: passkey.alg, rpId: rpIdOf(origin), origin, signCount: passkey.signCount },
    });
    this.save(store);
    this.deps.log.write('request', `${describe}: waiting for approval (code ${pending.code})`);
    const view = this.publicView(pending, origin, this.approvers());
    return this.outcome('needs_approval', this.waitingMessage(view), view);
  }

  // ---- answering a request -----------------------------------------------------------------------------------------

  /** Drops a request. Nothing changes. */
  deny(id: string, by = 'the hub page'): SettingsOutcome {
    const store = this.load();
    const found = store.pending.find((p) => p.id === id);
    if (!found) return this.outcome('unchanged', 'That request is not waiting any more.');
    store.pending = store.pending.filter((p) => p !== found);
    this.save(store);
    this.deps.log.write('denied', `request to ${found.describe} dropped (asked on ${by})`);
    return this.outcome('unchanged', `Dropped: ${found.describe}. Nothing changed.`);
  }

  /** A signature from a registered passkey for one waiting request. */
  submit(id: string, assertion: PasskeyAssertion): SettingsOutcome {
    const store = this.load();
    const found = store.pending.find((p) => p.id === id);
    if (!found) return this.outcome('refused', 'That request is not waiting any more (it expires after 5 minutes). Ask again.');
    const origin = this.hubOrigin();
    const approvers = this.approvers();
    const passkey = approvers.find((a) => a.id === assertion.id);
    const fail = (reason: string): SettingsOutcome => {
      found.attempts += 1;
      if (found.attempts >= MAX_ATTEMPTS) store.pending = store.pending.filter((p) => p !== found);
      this.save(store);
      this.deps.log.write('refused', `approval of "${found.describe}" refused: ${reason}`);
      return this.outcome('refused', `Not approved: ${reason}`, found.attempts >= MAX_ATTEMPTS || !origin ? undefined : this.publicView(found, origin, approvers));
    };
    if (approvers.length === 0) return fail('no passkey is registered for this machine, so this has to be confirmed on the machine itself');
    if (!passkey) return fail('that passkey is not one of this machine\'s approvers');
    if (!origin) return fail('this machine is not paired with a hub');
    let signCount: number;
    try {
      ({ signCount } = verifyAssertion(passkey, assertion, found.challenge));
    } catch (err) {
      return fail(err instanceof WebAuthnError ? err.message : 'the signature could not be checked');
    }
    // One use: the challenge is spent before anything is applied.
    store.pending = store.pending.filter((p) => p !== found);
    this.save(store);
    saveApproverCounter(this.deps.dataDir, passkey.id, signCount);
    return this.carryOut(found, `the passkey "${passkey.label}"`, `passkey:${passkey.label}`);
  }

  /** The person at this machine confirms a request by its code (or id). */
  confirmLocal(codeOrId: string): SettingsOutcome {
    const wanted = codeOrId.trim().toUpperCase();
    const store = this.load();
    const found = store.pending.find((p) => p.id.toUpperCase() === wanted || p.code === wanted || p.code.replace('-', '') === wanted);
    if (!found) return this.outcome('refused', 'No request with that code is waiting (they expire after 5 minutes).');
    store.pending = store.pending.filter((p) => p !== found);
    this.save(store);
    return this.carryOut(found, 'the person at this machine', 'machine');
  }

  /** Applies a request that has been approved, logs it and tells whoever listens. */
  private carryOut(p: StoredPending, who: string, via: string): SettingsOutcome {
    let outcome: SettingsOutcome;
    if (p.kind === 'addApprover' && p.approver) {
      const existing = this.approvers();
      if (!existing.some((a) => a.id === p.approver!.id)) {
        saveApprovers(this.deps.dataDir, [...existing, { ...p.approver, addedAt: this.now().toISOString(), addedBy: via }]);
      }
      outcome = this.outcome('applied', `Done: ${p.describe}.`);
    } else if (p.change) {
      outcome = this.deps.applyApproved(p.change, via);
    } else {
      return this.outcome('refused', 'That request holds nothing to apply.');
    }
    if (outcome.outcome === 'applied') {
      this.deps.log.write('approved', `${p.describe}: approved by ${who}`);
      this.deps.onWidened?.(`${p.describe} (approved by ${who})`);
    } else {
      this.deps.log.write('refused', `approved request to ${p.describe} was not applied: ${outcome.message}`);
    }
    return outcome;
  }
}
