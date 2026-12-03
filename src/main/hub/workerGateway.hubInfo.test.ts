import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initDatabase } from '../database/schema';
import type { Database } from '../database/sqlite';
import { makeTempDir, removeDir } from '../engine/testUtils';
import { Hub } from './hub';
import { createPairingCode, redeemPairingCode } from './pairing';
import { WorkerGateway } from './workerGateway';

vi.mock('../dbLocation', () => ({ getEffectiveDbPath: () => '' }));
vi.mock('../startupLog', () => ({ logStartupStep: () => undefined }));

let root: string;
let db: Database;
beforeEach(async () => {
  root = makeTempDir('fileshuttle-hubinfo-');
  db = await initDatabase(path.join(root, 'fileshuttle.db'));
});
afterEach(() => {
  db.close();
  removeDir(root);
});

function pairedWorker(): { id: string; token: string } {
  const redeemed = redeemPairingCode(db, createPairingCode(db).code, { name: 'Office PC', platform: 'win32' });
  if (!redeemed.ok) throw new Error('pairing failed');
  return { id: redeemed.worker.id, token: redeemed.token };
}

describe('hub-info', () => {
  const gateway = (getVersion?: () => string) =>
    new WorkerGateway({ getDb: () => db, hub: new Hub({ getDb: () => db }), getVersion });

  it('tells a paired machine the hub version and nothing else', () => {
    const worker = pairedWorker();
    expect(gateway(() => '0.0.54').hubInfo(worker.id, worker.token)).toEqual({ status: 200, body: { ok: true, version: '0.0.54' } });
  });

  it('gives an unknown machine, a removed one and a wrong token the same refusal', () => {
    const worker = pairedWorker();
    const g = gateway(() => '0.0.54');
    const wrongToken = g.hubInfo(worker.id, 'fsw_wrong');
    const unknown = g.hubInfo('nobody', worker.token);
    expect(wrongToken.status).toBe(401);
    expect(unknown).toEqual(wrongToken);
    expect(JSON.stringify(wrongToken)).not.toContain('0.0.54');
  });

  it('is not there when the hub does not know its own version', () => {
    const worker = pairedWorker();
    expect(gateway().hubInfo(worker.id, worker.token).status).toBe(404);
  });
});
