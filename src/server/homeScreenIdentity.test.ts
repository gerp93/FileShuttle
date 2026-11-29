import * as fs from 'fs';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { RemoteServer } from '../main/remote/server';

// The hub web page's home-screen identity (apple-touch-icon, manifest, favicon). iOS and browsers fetch these without
// the session cookie, so they must be served signed out, while the API stays closed.

const REPO = path.resolve(__dirname, '..', '..');
const PUBLIC_DIR = path.join(REPO, 'public');
const INDEX_HTML = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Reads a PNG's size and colour type from its IHDR chunk, and whether it has a tRNS (transparency) chunk. */
function pngInfo(file: string): { width: number; height: number; colorType: number; hasTrns: boolean } {
  const buf = fs.readFileSync(file);
  expect(buf.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  expect(buf.toString('ascii', 12, 16)).toBe('IHDR');
  let hasTrns = false;
  for (let pos = 8; pos < buf.length; ) {
    const len = buf.readUInt32BE(pos);
    if (buf.toString('ascii', pos + 4, pos + 8) === 'tRNS') hasTrns = true;
    pos += 12 + len;
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), colorType: buf[25], hasTrns };
}

describe('files in public/', () => {
  it('has an opaque 180x180 apple-touch-icon (colour type RGB or grey, no tRNS)', () => {
    const info = pngInfo(path.join(PUBLIC_DIR, 'apple-touch-icon.png'));
    expect([info.width, info.height]).toEqual([180, 180]);
    expect([0, 2]).toContain(info.colorType); // 4 and 6 carry an alpha channel
    expect(info.hasTrns).toBe(false);
  });

  it.each([
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['icon-512-maskable.png', 512],
    ['favicon-32.png', 32],
  ])('%s is %i px square', (name, size) => {
    const info = pngInfo(path.join(PUBLIC_DIR, name));
    expect([info.width, info.height]).toEqual([size, size]);
  });

  it('has a favicon.ico holding PNG images', () => {
    const ico = fs.readFileSync(path.join(PUBLIC_DIR, 'favicon.ico'));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1); // icon
    const count = ico.readUInt16LE(4);
    expect(count).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < count; i++) {
      const entry = 6 + 16 * i;
      const offset = ico.readUInt32LE(entry + 12);
      expect(ico.subarray(offset, offset + 8).equals(PNG_SIGNATURE)).toBe(true);
    }
  });

  it('has a manifest naming the app, in its blue, with the icons it points at', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.webmanifest'), 'utf8'));
    expect(manifest).toMatchObject({
      name: 'File Shuttle',
      short_name: 'File Shuttle',
      start_url: '/',
      display: 'standalone',
      background_color: '#0d47a1',
      theme_color: '#0d47a1',
    });
    const icons = manifest.icons as { src: string; sizes: string; type: string; purpose?: string }[];
    expect(icons.find((i) => i.sizes === '192x192' && i.purpose === 'any')).toBeTruthy();
    expect(icons.find((i) => i.sizes === '512x512' && i.purpose === 'any')).toBeTruthy();
    expect(icons.find((i) => i.sizes === '512x512' && i.purpose === 'maskable')).toBeTruthy();
    for (const icon of icons) {
      expect(icon.type).toBe('image/png');
      expect(fs.existsSync(path.join(PUBLIC_DIR, icon.src.replace(/^\//, '')))).toBe(true);
    }
  });
});

describe('index.html head', () => {
  const head = INDEX_HTML.slice(INDEX_HTML.indexOf('<head>'), INDEX_HTML.indexOf('</head>'));

  it('links the touch icon, manifest and favicon', () => {
    expect(head).toContain('<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />');
    expect(head).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(head).toContain('<link rel="icon" href="/favicon.ico" sizes="any" />');
    expect(head).toContain('href="/favicon-32.png"');
  });

  it('has the standalone web app metas and keeps the viewport', () => {
    expect(head).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(head).toContain('<meta name="mobile-web-app-capable" content="yes" />');
    expect(head).toContain('<meta name="apple-mobile-web-app-title" content="File Shuttle" />');
    expect(head).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="default" />');
    expect(head).toContain('<meta name="theme-color" content="#0d47a1" />');
    expect(head).toContain('<meta name="viewport" content="width=device-width, initial-scale=1.0" />');
  });

  it('points every link at a file in public/', () => {
    for (const m of head.matchAll(/href="\/([^"]+)"/g)) {
      expect(fs.existsSync(path.join(PUBLIC_DIR, m[1])), m[1]).toBe(true);
    }
  });
});

describe('served by the hub without a session', () => {
  let server: RemoteServer | null = null;
  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  async function start(): Promise<string> {
    server = new RemoteServer({
      port: 0,
      staticDir: PUBLIC_DIR,
      handlers: { 'app:getVersion': () => '1.2.3' },
      allowedChannels: ['app:getVersion'],
      isPasswordSet: () => true,
      checkPassword: async () => false,
      getAllowedLogins: () => [],
    });
    return `http://127.0.0.1:${await server.start()}`;
  }

  it.each([
    ['/apple-touch-icon.png', 'image/png'],
    ['/icon-192.png', 'image/png'],
    ['/icon-512.png', 'image/png'],
    ['/icon-512-maskable.png', 'image/png'],
    ['/favicon-32.png', 'image/png'],
    ['/favicon.ico', 'image/x-icon'],
    ['/manifest.webmanifest', 'application/manifest+json'],
  ])('%s answers 200 as %s with no cookie', async (url, type) => {
    const base = await start();
    const res = await fetch(base + url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(type);
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.equals(fs.readFileSync(path.join(PUBLIC_DIR, url.slice(1))))).toBe(true);
  });

  it('still answers 401 on the API without a session', async () => {
    const base = await start();
    const rpc = await fetch(base + '/api/rpc/app:getVersion', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fileshuttle': '1', origin: base },
      body: '[]',
    });
    expect(rpc.status).toBe(401);
    expect((await fetch(base + '/api/events')).status).toBe(401);
  });
});
