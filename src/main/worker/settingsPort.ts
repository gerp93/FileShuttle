import type { ApprovalOp, ApprovalResult, PendingApproval } from '../../shared/approvals';
import { classifyChange, type Classified, type SettingsChange, type SettingsOutcome, type WorkerSettingsView } from '../../shared/workerSettings';
import type { AllowedFolders } from './allowedFolders';
import { Approvals } from './approvals';
import type { WorkerLog } from './workerLog';
import { loadWorkerConfig, saveAllowedFolders, saveApprovers, setPause } from './workerConfig';

/**
 * How the worker's own settings are read and changed at run time. The worker owns them: what it reports comes from its
 * `worker.json`, and a request from the hub is sorted by what it would do to those settings. A tightening is applied
 * (written, logged, and the live folder check updated so it holds from the next file on). A widening is not applied on
 * a hub's say-so: it becomes a request that waits for a passkey signature (checked here) or for the person at the
 * machine (see approvals.ts). Everything, applied, refused or waiting, goes into the worker's log.
 */
export interface SettingsPort {
  /** The settings as `worker.json` has them now. */
  view(): WorkerSettingsView;
  /** Handles one request from the hub. Never throws: a problem is a refusal with a sentence. */
  apply(change: SettingsChange): SettingsOutcome;
  /** Handles one approval request from the hub (list, signature, deny, a new passkey). Never throws. */
  approval(op: ApprovalOp): ApprovalResult;
  /** The requests that wait for approval now. */
  pending(): PendingApproval[];
  /** The person at this machine confirms a request by its code. Never throws. */
  confirmLocal(codeOrId: string): SettingsOutcome;
  /** The person at this machine drops a request. */
  denyLocal(id: string): SettingsOutcome;
  /** Called after something that gave the machine more access was approved (for a notice on the machine itself). */
  onWidened?: (text: string) => void;
}

export interface SettingsPortOptions {
  dataDir: string;
  log: WorkerLog;
  /** The guard the executor checks every path against; it is brought in line with the folders after a change. */
  allowedFolders?: AllowedFolders;
  /**
   * The folder list given by FILESHUTTLE_WORKER_ALLOWED_FOLDERS (when the worker runs with it). That list wins over
   * `worker.json`, so it is what is reported, and the hub cannot change it: it is changed where the environment is set.
   */
  foldersFromEnv?: string;
}

/** The settings of a worker's data folder (and, when given, the folder list from the environment). */
export function readView(dataDir: string, foldersFromEnv?: string): WorkerSettingsView {
  const config = loadWorkerConfig({
    FILESHUTTLE_WORKER_DATA_DIR: dataDir,
    ...(foldersFromEnv !== undefined ? { FILESHUTTLE_WORKER_ALLOWED_FOLDERS: foldersFromEnv } : {}),
  });
  return {
    version: config.settingsVersion,
    name: config.name,
    pause: { paused: config.pause.paused, by: config.pause.by, since: config.pause.since },
    allowedFolders: config.allowedFolders.map((f) => ({ path: f.path, mode: f.mode, deletes: f.deletes })),
    approvers: config.approvers.map((a) => ({ id: a.id, label: a.label, addedAt: a.addedAt, origin: a.origin })),
  };
}

const EMPTY_VIEW: WorkerSettingsView = { version: 0, name: '', pause: { paused: false, by: null, since: null }, allowedFolders: [], approvers: [] };

/** The lines of the worker's log that tell what happened to its settings (what the hub page shows as "recent changes"). */
const RECENT_KINDS = /^\S+ (settings|approved|denied|request|refused)/;

export function createSettingsPort(opts: SettingsPortOptions): SettingsPort {
  /**
   * The settings version the live folder check is in line with. The first look only records it (the folder check the
   * worker started with is the truth then, whatever the file says); a later, different version means something changed
   * the settings on the machine itself.
   */
  let syncedVersion: number | null = null;
  const view = (): WorkerSettingsView => {
    const v = readView(opts.dataDir, opts.foldersFromEnv);
    // A change made on the machine itself (a person confirmed a request from the command line, or edited the file)
    // reaches the live folder check as soon as the settings are looked at again.
    if (syncedVersion === null) syncedVersion = v.version;
    else if (opts.allowedFolders && v.version !== syncedVersion) {
      opts.allowedFolders.replace(v.allowedFolders);
      syncedVersion = v.version;
    }
    return v;
  };

  /** Writes a change that has been allowed (a tightening, or a widening that was approved) and brings the live check in line. */
  const perform = (change: SettingsChange, classified: Classified, pauseBy: 'hub' | 'machine'): string | null => {
    if (change.kind === 'pause') {
      const result = setPause(opts.dataDir, change.on, pauseBy);
      return result.refused ?? null;
    }
    if (change.kind === 'removeApprover') {
      const config = loadWorkerConfig({ FILESHUTTLE_WORKER_DATA_DIR: opts.dataDir });
      saveApprovers(opts.dataDir, config.approvers.filter((a) => a.id !== change.id));
      return null;
    }
    saveAllowedFolders(opts.dataDir, classified.next.allowedFolders);
    opts.allowedFolders?.replace(classified.next.allowedFolders);
    return null;
  };

  const refuse = (message: string, settings: WorkerSettingsView): SettingsOutcome => ({ outcome: 'refused', message, settings });

  /** Applies a change that was approved by a passkey or by the person at the machine. */
  const applyApproved = (change: SettingsChange, via: string): SettingsOutcome => {
    let current: WorkerSettingsView;
    try {
      current = view();
    } catch (err) {
      return refuse(`The worker could not read its own settings: ${err instanceof Error ? err.message : String(err)}`, EMPTY_VIEW);
    }
    const classified = classifyChange(current, change);
    if (classified.effect === 'none') return { outcome: 'unchanged', message: `Nothing to change: ${classified.describe}.`, settings: current };
    try {
      const refused = perform(change, classified, 'machine');
      if (refused) return refuse(refused, view());
    } catch (err) {
      return refuse(`The worker could not save the change: ${err instanceof Error ? err.message : String(err)}`, current);
    }
    opts.log.write('settings', `approved (${via}): ${classified.describe}: applied`);
    return { outcome: 'applied', message: `Done: ${classified.describe}.`, settings: view() };
  };

  const port: SettingsPort = {
    view,
    pending: () => approvals.list(),
    confirmLocal: (codeOrId) => approvals.confirmLocal(codeOrId),
    denyLocal: (id) => approvals.deny(id, 'this machine'),
    approval(op) {
      switch (op.op) {
        case 'list':
          return { op: 'list', pending: approvals.list() };
        case 'recent':
          return { op: 'recent', lines: opts.log.recent(400).filter((l) => RECENT_KINDS.test(l)).slice(-40) };
        case 'registerBegin': {
          const made = approvals.registerBegin(op.label);
          if ('refused' in made) return { op: 'outcome', outcome: refuse(made.refused, view()) };
          return { op: 'registerBegin', registration: made };
        }
        case 'registerFinish':
          return { op: 'outcome', outcome: approvals.registerFinish(op.id, op.credential) };
        case 'submit':
          return { op: 'outcome', outcome: approvals.submit(op.id, op.assertion) };
        case 'deny':
          return { op: 'outcome', outcome: approvals.deny(op.id) };
      }
    },
    apply(change) {
      if (change.kind !== 'pause' && change.kind !== 'removeApprover' && opts.foldersFromEnv !== undefined) {
        const message = "This worker's folder list comes from FILESHUTTLE_WORKER_ALLOWED_FOLDERS, so it is changed where that is set, not from the hub.";
        opts.log.write('refused', `hub asked to change the folders: ${message}`);
        return refuse(message, view());
      }
      let current: WorkerSettingsView;
      try {
        current = view();
      } catch (err) {
        const message = `The worker could not read its own settings: ${err instanceof Error ? err.message : String(err)}`;
        opts.log.write('refused', `settings request refused: ${message}`);
        return refuse(message, EMPTY_VIEW);
      }
      if (change.kind === 'removeApprover' && current.approvers.length <= 1 && current.approvers.some((a) => a.id === change.id)) {
        const message = 'The last passkey can only be forgotten on the machine itself, so a machine is never left that the hub alone could reopen.';
        opts.log.write('refused', `hub asked to forget the last passkey: ${message}`);
        return refuse(message, current);
      }
      const classified = classifyChange(current, change);
      if (classified.effect === 'none') {
        return { outcome: 'unchanged', message: `Nothing to change: ${classified.describe}.`, settings: current };
      }
      if (classified.effect === 'widen') return approvals.requestChange(change, classified.describe);
      try {
        const refused = perform(change, classified, 'hub');
        if (refused) return refuse(refused, view());
      } catch (err) {
        const message = `The worker could not save the change: ${err instanceof Error ? err.message : String(err)}`;
        opts.log.write('refused', `hub asked to ${classified.describe}: ${message}`);
        return refuse(message, current);
      }
      opts.log.write('settings', `hub asked to ${classified.describe}: applied`);
      return { outcome: 'applied', message: `Done: ${classified.describe}.`, settings: view() };
    },
  };

  const approvals = new Approvals({
    dataDir: opts.dataDir,
    log: opts.log,
    view,
    applyApproved,
    onWidened: (text) => port.onWidened?.(text),
  });
  return port;
}
