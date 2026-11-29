import { classifyChange, type SettingsChange, type SettingsOutcome, type WorkerSettingsView } from '../../shared/workerSettings';
import type { AllowedFolders } from './allowedFolders';
import type { WorkerLog } from './workerLog';
import { loadWorkerConfig, saveAllowedFolders, setPause } from './workerConfig';

/**
 * How the worker's own settings are read and changed at run time. The worker owns them: what it reports comes from its
 * `worker.json`, and a request from the hub is sorted by what it would do to those settings. A tightening is applied
 * (written, logged, and the live folder check updated so it holds from the next file on); a widening is not applied
 * on a hub's say-so alone. Everything, applied or refused, goes into the worker's log.
 */
export interface SettingsPort {
  /** The settings as `worker.json` has them now. */
  view(): WorkerSettingsView;
  /** Handles one request from the hub. Never throws: a problem is a refusal with a sentence. */
  apply(change: SettingsChange): SettingsOutcome;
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
  };
}

export function createSettingsPort(opts: SettingsPortOptions): SettingsPort {
  const view = (): WorkerSettingsView => readView(opts.dataDir, opts.foldersFromEnv);
  return {
    view,
    apply(change) {
      if (change.kind !== 'pause' && opts.foldersFromEnv !== undefined) {
        const message = 'This worker\'s folder list comes from FILESHUTTLE_WORKER_ALLOWED_FOLDERS, so it is changed where that is set, not from the hub.';
        opts.log.write('refused', `hub asked to change the folders: ${message}`);
        return { outcome: 'refused', message, settings: view() };
      }
      let current: WorkerSettingsView;
      try {
        current = view();
      } catch (err) {
        const message = `The worker could not read its own settings: ${err instanceof Error ? err.message : String(err)}`;
        opts.log.write('refused', `settings request refused: ${message}`);
        return { outcome: 'refused', message, settings: { version: 0, name: '', pause: { paused: false, by: null, since: null }, allowedFolders: [] } };
      }
      const classified = classifyChange(current, change);
      if (classified.effect === 'none') {
        return { outcome: 'unchanged', message: `Nothing to change: ${classified.describe}.`, settings: current };
      }
      if (classified.effect === 'widen') {
        // Step 3 turns this into a request that waits for proof from the owner's own device.
        const message = `This would give the machine more access (${classified.describe}), which the hub cannot do on its own. It has to be changed on the machine.`;
        opts.log.write('refused', `hub asked to ${classified.describe}: refused, it widens access`);
        return { outcome: 'refused', message, settings: current };
      }
      try {
        if (change.kind === 'pause') {
          const result = setPause(opts.dataDir, change.on, 'hub');
          if (result.refused) return { outcome: 'refused', message: result.refused, settings: view() };
        } else {
          saveAllowedFolders(opts.dataDir, classified.next.allowedFolders);
          opts.allowedFolders?.replace(classified.next.allowedFolders);
        }
      } catch (err) {
        const message = `The worker could not save the change: ${err instanceof Error ? err.message : String(err)}`;
        opts.log.write('refused', `hub asked to ${classified.describe}: ${message}`);
        return { outcome: 'refused', message, settings: current };
      }
      opts.log.write('settings', `hub asked to ${classified.describe}: applied`);
      return { outcome: 'applied', message: `Done: ${classified.describe}.`, settings: view() };
    },
  };
}
