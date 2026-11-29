import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hubAddress, staysInWindow, trayStatus, unreachablePage } from './hubWindow';

describe('hub window helpers', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-hubwin-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('opens the hub address from the saved settings, and nothing when not paired', () => {
    expect(hubAddress(dir)).toBeNull();
    fs.writeFileSync(path.join(dir, 'worker.json'), JSON.stringify({ hubUrl: 'https://hub.example.ts.net:8765', workerId: 'w1', name: 'PC', allowedFolders: [] }));
    expect(hubAddress(dir)).toBe('https://hub.example.ts.net:8765');
  });

  it('refuses an unusable saved address instead of opening it', () => {
    fs.writeFileSync(path.join(dir, 'worker.json'), JSON.stringify({ hubUrl: 'http://evil.example', workerId: 'w1', name: 'PC', allowedFolders: [] }));
    expect(hubAddress(dir)).toBeNull();
  });

  it('keeps only the hub itself inside the window', () => {
    const hub = 'https://hub.example.ts.net:8765';
    expect(staysInWindow('https://hub.example.ts.net:8765/jobs', hub)).toBe(true);
    expect(staysInWindow('https://hub.example.ts.net/jobs', hub)).toBe(false);
    expect(staysInWindow('https://evil.example/', hub)).toBe(false);
    expect(staysInWindow('file:///c:/x', hub)).toBe(false);
    expect(staysInWindow('not a url', hub)).toBe(false);
  });

  it('the unreachable page says why, offers a retry, and escapes what it shows', () => {
    const html = unreachablePage('https://hub.example.ts.net:8765', 'net::ERR_<b>FAILED</b>');
    expect(html).toContain("Can't reach the hub");
    expect(html).toContain('Try again');
    expect(html).toContain('ERR_&lt;b&gt;FAILED&lt;/b&gt;');
    expect(html).not.toContain('<b>FAILED');
    expect(html).toContain('"https://hub.example.ts.net:8765"');
  });

  it('the tray status tells connected, waiting, paused and not paired apart', () => {
    const on = { paired: true, online: true, name: 'KVG-PC' };
    expect(trayStatus({ paired: false, online: false, name: null }, { paused: false, by: null, since: null })).toBe('Not connected to a hub');
    expect(trayStatus(on, { paused: false, by: null, since: null })).toBe('Connected to the hub as KVG-PC');
    expect(trayStatus({ ...on, online: false }, { paused: false, by: null, since: null })).toBe('Waiting for the hub...');
    expect(trayStatus(on, { paused: true, by: 'hub', since: 'x' })).toBe('Paused by the hub');
    expect(trayStatus(on, { paused: true, by: 'machine', since: 'x' })).toBe('Paused on this computer');
  });
});
