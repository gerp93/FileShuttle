import { useEffect, useState } from 'react';
import { DEFAULT_REMOTE_PORT, MIN_REMOTE_PASSWORD_LENGTH, RemoteState } from '../../shared/types';
import { errorMessage } from '../utils/errors';
import { Switch } from './ui';

/** Settings > Remote access (desktop only): lets FileShuttle be opened from a phone over Tailscale. */
export default function RemoteAccessSection() {
  const [state, setState] = useState<RemoteState | null>(null);
  const [port, setPort] = useState(String(DEFAULT_REMOTE_PORT));
  const [logins, setLogins] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');

  const adopt = (next: RemoteState) => {
    setState(next);
    setPort(String(next.settings.port));
    setLogins(next.settings.allowedLogins.join('\n'));
  };

  useEffect(() => {
    void window.fileshuttleAPI.remote.getSettings().then(adopt, (err) => setProblem(errorMessage(err)));
  }, []);

  const run = async (action: () => Promise<RemoteState>, done: string) => {
    setProblem('');
    setMessage('');
    try {
      adopt(await action());
      setMessage(done);
    } catch (err) {
      setProblem(errorMessage(err));
    }
  };

  if (!state) {
    return (
      <>
        <h2>Phone access</h2>
        {problem ? <p className="error-text">{problem}</p> : <p className="muted">Loading…</p>}
      </>
    );
  }

  const { settings, status } = state;
  const api = window.fileshuttleAPI.remote;
  const serveCommand = `tailscale serve --bg --https=${settings.port} http://127.0.0.1:${settings.port}`;

  return (
    <>
      <h2>Phone access</h2>
      <p className="hint" style={{ margin: '0 0 14px' }}>
        Open FileShuttle from your phone&apos;s browser over your private Tailscale network. FileShuttle only listens on
        this PC (127.0.0.1), so nothing else on your network can reach it directly.
      </p>

      <Switch
        checked={settings.enabled}
        disabled={!settings.hasPassword && !settings.enabled}
        onChange={(on) => void run(() => api.setSettings({ enabled: on }), on ? 'Phone access is on.' : 'Phone access is off.')}
        label="Allow access from my phone"
        hint={
          !settings.hasPassword
            ? 'Set a password below first.'
            : status.listening && status.address
              ? `Listening on ${status.address} (this PC only).`
              : 'Off.'
        }
      />
      {status.error && <p className="error-text">{status.error}</p>}

      <div className="setting-group">
        <div className="setting-label">Publish it to your tailnet</div>
        <p className="hint" style={{ margin: '2px 0 8px' }}>
          Run this once in a terminal on this PC, then open the address it prints on your phone. Never use Tailscale Funnel:
          that would put the app on the public internet.
        </p>
        <p className="mono-box" style={{ marginBottom: 0 }}>{serveCommand}</p>
      </div>

      <div className="setting-group">
        <div className="form-grid">
          <div className="field-row">
            <label className="field grow">
              {settings.hasPassword ? 'New password' : 'Password'}
              <input
                type="password"
                autoComplete="new-password"
                placeholder={`At least ${MIN_REMOTE_PASSWORD_LENGTH} characters`}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <button
              className="outline"
              disabled={password.length < MIN_REMOTE_PASSWORD_LENGTH}
              onClick={() =>
                void run(async () => {
                  const next = await api.setPassword(password);
                  setPassword('');
                  return next;
                }, settings.hasPassword ? 'Password changed. Everyone was signed out.' : 'Password saved.')
              }
            >
              {settings.hasPassword ? 'Change' : 'Set'}
            </button>
          </div>
          <div className="field-row">
            <label className="field grow">
              Port
              <input type="number" min={1024} max={65535} value={port} onChange={(e) => setPort(e.target.value)} />
            </label>
            <button
              className="outline"
              disabled={port === String(settings.port)}
              onClick={() => void run(() => api.setSettings({ port: Number(port) }), 'Port saved.')}
            >
              Save
            </button>
          </div>
        </div>
      </div>

      <div className="setting-group">
        <label className="field">
          Allowed Tailscale logins (optional)
          <textarea
            rows={3}
            value={logins}
            spellCheck={false}
            placeholder="someone@gmail.com — one per line"
            onChange={(e) => setLogins(e.target.value)}
          />
        </label>
        <p className="hint" style={{ margin: '6px 0 10px' }}>
          When this list isn&apos;t empty, only these Tailscale users get in (checked before the password). It relies on the
          Tailscale-User-Login header <code>tailscale serve</code> adds.
        </p>
        <button
          className="outline"
          disabled={logins === settings.allowedLogins.join('\n')}
          onClick={() =>
            void run(
              () => api.setSettings({ allowedLogins: logins.split(/[,\n]+/).map((l) => l.trim()).filter(Boolean) }),
              'Allowed logins saved.'
            )
          }
        >
          Save logins
        </button>
      </div>

      {message && <p className="hint" role="status">{message}</p>}
      {problem && <p className="error-text">{problem}</p>}
    </>
  );
}
