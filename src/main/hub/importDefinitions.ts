import type { Database } from '../database/sqlite';
import { transaction } from '../database/sqlite';
import * as repo from '../database/repository';
import { workerLoad } from '../database/workers';
import { validateJobWithMappings } from '../../shared/validation';
import type { CreateJobInput, CreateMappingInput, FilterRule, JobRecord, MappingRecord } from '../../shared/types';

/**
 * What a computer that was paired with the hub sends to bring its existing mappings and jobs along
 * (the desktop app's "Send my mappings and jobs to the hub"). Plain data: the same records the
 * app lists, with this computer's own ids, which the hub replaces with its own.
 *
 * Every job brings its own mappings (its steps, in order); each becomes a new mapping of that job on the hub.
 * An older app may still send a mapping that no job uses: it becomes a job of its own, switched off and run
 * only by hand, so nothing starts running that did not run before.
 */
export interface ImportPayload {
  mappings: MappingRecord[];
  jobs: JobRecord[];
  /** Save the jobs switched off, so they can be looked over before anything runs. */
  switchOff?: boolean;
}

export interface ImportResult {
  mappings: number;
  jobs: number;
}

export class ImportError extends Error {}

/** The most one import may carry (an app's whole definition set is a few hundred rows at most). */
export const MAX_IMPORT_ITEMS = 5000;

function toMappingInput(record: MappingRecord): CreateMappingInput {
  return {
    name: record.name,
    sourcePath: record.sourcePath,
    destPath: record.destPath,
    recursive: record.recursive,
    conflictPolicy: record.conflictPolicy,
    enabled: record.enabled !== false,
    filters: Array.isArray(record.filters) ? (record.filters as FilterRule[]) : [],
    actionType: record.actionType,
    keepNewest: record.keepNewest,
    keepNewestPerExtension: record.keepNewestPerExtension,
  };
}

/**
 * The records this app sends to a hub, in the shape both a current hub and an older one (from before mappings
 * belonged to jobs) read. An older hub still asks for a mapping's own schedule and chain; every mapping now
 * runs only through its job, so those say "by hand" and "no next mapping".
 */
export function exportDefinitions(db: Database): { mappings: MappingRecord[]; jobs: JobRecord[] } {
  const legacy = { scheduleType: 'manual', scheduleIntervalMinutes: null, scheduleDailyTime: null, nextMappingId: null };
  return {
    mappings: repo.listMappings(db).map((m) => ({ ...m, ...legacy })),
    jobs: repo.listJobs(db).map((job) => ({ ...job, steps: job.steps.map((m) => ({ ...m, ...legacy })) })),
  };
}

/**
 * Creates the jobs and their mappings on `workerId` (which runs them from now on, and the hub never runs
 * itself), all or nothing. Refused when that computer already has mappings or jobs on the hub, so
 * an import cannot be repeated into duplicates. A job keeps the time it last ran, so connecting does not
 * make it look overdue and "catch up" run it.
 */
export function importDefinitions(db: Database, workerId: string, payload: ImportPayload): ImportResult {
  if (!payload || !Array.isArray(payload.mappings) || !Array.isArray(payload.jobs)) {
    throw new ImportError('The import must hold a list of mappings and a list of jobs.');
  }
  if (payload.mappings.length + payload.jobs.length > MAX_IMPORT_ITEMS) {
    throw new ImportError(`That is more than ${MAX_IMPORT_ITEMS} mappings and jobs; nothing was imported.`);
  }
  const load = workerLoad(db, workerId);
  if (load.mappings > 0 || load.jobs > 0) {
    throw new ImportError(
      `This machine already has ${load.mappings} mapping(s) and ${load.jobs} job(s) on the hub, so nothing was imported. Delete them first if you want to start over.`
    );
  }
  const off = payload.switchOff === true;
  const byId = new Map<number, MappingRecord>();
  for (const mapping of payload.mappings) {
    if (mapping && typeof mapping === 'object') byId.set(mapping.id, mapping);
  }

  // Check everything before writing anything, with the same rules a person saving it would meet.
  const used = new Set<number>();
  const planned: { input: CreateJobInput; lastRunAt: string | null }[] = [];
  for (const job of payload.jobs) {
    if (!job || typeof job !== 'object' || !Array.isArray(job.steps)) {
      throw new ImportError('Every job must hold a list of its mappings.');
    }
    const mappings = job.steps.map((step) => {
      if (!step || typeof step !== 'object') throw new ImportError(`Job "${job.name}" has a mapping that is not readable.`);
      used.add(step.id);
      // A step carries the full mapping; one that only names a mapping by id is read from the mapping list.
      const record = typeof step.sourcePath === 'string' ? step : byId.get(step.id);
      if (!record) throw new ImportError(`Job "${job.name}" uses a mapping that was not sent.`);
      return toMappingInput(record);
    });
    const input: CreateJobInput = {
      name: job.name,
      enabled: off ? false : job.enabled,
      catchUp: job.catchUp,
      scheduleType: job.scheduleType,
      scheduleIntervalMinutes: job.scheduleIntervalMinutes,
      scheduleDailyTimes: job.scheduleDailyTimes,
      mappings,
    };
    const problem = validateJobWithMappings(input);
    if (problem) throw new ImportError(`Job "${job.name}": ${problem}`);
    planned.push({ input, lastRunAt: job.lastRunAt ?? null });
  }
  for (const mapping of payload.mappings) {
    if (!mapping || typeof mapping !== 'object' || used.has(mapping.id)) continue;
    const input: CreateJobInput = {
      name: mapping.name,
      enabled: false,
      catchUp: false,
      scheduleType: 'manual',
      scheduleIntervalMinutes: null,
      scheduleDailyTimes: [],
      mappings: [toMappingInput(mapping)],
    };
    const problem = validateJobWithMappings(input);
    if (problem) throw new ImportError(`Mapping "${mapping.name}": ${problem.replace(/^Mapping 1 \([^)]*\): /, '')}`);
    planned.push({ input, lastRunAt: null });
  }

  return transaction(db, () => {
    let mappingCount = 0;
    for (const { input, lastRunAt } of planned) {
      const id = repo.createJob(db, input, workerId);
      mappingCount += input.mappings.length;
      if (lastRunAt) repo.setJobLastRun(db, id, lastRunAt);
    }
    return { mappings: mappingCount, jobs: planned.length };
  });
}
