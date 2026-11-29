import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isSameFolder } from '../../shared/pathSafety';
import type { ScheduleSnapshot } from '../../shared/workerProtocol';
import { legacyFolderEntry, parseFolderEntry, sameFolderEntries, type AllowedFolderEntry } from './folderEntry';
import { NOT_PAUSED, type PauseBy, type PauseState } from './workerState';
import { WorkerLog } from './workerLog';
import type { ScheduleStore } from './workerRuntime';

export class WorkerConfigError extends Error {}

/**
 * A registered passkey that may approve a widening. The public key and the counter live here, on the worker, and the
 * worker checks every signature against them itself; the hub only ever sees `ApproverView` (no key).
 */
export interface ApproverRecord {
  /** The credential id (base64url). */
  id: string;
  label: string;
  /** The public key as SPKI DER, base64url. */
  publicKey: string;
  /** COSE algorithm: -7 (ES256) or -257 (RS256). */
  alg: number;
  /** The hub host name and address the passkey was made for. */
  rpId: string;
  origin: string;
  signCount: number;
  addedAt: string;
  /** What approved adding it: `machine` (confirmed on this machine) or `passkey:<label>`. */
  addedBy: string;
}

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
  /** Present only while paused. */
  paused?: { by: PauseBy; since: string };
  approvers?: ApproverRecord[];
}

export interface WorkerConfig {
  dataDir: string;
  hubUrl: string | null;
  workerId: string | null;
  name: string;
  /** Version of the settings in `worker.json` (0 when the file has none yet). */
  settingsVersion: number;
  allowedFolders: AllowedFolderEntry[];
  /** The pause switch (not paused when the file says nothing). */
  pause: PauseState;
  /** The passkeys that may approve a widening. */
  approvers: ApproverRecord[];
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
  if (Array.isArray(o.approvers)) out.approvers = o.approvers.map(parseApprover).filter((a): a is ApproverRecord => a !== null);
  const p = o.paused;
  if (typeof p === 'object' && p !== null && !Array.isArray(p)) {
    const by = (p as Record<string, unknown>).by;
    const since = (p as Record<string, unknown>).since;
    // An unreadable pause still pauses: the safe reading of a damaged switch is "stopped".
    out.paused = { by: by === 'hub' ? 'hub' : 'machine', since: typeof since === 'string' ? since : '' };
  } else if (p === true) {
    out.paused = { by: 'machine', since: '' };
  }
  return out;
}

function parseApprover(value: unknown): ApproverRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
  if (!str(o.id) || !str(o.label) || !str(o.publicKey) || typeof o.alg !== 'number' || !str(o.rpId) || !str(o.origin)) return null;
  return {
    id: o.id,
    label: o.label,
    publicKey: o.publicKey,
    alg: o.alg,
    rpId: o.rpId,
    origin: o.origin,
    signCount: typeof o.signCount === 'number' && Number.isInteger(o.signCount) && o.signCount >= 0 ? o.signCount : 0,
    addedAt: typeof o.addedAt === 'string' ? o.addedAt : '',
    addedBy: typeof o.addedBy === 'string' ? o.addedBy : 'machine',
  };
}

function pauseOf(file: WorkerConfigFile): PauseState {
  return file.paused ? { paused: true, by: file.paused.by, since: file.paused.since || null } : NOT_PAUSED;
}

/** The pause switch as `worker.json` has it now. A missing file is not paused. */
export function readPause(dataDir: string): PauseState {
  return pauseOf(readFile(dataDir));
}

/**
 * Reads the pause switch again only when `worker.json` changed (its modification time or size), so a running worker
 * can check it before every run, and the person at the machine can flip it from a command or a tray icon without
 * any message passing between them. An unreadable file reads as paused.
 */
export function createPauseReader(dataDir: string): () => PauseState {
  const file = path.join(dataDir, CONFIG_FILE);
  let stamp = '';
  let cached: PauseState = NOT_PAUSED;
  return () => {
    let key = 'none';
    try {
      const st = fs.statSync(file);
      key = `${st.mtimeMs}:${st.size}`;
    } catch {
      return NOT_PAUSED;
    }
    if (key === stamp) return cached;
    try {
      cached = readPause(dataDir);
    } catch {
      cached = { paused: true, by: 'machine', since: null };
    }
    stamp = key;
    return cached;
  };
}

/**
 * Pauses or resumes the worker. Switching on is always allowed. Switching off is refused when the pause was set on
 * the machine and the request comes from the hub (`by: 'hub'`): a pause set at the machine is lifted only there.
 * Returns what happened. The settings version goes up by one only when the switch really changed, and the change
 * is written to the worker's log.
 */
export function setPause(
  dataDir: string,
  on: boolean,
  by: PauseBy
): { changed: boolean; refused?: string; settingsVersion: number; pause: PauseState } {
  const existing = readFile(dataDir);
  const current = pauseOf(existing);
  const version = existing.settingsVersion ?? 0;
  const log = new WorkerLog(dataDir);
  if (!on && current.paused && current.by === 'machine' && by === 'hub') {
    const refused = 'The pause was set on the machine itself, so it can only be lifted there.';
    log.write('refused', `resume asked by the hub: ${refused}`);
    return { changed: false, refused, settingsVersion: version, pause: current };
  }
  if (on === current.paused) return { changed: false, settingsVersion: version, pause: current };
  const next: WorkerConfigFile = { ...existing, settingsVersion: version + 1, allowedFolders: existing.allowedFolders ?? [] };
  if (on) next.paused = { by, since: new Date().toISOString() };
  else delete next.paused;
  writeFile(dataDir, next);
  log.write('settings', on ? `paused by the ${by}` : `resumed by the ${by}`);
  return { changed: true, settingsVersion: version + 1, pause: pauseOf(next) };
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
    pause: pauseOf(file),
    approvers: file.approvers ?? [],
  };
}

/** Saves what pairing learned, keeping the allowed folders (and their version) as they are. */
export function savePairing(dataDir: string, pairing: { hubUrl: string; workerId: string; name: string }): void {
  const existing = readFile(dataDir);
  writeFile(dataDir, { ...existing, ...pairing, allowedFolders: existing.allowedFolders ?? [] });
  new WorkerLog(dataDir).write('settings', `paired with the hub as "${pairing.name}"`);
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
  new WorkerLog(dataDir).write(
    'settings',
    `allowed folders changed (version ${version + 1}): ${next.map((e) => `${e.path} [${e.mode}${e.deletes ? ', deletes' : ''}]`).join('; ') || 'none'}`
  );
  return version + 1;
}

/** Forgets the pairing (hub address and machine id), keeping the allowed folders the person chose. */
export function clearPairing(dataDir: string): void {
  const { hubUrl: _hubUrl, workerId: _workerId, ...rest } = readFile(dataDir);
  void _hubUrl;
  void _workerId;
  writeFile(dataDir, rest);
}

/**
 * Saves the registered passkeys, keeping the rest of the file. The settings version goes up by one only when the list
 * really changed (a passkey added or forgotten). Returns the settings version now in the file.
 */
export function saveApprovers(dataDir: string, approvers: readonly ApproverRecord[]): number {
  const existing = readFile(dataDir);
  const before = existing.approvers ?? [];
  const version = existing.settingsVersion ?? 0;
  const same = before.length === approvers.length && before.every((a, i) => a.id === approvers[i].id && a.label === approvers[i].label);
  if (same) return version;
  writeFile(dataDir, { ...existing, settingsVersion: version + 1, allowedFolders: existing.allowedFolders ?? [], approvers: [...approvers] });
  new WorkerLog(dataDir).write('settings', `registered passkeys changed (version ${version + 1}): ${approvers.map((a) => a.label).join('; ') || 'none'}`);
  return version + 1;
}

/** Remembers a passkey's signature counter after a good signature. Not a change to the settings, so the version stays. */
export function saveApproverCounter(dataDir: string, id: string, signCount: number): void {
  const existing = readFile(dataDir);
  if (!existing.approvers?.some((a) => a.id === id)) return;
  writeFile(dataDir, { ...existing, allowedFolders: existing.allowedFolders ?? [], approvers: existing.approvers.map((a) => (a.id === id ? { ...a, signCount } : a)) });
}
