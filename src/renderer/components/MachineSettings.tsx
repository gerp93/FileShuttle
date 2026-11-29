import { useState } from 'react';
import type { WorkerInfo } from '../../shared/types';
import { describeRule, rank, type SettingsChange } from '../../shared/workerSettings';
import { errorMessage } from '../utils/errors';

/**
 * One machine's own settings, as the machine last reported them: its allowed folders and what each allows, and its
 * pause switch. The machine owns these and enforces them; this page only shows the last copy (with when it was
 * reported) and asks for changes. A machine applies a tightening at once and refuses a widening, so only tightening
 * buttons are offered here, and whatever the machine answers is shown as it is.
 */
export default function MachineSettings({ machine, onChanged }: { machine: WorkerInfo; onChanged: () => Promise<unknown> | void }) {
  const api = window.fileshuttleAPI.workers;
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ text: string; ok: boolean } | null>(null);
  const s = machine.settings;

  if (!s) {
    const old = machine.protocolVersion !== null && machine.protocolVersion < 3;
    return (
      <p className="muted" style={{ margin: '0 0 12px 16px' }}>
        {old
          ? 'This machine runs an older File Shuttle that keeps no settings the hub can change. Update it to see and tighten its folders here.'
          : 'This machine has not reported its settings yet. They appear once it connects.'}
      </p>
    );
  }

  const ask = async (change: SettingsChange) => {
    setBusy(true);
    setAnswer(null);
    try {
      const outcome = await api.changeSettings(machine.id, change);
      setAnswer({ text: outcome.message, ok: outcome.outcome === 'applied' || outcome.outcome === 'unchanged' });
      await onChanged();
    } catch (err) {
      setAnswer({ text: errorMessage(err), ok: false });
    } finally {
      setBusy(false);
    }
  };

  const offlineHint = machine.online ? undefined : 'The machine has to be online to change its settings.';
  const reported = machine.settingsReportedAt ? new Date(machine.settingsReportedAt).toLocaleString() : 'at an unknown time';

  return (
    <div className="muted" style={{ margin: '0 0 12px 16px' }}>
      <div>
        Settings on {machine.name} (version {s.version}, reported {reported}). The machine keeps and enforces them; this is its last report.
      </div>
      <div style={{ margin: '4px 0' }}>
        {s.pause.paused ? (
          <>
            <strong>Paused</strong> {s.pause.by === 'hub' ? 'by the hub' : 'on the machine itself'}
            {s.pause.since ? ` since ${new Date(s.pause.since).toLocaleString()}` : ''}: it runs nothing.{' '}
            {s.pause.by === 'hub' ? (
              <button className="outline" disabled={busy || !machine.online} title={offlineHint} onClick={() => void ask({ kind: 'pause', on: false })}>
                Resume
              </button>
            ) : (
              <span>Only the machine can lift its own pause.</span>
            )}
          </>
        ) : (
          <>
            Running.{' '}
            <button className="outline" disabled={busy || !machine.online} title={offlineHint} onClick={() => void ask({ kind: 'pause', on: true })}>
              Pause This Machine
            </button>
          </>
        )}
      </div>
      {s.allowedFolders.length === 0 ? (
        <div>No allowed folders: it refuses every folder.</div>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: '4px 0' }}>
          {s.allowedFolders.map((f) => (
            <li key={f.path} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '2px 0' }}>
              <code style={{ wordBreak: 'break-all' }}>{f.path}</code>
              <span>({describeRule(f)})</span>
              {rank(f) === 2 && (
                <button className="outline" disabled={busy || !machine.online} title={offlineHint} onClick={() => void ask({ kind: 'setFolder', path: f.path, mode: 'read-write', deletes: false })}>
                  Turn Deletes Off
                </button>
              )}
              {rank(f) >= 1 && (
                <button className="outline" disabled={busy || !machine.online} title={offlineHint} onClick={() => void ask({ kind: 'setFolder', path: f.path, mode: 'read', deletes: false })}>
                  Make Read-Only
                </button>
              )}
              <button className="outline" disabled={busy || !machine.online} title={offlineHint} onClick={() => void ask({ kind: 'removeFolder', path: f.path })}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div>Giving a machine more access is done on the machine itself.</div>
      {answer && <div className={answer.ok ? undefined : 'error-text'}>{answer.text}</div>}
    </div>
  );
}
