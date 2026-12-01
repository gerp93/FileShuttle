import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { MAX_DAILY_TIMES, validateJobInput } from '../../shared/schedule';
import { CreateJobInput, CreateMappingInput, JobMappingInput, StepPreview, WorkerInfo } from '../../shared/types';
import MappingFields, {
  draftFromRecord,
  draftSummary,
  draftToInput,
  duplicateDraft,
  emptyDraft,
  type MappingDraft,
} from '../components/MappingFields';
import PreviewDialog from '../components/PreviewDialog';
import { errorMessage } from '../utils/errors';

const SCHEDULE_TYPES = [
  ['manual', 'Manual only'],
  ['interval', 'Every N minutes'],
  ['daily_at', 'Daily at a specific time'],
  ['watch', 'Watch folder for new files'],
] as const;

export default function JobEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const isNew = !id;
  const jobId = id ? parseInt(id, 10) : null;

  const [name, setName] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [catchUp, setCatchUp] = useState(false);
  const [scheduleType, setScheduleType] = useState<'manual' | 'interval' | 'daily_at' | 'watch'>('manual');
  const [intervalMinutes, setIntervalMinutes] = useState('30');
  const [dailyTimes, setDailyTimes] = useState<string[]>(['09:00']);
  const [drafts, setDrafts] = useState<MappingDraft[]>(() => (id ? [] : [emptyDraft()]));
  // The rows shown open. A new job's first mapping starts open; saved ones start folded.
  const [open, setOpen] = useState<Set<string>>(() => new Set(drafts.map((d) => d.key)));
  const [workers, setWorkers] = useState<WorkerInfo[]>([]);
  const [workerId, setWorkerId] = useState<string | null>(null);
  const [savedWorkerId, setSavedWorkerId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ title: string; step: StepPreview } | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void window.fileshuttleAPI.workers.list().then(
      (list) => {
        setWorkers(list);
        // A new job starts on this computer (the local machine) unless another is picked.
        setWorkerId((current) => current ?? list.find((w) => w.kind === 'local')?.id ?? null);
      },
      () => undefined
    );
    if (jobId) {
      void window.fileshuttleAPI.jobs.get(jobId).then((record) => {
        if (!record) return;
        setName(record.name);
        setEnabled(record.enabled);
        setCatchUp(record.catchUp);
        setScheduleType(record.scheduleType);
        setIntervalMinutes(String(record.scheduleIntervalMinutes ?? 30));
        setDailyTimes(record.scheduleDailyTimes.length ? record.scheduleDailyTimes : ['09:00']);
        setWorkerId(record.workerId);
        setSavedWorkerId(record.workerId);
        setDrafts(record.steps.map(draftFromRecord));
        setOpen(new Set());
      });
    }
  }, [jobId]);

  const selected = workers.find((w) => w.id === workerId) ?? null;
  const machineName = (wid: string | null) => workers.find((w) => w.id === wid)?.name ?? '';

  const update = (key: string, draft: MappingDraft) => setDrafts((list) => list.map((d) => (d.key === key ? draft : d)));
  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const addMapping = () => {
    const draft = emptyDraft();
    setDrafts((list) => [...list, draft]);
    setOpen((current) => new Set(current).add(draft.key));
  };
  const duplicate = (index: number) => {
    const copy = duplicateDraft(drafts[index]);
    setDrafts((list) => [...list.slice(0, index + 1), copy, ...list.slice(index + 1)]);
    setOpen((current) => new Set(current).add(copy.key));
  };
  const remove = (index: number) => setDrafts((list) => list.filter((_, i) => i !== index));
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= drafts.length) return;
    const next = [...drafts];
    [next[index], next[target]] = [next[target], next[index]];
    setDrafts(next);
  };

  const label = (index: number) => {
    const n = drafts[index].name.trim();
    return `Mapping ${index + 1}${n ? ` (${n})` : ''}`;
  };

  /** Folder problems that could never work (a file, a malformed path). A folder that merely isn't there only warns. */
  const hardFolderProblem = async (input: CreateMappingInput): Promise<string | null> => {
    const checks: Array<[string, string, 'source' | 'destination']> = [['Source folder', input.sourcePath, 'source']];
    if (input.actionType !== 'delete') checks.push(['Destination folder', input.destPath, 'destination']);
    for (const [what, folder, role] of checks) {
      const result = await window.fileshuttleAPI.dialogs.checkFolder(folder, role, workerId);
      if (result.status === 'invalid' || result.status === 'not_folder') return `${what}: ${result.message}`;
    }
    return null;
  };

  const buildInput = async (): Promise<CreateJobInput | null> => {
    const intervalText = intervalMinutes.trim();
    const mappings: JobMappingInput[] = [];
    for (let i = 0; i < drafts.length; i += 1) {
      const built = draftToInput(drafts[i], workerId);
      if ('error' in built) {
        setOpen((current) => new Set(current).add(drafts[i].key));
        setError(`${label(i)}: ${built.error}`);
        return null;
      }
      mappings.push({ ...built.input, id: drafts[i].id });
    }
    const input: CreateJobInput = {
      workerId: workerId ?? undefined,
      name: name.trim(),
      enabled,
      catchUp: scheduleType !== 'manual' && catchUp,
      scheduleType,
      // Text that isn't a whole number becomes NaN, which validation reports.
      scheduleIntervalMinutes:
        scheduleType === 'interval' ? (/^\d+$/.test(intervalText) ? parseInt(intervalText, 10) : NaN) : null,
      scheduleDailyTimes: scheduleType === 'daily_at' ? dailyTimes.map((t) => t.trim()) : [],
      mappings,
    };
    const problem = validateJobInput(input);
    if (problem) {
      setError(problem);
      return null;
    }
    for (let i = 0; i < mappings.length; i += 1) {
      const folderProblem = await hardFolderProblem(mappings[i]);
      if (folderProblem) {
        setOpen((current) => new Set(current).add(drafts[i].key));
        setError(`${label(i)}: ${folderProblem}`);
        return null;
      }
    }
    setError('');
    return input;
  };

  const save = async () => {
    setSaving(true);
    try {
      const input = await buildInput();
      if (!input) return;
      if (isNew) await window.fileshuttleAPI.jobs.create(input);
      else await window.fileshuttleAPI.jobs.update(jobId!, input);
      navigate('/');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  // Previews one mapping as it stands in the form -- no need to save first.
  const openPreview = async (index: number) => {
    const draft = drafts[index];
    const built = draftToInput(draft, workerId);
    if ('error' in built) {
      setError(`${label(index)}: ${built.error}`);
      return;
    }
    const folderProblem = await hardFolderProblem(built.input);
    if (folderProblem) {
      setError(`${label(index)}: ${folderProblem}`);
      return;
    }
    setPreviewing(draft.key);
    try {
      setPreview({ title: `Preview: ${draft.name.trim() || 'this mapping'}`, step: await window.fileshuttleAPI.mappings.previewInput(built.input) });
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPreviewing(null);
    }
  };

  const severalMachines = workers.length > 1;
  const moving = !isNew && savedWorkerId !== null && workerId !== savedWorkerId;

  return (
    <div>
      <h1 className="page-title">{isNew ? 'New Job' : 'Edit Job'}</h1>

      <label className="field" style={{ marginBottom: 12 }}>
        Job name
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
      </label>

      {severalMachines && (
        <label className="field" style={{ marginBottom: 12 }}>
          Machine (the computer that runs this job, and whose folders its mappings use)
          <select value={workerId ?? ''} onChange={(e) => setWorkerId(e.target.value)}>
            {workers.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
                {w.kind === 'remote' && !w.online ? ' (offline)' : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      {moving && (
        <p className="muted" style={{ marginBottom: 12 }}>
          Saving moves this job and all of its mappings from {machineName(savedWorkerId)} to {machineName(workerId)}.
          Check that the folders below exist on {machineName(workerId)}.
        </p>
      )}

      <div className="switch-row" style={{ marginBottom: 12 }}>
        <input type="checkbox" id="job-enabled" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <label htmlFor="job-enabled">Enabled</label>
      </div>

      <label className="field" style={{ marginBottom: 12 }}>
        Schedule
        <select value={scheduleType} onChange={(e) => setScheduleType(e.target.value as typeof scheduleType)}>
          {SCHEDULE_TYPES.map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
      </label>

      {scheduleType === 'interval' && (
        <label className="field" style={{ marginBottom: 12 }}>
          Interval (minutes)
          <input type="number" value={intervalMinutes} onChange={(e) => setIntervalMinutes(e.target.value)} />
        </label>
      )}

      {scheduleType === 'daily_at' && (
        <div style={{ marginBottom: 12 }}>
          <div className="muted" style={{ marginBottom: 4 }}>Times (HH:MM, 24-hour)</div>
          {dailyTimes.map((time, i) => (
            <div key={i} className="filter-row" style={{ alignItems: 'center' }}>
              <input
                type="text"
                aria-label={`Run time ${i + 1}`}
                value={time}
                onChange={(e) => setDailyTimes(dailyTimes.map((t, j) => (j === i ? e.target.value : t)))}
              />
              <button
                className="text danger"
                title="Remove this time"
                disabled={dailyTimes.length === 1}
                onClick={() => setDailyTimes(dailyTimes.filter((_, j) => j !== i))}
              >
                ✕
              </button>
            </div>
          ))}
          <button
            className="text"
            disabled={dailyTimes.length >= MAX_DAILY_TIMES}
            onClick={() => setDailyTimes([...dailyTimes, ''])}
          >
            Add time
          </button>
        </div>
      )}

      {scheduleType === 'watch' && (
        <p className="muted" style={{ marginBottom: 12 }}>
          Runs the whole job (every mapping, in order) a moment after a new file or folder
          shows up in the source folder of any mapping below. It does not process only the new
          file. The OS notifies FileShuttle directly — there is no polling, so this has
          effectively no ongoing performance cost. Folders the job itself writes into are not
          watched, so its own output can&apos;t trigger it again.
        </p>
      )}

      {scheduleType !== 'manual' && (
        <div style={{ marginBottom: 12 }}>
          <div className="switch-row">
            <input type="checkbox" id="job-catchup" checked={catchUp} onChange={(e) => setCatchUp(e.target.checked)} />
            <label htmlFor="job-catchup">Catch up if FileShuttle wasn&apos;t running</label>
          </div>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            {scheduleType === 'watch'
              ? 'When FileShuttle starts or the PC wakes, run once to pick up files that arrived in the meantime.'
              : 'If the app was closed or the PC was asleep when this was due, run once as soon as FileShuttle starts or the PC wakes.'}{' '}
            Schedules only fire while FileShuttle is running.
          </p>
        </div>
      )}

      <hr className="divider" />

      <div className="page-header">
        <span>Mappings (run in this order)</span>
        <button className="text" onClick={addMapping}>Add mapping</button>
      </div>

      {!drafts.length && <p className="muted">No mappings yet. Add one: a job runs its mappings in order.</p>}

      {drafts.map((draft, i) => {
        const isOpen = open.has(draft.key);
        return (
          <div key={draft.key} className="card" style={{ marginBottom: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                className="text"
                onClick={() => toggle(draft.key)}
                style={{ padding: 0 }}
                aria-expanded={isOpen}
                title={isOpen ? 'Fold' : 'Edit this mapping'}
              >
                {isOpen ? '▲' : '▼'}
              </button>
              <span className="muted" style={{ width: 24 }}>{i + 1}.</span>
              <div className="grow" style={{ minWidth: 0, cursor: 'pointer' }} onClick={() => toggle(draft.key)}>
                <div>
                  {draft.name.trim() || 'New mapping'}
                  {!draft.enabled && <span className="muted"> (off, skipped)</span>}
                </div>
                {!isOpen && <div className="muted" style={{ overflowWrap: 'anywhere' }}>{draftSummary(draft)}</div>}
              </div>
              <button className="text" onClick={() => move(i, -1)} disabled={i === 0} title="Move up">↑</button>
              <button className="text" onClick={() => move(i, 1)} disabled={i === drafts.length - 1} title="Move down">↓</button>
              <button className="text" onClick={() => duplicate(i)} title="Duplicate this mapping">⧉</button>
              <button className="text danger" onClick={() => remove(i)} title="Remove this mapping from the job">✕</button>
            </div>
            {isOpen && (
              <div style={{ marginTop: 12 }}>
                <MappingFields
                  draft={draft}
                  onChange={(next) => update(draft.key, next)}
                  workerId={workerId}
                  remote={selected?.kind === 'remote'}
                />
                <button className="outline" onClick={() => void openPreview(i)} disabled={previewing !== null}>
                  {previewing === draft.key ? 'Checking...' : 'Preview this mapping'}
                </button>
              </div>
            )}
          </div>
        );
      })}

      <p className="muted" style={{ marginTop: 8 }}>
        Each mapping belongs to this job only. Removing one here deletes it when you save; its past runs stay in History.
      </p>

      <hr className="divider" />

      {error && <p className="error-text">{error}</p>}

      <div style={{ display: 'flex', gap: 8 }}>
        <button className="primary" onClick={() => void save()} disabled={saving}>
          {saving ? 'Saving...' : 'Save'}
        </button>
        <button className="outline" onClick={() => navigate('/')}>Cancel</button>
      </div>

      {preview && <PreviewDialog title={preview.title} steps={[preview.step]} onClose={() => setPreview(null)} />}
    </div>
  );
}
