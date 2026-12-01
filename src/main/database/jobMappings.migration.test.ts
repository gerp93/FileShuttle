import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir, removeDir } from '../engine/testUtils';
import { queryAll, queryOne } from './dbHelpers';
import { BEFORE_JOB_MAPPINGS_SUFFIX } from './dbFile';
import { STATEMENTS, initDatabase } from './schema';
import { Database, openDatabase } from './sqlite';
import * as repo from './repository';
import { getScheduleVersion } from './workers';
import { LEGACY_JOB_STEPS } from './testUtils';

vi.mock('../dbLocation', () => ({ getEffectiveDbPath: () => '' }));
vi.mock('../startupLog', () => ({ logStartupStep: () => undefined }));

let dir: string;
let dbPath: string;
let db: Database | null = null;

beforeEach(() => {
  dir = makeTempDir('fileshuttle-job-mappings-');
  dbPath = path.join(dir, 'fileshuttle.db');
});
afterEach(() => {
  db?.close();
  db = null;
  removeDir(dir);
});

const LOCAL = 'aaaaaaaa-0000-4000-8000-000000000001';
const REMOTE = 'bbbbbbbb-0000-4000-8000-000000000002';

/**
 * A database the way the release before job-owned mappings left it: workers, worker_id everywhere, and jobs that
 * list shared mappings through job_steps.
 *
 *   job 10 "first"  (this PC): a, b, c          (steps written out of order on purpose)
 *   job 20 "second" (this PC): c, b             (b and c are shared with job 10)
 *   job 25 "twice"  (this PC): d, d             (one mapping used twice in one job)
 *   job 30 "remote" (remote):  r
 *   mapping 4 "orphan" (remote) is in no job and has run history.
 */
function writeLegacyDatabase(extra: (legacy: Database) => void = () => undefined): void {
  const legacy = openDatabase(dbPath);
  legacy.exec('PRAGMA foreign_keys = OFF');
  for (const statement of STATEMENTS) legacy.exec(statement);
  legacy.exec(LEGACY_JOB_STEPS);
  legacy.exec(`CREATE TABLE workers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, token_hash TEXT, app_version TEXT,
    protocol_version INTEGER, schedule_version INTEGER NOT NULL DEFAULT 0,
    schedule_acked_version INTEGER NOT NULL DEFAULT 0, last_seen_at TEXT, created_at TEXT NOT NULL
  )`);
  legacy.exec('ALTER TABLE mappings ADD COLUMN worker_id TEXT REFERENCES workers(id)');
  legacy.exec('ALTER TABLE jobs ADD COLUMN worker_id TEXT REFERENCES workers(id)');
  legacy.exec('ALTER TABLE run_history ADD COLUMN worker_id TEXT REFERENCES workers(id)');
  legacy.exec('ALTER TABLE run_history ADD COLUMN run_uid TEXT');
  legacy.exec('ALTER TABLE run_history ADD COLUMN job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL');
  legacy.exec('ALTER TABLE run_history ADD COLUMN job_name_snapshot TEXT');
  legacy.exec('CREATE UNIQUE INDEX run_history_run_uid ON run_history (run_uid)');
  legacy.exec(
    `INSERT INTO workers (id, name, kind, schedule_version, created_at) VALUES
     ('${LOCAL}', 'This PC', 'local', 5, '2026-01-01T00:00:00Z'),
     ('${REMOTE}', 'NAS', 'remote', 9, '2026-01-02T00:00:00Z')`
  );
  legacy.exec(
    `INSERT INTO mappings (id, name, source_path, dest_path, recursive, action_type, conflict_policy, keep_newest,
                           keep_newest_per_extension, enabled, worker_id) VALUES
     (1, 'a', '/in/a', '/out/a', 0, 'move', 'skip', NULL, 0, 1, '${LOCAL}'),
     (2, 'b', '/in/b', '/out/b', 1, 'copy', 'auto_rename', NULL, 0, 1, '${LOCAL}'),
     (3, 'c', '/in/c', '', 0, 'delete', 'skip', 3, 1, 0, '${LOCAL}'),
     (4, 'orphan', '/nas/in', '/nas/out', 0, 'move', 'overwrite', NULL, 0, 1, '${REMOTE}'),
     (5, 'r', '/nas/r', '/nas/r-out', 0, 'zip', 'skip', NULL, 0, 1, '${REMOTE}'),
     (6, 'd', '/in/d', '/out/d', 0, 'unzip', 'skip', NULL, 0, 1, '${LOCAL}')`
  );
  legacy.exec(
    `INSERT INTO filter_rules (mapping_id, field, operator, value, sort_order, group_index) VALUES
     (1, 'extension', 'equals', 'pdf', 0, 0),
     (2, 'extension', 'equals', 'zip', 0, 0),
     (2, 'size', 'min', '100', 1, 1),
     (3, 'filename_glob', 'matches', '*.tmp', 0, 0),
     (6, 'extension', 'equals', 'zip', 0, 0)`
  );
  legacy.exec(
    `INSERT INTO jobs (id, name, enabled, schedule_type, schedule_interval_minutes, worker_id) VALUES
     (10, 'first', 1, 'interval', 30, '${LOCAL}'),
     (20, 'second', 1, 'manual', NULL, '${LOCAL}'),
     (25, 'twice', 0, 'manual', NULL, '${LOCAL}'),
     (30, 'remote', 1, 'watch', NULL, '${REMOTE}')`
  );
  legacy.exec(
    `INSERT INTO job_steps (job_id, mapping_id, sort_order) VALUES
     (10, 3, 2), (10, 1, 0), (10, 2, 1),
     (20, 3, 0), (20, 2, 1),
     (25, 6, 0), (25, 6, 1),
     (30, 5, 0)`
  );
  legacy.exec(
    `INSERT INTO run_history (id, mapping_id, mapping_name_snapshot, trigger_type, started_at, finished_at, status,
                              files_moved, job_id, job_name_snapshot, worker_id, run_uid) VALUES
     (1, 2, 'b', 'manual', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z', 'success', 4, 20, 'second', '${LOCAL}', 'u1'),
     (2, 4, 'orphan', 'manual', '2026-01-02T00:00:00Z', '2026-01-02T00:00:01Z', 'success', 1, NULL, NULL, '${REMOTE}', 'u2')`
  );
  legacy.exec(
    "INSERT INTO run_history_files (run_id, source_path, dest_path, outcome) VALUES (1, '/in/b/x.zip', '/out/b/x.zip', 'copied')"
  );
  legacy.exec("INSERT INTO app_settings (key, value) VALUES ('jobs_migrated', '1')");
  extra(legacy);
  legacy.close();
}

const settingsOf = (m: ReturnType<typeof repo.getMapping>) => {
  const { id: _id, jobId: _jobId, sortOrder: _s, createdAt: _c, updatedAt: _u, ...rest } = m as never as Record<string, unknown>;
  return rest;
};
const history = (d: Database) => queryAll(d, 'SELECT * FROM run_history ORDER BY id');
const snapshot = (d: Database) => ({
  mappings: queryAll(d, 'SELECT * FROM mappings ORDER BY id'),
  filters: queryAll(d, 'SELECT * FROM filter_rules ORDER BY id'),
  jobs: queryAll(d, 'SELECT * FROM jobs ORDER BY id'),
  history: history(d),
  versions: queryAll(d, 'SELECT id, schedule_version FROM workers ORDER BY id'),
});
const backups = () => fs.readdirSync(dir).filter((f) => f.includes(BEFORE_JOB_MAPPINGS_SUFFIX));

describe('job-owned mappings migration', () => {
  it('gives a job with three steps those three mappings, in order, with their filters', async () => {
    writeLegacyDatabase();
    db = await initDatabase(dbPath);
    const first = repo.getJob(db, 10)!;
    expect(first.steps.map((s) => [s.id, s.name])).toEqual([[1, 'a'], [2, 'b'], [3, 'c']]);
    expect(first.steps.every((s) => s.jobId === 10)).toBe(true);
    expect(first.steps[0].filters).toEqual([{ field: 'extension', operator: 'equals', value: 'pdf', group: 0 }]);
    expect(first).toMatchObject({ name: 'first', enabled: true, scheduleType: 'interval', scheduleIntervalMinutes: 30 });
    // The per-mapping "skip this step" switch survives.
    expect(first.steps[2].enabled).toBe(false);
    expect(queryOne(db, "SELECT name FROM sqlite_master WHERE name = 'job_steps'")).toBeFalsy();
  });

  it('keeps a shared mapping with the lowest job id and gives the other job a full copy; history stays on the original', async () => {
    writeLegacyDatabase();
    db = await initDatabase(dbPath);
    const second = repo.getJob(db, 20)!;
    expect(second.steps.map((s) => s.name)).toEqual(['c', 'b']);
    const [copyC, copyB] = second.steps;
    expect(copyB.id).toBeGreaterThan(6);
    expect(copyC.id).toBeGreaterThan(6);
    expect(settingsOf(copyB)).toEqual(settingsOf(repo.getMapping(db, 2)));
    expect(settingsOf(copyC)).toEqual(settingsOf(repo.getMapping(db, 3)));
    expect(copyB.filters).toEqual([
      { field: 'extension', operator: 'equals', value: 'zip', group: 0 },
      { field: 'size', operator: 'min', value: '100', group: 1 },
    ]);
    // The original (id 2) is job 10's and keeps its run, even though that run was made through job 20.
    expect(repo.getMapping(db, 2)!.jobId).toBe(10);
    expect(queryOne(db, 'SELECT mapping_id, job_id FROM run_history WHERE id = 1')).toEqual({ mapping_id: 2, job_id: 20 });
    expect(repo.getRunStats(db, 2).runCount).toBe(1);
    expect(repo.getRunStats(db, copyB.id).runCount).toBe(0);
  });

  it('gives a mapping used twice in one job a copy for its second use', async () => {
    writeLegacyDatabase();
    db = await initDatabase(dbPath);
    const twice = repo.getJob(db, 25)!;
    expect(twice.steps.map((s) => s.name)).toEqual(['d', 'd']);
    expect(twice.steps[0].id).toBe(6);
    expect(twice.steps[1].id).not.toBe(6);
    expect(settingsOf(twice.steps[1])).toEqual(settingsOf(twice.steps[0]));
  });

  it('puts an orphan mapping in a new job of its own, on its machine, off and by hand, keeping its history', async () => {
    writeLegacyDatabase();
    db = await initDatabase(dbPath);
    const orphan = repo.getMapping(db, 4)!;
    const job = repo.getJob(db, orphan.jobId)!;
    expect(job).toMatchObject({ name: 'orphan', workerId: REMOTE, enabled: false, scheduleType: 'manual' });
    expect(job.steps.map((s) => s.id)).toEqual([4]);
    expect(queryOne(db, 'SELECT mapping_id FROM run_history WHERE id = 2')?.mapping_id).toBe(4);
  });

  it('keeps every worker id, keeps each mapping on its job’s machine, and leaves run history untouched', async () => {
    writeLegacyDatabase();
    const legacy = openDatabase(dbPath);
    const before = history(legacy);
    legacy.close();
    db = await initDatabase(dbPath);

    expect(repo.getJob(db, 30)!.workerId).toBe(REMOTE);
    expect(repo.getJob(db, 30)!.steps.map((s) => [s.id, s.workerId])).toEqual([[5, REMOTE]]);
    expect(repo.listJobs(db, false, LOCAL).map((j) => j.id)).toEqual([10, 20, 25]);
    expect(queryAll(db, 'SELECT m.id FROM mappings m JOIN jobs j ON j.id = m.job_id WHERE m.worker_id <> j.worker_id')).toEqual([]);
    expect(queryAll(db, 'PRAGMA foreign_key_check')).toEqual([]);
    // run_history only gained nothing; every row reads as before (the columns later steps add aside).
    expect(history(db).map((row) => ({ ...row }))).toEqual(
      before.map((row) => expect.objectContaining(row))
    );
    expect(queryOne(db, 'SELECT COUNT(*) AS c FROM run_history_files')?.c).toBe(1);
    // Every machine is sent its new schedule.
    expect(getScheduleVersion(db, LOCAL)).toBe(6);
    expect(getScheduleVersion(db, REMOTE)).toBe(10);
  });

  it('refuses a mapping on another machine than its job, and deletes a job’s mappings with it but not their history', async () => {
    writeLegacyDatabase();
    db = await initDatabase(dbPath);
    expect(() => db!.prepare('UPDATE mappings SET worker_id = ? WHERE id = 1').run(REMOTE)).toThrow(/FOREIGN KEY/);
    // Moving a job moves its mappings with it.
    db.prepare('UPDATE jobs SET worker_id = ? WHERE id = 25').run(REMOTE);
    expect(repo.getJob(db, 25)!.steps.every((s) => s.workerId === REMOTE)).toBe(true);
    repo.deleteJob(db, 20);
    expect(repo.getJob(db, 20)).toBeNull();
    expect(queryOne(db, 'SELECT COUNT(*) AS c FROM mappings WHERE job_id = 20')?.c).toBe(0);
    expect(queryOne(db, 'SELECT COUNT(*) AS c FROM run_history')?.c).toBe(2);
    expect(queryOne(db, 'SELECT job_id, mapping_id FROM run_history WHERE id = 1')).toEqual({ job_id: null, mapping_id: 2 });
  });

  it('is idempotent: a second start changes nothing and makes no second copy', async () => {
    writeLegacyDatabase();
    db = await initDatabase(dbPath);
    const first = snapshot(db);
    db.close();
    db = await initDatabase(dbPath);
    expect(snapshot(db)).toEqual(first);
    expect(backups()).toEqual(['fileshuttle.db' + BEFORE_JOB_MAPPINGS_SUFFIX]);
  });

  it('rolls everything back when any part fails, and succeeds on the next start', async () => {
    // Copying a shared mapping's filters fails half-way through the migration.
    writeLegacyDatabase((legacy) =>
      legacy.exec("CREATE TRIGGER boom BEFORE INSERT ON filter_rules BEGIN SELECT RAISE(ABORT, 'boom'); END")
    );
    await expect(initDatabase(dbPath)).rejects.toThrow(/boom/);

    const raw = openDatabase(dbPath);
    try {
      expect(queryAll(raw, 'PRAGMA table_info(mappings)').map((c) => c.name)).not.toContain('job_id');
      expect(queryOne(raw, 'SELECT COUNT(*) AS c FROM job_steps')?.c).toBe(8);
      expect(queryOne(raw, 'SELECT COUNT(*) AS c FROM mappings')?.c).toBe(6);
      expect(queryOne(raw, 'SELECT COUNT(*) AS c FROM jobs')?.c).toBe(4); // no orphan job was kept
      expect(queryOne(raw, 'SELECT COUNT(*) AS c FROM filter_rules')?.c).toBe(5);
      expect(queryOne(raw, `SELECT schedule_version FROM workers WHERE id = '${LOCAL}'`)?.schedule_version).toBe(5);
      expect(queryOne(raw, "SELECT value FROM app_settings WHERE key = 'jobs_migrated'")?.value).toBe('1');
      raw.exec('DROP TRIGGER boom');
    } finally {
      raw.close();
    }

    db = await initDatabase(dbPath);
    expect(repo.getJob(db, 20)!.steps.map((s) => s.name)).toEqual(['c', 'b']);
  });

  it('converts a database from before jobs: a chain with its own schedule becomes one job', async () => {
    writeLegacyDatabase((legacy) => {
      legacy.exec("DELETE FROM app_settings WHERE key = 'jobs_migrated'");
      legacy.exec('DELETE FROM job_steps');
      legacy.exec('DELETE FROM jobs');
      legacy.exec("UPDATE mappings SET next_mapping_id = 2, schedule_type = 'interval', schedule_interval_minutes = 15 WHERE id = 1");
    });
    db = await initDatabase(dbPath);
    const job = repo.getJob(db, repo.getMapping(db, 1)!.jobId)!;
    expect(job).toMatchObject({ name: 'a', enabled: true, scheduleType: 'interval', scheduleIntervalMinutes: 15 });
    expect(job.steps.map((s) => s.id)).toEqual([1, 2]);
    // Every other mapping still has a job, and nothing was lost.
    expect(queryOne(db, 'SELECT COUNT(*) AS c FROM mappings')?.c).toBe(6);
    expect(queryAll(db, 'PRAGMA foreign_key_check')).toEqual([]);
  });
});

describe('copy before the job-owned mappings migration', () => {
  it('is made while the migration is pending, holding the old shape and every row', async () => {
    writeLegacyDatabase();
    db = await initDatabase(dbPath);
    const copyPath = dbPath + BEFORE_JOB_MAPPINGS_SUFFIX;
    expect(fs.existsSync(copyPath)).toBe(true);
    expect(fs.existsSync(copyPath + '.tmp')).toBe(false);
    const copy = openDatabase(copyPath);
    try {
      expect(queryOne(copy, 'SELECT COUNT(*) AS c FROM job_steps')?.c).toBe(8);
      expect(queryOne(copy, 'SELECT COUNT(*) AS c FROM mappings')?.c).toBe(6);
      expect(queryAll(copy, 'PRAGMA table_info(mappings)').map((c) => c.name)).not.toContain('job_id');
    } finally {
      copy.close();
    }
  });

  it('is not made for a new database or one already migrated', async () => {
    db = await initDatabase(dbPath);
    db.close();
    db = await initDatabase(dbPath);
    expect(backups()).toEqual([]);
  });

  it('never overwrites an earlier copy: the new one gets a timestamped name', async () => {
    writeLegacyDatabase();
    const plain = dbPath + BEFORE_JOB_MAPPINGS_SUFFIX;
    fs.writeFileSync(plain, 'an earlier copy');
    db = await initDatabase(dbPath);
    expect(fs.readFileSync(plain, 'utf8')).toBe('an earlier copy');
    const stamped = backups().filter((f) => f !== path.basename(plain));
    expect(stamped).toHaveLength(1);
    expect(stamped[0].startsWith(path.basename(plain) + '-')).toBe(true);
  });

  it('includes what is still in the -wal file', async () => {
    writeLegacyDatabase();
    // A write that sits in the -wal while a reader keeps the file open, so nothing checkpoints it.
    const writer = openDatabase(dbPath);
    const reader = openDatabase(dbPath);
    try {
      writer.exec('PRAGMA journal_mode = WAL');
      writer.exec('PRAGMA wal_autocheckpoint = 0');
      queryOne(reader, 'SELECT COUNT(*) AS c FROM mappings');
      writer.exec("INSERT INTO mappings (id, name, source_path, dest_path, worker_id) VALUES (7, 'late', '/l', '/m', '" + LOCAL + "')");
      expect(fs.statSync(dbPath + '-wal').size).toBeGreaterThan(0);
      db = await initDatabase(dbPath);
    } finally {
      writer.close();
      reader.close();
    }
    const copy = openDatabase(dbPath + BEFORE_JOB_MAPPINGS_SUFFIX);
    try {
      expect(queryOne(copy, "SELECT name FROM mappings WHERE id = 7")?.name).toBe('late');
    } finally {
      copy.close();
    }
  });
});
