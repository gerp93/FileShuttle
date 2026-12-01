import type { Database } from '../database/sqlite';
import * as repo from '../database/repository';
import type { Hub } from '../hub/hub';
import { createPairingCode } from '../hub/pairing';
import {
  getLocalWorkerId,
  getWorker,
  getWorkerSettings,
  listQueuedRuns,
  listWorkers,
  ownerOf,
  revokeWorker,
  workerLoad,
} from '../database/workers';
import { assertMappingFoldersAllowed } from '../hub/folderPolicy';
import type { SettingsOutcome } from '../../shared/workerSettings';
import { versionNotice } from '../../shared/versionNotice';
import { inputToConfig } from '../services/previewService';
import { hubSettings, runSettings } from '../settings/appSettings';
import { validateJobWithMappings, validateMappingInput } from '../../shared/validation';
import { applyRetention, getLogRetention, setLogRetention } from '../services/retention';
import {
  CreateJobInput,
  CreateMappingInput,
  FolderRole,
  HistoryListFilter,
  LogRetentionId,
  RunAllSummary,
  UnzipLimitsSetting,
  UpdateJobInput,
  PairCodeInfo,
  UpdateMappingInput,
  JobRecord,
  validateUnzipLimits,
  WorkerInfo,
} from '../../shared/types';

/** A channel handler: plain arguments in, a result (or a thrown Error) out. No Electron types. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Handler = (...args: any[]) => unknown;
export type HandlerMap = Record<string, Handler>;

export interface HandlerDeps {
  getDb: () => Database;
  /** Everything that touches folders or runs files goes through the hub, which asks a worker. */
  hub: Hub;
  /** Rebuilds schedules and folder watchers after a mapping or job changed. */
  reloadJobs: () => void;
  getVersion: () => string;
}

/** Rejects a mapping that is incomplete, has an unusable filter, or would feed on its own output. */
function assertValidMapping(input: CreateMappingInput): void {
  if (!input || typeof input !== 'object' || typeof input.name !== 'string') throw new Error('That is not a mapping.');
  const problem = validateMappingInput(input);
  if (problem) throw new Error(problem);
}

/** Rejects a job with no name or mappings, an unusable schedule (e.g. a 0-minute interval) or a bad mapping. */
function assertValidJob(input: UpdateJobInput): void {
  if (!input || typeof input !== 'object' || typeof input.name !== 'string') throw new Error('That is not a job.');
  if (input.mappings !== undefined && !Array.isArray(input.mappings)) throw new Error('The mappings must be a list.');
  const problem = validateJobWithMappings(input);
  if (problem) throw new Error(problem);
}

/** The job's machine, or an error that says the job is gone. */
function jobWorker(db: Database, jobId: number): string {
  const owner = ownerOf(db, 'jobs', Number(jobId));
  if (!owner) throw new Error('That job no longer exists.');
  return owner;
}

/**
 * Every handler that works the same from the desktop window (IPC) and from the phone (HTTP).
 * Channel names and return shapes are the ones the renderer has always used.
 */
export function createHandlers(deps: HandlerDeps): HandlerMap {
  const db = () => deps.getDb();
  const changed = () => {
    deps.reloadJobs();
  };

  return {
    'mappings:list': () => repo.listMappings(db()),

    'mappings:get': (id: number) => repo.getMapping(db(), id),

    'mappings:preview': async (id: number) => {
      const mapping = repo.getMapping(db(), id);
      if (!mapping) throw new Error(`No mapping with id ${id}`);
      return deps.hub.previewMapping(repo.toMappingConfig(mapping), mapping.workerId);
    },

    // Previews the editor's current, possibly unsaved, form values.
    'mappings:previewInput': async (input: CreateMappingInput) => {
      assertValidMapping(input);
      return deps.hub.previewMapping(inputToConfig(input), input.workerId);
    },

    'mappings:getStats': (id: number) => repo.getRunStats(db(), id),

    'jobs:list': () => repo.listJobs(db()),

    'jobs:get': (id: number) => repo.getJob(db(), id),

    // A job is saved with its mappings; every mapping's folders are checked against what its machine allows.
    'jobs:create': (input: CreateJobInput) => {
      assertValidJob({ ...input, mappings: input?.mappings ?? [] });
      const workerId = input.workerId || getLocalWorkerId(db());
      assertMappingFoldersAllowed(db(), workerId, input.mappings);
      const id = repo.createJob(db(), { ...input, workerId });
      changed();
      return id;
    },

    // Returns the job as saved. A different workerId moves the job and its mappings to that machine.
    'jobs:update': (id: number, input: UpdateJobInput): JobRecord | null => {
      assertValidJob(input);
      const before = jobWorker(db(), id);
      const workerId = input.workerId || before;
      const mappings = input.mappings ?? (workerId !== before ? repo.listJobMappings(db(), id) : []);
      assertMappingFoldersAllowed(db(), workerId, mappings);
      repo.updateJob(db(), id, { ...input, workerId });
      changed();
      return repo.getJob(db(), id);
    },

    'jobs:clone': (id: number, name?: string | null) => {
      const job = repo.getJob(db(), Number(id));
      if (!job) throw new Error('That job no longer exists.');
      assertMappingFoldersAllowed(db(), job.workerId, job.steps);
      const newId = repo.cloneJob(db(), job.id, typeof name === 'string' ? name : null);
      changed();
      return newId;
    },

    // One mapping of a job at a time. `position` is from 0; without it the mapping goes last.
    'jobs:addMapping': (jobId: number, input: CreateMappingInput, position?: number | null) => {
      assertValidMapping(input);
      assertMappingFoldersAllowed(db(), jobWorker(db(), jobId), [input]);
      const id = repo.addMapping(db(), Number(jobId), input, typeof position === 'number' ? position : null);
      changed();
      return id;
    },

    'jobs:updateMapping': (mappingId: number, input: UpdateMappingInput) => {
      assertValidMapping(input);
      const owner = ownerOf(db(), 'mappings', Number(mappingId));
      if (!owner) throw new Error('That mapping no longer exists.');
      assertMappingFoldersAllowed(db(), owner, [input]);
      repo.updateMapping(db(), Number(mappingId), input);
      changed();
    },

    'jobs:removeMapping': (mappingId: number) => {
      repo.removeMapping(db(), Number(mappingId));
      changed();
    },

    'jobs:reorderMappings': (jobId: number, mappingIds: number[]) => {
      repo.reorderMappings(db(), Number(jobId), mappingIds);
      changed();
    },

    'jobs:delete': (id: number) => {
      repo.deleteJob(db(), id);
      changed();
    },

    'jobs:setEnabled': (id: number, enabled: boolean) => {
      repo.setJobEnabled(db(), id, enabled);
      changed();
    },

    'jobs:getStats': (id: number) => repo.getJobStats(db(), id),

    'jobs:preview': (id: number) => deps.hub.previewJob(id),

    'jobs:cancel': (id: number) => deps.hub.cancelJob(id),

    'jobs:getActive': () => deps.hub.getActiveRuns(),

    'jobs:run': async (id: number) => deps.hub.runJob(id, 'manual'),

    'jobs:runAll': async (): Promise<RunAllSummary> => deps.hub.runAll(),

    'history:list': (filter?: HistoryListFilter | number | null) => repo.listRuns(db(), filter),

    'history:getDetail': (runId: number) => repo.getRunDetail(db(), runId),

    'history:undo': async (runId: number) => deps.hub.undo(runId),

    'history:purgeAll': () => applyRetention(db(), 'all'),

    'settings:getTheme': () => hubSettings.getTheme(db()),

    'settings:setTheme': (themeId: string) => {
      hubSettings.setTheme(db(), themeId);
    },

    'settings:getOverwriteBackup': () => runSettings.getOverwriteBackup(db()),

    'settings:setOverwriteBackup': (enabled: boolean) => {
      runSettings.setOverwriteBackup(db(), enabled);
    },

    'settings:getUnzipLimits': () => runSettings.getUnzipLimitsSetting(db()),

    'settings:setUnzipLimits': (limits: UnzipLimitsSetting) => {
      const problem = validateUnzipLimits(limits);
      if (problem) throw new Error(problem);
      runSettings.setUnzipLimitsSetting(db(), limits);
    },

    'settings:getLogRetention': () => getLogRetention(db()),

    'settings:setLogRetention': (id: LogRetentionId) => {
      setLogRetention(db(), id);
      return applyRetention(db(), 'expired');
    },

    // The machine is optional: with none, this computer's own worker answers.
    'dialogs:checkFolder': (folder: string, role: FolderRole, workerId?: string) =>
      deps.hub.checkFolder(folder, role, workerId || undefined),

    // The phone has no native folder picker; the page browses with this instead.
    'dialogs:listFolder': (folder?: string | null, workerId?: string) => deps.hub.listFolder(folder, workerId || undefined),

    // Machines (workers) -----------------------------------------------------

    'workers:list': (): WorkerInfo[] => {
      const queued = listQueuedRuns(db());
      return listWorkers(db()).map((worker) => {
        const load = workerLoad(db(), worker.id);
        const reported = worker.kind === 'remote' ? getWorkerSettings(db(), worker.id) : null;
        return {
          settings: reported?.settings ?? null,
          settingsReportedAt: reported?.reportedAt ?? null,
          protocolVersion: worker.protocolVersion,
          id: worker.id,
          name: worker.name,
          kind: worker.kind,
          platform: worker.platform,
          appVersion: worker.appVersion,
          online: deps.hub.isOnline(worker.id),
          lastSeenAt: worker.lastSeenAt,
          versionNotice: worker.kind === 'remote' ? versionNotice(worker.appVersion, deps.getVersion()) : null,
          mappingCount: load.mappings,
          jobCount: load.jobs,
          queuedRunCount: queued.filter((q) => q.workerId === worker.id).length,
        };
      });
    },

    // Asks a machine to change one of its own settings. The machine decides: it applies a tightening (a folder
    // removed or made read-only, deletes switched off, a pause) and refuses a widening, and answers either way.
    'workers:changeSettings': (workerId: string, change: unknown): Promise<SettingsOutcome> =>
      deps.hub.changeWorkerSettings(String(workerId), change),

    // Approving a widening (see shared/approvals.ts): what waits on a machine, its recent log, a new passkey, and the
    // answers (a passkey signature, a denial, the new passkey coming back). The machine checks everything itself.
    'workers:listApprovals': (workerId: string) => deps.hub.listApprovals(String(workerId)),
    'workers:recentChanges': (workerId: string) => deps.hub.recentApprovalLog(String(workerId)),
    'workers:beginPasskey': (workerId: string, label: unknown) => deps.hub.beginPasskey(String(workerId), label),
    'workers:answerApproval': (workerId: string, request: unknown): Promise<SettingsOutcome> =>
      deps.hub.answerApproval(String(workerId), request),

    // A one-time code to pair a machine. Only its hash is kept.
    'workers:createPairCode': (): PairCodeInfo => createPairingCode(db()),

    // Removing a machine cuts it off for good (its token is deleted and its connection closed). The row
    // stays because run history points at it. A machine that still owns jobs is not removed
    // (the safer choice: nothing is deleted behind the person's back); delete those first.
    'workers:remove': (workerId: string) => {
      const worker = getWorker(db(), workerId);
      if (!worker || worker.removedAt) throw new Error('That machine is not in the list.');
      if (worker.kind !== 'remote') throw new Error('This computer’s own worker cannot be removed.');
      const load = workerLoad(db(), workerId);
      if (load.mappings > 0 || load.jobs > 0) {
        throw new Error(
          `"${worker.name}" still has ${load.mappings} mapping${load.mappings === 1 ? '' : 's'} and ${load.jobs} job${load.jobs === 1 ? '' : 's'}. Delete them first, then remove the machine.`
        );
      }
      revokeWorker(db(), workerId, new Date().toISOString());
      deps.hub.disconnectWorker(workerId, 'This machine was removed from the hub.');
    },

    'app:getVersion': () => deps.getVersion(),
  };
}
