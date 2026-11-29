import { cleanFolderInput } from '../../shared/pathSafety';

/**
 * One allowed folder on a worker, with what is allowed inside it.
 *
 *   mode 'read'        the folder may be the source of a copy or a zip and may be browsed; nothing in it changes
 *   mode 'read-write'  files may also be written into it (copies, zips, unzipped folders, undo putting files back)
 *   deletes            only with 'read-write': files may also leave the folder (a delete, a move out, an unzip that
 *                      consumes its zip, an undo that removes a copy). Off unless it is switched on.
 */
export type FolderMode = 'read' | 'read-write';

export interface AllowedFolderEntry {
  path: string;
  mode: FolderMode;
  deletes: boolean;
}

/**
 * A plain path, which is how `worker.json` and FILESHUTTLE_WORKER_ALLOWED_FOLDERS listed folders before folders had
 * modes. Such a folder keeps everything it could do then (write and delete), so an existing setup does not stop
 * working. It is only ever tightened from here on, never widened by this reading.
 */
export function legacyFolderEntry(folder: string): AllowedFolderEntry {
  return { path: cleanFolderInput(folder), mode: 'read-write', deletes: true };
}

/**
 * Reads one folder from a settings file: a plain path (the older form) or an object. In an object a missing or
 * unknown `mode` means `'read'` and a missing `deletes` means off, so a hand-written entry never has more rights
 * than it says. Returns null for anything that is not a folder.
 */
export function parseFolderEntry(value: unknown): AllowedFolderEntry | null {
  if (typeof value === 'string') {
    const text = cleanFolderInput(value);
    return text ? legacyFolderEntry(text) : null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  if (typeof o.path !== 'string') return null;
  const folder = cleanFolderInput(o.path);
  if (!folder) return null;
  const mode: FolderMode = o.mode === 'read-write' ? 'read-write' : 'read';
  return { path: folder, mode, deletes: mode === 'read-write' && o.deletes === true };
}

/** The same folder with the same rights, ignoring the order of the keys. */
export function sameFolderEntries(a: readonly AllowedFolderEntry[], b: readonly AllowedFolderEntry[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((entry, i) => entry.path === b[i].path && entry.mode === b[i].mode && entry.deletes === b[i].deletes);
}
