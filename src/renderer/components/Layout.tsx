import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import type { HubLinkState } from '../../shared/types';
import logo from '../assets/logo.png';
import { isWebMode } from '../utils/platform';
import { UNAUTHORIZED_EVENT, webLogout } from '../webApi';
import Icon, { type IconName } from './Icon';

const NAV: Array<{ to: string; label: string; icon: IconName; end?: boolean }> = [
  { to: '/', label: 'Jobs', icon: 'jobs', end: true },
  { to: '/history', label: 'History', icon: 'history' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
];

export default function Layout({ children }: { children?: React.ReactNode }) {
  const web = isWebMode();
  const { pathname } = useLocation();
  const [link, setLink] = useState<HubLinkState | null>(null);
  // On the PC only: when it works for a hub, say so on every page (the jobs listed here are then paused).
  useEffect(() => {
    if (web) return;
    const load = () => void window.fileshuttleAPI.hubLink.getState().then(setLink, () => undefined);
    load();
    const timer = setInterval(load, 10_000);
    return () => clearInterval(timer);
  }, [web]);

  return (
    <div className="app-shell">
      <nav className="nav-rail" aria-label="Main">
        <img className="nav-logo" src={logo} alt="FileShuttle" />
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) =>
              // Jobs stays highlighted while a job is being edited.
              `nav-button${isActive || (item.to === '/' && pathname.startsWith('/jobs')) ? ' active' : ''}`
            }
          >
            <Icon name={item.icon} size={22} />
            <span>{item.label}</span>
          </NavLink>
        ))}
        {web && (
          <button
            type="button"
            className="nav-button nav-signout"
            aria-label="Sign out"
            onClick={() => void webLogout().then(() => window.dispatchEvent(new Event(UNAUTHORIZED_EVENT)))}
          >
            <Icon name="signout" size={22} />
            <span>Sign out</span>
          </button>
        )}
      </nav>
      <main className="content-area">
        {link?.paired && (
          <div className="hub-banner" role="status">
            <span>
              This computer works for the hub at <strong>{link.hubUrl}</strong> ({link.online ? 'online' : 'offline'}).
              Its jobs are managed there; the jobs in this window are this app&apos;s own and are paused.
            </span>
            <button className="outline" onClick={() => void window.fileshuttleAPI.hubLink.openHub()}>Open the Hub</button>
          </div>
        )}
        {children ?? <Outlet />}
      </main>
    </div>
  );
}
