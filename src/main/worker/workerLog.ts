import * as fs from 'fs';
import * as path from 'path';

export const LOG_FILE = 'worker.log';

/** Rotate when the file would pass this size; keep the newest this many old files. */
const MAX_BYTES = 1024 * 1024;
const KEEP = 3;
/** One line never holds more than this many characters, so one odd file name cannot fill the log. */
const MAX_LINE = 600;

/**
 * The worker's own record of what happened on this machine: one line for every command it received, every change to
 * its settings, every refusal and every finished run. It is a plain text file in the worker's data folder, readable by
 * this user only, rotated by size. The hub may show a copy; this file is the record.
 *
 * Lines hold paths, ids, counts and reasons. Never a token, a password or a signature.
 */
export class WorkerLog {
  private readonly file: string;
  private warned = false;

  constructor(
    private readonly dataDir: string,
    private readonly now: () => Date = () => new Date()
  ) {
    this.file = path.join(dataDir, LOG_FILE);
  }

  /** Adds one line: `<time> <kind> <text>`. Never throws (a full disk must not stop the worker). */
  write(kind: string, text: string): void {
    const clean = text.replace(/[\r\n\t]+/g, ' ').trim();
    const line = `${this.now().toISOString()} ${kind.padEnd(8)} ${clean.length > MAX_LINE ? `${clean.slice(0, MAX_LINE)}…` : clean}\n`;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
      this.rotateIfNeeded(Buffer.byteLength(line));
      fs.appendFileSync(this.file, line, { mode: 0o600 });
    } catch (err) {
      if (!this.warned) {
        this.warned = true;
        console.error(`The worker log (${this.file}) cannot be written: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  private rotateIfNeeded(incoming: number): void {
    let size = 0;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      return;
    }
    if (size + incoming <= MAX_BYTES) return;
    for (let i = KEEP; i >= 1; i--) {
      const from = i === 1 ? this.file : `${this.file}.${i - 1}`;
      const to = `${this.file}.${i}`;
      try {
        if (i === KEEP) fs.rmSync(to, { force: true });
        if (fs.existsSync(from)) fs.renameSync(from, to);
      } catch {
        // A file in use on Windows is left where it is; the next rotation tries again.
      }
    }
  }

  /** The newest `count` lines, oldest first (across the current file and the last rotated one if needed). */
  recent(count: number): string[] {
    const lines: string[] = [];
    for (const f of [`${this.file}.1`, this.file]) {
      try {
        lines.push(...fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.length > 0));
      } catch {
        // No such file yet.
      }
    }
    return lines.slice(-Math.max(1, count));
  }
}

/** A log that writes nowhere, for tests and workers that were given none. */
export const NO_LOG = { write(): void {}, recent: (): string[] => [] } as unknown as WorkerLog;
