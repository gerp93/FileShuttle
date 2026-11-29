import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeTempDir, removeDir } from '../engine/testUtils';
import { parseFolderEntry } from './folderEntry';
import { clearPairing, loadWorkerConfig, saveAllowedFolders, savePairing, upgradeWorkerFile } from './workerConfig';

let root: string;
let dir: string;
beforeEach(() => {
  root = fs.realpathSync(makeTempDir('fileshuttle-wcfg-'));
  dir = path.join(root, 'cfg');
  fs.mkdirSync(dir);
});
afterEach(() => removeDir(root));

const file = () => path.join(dir, 'worker.json');
const readJson = () => JSON.parse(fs.readFileSync(file(), 'utf8')) as Record<string, unknown>;
const load = (extra: NodeJS.ProcessEnv = {}) => loadWorkerConfig({ FILESHUTTLE_WORKER_DATA_DIR: dir, ...extra });
const abs = (...parts: string[]) => path.join(root, ...parts);

describe('a folder entry in worker.json', () => {
  it('an object says what it allows, and says less when it leaves things out', () => {
    expect(parseFolderEntry({ path: '/a' })).toEqual({ path: '/a', mode: 'read', deletes: false });
    expect(parseFolderEntry({ path: '/a', mode: 'read-write' })).toEqual({ path: '/a', mode: 'read-write', deletes: false });
    expect(parseFolderEntry({ path: '/a', mode: 'read-write', deletes: true })).toEqual({ path: '/a', mode: 'read-write', deletes: true });
    // Deletes without write access mean nothing; an unknown mode is read-only; a loose "true" string is not true.
    expect(parseFolderEntry({ path: '/a', mode: 'read', deletes: true })).toEqual({ path: '/a', mode: 'read', deletes: false });
    expect(parseFolderEntry({ path: '/a', mode: 'full', deletes: true })).toEqual({ path: '/a', mode: 'read', deletes: false });
    expect(parseFolderEntry({ path: '/a', mode: 'read-write', deletes: 'true' })).toEqual({ path: '/a', mode: 'read-write', deletes: false });
  });

  it('a plain path keeps what it could always do, and junk is dropped', () => {
    expect(parseFolderEntry('  "/a/b"  ')).toEqual({ path: '/a/b', mode: 'read-write', deletes: true });
    for (const junk of ['', '   ', 5, null, [], {}, { path: 3 }, { path: '' }]) expect(parseFolderEntry(junk)).toBeNull();
  });
});

describe('worker.json settings', () => {
  it('an older file with plain paths is rewritten once, keeping a copy, with the same rights and a version', () => {
    fs.writeFileSync(file(), JSON.stringify({ workerId: 'w1', hubUrl: 'https://h.example', name: 'PC', allowedFolders: [abs('a'), abs('b')] }));
    const config = load();
    expect(config.allowedFolders).toEqual([
      { path: abs('a'), mode: 'read-write', deletes: true },
      { path: abs('b'), mode: 'read-write', deletes: true },
    ]);
    expect(config.settingsVersion).toBe(1);
    expect(readJson().allowedFolders).toEqual(config.allowedFolders);
    expect(readJson()).toMatchObject({ workerId: 'w1', hubUrl: 'https://h.example', name: 'PC', settingsVersion: 1 });
    expect(JSON.parse(fs.readFileSync(`${file()}.before-folder-modes`, 'utf8'))).toMatchObject({ allowedFolders: [abs('a'), abs('b')] });
    // Loading again changes nothing: no new version, no second rewrite.
    expect(load().settingsVersion).toBe(1);
    expect(upgradeWorkerFile(dir)).toBe(false);
  });

  it('a file already in the new form is left alone', () => {
    const text = JSON.stringify({ settingsVersion: 4, allowedFolders: [{ path: abs('a'), mode: 'read', deletes: false }] });
    fs.writeFileSync(file(), text);
    expect(load().allowedFolders).toEqual([{ path: abs('a'), mode: 'read', deletes: false }]);
    expect(fs.readFileSync(file(), 'utf8')).toBe(text);
    expect(fs.existsSync(`${file()}.before-folder-modes`)).toBe(false);
  });

  it('a missing or damaged version counts as 0', () => {
    fs.writeFileSync(file(), JSON.stringify({ allowedFolders: [{ path: abs('a') }], settingsVersion: -3 }));
    expect(load().settingsVersion).toBe(0);
    fs.writeFileSync(file(), JSON.stringify({ allowedFolders: [{ path: abs('a') }], settingsVersion: 'two' }));
    expect(load().settingsVersion).toBe(0);
  });

  it('the environment variable lists plain paths, which keep full rights, and does not touch the file', () => {
    const config = load({ FILESHUTTLE_WORKER_ALLOWED_FOLDERS: abs('x') });
    expect(config.allowedFolders).toEqual([{ path: abs('x'), mode: 'read-write', deletes: true }]);
    expect(fs.existsSync(file())).toBe(false);
  });

  it('saving the folders goes up one version, and only when something changed', () => {
    expect(saveAllowedFolders(dir, [abs('a')])).toBe(1);
    expect(saveAllowedFolders(dir, [abs('a')])).toBe(1);
    expect(saveAllowedFolders(dir, [abs('a'), abs('b')])).toBe(2);
    expect(load().settingsVersion).toBe(2);
    // The same folders in another order are a change; the same folders with another case on Windows are not.
    expect(saveAllowedFolders(dir, [abs('b'), abs('a')])).toBe(3);
  });

  it('a plain path already in the list keeps the rights it was given; a new one gets the older full rights', () => {
    saveAllowedFolders(dir, [{ path: abs('a'), mode: 'read', deletes: false }]);
    saveAllowedFolders(dir, [abs('a'), abs('b')]);
    expect(load().allowedFolders).toEqual([
      { path: abs('a'), mode: 'read', deletes: false },
      { path: abs('b'), mode: 'read-write', deletes: true },
    ]);
  });

  it('drops duplicates and things that are not folders when saving', () => {
    saveAllowedFolders(dir, [abs('a'), abs('a'), '', { path: abs('a'), mode: 'read-write' }, { path: '' } as never]);
    expect(load().allowedFolders).toEqual([{ path: abs('a'), mode: 'read-write', deletes: true }]);
  });

  it('pairing and unpairing keep the folders and their version', () => {
    saveAllowedFolders(dir, [{ path: abs('a'), mode: 'read-write', deletes: false }]);
    savePairing(dir, { hubUrl: 'https://h.example', workerId: 'w', name: 'n' });
    expect(load()).toMatchObject({ workerId: 'w', settingsVersion: 1, allowedFolders: [{ path: abs('a'), mode: 'read-write', deletes: false }] });
    clearPairing(dir);
    expect(load()).toMatchObject({ workerId: null, hubUrl: null, settingsVersion: 1, allowedFolders: [{ path: abs('a'), mode: 'read-write', deletes: false }] });
    expect(readJson()).not.toHaveProperty('workerId');
  });

  it('writes the file for this user only', () => {
    saveAllowedFolders(dir, [abs('a')]);
    if (process.platform !== 'win32') expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});
