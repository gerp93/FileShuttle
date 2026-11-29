import type { ApprovalOp } from './approvals';
import type { SettingsChange, WorkerSettingsView } from './workerSettings';
import type {
  FileOutcome,
  FolderRole,
  JobRecord,
  MappingConfig,
  MappingRecord,
  RunProgressEvent,
  RunResult,
  RunSummary,
} from './types';

/**
 * The messages between the hub (the app that owns the database, the window and the phone page)
 * and a worker (the thing that owns the scheduler, the folder watchers and the file mover).
 *
 * Every message is plain JSON: no functions, no Dates, no undefined, nothing that does not
 * survive `JSON.parse(JSON.stringify(x))`. Today both sides live in one process and talk over an
 * in-process transport (main/worker/inProcess.ts) that still does that round trip, so a later
 * network transport cannot be surprised by what is sent.
 *
 * Direction is part of the type name: WorkerToHub / HubToWorker.
 */

/**
 * Bumped when a message changes in a way an older side cannot read. 3 added the worker's settings (report and change
 * requests). 4 added approving a widening with a passkey (the `approval` command, and approvers in the settings report).
 */
export const PROTOCOL_VERSION = 4;
/**
 * The oldest worker the hub still talks to. A version 2 worker works as before but reports no settings, so the hub
 * shows "update this machine" for it and sends it no settings requests.
 */
export const MIN_PROTOCOL_VERSION = 2;
/** The first protocol version that carries settings. */
export const SETTINGS_PROTOCOL_VERSION = 3;
/** The first protocol version that can approve a widening with a passkey. A version 3 worker still refuses a widening. */
export const APPROVAL_PROTOCOL_VERSION = 4;

/** A worker sends a heartbeat this often. */
export const HEARTBEAT_INTERVAL_MS = 30_000;
/** A worker the hub has heard nothing from for this long is shown as offline (three missed beats). */
export const WORKER_OFFLINE_AFTER_MS = 90_000;

/** What a worker needs to know to do its job: its mappings and jobs, steps and filters included. */
export interface ScheduleSnapshot {
  mappings: MappingRecord[];
  jobs: JobRecord[];
}

// ---------------------------------------------------------------- worker -> hub

/** First message after connecting. The token is for a future network transport; in-process it is absent. */
export interface HelloMessage {
  type: 'hello';
  workerId: string;
  token?: string;
  appVersion: string;
  protocolVersion: number;
  /** The newest schedule version the worker has applied (0 = none yet). */
  scheduleVersion: number;
  /** `process.platform` of the worker's machine (shown on the Machines list). */
  platform?: string;
}

/** "I applied schedule version N." */
export interface ScheduleAckMessage {
  type: 'scheduleAck';
  workerId: string;
  version: number;
}

/** Answer to a command. `errorCode` lets the hub turn a known failure back into the right error. */
export interface CommandResultMessage {
  type: 'commandResult';
  requestId: string;
  ok: boolean;
  payload?: unknown;
  error?: string;
  errorCode?: 'job_already_running';
}

export interface RunStartedMessage {
  type: 'runStarted';
  workerId: string;
  runUid: string;
  jobId: number;
  mappingId: number;
  startedAt: string;
}

export interface ProgressMessage {
  type: 'progress';
  workerId: string;
  event: RunProgressEvent;
}

/**
 * One step of a run has finished. The hub writes the history row and its file rows from this,
 * once: `runUid` is made by the worker, so a copy delivered twice is ignored.
 */
export interface RunFinishedMessage {
  type: 'runFinished';
  workerId: string;
  runUid: string;
  mappingId: number | null;
  mappingNameSnapshot: string;
  jobId: number | null;
  jobNameSnapshot: string | null;
  triggerType: RunSummary['triggerType'];
  status: RunSummary['status'];
  errorMessage: string | null;
  /** The earlier step of the same job run, if any. */
  triggeredByRunUid: string | null;
  /** For an undo: the run that was undone. */
  undoesRunUid: string | null;
  /** Times, counts and the per-file rows. */
  result: RunResult;
}

/** A whole job run has ended (all steps, or stopped). The hub remembers when it last ran in full. */
export interface JobFinishedMessage {
  type: 'jobFinished';
  workerId: string;
  jobId: number;
  startedAt: string;
  /** False when the run was cancelled or ran no step: it does not count for "last run". */
  completed: boolean;
}

export interface LogMessage {
  type: 'log';
  workerId: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface HeartbeatMessage {
  type: 'heartbeat';
  workerId: string;
  sentAt: string;
}

/**
 * The worker's own settings, sent right after hello and again whenever they change (the hub keeps the last copy
 * and shows when it was reported; the worker's own file is the truth). Protocol 3.
 */
export interface SettingsReportMessage {
  type: 'settingsReport';
  workerId: string;
  settings: WorkerSettingsView;
}

export type WorkerToHub =
  | HelloMessage
  | SettingsReportMessage
  | ScheduleAckMessage
  | CommandResultMessage
  | RunStartedMessage
  | ProgressMessage
  | RunFinishedMessage
  | JobFinishedMessage
  | LogMessage
  | HeartbeatMessage;

// ---------------------------------------------------------------- hub -> worker

/** The full schedule for this worker. A newer version replaces the older one completely. */
export interface ScheduleMessage {
  type: 'schedule';
  version: number;
  schedule: ScheduleSnapshot;
}

export interface RunNowCommand {
  type: 'runNow';
  requestId: string;
  jobId: number;
  trigger: 'manual' | 'scheduled';
}

export interface CancelCommand {
  type: 'cancel';
  requestId: string;
  jobId: number;
}

/** Dry-runs these steps, in order. The hub builds the configs, so the worker needs no schedule for it. */
export interface PreviewCommand {
  type: 'preview';
  requestId: string;
  configs: MappingConfig[];
}

/** Reverses a run from its file rows. The worker answers with a runFinished (trigger 'undo') and then the result. */
export interface UndoCommand {
  type: 'undo';
  requestId: string;
  originalRunUid: string;
  mappingId: number | null;
  /** The name shown on the undo row, already worded. */
  mappingNameSnapshot: string;
  jobId: number | null;
  jobNameSnapshot: string | null;
  startedAt: string;
  finishedAt: string;
  originalWasUndo: boolean;
  fileOutcomes: FileOutcome[];
}

export interface ListFolderCommand {
  type: 'listFolder';
  requestId: string;
  folder: string | null;
}

export interface CheckFolderCommand {
  type: 'checkFolder';
  requestId: string;
  folder: string;
  role: FolderRole;
}

/**
 * Asks the worker to change one of its own settings. The worker decides what the change does to it and answers
 * with a SettingsOutcome as the command's payload: a tightening is applied at once, a widening is never applied
 * on this message alone. Protocol 3.
 */
export interface SettingsChangeCommand {
  type: 'settingsChange';
  requestId: string;
  change: SettingsChange;
}

/**
 * Everything about approving a widening: list the requests that wait, show the worker's recent log, send a passkey
 * signature for one, deny one, make a new passkey. The worker checks every signature itself; the hub only carries
 * the bytes. Protocol 4.
 */
export interface ApprovalCommand {
  type: 'approval';
  requestId: string;
  request: ApprovalOp;
}

export type HubCommand =
  | RunNowCommand
  | CancelCommand
  | PreviewCommand
  | UndoCommand
  | ListFolderCommand
  | CheckFolderCommand
  | SettingsChangeCommand
  | ApprovalCommand;

/**
 * "I have stored this." Sent after the hub has written a runFinished (id = its runUid) or a
 * jobFinished (id = `job:<jobId>:<startedAt>`), so a worker with an outbox may forget it.
 */
export interface AckMessage {
  type: 'ack';
  id: string;
}

/** The id an `ack` carries for a jobFinished message. */
export function jobFinishedAckId(message: { jobId: number; startedAt: string }): string {
  return `job:${message.jobId}:${message.startedAt}`;
}

export type HubToWorker = ScheduleMessage | AckMessage | HubCommand;

export type ProtocolMessage = WorkerToHub | HubToWorker;

/** Every message type, for tests and for a future decoder. */
export const WORKER_TO_HUB_TYPES = [
  'hello',
  'scheduleAck',
  'commandResult',
  'runStarted',
  'progress',
  'runFinished',
  'jobFinished',
  'log',
  'heartbeat',
  'settingsReport',
] as const;

export const HUB_TO_WORKER_TYPES = [
  'schedule',
  'ack',
  'runNow',
  'cancel',
  'preview',
  'undo',
  'listFolder',
  'checkFolder',
  'settingsChange',
  'approval',
] as const;
