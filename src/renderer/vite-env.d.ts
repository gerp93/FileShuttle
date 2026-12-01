/// <reference types="vite/client" />

import type {
  CreateJobInput,
  CreateMappingInput,
  DbLocationInfo,
  FileOutcome,
  FolderCheck,
  FolderListing,
  FolderRole,
  HistoryListFilter,
  JobPreview,
  JobMappingInput,
  JobRecord,
  LogRetentionId,
  MappingRecord,
  PurgeResult,
  HubLinkState,
  PairCodeInfo,
  WorkerInfo,
  RemoteSettingsInput,
  RemoteState,
  RunAllSummary,
  RunResult,
  RunStats,
  RunProgressEvent,
  RunSummary,
  StepPreview,
  UnzipLimitsSetting,
  UpdateCheckResult,
  UpdateJobInput,
  UpdateMappingInput,
} from '../shared/types';
import type { SettingsChange, SettingsOutcome } from '../shared/workerSettings';
import type { ApprovalOp, PendingApproval, RegistrationOptions } from '../shared/approvals';

interface FileShuttleAPI {
  mappings: {
    list: () => Promise<MappingRecord[]>;
    get: (id: number) => Promise<MappingRecord | null>;
    getStats: (id: number) => Promise<RunStats>;
    preview: (id: number) => Promise<StepPreview>;
    previewInput: (input: CreateMappingInput) => Promise<StepPreview>;
  };
  jobs: {
    list: () => Promise<JobRecord[]>;
    get: (id: number) => Promise<JobRecord | null>;
    create: (input: CreateJobInput) => Promise<number>;
    update: (id: number, input: UpdateJobInput) => Promise<JobRecord | null>;
    delete: (id: number) => Promise<void>;
    /** A copy of the job and its mappings, switched off. */
    clone: (id: number, name?: string) => Promise<number>;
    addMapping: (jobId: number, input: JobMappingInput, position?: number) => Promise<number>;
    updateMapping: (mappingId: number, input: UpdateMappingInput) => Promise<void>;
    removeMapping: (mappingId: number) => Promise<void>;
    reorderMappings: (jobId: number, mappingIds: number[]) => Promise<void>;
    setEnabled: (id: number, enabled: boolean) => Promise<void>;
    getStats: (id: number) => Promise<RunStats>;
    preview: (id: number) => Promise<JobPreview>;
    run: (id: number) => Promise<RunResult>;
    cancel: (id: number) => Promise<boolean>;
    getActive: () => Promise<RunProgressEvent[]>;
    /** Subscribe to live progress for all runs. Returns an unsubscribe function. */
    onProgress: (callback: (event: RunProgressEvent) => void) => () => void;
    runAll: () => Promise<RunAllSummary>;
  };
  history: {
    list: (filter?: HistoryListFilter | number | null) => Promise<RunSummary[]>;
    getDetail: (runId: number) => Promise<FileOutcome[]>;
    undo: (runId: number) => Promise<RunResult>;
    purgeAll: () => Promise<PurgeResult>;
  };
  settings: {
    getTheme: () => Promise<string | null>;
    setTheme: (themeId: string) => Promise<void>;
    getStartup: () => Promise<{ supported: boolean; enabled: boolean }>;
    setStartup: (enabled: boolean) => Promise<void>;
    getLogRetention: () => Promise<LogRetentionId>;
    setLogRetention: (id: LogRetentionId) => Promise<PurgeResult>;
    getOverwriteBackup: () => Promise<boolean>;
    setOverwriteBackup: (enabled: boolean) => Promise<void>;
    getUnzipLimits: () => Promise<UnzipLimitsSetting>;
    setUnzipLimits: (limits: UnzipLimitsSetting) => Promise<void>;
  };
  dialogs: {
    pickFolder: (title: string, startAt?: string) => Promise<string | null>;
    /** `workerId` names the machine whose folders are meant (none = the one running the app). */
    checkFolder: (folder: string, role: FolderRole, workerId?: string | null) => Promise<FolderCheck>;
    /** Subfolders of a folder (the roots with no path). What the phone's folder browser uses. */
    listFolder: (folder?: string | null, workerId?: string | null) => Promise<FolderListing>;
  };
  shell: {
    openPath: (filePath: string) => Promise<string>;
  };
  dbLocation: {
    get: () => Promise<DbLocationInfo>;
    browseExisting: () => Promise<string | null>;
    browseNew: () => Promise<string | null>;
    set: (newPath: string) => Promise<{ success: boolean }>;
    resetToDefault: () => Promise<{ success: boolean }>;
  };
  app: {
    getVersion: () => Promise<string>;
  };
  /** Remote access (open File Shuttle from the phone). Configured on the PC only. */
  remote: {
    getSettings: () => Promise<RemoteState>;
    setSettings: (input: RemoteSettingsInput) => Promise<RemoteState>;
    setPassword: (password: string) => Promise<RemoteState>;
  };
  /** Machines that run jobs (Settings > Machines). */
  workers: {
    list: () => Promise<WorkerInfo[]>;
    createPairCode: () => Promise<PairCodeInfo>;
    changeSettings: (workerId: string, change: SettingsChange) => Promise<SettingsOutcome>;
    listApprovals: (workerId: string) => Promise<PendingApproval[]>;
    recentChanges: (workerId: string) => Promise<string[]>;
    beginPasskey: (workerId: string, label: string) => Promise<RegistrationOptions>;
    answerApproval: (workerId: string, request: ApprovalOp) => Promise<SettingsOutcome>;
    remove: (workerId: string) => Promise<boolean>;
  };
  /** Connect this computer to a hub on another computer, so it runs the hub's jobs (Settings, desktop only). */
  hubLink: {
    getState: () => Promise<HubLinkState>;
    connect: (input: { hubUrl: string; code: string; name?: string }) => Promise<HubLinkState>;
    disconnect: () => Promise<HubLinkState>;
    setAllowedFolders: (folders: string[]) => Promise<HubLinkState>;
    suggestFolders: () => Promise<string[]>;
    sendDefinitions: (switchOff: boolean) => Promise<{ mappings: number; jobs: number }>;
    openHub: () => Promise<void>;
  };
  updates: {
    check: () => Promise<UpdateCheckResult>;
  };
}

declare global {
  interface Window {
    fileshuttleAPI: FileShuttleAPI;
  }
}

export {};
