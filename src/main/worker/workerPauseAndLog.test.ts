import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir, removeDir } from '../engine/testUtils';
import type { JobRecord } from '../../shared/types';
import type { WorkerToHub } from '../../shared/workerProtocol';
import { RunExecutor } from './runExecutor';
import { LOG_FILE, WorkerLog } from './workerLog';
import { createPauseReader, loadWorkerConfig, readPause, saveAllowedFolders, setPause } from './workerConfig';
import { NOT_PAUSED, WorkerPausedError } from './workerState';

let root: string;
let dir: string;
beforeEach(() => {
  root = fs.realpathSync(makeTempDir('fileshuttle-pause-'));
  dir = path.join(root, 'worker');
  fs.mkdirSync(dir);
});
afterEach(() => removeDir(root));

const cfg = () => loadWorkerConfig({ FILESHUTTLE_WORKER_DATA_DIR: dir });
const logLines = () => (fs.existsSync(path.join(dir, LOG_FILE)) ? fs.readFileSync(path.join(dir, LOG_FILE), 'utf8').split('\n').filter(Boolean) : []);

describe('the pause switch', () => {
  it('is off when the file says nothing, and survives a damaged value as paused', () => {
    expect(cfg().pause).toEqual(NOT_PAUSED);
    fs.writeFileSync(path.join(dir, 'worker.json'), JSON.stringify({ paused: true }));
    expect(cfg().pause).toMatchObject({ paused: true, by: 'machine' });
    fs.writeFileSync(path.join(dir, 'worker.json'), JSON.stringify({ paused: { by: 'someone-else' } }));
    expect(cfg().pause).toMatchObject({ paused: true, by: 'machine' });
  });

  it('goes on and off, counts as a settings change only when it really changed, and says so in the log', () => {
    const on = setPause(dir, true, 'machine');
    expect(on).toMatchObject({ changed: true, settingsVersion: 1, pause: { paused: true, by: 'machine' } });
    expect(cfg().settingsVersion).toBe(1);
    expect(setPause(dir, true, 'machine')).toMatchObject({ changed: false, settingsVersion: 1 });
    expect(setPause(dir, false, 'machine')).toMatchObject({ changed: true, settingsVersion: 2, pause: NOT_PAUSED });
    expect(setPause(dir, false, 'machine')).toMatchObject({ changed: false, settingsVersion: 2 });
    expect(logLines().map((l) => l.replace(/^\S+\s+/, ''))).toEqual(['settings paused by the machine', 'settings resumed by the machine']);
  });

  it('a pause set on the machine cannot be lifted by the hub, but the hub may pause and lift its own', () => {
    setPause(dir, true, 'machine');
    const refused = setPause(dir, false, 'hub');
    expect(refused.changed).toBe(false);
    expect(refused.refused).toMatch(/only be lifted there/);
    expect(readPause(dir)).toMatchObject({ paused: true, by: 'machine' });
    expect(logLines().some((l) => l.includes('refused') && l.includes('resume asked by the hub'))).toBe(true);
    setPause(dir, false, 'machine');
    expect(setPause(dir, true, 'hub')).toMatchObject({ changed: true, pause: { by: 'hub' } });
    expect(setPause(dir, false, 'hub')).toMatchObject({ changed: true, pause: NOT_PAUSED });
  });

  it('pausing keeps the folders and their version, and a later folder change keeps the pause', () => {
    saveAllowedFolders(dir, [{ path: path.join(root, 'a'), mode: 'read-write', deletes: false }]);
    setPause(dir, true, 'machine');
    saveAllowedFolders(dir, [path.join(root, 'a'), path.join(root, 'b')]);
    const c = cfg();
    expect(c.pause.paused).toBe(true);
    expect(c.allowedFolders).toHaveLength(2);
    expect(c.settingsVersion).toBe(3);
  });

  it('the reader notices a change made by someone else, and reads a missing file as not paused', () => {
    const read = createPauseReader(dir);
    expect(read().paused).toBe(false);
    setPause(dir, true, 'machine');
    expect(read().paused).toBe(true);
    setPause(dir, false, 'machine');
    expect(read().paused).toBe(false);
    fs.writeFileSync(path.join(dir, 'worker.json'), '{ not json');
    expect(read()).toMatchObject({ paused: true }); // a damaged file stops the worker
  });
});

function job(id: number, steps = 2): JobRecord {
  return {
    id,
    workerId: 'w',
    name: 'Job',
    enabled: true,
    scheduleType: 'manual',
    scheduleIntervalMinutes: null,
    scheduleDailyTimes: [],
    createdAt: '',
    updatedAt: '',
    catchUp: false,
    lastRunAt: null,
    steps: Array.from({ length: steps }, (_, i) => ({
      id: i + 1,
      workerId: 'w',
      name: `step ${i + 1}`,
      sourcePath: path.join(root, 'src'),
      destPath: path.join(root, 'dst'),
      recursive: false,
      actionType: 'copy',
      conflictPolicy: 'skip',
      enabled: true,
      scheduleType: 'manual',
      scheduleIntervalMinutes: null,
      scheduleDailyTime: null,
      createdAt: '',
      updatedAt: '',
      filters: [],
      nextMappingId: null,
      keepNewest: null,
      keepNewestPerExtension: false,
    })),
  } as unknown as JobRecord;
}

describe('a paused worker runs nothing', () => {
  const makeExecutor = (paused: () => boolean, emitted: WorkerToHub[] = []) => {
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dst'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'a.txt'), 'x');
    const jobs = new Map([[1, job(1)]]);
    return new RunExecutor({
      workerId: 'w',
      getJob: (id) => jobs.get(id) ?? null,
      readRunSettings: () => ({ overwriteBackup: false, unzipLimits: { maxEntries: 10, maxTotalBytes: 1e6 } }),
      emit: (m) => emitted.push(m),
      pause: () => (paused() ? { paused: true, by: 'machine', since: 't' } : NOT_PAUSED),
    });
  };

  it('refuses a run and an undo while paused, and runs again when resumed', async () => {
    let paused = true;
    const emitted: WorkerToHub[] = [];
    const ex = makeExecutor(() => paused, emitted);
    await expect(ex.runJob(1, 'manual')).rejects.toBeInstanceOf(WorkerPausedError);
    await expect(ex.runJob(1, 'scheduled')).rejects.toThrow(/paused/);
    await expect(
      ex.undo({ type: 'undo', requestId: 'r', originalRunUid: 'u', mappingId: 1, mappingNameSnapshot: 'm', jobId: 1, jobNameSnapshot: 'j', startedAt: '', finishedAt: '', originalWasUndo: false, fileOutcomes: [] })
    ).rejects.toBeInstanceOf(WorkerPausedError);
    expect(emitted).toEqual([]); // nothing was started, so nothing was reported or queued
    expect(fs.existsSync(path.join(root, 'dst', 'a.txt'))).toBe(false);
    paused = false;
    const result = await ex.runJob(1, 'manual');
    expect(result.filesCopied).toBe(1);
    expect(fs.existsSync(path.join(root, 'dst', 'a.txt'))).toBe(true);
  });

  it('pausing in the middle of a job stops it before its next step', async () => {
    let paused = false;
    const emitted: WorkerToHub[] = [];
    const ex = makeExecutor(() => paused, emitted);
    // Pause as soon as the first step reports it finished.
    const original = emitted.push.bind(emitted);
    emitted.push = (...items: WorkerToHub[]) => {
      for (const m of items) if (m.type === 'runFinished') paused = true;
      return original(...items);
    };
    await ex.runJob(1, 'manual');
    const finished = emitted.filter((m) => m.type === 'runFinished');
    expect(finished).toHaveLength(1);
  });
});

describe('the worker log', () => {
  it('writes one clean line per event with the time, kind and text', () => {
    const log = new WorkerLog(dir, () => new Date('2026-11-29T06:00:00.000Z'));
    log.write('command', 'run job 3 now\r\nsecond line\tand a tab');
    expect(logLines()).toEqual(['2026-11-29T06:00:00.000Z command  run job 3 now second line and a tab']);
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, LOG_FILE)).mode & 0o777).toBe(0o600);
  });

  it('cuts a very long line', () => {
    new WorkerLog(dir).write('refused', 'x'.repeat(5000));
    expect(logLines()[0].length).toBeLessThan(700);
    expect(logLines()[0].endsWith('…')).toBe(true);
  });

  it('rotates by size, keeping the newest files, and recent() reads across the rotation', () => {
    const log = new WorkerLog(dir);
    const big = 'y'.repeat(500);
    for (let i = 0; i < 6000; i++) log.write('run', `${i} ${big}`);
    const files = fs.readdirSync(dir).filter((f) => f.startsWith(LOG_FILE)).sort();
    expect(files).toEqual([LOG_FILE, `${LOG_FILE}.1`, `${LOG_FILE}.2`, `${LOG_FILE}.3`]);
    for (const f of files) expect(fs.statSync(path.join(dir, f)).size).toBeLessThanOrEqual(1024 * 1024);
    const recent = log.recent(3);
    expect(recent).toHaveLength(3);
    expect(recent[2]).toContain('5999 ');
  });

  it('never throws when the folder cannot be written', () => {
    const blocker = path.join(root, 'file-not-folder');
    fs.writeFileSync(blocker, 'x');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => new WorkerLog(path.join(blocker, 'sub')).write('start', 'x')).not.toThrow();
    spy.mockRestore();
  });

  it('records a change of allowed folders with the rights it gave', () => {
    saveAllowedFolders(dir, [{ path: path.join(root, 'in'), mode: 'read', deletes: false }, { path: path.join(root, 'out'), mode: 'read-write', deletes: true }]);
    const line = logLines()[0];
    expect(line).toContain('allowed folders changed (version 1)');
    expect(line).toContain('[read]');
    expect(line).toContain('[read-write, deletes]');
  });
});
