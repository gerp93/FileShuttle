import { contextBridge, ipcRenderer } from 'electron';
import {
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

export interface FileShuttleAPI {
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

const api: FileShuttleAPI = {
  mappings: {
    list: () => ipcRenderer.invoke('mappings:list'),
    get: (id) => ipcRenderer.invoke('mappings:get', id),
    getStats: (id) => ipcRenderer.invoke('mappings:getStats', id),
    preview: (id) => ipcRenderer.invoke('mappings:preview', id),
    previewInput: (input) => ipcRenderer.invoke('mappings:previewInput', input),
  },
  jobs: {
    list: () => ipcRenderer.invoke('jobs:list'),
    get: (id) => ipcRenderer.invoke('jobs:get', id),
    create: (input) => ipcRenderer.invoke('jobs:create', input),
    update: (id, input) => ipcRenderer.invoke('jobs:update', id, input),
    delete: (id) => ipcRenderer.invoke('jobs:delete', id),
    clone: (id, name) => ipcRenderer.invoke('jobs:clone', id, name),
    addMapping: (jobId, input, position) => ipcRenderer.invoke('jobs:addMapping', jobId, input, position),
    updateMapping: (mappingId, input) => ipcRenderer.invoke('jobs:updateMapping', mappingId, input),
    removeMapping: (mappingId) => ipcRenderer.invoke('jobs:removeMapping', mappingId),
    reorderMappings: (jobId, mappingIds) => ipcRenderer.invoke('jobs:reorderMappings', jobId, mappingIds),
    setEnabled: (id, enabled) => ipcRenderer.invoke('jobs:setEnabled', id, enabled),
    getStats: (id) => ipcRenderer.invoke('jobs:getStats', id),
    preview: (id) => ipcRenderer.invoke('jobs:preview', id),
    run: (id) => ipcRenderer.invoke('jobs:run', id),
    cancel: (id) => ipcRenderer.invoke('jobs:cancel', id),
    getActive: () => ipcRenderer.invoke('jobs:getActive'),
    onProgress: (callback) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: RunProgressEvent) => callback(payload);
      ipcRenderer.on('run:progress', handler);
      return () => {
        ipcRenderer.removeListener('run:progress', handler);
      };
    },
    runAll: () => ipcRenderer.invoke('jobs:runAll'),
  },
  history: {
    list: (filter) => ipcRenderer.invoke('history:list', filter),
    getDetail: (runId) => ipcRenderer.invoke('history:getDetail', runId),
    undo: (runId) => ipcRenderer.invoke('history:undo', runId),
    purgeAll: () => ipcRenderer.invoke('history:purgeAll'),
  },
  settings: {
    getTheme: () => ipcRenderer.invoke('settings:getTheme'),
    setTheme: (themeId) => ipcRenderer.invoke('settings:setTheme', themeId),
    getStartup: () => ipcRenderer.invoke('settings:getStartup'),
    setStartup: (enabled) => ipcRenderer.invoke('settings:setStartup', enabled),
    getLogRetention: () => ipcRenderer.invoke('settings:getLogRetention'),
    setLogRetention: (id) => ipcRenderer.invoke('settings:setLogRetention', id),
    getOverwriteBackup: () => ipcRenderer.invoke('settings:getOverwriteBackup'),
    setOverwriteBackup: (enabled) => ipcRenderer.invoke('settings:setOverwriteBackup', enabled),
    getUnzipLimits: () => ipcRenderer.invoke('settings:getUnzipLimits'),
    setUnzipLimits: (limits) => ipcRenderer.invoke('settings:setUnzipLimits', limits),
  },
  dialogs: {
    pickFolder: (title, startAt) => ipcRenderer.invoke('dialogs:pickFolder', title, startAt),
    checkFolder: (folder, role, workerId) => ipcRenderer.invoke('dialogs:checkFolder', folder, role, workerId ?? null),
    listFolder: (folder, workerId) => ipcRenderer.invoke('dialogs:listFolder', folder, workerId ?? null),
  },
  shell: {
    openPath: (filePath) => ipcRenderer.invoke('shell:openPath', filePath),
  },
  dbLocation: {
    get: () => ipcRenderer.invoke('dbLocation:get'),
    browseExisting: () => ipcRenderer.invoke('dbLocation:browseExisting'),
    browseNew: () => ipcRenderer.invoke('dbLocation:browseNew'),
    set: (newPath) => ipcRenderer.invoke('dbLocation:set', newPath),
    resetToDefault: () => ipcRenderer.invoke('dbLocation:resetToDefault'),
  },
  app: {
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
  },
  remote: {
    getSettings: () => ipcRenderer.invoke('remote:getSettings'),
    setSettings: (input) => ipcRenderer.invoke('remote:setSettings', input),
    setPassword: (password) => ipcRenderer.invoke('remote:setPassword', password),
  },
  workers: {
    list: () => ipcRenderer.invoke('workers:list'),
    createPairCode: () => ipcRenderer.invoke('workers:createPairCode'),
    changeSettings: (workerId, change) => ipcRenderer.invoke('workers:changeSettings', workerId, change),
    listApprovals: (workerId) => ipcRenderer.invoke('workers:listApprovals', workerId),
    recentChanges: (workerId) => ipcRenderer.invoke('workers:recentChanges', workerId),
    beginPasskey: (workerId, label) => ipcRenderer.invoke('workers:beginPasskey', workerId, label),
    answerApproval: (workerId, request) => ipcRenderer.invoke('workers:answerApproval', workerId, request),
    remove: (workerId) => ipcRenderer.invoke('workers:remove', workerId),
  },
  hubLink: {
    getState: () => ipcRenderer.invoke('hubLink:getState'),
    connect: (input) => ipcRenderer.invoke('hubLink:connect', input),
    disconnect: () => ipcRenderer.invoke('hubLink:disconnect'),
    setAllowedFolders: (folders) => ipcRenderer.invoke('hubLink:setAllowedFolders', folders),
    suggestFolders: () => ipcRenderer.invoke('hubLink:suggestFolders'),
    sendDefinitions: (switchOff) => ipcRenderer.invoke('hubLink:sendDefinitions', switchOff),
    openHub: () => ipcRenderer.invoke('hubLink:openHub'),
  },
  updates: {
    check: () => ipcRenderer.invoke('updates:check'),
  },
};

contextBridge.exposeInMainWorld('fileshuttleAPI', api);

declare global {
  interface Window {
    fileshuttleAPI: FileShuttleAPI;
  }
}
