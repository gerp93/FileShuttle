import { useCallback, useEffect, useState } from 'react';
import type { PendingApproval } from '../../shared/approvals';
import type { WorkerInfo } from '../../shared/types';
import { errorMessage } from '../utils/errors';
import { createPasskey, inDesktopWindow, onRightAddress, passkeyErrorMessage, passkeysAvailable, signRequest } from '../utils/passkeys';
import Icon from './Icon';

/**
 * Approving a widening for one machine: the requests that wait (each worded by the machine itself), the passkeys that
 * may approve them, adding a passkey on this device, and the machine's own recent log. The passkey prompt is the
 * browser's (Windows Hello on the PC, Face ID or a code on the iPhone); the machine checks the signature itself and
 * applies only the change it wrote down, so nothing on this page can approve anything by itself.
 */

type Note = { text: string; ok: boolean } | null;

export function approvalsSupported(machine: WorkerInfo): boolean {
  return machine.protocolVersion !== null && machine.protocolVersion >= 4;
}

function useBusyRunner(onDone: () => Promise<unknown> | void) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const run = async (work: () => Promise<Note | void>) => {
    setBusy(true);
    setNote(null);
    try {
      const result = await work();
      if (result) setNote(result);
    } catch (err) {
      setNote({ text: passkeyErrorMessage(err) || errorMessage(err), ok: false });
    } finally {
      await onDone();
      setBusy(false);
    }
  };
  return { busy, note, run };
}

/** Requests that wait for a passkey, shown right on the machine's card. Renders nothing when none wait. */
export function PendingApprovals({ machine, onChanged }: { machine: WorkerInfo; onChanged: () => Promise<unknown> | void }) {
  const api = window.fileshuttleAPI.workers;
  const supported = approvalsSupported(machine);
  const [pending, setPending] = useState<PendingApproval[]>([]);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    if (!machine.online || !supported) return;
    try {
      setPending(await api.listApprovals(machine.id));
    } catch {
      // The list is a convenience; an action shows its own error.
    }
  }, [api, machine.id, machine.online, supported]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      setNow(Date.now());
      void load();
    }, 4000);
    return () => clearInterval(timer);
  }, [load]);

  const { busy, note, run } = useBusyRunner(async () => {
    await load();
    await onChanged();
  });

  if (!supported || (pending.length === 0 && !note)) return null;

  const approve = (p: PendingApproval) =>
    run(async () => {
      if (!passkeysAvailable()) return { text: 'This page cannot use passkeys. Open the hub at its https address in Edge, Chrome or Safari.', ok: false };
      if (!onRightAddress(p.origin)) return { text: `Passkeys for this machine work only at ${p.origin}. Open the hub there.`, ok: false };
      const assertion = await signRequest(p);
      const outcome = await api.answerApproval(machine.id, { op: 'submit', id: p.id, assertion });
      return { text: outcome.message, ok: outcome.outcome === 'applied' };
    });

  const deny = (p: PendingApproval) =>
    run(async () => {
      const outcome = await api.answerApproval(machine.id, { op: 'deny', id: p.id });
      return { text: outcome.message, ok: true };
    });

  const secondsLeft = (p: PendingApproval) => Math.max(0, Math.round((new Date(p.expiresAt).getTime() - now) / 1000));
  const onMachineHow =
    machine.platform === 'win32'
      ? 'choose "Approvals" in the FileShuttle tray menu on that computer'
      : 'run "fileshuttle-server worker confirm <code>" on that computer';

  return (
    <div className="machine-block">
      {pending.map((p) => {
        const left = secondsLeft(p);
        return (
          <div key={p.id} className="approval-card">
            <div className="approval-head">
              <Icon name="alert" size={16} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="setting-label">Waiting for approval</div>
                <div>{p.describe}</div>
              </div>
              <span className="badge subtle">{left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'expired'}</span>
            </div>
            <div className="button-row" style={{ marginTop: 10 }}>
              {p.credentials.length > 0 && (
                <button className="primary" disabled={busy || left === 0} onClick={() => void approve(p)}>
                  Approve with passkey
                </button>
              )}
              <button className="outline" disabled={busy} onClick={() => void deny(p)}>Deny</button>
              {inDesktopWindow() && (
                <button className="text" onClick={() => window.open(window.location.href)} title="Opens this page in your normal browser, where Windows Hello works for sure">
                  Open in browser
                </button>
              )}
            </div>
            <p className="hint" style={{ margin: '8px 0 0' }}>
              {p.credentials.length === 0 ? 'No passkey is registered for this machine yet. ' : ''}
              Or approve on the machine itself: {onMachineHow} and give the code <code>{p.code}</code>.
            </p>
          </div>
        );
      })}
      {note && <p className={note.ok ? 'hint' : 'error-text'}>{note.text}</p>}
    </div>
  );
}

/** The passkeys that may approve, adding one on this device, and the machine's recent log. Shown in a side panel. */
export function PasskeyManager({ machine, onChanged }: { machine: WorkerInfo; onChanged: () => Promise<unknown> | void }) {
  const api = window.fileshuttleAPI.workers;
  const approvers = machine.settings?.approvers ?? [];
  const [label, setLabel] = useState('');
  const [log, setLog] = useState<string[] | null>(null);
  const { busy, note, run } = useBusyRunner(onChanged);
  const offline = !machine.online;

  const addPasskey = () =>
    run(async () => {
      const name = label.trim();
      if (!name) return { text: 'Give the passkey a name first, for example "Office PC" or "iPhone".', ok: false };
      if (!passkeysAvailable()) return { text: 'This page cannot make passkeys. Open the hub at its https address in Edge, Chrome or Safari.', ok: false };
      const options = await api.beginPasskey(machine.id, name);
      if (!onRightAddress(options.origin)) return { text: `A passkey for this machine can only be made at ${options.origin}. Open the hub there.`, ok: false };
      const credential = await createPasskey(options);
      const outcome = await api.answerApproval(machine.id, { op: 'registerFinish', id: options.id, credential });
      setLabel('');
      return { text: outcome.message, ok: outcome.outcome !== 'refused' };
    });

  const forget = (id: string) =>
    run(async () => {
      const outcome = await api.changeSettings(machine.id, { kind: 'removeApprover', id });
      return { text: outcome.message, ok: outcome.outcome === 'applied' };
    });

  const showLog = () => run(async () => void setLog(await api.recentChanges(machine.id)));

  return (
    <div>
      <p className="hint" style={{ marginTop: 0 }}>
        Giving {machine.name} more access (a new folder, writing, deleting) needs a passkey from one of your own devices:
        Windows Hello on a PC, Face ID or a code on an iPhone. The machine checks it itself.
      </p>
      {offline && (
        <div className="notice">
          <Icon name="machine" size={16} />
          <p>{machine.name} is offline. It has to be online to add or forget passkeys.</p>
        </div>
      )}

      <section className="form-section">
        <h3>Passkeys that may approve</h3>
        {approvers.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>None yet. Add one below, then confirm it on the machine itself.</p>
        ) : (
          <ul className="plain-list">
            {approvers.map((a) => (
              <li key={a.id}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="setting-label">{a.label}</div>
                  <div className="hint">Added {new Date(a.addedAt).toLocaleDateString()}</div>
                </div>
                {approvers.length > 1 ? (
                  <button className="outline" disabled={busy || offline} onClick={() => void forget(a.id)}>Forget</button>
                ) : (
                  <span className="hint">The last one can only be forgotten on the machine</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="form-section">
        <h3>Add a passkey on this device</h3>
        <div className="field-row">
          <label className="field grow">
            Name this device
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Office PC" maxLength={60} />
          </label>
          <button className="primary" disabled={busy || offline} onClick={() => void addPasskey()}>Add passkey</button>
        </div>
      </section>

      <section className="form-section">
        <h3>Recent changes</h3>
        {log === null ? (
          <button className="outline" disabled={busy || offline} onClick={() => void showLog()}>Show the machine&apos;s log</button>
        ) : log.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>Nothing yet.</p>
        ) : (
          <pre className="mono-box log-box">{log.join('\n')}</pre>
        )}
      </section>

      {note && <p className={note.ok ? 'hint' : 'error-text'}>{note.text}</p>}
    </div>
  );
}
