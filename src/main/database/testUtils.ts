import type { CreateJobInput, CreateMappingInput } from '../../shared/types';

/** A plain move mapping for tests, with any field replaced by `extra`. */
export function mappingInput(name: string, src: string, dest: string, extra: Partial<CreateMappingInput> = {}): CreateMappingInput {
  return {
    name,
    sourcePath: src,
    destPath: dest,
    recursive: false,
    conflictPolicy: 'skip',
    enabled: true,
    filters: [],
    actionType: 'move',
    keepNewest: null,
    keepNewestPerExtension: false,
    ...extra,
  };
}

/** A manual, enabled job holding these mappings, with any field replaced by `extra`. */
export function jobInput(name: string, mappings: CreateMappingInput[], extra: Partial<CreateJobInput> = {}): CreateJobInput {
  return {
    name,
    enabled: true,
    scheduleType: 'manual',
    scheduleIntervalMinutes: null,
    scheduleDailyTimes: [],
    mappings,
    ...extra,
  };
}

/** The job_steps table as releases before job-owned mappings created it (STATEMENTS no longer does). */
export const LEGACY_JOB_STEPS = `CREATE TABLE IF NOT EXISTS job_steps (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id       INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    mapping_id   INTEGER NOT NULL REFERENCES mappings(id) ON DELETE CASCADE,
    sort_order   INTEGER NOT NULL DEFAULT 0
  )`;
