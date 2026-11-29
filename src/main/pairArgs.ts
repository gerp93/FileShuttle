import * as fs from 'fs';
import * as path from 'path';
import { parseFolderEntry, type AllowedFolderEntry } from './worker/folderEntry';

/**
 * The Windows installer pairs this computer by starting the app once with `--pair`:
 *
 *   FileShuttle.exe --pair --pair-hub=<address> --pair-code=<code> [--pair-name=<name>]
 *                   [--pair-allow="<folder>|read|read-write|deletes"]... [--start-at-login]
 *
 * Values are given as `--name=value` on purpose: Electron exits at once when a web address stands as a separate argument
 * with more arguments after it (found by trying), so a bare `--pair-hub https://...` is not used.
 * Nothing is allowed unless `--pair-allow` says so. This file only reads the arguments; main.ts acts on them.
 */
export interface PairArgs {
  hubUrl: string;
  code: string;
  name?: string;
  folders: AllowedFolderEntry[];
  startAtLogin: boolean;
}

export type PairArgsResult = { kind: 'none' } | { kind: 'error'; message: string } | { kind: 'ok'; args: PairArgs };

const MODES = ['read', 'read-write', 'deletes'] as const;

/** One `--allow` value: `path` alone is read only; `path|read-write` writes; `path|deletes` also deletes. */
export function parseAllowArg(value: string): AllowedFolderEntry | null {
  const cut = value.lastIndexOf('|');
  const rawMode = cut >= 0 ? value.slice(cut + 1).trim().toLowerCase() : 'read';
  const folderText = cut >= 0 ? value.slice(0, cut) : value;
  if (!(MODES as readonly string[]).includes(rawMode)) return null;
  const entry = parseFolderEntry({ path: folderText, mode: rawMode === 'read' ? 'read' : 'read-write', deletes: rawMode === 'deletes' });
  if (!entry || !(path.win32.isAbsolute(entry.path) || path.isAbsolute(entry.path))) return null;
  return entry;
}

export function parsePairArgs(argv: readonly string[]): PairArgsResult {
  if (!argv.includes('--pair')) return { kind: 'none' };
  const values: Record<string, string> = {};
  const folders: AllowedFolderEntry[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = /^--(pair-hub|pair-code|pair-name|pair-allow)=(.*)$/.exec(arg);
    const key = eq ? eq[1] : /^--(pair-hub|pair-code|pair-name|pair-allow)$/.exec(arg)?.[1];
    if (!key) continue;
    const value = eq ? eq[2] : argv[++i];
    if (value === undefined) return { kind: 'error', message: `--${key} needs a value.` };
    if (key === 'pair-allow') {
      const entry = parseAllowArg(value);
      if (!entry) return { kind: 'error', message: `"${value}" is not a folder rule (use "C:\\Folder|read", "|read-write" or "|deletes").` };
      folders.push(entry);
    } else {
      values[key] = value;
    }
  }
  if (!values['pair-hub']?.trim() || !values['pair-code']?.trim()) return { kind: 'error', message: '--pair needs --pair-hub and --pair-code.' };
  return {
    kind: 'ok',
    args: { hubUrl: values['pair-hub'].trim(), code: values['pair-code'].trim(), name: values['pair-name']?.trim() || undefined, folders, startAtLogin: argv.includes('--start-at-login') },
  };
}

// ---- the "File Shuttle app" tick box ------------------------------------------------------------------------------

const HEADLESS_FLAG = 'headless.flag';

/**
 * The installer's "Also install the File Shuttle app" box. Unticked, this computer is headless: the worker and its tray
 * icon run, no app window is ever created, and "Open File Shuttle" opens the hub in the browser. The choice is a flag file
 * beside the app's data so the installer (which cannot run the app) can set it, and updates keep it.
 */
export function isHeadless(userDataDir: string): boolean {
  return fs.existsSync(path.join(userDataDir, HEADLESS_FLAG));
}

export function setHeadless(userDataDir: string, on: boolean): void {
  const file = path.join(userDataDir, HEADLESS_FLAG);
  if (on) {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(file, 'This computer runs the File Shuttle worker without the app window (the installer\'s choice). Delete this file to get the window back.\n');
  } else {
    fs.rmSync(file, { force: true });
  }
}
