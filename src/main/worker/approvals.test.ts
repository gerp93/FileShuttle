import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir, removeDir } from '../engine/testUtils';
import { createSettingsPort, type SettingsPort } from './settingsPort';
import { saveAllowedFolders, savePairing } from './workerConfig';
import { WorkerLog } from './workerLog';
import { SoftPasskey } from './webauthnTestUtils';
import { newChallenge } from './webauthn';

const HUB = 'https://holocron.example.ts.net:8765';
let root: string;
let dir: string;
let folder: string;
beforeEach(() => {
  root = fs.realpathSync(makeTempDir('fileshuttle-approvals-'));
  dir = path.join(root, 'worker');
  folder = path.join(root, 'a');
  widen = { kind: 'setFolder', path: path.join(root, 'new'), mode: 'read-write', deletes: false };
  fs.mkdirSync(dir);
  saveAllowedFolders(dir, [{ path: folder, mode: 'read', deletes: false }]);
  savePairing(dir, { hubUrl: HUB, workerId: 'w1', name: 'PC' });
});
afterEach(() => {
  vi.useRealTimers();
  removeDir(root);
});

const port = (extra: Partial<Parameters<typeof createSettingsPort>[0]> = {}): SettingsPort => createSettingsPort({ dataDir: dir, log: new WorkerLog(dir), ...extra });
let widen: { kind: 'setFolder'; path: string; mode: 'read-write'; deletes: false };

/** Registers a passkey through the worker's own steps and confirms it on the machine. */
function registerPasskey(p: SettingsPort, label: string, soft = new SoftPasskey({ origin: HUB })): SoftPasskey {
  const begin = p.approval({ op: 'registerBegin', label });
  if (begin.op !== 'registerBegin') throw new Error('no registration');
  const done = p.approval({ op: 'registerFinish', id: begin.registration.id, credential: soft.create(begin.registration.challenge) });
  if (done.op !== 'outcome' || !done.outcome.pending) throw new Error('not waiting');
  expect(p.confirmLocal(done.outcome.pending.code).outcome).toBe('applied');
  return soft;
}

describe('a widening waits for approval', () => {
  it('is written down, listed, kept across a restart, and confirmed on the machine by its code', () => {
    const p = port();
    const out = p.apply(widen);
    expect(out.outcome).toBe('needs_approval');
    expect(out.pending).toMatchObject({ kind: 'change', rpId: 'holocron.example.ts.net', origin: HUB, credentials: [] });
    expect(out.pending!.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    // Another process (the command line) sees it, and a wrong code does nothing.
    const other = port();
    expect(other.pending()).toHaveLength(1);
    expect(other.confirmLocal('NOPE-NOPE').outcome).toBe('refused');
    expect(other.view().allowedFolders).toHaveLength(1);
    expect(other.confirmLocal(out.pending!.code.toLowerCase()).outcome).toBe('applied');
    expect(other.view().allowedFolders.map((f) => f.path)).toContain(widen.path);
    expect(other.pending()).toEqual([]);
  });

  it('asking again replaces the waiting request instead of piling up', () => {
    const p = port();
    const first = p.apply(widen).pending!;
    const second = p.apply(widen).pending!;
    expect(second.id).not.toBe(first.id);
    expect(second.challenge).not.toBe(first.challenge);
    expect(p.pending()).toHaveLength(1);
  });

  it('expires after five minutes', () => {
    vi.useFakeTimers();
    const p = port();
    p.apply(widen);
    vi.advanceTimersByTime(4 * 60_000);
    expect(p.pending()).toHaveLength(1);
    vi.advanceTimersByTime(61_000);
    expect(p.pending()).toEqual([]);
  });

  it('is dropped by a denial and changes nothing', () => {
    const p = port();
    const out = p.apply(widen).pending!;
    expect(p.denyLocal(out.id).outcome).toBe('unchanged');
    expect(p.pending()).toEqual([]);
    expect(p.view().allowedFolders).toHaveLength(1);
  });

  it('is refused when the folder list comes from the environment, and when the machine is not paired', () => {
    expect(port({ foldersFromEnv: folder }).apply(widen).outcome).toBe('refused');
    const unpaired = path.join(root, 'unpaired');
    fs.mkdirSync(unpaired);
    expect(createSettingsPort({ dataDir: unpaired, log: new WorkerLog(unpaired) }).apply(widen).outcome).toBe('refused');
  });
});

describe('passkeys', () => {
  it('approve with a good signature once; the applied change is the one the worker wrote down', () => {
    const p = port();
    const soft = registerPasskey(p, 'Office PC');
    const pending = p.apply(widen).pending!;
    expect(pending.credentials.map((c) => c.label)).toEqual(['Office PC']);
    const notices: string[] = [];
    p.onWidened = (t) => notices.push(t);
    const out = p.approval({ op: 'submit', id: pending.id, assertion: soft.get(pending.challenge) });
    expect(out).toMatchObject({ op: 'outcome', outcome: { outcome: 'applied' } });
    expect(p.view().allowedFolders.map((f) => f.path)).toContain(widen.path);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('Office PC');
    const again = p.approval({ op: 'submit', id: pending.id, assertion: soft.get(pending.challenge) });
    expect(again).toMatchObject({ outcome: { outcome: 'refused' } });
    const log = fs.readFileSync(path.join(dir, 'worker.log'), 'utf8');
    expect(log).toMatch(/approved by the passkey "Office PC"/);
    expect(log).not.toMatch(/publicKey|signature/i);
  });

  it('a request is dropped after five bad signatures', () => {
    const p = port();
    const soft = registerPasskey(p, 'Phone');
    const pending = p.apply(widen).pending!;
    for (let i = 0; i < 5; i++) {
      expect(p.approval({ op: 'submit', id: pending.id, assertion: soft.get(newChallenge()) })).toMatchObject({ outcome: { outcome: 'refused' } });
    }
    expect(p.pending()).toEqual([]);
  });

  it('a new passkey needs an existing one (or the machine) to be accepted, and a damaged one is refused', () => {
    const p = port();
    const first = registerPasskey(p, 'Phone');
    const begin = p.approval({ op: 'registerBegin', label: 'Laptop' });
    if (begin.op !== 'registerBegin') throw new Error('no registration');
    expect(begin.registration.excludeCredentials).toEqual([first.id]);
    const second = new SoftPasskey({ origin: HUB, alg: -257 });
    const done = p.approval({ op: 'registerFinish', id: begin.registration.id, credential: second.create(begin.registration.challenge) });
    if (done.op !== 'outcome') throw new Error('unexpected');
    expect(p.view().approvers).toHaveLength(1);
    const pending = done.outcome.pending!;
    expect(pending.credentials.map((c) => c.id)).toEqual([first.id]);
    // The new passkey cannot approve itself; the existing one can.
    expect(p.approval({ op: 'submit', id: pending.id, assertion: second.get(pending.challenge) })).toMatchObject({ outcome: { outcome: 'refused' } });
    expect(p.approval({ op: 'submit', id: pending.id, assertion: first.get(pending.challenge) })).toMatchObject({ outcome: { outcome: 'applied' } });
    expect(p.view().approvers.map((a) => a.label)).toEqual(['Phone', 'Laptop']);

    // A passkey made for another address is refused, and the challenge is spent.
    const b2 = p.approval({ op: 'registerBegin', label: 'Evil' });
    if (b2.op !== 'registerBegin') throw new Error('no registration');
    const evil = new SoftPasskey({ origin: 'https://evil.example' });
    const refused = p.approval({ op: 'registerFinish', id: b2.registration.id, credential: evil.create(b2.registration.challenge) });
    expect(refused).toMatchObject({ outcome: { outcome: 'refused' } });
    expect(p.approval({ op: 'registerFinish', id: b2.registration.id, credential: new SoftPasskey({ origin: HUB }).create(b2.registration.challenge) })).toMatchObject({ outcome: { outcome: 'refused' } });
  });

  it('the hub can forget a passkey but never the last one', () => {
    const p = port();
    const a = registerPasskey(p, 'A');
    expect(p.apply({ kind: 'removeApprover', id: a.id }).outcome).toBe('refused');
    const b = registerPasskey(p, 'B');
    void b;
    // Registering B needed A or the machine; here the machine confirmed it.
    expect(p.apply({ kind: 'removeApprover', id: a.id }).outcome).toBe('applied');
    expect(p.view().approvers.map((x) => x.label)).toEqual(['B']);
  });
});

describe('the live folder check', () => {
  it('keeps what the worker started with, and follows a change made on the machine itself later', async () => {
    const { AllowedFolders } = await import('./allowedFolders');
    const started = [{ path: path.join(root, 'from-env'), mode: 'read-write' as const, deletes: true }];
    const guard = new AllowedFolders(started);
    const p = port({ allowedFolders: guard });
    // The first look must not replace the starting list with whatever the file says (here: a different folder).
    p.view();
    expect(guard.list()).toEqual([started[0].path]);
    // A person at the machine confirms a request from another process: the live check follows.
    const pending = p.apply(widen).pending!;
    port().confirmLocal(pending.code);
    p.view();
    expect(guard.list()).toContain(widen.path);
  });
});
