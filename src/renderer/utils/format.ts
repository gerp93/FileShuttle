import type { ActionType, JobRecord, RunCounts, RunStatus } from '../../shared/types';

/** "just now", "5 min ago", "3 hr ago", "2 days ago", or the date. */
export function relativeTime(iso: string): string {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return iso;
  const seconds = (Date.now() - when.getTime()) / 1000;
  if (seconds < 60) return 'just now';
  const minutes = seconds / 60;
  if (minutes < 60) return `${Math.floor(minutes)} min ago`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.floor(hours)} hr ago`;
  const days = hours / 24;
  if (days < 7) return `${Math.floor(days)} day${days >= 2 ? 's' : ''} ago`;
  return when.toLocaleDateString();
}

/** The schedule of a job in a few words. */
export function scheduleSummary(record: Pick<JobRecord, 'scheduleType' | 'scheduleIntervalMinutes' | 'scheduleDailyTimes'>): string {
  if (record.scheduleType === 'interval') {
    const n = record.scheduleIntervalMinutes ?? 0;
    if (n >= 60 && n % 60 === 0) return n === 60 ? 'Every hour' : `Every ${n / 60} hours`;
    return `Every ${n} min`;
  }
  if (record.scheduleType === 'daily_at') return `Daily at ${record.scheduleDailyTimes.join(', ')}`;
  if (record.scheduleType === 'watch') return 'When files arrive';
  return 'Manual only';
}

export function plural(n: number, noun: string, many = `${noun}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? noun : many}`;
}

/** Only the counts that happened, e.g. "moved 12, skipped 2". "nothing to do" when all are zero. */
export function countsSummary(c: Partial<RunCounts>): string {
  const parts: string[] = [];
  const add = (n: unknown, verb: string) => {
    if (typeof n === 'number' && n > 0) parts.push(`${verb} ${n.toLocaleString()}`);
  };
  add(c.filesMoved, 'moved');
  add(c.filesCopied, 'copied');
  add(c.filesDeleted, 'deleted');
  add(c.filesZipped, 'zipped');
  add(c.filesExtracted, 'extracted');
  add(c.filesSkipped, 'skipped');
  add(c.filesErrored, 'failed');
  return parts.length ? parts.join(', ') : 'nothing to do';
}

export const ACTION_VERBS: Record<ActionType, string> = {
  move: 'Move',
  copy: 'Copy',
  delete: 'Delete',
  zip: 'Zip',
  unzip: 'Unzip',
};

/** "09:00" in the viewer's clock. */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** "Today", "Yesterday", or a date such as "Mon, Dec 1". */
export function dayLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(new Date()) - start(d)) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

/** How long a run took: "3 s", "2 min 40 s", "1 hr 5 min". Empty when unknown. */
export function duration(startIso: string, endIso: string): string {
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} hr ${m % 60} min` : `${h} hr`;
}

/** Status words for people (the stored labels are shouting capitals). */
export function statusText(status: RunStatus): string {
  if (status === 'with_skips') return 'Done, some skipped';
  if (status === 'partial') return 'Some failed';
  if (status === 'error') return 'Failed';
  return 'Success';
}

/** The last folder of a path, with a leading "…\" when anything was cut: "…\Documents\PDFs" → "…\PDFs". */
export function lastFolder(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const cut = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (cut <= 0 || cut === trimmed.length - 1) return path;
  const sep = trimmed[cut];
  return `…${sep}${trimmed.slice(cut + 1)}`;
}
