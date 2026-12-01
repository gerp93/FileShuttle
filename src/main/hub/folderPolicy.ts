import type { Database } from '../database/sqlite';
import { getWorker, getWorkerSettings } from '../database/workers';
import { mappingNeeds, type Need } from '../worker/allowedFolders';
import { cleanFolderInput } from '../../shared/pathSafety';
import type { FolderRule } from '../../shared/workerSettings';
import type { CreateMappingInput } from '../../shared/types';

/**
 * The hub's own check of a mapping's folders against what its machine allows, made when a mapping is saved
 * (created, changed, copied, or moved with its job), so a folder the machine would refuse is caught at once
 * instead of at the first run. It reads the settings the machine last reported. The machine still checks every
 * path itself when it runs (worker/allowedFolders.ts); this is the early, friendly copy of that rule.
 *
 * Plain string comparison, because the machine may run another operating system than the hub: no symlinks are
 * resolved here. Paths that look like Windows paths (a drive letter or `\\server`) are compared ignoring case.
 * The innermost listed folder decides, as on the machine.
 *
 * This computer's own worker has no folder limits, and a machine that has not reported its settings yet (an
 * older version) is not checked here: it refuses for itself when it runs.
 */

function isWindowsLike(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || /^\\\\/.test(p);
}

function normalize(p: string): string {
  let t = cleanFolderInput(p).replace(/\\/g, '/');
  while (t.length > 1 && t.endsWith('/') && !/^[a-zA-Z]:\/$/.test(t)) t = t.slice(0, -1);
  return isWindowsLike(p.trim()) ? t.toLowerCase() : t;
}

function isAbsolute(normalized: string): boolean {
  return normalized.startsWith('/') || /^[a-zA-Z]:\//.test(normalized);
}

function inside(child: string, root: string): boolean {
  if (child === root) return true;
  return child.startsWith(root.endsWith('/') ? root : `${root}/`);
}

/** Why `target` is refused for `need` by these folder rules, as a sentence, or null when it is allowed. */
export function folderProblem(rules: readonly FolderRule[], machine: string, target: string, need: Need): string | null {
  const shown = cleanFolderInput(target);
  if (!shown) return null;
  if (!rules.length) {
    return `"${machine}" has no allowed folders, so it refuses every folder. Add one in that machine's settings first.`;
  }
  const path = normalize(target);
  if (!isAbsolute(path)) return `“${shown}” is not a full path.`;
  if (path.split('/').includes('..')) return `“${shown}” contains “..”, which "${machine}" does not accept.`;
  let best: { rule: FolderRule; length: number } | null = null;
  for (const rule of rules) {
    const root = normalize(rule.path);
    if (inside(path, root) && (!best || root.length > best.length)) best = { rule, length: root.length };
  }
  if (!best) {
    return `“${shown}” is outside the folders "${machine}" allows. Add the folder in that machine's settings first.`;
  }
  const { rule } = best;
  if (need !== 'read' && rule.mode !== 'read-write') {
    return `“${shown}” is in ${rule.path}, which "${machine}" allows for reading only.`;
  }
  if (need === 'delete' && !(rule.mode === 'read-write' && rule.deletes)) {
    return `“${shown}” is in ${rule.path}, where "${machine}" does not allow deleting files (moving files out counts as deleting).`;
  }
  return null;
}

/** The first problem with a mapping's folders on a machine with these rules, or null. */
export function mappingFolderProblem(
  rules: readonly FolderRule[],
  machine: string,
  mapping: Pick<CreateMappingInput, 'sourcePath' | 'destPath' | 'actionType'>
): string | null {
  const needs = mappingNeeds(mapping.actionType);
  const source = folderProblem(rules, machine, mapping.sourcePath, needs.source);
  if (source) return source;
  if (mapping.actionType === 'delete') return null;
  return folderProblem(rules, machine, mapping.destPath, needs.dest);
}

/**
 * Throws a plain sentence when one of these mappings uses a folder that `workerId` does not allow. With more
 * than one mapping the message says which (by place and name). Does nothing for the local worker or for a
 * machine that has not reported its settings.
 */
export function assertMappingFoldersAllowed(db: Database, workerId: string, mappings: readonly CreateMappingInput[]): void {
  const worker = getWorker(db, workerId);
  if (!worker || worker.kind !== 'remote') return;
  const reported = getWorkerSettings(db, workerId);
  if (!reported) return;
  mappings.forEach((mapping, index) => {
    const problem = mappingFolderProblem(reported.settings.allowedFolders, worker.name, mapping);
    if (!problem) return;
    if (mappings.length === 1) throw new Error(problem);
    const name = mapping.name.trim();
    throw new Error(`Mapping ${index + 1}${name ? ` (${name})` : ''}: ${problem}`);
  });
}
