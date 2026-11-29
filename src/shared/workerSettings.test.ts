import { describe, expect, it } from 'vitest';
import {
  classifyChange,
  parseSettingsChange,
  parseSettingsOutcome,
  parseSettingsView,
  rank,
  samePath,
  type WorkerSettingsView,
} from './workerSettings';

const view = (over: Partial<WorkerSettingsView> = {}): WorkerSettingsView => ({
  version: 3,
  name: 'PC',
  pause: { paused: false, by: null, since: null },
  allowedFolders: [
    { path: 'D:\\Inbox', mode: 'read-write', deletes: true },
    { path: 'D:\\Archive', mode: 'read', deletes: false },
    { path: 'D:\\Work', mode: 'read-write', deletes: false },
  ],
  approvers: [{ id: 'abc', label: 'iPhone', addedAt: '2026-11-29T00:00:00.000Z', origin: 'https://h.example.ts.net:8765' }],
  ...over,
});

describe('classifying a change by what it does', () => {
  it('taking a folder away tightens; taking away one that is not there changes nothing', () => {
    const a = classifyChange(view(), { kind: 'removeFolder', path: 'd:/inbox/' });
    expect(a.effect).toBe('tighten');
    expect(a.next.allowedFolders.map((f) => f.path)).toEqual(['D:\\Archive', 'D:\\Work']);
    expect(classifyChange(view(), { kind: 'removeFolder', path: 'E:\\Nope' }).effect).toBe('none');
  });

  it('less access tightens, the same changes nothing, more widens (read < read-write < read-write with deletes)', () => {
    expect(rank({ mode: 'read', deletes: false })).toBe(0);
    expect(rank({ mode: 'read-write', deletes: false })).toBe(1);
    expect(rank({ mode: 'read-write', deletes: true })).toBe(2);
    const set = (path: string, mode: 'read' | 'read-write', deletes: boolean) => classifyChange(view(), { kind: 'setFolder', path, mode, deletes }).effect;
    expect(set('D:\\Inbox', 'read-write', false)).toBe('tighten'); // deletes off
    expect(set('D:\\Inbox', 'read', false)).toBe('tighten'); // read only
    expect(set('D:\\Inbox', 'read-write', true)).toBe('none');
    expect(set('D:\\Work', 'read-write', true)).toBe('widen'); // deletes on
    expect(set('D:\\Archive', 'read-write', false)).toBe('widen'); // write access
    expect(set('D:\\Work', 'read', true)).toBe('tighten'); // "deletes" with read only means nothing
    expect(set('D:\\Archive', 'read', true)).toBe('none');
  });

  it('a folder that is not allowed yet is always a widening, whatever rights it asks for', () => {
    for (const [mode, deletes] of [['read', false], ['read-write', false], ['read-write', true]] as const) {
      const c = classifyChange(view(), { kind: 'setFolder', path: 'E:\\New', mode, deletes });
      expect(c.effect).toBe('widen');
    }
    // A parent of an allowed folder is not "already covered": it is new, so it widens.
    expect(classifyChange(view(), { kind: 'setFolder', path: 'D:\\', mode: 'read', deletes: false }).effect).toBe('widen');
  });

  it('pausing tightens; lifting a pause the hub set is harmless; lifting one set on the machine widens', () => {
    expect(classifyChange(view(), { kind: 'pause', on: true }).effect).toBe('tighten');
    expect(classifyChange(view(), { kind: 'pause', on: false }).effect).toBe('none');
    const byHub = view({ pause: { paused: true, by: 'hub', since: 't' } });
    const byMachine = view({ pause: { paused: true, by: 'machine', since: 't' } });
    expect(classifyChange(byHub, { kind: 'pause', on: true }).effect).toBe('none');
    expect(classifyChange(byHub, { kind: 'pause', on: false }).effect).toBe('harmless');
    expect(classifyChange(byMachine, { kind: 'pause', on: false }).effect).toBe('widen');
  });

  it('the decision never depends on anything but the current settings and the change', () => {
    const c = classifyChange(view(), { kind: 'removeFolder', path: 'D:\\Work' });
    expect(c.next.version).toBe(3); // the version is raised by whoever writes the change, not here
    expect(c.describe).toContain('D:\\Work');
  });
});

describe('paths', () => {
  it('compare ignoring case, slash direction and a trailing slash on Windows-style paths only', () => {
    expect(samePath('D:\\Inbox', 'd:/inbox/')).toBe(true);
    expect(samePath('D:\\Inbox', 'D:\\Inbox2')).toBe(false);
    expect(samePath('/srv/Data', '/srv/data')).toBe(false);
    expect(samePath('/srv/data/', '/srv/data')).toBe(true);
    expect(samePath('\\\\nas\\Share', '//NAS/share/')).toBe(true);
  });
});

describe('reading what the other side sends', () => {
  const good = view();
  it('accepts a good report and drops what is not folders', () => {
    expect(parseSettingsView(JSON.parse(JSON.stringify(good)))).toEqual(good);
    expect(parseSettingsView({ ...good, allowedFolders: [{ path: '/a', mode: 'read', deletes: true }] })?.allowedFolders[0]).toEqual({ path: '/a', mode: 'read', deletes: false });
  });

  it.each([
    ['not an object', 5],
    ['no version', { ...good, version: undefined }],
    ['negative version', { ...good, version: -1 }],
    ['fractional version', { ...good, version: 1.5 }],
    ['no pause', { ...good, pause: undefined }],
    ['pause not a boolean', { ...good, pause: { paused: 'yes' } }],
    ['folders not a list', { ...good, allowedFolders: 'x' }],
    ['a folder without a path', { ...good, allowedFolders: [{ mode: 'read' }] }],
    ['an unknown mode', { ...good, allowedFolders: [{ path: '/a', mode: 'full' }] }],
    ['too many folders', { ...good, allowedFolders: Array.from({ length: 201 }, (_, i) => ({ path: `/f${i}`, mode: 'read' })) }],
    ['a very long path', { ...good, allowedFolders: [{ path: 'x'.repeat(1001), mode: 'read' }] }],
  ])('rejects a report with %s', (_label, value) => {
    expect(parseSettingsView(value)).toBeNull();
  });

  it('reads change requests strictly', () => {
    expect(parseSettingsChange({ kind: 'removeFolder', path: '/a' })).toEqual({ kind: 'removeFolder', path: '/a' });
    expect(parseSettingsChange({ kind: 'setFolder', path: '/a', mode: 'read', deletes: false })).toEqual({ kind: 'setFolder', path: '/a', mode: 'read', deletes: false });
    expect(parseSettingsChange({ kind: 'pause', on: true })).toEqual({ kind: 'pause', on: true });
    for (const bad of [null, 'x', {}, { kind: 'rename', name: 'x' }, { kind: 'removeFolder' }, { kind: 'removeFolder', path: '  ' }, { kind: 'setFolder', path: '/a', mode: 'rw', deletes: false }, { kind: 'setFolder', path: '/a', mode: 'read' }, { kind: 'pause', on: 'true' }]) {
      expect(parseSettingsChange(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('reads an outcome only with a known result and good settings', () => {
    expect(parseSettingsOutcome({ outcome: 'applied', message: 'ok', settings: good })).toMatchObject({ outcome: 'applied', message: 'ok' });
    expect(parseSettingsOutcome({ outcome: 'maybe', message: 'ok', settings: good })).toBeNull();
    expect(parseSettingsOutcome({ outcome: 'applied', message: 'ok', settings: { nope: 1 } })).toBeNull();
    expect(parseSettingsOutcome({ outcome: 'applied', settings: good })).toBeNull();
  });
});
