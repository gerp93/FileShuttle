import { ActionType, ConflictPolicy, CreateMappingInput, FilterRule, MappingRecord } from '../../shared/types';
import { normalizeFilterGroups } from '../../shared/filterGroups';
import { cleanFolderInput, validateMappingPaths } from '../../shared/pathSafety';
import { validateFilters } from '../../shared/validation';
import FilterGroupsEditor from './FilterGroupsEditor';
import FolderField from './FolderField';
import Icon from './Icon';
import { Switch } from './ui';

export const ACTION_TYPES = [
  ['move', 'Move to destination folder'],
  ['copy', 'Copy to destination folder'],
  ['delete', 'Delete (move to Recycle Bin)'],
  ['zip', 'Zip into destination folder'],
  ['unzip', 'Unzip .zip files into destination folder'],
] as const;

const CONFLICT_POLICIES = [
  ['skip', 'Skip existing files'],
  ['overwrite', 'Overwrite existing files'],
  ['auto_rename', 'Auto-rename (keep both)'],
] as const;

/** One mapping of a job as it is being edited (text fields stay text until saved). */
export interface MappingDraft {
  /** Stable React key for the editor row. */
  key: string;
  /** The saved mapping this draft edits; absent for a new one. */
  id?: number;
  name: string;
  sourcePath: string;
  destPath: string;
  actionType: ActionType;
  recursive: boolean;
  enabled: boolean;
  conflictPolicy: ConflictPolicy;
  filters: FilterRule[];
  keepNewestEnabled: boolean;
  keepNewestCount: string;
  keepNewestPerExtension: boolean;
}

let nextKey = 0;
const newKey = (): string => `draft-${++nextKey}`;

export function emptyDraft(): MappingDraft {
  return {
    key: newKey(),
    name: '',
    sourcePath: '',
    destPath: '',
    actionType: 'move',
    recursive: false,
    enabled: true,
    conflictPolicy: 'skip',
    filters: [],
    keepNewestEnabled: false,
    keepNewestCount: '3',
    keepNewestPerExtension: false,
  };
}

export function draftFromRecord(record: MappingRecord): MappingDraft {
  return {
    key: newKey(),
    id: record.id,
    name: record.name,
    sourcePath: record.sourcePath,
    destPath: record.destPath,
    actionType: record.actionType,
    recursive: record.recursive,
    enabled: record.enabled,
    conflictPolicy: record.conflictPolicy,
    filters: record.filters,
    keepNewestEnabled: record.keepNewest != null,
    keepNewestCount: String(record.keepNewest ?? 3),
    keepNewestPerExtension: record.keepNewestPerExtension,
  };
}

/** A new, unsaved copy of a draft (same settings and filters), named "Copy of ...". */
export function duplicateDraft(draft: MappingDraft): MappingDraft {
  return {
    ...draft,
    key: newKey(),
    id: undefined,
    name: draft.name.trim() ? `Copy of ${draft.name.trim()}` : '',
    filters: draft.filters.map((f) => ({ ...f })),
  };
}

/** The saved form of a draft, or the first problem with it as a sentence. */
export function draftToInput(draft: MappingDraft, workerId: string | null): { input: CreateMappingInput } | { error: string } {
  const name = draft.name.trim();
  const sourcePath = cleanFolderInput(draft.sourcePath);
  const destPath = draft.actionType === 'delete' ? '' : cleanFolderInput(draft.destPath);
  if (!name || !sourcePath || (draft.actionType !== 'delete' && !destPath)) {
    const missing = [!name && 'a name', !sourcePath && 'a source folder', draft.actionType !== 'delete' && !destPath && 'a destination folder'].filter(
      Boolean
    ) as string[];
    return { error: `Needs ${missing.length > 1 ? `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}` : missing[0]}.` };
  }
  const filterProblem = validateFilters(draft.filters);
  if (filterProblem) return { error: filterProblem };
  const pathProblem = validateMappingPaths({ actionType: draft.actionType, sourcePath, destPath, recursive: draft.recursive });
  if (pathProblem) return { error: pathProblem };

  let keepNewest: number | null = null;
  if (draft.actionType !== 'copy' && draft.actionType !== 'zip' && draft.keepNewestEnabled) {
    const count = draft.keepNewestCount.trim();
    if (!/^\d+$/.test(count) || parseInt(count, 10) < 1) return { error: 'Keep newest must be a whole number of at least 1.' };
    keepNewest = parseInt(count, 10);
  }
  return {
    input: {
      workerId: workerId ?? undefined,
      name,
      sourcePath,
      destPath,
      recursive: draft.recursive,
      conflictPolicy: draft.conflictPolicy,
      enabled: draft.enabled,
      filters: normalizeFilterGroups(draft.filters),
      actionType: draft.actionType,
      keepNewest,
      keepNewestPerExtension: keepNewest != null && draft.keepNewestPerExtension,
    },
  };
}

/** A short line about what a mapping does, for a folded row. */
export function draftSummary(draft: MappingDraft): string {
  const action = ACTION_TYPES.find(([k]) => k === draft.actionType)?.[1] ?? draft.actionType;
  const from = cleanFolderInput(draft.sourcePath) || '(no source yet)';
  if (draft.actionType === 'delete') return `${action} · ${from}`;
  return `${action.split(' ')[0]} · ${from} → ${cleanFolderInput(draft.destPath) || '(no destination yet)'}`;
}

const ACTION_HINTS: Record<ActionType, string> = {
  move: 'Into another folder',
  copy: 'Originals stay put',
  delete: 'To the Recycle Bin',
  zip: 'One .zip per item',
  unzip: 'Extract .zip files',
};

const ACTION_NAMES: Record<ActionType, string> = { move: 'Move', copy: 'Copy', delete: 'Delete', zip: 'Zip', unzip: 'Unzip' };

interface Props {
  draft: MappingDraft;
  onChange: (draft: MappingDraft) => void;
  /** The machine whose folders these are (the job's). */
  workerId: string | null;
  remote: boolean;
}

/** Every setting of one step, grouped into what it does, where, which files, and options. */
export default function MappingFields({ draft, onChange, workerId, remote }: Props) {
  const set = <K extends keyof MappingDraft>(field: K, value: MappingDraft[K]) => onChange({ ...draft, [field]: value });
  const { actionType, conflictPolicy } = draft;
  const canKeepNewest = actionType !== 'copy' && actionType !== 'zip';

  return (
    <div>
      <section className="form-section">
        <h3>What it does</h3>
        <div className="stack">
          <label className="field">
            Step name
            <input
              type="text"
              value={draft.name}
              placeholder="e.g. PDFs to Documents"
              onChange={(e) => set('name', e.target.value)}
            />
          </label>
          <div className="choice-grid" role="radiogroup" aria-label="Action">
            {ACTION_TYPES.map(([k]) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={actionType === k}
                className={`choice${actionType === k ? ' selected' : ''}`}
                onClick={() => set('actionType', k as ActionType)}
              >
                <strong>{ACTION_NAMES[k]}</strong>
                <span>{ACTION_HINTS[k]}</span>
              </button>
            ))}
          </div>

          {actionType === 'delete' && (
            <div className="notice warn">
              <Icon name="alert" size={16} />
              <p>
                Matching files go to the Recycle Bin, not to another folder. On Windows, History → Undo can restore
                them while they are still in the bin; once it is emptied they are gone.
              </p>
            </div>
          )}
          {actionType === 'unzip' && (
            <p className="hint" style={{ margin: 0 }}>
              Each matching .zip is extracted into a same-named subfolder of the destination, then the original zip
              goes to the Recycle Bin. Add an extension filter for &quot;zip&quot; below so only zip files are picked up.
            </p>
          )}
          {actionType === 'zip' && (
            <p className="hint" style={{ margin: 0 }}>
              Each file or folder directly inside the source is compressed into its own .zip in the destination.
              Originals are left in place, and each folder&apos;s full contents are always included.
            </p>
          )}
        </div>
      </section>

      <section className="form-section">
        <h3>Folders</h3>
        <FolderField
          workerId={workerId}
          remote={remote}
          label={actionType === 'delete' ? 'Delete files in' : 'From'}
          value={draft.sourcePath}
          role="source"
          browseTitle="Choose source folder"
          onChange={(value) => set('sourcePath', value)}
        />
        {actionType !== 'delete' && (
          <FolderField
            workerId={workerId}
            remote={remote}
            label="To"
            value={draft.destPath}
            role="destination"
            browseTitle="Choose destination folder"
            onChange={(value) => set('destPath', value)}
          />
        )}
        {actionType !== 'zip' && (
          <Switch
            checked={draft.recursive}
            onChange={(v) => set('recursive', v)}
            label="Include subfolders"
            hint="Also look inside folders within the source."
          />
        )}
      </section>

      <section className="form-section">
        <h3>Which files</h3>
        <p className="hint">Leave empty to include every file.</p>
        <FilterGroupsEditor filters={draft.filters} onChange={(filters) => set('filters', filters)} />
      </section>

      <section className="form-section">
        <h3>Options</h3>
        <div className="stack">
          {actionType !== 'delete' && (
            <label className="field">
              {actionType === 'zip'
                ? 'If a zip file already exists at the destination'
                : actionType === 'unzip'
                  ? 'If a folder already exists at the destination'
                  : 'If a file already exists at the destination'}
              <select value={conflictPolicy} onChange={(e) => set('conflictPolicy', e.target.value as ConflictPolicy)}>
                {CONFLICT_POLICIES.map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </label>
          )}

          {canKeepNewest && (
            <div>
              <Switch
                checked={draft.keepNewestEnabled}
                onChange={(v) => set('keepNewestEnabled', v)}
                label="Keep the newest files where they are"
                hint={
                  <>
                    Files that match are ranked by last modified time; the newest stay and the rest are{' '}
                    {actionType === 'delete' ? 'deleted' : actionType === 'unzip' ? 'unzipped' : 'moved'}. Handy for
                    pruning a backup folder.
                  </>
                }
              />
              {draft.keepNewestEnabled && (
                <div className="nested-option">
                  <label className="field" style={{ maxWidth: 200 }}>
                    How many to keep
                    <input
                      type="number"
                      min={1}
                      value={draft.keepNewestCount}
                      onChange={(e) => set('keepNewestCount', e.target.value)}
                    />
                  </label>
                  <Switch
                    checked={draft.keepNewestPerExtension}
                    onChange={(v) => set('keepNewestPerExtension', v)}
                    label="Count each file extension separately"
                    hint="e.g. keep the 3 newest .zip and the 3 newest .bak"
                  />
                </div>
              )}
            </div>
          )}

          <Switch
            checked={draft.enabled}
            onChange={(v) => set('enabled', v)}
            label="Step is on"
            hint="When off, the job skips this step."
          />
        </div>

        {(actionType === 'delete' || conflictPolicy === 'overwrite') && (
          <p className="hint" style={{ marginTop: 14 }}>
            This step {actionType === 'delete' ? 'deletes files' : 'can replace existing files'}. Use Preview to check
            exactly which files it would touch before you rely on it.
            {actionType !== 'delete' && ' Replaced files go to the Recycle Bin first (you can change this in Settings).'}
          </p>
        )}
      </section>
    </div>
  );
}
