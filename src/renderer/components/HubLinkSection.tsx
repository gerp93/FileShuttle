import { useCallback, useEffect, useState } from 'react';
import type { HubLinkState } from '../../shared/types';
import { errorMessage } from '../utils/errors';
import Icon from './Icon';
import { Switch } from './ui';

const REFRESH_MS = 5000;

/** Settings > Connect to a hub (desktop only): make this computer a worker for a hub running somewhere else. */
export default function HubLinkSection() {
  const api = window.fileshuttleAPI.hubLink;
  const [state, setState] = useState<HubLinkState | null>(null);
  const [hubUrl, setHubUrl] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [folders, setFolders] = useState('');
  const [foldersDirty, setFoldersDirty] = useState(false);
  const [switchOff, setSwitchOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const adopt = useCallback((next: HubLinkState, keepFolders = false) => {
    setState(next);
    if (!keepFolders) {
      setFolders(next.allowedFolders.join('\n'));
      setFoldersDirty(false);
    }
  }, []);

  useEffect(() => {
    void api.getState().then((next) => adopt(next), (err) => setProblem(errorMessage(err)));
    const timer = setInterval(() => {
      void api.getState().then((next) => adopt(next, true), () => undefined);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [api, adopt]);

  const run = async <T,>(action: () => Promise<T>, done: (result: T) => string): Promise<T | undefined> => {
    setBusy(true);
    setProblem('');
    setMessage('');
    try {
      const result = await action();
      setMessage(done(result));
      return result;
    } catch (err) {
      setProblem(errorMessage(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const folderList = () => folders.split(/\r?\n/).map((f) => f.trim()).filter(Boolean);

  if (!state) {
    return (
      <>
        <h2>Connect to a hub</h2>
        {problem ? <p className="error-text">{problem}</p> : <p className="muted">Loading…</p>}
      </>
    );
  }

  const savedFolders = state.allowedFolders.length;

  return (
    <>
      {!state.paired ? (
        <>
          <h2>Connect to a hub</h2>
          <p className="hint" style={{ margin: '0 0 14px' }}>
            Let a FileShuttle hub on another computer (for example a house server) manage this computer&apos;s jobs. The hub
            keeps the jobs, schedules and history; this computer runs them against its own folders, and only the folders
            you allow. While connected, this app&apos;s own jobs are paused (nothing is deleted).
          </p>
          <ol className="steps-hint">
            <li>
              On the hub, open Settings → Machines → <strong>Pair a machine</strong> (or run{' '}
              <code>fileshuttle-server pair-code</code>).
            </li>
            <li>Enter the hub&apos;s https address (with its port, as Tailscale Serve shows it) and the code below.</li>
          </ol>
          <div className="form-grid" style={{ marginTop: 12 }}>
            <label className="field" style={{ gridColumn: '1 / -1' }}>
              Hub address
              <input
                value={hubUrl}
                placeholder="https://holocron.example.ts.net:8765"
                spellCheck={false}
                inputMode="url"
                onChange={(e) => setHubUrl(e.target.value)}
              />
            </label>
            <label className="field">
              Pairing code
              <input value={code} autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX" onChange={(e) => setCode(e.target.value)} />
            </label>
            <label className="field">
              Name on the hub (optional)
              <input value={name} placeholder="This computer's name" onChange={(e) => setName(e.target.value)} />
            </label>
          </div>
          <div className="button-row" style={{ marginTop: 14 }}>
            <button
              className="primary"
              disabled={busy || !hubUrl.trim() || !code.trim()}
              onClick={() =>
                void run(
                  () => api.connect({ hubUrl, code, name: name.trim() || undefined }),
                  () => 'Connected. Now allow the folders your jobs use, then send this computer\'s jobs to the hub if you want them there.'
                ).then((next) => {
                  if (next) {
                    adopt(next);
                    setCode('');
                  }
                })
              }
            >
              {busy ? 'Connecting…' : 'Connect'}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="section-head">
            <h2 style={{ flex: 1, margin: 0 }}>Connected to a hub</h2>
            <button className="outline" onClick={() => void api.openHub()}>Open the hub</button>
          </div>
          <div className="hub-status">
            <span className={`presence-dot${state.online ? ' on' : ''}`} aria-hidden="true" />
            <div style={{ minWidth: 0 }}>
              <div className="setting-label" style={{ overflowWrap: 'anywhere' }}>{state.hubUrl}</div>
              <div className="hint">
                As <strong>{state.name}</strong> · {state.online ? 'online' : 'offline — keeps running its schedule and reports when the hub is back'}
                {state.queuedReports > 0 ? ` · ${state.queuedReports} run report${state.queuedReports === 1 ? '' : 's'} waiting to be delivered` : ''}
              </div>
            </div>
          </div>
          <p className="hint" style={{ margin: '10px 0 0' }}>
            This computer runs the hub&apos;s jobs. The jobs under Jobs in this window are this app&apos;s own and are paused.
          </p>
          {state.problem && (
            <div className="notice warn" style={{ marginTop: 12 }}>
              <Icon name="alert" size={16} />
              <p>{state.problem}</p>
            </div>
          )}

          <div className="setting-group">
            <label className="field">
              Folders the hub may use here <span className="muted" style={{ fontWeight: 400 }}>({savedFolders} saved)</span>
              <textarea
                rows={5}
                value={folders}
                spellCheck={false}
                placeholder={'C:\\Users\\you\\Downloads\nOne folder per line'}
                onChange={(e) => {
                  setFolders(e.target.value);
                  setFoldersDirty(true);
                }}
              />
            </label>
            <p className="hint" style={{ margin: '6px 0 10px' }}>
              Each folder includes everything inside it. The hub can&apos;t change this list; a job that uses any other folder
              is refused here, and an empty list refuses everything.
            </p>
            <div className="button-row">
              <button
                className="primary"
                disabled={busy || !foldersDirty}
                onClick={() =>
                  void run(() => api.setAllowedFolders(folderList()), () => 'Allowed folders saved.').then(
                    (next) => next && adopt(next)
                  )
                }
              >
                Save folders
              </button>
              <button
                className="outline"
                disabled={busy}
                title="Adds the folders this app's own jobs use, for you to review before saving"
                onClick={() =>
                  void api.suggestFolders().then(
                    (found) => {
                      setFolders([...new Set([...folderList(), ...found])].join('\n'));
                      setFoldersDirty(true);
                      setMessage(
                        `${found.length} folder${found.length === 1 ? '' : 's'} from this app's own jobs added to the list. Review it, then Save.`
                      );
                    },
                    (err) => setProblem(errorMessage(err))
                  )
                }
              >
                Add the folders my jobs use
              </button>
            </div>
          </div>

          <div className="setting-group">
            <div className="setting-label">Bring this computer&apos;s jobs to the hub</div>
            <p className="hint" style={{ margin: '2px 0 12px' }}>
              Copies this app&apos;s jobs and their steps to the hub, on this computer&apos;s account there (they never run on
              the hub itself). Nothing here is changed. The hub refuses it if this computer already has jobs there. Run
              history stays in this app.
            </p>
            <Switch
              checked={switchOff}
              onChange={setSwitchOff}
              label="Leave the jobs switched off on the hub"
              hint="So you can look them over there first."
            />
            <button
              className="outline"
              style={{ marginTop: 12 }}
              disabled={busy}
              onClick={() =>
                void run(
                  () => api.sendDefinitions(switchOff),
                  (r) => `Sent ${r.jobs} job${r.jobs === 1 ? '' : 's'} (${r.mappings} step${r.mappings === 1 ? '' : 's'}) to the hub.`
                )
              }
            >
              Send my jobs to the hub
            </button>
          </div>

          <div className="setting-group setting-row" style={{ borderTop: '1px solid var(--color-border)' }}>
            <div>
              <div className="setting-label">Disconnect</div>
              <div className="hint">Stop working for the hub and run this app&apos;s own jobs again.</div>
            </div>
            <button className="outline danger" disabled={busy} onClick={() => setConfirmDisconnect(true)}>Disconnect</button>
          </div>
        </>
      )}

      {message && <p className="hint" role="status">{message}</p>}
      {problem && <p className="error-text">{problem}</p>}

      {confirmDisconnect && (
        <div className="dialog-overlay">
          <div className="dialog" role="dialog" aria-modal="true">
            <h3>Disconnect from the hub?</h3>
            <p>
              This computer stops working for the hub and goes back to running its own jobs in this app. The hub keeps this
              computer&apos;s jobs and history (remove it there under Machines when you are done with it).
              {state.queuedReports > 0
                ? ` ${state.queuedReports} finished run report${state.queuedReports === 1 ? '' : 's'} that have not reached the hub yet will be lost.`
                : ''}
            </p>
            <p>
              If you sent this computer&apos;s jobs to the hub, they are now in both places: switch off or delete one set.
            </p>
            <div className="dialog-actions">
              <button className="outline" onClick={() => setConfirmDisconnect(false)}>Cancel</button>
              <button
                className="primary danger-fill"
                onClick={() => {
                  setConfirmDisconnect(false);
                  void run(() => api.disconnect(), () => 'Disconnected. This app runs its own jobs again.').then(
                    (next) => next && adopt(next)
                  );
                }}
              >
                Disconnect
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
