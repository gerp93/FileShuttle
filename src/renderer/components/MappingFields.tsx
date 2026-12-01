import { ActionType, ConflictPolicy, CreateMappingInput, FilterRule, MappingRecord } from '../../shared/types';
import { normalizeFilterGroups } from '../../shared/filterGroups';
import { cleanFolderInput, validateMappingPaths } from '../../shared/pathSafety';
import { validateFilters } from '../../shared/validation';
import FilterGroupsEditor from './FilterGroupsEditor';
import FolderField from './FolderField';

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
    return {
      error:
        draft.actionType !== 'delete'
          ? 'Name, source folder, and destination folder are all required.'
          : 'Name and source folder are required.',
    };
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

interface Props {
  draft: MappingDraft;
  onChange: (draft: MappingDraft) => void;
  /** The machine whose folders these are (the job's). */
  workerId: string | null;
  remote: boolean;
}

/** Every setting of one mapping: the fields the old mapping editor had, without the save buttons. */
export default function MappingFields({ draft, onChange, workerId, remote }: Props) {
  const set = <K extends keyof MappingDraft>(field: K, value: MappingDraft[K]) => onChange({ ...draft, [field]: value });
  const id = (name: string) => `${draft.key}-${name}`;
  const { actionType, conflictPolicy } = draft;

  return (
    <div>
      <label className="field" style={{ marginBottom: 12 }}>
        Mapping name
        <input type="text" value={draft.name} onChange={(e) => set('name', e.target.value)} />
      </label>

      <FolderField
        workerId={workerId}
        remote={remote}
        label="Source folder"
        value={draft.sourcePath}
        role="source"
        browseTitle="Choose source folder"
        onChange={(value) => set('sourcePath', value)}
      />

      <label className="field" style={{ marginBottom: 12 }}>
        Action
        <select value={actionType} onChange={(e) => set('actionType', e.target.value as ActionType)}>
          {ACTION_TYPES.map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
      </label>

      {actionType === 'delete' && (
        <p className="error-text">
          Matching files are moved to the Recycle Bin — not to a destination folder.
          On Windows, History → Undo can restore them while they are still in the Recycle
          Bin; once the bin is emptied they are gone.
        </p>
      )}

      {actionType === 'unzip' && (
        <p className="muted">
          Matching .zip files are extracted into a same-named subfolder of the destination
          folder, then the original zip is moved to the Recycle Bin. Add an extension filter
          for &quot;zip&quot; below so only zip files are picked up.
        </p>
      )}

      {actionType === 'zip' && (
        <p className="muted">
          Each file or folder directly inside the source folder is compressed into its own
          .zip file in the destination folder. Originals are left in place, and each folder&apos;s
          full contents are always included.
        </p>
      )}

      {actionType !== 'delete' && (
        <FolderField
          workerId={workerId}
          remote={remote}
          label="Destination folder"
          value={draft.destPath}
          role="destination"
          browseTitle="Choose destination folder"
          onChange={(value) => set('destPath', value)}
        />
      )}

      {actionType !== 'zip' && (
        <div className="switch-row" style={{ marginBottom: 8 }}>
          <input type="checkbox" id={id('recursive')} checked={draft.recursive} onChange={(e) => set('recursive', e.target.checked)} />
          <label htmlFor={id('recursive')}>Include subfolders (recursive)</label>
        </div>
      )}

      {actionType !== 'delete' && (
        <label className="field" style={{ marginBottom: 12 }}>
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

      <div className="switch-row" style={{ marginBottom: 12 }}>
        <input type="checkbox" id={id('enabled')} checked={draft.enabled} onChange={(e) => set('enabled', e.target.checked)} />
        <label htmlFor={id('enabled')}>Enabled (switched off, the job skips this mapping)</label>
      </div>

      <div className="page-header">
        <span>Filters (leave empty to move every file)</span>
      </div>

      <FilterGroupsEditor filters={draft.filters} onChange={(filters) => set('filters', filters)} />

      {actionType !== 'copy' && actionType !== 'zip' && (
        <div style={{ marginTop: 8, marginBottom: 12 }}>
          <div className="switch-row" style={{ marginBottom: 8 }}>
            <input
              type="checkbox"
              id={id('keep-newest')}
              checked={draft.keepNewestEnabled}
              onChange={(e) => set('keepNewestEnabled', e.target.checked)}
            />
            <label htmlFor={id('keep-newest')}>Keep the newest matching files in this folder</label>
          </div>
          {draft.keepNewestEnabled && (
            <label className="field" style={{ maxWidth: 220 }}>
              How many to keep
              <input
                type="number"
                min={1}
                value={draft.keepNewestCount}
                onChange={(e) => set('keepNewestCount', e.target.value)}
              />
            </label>
          )}
          {draft.keepNewestEnabled && (
            <div className="switch-row" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                id={id('keep-newest-per-extension')}
                checked={draft.keepNewestPerExtension}
                onChange={(e) => set('keepNewestPerExtension', e.target.checked)}
              />
              <label htmlFor={id('keep-newest-per-extension')}>Count each file extension separately</label>
            </div>
          )}
          <p className="muted" style={{ margin: '8px 0 0' }}>
            After filters match, files are ranked by last modified time. The newest N stay;
            the rest are {actionType === 'delete' ? 'deleted' : actionType === 'unzip' ? 'unzipped' : 'moved'}.
            Pair this with a copy/move mapping in the same job to prune a backup folder.
          </p>
        </div>
      )}

      {(actionType === 'delete' || conflictPolicy === 'overwrite') && (
        <p className="muted">
          This mapping {actionType === 'delete' ? 'deletes files' : 'can replace existing files'}. Use Preview to
          check exactly which files it would touch before you rely on it.
          {actionType !== 'delete' && ' Replaced files are sent to the Recycle Bin first (you can change this in Settings).'}
        </p>
      )}
    </div>
  );
}
