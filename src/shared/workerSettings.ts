/**
 * A worker's own settings as the hub sees and asks to change them. The worker owns them (in its `worker.json`) and
 * enforces them; the hub shows the last copy the worker reported and sends change requests. The worker sorts every
 * request itself, from what the change would do to its current settings, never from a label the hub puts on it.
 *
 * Plain data and pure functions only (no fs, no Electron), so the hub, the worker and the page share them.
 */

import { parseApproverViews, parsePending, type ApproverView, type PendingApproval } from './approvals';

export type FolderMode = 'read' | 'read-write';

/** One allowed folder and what is allowed in it. `deletes` only means something with 'read-write'. */
export interface FolderRule {
  path: string;
  mode: FolderMode;
  deletes: boolean;
}

export interface PauseView {
  paused: boolean;
  by: 'machine' | 'hub' | null;
  since: string | null;
}

/** What a worker reports about itself. `version` goes up by one on every change to these settings. */
export interface WorkerSettingsView {
  version: number;
  name: string;
  pause: PauseView;
  allowedFolders: FolderRule[];
  /** The passkeys that may approve a widening (protocol 4; empty or absent on an older worker). */
  approvers: ApproverView[];
}

/**
 * A change the hub asks for.
 *   removeFolder  take a folder away
 *   setFolder     add a folder, or change what an allowed one allows
 *   pause         pause (on = true) or resume (on = false)
 *   removeApprover  forget a registered passkey (never the last one: that is done on the machine)
 */
export type SettingsChange =
  | { kind: 'removeFolder'; path: string }
  | { kind: 'setFolder'; path: string; mode: FolderMode; deletes: boolean }
  | { kind: 'pause'; on: boolean }
  | { kind: 'removeApprover'; id: string };

/**
 *   tighten   gives the machine less to do (a folder removed, write or delete access taken away, a pause): applied at once
 *   harmless  changes nothing that matters for safety (lifting a pause the hub itself set)
 *   widen     gives the machine more to do (a new folder, more rights, lifting a pause set on the machine): needs approval
 *   none      the setting already is what was asked
 */
export type ChangeEffect = 'tighten' | 'harmless' | 'widen' | 'none';

export interface Classified {
  effect: ChangeEffect;
  /** The settings if the change were applied (version not yet raised). */
  next: WorkerSettingsView;
  /** A plain sentence about what the change does, for the log and the hub page. */
  describe: string;
}

/** How much a folder rule allows: 0 read only, 1 read-write, 2 read-write with deletes. */
export function rank(rule: Pick<FolderRule, 'mode' | 'deletes'>): number {
  if (rule.mode === 'read') return 0;
  return rule.deletes ? 2 : 1;
}

export function describeRule(rule: Pick<FolderRule, 'mode' | 'deletes'>): string {
  return ['read only', 'read-write, deletes off', 'read-write, deletes allowed'][rank(rule)];
}

/** Folder paths are the same when they match ignoring case, slashes direction and a trailing slash. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => {
    let t = p.trim().replace(/\\/g, '/');
    while (t.length > 1 && t.endsWith('/') && !/^[a-zA-Z]:\/$/.test(t)) t = t.slice(0, -1);
    return /^([a-zA-Z]:\/|\/\/)/.test(t) ? t.toLowerCase() : t;
  };
  return norm(a) === norm(b);
}

function cleanPath(value: string): string {
  let text = value.trim();
  if (text.length >= 2 && /^(["'])[\s\S]*\1$/.test(text)) text = text.slice(1, -1).trim();
  return text;
}

/**
 * What a change would do to these settings. Asking for what is already so is 'none'. The decision depends only on
 * the current settings and the change.
 */
export function classifyChange(current: WorkerSettingsView, change: SettingsChange): Classified {
  switch (change.kind) {
    case 'removeFolder': {
      const found = current.allowedFolders.find((f) => samePath(f.path, change.path));
      if (!found) return { effect: 'none', next: current, describe: `${change.path} is not an allowed folder` };
      return {
        effect: 'tighten',
        next: { ...current, allowedFolders: current.allowedFolders.filter((f) => f !== found) },
        describe: `remove the folder ${found.path}`,
      };
    }
    case 'setFolder': {
      const path = cleanPath(change.path);
      const wanted: FolderRule = { path, mode: change.mode, deletes: change.mode === 'read-write' && change.deletes };
      const found = current.allowedFolders.find((f) => samePath(f.path, path));
      if (!found) {
        return {
          effect: 'widen',
          next: { ...current, allowedFolders: [...current.allowedFolders, wanted] },
          describe: `add the folder ${path} (${describeRule(wanted)})`,
        };
      }
      const from = rank(found);
      const to = rank(wanted);
      if (to === from) return { effect: 'none', next: current, describe: `${found.path} already is ${describeRule(found)}` };
      return {
        effect: to < from ? 'tighten' : 'widen',
        next: { ...current, allowedFolders: current.allowedFolders.map((f) => (f === found ? { ...found, mode: wanted.mode, deletes: wanted.deletes } : f)) },
        describe: `change ${found.path} from ${describeRule(found)} to ${describeRule(wanted)}`,
      };
    }
    case 'pause': {
      const p = current.pause;
      if (change.on) {
        if (p.paused) return { effect: 'none', next: current, describe: 'already paused' };
        return { effect: 'tighten', next: { ...current, pause: { paused: true, by: 'hub', since: null } }, describe: 'pause this machine' };
      }
      if (!p.paused) return { effect: 'none', next: current, describe: 'not paused' };
      // A pause set on the machine is lifted only on the machine (or with approval).
      return {
        effect: p.by === 'hub' ? 'harmless' : 'widen',
        next: { ...current, pause: { paused: false, by: null, since: null } },
        describe: p.by === 'hub' ? 'resume this machine (the hub paused it)' : 'resume this machine (it was paused on the machine itself)',
      };
    }
    case 'removeApprover': {
      const found = current.approvers.find((a) => a.id === change.id);
      if (!found) return { effect: 'none', next: current, describe: 'that passkey is not registered' };
      return {
        effect: 'tighten',
        next: { ...current, approvers: current.approvers.filter((a) => a !== found) },
        describe: `forget the passkey "${found.label}"`,
      };
    }
  }
}

/** What a worker answers to a change request. */
export interface SettingsOutcome {
  /**
   *   applied         done (a tightening or a harmless change)
   *   unchanged       the setting already was what was asked
   *   refused         the worker will not do it, with the reason in `message`
   *   needs_approval  it widens access and waits for proof that the owner is at a known device
   */
  outcome: 'applied' | 'unchanged' | 'refused' | 'needs_approval';
  message: string;
  /** The settings after the request (the same as before unless it was applied). */
  settings: WorkerSettingsView;
  /** With `needs_approval`: the request that now waits (what exactly will change, its challenge and its code). */
  pending?: PendingApproval;
}

// ---- reading what comes from the other side ---------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MAX_FOLDERS = 200;
const MAX_TEXT = 1000;

/** Checks a settings report from a worker. Anything odd gives null (the hub keeps what it had). */
export function parseSettingsView(value: unknown): WorkerSettingsView | null {
  if (!isObject(value)) return null;
  if (!Number.isInteger(value.version) || (value.version as number) < 0) return null;
  if (typeof value.name !== 'string' || value.name.length > 200) return null;
  const p = value.pause;
  if (!isObject(p) || typeof p.paused !== 'boolean') return null;
  const by = p.by === 'machine' || p.by === 'hub' ? p.by : null;
  const since = typeof p.since === 'string' && p.since.length <= 100 ? p.since : null;
  if (!Array.isArray(value.allowedFolders) || value.allowedFolders.length > MAX_FOLDERS) return null;
  const approvers = parseApproverViews(value.approvers);
  if (!approvers) return null;
  const folders: FolderRule[] = [];
  for (const f of value.allowedFolders) {
    if (!isObject(f) || typeof f.path !== 'string' || f.path.length === 0 || f.path.length > MAX_TEXT) return null;
    if (f.mode !== 'read' && f.mode !== 'read-write') return null;
    folders.push({ path: f.path, mode: f.mode, deletes: f.mode === 'read-write' && f.deletes === true });
  }
  return {
    version: value.version as number,
    name: value.name,
    pause: { paused: p.paused, by: p.paused ? (by ?? 'machine') : null, since: p.paused ? since : null },
    allowedFolders: folders,
    approvers,
  };
}

/** Checks a change request from the hub page. */
export function parseSettingsChange(value: unknown): SettingsChange | null {
  if (!isObject(value)) return null;
  const folder = (): string | null => (typeof value.path === 'string' && value.path.trim().length > 0 && value.path.length <= MAX_TEXT ? value.path : null);
  switch (value.kind) {
    case 'removeFolder': {
      const path = folder();
      return path ? { kind: 'removeFolder', path } : null;
    }
    case 'setFolder': {
      const path = folder();
      if (!path || (value.mode !== 'read' && value.mode !== 'read-write') || typeof value.deletes !== 'boolean') return null;
      return { kind: 'setFolder', path, mode: value.mode, deletes: value.deletes };
    }
    case 'pause':
      return typeof value.on === 'boolean' ? { kind: 'pause', on: value.on } : null;
    case 'removeApprover':
      return typeof value.id === 'string' && /^[A-Za-z0-9_-]{1,1400}$/.test(value.id) ? { kind: 'removeApprover', id: value.id } : null;
  }
  return null;
}

/** Checks a worker's answer to a change request. */
export function parseSettingsOutcome(value: unknown): SettingsOutcome | null {
  if (!isObject(value)) return null;
  if (!['applied', 'unchanged', 'refused', 'needs_approval'].includes(String(value.outcome))) return null;
  if (typeof value.message !== 'string') return null;
  const settings = parseSettingsView(value.settings);
  if (!settings) return null;
  const out: SettingsOutcome = { outcome: value.outcome as SettingsOutcome['outcome'], message: value.message.slice(0, MAX_TEXT), settings };
  if (value.pending !== undefined && value.pending !== null) {
    const pending = parsePending(value.pending);
    if (!pending) return null;
    out.pending = pending;
  }
  return out;
}
