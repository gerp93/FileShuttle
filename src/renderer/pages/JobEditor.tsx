import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { MAX_DAILY_TIMES, validateJobInput } from '../../shared/schedule';
import { cleanFolderInput } from '../../shared/pathSafety';
import { CreateJobInput, CreateMappingInput, JobMappingInput, ScheduleType, StepPreview, WorkerInfo } from '../../shared/types';
import Icon from '../components/Icon';
import MappingFields, {
  draftFromRecord,
  draftToInput,
  duplicateDraft,
  emptyDraft,
  type MappingDraft,
} from '../components/MappingFields';
import PathText from '../components/PathText';
import PreviewDialog from '../components/PreviewDialog';
import { Drawer, OverflowMenu, Segmented, Switch } from '../components/ui';
import { ACTION_VERBS } from '../utils/format';
import { errorMessage } from '../utils/errors';

const SCHEDULE_TYPES: ReadonlyArray<readonly [ScheduleType, string]> = [
  ['manual', 'Manually'],
  ['interval', 'On a timer'],
  ['daily_at', 'Daily'],
  ['watch', 'When files arrive'],
];

/** Everything the form edits, minus the React keys, to tell whether anything changed. */
function snapshot(state: unknown, drafts: MappingDraft[]): string {
  return JSON.stringify([state, drafts.map(({ key: _key, ...rest }) => rest)]);
}

/** A fresh form for each job (and for a new one), so moving between them never carries one job's edits into another. */
export default function JobEditorPage() {
  const { id } = useParams();
  return <JobEditor key={id ?? 'new'} />;
}

function JobEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const isNew = !id;
  const jobId = id ? parseInt(id, 10) : null;

  const [loaded, setLoaded] = useState(isNew);
  const [name, setName] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [catchUp, setCatchUp] = useState(false);
  const [scheduleType, setScheduleType] = useState<ScheduleType>('manual');
  const [intervalMinutes, setIntervalMinutes] = useState('30');
  const [dailyTimes, setDailyTimes] = useState<string[]>(['09:00']);
  const [drafts, setDrafts] = useState<MappingDraft[]>([]);
  // The one step open in the side panel (or full-screen sheet on a phone), by draft key.
  const [editing, setEditing] = useState<string | null>(null);
  const [workers, setWorkers] = useState<WorkerInfo[]>([]);
  const [workerId, setWorkerId] = useState<string | null>(null);
  const [savedWorkerId, setSavedWorkerId] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; key?: string } | null>(null);
  const [preview, setPreview] = useState<{ title: string; step: StepPreview } | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [baseline, setBaseline] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null);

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
        setLoaded(true);
      });
    }
  }, [jobId]);

  const formState = { name, enabled, catchUp, scheduleType, intervalMinutes, dailyTimes, workerId };
  const current = snapshot(formState, drafts);
  // Taken once the form holds what was loaded, so later edits can be told apart.
  useEffect(() => {
    if (loaded && baseline === null) setBaseline(current);
  }, [loaded, baseline, current]);
  const dirty = baseline !== null && baseline !== current;

  const selected = workers.find((w) => w.id === workerId) ?? null;
  const machineName = (wid: string | null) => workers.find((w) => w.id === wid)?.name ?? '';
  const editingIndex = drafts.findIndex((d) => d.key === editing);
  const editingDraft = editingIndex >= 0 ? drafts[editingIndex] : null;

  const update = (key: string, draft: MappingDraft) => {
    setDrafts((list) => list.map((d) => (d.key === key ? draft : d)));
    if (error?.key === key) setError(null);
  };
  const addStep = () => {
    const draft = emptyDraft();
    setDrafts((list) => [...list, draft]);
    setEditing(draft.key);
  };
  const duplicate = (index: number) => {
    const copy = duplicateDraft(drafts[index]);
    setDrafts((list) => [...list.slice(0, index + 1), copy, ...list.slice(index + 1)]);
    setEditing(copy.key);
  };
  const remove = (index: number) => {
    if (drafts[index]?.key === editing) setEditing(null);
    setDrafts((list) => list.filter((_, i) => i !== index));
    setConfirmRemove(null);
  };
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= drafts.length) return;
    const next = [...drafts];
    [next[index], next[target]] = [next[target], next[index]];
    setDrafts(next);
  };
  const setStepEnabled = (index: number, on: boolean) => update(drafts[index].key, { ...drafts[index], enabled: on });

  const label = (index: number) => {
    const n = drafts[index].name.trim();
    return `Step ${index + 1}${n ? ` (${n})` : ''}`;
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

  const stepError = (index: number, text: string) => {
    setError({ text: `${label(index)}: ${text}`, key: drafts[index].key });
    setEditing(drafts[index].key);
  };

  const buildInput = async (): Promise<CreateJobInput | null> => {
    const intervalText = intervalMinutes.trim();
    const mappings: JobMappingInput[] = [];
    for (let i = 0; i < drafts.length; i += 1) {
      const built = draftToInput(drafts[i], workerId);
      if ('error' in built) {
        stepError(i, built.error);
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
      setError({ text: problem });
      return null;
    }
    for (let i = 0; i < mappings.length; i += 1) {
      const folderProblem = await hardFolderProblem(mappings[i]);
      if (folderProblem) {
        stepError(i, folderProblem);
        return null;
      }
    }
    setError(null);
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
      setError({ text: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const leave = () => (dirty ? setConfirmLeave(true) : navigate('/'));

  // Previews one step as it stands in the form -- no need to save first.
  const openPreview = async (index: number) => {
    const draft = drafts[index];
    const built = draftToInput(draft, workerId);
    if ('error' in built) {
      stepError(index, built.error);
      return;
    }
    const folderProblem = await hardFolderProblem(built.input);
    if (folderProblem) {
      stepError(index, folderProblem);
      return;
    }
    setPreviewing(draft.key);
    try {
      setPreview({ title: `Preview: ${draft.name.trim() || 'this step'}`, step: await window.fileshuttleAPI.mappings.previewInput(built.input) });
      setError(null);
    } catch (err) {
      setError({ text: errorMessage(err), key: draft.key });
    } finally {
      setPreviewing(null);
    }
  };

  const severalMachines = workers.length > 1;
  const moving = !isNew && savedWorkerId !== null && workerId !== savedWorkerId;
  const title = isNew ? 'New job' : name.trim() || 'Edit job';
  const drawerError = error && error.key && error.key === editing ? error.text : null;
  const pageError = error && !(error.key && error.key === editing) ? error.text : null;
  const removeTarget = confirmRemove !== null ? drafts[confirmRemove] : null;

  return (
    <div className="page editor">
      <button type="button" className="text back-link" onClick={leave}>
        <Icon name="back" size={16} />
        Jobs
      </button>
      <h1 className="page-title">{title}</h1>

      <section className="panel editor-section" aria-labelledby="basics-title">
        <h2 id="basics-title" className="section-title">Basics</h2>
        <div className="stack">
          <label className="field">
            Job name
            <input
              type="text"
              value={name}
              placeholder="e.g. Tidy Downloads"
              autoFocus={isNew}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          {severalMachines && (
            <label className="field">
              Runs on
              <select value={workerId ?? ''} onChange={(e) => setWorkerId(e.target.value)}>
                {workers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                    {w.kind === 'remote' && !w.online ? ' (offline)' : ''}
                  </option>
                ))}
              </select>
              <span className="field-hint" style={{ fontWeight: 400 }}>The computer that runs this job, and whose folders its steps use.</span>
            </label>
          )}
          {moving && (
            <div className="notice">
              <Icon name="machine" size={16} />
              <p>
                Saving moves this job from {machineName(savedWorkerId)} to {machineName(workerId)}. Check that the folders
                below exist on {machineName(workerId)}.
              </p>
            </div>
          )}
          <Switch
            checked={enabled}
            onChange={setEnabled}
            label="Job is on"
            hint={enabled ? 'It runs on its schedule.' : 'It only runs when you press Run now.'}
          />
        </div>
      </section>

      <section className="panel editor-section" aria-labelledby="schedule-title">
        <h2 id="schedule-title" className="section-title">When it runs</h2>
        <div className="stack">
          <Segmented label="Schedule" value={scheduleType} options={SCHEDULE_TYPES} onChange={setScheduleType} />

          {scheduleType === 'manual' && (
            <p className="hint" style={{ margin: 0 }}>Only when you press Run now.</p>
          )}

          {scheduleType === 'interval' && (
            <label className="field" style={{ maxWidth: 220 }}>
              Every
              <span className="field-row" style={{ alignItems: 'center', fontWeight: 400 }}>
                <input
                  type="number"
                  min={1}
                  inputMode="numeric"
                  value={intervalMinutes}
                  style={{ width: 110 }}
                  onChange={(e) => setIntervalMinutes(e.target.value)}
                />
                <span style={{ color: 'var(--color-text)' }}>minutes</span>
              </span>
            </label>
          )}

          {scheduleType === 'daily_at' && (
            <div>
              <div className="field-hint" style={{ margin: '0 0 6px', fontWeight: 600, fontSize: 13 }}>At</div>
              <div className="time-chips">
                {dailyTimes.map((time, i) => (
                  <span key={i} className="time-chip">
                    <input
                      type="time"
                      aria-label={`Run time ${i + 1}`}
                      value={time}
                      onChange={(e) => setDailyTimes(dailyTimes.map((t, j) => (j === i ? e.target.value : t)))}
                    />
                    <button
                      type="button"
                      className="icon-button"
                      title="Remove this time"
                      aria-label={`Remove ${time || 'this time'}`}
                      disabled={dailyTimes.length === 1}
                      onClick={() => setDailyTimes(dailyTimes.filter((_, j) => j !== i))}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </span>
                ))}
                <button
                  type="button"
                  className="text"
                  disabled={dailyTimes.length >= MAX_DAILY_TIMES}
                  onClick={() => setDailyTimes([...dailyTimes, '12:00'])}
                >
                  <Icon name="plus" size={14} />
                  Add time
                </button>
              </div>
            </div>
          )}

          {scheduleType === 'watch' && (
            <p className="hint" style={{ margin: 0 }}>
              Runs the whole job a moment after a new file or folder shows up in any step&apos;s source folder. It uses
              the operating system&apos;s notifications, so there is no polling and no ongoing cost. Folders the job
              writes into aren&apos;t watched, so its own output can&apos;t set it off again.
            </p>
          )}

          {scheduleType !== 'manual' && (
            <Switch
              checked={catchUp}
              onChange={setCatchUp}
              label="Catch up on missed runs"
              hint={
                scheduleType === 'watch'
                  ? 'When FileShuttle starts or the PC wakes, run once to pick up files that arrived in the meantime.'
                  : 'If FileShuttle was closed or the PC was asleep when this was due, run once when it starts or wakes.'
              }
            />
          )}
        </div>
      </section>

      <section className="panel editor-section" aria-labelledby="steps-title">
        <div className="section-head">
          <h2 id="steps-title" className="section-title">Steps</h2>
          {drafts.length > 1 && <span className="muted">Run top to bottom</span>}
        </div>

        {loaded && !drafts.length && (
          <p className="hint" style={{ margin: '0 0 4px' }}>
            A step takes files from one folder and moves, copies, zips, unzips or deletes them. Add as many as you need;
            they run in order.
          </p>
        )}

        <ol className="step-list">
          {drafts.map((draft, i) => {
            const source = cleanFolderInput(draft.sourcePath);
            const dest = cleanFolderInput(draft.destPath);
            return (
              <li
                key={draft.key}
                className={`step-row${draft.enabled ? '' : ' is-off'}${error?.key === draft.key ? ' has-error' : ''}`}
              >
                {drafts.length > 1 && (
                  <div className="step-order">
                    <button type="button" className="icon-button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${label(i)} up`} title="Move up">
                      <Icon name="up" size={16} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      onClick={() => move(i, 1)}
                      disabled={i === drafts.length - 1}
                      aria-label={`Move ${label(i)} down`}
                      title="Move down"
                    >
                      <Icon name="down" size={16} />
                    </button>
                  </div>
                )}
                <button type="button" className="step-open" onClick={() => setEditing(draft.key)} title="Edit this step">
                  <span className="step-badge">{i + 1}</span>
                  <span className="step-name">
                    <span>{draft.name.trim() || 'Untitled step'}</span>
                    {!draft.enabled && <span className="badge subtle">Off</span>}
                  </span>
                  <span className="route">
                    <span className={`action-pill ${draft.actionType}`}>{ACTION_VERBS[draft.actionType]}</span>
                    <PathText path={source} empty="No folder yet" />
                    {draft.actionType !== 'delete' && (
                      <>
                        <Icon name="arrow" size={13} />
                        <PathText path={dest} empty="No destination yet" />
                      </>
                    )}
                  </span>
                </button>
                <OverflowMenu
                  label={`Actions for ${label(i)}`}
                  items={[
                    { label: 'Edit', icon: 'edit', onSelect: () => setEditing(draft.key) },
                    { label: 'Preview', icon: 'eye', onSelect: () => void openPreview(i) },
                    { label: 'Duplicate', icon: 'copy', onSelect: () => duplicate(i) },
                    {
                      label: draft.enabled ? 'Turn off' : 'Turn on',
                      icon: 'stop',
                      onSelect: () => setStepEnabled(i, !draft.enabled),
                    },
                    { label: 'Remove', icon: 'trash', danger: true, onSelect: () => setConfirmRemove(i) },
                  ]}
                />
              </li>
            );
          })}
        </ol>

        <button type="button" className="outline add-step" onClick={addStep}>
          <Icon name="plus" size={16} />
          {drafts.length ? 'Add step' : 'Add the first step'}
        </button>
      </section>

      <div className="editor-pad" />
      <div className="save-bar">
        <div className="save-bar-inner">
          {pageError ? (
            <p className="error-text" role="alert">{pageError}</p>
          ) : (
            <span className="spacer muted">{dirty ? 'Unsaved changes' : ''}</span>
          )}
          <button className="outline" onClick={leave}>Cancel</button>
          <button className="primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : isNew ? 'Create job' : 'Save'}
          </button>
        </div>
      </div>

      {editingDraft && (
        <Drawer
          title={editingDraft.name.trim() || `Step ${editingIndex + 1}`}
          subtitle={`Step ${editingIndex + 1} of ${drafts.length}`}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button
                type="button"
                className="outline"
                onClick={() => void openPreview(editingIndex)}
                disabled={previewing !== null}
                title="See which files this step would touch, without changing anything"
              >
                <Icon name="eye" size={16} />
                {previewing === editingDraft.key ? 'Checking…' : 'Preview'}
              </button>
              <span className="spacer" />
              <button type="button" className="primary" onClick={() => setEditing(null)}>Done</button>
            </>
          }
        >
          {drawerError && (
            <div className="notice error" role="alert">
              <Icon name="alert" size={16} />
              <p>{drawerError}</p>
            </div>
          )}
          <MappingFields
            draft={editingDraft}
            onChange={(next) => update(editingDraft.key, next)}
            workerId={workerId}
            remote={selected?.kind === 'remote'}
          />
          <button type="button" className="text danger" style={{ marginTop: 8 }} onClick={() => setConfirmRemove(editingIndex)}>
            <Icon name="trash" size={16} />
            Remove this step
          </button>
        </Drawer>
      )}

      {preview && <PreviewDialog title={preview.title} steps={[preview.step]} onClose={() => setPreview(null)} />}

      {removeTarget && confirmRemove !== null && (
        <div className="dialog-overlay">
          <div className="dialog" role="dialog" aria-modal="true">
            <h3>Remove {label(confirmRemove)}?</h3>
            <p>It is deleted when you save the job. Its past runs stay in History.</p>
            <div className="dialog-actions">
              <button className="outline" onClick={() => setConfirmRemove(null)}>Cancel</button>
              <button className="primary danger-fill" onClick={() => remove(confirmRemove)}>Remove step</button>
            </div>
          </div>
        </div>
      )}

      {confirmLeave && (
        <div className="dialog-overlay">
          <div className="dialog" role="dialog" aria-modal="true">
            <h3>Discard your changes?</h3>
            <p>You have changes to this job that haven&apos;t been saved.</p>
            <div className="dialog-actions">
              <button className="outline" onClick={() => setConfirmLeave(false)}>Keep editing</button>
              <button className="primary danger-fill" onClick={() => navigate('/')}>Discard</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
