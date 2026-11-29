/**
 * The desktop app's window when this computer works for a hub: it is only a window onto the hub's own web page (the
 * same page the phone and a browser show), not a second copy of the screens. This file holds the parts that need no
 * Electron, so they are tested on their own: which address the window opens, which links may stay inside it, the
 * page shown when the hub cannot be reached, and the tray's status line.
 */

import { loadWorkerConfig } from './worker/workerConfig';
import { HubUrlError, validateHubUrl } from './worker/hubClient';
import type { PauseState } from './worker/workerState';

/** The hub's address from the worker's saved settings, or null when this computer is not paired (or the address is unusable). */
export function hubAddress(dataDir: string): string | null {
  try {
    const config = loadWorkerConfig({ FILESHUTTLE_WORKER_DATA_DIR: dataDir });
    if (!config.hubUrl || !config.workerId) return null;
    return validateHubUrl(config.hubUrl);
  } catch (err) {
    if (err instanceof HubUrlError) return null;
    return null;
  }
}

/** Whether the window may navigate to `url` by itself: only pages of the hub, over its own address. Everything else goes to the browser. */
export function staysInWindow(url: string, hubUrl: string): boolean {
  try {
    return new URL(url).origin === new URL(hubUrl).origin;
  } catch {
    return false;
  }
}

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * What the window shows when the hub does not answer: what went wrong, a Retry button, and a retry on its own every
 * 15 seconds. It never falls back to a local copy of the screens.
 */
export function unreachablePage(hubUrl: string, reason: string): string {
  const target = JSON.stringify(hubUrl).replace(/</g, '\\u003c');
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">` +
    '<title>File Shuttle</title></head>' +
    '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0d47a1;color:#fff;font-family:system-ui,-apple-system,Segoe UI,sans-serif;">' +
    '<div style="max-width:560px;padding:24px;">' +
    "<p style=\"font-size:20px;margin:0 0 12px;\">Can't reach the hub</p>" +
    `<p style="margin:0 0 8px;opacity:.9">${escapeHtml(hubUrl)}</p>` +
    `<p style="margin:0 0 20px;opacity:.8">${escapeHtml(reason)}</p>` +
    '<p style="margin:0 0 20px;opacity:.8">This computer keeps working for the hub in the background. Check that the Holocron is on and that Tailscale is connected here.</p>' +
    '<button id="retry" style="font:inherit;padding:8px 18px;border-radius:6px;border:0;cursor:pointer;">Try again</button>' +
    ` <span id="note" style="opacity:.7;margin-left:10px;"></span></div>` +
    `<script>var target=${target};document.getElementById('retry').onclick=function(){location.href=target};` +
    `setTimeout(function(){location.href=target},15000);</script></body></html>`
  );
}

/** The first line of the tray menu: what this computer is doing for the hub. */
export function trayStatus(state: { paired: boolean; online: boolean; name: string | null }, pause: PauseState): string {
  if (!state.paired) return 'Not connected to a hub';
  if (pause.paused) return pause.by === 'hub' ? 'Paused by the hub' : 'Paused on this computer';
  return state.online ? `Connected to the hub${state.name ? ` as ${state.name}` : ''}` : 'Waiting for the hub...';
}
