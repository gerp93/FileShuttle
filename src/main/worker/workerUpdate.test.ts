import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKOFF_MAX_MS,
  BACKOFF_START_MS,
  INSTALLER_ARGS,
  MAX_FAILURES,
  RELEASE_BASE_URL,
  UpdateStateStore,
  WorkerUpdater,
  backoffDelay,
  installerName,
  parseLatestYml,
  releaseUrls,
  releaseVersion,
  shouldUpdate,
} from './workerUpdate';

const INSTALLER_BYTES = Buffer.from('pretend this is the FileShuttle installer');

function ymlFor(version: string, bytes: Buffer, over: Partial<{ file: string; version: string; sha512: string; size: number }> = {}): string {
  const sha512 = over.sha512 ?? crypto.createHash('sha512').update(bytes).digest('base64');
  const file = over.file ?? installerName(version);
  return [
    `version: ${over.version ?? version}`,
    'files:',
    `  - url: ${file}`,
    `    sha512: ${sha512}`,
    `    size: ${over.size ?? bytes.length}`,
    `path: ${file}`,
    `sha512: ${sha512}`,
    "releaseDate: '2026-12-03T04:01:53.881Z'",
    '',
  ].join('\n');
}

interface Fixture {
  dir: string;
  clock: { t: number };
  launched: { installer: string; args: string[] }[];
  quits: number;
  requested: string[];
  hub: { version: string | null; throws?: boolean };
  busy: { value: boolean };
  routes: Map<string, { status?: number; body: Buffer | string; url?: string }>;
  updater: WorkerUpdater;
  logs: string[];
}

function build(dir: string, current: string, hubVersion: string | null): Fixture {
  const f = {
    dir,
    clock: { t: 1_000_000 },
    launched: [] as Fixture['launched'],
    quits: 0,
    requested: [] as string[],
    hub: { version: hubVersion } as Fixture['hub'],
    busy: { value: false },
    routes: new Map() as Fixture['routes'],
    logs: [] as string[],
  } as Fixture;
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    f.requested.push(url);
    const route = f.routes.get(url);
    if (!route) return new Response('missing', { status: 404 });
    const response = new Response(route.body as BodyInit, { status: route.status ?? 200 });
    if (route.url) Object.defineProperty(response, 'url', { value: route.url });
    return response;
  }) as typeof fetch;
  f.updater = new WorkerUpdater({
    currentVersion: current,
    updatesDir: path.join(dir, 'updates'),
    getHubVersion: async () => {
      if (f.hub.throws) throw new Error('offline');
      return f.hub.version;
    },
    isBusy: () => f.busy.value,
    launchInstaller: (installer, args) => {
      f.launched.push({ installer, args });
    },
    quit: () => {
      f.quits++;
    },
    fetchImpl: fakeFetch,
    now: () => f.clock.t,
    log: (m) => f.logs.push(m),
  });
  return f;
}

function publish(f: Fixture, version: string, bytes: Buffer = INSTALLER_BYTES, yml: string = ymlFor(version, bytes)): void {
  const urls = releaseUrls(version);
  f.routes.set(urls.yml, { body: yml });
  f.routes.set(urls.installer, { body: bytes });
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-update-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('versions', () => {
  it('compares as numbers, not as text', () => {
    expect(shouldUpdate('0.0.9', '0.0.10')).toBe(true);
    expect(shouldUpdate('0.0.53', '0.0.54')).toBe(true);
    expect(shouldUpdate('0.9.0', '0.10.0')).toBe(true);
    expect(shouldUpdate('1.0.0', '0.99.99')).toBe(false);
    expect(shouldUpdate('0.0.10', '0.0.9')).toBe(false);
  });

  it('never downgrades and does nothing when equal', () => {
    expect(shouldUpdate('0.0.55', '0.0.54')).toBe(false);
    expect(shouldUpdate('0.0.54', '0.0.54')).toBe(false);
    expect(shouldUpdate('2.0.0', '1.9.9')).toBe(false);
  });

  it('only a plain release version from the hub counts', () => {
    expect(releaseVersion('v0.0.54')).toBe('0.0.54');
    expect(releaseVersion(' 0.0.54 ')).toBe('0.0.54');
    for (const bad of ['0.0.0-dev', '1.2.3-beta.1', '1.2', 'latest', '', null, undefined, '1.2.3/../x']) {
      expect(releaseVersion(bad as string | null)).toBeNull();
    }
    expect(shouldUpdate('0.0.1', '9.9.9-rc1')).toBe(false);
    expect(shouldUpdate('0.0.1', null)).toBe(false);
  });

  it('builds URLs only on the release of that exact version', () => {
    const urls = releaseUrls('0.0.54');
    expect(urls.installer).toBe(`${RELEASE_BASE_URL}/v0.0.54/FileShuttle-Setup-0.0.54.exe`);
    expect(urls.yml).toBe(`${RELEASE_BASE_URL}/v0.0.54/latest.yml`);
    expect(RELEASE_BASE_URL.startsWith('https://github.com/')).toBe(true);
  });
});

describe('latest.yml', () => {
  it('reads what electron-builder writes', () => {
    const parsed = parseLatestYml(ymlFor('0.0.54', INSTALLER_BYTES));
    expect(parsed).toMatchObject({ version: '0.0.54', file: 'FileShuttle-Setup-0.0.54.exe', size: INSTALLER_BYTES.length });
  });

  it('rejects a file with no checksum or a malformed one', () => {
    expect(parseLatestYml('version: 0.0.54\npath: FileShuttle-Setup-0.0.54.exe\n')).toBeNull();
    expect(parseLatestYml(ymlFor('0.0.54', INSTALLER_BYTES, { sha512: 'abc' }))).toBeNull();
    expect(parseLatestYml('')).toBeNull();
  });
});

describe('backoff', () => {
  it('doubles from 15 minutes up to a day', () => {
    expect(backoffDelay(0)).toBe(0);
    expect(backoffDelay(1)).toBe(BACKOFF_START_MS);
    expect(backoffDelay(2)).toBe(BACKOFF_START_MS * 2);
    expect(backoffDelay(3)).toBe(BACKOFF_START_MS * 4);
    expect(backoffDelay(30)).toBe(BACKOFF_MAX_MS);
  });
});

describe('WorkerUpdater', () => {
  it('downloads, verifies, starts the installer and quits when the hub is newer', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    publish(f, '0.0.54');
    const outcome = await f.updater.check();
    expect(outcome).toEqual({ status: 'installing', version: '0.0.54' });
    expect(f.launched).toHaveLength(1);
    expect(f.launched[0].args).toEqual(INSTALLER_ARGS);
    expect(fs.readFileSync(f.launched[0].installer)).toEqual(INSTALLER_BYTES);
    expect(f.quits).toBe(1);
    // Only the release of the hub's version was ever asked for.
    expect(f.requested.every((url) => url.startsWith(`${RELEASE_BASE_URL}/v0.0.54/`))).toBe(true);
  });

  it('refuses a download that does not match the published checksum, and leaves the worker alone', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    publish(f, '0.0.54', Buffer.from('tampered tampered tampered tampered!!'.padEnd(INSTALLER_BYTES.length, 'x').slice(0, INSTALLER_BYTES.length)), ymlFor('0.0.54', INSTALLER_BYTES));
    const outcome = await f.updater.check();
    expect(outcome.status).toBe('failed');
    expect(f.launched).toHaveLength(0);
    expect(f.quits).toBe(0);
    // Nothing is left behind to run later.
    expect(fs.existsSync(path.join(dir, 'updates', '0.0.54'))).toBe(false);
  });

  it('refuses a download of the wrong size', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    publish(f, '0.0.54', Buffer.concat([INSTALLER_BYTES, Buffer.from('more')]), ymlFor('0.0.54', INSTALLER_BYTES));
    expect((await f.updater.check()).status).toBe('failed');
    expect(f.launched).toHaveLength(0);
  });

  it('refuses when the release has no checksum file or a bad one', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    f.routes.set(releaseUrls('0.0.54').installer, { body: INSTALLER_BYTES });
    expect((await f.updater.check()).status).toBe('failed');
    expect(f.launched).toHaveLength(0);

    const g = build(fs.mkdtempSync(path.join(os.tmpdir(), 'fs-update-')), '0.0.53', '0.0.54');
    publish(g, '0.0.54', INSTALLER_BYTES, 'version: 0.0.54\npath: FileShuttle-Setup-0.0.54.exe\n');
    expect((await g.updater.check()).status).toBe('failed');
    expect(g.launched).toHaveLength(0);
    fs.rmSync(g.dir, { recursive: true, force: true });
  });

  it('refuses a checksum file that is for another version or file', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    publish(f, '0.0.54', INSTALLER_BYTES, ymlFor('0.0.54', INSTALLER_BYTES, { version: '0.0.53' }));
    expect((await f.updater.check()).status).toBe('failed');
    const g = build(fs.mkdtempSync(path.join(os.tmpdir(), 'fs-update-')), '0.0.53', '0.0.54');
    publish(g, '0.0.54', INSTALLER_BYTES, ymlFor('0.0.54', INSTALLER_BYTES, { file: 'evil.exe' }));
    expect((await g.updater.check()).status).toBe('failed');
    expect(f.launched.length + g.launched.length).toBe(0);
    fs.rmSync(g.dir, { recursive: true, force: true });
  });

  it('refuses a download that ends up somewhere that is not https', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    publish(f, '0.0.54');
    f.routes.set(releaseUrls('0.0.54').installer, { body: INSTALLER_BYTES, url: 'http://example.test/x.exe' });
    expect((await f.updater.check()).status).toBe('failed');
    expect(f.launched).toHaveLength(0);
  });

  it('does nothing for an older, equal or unreadable hub version, and asks for nothing', async () => {
    for (const hub of ['0.0.52', '0.0.53', '0.0.0-dev', 'banana']) {
      const f = build(fs.mkdtempSync(path.join(os.tmpdir(), 'fs-update-')), '0.0.53', hub);
      expect((await f.updater.check()).status).toBe('current');
      expect(f.requested).toEqual([]);
      expect(f.launched).toHaveLength(0);
      fs.rmSync(f.dir, { recursive: true, force: true });
    }
  });

  it('does nothing when the hub cannot say its version', async () => {
    const f = build(dir, '0.0.53', null);
    expect((await f.updater.check()).status).toBe('unknown-hub-version');
    f.hub.throws = true;
    expect((await f.updater.check()).status).toBe('unknown-hub-version');
    expect(f.requested).toEqual([]);
  });

  it('waits for a running job and tries again later without counting a failure', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    publish(f, '0.0.54');
    f.busy.value = true;
    expect((await f.updater.check()).status).toBe('busy');
    expect(f.requested).toEqual([]);
    f.busy.value = false;
    expect((await f.updater.check()).status).toBe('installing');
  });

  it('backs off after a failure instead of retrying at once, then tries again', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    // No release published: every try fails.
    expect((await f.updater.check()).status).toBe('failed');
    const asked = f.requested.length;
    expect(await f.updater.check()).toMatchObject({ status: 'waiting' });
    expect(f.requested.length).toBe(asked);

    f.clock.t += BACKOFF_START_MS + 1;
    expect((await f.updater.check()).status).toBe('failed');
    expect(f.requested.length).toBeGreaterThan(asked);
    // The second wait is longer than the first.
    const state = new UpdateStateStore(path.join(dir, 'updates', 'state.json')).load();
    expect(state.failures).toBe(2);
    expect(state.nextAttemptAt - f.clock.t).toBe(BACKOFF_START_MS * 2);

    f.clock.t += BACKOFF_START_MS + 1;
    expect(await f.updater.check()).toMatchObject({ status: 'waiting' });
  });

  it('gives up on a version after too many failures, but not on a newer one', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    for (let i = 0; i < MAX_FAILURES; i++) {
      expect((await f.updater.check()).status).toBe('failed');
      f.clock.t += BACKOFF_MAX_MS + 1;
    }
    expect(await f.updater.check()).toEqual({ status: 'gave-up', target: '0.0.54' });
    const asked = f.requested.length;
    f.clock.t += BACKOFF_MAX_MS * 10;
    expect((await f.updater.check()).status).toBe('gave-up');
    expect(f.requested.length).toBe(asked);

    f.hub.version = '0.0.55';
    publish(f, '0.0.55');
    expect((await f.updater.check()).status).toBe('installing');
  });

  it('counts an installer that ran without changing the version as a failure at the next start', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    publish(f, '0.0.54');
    expect((await f.updater.check()).status).toBe('installing');

    // The app starts again, still 0.0.53.
    const again = build(dir, '0.0.53', '0.0.54');
    publish(again, '0.0.54');
    again.clock.t = f.clock.t;
    again.updater.recordStartup();
    expect(await again.updater.check()).toMatchObject({ status: 'waiting' });
    expect(again.launched).toHaveLength(0);
  });

  it('clears its state and installer once the new version is running', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    publish(f, '0.0.54');
    await f.updater.check();
    const running = build(dir, '0.0.54', '0.0.54');
    running.updater.recordStartup();
    expect(fs.existsSync(path.join(dir, 'updates', '0.0.54'))).toBe(false);
    expect((await running.updater.check()).status).toBe('current');
  });

  it('does not start a second update while one is in progress', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    publish(f, '0.0.54');
    const [a, b] = await Promise.all([f.updater.check(), f.updater.check()]);
    expect([a.status, b.status].sort()).toEqual(['busy', 'installing']);
    expect(f.launched).toHaveLength(1);
  });

  it('never logs anything but versions and short reasons', async () => {
    const f = build(dir, '0.0.53', '0.0.54');
    publish(f, '0.0.54');
    await f.updater.check();
    expect(f.logs.join('\n')).not.toMatch(/token|bearer|password/i);
  });
});
