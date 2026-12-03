import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { compareVersions } from '../../shared/versionNotice';

/**
 * A Windows worker keeps up with its hub by itself. When the hub runs a newer version than this worker, the worker
 * downloads that exact version's installer from the project's GitHub release, checks it against the checksum the release
 * publishes, and only then runs it (silently, over the existing install) and restarts.
 *
 * The rules, in the order they are applied:
 *  - Only a strictly newer, plain `X.Y.Z` hub version counts. A hub that is older, equal, unreadable or a dev build never
 *    changes the worker: no downgrades.
 *  - The download comes only from `https://github.com/<owner>/<repo>/releases/download/v<hub version>/`. The hub only
 *    says which version; it never supplies a URL.
 *  - `latest.yml` of that same release names the installer and its SHA-512 and size. A missing or different file name,
 *    version, checksum or size means nothing is installed and the running worker is left alone.
 *  - A failure is remembered on disk. The next try waits longer each time (15 minutes, doubling, at most a day) and stops
 *    after MAX_FAILURES for the same hub version, so a broken release cannot make the worker spin.
 *  - Never while a job is running, and never twice at once.
 *
 * No Electron import here: the app passes in what it needs, and the tests pass in fakes. No token or hub address is
 * ever logged by this file.
 */

/** Where the Windows worker's releases live. The hub sends a version number only, never a URL. */
export const RELEASE_REPO = 'kvgenius/FileShuttle';
export const RELEASE_BASE_URL = `https://github.com/${RELEASE_REPO}/releases/download`;

export const BACKOFF_START_MS = 15 * 60 * 1000;
export const BACKOFF_MAX_MS = 24 * 60 * 60 * 1000;
export const MAX_FAILURES = 5;
/** The installer is about 115 MB today; anything past this is not the installer. */
export const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;
const MAX_YML_BYTES = 64 * 1024;

const PLAIN_VERSION = /^\d+\.\d+\.\d+$/;

/** The hub's version when it is a plain X.Y.Z (a leading "v" is dropped); otherwise null. */
export function releaseVersion(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const clean = text.trim().replace(/^v/, '');
  return PLAIN_VERSION.test(clean) ? clean : null;
}

/** True only when the hub's version is a plain release version strictly newer than this worker's. */
export function shouldUpdate(current: string, hub: string | null | undefined): boolean {
  const target = releaseVersion(hub);
  if (!target) return false;
  const diff = compareVersions(target, current);
  return diff !== null && diff > 0;
}

export function installerName(version: string): string {
  return `FileShuttle-Setup-${version}.exe`;
}

export function releaseUrls(version: string): { base: string; installer: string; yml: string } {
  const base = `${RELEASE_BASE_URL}/v${version}/`;
  return { base, installer: `${base}${installerName(version)}`, yml: `${base}latest.yml` };
}

// ---------------------------------------------------------------- latest.yml

export interface PublishedChecksum {
  version: string;
  file: string;
  /** Base64, as electron-builder writes it. */
  sha512: string;
  size: number;
}

/** Reads the three keys electron-builder's latest.yml has for the installer (version, path, sha512 and size). */
export function parseLatestYml(text: string): PublishedChecksum | null {
  const top = (key: string): string | null => {
    const match = new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, 'm').exec(text);
    return match ? match[1].replace(/^['"]|['"]$/g, '') : null;
  };
  const version = top('version');
  const file = top('path');
  const sha512 = top('sha512');
  const size = /^[ \t]+size:[ \t]*(\d+)[ \t]*$/m.exec(text)?.[1];
  if (!version || !file || !sha512 || !size) return null;
  if (!/^[A-Za-z0-9+/]{86}==$/.test(sha512)) return null;
  return { version, file, sha512, size: Number(size) };
}

// ---------------------------------------------------------------- state

export interface UpdateState {
  /** The hub version the numbers below are about. */
  target: string | null;
  failures: number;
  /** Epoch ms: no new attempt before this. */
  nextAttemptAt: number;
  lastError: string | null;
  /** Set when the installer was started and cleared when the new version starts; still set at startup means it did not take. */
  installingFrom: string | null;
}

const EMPTY_STATE: UpdateState = { target: null, failures: 0, nextAttemptAt: 0, lastError: null, installingFrom: null };

export function backoffDelay(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(BACKOFF_START_MS * 2 ** (failures - 1), BACKOFF_MAX_MS);
}

export class UpdateStateStore {
  constructor(private readonly file: string) {}

  load(): UpdateState {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<UpdateState>;
      return {
        target: typeof raw.target === 'string' ? raw.target : null,
        failures: Number.isInteger(raw.failures) && (raw.failures as number) > 0 ? (raw.failures as number) : 0,
        nextAttemptAt: typeof raw.nextAttemptAt === 'number' ? raw.nextAttemptAt : 0,
        lastError: typeof raw.lastError === 'string' ? raw.lastError.slice(0, 300) : null,
        installingFrom: typeof raw.installingFrom === 'string' ? raw.installingFrom : null,
      };
    } catch {
      return { ...EMPTY_STATE };
    }
  }

  save(state: UpdateState): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(state, null, 2));
  }
}

// ---------------------------------------------------------------- the updater

export class UpdateError extends Error {}

export interface WorkerUpdaterOptions {
  /** This worker's own version (app.getVersion()). */
  currentVersion: string;
  /** Folder for the downloaded installer and the state file. */
  updatesDir: string;
  /** Asks the hub which version it runs; null when it cannot say (an older hub, or not reachable). */
  getHubVersion: () => Promise<string | null>;
  /** True while a job is running: the update waits. */
  isBusy?: () => boolean;
  /** Starts the installer detached, with the arguments given. Must not wait for it. */
  launchInstaller: (installerPath: string, args: string[]) => void;
  /** Closes the app so the installer can replace it. */
  quit: () => void;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (message: string) => void;
}

export type UpdateOutcome =
  | { status: 'current' }
  | { status: 'unknown-hub-version' }
  | { status: 'busy' }
  | { status: 'waiting'; until: number }
  | { status: 'gave-up'; target: string }
  | { status: 'installing'; version: string }
  | { status: 'failed'; version: string; error: string };

/** The arguments electron-updater gives the same installer: an update (not a fresh install), silent, start the app after. */
export const INSTALLER_ARGS = ['--updated', '/S', '--force-run'];

export class WorkerUpdater {
  private readonly store: UpdateStateStore;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly doFetch: typeof fetch;
  private running = false;

  constructor(private readonly opts: WorkerUpdaterOptions) {
    this.store = new UpdateStateStore(path.join(opts.updatesDir, 'state.json'));
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => undefined);
    this.doFetch = opts.fetchImpl ?? fetch;
  }

  /**
   * Call once when the app starts. If the last start-up ran the installer and this version is still older than what was
   * wanted, the install did not take: that counts as a failure (so it backs off). If it did take, the leftovers go.
   */
  recordStartup(): void {
    const state = this.store.load();
    if (!state.installingFrom) return;
    const reached = state.target !== null && (compareVersions(this.opts.currentVersion, state.target) ?? -1) >= 0;
    if (reached) {
      this.log(`update: now running ${this.opts.currentVersion}`);
      this.store.save({ ...EMPTY_STATE });
      this.removeInstallers();
      return;
    }
    this.log(`update: the installer for ${state.target} ran but this is still ${this.opts.currentVersion}`);
    this.fail(state, state.target ?? 'unknown', 'The installer ran but the worker did not change version.');
  }

  /** One check: asks the hub its version and, when it is newer, updates. Safe to call on a timer. */
  async check(): Promise<UpdateOutcome> {
    if (this.running) return { status: 'busy' };
    this.running = true;
    try {
      return await this.checkOnce();
    } finally {
      this.running = false;
    }
  }

  private async checkOnce(): Promise<UpdateOutcome> {
    let hubVersion: string | null;
    try {
      hubVersion = await this.opts.getHubVersion();
    } catch {
      return { status: 'unknown-hub-version' };
    }
    if (!shouldUpdate(this.opts.currentVersion, hubVersion)) {
      return hubVersion === null ? { status: 'unknown-hub-version' } : { status: 'current' };
    }
    const target = releaseVersion(hubVersion)!;

    let state = this.store.load();
    if (state.target !== target) {
      // The hub moved on (a newer fix, say): the old failures are about a different version.
      state = { ...EMPTY_STATE, target };
      this.store.save(state);
    }
    if (state.failures >= MAX_FAILURES) return { status: 'gave-up', target };
    if (this.now() < state.nextAttemptAt) return { status: 'waiting', until: state.nextAttemptAt };
    if (this.opts.isBusy?.()) return { status: 'busy' };

    this.log(`update: the hub runs ${target}, this worker ${this.opts.currentVersion}; downloading`);
    let installer: string;
    try {
      installer = await this.download(target);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.fail(state, target, error);
      return { status: 'failed', version: target, error };
    }
    // The download can take minutes: a job may have started meanwhile. The file stays for the next try.
    if (this.opts.isBusy?.()) return { status: 'busy' };

    this.store.save({ ...state, installingFrom: this.opts.currentVersion, lastError: null });
    this.log(`update: installing ${target}`);
    try {
      this.opts.launchInstaller(installer, INSTALLER_ARGS);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.fail({ ...state, installingFrom: null }, target, `Could not start the installer: ${error}`);
      return { status: 'failed', version: target, error };
    }
    this.opts.quit();
    return { status: 'installing', version: target };
  }

  private fail(state: UpdateState, target: string, error: string): void {
    const failures = (state.target === target ? state.failures : 0) + 1;
    this.log(`update: failed for ${target} (attempt ${failures}): ${error}`);
    this.store.save({
      target,
      failures,
      nextAttemptAt: this.now() + backoffDelay(failures),
      lastError: error.slice(0, 300),
      installingFrom: null,
    });
  }

  private versionDir(version: string): string {
    return path.join(this.opts.updatesDir, version);
  }

  private removeInstallers(): void {
    try {
      for (const entry of fs.readdirSync(this.opts.updatesDir, { withFileTypes: true })) {
        if (entry.isDirectory()) fs.rmSync(path.join(this.opts.updatesDir, entry.name), { recursive: true, force: true });
      }
    } catch {
      // Nothing to clean.
    }
  }

  /** Downloads the installer for `version` and returns its path, but only if it matches the release's published checksum. */
  async download(version: string): Promise<string> {
    const urls = releaseUrls(version);
    const published = await this.fetchPublished(urls.yml, version);

    const dir = this.versionDir(version);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const finalPath = path.join(dir, installerName(version));
    const partPath = `${finalPath}.part`;
    try {
      const response = await this.get(urls.installer);
      if (!response.body) throw new UpdateError('The release download had no content.');
      const hash = crypto.createHash('sha512');
      const out = fs.createWriteStream(partPath);
      let size = 0;
      const limit = Math.min(published.size, MAX_INSTALLER_BYTES);
      try {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) throw new UpdateError('The download is bigger than the release says. Nothing was installed.');
          hash.update(value);
          if (!out.write(value)) await new Promise<void>((resolve) => out.once('drain', () => resolve()));
        }
      } finally {
        await new Promise<void>((resolve) => out.end(() => resolve()));
      }
      if (size !== published.size) throw new UpdateError('The download is not the size the release says. Nothing was installed.');
      const actual = hash.digest('base64');
      if (!sameDigest(actual, published.sha512)) {
        throw new UpdateError('The download does not match the release checksum (SHA-512). Nothing was installed.');
      }
      fs.renameSync(partPath, finalPath);
      return finalPath;
    } catch (err) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw err;
    }
  }

  private async fetchPublished(url: string, version: string): Promise<PublishedChecksum> {
    const response = await this.get(url);
    const text = (await response.text()).slice(0, MAX_YML_BYTES);
    const published = parseLatestYml(text);
    if (!published) throw new UpdateError('The release has no usable checksum file (latest.yml). Nothing was installed.');
    if (published.version !== version || published.file !== installerName(version)) {
      throw new UpdateError('The release checksum file is for a different version or file. Nothing was installed.');
    }
    if (published.size <= 0 || published.size > MAX_INSTALLER_BYTES) {
      throw new UpdateError('The release checksum file has an unreasonable size. Nothing was installed.');
    }
    return published;
  }

  /** A GET that must start and end on https (a redirect to GitHub's download host is fine, to anything else is not). */
  private async get(url: string): Promise<Response> {
    if (!url.startsWith(RELEASE_BASE_URL + '/')) throw new UpdateError('Refused to download from outside the release.');
    let response: Response;
    try {
      response = await this.doFetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60 * 1000) });
    } catch (err) {
      throw new UpdateError(`Could not download from the release: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (response.url && !response.url.startsWith('https://')) throw new UpdateError('The download was redirected away from https.');
    if (!response.ok) throw new UpdateError(`The release download failed (HTTP ${response.status}).`);
    return response;
  }
}

function sameDigest(a: string, b: string): boolean {
  const x = Buffer.from(a, 'base64');
  const y = Buffer.from(b, 'base64');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
