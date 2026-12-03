import { useCallback, useEffect, useState } from 'react';
import type { PairCodeInfo, WorkerInfo } from '../../shared/types';
import { errorMessage } from '../utils/errors';
import { isWebMode } from '../utils/platform';
import Icon from './Icon';
import MachineSettings from './MachineSettings';
import { OverflowMenu } from './ui';

const REFRESH_MS = 10_000;

function platformName(platform: string | null): string | null {
  if (!platform) return null;
  return { win32: 'Windows', linux: 'Linux', darwin: 'macOS' }[platform] ?? platform;
}

function presence(worker: WorkerInfo): { text: string; online: boolean } {
  if (worker.kind === 'local') return { text: 'This computer', online: true };
  if (worker.online) return { text: 'Online', online: true };
  if (!worker.lastSeenAt) return { text: 'Offline · never connected', online: false };
  return { text: `Offline · last seen ${new Date(worker.lastSeenAt).toLocaleString()}`, online: false };
}

function countdown(expiresAt: string, now: number): string {
  const left = Math.max(0, Math.round((new Date(expiresAt).getTime() - now) / 1000));
  if (left === 0) return 'expired';
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`;
}

/** Settings > Machines: the computers that run jobs, and a way to pair another one. */
export default function MachinesSection() {
  const web = isWebMode();
  const api = window.fileshuttleAPI.workers;
  const [machines, setMachines] = useState<WorkerInfo[] | null>(null);
  const [pairing, setPairing] = useState<PairCodeInfo | null>(null);
  const [now, setNow] = useState(Date.now());
  const [problem, setProblem] = useState('');
  const [confirmRemove, setConfirmRemove] = useState<WorkerInfo | null>(null);
  const [copied, setCopied] = useState(false);

  const reload = useCallback(
    () => api.list().then(setMachines, (err) => setProblem(errorMessage(err))),
    [api]
  );
  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pairing]);

  const makeCode = async () => {
    setProblem('');
    setCopied(false);
    try {
      setPairing(await api.createPairCode());
      setNow(Date.now());
    } catch (err) {
      setProblem(errorMessage(err));
    }
  };

  const remove = async (worker: WorkerInfo) => {
    setConfirmRemove(null);
    setProblem('');
    try {
      await api.remove(worker.id);
      await reload();
    } catch (err) {
      setProblem(errorMessage(err));
    }
  };

  // The page's own address is the hub's address when it is open in a browser; on the PC it is not known here.
  const hubUrl = web ? window.location.origin : 'https://<hub address>';
  const command = pairing ? `fileshuttle-server worker pair --hub ${hubUrl} --code ${pairing.code}` : '';
  const expired = pairing ? new Date(pairing.expiresAt).getTime() <= now : false;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      setProblem('Could not copy; select the command and copy it by hand.');
    }
  };

  return (
    <>
      <div className="section-head">
        <h2 style={{ flex: 1, margin: 0 }}>Machines</h2>
        <button className="outline" onClick={() => void makeCode()}>
          <Icon name="plus" size={16} />
          Pair a machine
        </button>
      </div>
      <p className="hint" style={{ margin: '0 0 14px' }}>
        Computers that move files for you. Each one only touches the folders it allows. Pair another computer to run jobs
        there; this one keeps its own jobs.
      </p>

      {pairing && (
        <div className="pair-box">
          <div className="pair-code-row">
            <div>
              <div className="muted">Pairing code · works once</div>
              <div className="pair-code">{pairing.code}</div>
            </div>
            <span className={`badge subtle${expired ? ' expired' : ''}`}>{countdown(pairing.expiresAt, now)}</span>
          </div>
          <p className="hint" style={{ margin: '10px 0 6px' }}>On the other computer, run:</p>
          <p className="mono-box">{command}</p>
          {!web && (
            <p className="hint" style={{ margin: '0 0 10px' }}>
              Replace <code>&lt;hub address&gt;</code> with the https address this computer is reachable at.
            </p>
          )}
          <div className="button-row">
            <button className="primary" disabled={expired} onClick={() => void copy()}>
              <Icon name="copy" size={16} />
              {copied ? 'Copied' : 'Copy command'}
            </button>
            <button className="outline" onClick={() => void makeCode()}>New code</button>
            <button className="text" onClick={() => setPairing(null)}>Done</button>
          </div>
        </div>
      )}

      {problem && <p className="error-text">{problem}</p>}

      <div className="machine-list">
        {machines?.map((m) => {
          const p = presence(m);
          const meta = [platformName(m.platform), m.appVersion ? `v${m.appVersion}` : null].filter(Boolean).join(' · ');
          return (
            <article key={m.id} className="machine-card">
              <header className="machine-head">
                <span className={`presence-dot${p.online ? ' on' : ''}`} aria-hidden="true" />
                <div className="machine-title">
                  <strong>{m.name}</strong>
                  <div className="muted">
                    {p.text}
                    {meta ? ` · ${meta}` : ''}
                    {m.queuedRunCount > 0 ? ` · ${m.queuedRunCount} run${m.queuedRunCount === 1 ? '' : 's'} waiting` : ''}
                  </div>
                </div>
                {m.kind === 'remote' && (
                  <OverflowMenu
                    label={`More actions for ${m.name}`}
                    items={[{ label: 'Remove machine', icon: 'trash', danger: true, onSelect: () => setConfirmRemove(m) }]}
                  />
                )}
              </header>
              {m.versionNotice && (
                <div className="notice warn" style={{ margin: '12px 0 0' }}>
                  <Icon name="alert" size={16} />
                  <p>{m.versionNotice}</p>
                </div>
              )}
              {m.kind === 'remote' && <MachineSettings machine={m} onChanged={reload} />}
            </article>
          );
        })}
      </div>

      {confirmRemove && (
        <div className="dialog-overlay">
          <div className="dialog" role="dialog" aria-modal="true">
            <h3>Remove {confirmRemove.name}?</h3>
            <p>
              It can no longer connect, and its token is deleted. Its run history stays. To use it again, pair it again.
            </p>
            <div className="dialog-actions">
              <button className="outline" onClick={() => setConfirmRemove(null)}>Cancel</button>
              <button className="primary danger-fill" onClick={() => void remove(confirmRemove)}>Remove machine</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
