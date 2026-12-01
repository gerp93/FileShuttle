import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../database/sqlite';
import { initDatabase } from '../database/schema';
import { makeTempDir, removeDir } from '../engine/testUtils';
import { DESKTOP_CHANNELS, HTTP_CHANNELS } from './channels';
import { createHandlers } from './handlers';
import { createPairingCode, redeemPairingCode } from '../hub/pairing';
import { getLocalWorkerId, saveWorkerSettings } from '../database/workers';
import { mappingInput } from '../database/testUtils';
import type { JobRecord, MappingRecord } from '../../shared/types';

vi.mock('../dbLocation', () => ({ getEffectiveDbPath: () => '' }));
vi.mock('../startupLog', () => ({ logStartupStep: () => undefined }));

// Every channel main.ts registered before the handler table existed.
const LEGACY_CHANNELS = [
  'mappings:list', 'mappings:get',
  'mappings:preview', 'mappings:previewInput', 'mappings:getStats',
  'jobs:list', 'jobs:get', 'jobs:create', 'jobs:update', 'jobs:delete', 'jobs:setEnabled', 'jobs:getStats',
  'jobs:preview', 'jobs:cancel', 'jobs:getActive', 'jobs:run', 'jobs:runAll',
  'history:list', 'history:getDetail', 'history:undo', 'history:purgeAll',
  'settings:getTheme', 'settings:setTheme', 'settings:getStartup', 'settings:setStartup',
  'settings:getOverwriteBackup', 'settings:setOverwriteBackup', 'settings:getUnzipLimits', 'settings:setUnzipLimits',
  'settings:getLogRetention', 'settings:setLogRetention',
  'dialogs:pickFolder', 'dialogs:checkFolder', 'shell:openPath',
  'dbLocation:get', 'dbLocation:browseExisting', 'dbLocation:browseNew', 'dbLocation:set', 'dbLocation:resetToDefault',
  'app:getVersion', 'updates:check',
];

const NEW_CHANNELS = [
  'dialogs:listFolder', 'remote:getSettings', 'remote:setSettings', 'remote:setPassword',
  'hubLink:getState', 'hubLink:connect', 'hubLink:disconnect', 'hubLink:setAllowedFolders', 'hubLink:suggestFolders',
  'hubLink:sendDefinitions', 'hubLink:openHub',
  'jobs:clone', 'jobs:addMapping', 'jobs:updateMapping', 'jobs:removeMapping', 'jobs:reorderMappings',
  'workers:list', 'workers:createPairCode', 'workers:changeSettings', 'workers:listApprovals', 'workers:recentChanges', 'workers:beginPasskey', 'workers:answerApproval', 'workers:remove',
];

function makeHandlers(db: Database | null = null) {
  const reloadJobs = vi.fn();
  const handlers = createHandlers({ getDb: () => db!, reloadJobs, getVersion: () => '9.9.9' });
  return { handlers, reloadJobs };
}

describe('handler table', () => {
  it('covers every channel the renderer used before, plus the new ones, and nothing else', () => {
    const { handlers } = makeHandlers();
    const all = new Set([...Object.keys(handlers), ...DESKTOP_CHANNELS]);
    for (const channel of LEGACY_CHANNELS) expect(all.has(channel), channel).toBe(true);
    expect([...all].sort()).toEqual([...LEGACY_CHANNELS, ...NEW_CHANNELS].sort());
  });

  it('keeps shared and desktop-only channels apart', () => {
    const { handlers } = makeHandlers();
    for (const channel of DESKTOP_CHANNELS) expect(channel in handlers, channel).toBe(false);
    expect([...HTTP_CHANNELS].sort()).toEqual(Object.keys(handlers).sort());
  });

  it('never exposes desktop-only things over HTTP', () => {
    for (const channel of HTTP_CHANNELS) {
      expect(channel).not.toMatch(/^(shell|dbLocation|remote|updates):/);
    }
    expect(HTTP_CHANNELS).not.toContain('dialogs:pickFolder');
    expect(HTTP_CHANNELS).not.toContain('settings:setStartup');
    expect(HTTP_CHANNELS).not.toContain('settings:getStartup');
  });

  it('matches the channels the preload script invokes', () => {
    const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.ts'), 'utf8');
    const used = [...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((m) => m[1]);
    const { handlers } = makeHandlers();
    const known = new Set([...Object.keys(handlers), ...DESKTOP_CHANNELS]);
    expect(used.length).toBeGreaterThan(40);
    for (const channel of used) expect(known.has(channel), channel).toBe(true);
  });
});

describe('handlers over a real database', () => {
  let root: string;
  let db: Database;
  beforeEach(async () => {
    root = makeTempDir('fileshuttle-handlers-');
    db = await initDatabase(path.join(root, 'fileshuttle.db'));
  });
  afterEach(() => {
    db.close();
    removeDir(root);
  });

  it('reads, saves and reloads schedules like the old IPC handlers did', async () => {
    const { handlers, reloadJobs } = makeHandlers(db);
    expect(await handlers['mappings:list']()).toEqual([]);
    expect(await handlers['app:getVersion']()).toBe('9.9.9');
    expect(await handlers['settings:getTheme']()).toBe('blue_oval');

    await handlers['settings:setTheme']('hacker');
    expect(await handlers['settings:getTheme']()).toBe('hacker');

    expect(() => handlers['jobs:create']({})).toThrow();
    expect(reloadJobs).not.toHaveBeenCalled();
  });
});

describe('job-scoped mapping channels', () => {
  let root: string;
  let db: Database;
  let remote: string;
  beforeEach(async () => {
    root = makeTempDir('fileshuttle-handlers-jobs-');
    db = await initDatabase(path.join(root, 'fileshuttle.db'));
    const paired = redeemPairingCode(db, createPairingCode(db).code, { name: 'NAS', platform: 'linux' });
    if (!paired.ok) throw new Error('pairing failed in the test setup');
    remote = paired.worker.id;
    saveWorkerSettings(
      db,
      remote,
      {
        version: 1,
        name: 'NAS',
        pause: { paused: false, by: null, since: null },
        allowedFolders: [
          { path: '/data', mode: 'read-write', deletes: true },
          { path: '/data/archive', mode: 'read', deletes: false },
        ],
        approvers: [],
      },
      new Date().toISOString()
    );
  });
  afterEach(() => {
    db.close();
    removeDir(root);
  });

  const job = (mappings: unknown[], extra: Record<string, unknown> = {}) => ({
    name: 'j', enabled: true, scheduleType: 'manual', scheduleIntervalMinutes: null, scheduleDailyTimes: [], mappings, ...extra,
  });

  it('creates a job with its mappings, adds, changes, reorders, removes and clones, reloading after each', async () => {
    const { handlers, reloadJobs } = makeHandlers(db);
    const id = handlers['jobs:create'](job([mappingInput('one', '/data/in', '/data/out')], { workerId: remote })) as number;
    const second = handlers['jobs:addMapping'](id, mappingInput('two', '/data/a', '/data/b')) as number;
    const first = handlers['jobs:addMapping'](id, mappingInput('zero', '/data/c', '/data/d'), 0) as number;
    expect((handlers['jobs:get'](id) as JobRecord).steps.map((s) => s.name)).toEqual(['zero', 'one', 'two']);

    handlers['jobs:updateMapping'](second, mappingInput('two!', '/data/a', '/data/b2'));
    expect((handlers['mappings:get'](second) as MappingRecord).destPath).toBe('/data/b2');

    const steps = (handlers['jobs:get'](id) as JobRecord).steps.map((s) => s.id);
    handlers['jobs:reorderMappings'](id, [...steps].reverse());
    expect((handlers['jobs:get'](id) as JobRecord).steps.map((s) => s.name)).toEqual(['two!', 'one', 'zero']);
    expect(() => handlers['jobs:reorderMappings'](id, [steps[0]])).toThrow(/exactly once/);

    handlers['jobs:removeMapping'](first);
    expect((handlers['jobs:get'](id) as JobRecord).steps).toHaveLength(2);

    const copy = handlers['jobs:clone'](id) as number;
    const cloned = handlers['jobs:get'](copy) as JobRecord;
    expect(cloned).toMatchObject({ name: 'Copy of j', enabled: false, workerId: remote });
    expect(cloned.steps.map((s) => s.name)).toEqual(['two!', 'one']);
    expect(cloned.steps[0].id).not.toBe((handlers['jobs:get'](id) as JobRecord).steps[0].id);

    // Every mapping belongs to one job; deleting the job deletes its mappings.
    handlers['jobs:delete'](copy);
    expect((handlers['mappings:list']() as MappingRecord[]).every((m) => m.jobId === id)).toBe(true);
    expect(reloadJobs).toHaveBeenCalledTimes(8);

    // The last mapping is never removed on its own.
    const only = handlers['jobs:create'](job([mappingInput('solo', '/data/x', '/data/y')], { workerId: remote })) as number;
    expect(() => handlers['jobs:removeMapping']((handlers['jobs:get'](only) as JobRecord).steps[0].id)).toThrow(/Delete the job/);
  });

  it('refuses a folder the machine does not allow, with a sentence, wherever a mapping is saved', () => {
    const { handlers, reloadJobs } = makeHandlers(db);
    const outside = mappingInput('bad', '/etc', '/data/out');
    expect(() => handlers['jobs:create'](job([outside], { workerId: remote }))).toThrow(/outside the folders "NAS" allows/);
    const id = handlers['jobs:create'](job([mappingInput('ok', '/data/in', '/data/out')], { workerId: remote })) as number;
    const mappingId = (handlers['jobs:get'](id) as JobRecord).steps[0].id;
    expect(() => handlers['jobs:addMapping'](id, outside)).toThrow(/outside the folders/);
    // Moving files out of a read-only folder counts as deleting there.
    expect(() => handlers['jobs:updateMapping'](mappingId, mappingInput('ok', '/data/archive/x', '/data/out'))).toThrow(
      /reading only/
    );
    expect(() =>
      handlers['jobs:update'](id, job([{ ...mappingInput('ok', '/data/in', '/data/out'), id: mappingId }, outside]))
    ).toThrow(/Mapping 2 \(bad\): .*outside/);
    // A copy is fine to read from a read-only folder.
    handlers['jobs:addMapping'](id, mappingInput('copy', '/data/archive', '/data/out', { actionType: 'copy' }));
    expect(reloadJobs).toHaveBeenCalledTimes(2);
  });

  it('moves a job and its mappings to another machine only when that machine allows their folders', () => {
    const { handlers } = makeHandlers(db);
    const id = handlers['jobs:create'](job([mappingInput('m', '/home/me/in', '/home/me/out')])) as number;
    const local = (handlers['jobs:get'](id) as JobRecord).workerId;
    expect(local).not.toBe(remote);
    expect(() => handlers['jobs:update'](id, job(undefined as never, { workerId: remote, mappings: undefined }))).toThrow(
      /outside the folders/
    );
    const steps = (handlers['jobs:get'](id) as JobRecord).steps;
    const moved = handlers['jobs:update'](
      id,
      job([{ ...mappingInput('m', '/data/in', '/data/out'), id: steps[0].id }], { workerId: remote })
    ) as JobRecord;
    expect(moved.workerId).toBe(remote);
    expect(moved.steps.map((s) => [s.id, s.workerId])).toEqual([[steps[0].id, remote]]);
  });

  it('never moves a mapping to another job’s machine on its own', () => {
    const { handlers } = makeHandlers(db);
    const id = handlers['jobs:create'](job([mappingInput('m', '/data/in', '/data/out')], { workerId: remote })) as number;
    const local = getLocalWorkerId(db);
    expect(() => handlers['jobs:addMapping'](id, mappingInput('n', '/data/a', '/data/b', { workerId: local }))).toThrow(
      /job's machine/
    );
  });
});
