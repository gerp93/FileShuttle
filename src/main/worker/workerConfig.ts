import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isSameFolder } from '../../shared/pathSafety';
import type { ScheduleSnapshot } from '../../shared/workerProtocol';
import { legacyFolderEntry, parseFolderEntry, sameFolderEntries, type AllowedFolderEntry } from './folderEntry';
import type { ScheduleStore } from './workerRuntime';

export class WorkerConfigError extends Error {}

/**
 * What `worker.json` holds. The hub's address and this machine's id come from pairing; the folders (each with
 * its mode and whether deleting is allowed) are this machine's own settings. `settingsVersion` goes up by one on
 * every change to those settings, so anyone comparing two copies can tell which is newer.
 */
export interface WorkerConfigFile {
  hubUrl?: string;
  workerId?: string;
  name?: string;
  settingsVersion?: number;
  allowedFolders?: AllowedFolderEntry[];
}

export interface WorkerConfig {
  dataDir: string;
  hubUrl: string | null;
  workerId: string | null;
  name: string;
  /** Version of the settings in `worker.json` (0 when the file has none yet). */
  settingsVersion: number;
  allowedFolders: AllowedFolderEntry[];
}

export const CONFIG_FILE = 'worker.json';

export function defaultWorkerDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir()
): string {
  if (platform === 'win32') {
    return path.win32.join(env.LOCALAPPDATA?.trim() || path.win32.join(home, 'AppData', 'Local'), 'FileShuttleWorker');
  }
  return path.join(env.XDG_DATA_HOME?.trim() || path.join(home, '.local', 'share'), 'fileshuttle-worker');
}

function readFile(dataDir: string): WorkerConfigFile {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dataDir, CONFIG_FILE), 'utf8');
  } catch {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WorkerConfigError(`${path.join(dataDir, CONFIG_FILE)} is not valid JSON.`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new WorkerConfigError(`${path.join(dataDir, CONFIG_FILE)} must hold a JSON object.`);
  }
  const o = parsed as Record<string, unknown>;
  const out: WorkerConfigFile = {};
  if (typeof o.hubUrl === 'string') out.hubUrl = o.hubUrl;
  if (typeof o.workerId === 'string') out.workerId = o.workerId;
  if (typeof o.name === 'string') out.name = o.name;
  if (typeof o.settingsVersion === 'number' && Number.isInteger(o.settingsVersion) && o.settingsVersion >= 0) out.settingsVersion = o.settingsVersion;
  if (Array.isArray(o.allowedFolders)) {
    // A plain path (the older form) keeps full rights; an object says what it allows, and says less when it leaves things out.
    out.allowedFolders = o.allowedFolders.map(parseFolderEntry).filter((f): f is AllowedFolderEntry => f !== null);
  }
  return out;
}

/** Writes `worker.json` in one step (a temporary file, then a rename), readable by this user only. */
function writeFile(dataDir: string, next: WorkerConfigFile): void {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, CONFIG_FILE);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}

/**
 * Brings an older `worker.json` up to the current form: folders written as plain paths become entries that say
 * what they allow (read-write, deletes on: exactly what they could do before, nothing more), and the settings
 * get a version. The old file is kept beside it once, as `worker.json.before-folder-modes`. Does nothing when
 * the file is missing, has no plain paths, or cannot be written. Returns true when it rewrote the file.
 */
export function upgradeWorkerFile(dataDir: string): boolean {
  const file = path.join(dataDir, CONFIG_FILE);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { allowedFolders?: unknown };
    if (!Array.isArray(raw.allowedFolders) || !raw.allowedFolders.some((f) => typeof f === 'string')) return false;
    const backup = `${file}.before-folder-modes`;
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
    const current = readFile(dataDir);
    writeFile(dataDir, { ...current, settingsVersion: (current.settingsVersion ?? 0) + 1, allowedFolders: current.allowedFolders ?? [] });
    return true;
  } catch {
    return false;
  }
}

/** Splits FILESHUTTLE_WORKER_ALLOWED_FOLDERS: ":" on Linux/macOS, ";" on Windows (the platform's PATH separator). */
export function splitFolderList(value: string, delimiter: string = path.delimiter): string[] {
  return value
    .split(delimiter)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/**
 * Settings: environment first (FILESHUTTLE_WORKER_DATA_DIR / _HUB / _NAME / _ALLOWED_FOLDERS), then
 * `worker.json` in the data folder. The allowed folders are set here, on the worker, and nowhere else.
 */
export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const dataDirText = env.FILESHUTTLE_WORKER_DATA_DIR?.trim();
  const dataDir = dataDirText ? dataDirText : defaultWorkerDataDir(env);
  if (!path.isAbsolute(dataDir)) throw new WorkerConfigError(`FILESHUTTLE_WORKER_DATA_DIR must be an absolute path (got "${dataDir}").`);
  upgradeWorkerFile(dataDir);
  const file = readFile(dataDir);
  const folderEnv = env.FILESHUTTLE_WORKER_ALLOWED_FOLDERS;
  return {
    dataDir: path.normalize(dataDir),
    hubUrl: env.FILESHUTTLE_WORKER_HUB?.trim() || file.hubUrl || null,
    workerId: file.workerId ?? null,
    name: env.FILESHUTTLE_WORKER_NAME?.trim() || file.name || os.hostname(),
    settingsVersion: file.settingsVersion ?? 0,
    // The environment variable lists plain paths, which keep full rights (as before folders had modes).
    allowedFolders: folderEnv !== undefined ? splitFolderList(folderEnv).map(legacyFolderEntry) : (file.allowedFolders ?? []),
  };
}

/** Saves what pairing learned, keeping the allowed folders (and their version) as they are. */
export function savePairing(dataDir: string, pairing: { hubUrl: string; workerId: string; name: string }): void {
  const existing = readFile(dataDir);
  writeFile(dataDir, { ...existing, ...pairing, allowedFolders: existing.allowedFolders ?? [] });
}

/** The worker's copy of the schedule. A plain file in the data folder; the hub's copy is the truth. */
export function createScheduleStore(dataDir: string): ScheduleStore {
  const file = path.join(dataDir, 'schedule.json');
  return {
    load() {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown; schedule?: ScheduleSnapshot };
        if (typeof parsed.version !== 'number' || !parsed.schedule || !Array.isArray(parsed.schedule.jobs)) return null;
        return { version: parsed.version, schedule: parsed.schedule };
      } catch {
        return null;
      }
    },
    save(version, schedule) {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ version, schedule }), { mode: 0o600 });
      fs.renameSync(temp, file);
    },
  };
}

/**
 * Saves the folders this machine allows, keeping the rest of the file. A plain path that is already in the list
 * keeps the rights it has; a new plain path gets the rights plain paths always had (read-write, deletes on), which
 * is what the older settings page offers. Anything else is an entry saying what it allows. The version goes up
 * by one only when the list really changed. Returns the settings version now in the file.
 */
export function saveAllowedFolders(dataDir: string, folders: readonly (string | AllowedFolderEntry)[]): number {
  const existing = readFile(dataDir);
  const before = existing.allowedFolders ?? [];
  const next: AllowedFolderEntry[] = [];
  for (const folder of folders) {
    let entry: AllowedFolderEntry | null;
    if (typeof folder === 'string') {
      const text = parseFolderEntry(folder);
      entry = text ? (before.find((e) => isSameFolder(e.path, text.path)) ?? text) : null;
    } else {
      entry = parseFolderEntry(folder);
    }
    if (entry && !next.some((e) => isSameFolder(e.path, entry.path))) next.push(entry);
  }
  const version = existing.settingsVersion ?? 0;
  if (existing.allowedFolders !== undefined && sameFolderEntries(before, next)) return version;
  writeFile(dataDir, { ...existing, settingsVersion: version + 1, allowedFolders: next });
  return version + 1;
}

/** Forgets the pairing (hub address and machine id), keeping the allowed folders the person chose. */
export function clearPairing(dataDir: string): void {
  const { hubUrl: _hubUrl, workerId: _workerId, ...rest } = readFile(dataDir);
  void _hubUrl;
  void _workerId;
  writeFile(dataDir, rest);
}
