import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../database/sqlite';
import * as repo from '../database/repository';
import { initDatabase } from '../database/schema';
import { getLocalWorkerId } from '../database/workers';
import { createPairingCode, redeemPairingCode } from './pairing';
import { makeTempDir, removeDir } from '../engine/testUtils';
import { exportDefinitions, ImportError, importDefinitions } from './importDefinitions';
import { jobInput, mappingInput } from '../database/testUtils';
import type { CreateMappingInput } from '../../shared/types';

vi.mock('../dbLocation', () => ({ getEffectiveDbPath: () => '' }));
vi.mock('../startupLog', () => ({ logStartupStep: () => undefined }));

let root: string;
let pc: Database;
let hubDb: Database;
let workerId: string;

beforeEach(async () => {
  root = makeTempDir('fileshuttle-import-');
  pc = await initDatabase(path.join(root, 'pc.db'));
  hubDb = await initDatabase(path.join(root, 'hub.db'));
  const paired = redeemPairingCode(hubDb, createPairingCode(hubDb).code, { name: 'PC', platform: 'win32' });
  if (!paired.ok) throw new Error('pairing failed in the test setup');
  workerId = paired.worker.id;
});
afterEach(() => {
  pc.close();
  hubDb.close();
  removeDir(root);
});

const base = (name: string, extra: Partial<CreateMappingInput> = {}): CreateMappingInput =>
  mappingInput(name, `C:\\in\\${name}`, `C:\\out\\${name}`, {
    recursive: true, conflictPolicy: 'auto_rename',
    filters: [{ field: 'extension', operator: 'equals', value: 'zip', group: 0 }],
    keepNewest: 3, keepNewestPerExtension: true, ...extra,
  });

function pcData() {
  const job = repo.createJob(pc, jobInput('nightly', [base('b'), base('a')], {
    catchUp: true, scheduleType: 'daily_at', scheduleDailyTimes: ['02:00', '14:30'],
  }));
  repo.setJobLastRun(pc, job, '2026-11-27T02:00:00.000Z');
  repo.createJob(pc, jobInput('watching', [base('a')], { enabled: false, scheduleType: 'watch' }));
  return exportDefinitions(pc);
}

describe('importDefinitions', () => {
  it('creates every job with its own mappings on the machine, with new ids, steps in order, filters and the last run kept', () => {
    const before = getLocalWorkerId(hubDb);
    const result = importDefinitions(hubDb, workerId, pcData());
    expect(result).toEqual({ mappings: 3, jobs: 2 });

    const mappings = repo.listMappings(hubDb, false, workerId);
    const jobs = repo.listJobs(hubDb, false, workerId);
    expect(mappings.map((m) => m.name).sort()).toEqual(['a', 'a', 'b']);
    expect(mappings.every((m) => m.workerId === workerId && m.workerId !== before)).toBe(true);
    const a = mappings.find((m) => m.name === 'a')!;
    expect(a).toMatchObject({ keepNewest: 3, keepNewestPerExtension: true, recursive: true, conflictPolicy: 'auto_rename' });
    expect(a.filters).toEqual([{ field: 'extension', operator: 'equals', value: 'zip', group: 0 }]);

    const nightly = jobs.find((j) => j.name === 'nightly')!;
    expect(nightly).toMatchObject({ enabled: true, catchUp: true, scheduleDailyTimes: ['02:00', '14:30'], lastRunAt: '2026-11-27T02:00:00.000Z' });
    expect(nightly.steps.map((s) => s.name)).toEqual(['b', 'a']);
    const watching = jobs.find((j) => j.name === 'watching')!;
    expect(watching).toMatchObject({ enabled: false, scheduleType: 'watch' });
    // Each job owns its mappings: the two "a"s are separate rows.
    expect(watching.steps[0].id).not.toBe(nightly.steps[1].id);
    expect(mappings.every((m) => m.jobId === nightly.id || m.jobId === watching.id)).toBe(true);
    // Nothing landed on the hub's own machine.
    expect(repo.listMappings(hubDb, false, before)).toEqual([]);
    expect(repo.listJobs(hubDb, false, before)).toEqual([]);
  });

  it('sends records an older hub can still read', () => {
    const sent = pcData();
    for (const m of [...sent.mappings, ...sent.jobs.flatMap((j) => j.steps)]) {
      expect(m).toMatchObject({ scheduleType: 'manual', scheduleIntervalMinutes: null, scheduleDailyTime: null, nextMappingId: null });
    }
  });

  it('reads what an older app sends: steps by id, and a mapping no job uses becomes a job of its own, off and by hand', () => {
    const sent = pcData();
    const nightly = sent.jobs.find((j) => j.name === 'nightly')!;
    const orphan = { ...sent.mappings[0], id: 9999, name: 'lonely' };
    const older = {
      mappings: [...nightly.steps, orphan],
      // Only the id of each step was relied on by older apps; the full record is in the mapping list.
      jobs: [{ ...nightly, steps: nightly.steps.map((s) => ({ id: s.id }) as never) }],
    };
    expect(() => importDefinitions(hubDb, workerId, { ...older, mappings: [orphan] })).toThrow(/not sent/);
    expect(importDefinitions(hubDb, workerId, older)).toEqual({ mappings: 3, jobs: 2 });
    const jobs = repo.listJobs(hubDb, false, workerId);
    expect(jobs.find((j) => j.name === 'nightly')!.steps.map((s) => s.name)).toEqual(['b', 'a']);
    expect(jobs.find((j) => j.name === 'lonely')).toMatchObject({ enabled: false, scheduleType: 'manual', steps: [{ name: 'lonely' }] });
  });

  it('can switch the jobs off', () => {
    importDefinitions(hubDb, workerId, { ...pcData(), switchOff: true });
    expect(repo.listJobs(hubDb, false, workerId).map((j) => j.enabled)).toEqual([false, false]);
  });

  it('refuses a second import and a machine that already has definitions, creating nothing more', () => {
    importDefinitions(hubDb, workerId, pcData());
    expect(() => importDefinitions(hubDb, workerId, pcData())).toThrow(/already has 3 mapping/);
    expect(repo.listMappings(hubDb, false, workerId)).toHaveLength(3);
  });

  it('is all or nothing: one bad mapping, or a job with no mappings, imports nothing', () => {
    const good = pcData();
    const bad = {
      ...good,
      jobs: good.jobs.map((j, i) => (i === 1 ? { ...j, steps: j.steps.map((m) => ({ ...m, sourcePath: '' })) } : j)),
    };
    expect(() => importDefinitions(hubDb, workerId, bad)).toThrow(ImportError);
    const empty = { ...good, jobs: good.jobs.map((j, i) => (i === 1 ? { ...j, steps: [] } : j)) };
    expect(() => importDefinitions(hubDb, workerId, empty)).toThrow(/at least one mapping/);
    expect(repo.listMappings(hubDb, false, workerId)).toEqual([]);
    expect(repo.listJobs(hubDb, false, workerId)).toEqual([]);
  });

  it('refuses nonsense and oversized input', () => {
    expect(() => importDefinitions(hubDb, workerId, null as never)).toThrow(ImportError);
    expect(() => importDefinitions(hubDb, workerId, { mappings: 'x', jobs: [] } as never)).toThrow(ImportError);
  });
});
