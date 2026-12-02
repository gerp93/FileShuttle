import { Fragment, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  computeRunStatus,
  FileOutcome,
  MappingRecord,
  outcomeReasonLabel,
  RUN_STATUSES,
  RunStatus,
  runStatusClass,
  runStatusMeaning,
  RunSummary,
} from '../../shared/types';
import { describeUndo, planUndo, summarizeUndoPlan } from '../../shared/undoPlan';
import Icon from '../components/Icon';
import { Drawer, Snackbar, Switch } from '../components/ui';
import { errorMessage } from '../utils/errors';
import { clockTime, countsSummary, dayLabel, duration, statusText } from '../utils/format';
import { isWebMode } from '../utils/platform';

type Counts = Pick<
  RunSummary,
  'filesMoved' | 'filesCopied' | 'filesDeleted' | 'filesSkipped' | 'filesErrored' | 'filesExtracted' | 'filesZipped'
>;

interface JobHistoryGroup {
  kind: 'job';
  rootId: number;
  jobName: string;
  triggerType: RunSummary['triggerType'];
  startedAt: string;
  finishedAt: string;
  status: RunSummary['status'];
  totals: Counts;
  steps: RunSummary[];
}

interface StandaloneHistoryEntry {
  kind: 'standalone';
  run: RunSummary;
}

type HistoryEntry = JobHistoryGroup | StandaloneHistoryEntry;

/** Whether a run has anything Undo can act on. An undo run can only be reversed for its moves. */
function canUndo(run: RunSummary): boolean {
  if (run.triggerType === 'system' || run.undoneByRunId) return false;
  if (run.triggerType === 'undo') return run.filesMoved > 0;
  return run.filesMoved + run.filesCopied + run.filesDeleted + run.filesExtracted + run.filesZipped > 0;
}

function runMovedFiles(run: Counts): boolean {
  return run.filesMoved + run.filesCopied + run.filesDeleted + run.filesExtracted + run.filesZipped > 0;
}


function StatusBadge({ counts }: { counts: Counts }) {
  const status = computeRunStatus(counts);
  return (
    <span className={`badge ${runStatusClass(status)}`} title={runStatusMeaning(status)}>
      {statusText(status)}
    </span>
  );
}


function entryStatus(entry: HistoryEntry): RunStatus {
  return computeRunStatus(entry.kind === 'job' ? entry.totals : entry.run);
}

function sumCounts(runs: RunSummary[]): Counts {
  return {
    filesMoved: runs.reduce((sum, run) => sum + run.filesMoved, 0),
    filesCopied: runs.reduce((sum, run) => sum + run.filesCopied, 0),
    filesDeleted: runs.reduce((sum, run) => sum + run.filesDeleted, 0),
    filesSkipped: runs.reduce((sum, run) => sum + run.filesSkipped, 0),
    filesErrored: runs.reduce((sum, run) => sum + run.filesErrored, 0),
    filesExtracted: runs.reduce((sum, run) => sum + run.filesExtracted, 0),
    filesZipped: runs.reduce((sum, run) => sum + run.filesZipped, 0),
  };
}

function groupHistory(runs: RunSummary[]): HistoryEntry[] {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const used = new Set<number>();
  const children = new Map<number, RunSummary[]>();

  for (const run of runs) {
    if (run.triggeredByRunId != null && byId.has(run.triggeredByRunId)) {
      const siblings = children.get(run.triggeredByRunId) ?? [];
      siblings.push(run);
      children.set(run.triggeredByRunId, siblings);
    }
  }

  const findRoot = (run: RunSummary): RunSummary => {
    let current = run;
    const seen = new Set<number>();
    while (
      current.triggeredByRunId != null &&
      byId.has(current.triggeredByRunId) &&
      !seen.has(current.id)
    ) {
      seen.add(current.id);
      current = byId.get(current.triggeredByRunId)!;
    }
    return current;
  };

  const collectChain = (root: RunSummary): RunSummary[] => {
    const chain = [root];
    used.add(root.id);
    let currentId = root.id;
    while (true) {
      const next = (children.get(currentId) ?? []).find((run) => !used.has(run.id));
      if (!next) break;
      chain.push(next);
      used.add(next.id);
      currentId = next.id;
    }
    return chain;
  };

  const entries: HistoryEntry[] = [];
  for (const run of runs) {
    if (used.has(run.id)) continue;

    if (run.triggerType === 'system' || run.triggerType === 'undo' || run.jobId == null) {
      used.add(run.id);
      entries.push({ kind: 'standalone', run });
      continue;
    }

    const chain = collectChain(findRoot(run));
    const totals = sumCounts(chain);
    entries.push({
      kind: 'job',
      rootId: chain[0].id,
      jobName: chain[0].jobNameSnapshot ?? 'Job',
      triggerType: chain[0].triggerType,
      startedAt: chain[0].startedAt,
      finishedAt: chain[chain.length - 1].finishedAt,
      status: computeRunStatus(totals),
      totals,
      steps: chain,
    });
  }

  return entries;
}

function PathLines({ mapping }: { mapping: MappingRecord | undefined }) {
  if (!mapping) return null;
  // "Open in Explorer" opens a window on the PC; it means nothing from the phone, so the paths are plain text there.
  const web = isWebMode();
  const line = (label: string, folder: string) =>
    web ? (
      <div className="history-path history-path-static">
        <span className="muted">{label}</span>
        <span>{folder}</span>
      </div>
    ) : (
      <button
        type="button"
        className="history-path"
        title={`Open ${folder}`}
        onClick={() => void window.fileshuttleAPI.shell.openPath(folder)}
      >
        <span className="muted">{label}</span>
        <span>{folder}</span>
      </button>
    );
  return (
    <div className="history-paths">
      {line('From', mapping.sourcePath)}
      {mapping.actionType !== 'delete' && line('To', mapping.destPath)}
    </div>
  );
}

/** Every file a run touched, one row each. */
function FileDetails({ expanded }: { expanded: FileOutcome[] | undefined }) {
  if (expanded === undefined) return <p className="muted">Loading file detail…</p>;
  if (expanded.length === 0) return <p className="muted">No file detail recorded for this run.</p>;
  return (
    <div className="file-list">
      {expanded.map((detail, i) => {
        const reason = outcomeReasonLabel(detail.reason);
        const failed = detail.outcome === 'error';
        return (
          <div key={i} className="file-row">
            <span className={`outcome${failed ? ' error' : ''}`}>{detail.outcome}</span>
            <div className="paths">
              <div>{detail.sourcePath}</div>
              {detail.destPath && <div className="to">→ {detail.destPath}</div>}
              {(reason || failed) && (
                <div className={`reason${failed ? ' error' : ''}`}>{reason ?? 'No reason was recorded for this error.'}</div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** How many failed files a run row spells out before pointing at the full list. */
const ERROR_LINES_SHOWN = 3;

/** The reasons a run had errors, visible without opening anything. */
function ErrorLines({ errors, total, onMore }: { errors: FileOutcome[] | undefined; total: number; onMore: () => void }) {
  if (!errors?.length) return null;
  const shown = errors.slice(0, ERROR_LINES_SHOWN);
  const hidden = total - shown.length;
  return (
    <div className="run-errors" role="alert">
      {shown.map((detail, i) => (
        <div key={i} className="run-detail">
          <strong>{detail.sourcePath}</strong>
          <div>{outcomeReasonLabel(detail.reason) ?? 'No reason was recorded for this error.'}</div>
        </div>
      ))}
      {hidden > 0 && (
        <button type="button" className="text" style={{ padding: '2px 0' }} onClick={onMore}>
          …and {hidden} more
        </button>
      )}
    </div>
  );
}

/** One step of a run (or a run on its own): what happened, where, and what can be done about it. */
function StepRow({
  run,
  mapping,
  errors,
  showTitle,
  onFiles,
  onUndo,
}: {
  run: RunSummary;
  mapping: MappingRecord | undefined;
  errors: FileOutcome[] | undefined;
  showTitle: boolean;
  onFiles: () => void;
  onUndo: () => void;
}) {
  const navigate = useNavigate();
  const status = computeRunStatus(run);
  return (
    <div className="run-step">
      <span className={`status-dot ${runStatusClass(status)}`} title={statusText(status)} />
      <div className="run-step-main">
        {showTitle && (
          <div className="run-step-title">
            <span>{run.mappingNameSnapshot}</span>
            <span className="muted" style={{ fontWeight: 400 }}>{countsSummary(run)}</span>
          </div>
        )}
        <PathLines mapping={mapping} />
        <ErrorLines errors={errors} total={run.filesErrored} onMore={onFiles} />
      </div>
      <div className="run-step-actions">
        <button type="button" className="text" onClick={onFiles} title="Every file this step handled">
          Files
        </button>
        {run.undoneByRunId ? (
          <span className="muted" style={{ padding: '0 8px' }}>Undone</span>
        ) : canUndo(run) ? (
          <button type="button" className="text" onClick={onUndo}>
            <Icon name="undo" size={15} />
            Undo
          </button>
        ) : null}
        {mapping && (
          <button
            type="button"
            className="icon-button"
            title="Edit the job this step belongs to"
            aria-label="Edit the job this step belongs to"
            onClick={() => navigate(`/jobs/${mapping.jobId}`)}
          >
            <Icon name="edit" size={16} />
          </button>
        )}
      </div>
    </div>
  );
}

function triggerWord(trigger: RunSummary['triggerType']): string {
  if (trigger === 'manual') return 'Run by hand';
  if (trigger === 'scheduled') return 'Scheduled';
  if (trigger === 'undo') return 'Undo';
  return 'System';
}

function entryStart(entry: HistoryEntry): string {
  return entry.kind === 'job' ? entry.startedAt : entry.run.startedAt;
}

type Scope = 'all' | `job:${number}` | `mapping:${number}`;

export default function History() {
  const [mappings, setMappings] = useState<MappingRecord[]>([]);
  const [jobs, setJobs] = useState<{ id: number; name: string }[]>([]);
  const [scope, setScope] = useState<Scope>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | RunStatus>('all');
  const [showEmpty, setShowEmpty] = useState(false);
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [expanded, setExpanded] = useState<Record<number, FileOutcome[]>>({});
  const [errorDetails, setErrorDetails] = useState<Record<number, FileOutcome[]>>({});
  const [filesFor, setFilesFor] = useState<RunSummary | null>(null);
  const [confirmUndo, setConfirmUndo] = useState<{ run: RunSummary; lines: string[]; notUndoable: number } | null>(null);
  const [snackbar, setSnackbar] = useState('');

  // Failed runs show why they failed right in the list; fetch just those.
  const loadErrorDetails = async (list: RunSummary[]) => {
    const failed = list.filter((run) => run.filesErrored > 0 && run.triggerType !== 'system').slice(0, 50);
    const loaded = await Promise.all(
      failed.map(async (run) => {
        const detail = await window.fileshuttleAPI.history.getDetail(run.id);
        return [run.id, detail.filter((d) => d.outcome === 'error')] as const;
      })
    );
    setErrorDetails(Object.fromEntries(loaded));
  };

  const load = async () => {
    let list: RunSummary[];
    const [kind, rawId] = scope.split(':');
    if (kind === 'job') {
      list = await window.fileshuttleAPI.history.list({ jobId: parseInt(rawId, 10) });
    } else if (kind === 'mapping') {
      list = await window.fileshuttleAPI.history.list({ mappingId: parseInt(rawId, 10) });
    } else {
      list = await window.fileshuttleAPI.history.list();
    }

    const grouped = groupHistory(list).filter((entry) => {
      if (statusFilter !== 'all' && entryStatus(entry) !== statusFilter) return false;
      if (statusFilter !== 'all') return true;
      if (entry.kind === 'standalone' && entry.run.triggerType === 'system') return true;
      if (showEmpty) return true;
      // A failure is meaningful even when nothing moved, so it is never hidden.
      const counts = entry.kind === 'job' ? entry.totals : entry.run;
      return runMovedFiles(counts) || counts.filesErrored > 0;
    });
    setEntries(grouped);
    void loadErrorDetails(list);
  };

  useEffect(() => {
    void window.fileshuttleAPI.mappings.list().then(setMappings);
    void window.fileshuttleAPI.jobs.list().then(setJobs);
  }, []);

  useEffect(() => {
    void load();
  }, [scope, statusFilter, showEmpty]);

  const mappingFor = (run: RunSummary) =>
    run.mappingId != null ? mappings.find((mapping) => mapping.id === run.mappingId) : undefined;

  const openFiles = async (run: RunSummary) => {
    setFilesFor(run);
    if (!expanded[run.id]) {
      const detail = await window.fileshuttleAPI.history.getDetail(run.id);
      setExpanded((current) => ({ ...current, [run.id]: detail }));
    }
  };

  // Work out, from the run's recorded files, exactly what Undo will do and say so first.
  const requestUndo = async (run: RunSummary) => {
    const detail = await window.fileshuttleAPI.history.getDetail(run.id);
    const plan = planUndo(detail, run.triggerType === 'undo');
    setConfirmUndo({ run, lines: describeUndo(summarizeUndoPlan(plan)), notUndoable: plan.notUndoable.length });
  };

  const doUndo = async (run: RunSummary) => {
    setConfirmUndo(null);
    try {
      const result = await window.fileshuttleAPI.history.undo(run.id);
      const parts: string[] = [];
      if (result.filesMoved) parts.push(`restored/moved back ${result.filesMoved}`);
      if (result.filesDeleted) parts.push(`removed ${result.filesDeleted}`);
      if (result.filesSkipped) parts.push(`skipped ${result.filesSkipped}`);
      if (result.filesErrored) parts.push(`errored ${result.filesErrored}`);
      setSnackbar(`Undo finished: ${parts.length ? parts.join(', ') : 'nothing to do'}. It is listed at the top of History.`);
    } catch (err) {
      setSnackbar(`Undo failed: ${errorMessage(err)}`);
    }
    await load();
  };

  const filtered = scope !== 'all' || statusFilter !== 'all';
  let lastDay = '';

  return (
    <div className="page history-page">
      <h1 className="page-title">History</h1>

      <div className="history-toolbar">
        <select aria-label="Which runs" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
          <option value="all">All jobs</option>
          {jobs.length > 0 && (
            <optgroup label="Job">
              {jobs.map((job) => (
                <option key={job.id} value={`job:${job.id}`}>{job.name}</option>
              ))}
            </optgroup>
          )}
          {mappings.length > 0 && (
            <optgroup label="Step">
              {mappings.map((mapping) => {
                const job = jobs.find((j) => j.id === mapping.jobId);
                return (
                  <option key={mapping.id} value={`mapping:${mapping.id}`}>
                    {job ? `${job.name} › ` : ''}{mapping.name}
                  </option>
                );
              })}
            </optgroup>
          )}
        </select>
        <select aria-label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as 'all' | RunStatus)}>
          <option value="all">Any result</option>
          {RUN_STATUSES.map((status) => (
            <option key={status} value={status}>{statusText(status)}</option>
          ))}
        </select>
        {statusFilter === 'all' && (
          <Switch
            checked={showEmpty}
            onChange={setShowEmpty}
            label="Include runs that found nothing"
          />
        )}
      </div>

      {entries === null ? null : !entries.length ? (
        <div className="empty-state">
          <p>
            {filtered
              ? 'No runs match these filters.'
              : showEmpty
                ? 'Nothing has run yet. Runs show up here as soon as a job runs.'
                : 'No runs that moved files yet.'}
          </p>
          {filtered && (
            <button
              className="outline"
              onClick={() => {
                setScope('all');
                setStatusFilter('all');
              }}
            >
              Clear filters
            </button>
          )}
        </div>
      ) : (
        entries.map((entry) => {
          const day = dayLabel(entryStart(entry));
          const heading = day !== lastDay ? <h2 className="history-day">{day}</h2> : null;
          lastDay = day;

          if (entry.kind === 'standalone') {
            const run = entry.run;
            const isSystem = run.triggerType === 'system';
            return (
              <Fragment key={run.id}>
                {heading}
                <article className="card run-card">
                  <div className="run-head">
                    <div className="run-head-main">
                      <div className="run-title">
                        <StatusBadge counts={run} />
                        <strong>{run.mappingNameSnapshot}</strong>
                      </div>
                      <div className="run-sub">
                        {clockTime(run.startedAt)} · {triggerWord(run.triggerType)}
                        {isSystem ? (run.errorMessage ? ` · ${run.errorMessage}` : '') : ` · ${countsSummary(run)}`}
                      </div>
                    </div>
                  </div>
                  {!isSystem && (
                    <div className="run-steps">
                      <StepRow
                        run={run}
                        mapping={mappingFor(run)}
                        errors={errorDetails[run.id]}
                        showTitle={false}
                        onFiles={() => void openFiles(run)}
                        onUndo={() => void requestUndo(run)}
                      />
                    </div>
                  )}
                </article>
              </Fragment>
            );
          }

          const took = duration(entry.startedAt, entry.finishedAt);
          const single = entry.steps.length === 1;
          return (
            <Fragment key={`job-${entry.rootId}`}>
              {heading}
              <article className="card run-card">
                <div className="run-head">
                  <div className="run-head-main">
                    <div className="run-title">
                      <StatusBadge counts={entry.totals} />
                      <strong>{entry.jobName}</strong>
                    </div>
                    <div className="run-sub">
                      {clockTime(entry.startedAt)} · {triggerWord(entry.triggerType)}
                      {took ? ` · took ${took}` : ''} · {countsSummary(entry.totals)}
                    </div>
                  </div>
                </div>
                <div className="run-steps">
                  {entry.steps.map((run) => (
                    <StepRow
                      key={run.id}
                      run={run}
                      mapping={mappingFor(run)}
                      errors={errorDetails[run.id]}
                      showTitle={!single || run.mappingNameSnapshot !== entry.jobName}
                      onFiles={() => void openFiles(run)}
                      onUndo={() => void requestUndo(run)}
                    />
                  ))}
                </div>
              </article>
            </Fragment>
          );
        })
      )}

      <footer className="status-legend" aria-label="What the results mean">
        {RUN_STATUSES.map((status) => (
          <span key={status} className="status-legend-item">
            <span className={`badge ${runStatusClass(status)}`}>{statusText(status)}</span>
            <span className="muted">{runStatusMeaning(status)}</span>
          </span>
        ))}
      </footer>

      {filesFor && (
        <Drawer
          title={filesFor.mappingNameSnapshot}
          subtitle={`${dayLabel(filesFor.startedAt)}, ${clockTime(filesFor.startedAt)} · ${countsSummary(filesFor)}`}
          onClose={() => setFilesFor(null)}
          footer={
            <>
              <span className="spacer" />
              <button type="button" className="primary" onClick={() => setFilesFor(null)}>Close</button>
            </>
          }
        >
          <PathLines mapping={mappingFor(filesFor)} />
          <div style={{ height: 8 }} />
          <FileDetails expanded={expanded[filesFor.id]} />
        </Drawer>
      )}

      {confirmUndo && (
        <div className="dialog-overlay">
          <div className="dialog" role="dialog" aria-modal="true">
            <h3>Undo this run?</h3>
            <p style={{ marginBottom: 4 }}>
              Undoing &quot;{confirmUndo.run.mappingNameSnapshot}&quot; will:
            </p>
            {confirmUndo.lines.length ? (
              <ul style={{ marginTop: 4 }}>
                {confirmUndo.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">Nothing in this run can be undone automatically.</p>
            )}
            {confirmUndo.notUndoable > 0 && (
              <p className="muted">
                {confirmUndo.notUndoable} item{confirmUndo.notUndoable === 1 ? '' : 's'} can&apos;t be undone
                automatically and will be left as they are.
              </p>
            )}
            <p className="muted">
              Nothing is overwritten: a file is only put back if its original spot is free. Restoring from the
              Recycle Bin only works while the files are still in it (Windows).
            </p>
            <div className="dialog-actions">
              <button className="outline" onClick={() => setConfirmUndo(null)}>Cancel</button>
              <button
                className="primary"
                disabled={confirmUndo.lines.length === 0}
                onClick={() => void doUndo(confirmUndo.run)}
              >
                Undo
              </button>
            </div>
          </div>
        </div>
      )}

      <Snackbar message={snackbar} onDone={() => setSnackbar('')} />
    </div>
  );
}
