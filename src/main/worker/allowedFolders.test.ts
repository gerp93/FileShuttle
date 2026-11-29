import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeTempDir, removeDir, writeFile } from '../engine/testUtils';
import { AllowedFolders, isInside } from './allowedFolders';

let root: string;
let allowed: string;
let outside: string;
beforeEach(() => {
  root = fs.realpathSync(makeTempDir('fileshuttle-allowed-'));
  allowed = path.join(root, 'allowed');
  outside = path.join(root, 'outside');
  fs.mkdirSync(allowed);
  fs.mkdirSync(outside);
});
afterEach(() => removeDir(root));

// Symlinks need privileges on Windows; everything else here is path logic that runs everywhere.
const linuxOnly = it.skipIf(process.platform === 'win32');

describe('isInside', () => {
  it('compares paths by their parts, not as strings', () => {
    expect(isInside(path.join(allowed, 'a', 'b'), allowed)).toBe(true);
    expect(isInside(allowed, allowed)).toBe(true);
    expect(isInside(`${allowed}-sibling`, allowed)).toBe(false);
    expect(isInside(path.join(allowed, '..', 'outside'), allowed)).toBe(false);
    expect(isInside(root, allowed)).toBe(false);
  });

  it('ignores case on Windows only', () => {
    if (process.platform === 'win32') expect(isInside('C:\\Data\\Sub', 'c:\\data')).toBe(true);
    else expect(isInside('/Data/Sub', '/data')).toBe(false);
  });
});

describe('AllowedFolders', () => {
  it('allows the folders and what is below them, even where nothing exists yet', async () => {
    const guard = new AllowedFolders([allowed]);
    expect(await guard.problemWith(allowed)).toBeNull();
    expect(await guard.problemWith(path.join(allowed, 'new', 'deeper'))).toBeNull();
    expect(await guard.problemWith(outside)).toMatch(/outside the folders this machine allows/);
    expect(await guard.problemWith(`${allowed}-sibling`)).toMatch(/outside/);
  });

  it('refuses everything when the list is empty, and says how to fix it', async () => {
    const guard = new AllowedFolders([]);
    expect(guard.isEmpty).toBe(true);
    expect(await guard.problemWith(allowed)).toMatch(/no allowed folders/);
    expect(await guard.checkOrRefuse(allowed)).toMatchObject({ status: 'invalid', message: expect.stringContaining('FILESHUTTLE_WORKER_ALLOWED_FOLDERS') });
    expect((await guard.limitListing(null, async () => { throw new Error('unused'); })).error).toMatch(/no allowed folders/);
  });

  it('refuses relative paths and “..” segments instead of guessing', async () => {
    const guard = new AllowedFolders([allowed]);
    expect(await guard.problemWith('relative/dir')).toMatch(/not a full path/);
    expect(await guard.problemWith(`${allowed}${path.sep}..${path.sep}outside`)).toMatch(/\.\./);
  });

  it('ignores relative roots in its own list', () => {
    expect(new AllowedFolders(['relative', '']).isEmpty).toBe(true);
  });

  linuxOnly('refuses a symlink inside an allowed folder that points out of it', async () => {
    fs.symlinkSync(outside, path.join(allowed, 'link'));
    const guard = new AllowedFolders([allowed]);
    expect(await guard.problemWith(path.join(allowed, 'link'))).toMatch(/outside/);
    expect(await guard.problemWith(path.join(allowed, 'link', 'file.txt'))).toMatch(/outside/);
    expect(await guard.problemWith(path.join(allowed, 'link', 'not', 'there'))).toMatch(/outside/);
  });

  linuxOnly('follows an allowed folder that is itself a link', async () => {
    const link = path.join(root, 'shortcut');
    fs.symlinkSync(allowed, link);
    expect(await new AllowedFolders([link]).problemWith(path.join(allowed, 'x'))).toBeNull();
    expect(await new AllowedFolders([allowed]).problemWith(path.join(link, 'x'))).toBeNull();
  });

  it('checks both folders of a mapping, but not the destination of a delete', async () => {
    const guard = new AllowedFolders([allowed]);
    const base = { sourcePath: path.join(allowed, 'in'), destPath: outside, actionType: 'move' as const };
    expect(await guard.problemWithMapping(base)).toMatch(/outside/);
    expect(await guard.problemWithMapping({ ...base, actionType: 'delete' })).toBeNull();
    expect(await guard.problemWithMapping({ ...base, sourcePath: outside, destPath: allowed })).toMatch(/outside/);
    expect(await guard.problemWithMapping({ ...base, destPath: path.join(allowed, 'out') })).toBeNull();
  });

  it('refuses a whole undo when any path it would touch is outside', async () => {
    const guard = new AllowedFolders([allowed]);
    const outcome = (s: string, d: string | null) => ({ sourcePath: s, destPath: d, outcome: 'moved' as const, reason: null, sizeBytes: 1 });
    expect(await guard.problemWithOutcomes([outcome(path.join(allowed, 'a'), path.join(allowed, 'b'))])).toBeNull();
    expect(
      await guard.problemWithOutcomes([outcome(path.join(allowed, 'a'), path.join(allowed, 'b')), outcome(path.join(allowed, 'c'), path.join(outside, 'd'))])
    ).toMatch(/outside/);
  });

  it('lists only the allowed folders to start with, and never offers a way up out of them', async () => {
    writeFile(path.join(allowed, 'sub', 'f.txt'), 'x');
    const guard = new AllowedFolders([allowed]);
    const start = await guard.limitListing(null, async () => { throw new Error('unused'); });
    expect(start.folders).toEqual([{ name: allowed, path: allowed }]);
    const inside = await guard.limitListing(allowed, async (p) => ({ path: p, parent: path.dirname(allowed), folders: [], truncated: false }));
    expect(inside.parent).toBeNull();
    const deeper = await guard.limitListing(path.join(allowed, 'sub'), async (p) => ({ path: p, parent: allowed, folders: [], truncated: false }));
    expect(deeper.parent).toBe(allowed);
    const refused = await guard.limitListing(outside, async () => { throw new Error('must not list'); });
    expect(refused.error).toMatch(/outside/);
  });
});

describe('what each folder allows', () => {
  const readOnly = (p: string) => ({ path: p, mode: 'read' as const, deletes: false });
  const writable = (p: string, deletes = false) => ({ path: p, mode: 'read-write' as const, deletes });
  const outcome = (s: string | null, d: string | null, kind: 'moved' | 'copied' | 'zipped' | 'extracted' | 'deleted') => ({
    sourcePath: s ?? '',
    destPath: d,
    outcome: kind,
    reason: null,
    sizeBytes: 1,
  });

  it('a plain path keeps full rights, so an older setup does not stop working', async () => {
    const guard = new AllowedFolders([allowed]);
    expect(guard.rules()).toEqual([{ path: allowed, mode: 'read-write', deletes: true }]);
    expect(await guard.problemWith(allowed, 'delete')).toBeNull();
  });

  it('a read-only folder can be read, listed and checked, but nothing may be written or removed in it', async () => {
    const guard = new AllowedFolders([readOnly(allowed)]);
    const file = path.join(allowed, 'f.txt');
    expect(await guard.problemWith(file, 'read')).toBeNull();
    expect(await guard.problemWith(file, 'write')).toMatch(/reading only/);
    expect(await guard.problemWith(file, 'delete')).toMatch(/reading only/);
    expect(await guard.checkOrRefuse(file)).toBeNull();
  });

  it('a read-write folder with deletes off refuses a delete but not a write', async () => {
    const guard = new AllowedFolders([writable(allowed)]);
    const file = path.join(allowed, 'f.txt');
    expect(await guard.problemWith(file, 'write')).toBeNull();
    expect(await guard.problemWith(file, 'delete')).toMatch(/deleting files .* is switched off/);
  });

  it('deletes only count in a read-write folder, however the entry is written', async () => {
    const guard = new AllowedFolders([{ path: allowed, mode: 'read', deletes: true }]);
    expect(guard.rules()).toEqual([{ path: allowed, mode: 'read', deletes: false }]);
    expect(await guard.problemWith(allowed, 'delete')).toMatch(/reading only/);
  });

  it('the innermost listed folder decides, so a read-only folder can be carved out of a writable one', async () => {
    const inner = path.join(allowed, 'archive');
    fs.mkdirSync(inner);
    const guard = new AllowedFolders([writable(allowed, true), readOnly(inner)]);
    expect(await guard.problemWith(path.join(allowed, 'x'), 'delete')).toBeNull();
    expect(await guard.problemWith(path.join(inner, 'x'), 'write')).toMatch(/reading only/);
    expect(await guard.problemWith(path.join(inner, 'x'), 'read')).toBeNull();
    // The order they are listed in makes no difference.
    const flipped = new AllowedFolders([readOnly(inner), writable(allowed, true)]);
    expect(await flipped.problemWith(path.join(inner, 'x'), 'write')).toMatch(/reading only/);
  });

  it('a run needs, per action, what the action does to each folder', async () => {
    const src = path.join(allowed, 'in');
    const dst = path.join(outside, 'out');
    const base = { sourcePath: src, destPath: dst };
    const guard = (srcRule: ReturnType<typeof writable>, dstRule: ReturnType<typeof writable>) => new AllowedFolders([srcRule, dstRule]);
    const srcRo = readOnly(allowed);
    const srcRw = writable(allowed);
    const srcDel = writable(allowed, true);
    const dstRo = readOnly(outside);
    const dstRw = writable(outside);

    // copy and zip: read the source, write the destination
    for (const actionType of ['copy', 'zip'] as const) {
      expect(await guard(srcRo, dstRw).problemWithMapping({ ...base, actionType }), actionType).toBeNull();
      expect(await guard(srcRo, dstRo).problemWithMapping({ ...base, actionType }), actionType).toMatch(/reading only/);
    }
    // move and unzip: the source loses files, so deletes must be on there; the destination is written
    for (const actionType of ['move', 'unzip'] as const) {
      expect(await guard(srcRo, dstRw).problemWithMapping({ ...base, actionType }), actionType).toMatch(/reading only/);
      expect(await guard(srcRw, dstRw).problemWithMapping({ ...base, actionType }), actionType).toMatch(/switched off/);
      expect(await guard(srcDel, dstRo).problemWithMapping({ ...base, actionType }), actionType).toMatch(/reading only/);
      expect(await guard(srcDel, dstRw).problemWithMapping({ ...base, actionType }), actionType).toBeNull();
    }
    // delete: only the source, and it needs deletes
    expect(await new AllowedFolders([srcRw]).problemWithMapping({ ...base, actionType: 'delete' })).toMatch(/switched off/);
    expect(await new AllowedFolders([srcDel]).problemWithMapping({ ...base, actionType: 'delete' })).toBeNull();
  });

  it('a preview changes nothing, so reading both folders is enough', async () => {
    const guard = new AllowedFolders([readOnly(allowed), readOnly(outside)]);
    const config = { sourcePath: path.join(allowed, 'in'), destPath: path.join(outside, 'out'), actionType: 'move' as const };
    expect(await guard.problemWithMapping(config)).toMatch(/reading only/);
    expect(await guard.problemWithMapping(config, 'preview')).toBeNull();
  });

  it('an undo needs to write what it puts back and delete what the run made', async () => {
    const a = path.join(allowed, 'a');
    const b = path.join(outside, 'b');
    const bothDel = new AllowedFolders([writable(allowed, true), writable(outside, true)]);
    const destNoDel = new AllowedFolders([writable(allowed, true), writable(outside)]);
    const srcReadOnly = new AllowedFolders([readOnly(allowed), writable(outside, true)]);
    // moved: back to the old source (write), out of the destination (delete)
    expect(await bothDel.problemWithOutcomes([outcome(a, b, 'moved')])).toBeNull();
    expect(await destNoDel.problemWithOutcomes([outcome(a, b, 'moved')])).toMatch(/switched off/);
    expect(await srcReadOnly.problemWithOutcomes([outcome(a, b, 'moved')])).toMatch(/reading only/);
    // copied and zipped: only the copy or archive at the destination is removed
    expect(await srcReadOnly.problemWithOutcomes([outcome(a, b, 'copied')])).toBeNull();
    expect(await destNoDel.problemWithOutcomes([outcome(a, b, 'zipped')])).toMatch(/switched off/);
    // deleted: the file is restored into its old folder (write)
    expect(await srcReadOnly.problemWithOutcomes([outcome(a, null, 'deleted')])).toMatch(/reading only/);
    expect(await bothDel.problemWithOutcomes([outcome(a, null, 'deleted')])).toBeNull();
  });
});
