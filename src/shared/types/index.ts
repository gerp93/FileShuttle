export const FILTER_FIELDS = [
  'extension',
  'filename_glob',
  'filename_regex',
  'size',
  'modified_date',
  'created_date',
  'download_source',
] as const;

export type FilterField = (typeof FILTER_FIELDS)[number];

export const FILTER_OPERATORS = ['equals', 'matches', 'min', 'max', 'before', 'after'] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export const CONFLICT_POLICIES = ['overwrite', 'skip', 'auto_rename'] as const;
export type ConflictPolicy = (typeof CONFLICT_POLICIES)[number];

export const ACTION_TYPES = ['move', 'copy', 'delete', 'zip', 'unzip'] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export const SCHEDULE_TYPES = ['manual', 'interval', 'daily_at', 'watch'] as const;
export type ScheduleType = (typeof SCHEDULE_TYPES)[number];

export interface FilterRule {
  field: FilterField;
  operator: FilterOperator;
  value: string;
  /**
   * Rules sharing a group are OR'd (any one is enough); different groups are
   * AND'd (every group must be satisfied). A rule alone in its group is a plain condition.
   */
  group: number;
}

export interface MappingConfig {
  id: number;
  name: string;
  sourcePath: string;
  destPath: string;
  recursive: boolean;
  conflictPolicy: ConflictPolicy;
  filters: FilterRule[];
  actionType: ActionType;
  keepNewest: number | null;
  /** Apply `keepNewest` separately to each file extension instead of to all matches together. */
  keepNewestPerExtension: boolean;
}

export interface FileOutcome {
  sourcePath: string;
  destPath: string | null;
  outcome: 'moved' | 'copied' | 'deleted' | 'skipped' | 'error' | 'extracted' | 'zipped';
  reason: string | null;
  sizeBytes: number | null;
}

export interface RunResult {
  startedAt: string;
  finishedAt: string;
  fileOutcomes: FileOutcome[];
  filesMoved: number;
  filesCopied: number;
  filesDeleted: number;
  filesSkipped: number;
  filesErrored: number;
  filesExtracted: number;
  filesZipped: number;
  /** Set when the run was stopped early by the user. Not stored in history. */
  cancelled?: boolean;
  /** Set when "Run now" was queued for a machine that is offline: nothing ran yet, it will when the machine reconnects. */
  queuedFor?: string;
}

export interface MappingRecord {
  id: number;
  /** The worker (machine) whose folders this mapping works on. */
  workerId: string;
  name: string;
  sourcePath: string;
  destPath: string;
  recursive: boolean;
  actionType: ActionType;
  conflictPolicy: ConflictPolicy;
  /** Off: the job skips this step (the rest of the job still runs). */
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  filters: FilterRule[];
  keepNewest: number | null;
  keepNewestPerExtension: boolean;
  /** The job this mapping belongs to. A mapping belongs to exactly one job and runs on that job's machine. */
  jobId: number;
  /** Its place in the job, from 0. */
  sortOrder: number;
}

export const LOG_RETENTION_PRESETS = [
  { id: '1d', label: '1 day', days: 1 },
  { id: '7d', label: '7 days', days: 7 },
  { id: '30d', label: '30 days', days: 30 },
  { id: '90d', label: '90 days', days: 90 },
  { id: '180d', label: '6 months', days: 180 },
  { id: '365d', label: '1 year', days: 365 },
  { id: 'never', label: 'Never delete', days: null },
] as const;

export type LogRetentionId = (typeof LOG_RETENTION_PRESETS)[number]['id'];

export const DEFAULT_LOG_RETENTION: LogRetentionId = '90d';

export interface PurgeResult {
  deletedRuns: number;
}

export const RUN_STATUSES = ['success', 'with_skips', 'partial', 'error'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export type RunCounts = {
  filesMoved: number;
  filesCopied: number;
  filesDeleted: number;
  filesSkipped: number;
  filesErrored: number;
  filesExtracted: number;
  filesZipped: number;
};

/** Success with skipped files is not a failure — it's complete, with a caveat. */
export function computeRunStatus(counts: RunCounts): RunStatus {
  const accomplished =
    counts.filesMoved + counts.filesCopied + counts.filesDeleted + counts.filesExtracted + counts.filesZipped;
  if (counts.filesErrored && !accomplished) return 'error';
  if (counts.filesErrored) return 'partial';
  if (counts.filesSkipped) return 'with_skips';
  return 'success';
}

export function runStatusLabel(status: RunStatus): string {
  if (status === 'with_skips') return 'SUCCESS WITH SKIPS';
  if (status === 'partial') return 'PARTIAL';
  if (status === 'error') return 'ERROR';
  return 'SUCCESS';
}

export function runStatusClass(status: RunStatus): string {
  if (status === 'with_skips') return 'status-skips';
  if (status === 'partial') return 'status-partial';
  if (status === 'error') return 'status-error';
  return 'status-success';
}

export function runStatusMeaning(status: RunStatus): string {
  if (status === 'with_skips') {
    return 'Some files were left in place — already existed at the destination, or kept as newest.';
  }
  if (status === 'partial') return 'Some files succeeded, some failed.';
  if (status === 'error') return 'Nothing succeeded.';
  return 'All matching files were handled.';
}

export interface RunSummary {
  id: number;
  /** The worker that ran it. */
  workerId: string;
  /** Made by that worker when the run started; the same run reported twice is stored once. */
  runUid: string;
  mappingId: number | null;
  mappingNameSnapshot: string;
  jobId: number | null;
  jobNameSnapshot: string | null;
  triggerType: 'manual' | 'scheduled' | 'undo' | 'system';
  startedAt: string;
  finishedAt: string;
  filesMoved: number;
  filesCopied: number;
  filesDeleted: number;
  filesSkipped: number;
  filesErrored: number;
  filesExtracted: number;
  filesZipped: number;
  status: RunStatus;
  errorMessage: string | null;
  undoneByRunId: number | null;
  triggeredByRunId: number | null;
}

/** One step of a job as the editor sends it. The schedule belongs to the job, not to its mappings. */
export interface CreateMappingInput {
  /**
   * Only for previewing unsaved values: the machine whose folders to look at. A saved mapping always runs on
   * its job's machine, so this is ignored (or refused when it differs) when a mapping is written.
   */
  workerId?: string;
  name: string;
  sourcePath: string;
  destPath: string;
  recursive: boolean;
  conflictPolicy: ConflictPolicy;
  /** Off: the job skips this step. */
  enabled: boolean;
  filters: FilterRule[];
  actionType: ActionType;
  keepNewest: number | null;
  keepNewestPerExtension: boolean;
}

export type UpdateMappingInput = CreateMappingInput;

/** A mapping inside a job save. With `id` it updates that mapping of the job in place; without, it is a new one. */
export interface JobMappingInput extends CreateMappingInput {
  id?: number;
}

export type FolderRole = 'source' | 'destination';

/**
 * Result of checking a typed folder path. `ok` and `will_create` are usable;
 * `missing` is a warning (an unplugged drive is a legitimate thing to configure);
 * `invalid` and `not_folder` can never work.
 */
export interface FolderCheck {
  status: 'ok' | 'will_create' | 'missing' | 'not_folder' | 'invalid';
  message: string | null;
}

/** One entry in a folder listing (folders only). */
export interface FolderEntry {
  name: string;
  path: string;
}

/**
 * What the in-page folder browser shows. `path` is null for the list of roots (drive letters,
 * or `/` and the home folder). `error` is a message, never a throw, so the dialog can show it.
 */
export interface FolderListing {
  path: string | null;
  /** The folder above `path`; null at a root or in the root list. */
  parent: string | null;
  folders: FolderEntry[];
  /** True when the folder has more subfolders than were returned. */
  truncated: boolean;
  error?: string;
}

/** The Remote access settings as the Settings page shows them (never includes the password). */
export interface RemoteSettings {
  enabled: boolean;
  port: number;
  hasPassword: boolean;
  /** Tailscale logins allowed in; empty means no restriction beyond the password. */
  allowedLogins: string[];
}

export interface RemoteStatus {
  listening: boolean;
  /** e.g. http://127.0.0.1:8765 while listening. */
  address: string | null;
  error: string | null;
}

export interface RemoteState {
  settings: RemoteSettings;
  status: RemoteStatus;
}

export interface RemoteSettingsInput {
  enabled?: boolean;
  port?: number;
  allowedLogins?: string[];
}

/** A machine (worker) as shown in Settings > Machines and in the machine pickers. */
export interface WorkerInfo {
  id: string;
  name: string;
  kind: 'local' | 'remote';
  /** `process.platform` as the machine reported it, e.g. "linux" or "win32". */
  platform: string | null;
  appVersion: string | null;
  online: boolean;
  lastSeenAt: string | null;
  /** Set when the machine runs an older app version than the hub. */
  versionNotice: string | null;
  mappingCount: number;
  jobCount: number;
  /** Runs queued for this machine while it is offline. */
  queuedRunCount: number;
  /** The settings the machine last reported (its own file is the truth); null until it reports, or for an older machine. */
  settings: import('../workerSettings').WorkerSettingsView | null;
  /** When it reported them (ISO). */
  settingsReportedAt: string | null;
  /** The protocol version the machine last connected with (null if it never has). Below 3 it reports no settings. */
  protocolVersion: number | null;
}

/** A one-time code for pairing a machine. Shown once. */
export interface PairCodeInfo {
  /** XXXX-XXXX. */
  code: string;
  expiresAt: string;
}

/** This desktop app's link to a hub on another computer (Settings > Connect to a hub). Never holds the token. */
export interface HubLinkState {
  /** Paired with a hub: this computer runs the hub's jobs and its own are paused. */
  paired: boolean;
  hubUrl: string | null;
  /** The name this computer has on the hub. */
  name: string | null;
  workerId: string | null;
  /** Connected to the hub right now. */
  online: boolean;
  /** Finished runs not yet taken by the hub (they are delivered when it is reachable). */
  queuedReports: number;
  /** The folders this computer lets the hub's jobs touch. Empty: every folder is refused. */
  allowedFolders: string[];
  /** Something the person should know (no allowed folders, a missing token), or null. */
  problem: string | null;
}

export const DEFAULT_REMOTE_PORT = 8765;
export const MIN_REMOTE_PASSWORD_LENGTH = 8;

export interface DbLocationInfo {
  path: string;
  isDefault: boolean;
  defaultPath: string;
}

export interface UpdateCheckResult {
  status: 'available' | 'not-available' | 'error' | 'unsupported';
  version?: string;
  message?: string;
}

export interface RunStats {
  runCount: number;
  lastRun: RunSummary | null;
}

export interface RunAllSummary {
  jobCount: number;
  mappingCount: number;
  filesMoved: number;
  filesSkipped: number;
  filesErrored: number;
}

export interface JobRecord {
  id: number;
  /** The worker that runs this job. */
  workerId: string;
  name: string;
  enabled: boolean;
  scheduleType: ScheduleType;
  scheduleIntervalMinutes: number | null;
  /** Every HH:MM the job runs at when scheduleType is 'daily_at'; sorted, no duplicates. Empty otherwise. */
  scheduleDailyTimes: string[];
  createdAt: string;
  updatedAt: string;
  /** Run once on start-up/wake if the schedule was missed while the app wasn't running. */
  catchUp: boolean;
  /** When the job last ran to completion (ISO); null if it never has. */
  lastRunAt: string | null;
  steps: MappingRecord[];
}

export interface CreateJobInput {
  /** The machine that runs the job and whose folders its mappings work on. Absent: the local worker. */
  workerId?: string;
  name: string;
  enabled: boolean;
  catchUp?: boolean;
  scheduleType: ScheduleType;
  scheduleIntervalMinutes: number | null;
  scheduleDailyTimes: string[];
  /** The job's own mappings, in the order they run. */
  mappings: JobMappingInput[];
}

/**
 * A job save. A different `workerId` moves the job, with its mappings, to that machine. With `mappings` the
 * job's list is made to match it: an entry with the id of one of the job's mappings updates that mapping,
 * an entry without an id adds one, and a mapping of the job that is not listed is removed. Without
 * `mappings` the job's mappings are left as they are.
 */
export interface UpdateJobInput extends Omit<CreateJobInput, 'mappings'> {
  mappings?: JobMappingInput[];
}

export interface HistoryListFilter {
  mappingId?: number | null;
  jobId?: number | null;
}

/** A mapping that deletes files, or can replace files that already exist at the destination. */
export function isDestructiveMapping(mapping: { actionType: ActionType; conflictPolicy: ConflictPolicy }): boolean {
  return mapping.actionType === 'delete' || mapping.conflictPolicy === 'overwrite';
}

/** Plain-language form of a FileOutcome.reason for display. */
export function outcomeReasonLabel(reason: string | null): string | null {
  if (!reason) return null;
  switch (reason) {
    case 'kept_newest':
      return 'kept (newest)';
    case 'conflict_skip':
      return 'already exists at destination';
    case 'conflict_overwrite':
      return 'replaces the existing file';
    case 'conflict_auto_rename':
      return 'renamed to keep both';
    default:
      return reason;
  }
}

/** Preview results carry at most this many per-file rows over IPC; the counts always cover every file. */
export const PREVIEW_OUTCOME_LIMIT = 2000;

export interface StepPreview {
  mappingId: number;
  mappingName: string;
  actionType: ActionType;
  /** Counts are for every matching file; `fileOutcomes` may be cut to PREVIEW_OUTCOME_LIMIT rows. */
  result: RunResult;
  totalOutcomes: number;
  truncated: boolean;
  /** Bytes of the files that would be moved/copied/deleted/zipped/extracted. */
  totalBytes: number;
  /** How many of those would replace a file that already exists at the destination. */
  overwriteCount: number;
}

export interface JobPreview {
  jobId: number;
  jobName: string;
  steps: StepPreview[];
}

/** Live status of a job run, pushed to the UI while it works. `finished` means the card should reset. */
export interface RunProgressEvent {
  jobId: number;
  jobName: string;
  phase: 'queued' | 'scanning' | 'processing' | 'finished';
  /** 1-based position among the job's enabled steps. */
  stepIndex: number;
  stepCount: number;
  stepName: string;
  scanned: number;
  processed: number;
  total: number | null;
  /** Phase 'queued' only: the name of the offline machine this run waits for (absent: waiting for another run). */
  waitingFor?: string;
}

/** Bounds on what unzip will extract, so a hostile or accidental "zip bomb" can't fill the disk. */
export interface UnzipLimitsSetting {
  maxEntries: number;
  maxTotalGB: number;
}

export const DEFAULT_UNZIP_LIMITS_SETTING: UnzipLimitsSetting = { maxEntries: 100_000, maxTotalGB: 20 };

/** Returns a problem with the proposed limits, or null when they are acceptable. */
export function validateUnzipLimits(limits: UnzipLimitsSetting): string | null {
  if (!Number.isInteger(limits.maxEntries) || limits.maxEntries < 1 || limits.maxEntries > 10_000_000) {
    return 'The entry limit must be a whole number between 1 and 10,000,000.';
  }
  if (!Number.isFinite(limits.maxTotalGB) || limits.maxTotalGB <= 0 || limits.maxTotalGB > 4096) {
    return 'The size limit must be greater than 0 and at most 4096 GB.';
  }
  return null;
}
