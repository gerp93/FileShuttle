import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isHeadless, parseAllowArg, parsePairArgs, setHeadless } from './pairArgs';
import { pairWindowHtml } from './pairWindow';

describe('the installer\'s --pair arguments', () => {
  it('is nothing at all without --pair', () => {
    expect(parsePairArgs(['FileShuttle.exe', '--start-hidden'])).toEqual({ kind: 'none' });
  });

  it('reads the hub, the code, the name, the folders and start at login', () => {
    const r = parsePairArgs([
      'FileShuttle.exe', '--pair', '--pair-hub', 'https://holocron.example.ts.net:8765', '--pair-code', 'ABCD-2345', '--pair-name', 'Office PC',
      '--pair-allow', 'D:\\Inbox|read-write', '--pair-allow', 'E:\\Docs', '--pair-allow', 'F:\\Work|deletes', '--start-at-login',
    ]);
    expect(r).toEqual({
      kind: 'ok',
      args: {
        hubUrl: 'https://holocron.example.ts.net:8765',
        code: 'ABCD-2345',
        name: 'Office PC',
        startAtLogin: true,
        folders: [
          { path: 'D:\\Inbox', mode: 'read-write', deletes: false },
          { path: 'E:\\Docs', mode: 'read', deletes: false },
          { path: 'F:\\Work', mode: 'read-write', deletes: true },
        ],
      },
    });
  });

  it('allows nothing by default and accepts the --name=value form', () => {
    const r = parsePairArgs(['x', '--pair', '--pair-hub=https://h.example', '--pair-code=ABCD-2345']);
    expect(r).toMatchObject({ kind: 'ok', args: { folders: [], startAtLogin: false, name: undefined } });
  });

  it('refuses what it cannot read instead of guessing', () => {
    expect(parsePairArgs(['x', '--pair', '--pair-hub', 'https://h.example'])).toMatchObject({ kind: 'error' });
    expect(parsePairArgs(['x', '--pair', '--pair-code', 'ABCD-2345'])).toMatchObject({ kind: 'error' });
    expect(parsePairArgs(['x', '--pair', '--pair-hub', 'h', '--pair-code', 'c', '--pair-allow', 'D:\\Inbox|everything'])).toMatchObject({ kind: 'error' });
    expect(parsePairArgs(['x', '--pair', '--pair-hub', 'h', '--pair-code', 'c', '--pair-allow', 'relative\\folder'])).toMatchObject({ kind: 'error' });
    expect(parsePairArgs(['x', '--pair', '--pair-hub'])).toMatchObject({ kind: 'error' });
  });

  it('a folder rule gives only what it names', () => {
    expect(parseAllowArg('D:\\A|read')).toMatchObject({ mode: 'read', deletes: false });
    expect(parseAllowArg('D:\\A|read-write')).toMatchObject({ mode: 'read-write', deletes: false });
    expect(parseAllowArg('D:\\A|deletes')).toMatchObject({ mode: 'read-write', deletes: true });
    expect(parseAllowArg('/srv/data|read')).toMatchObject({ path: '/srv/data' });
  });
});

describe('the "File Shuttle app" tick box', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-headless-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('is a flag file the installer can write and the app reads', () => {
    expect(isHeadless(dir)).toBe(false);
    setHeadless(dir, true);
    expect(isHeadless(dir)).toBe(true);
    setHeadless(dir, false);
    expect(isHeadless(dir)).toBe(false);
  });
});

describe('the pairing window page', () => {
  it('escapes what it shows and lets nothing but its own script run', () => {
    const html = pairWindowHtml({ hubUrl: 'https://h"><script>alert(1)</script>', name: 'PC <b>', replacing: '<i>old</i>' });
    expect(html).not.toContain('<script>alert(1)');
    expect(html).not.toContain('<b>');
    expect(html).toContain('default-src \'none\'');
    expect(html).toContain('window.fsPair.connect');
  });
});
