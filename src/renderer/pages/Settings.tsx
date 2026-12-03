import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  DEFAULT_LOG_RETENTION,
  DEFAULT_UNZIP_LIMITS_SETTING,
  LOG_RETENTION_PRESETS,
  LogRetentionId,
  validateUnzipLimits,
} from '../../shared/types';
import { errorMessage } from '../utils/errors';
import { useTheme } from '../context/ThemeContext';
import { FletThemeId, getThemeList } from '../utils/themes';
import { isWebMode } from '../utils/platform';
import RemoteAccessSection from '../components/RemoteAccessSection';
import MachinesSection from '../components/MachinesSection';
import HubLinkSection from '../components/HubLinkSection';
import Icon from '../components/Icon';
import { Snackbar, Switch } from '../components/ui';

type Tab = 'general' | 'files' | 'history' | 'machines' | 'phone' | 'hub' | 'about';

export default function Settings() {
  // On the phone the PC-only parts (start-up, database file, updates, remote access itself) are hidden.
  const web = isWebMode();
  const [searchParams, setSearchParams] = useSearchParams();
  const { themeId, setThemeId } = useTheme();
  const [dbPath, setDbPath] = useState('');
  const [isDefaultDb, setIsDefaultDb] = useState(true);
  const [startupSupported, setStartupSupported] = useState(false);
  const [startupEnabled, setStartupEnabled] = useState(false);
  const [logRetention, setLogRetention] = useState<LogRetentionId>(DEFAULT_LOG_RETENTION);
  const [overwriteBackup, setOverwriteBackup] = useState(true);
  const [unzipEntries, setUnzipEntries] = useState(String(DEFAULT_UNZIP_LIMITS_SETTING.maxEntries));
  const [unzipGB, setUnzipGB] = useState(String(DEFAULT_UNZIP_LIMITS_SETTING.maxTotalGB));
  const [unzipError, setUnzipError] = useState('');
  const [updateStatus, setUpdateStatus] = useState('');
  const [confirmRelocate, setConfirmRelocate] = useState<{ message: string; action: () => Promise<void> } | null>(null);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [purging, setPurging] = useState(false);
  const [snackbar, setSnackbar] = useState('');
  const [version, setVersion] = useState('');

  useEffect(() => {
    if (!web) {
      void window.fileshuttleAPI.dbLocation.get().then((info) => {
        setDbPath(info.path);
        setIsDefaultDb(info.isDefault);
      });
      void window.fileshuttleAPI.settings.getStartup().then((s) => {
        setStartupSupported(s.supported);
        setStartupEnabled(s.enabled);
      });
    }
    void window.fileshuttleAPI.settings.getOverwriteBackup().then(setOverwriteBackup);
    void window.fileshuttleAPI.settings.getUnzipLimits().then((limits) => {
      setUnzipEntries(String(limits.maxEntries));
      setUnzipGB(String(limits.maxTotalGB));
    });
    void window.fileshuttleAPI.app.getVersion().then(setVersion);
    const getLogRetention = window.fileshuttleAPI.settings.getLogRetention;
    if (typeof getLogRetention === 'function') {
      void getLogRetention().then(setLogRetention);
    }
  }, [web]);

  const saveUnzipLimits = async () => {
    const limits = { maxEntries: Number(unzipEntries), maxTotalGB: Number(unzipGB) };
    const problem = validateUnzipLimits(limits);
    if (problem) {
      setUnzipError(problem);
      return;
    }
    try {
      await window.fileshuttleAPI.settings.setUnzipLimits(limits);
      setUnzipError('');
      setSnackbar('Unzip limits saved.');
    } catch (err) {
      setUnzipError(errorMessage(err));
    }
  };

  const changeLogRetention = async (id: LogRetentionId) => {
    setLogRetention(id);
    const result = await window.fileshuttleAPI.settings.setLogRetention(id);
    if (result.deletedRuns > 0) {
      const noun = result.deletedRuns === 1 ? 'run log' : 'run logs';
      setSnackbar(`Removed ${result.deletedRuns} ${noun} outside the new window.`);
    }
  };

  const purgeAllLogs = async () => {
    setConfirmPurge(false);
    setPurging(true);
    try {
      const result = await window.fileshuttleAPI.history.purgeAll();
      if (result.deletedRuns === 0) {
        setSnackbar('No run logs to purge.');
      } else {
        const noun = result.deletedRuns === 1 ? 'run log' : 'run logs';
        setSnackbar(`Purged ${result.deletedRuns} ${noun}.`);
      }
    } finally {
      setPurging(false);
    }
  };

  const confirmAndRelocate = (message: string, action: () => Promise<void>) => {
    setConfirmRelocate({ message, action });
  };

  const useExistingDb = async () => {
    const chosen = await window.fileshuttleAPI.dbLocation.browseExisting();
    if (!chosen) return;
    confirmAndRelocate(`FileShuttle will restart and use the database at:\n${chosen}`, async () => {
      await window.fileshuttleAPI.dbLocation.set(chosen);
    });
  };

  const moveDb = async () => {
    const chosen = await window.fileshuttleAPI.dbLocation.browseNew();
    if (!chosen) return;
    confirmAndRelocate(`FileShuttle will copy the current database to:\n${chosen}\nand restart.`, async () => {
      await window.fileshuttleAPI.dbLocation.set(chosen);
    });
  };

  const resetDb = () => {
    confirmAndRelocate('FileShuttle will restart and use the default database location.', async () => {
      await window.fileshuttleAPI.dbLocation.resetToDefault();
    });
  };

  const checkUpdate = async () => {
    const result = await window.fileshuttleAPI.updates.check();
    if (result.status === 'unsupported') {
      setUpdateStatus('Up to date (or running from source — update checks only apply to packaged builds).');
    } else if (result.status === 'available') {
      setUpdateStatus(`Update available: ${result.version ?? 'unknown version'}`);
    } else if (result.status === 'not-available') {
      setUpdateStatus('Up to date.');
    } else {
      setUpdateStatus(result.message ?? 'Update check failed.');
    }
  };

  const tabs: Array<[Tab, string]> = [
    ['general', 'General'],
    ['files', 'Files & safety'],
    ['history', 'History'],
    ['machines', 'Machines'],
    ...(web ? [] : ([['phone', 'Phone access'], ['hub', 'Connect to a hub']] as Array<[Tab, string]>)),
    ['about', web ? 'About' : 'Data & updates'],
  ];
  const requested = searchParams.get('tab') as Tab | null;
  const tab: Tab = requested && tabs.some(([k]) => k === requested) ? requested : 'general';
  // On a phone the tabs scroll sideways: bring the open one into view when it changes.
  useEffect(() => {
    document.querySelector('.settings-nav [aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab]);
  const selectTab = (next: Tab) => setSearchParams(next === 'general' ? {} : { tab: next }, { replace: true });

  return (
    <div className="page">
      <h1 className="page-title">Settings</h1>

      <div className="settings-layout">
        <nav className="settings-nav" role="tablist" aria-label="Settings sections">
          {tabs.map(([key, text]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => selectTab(key)}
            >
              {text}
            </button>
          ))}
        </nav>

        <div role="tabpanel">
          {tab === 'general' && (
            <>
              {!web && (
                <section className="panel">
                  <h2>Startup &amp; background</h2>
                  <p className="hint" style={{ margin: '0 0 14px' }}>
                    Closing the window keeps FileShuttle running in the system tray so schedules keep firing. Use the
                    tray icon to reopen the window or quit.
                  </p>
                  <Switch
                    checked={startupEnabled}
                    disabled={!startupSupported}
                    onChange={(on) => {
                      setStartupEnabled(on);
                      void window.fileshuttleAPI.settings.setStartup(on);
                    }}
                    label="Start FileShuttle when Windows starts"
                    hint={startupSupported ? undefined : 'Start-at-login isn\u2019t supported on this platform yet.'}
                  />
                </section>
              )}

              <section className="panel">
                <h2>Appearance</h2>
                <label className="field" style={{ maxWidth: 320 }}>
                  Theme
                  <select value={themeId} onChange={(e) => void setThemeId(e.target.value as FletThemeId)}>
                    {getThemeList().map((t) => (
                      <option key={t.id} value={t.id}>{t.label}</option>
                    ))}
                  </select>
                </label>
              </section>
            </>
          )}

          {tab === 'files' && (
            <>
              <section className="panel">
                <h2>Replacing files</h2>
                <Switch
                  checked={overwriteBackup}
                  onChange={(on) => {
                    setOverwriteBackup(on);
                    void window.fileshuttleAPI.settings.setOverwriteBackup(on);
                  }}
                  label="Send replaced files to the Recycle Bin"
                  hint="When a step overwrites a file, the old one goes to the Recycle Bin first so it can be recovered. Network shares and some removable drives have no Recycle Bin; on those, files can't be replaced while this is on. Turn it off to overwrite without keeping a copy."
                />
              </section>

              <section className="panel">
                <h2>Unzip limits</h2>
                <p className="hint" style={{ margin: '0 0 14px' }}>
                  An archive with more entries than this, or that would expand to more than this much data, is not
                  extracted (it is left where it is and reported). This protects against &quot;zip bombs&quot; that
                  fill the disk.
                </p>
                <div className="remote-form" style={{ marginBottom: 0 }}>
                  <label className="field">
                    Max entries per archive
                    <input type="number" min={1} value={unzipEntries} onChange={(e) => setUnzipEntries(e.target.value)} />
                  </label>
                  <label className="field">
                    Max size per archive (GB)
                    <input type="number" min={0.1} step={0.5} value={unzipGB} onChange={(e) => setUnzipGB(e.target.value)} />
                  </label>
                  <button className="outline" onClick={() => void saveUnzipLimits()}>Save limits</button>
                </div>
                {unzipError && <p className="error-text">{unzipError}</p>}
              </section>
            </>
          )}

          {tab === 'history' && (
            <section className="panel">
              <h2>Run history</h2>
              <label className="field" style={{ maxWidth: 320, marginBottom: 8 }}>
                Keep run logs for
                <select value={logRetention} onChange={(e) => void changeLogRetention(e.target.value as LogRetentionId)}>
                  {LOG_RETENTION_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>{preset.label}</option>
                  ))}
                </select>
              </label>
              <p className="hint" style={{ margin: '0 0 16px' }}>
                Old run logs are removed when FileShuttle starts and once a day at midnight while it is running. A
                history entry is written each time logs are purged. Choose &quot;Never delete&quot; to keep everything.
              </p>
              <hr className="divider" />
              <div className="setting-row" style={{ paddingTop: 0 }}>
                <div>
                  <div className="setting-label">Purge all logs</div>
                  <div className="hint">Permanently deletes every run from History. This can&apos;t be undone.</div>
                </div>
                <button className="outline danger" disabled={purging} onClick={() => setConfirmPurge(true)}>
                  <Icon name="trash" size={16} />
                  Purge now
                </button>
              </div>
            </section>
          )}

          {tab === 'machines' && (
            <section className="panel">
              <MachinesSection />
            </section>
          )}

          {tab === 'phone' && !web && (
            <section className="panel">
              <RemoteAccessSection />
            </section>
          )}

          {tab === 'hub' && !web && (
            <section className="panel">
              <HubLinkSection />
            </section>
          )}

          {tab === 'about' && (
            <>
              {!web && (
                <section className="panel">
                  <h2>Database location</h2>
                  <p className="hint" style={{ margin: '0 0 8px' }}>
                    {isDefaultDb ? 'Using the default location.' : 'Using a custom location.'}
                  </p>
                  <p className="mono-box">{dbPath}</p>
                  <div className="button-row">
                    <button className="outline" onClick={() => void useExistingDb()}>Use existing file…</button>
                    <button className="outline" onClick={() => void moveDb()}>Move to…</button>
                    {!isDefaultDb && <button className="outline" onClick={resetDb}>Reset to default</button>}
                  </div>
                </section>
              )}
              <section className="panel">
                <h2>{web ? 'Version' : 'Updates'}</h2>
                <p className="hint" style={{ margin: '0 0 12px' }}>FileShuttle {version}</p>
                {!web && <button className="outline" onClick={() => void checkUpdate()}>Check for updates</button>}
                {updateStatus && <p className="muted">{updateStatus}</p>}
              </section>
            </>
          )}
        </div>
      </div>

      {confirmPurge && (
        <div className="dialog-overlay">
          <div className="dialog" role="dialog" aria-modal="true">
            <h3>Purge all run logs?</h3>
            <p>
              This permanently deletes every job and step run from History.
              A single log entry will be kept recording that the purge happened.
            </p>
            <div className="dialog-actions">
              <button className="outline" onClick={() => setConfirmPurge(false)}>Cancel</button>
              <button className="primary danger-fill" onClick={() => void purgeAllLogs()}>Purge all</button>
            </div>
          </div>
        </div>
      )}

      {confirmRelocate && (
        <div className="dialog-overlay">
          <div className="dialog" role="dialog" aria-modal="true">
            <h3>Restart required</h3>
            <p style={{ whiteSpace: 'pre-wrap' }}>{confirmRelocate.message}</p>
            <div className="dialog-actions">
              <button className="outline" onClick={() => setConfirmRelocate(null)}>Cancel</button>
              <button className="primary" onClick={() => void confirmRelocate.action()}>Continue</button>
            </div>
          </div>
        </div>
      )}

      <Snackbar message={snackbar} onDone={() => setSnackbar('')} />
    </div>
  );
}
