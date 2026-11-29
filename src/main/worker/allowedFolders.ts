import * as fs from 'fs';
import * as path from 'path';
import { cleanFolderInput } from '../../shared/pathSafety';
import type { ActionType, FolderCheck, FolderEntry, FolderListing, FileOutcome, MappingConfig } from '../../shared/types';
import { legacyFolderEntry, type AllowedFolderEntry } from './folderEntry';

/**
 * What a path is wanted for, from least to most:
 *   read    look at it, list it, use it as the source of a copy or a zip
 *   write   put files into it (a copy, a zip, an unzipped folder, an undo putting a file back)
 *   delete  take files out of it (a delete, a move out, an unzip consuming its zip, an undo removing a copy)
 */
export type Need = 'read' | 'write' | 'delete';

/**
 * The folders a remote worker may touch, and what it may do in each. The list is set on the worker
 * machine only (its config file or environment); the hub cannot read or change it. A path that is not
 * inside one of the listed folders is refused: a job's source and destination, folder browsing and
 * checking, previews, and everything an undo would put back. An empty list refuses everything.
 *
 * Inside a listed folder the folder's own rights apply: a 'read' folder refuses anything that would
 * write to it, and deleting (including a move out, an unzip that consumes its zip, and an undo that
 * removes a copy) needs 'read-write' with deletes switched on. When listed folders sit inside each
 * other the innermost one decides, so a read-only folder can be carved out of a writable one.
 *
 * Paths are compared after their symlinks are resolved (the nearest existing ancestor is
 * resolved, the rest of the path is appended), so a link inside an allowed folder that points
 * elsewhere does not open a way out. A path with a `..` segment is refused outright rather than
 * guessed at. On Windows the comparison ignores case.
 */
export class AllowedFolders {
  private entries: AllowedFolderEntry[] = [];

  /** Plain strings are the older form of the list and keep full rights (see `legacyFolderEntry`). */
  constructor(folders: readonly (string | AllowedFolderEntry)[]) {
    this.replace(folders);
  }

  /**
   * Swaps in a new list of folders. The executor holds this same object, so a change the worker accepted
   * (a folder taken away, a folder made read-only) holds from the very next path it checks.
   */
  replace(folders: readonly (string | AllowedFolderEntry)[]): void {
    this.entries = folders
      .map((f) => (typeof f === 'string' ? legacyFolderEntry(f) : { ...f, path: cleanFolderInput(f.path) }))
      .filter((entry) => entry.path.length > 0 && path.isAbsolute(entry.path))
      .map((entry) => ({ ...entry, deletes: entry.mode === 'read-write' && entry.deletes }));
  }

  /** True when no folder is allowed (so everything is refused). */
  get isEmpty(): boolean {
    return this.entries.length === 0;
  }

  /** The configured folders, as written. Shown by the folder browser as its starting points. */
  list(): string[] {
    return this.entries.map((entry) => entry.path);
  }

  /** The configured folders with their rights. */
  rules(): AllowedFolderEntry[] {
    return this.entries.map((entry) => ({ ...entry }));
  }

  /**
   * A sentence for the person at the hub: why a path was refused. Null when the path is allowed for
   * what it is wanted for (reading, by default).
   */
  async problemWith(target: string, need: Need = 'read'): Promise<string | null> {
    if (this.isEmpty) {
      return 'This machine has no allowed folders, so it refuses every folder. Add one in its worker settings (FILESHUTTLE_WORKER_ALLOWED_FOLDERS or worker.json).';
    }
    const text = cleanFolderInput(target);
    if (!text) return null;
    if (!path.isAbsolute(text)) return `“${target}” is not a full path.`;
    if (text.split(/[\\/]/).includes('..')) return `“${target}” contains “..”, which this machine does not accept.`;
    const real = await realOrNearest(text);
    let best: { entry: AllowedFolderEntry; length: number } | null = null;
    for (const entry of this.entries) {
      const root = await realOrNearest(entry.path);
      if (isInside(real, root) && (!best || root.length > best.length)) best = { entry, length: root.length };
    }
    if (!best) return `“${target}” is outside the folders this machine allows.`;
    const { entry } = best;
    if (need !== 'read' && entry.mode !== 'read-write') {
      return `“${target}” is in ${entry.path}, which this machine allows for reading only.`;
    }
    if (need === 'delete' && !entry.deletes) {
      return `“${target}” is in ${entry.path}, where deleting files (including moving them out) is switched off on this machine.`;
    }
    return null;
  }

  /** Throws the problem as an Error, or returns when the path is allowed. */
  async assertAllowed(target: string, need: Need = 'read'): Promise<void> {
    const problem = await this.problemWith(target, need);
    if (problem) throw new Error(problem);
  }

  /**
   * The problem with a mapping's folders (first one found), or null. A delete mapping has no destination.
   * A run needs what the action does to each folder; a preview changes nothing, so it only needs to read both.
   */
  async problemWithMapping(
    config: Pick<MappingConfig, 'sourcePath' | 'destPath' | 'actionType'>,
    intent: 'run' | 'preview' = 'run'
  ): Promise<string | null> {
    const needs = intent === 'preview' ? { source: 'read' as Need, dest: 'read' as Need } : mappingNeeds(config.actionType);
    const first = await this.problemWith(config.sourcePath, needs.source);
    if (first) return first;
    if (config.actionType !== 'delete' && config.destPath.trim()) return this.problemWith(config.destPath, needs.dest);
    return null;
  }

  /**
   * The problem with any path an undo would touch (the whole undo is refused if there is one), or null.
   * An undo puts files back where they came from (write) and removes what the run made (delete).
   */
  async problemWithOutcomes(outcomes: readonly FileOutcome[]): Promise<string | null> {
    const seen = new Set<string>();
    for (const outcome of outcomes) {
      const needs = undoNeeds(outcome.outcome);
      const paths: [string | null | undefined, Need][] = [
        [outcome.sourcePath, needs.source],
        [outcome.destPath, needs.dest],
      ];
      for (const [p, need] of paths) {
        if (!p || seen.has(`${need}\n${p}`)) continue;
        seen.add(`${need}\n${p}`);
        const problem = await this.problemWith(p, need);
        if (problem) return problem;
      }
    }
    return null;
  }

  /** What the folder check answers for a path: the usual answer, unless the path is not allowed. */
  async checkOrRefuse(target: string): Promise<FolderCheck | null> {
    const problem = await this.problemWith(target);
    return problem ? { status: 'invalid', message: problem } : null;
  }

  /** Folder browsing, limited to the allowed folders: the starting list is the allowed folders themselves. */
  async limitListing(requested: string | null | undefined, list: (p: string | null) => Promise<FolderListing>): Promise<FolderListing> {
    const cleaned = typeof requested === 'string' ? cleanFolderInput(requested) : '';
    if (!cleaned) {
      const folders: FolderEntry[] = this.entries.map((entry) => ({ name: entry.path, path: entry.path }));
      return {
        path: null,
        parent: null,
        folders,
        truncated: false,
        ...(folders.length ? {} : { error: (await this.problemWith('/')) ?? undefined }),
      };
    }
    const problem = await this.problemWith(cleaned);
    if (problem) return { path: cleaned, parent: null, folders: [], truncated: false, error: problem };
    const listing = await list(cleaned);
    // Never offer a way up out of the allowed folders.
    if (listing.parent && (await this.problemWith(listing.parent))) return { ...listing, parent: null };
    return listing;
  }
}

/** The path with its symlinks resolved as far as it exists, and the rest appended unchanged. */
async function realOrNearest(target: string): Promise<string> {
  const resolved = path.resolve(target);
  const rest: string[] = [];
  let current = resolved;
  for (;;) {
    try {
      const real = await fs.promises.realpath(current);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * What each action needs from its source and its destination folder.
 *   copy    reads the source, writes the destination
 *   zip     reads the source (the originals are left alone), writes the archive into the destination
 *   move    takes files out of the source (a delete), writes the destination
 *   delete  takes files out of the source
 *   unzip   consumes the zip (it goes to the trash, so a delete from the source), writes the extracted folder
 * Replacing a file at the destination (the overwrite policy) is a write; the replaced file goes to the trash first.
 */
export function mappingNeeds(action: ActionType): { source: Need; dest: Need } {
  switch (action) {
    case 'copy':
    case 'zip':
      return { source: 'read', dest: 'write' };
    case 'move':
    case 'unzip':
      return { source: 'delete', dest: 'write' };
    case 'delete':
      return { source: 'delete', dest: 'write' };
  }
}

/**
 * What undoing an outcome needs. It reverses the run, so it puts files back where they came from (write) and
 * removes what the run made (delete):
 *   moved      moves the file back: writes the old source, removes it from the destination
 *   copied     removes the copy from the destination
 *   zipped     removes the archive from the destination
 *   extracted  brings the zip back into the source, removes the extracted folder from the destination
 *   deleted    restores the file into the source
 */
export function undoNeeds(outcome: FileOutcome['outcome']): { source: Need; dest: Need } {
  switch (outcome) {
    case 'moved':
    case 'extracted':
      return { source: 'write', dest: 'delete' };
    case 'copied':
    case 'zipped':
      return { source: 'read', dest: 'delete' };
    case 'deleted':
      return { source: 'write', dest: 'read' };
    default:
      return { source: 'read', dest: 'read' };
  }
}

/** True when `child` is `parent` or lies beneath it. Uses the platform's own path rules; case-blind on Windows. */
export function isInside(child: string, parent: string): boolean {
  const fold = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p);
  const relative = path.relative(fold(path.resolve(parent)), fold(path.resolve(child)));
  if (relative === '') return true;
  if (path.isAbsolute(relative)) return false; // another drive
  return relative !== '..' && !relative.startsWith(`..${path.sep}`);
}
