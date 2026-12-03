import { useState } from 'react';
import type { WorkerInfo } from '../../shared/types';
import { rank, type FolderRule, type SettingsChange } from '../../shared/workerSettings';
import { errorMessage } from '../utils/errors';
import { approvalsSupported, PasskeyManager, PendingApprovals } from './Approvals';
import Icon from './Icon';
import { Drawer } from './ui';

/** What a folder allows, by rank (0 read only, 1 read-write, 2 read-write with deletes). */
const ACCESS = ['Read only', 'Read & write', 'Read, write & delete'] as const;

function changeTo(path: string, level: number): SettingsChange {
  return { kind: 'setFolder', path, mode: level === 0 ? 'read' : 'read-write', deletes: level === 2 };
}

/**
 * One machine's own settings, as the machine last reported them: its allowed folders and what each allows, and its
 * pause switch. The machine owns these and enforces them; this page only shows the last copy (with when it was
 * reported) and asks for changes. A machine applies a tightening at once. A widening (a new folder, write or delete
 * access, lifting a pause set on the machine) is asked for the same way, but the machine only writes it down and waits
 * for a passkey from one of the owner's devices (see Approvals.tsx); whatever the machine answers is shown as it is.
 */
export default function MachineSettings({ machine, onChanged }: { machine: WorkerInfo; onChanged: () => Promise<unknown> | void }) {
  const api = window.fileshuttleAPI.workers;
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ text: string; ok: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [newLevel, setNewLevel] = useState(0);
  const [confirmRemove, setConfirmRemove] = useState<FolderRule | null>(null);
  const [passkeys, setPasskeys] = useState(false);
  const s = machine.settings;
  const canApprove = approvalsSupported(machine);

  if (!s) {
    const old = machine.protocolVersion !== null && machine.protocolVersion < 3;
    return (
      <p className="hint machine-block">
        {old
          ? 'This machine runs an older FileShuttle that keeps no settings the hub can change. Update it to see and tighten its folders here.'
          : 'This machine has not reported its settings yet. They appear once it connects.'}
      </p>
    );
  }

  const ask = async (change: SettingsChange) => {
    setBusy(true);
    setAnswer(null);
    try {
      const outcome = await api.changeSettings(machine.id, change);
      setAnswer({ text: outcome.message, ok: outcome.outcome !== 'refused' });
      await onChanged();
      return outcome.outcome !== 'refused';
    } catch (err) {
      setAnswer({ text: errorMessage(err), ok: false });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const locked = busy || !machine.online;
  const offlineHint = machine.online ? undefined : 'The machine has to be online to change its settings.';
  const reported = machine.settingsReportedAt ? new Date(machine.settingsReportedAt).toLocaleString() : 'at an unknown time';
  const pause = s.pause;

  return (
    <>
      <div className="machine-block machine-run-state">
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="setting-label">{pause.paused ? 'Paused — runs nothing' : 'Running jobs'}</div>
          <div className="hint">
            {pause.paused
              ? `Paused ${pause.by === 'hub' ? 'from here' : 'on the machine itself'}${pause.since ? ` since ${new Date(pause.since).toLocaleString()}` : ''}.`
              : 'Pausing stops every job on this machine until you resume it.'}
          </div>
        </div>
        {!pause.paused ? (
          <button className="outline" disabled={locked} title={offlineHint} onClick={() => void ask({ kind: 'pause', on: true })}>
            <Icon name="stop" size={14} />
            Pause
          </button>
        ) : pause.by === 'hub' ? (
          <button className="primary" disabled={locked} title={offlineHint} onClick={() => void ask({ kind: 'pause', on: false })}>
            <Icon name="play" size={14} />
            Resume
          </button>
        ) : canApprove ? (
          <button className="outline" disabled={locked} title={offlineHint} onClick={() => void ask({ kind: 'pause', on: false })}>
            Ask to resume
          </button>
        ) : (
          <span className="hint">Only the machine can lift its own pause.</span>
        )}
      </div>

      <PendingApprovals machine={machine} onChanged={onChanged} />

      <div className="machine-block">
        <div className="section-head" style={{ marginBottom: 4 }}>
          <span className="setting-label" style={{ flex: 1 }}>
            Allowed folders <span className="muted">({s.allowedFolders.length})</span>
          </span>
        </div>
        <p className="hint" style={{ margin: '0 0 8px' }}>
          The machine refuses every other folder. Reported {reported}.
          {canApprove ? ' Taking access away applies at once; giving more waits for your passkey.' : ''}
        </p>

        {s.allowedFolders.length === 0 ? (
          <p className="hint">None yet: it refuses every folder.</p>
        ) : (
          <ul className="folder-rules">
            {s.allowedFolders.map((f) => {
              const level = rank(f);
              return (
                <li key={f.path}>
                  <span className="folder-rule-path" title={f.path}>{f.path}</span>
                  <select
                    aria-label={`Access to ${f.path}`}
                    value={level}
                    disabled={locked}
                    title={offlineHint}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      if (next !== level) void ask(changeTo(f.path, next));
                    }}
                  >
                    {ACCESS.map((text, i) => (
                      <option key={text} value={i} disabled={i > level && !canApprove}>
                        {text}
                        {i > level ? (canApprove ? ' (needs approval)' : ' (set on the machine)') : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="icon-button danger"
                    disabled={locked}
                    aria-label={`Stop allowing ${f.path}`}
                    title={offlineHint ?? 'Stop allowing this folder'}
                    onClick={() => setConfirmRemove(f)}
                  >
                    <Icon name="close" size={16} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {canApprove ? (
          adding ? (
            <div className="folder-add">
              <label className="field grow">
                Folder on {machine.name}
                <input
                  value={newPath}
                  autoFocus
                  spellCheck={false}
                  onChange={(e) => setNewPath(e.target.value)}
                  placeholder="A full path, e.g. D:\Inbox"
                />
              </label>
              <label className="field">
                Access
                <select value={newLevel} onChange={(e) => setNewLevel(Number(e.target.value))}>
                  {ACCESS.map((text, i) => (
                    <option key={text} value={i}>{text}</option>
                  ))}
                </select>
              </label>
              <div className="button-row">
                <button
                  className="primary"
                  disabled={locked || !newPath.trim()}
                  title={offlineHint}
                  onClick={() =>
                    void ask(changeTo(newPath.trim(), newLevel)).then((ok) => {
                      if (ok) {
                        setNewPath('');
                        setAdding(false);
                      }
                    })
                  }
                >
                  Ask to allow
                </button>
                <button className="outline" onClick={() => setAdding(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <button type="button" className="text" style={{ marginTop: 6 }} disabled={!machine.online} title={offlineHint} onClick={() => setAdding(true)}>
              <Icon name="plus" size={14} />
              Allow another folder
            </button>
          )
        ) : (
          <p className="hint">This machine is too old to be given more access from here; do it on the machine itself.</p>
        )}

        {answer && <p className={answer.ok ? 'hint' : 'error-text'} role="status">{answer.text}</p>}
      </div>

      {canApprove && (
        <div className="machine-foot">
          <button type="button" className="text" onClick={() => setPasskeys(true)}>
            Passkeys &amp; recent changes
            <span className="muted" style={{ fontWeight: 400 }}>({(s.approvers ?? []).length})</span>
            <Icon name="right" size={14} />
          </button>
        </div>
      )}

      {passkeys && (
        <Drawer title="Passkeys & recent changes" subtitle={machine.name} onClose={() => setPasskeys(false)}>
          <PasskeyManager machine={machine} onChanged={onChanged} />
        </Drawer>
      )}

      {confirmRemove && (
        <div className="dialog-overlay">
          <div className="dialog" role="dialog" aria-modal="true">
            <h3>Stop allowing this folder?</h3>
            <p className="mono-box">{confirmRemove.path}</p>
            <p>
              {machine.name} will refuse any job that uses it, straight away. Giving it back later needs your passkey.
            </p>
            <div className="dialog-actions">
              <button className="outline" onClick={() => setConfirmRemove(null)}>Cancel</button>
              <button
                className="primary danger-fill"
                onClick={() => {
                  const path = confirmRemove.path;
                  setConfirmRemove(null);
                  void ask({ kind: 'removeFolder', path });
                }}
              >
                Stop allowing
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
