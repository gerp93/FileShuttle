import { useCallback, useEffect, useState } from 'react';
import type { PendingApproval } from '../../shared/approvals';
import type { WorkerInfo } from '../../shared/types';
import { errorMessage } from '../utils/errors';
import { createPasskey, inDesktopWindow, onRightAddress, passkeyErrorMessage, passkeysAvailable, signRequest } from '../utils/passkeys';

/**
 * Approving a widening for one machine: the requests that wait (each worded by the machine itself), the passkeys that
 * may approve them, adding a passkey on this device, and the machine's own recent log. The passkey prompt is the
 * browser's (Windows Hello on the PC, Face ID or a code on the iPhone); the machine checks the signature itself and
 * applies only the change it wrote down, so nothing on this page can approve anything by itself.
 */
export default function Approvals({ machine, onChanged }: { machine: WorkerInfo; onChanged: () => Promise<unknown> | void }) {
  const api = window.fileshuttleAPI.workers;
  const settings = machine.settings;
  const approvers = settings?.approvers ?? [];
  const supported = machine.protocolVersion !== null && machine.protocolVersion >= 4;
  const [pending, setPending] = useState<PendingApproval[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [label, setLabel] = useState('');
  const [log, setLog] = useState<string[] | null>(null);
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

  if (!supported) return null;

  const run = async (work: () => Promise<{ text: string; ok: boolean } | void>) => {
    setBusy(true);
    setNote(null);
    try {
      const result = await work();
      if (result) setNote(result);
    } catch (err) {
      setNote({ text: passkeyErrorMessage(err) || errorMessage(err), ok: false });
    } finally {
      await load();
      await onChanged();
      setBusy(false);
    }
  };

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

  const secondsLeft = (p: PendingApproval) => Math.max(0, Math.round((new Date(p.expiresAt).getTime() - now) / 1000));
  const onMachineHow =
    machine.platform === 'win32'
      ? 'choose "Approvals" in the File Shuttle tray menu on that computer'
      : 'run "fileshuttle-server worker confirm <code>" on that computer';

  return (
    <div className="muted" style={{ margin: '8px 0' }}>
      <div>
        <strong>Approvals</strong>: giving a machine more access needs a passkey from one of your own devices (Windows Hello on the PC, Face ID or a code on the
        iPhone). The machine checks it itself.
      </div>

      {pending.map((p) => (
        <div key={p.id} style={{ border: '1px solid var(--border, #8884)', borderRadius: 6, padding: 8, margin: '6px 0' }}>
          <div>
            Waiting: <strong>{p.describe}</strong>
          </div>
          <div>
            Code <code>{p.code}</code>, {secondsLeft(p) > 0 ? `${Math.floor(secondsLeft(p) / 60)}:${String(secondsLeft(p) % 60).padStart(2, '0')} left` : 'expired'}.
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '4px 0' }}>
            {p.credentials.length > 0 ? (
              <button disabled={busy || secondsLeft(p) === 0} onClick={() => void approve(p)}>
                Approve With Passkey
              </button>
            ) : (
              <span>No passkey is registered for this machine yet.</span>
            )}
            <button className="outline" disabled={busy} onClick={() => void deny(p)}>
              Deny
            </button>
            {inDesktopWindow() && (
              <button className="outline" onClick={() => window.open(window.location.href)} title="Opens this page in your normal browser, where Windows Hello works for sure">
                Open In Browser
              </button>
            )}
          </div>
          <div>Or approve on the machine itself: {onMachineHow} and give the code above.</div>
        </div>
      ))}

      <div style={{ margin: '6px 0' }}>
        Passkeys that may approve:{' '}
        {approvers.length === 0 ? (
          <span>none yet. Add one below, then confirm it on the machine itself.</span>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, margin: '4px 0' }}>
            {approvers.map((a) => (
              <li key={a.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <strong>{a.label}</strong> <span>added {new Date(a.addedAt).toLocaleDateString()}</span>
                {approvers.length > 1 ? (
                  <button className="outline" disabled={busy || !machine.online} onClick={() => void forget(a.id)}>
                    Forget
                  </button>
                ) : (
                  <span>(the last one is forgotten on the machine itself)</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name this device, e.g. Office PC" maxLength={60} style={{ minWidth: 220 }} />
        <button className="outline" disabled={busy || !machine.online} onClick={() => void addPasskey()}>
          Add A Passkey On This Device
        </button>
        <button className="outline" disabled={busy || !machine.online} onClick={() => void showLog()}>
          Show Recent Changes
        </button>
      </div>
      {log && (
        <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 220, overflow: 'auto', margin: '6px 0' }}>
          {log.length === 0 ? 'Nothing yet.' : log.join('\n')}
        </pre>
      )}
      {note && <div className={note.ok ? undefined : 'error-text'}>{note.text}</div>}
    </div>
  );
}
