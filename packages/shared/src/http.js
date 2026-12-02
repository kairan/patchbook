// Small HTTP helpers shared by Patchbook's server (apps/server) and the Split tracks app's server
// (packages/split/src/server.js).
import fs from 'node:fs';
import path from 'node:path';

export const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

export function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new Error('Request too large');
  }
  return raw ? JSON.parse(raw) : {};
}

export const str = (v, max) => String(v ?? '').slice(0, max);

// Requests that change something must come from Patchbook's own page. Browsers always send Origin
// on cross-site POSTs, so a page on another site can't make the booth computer change anything.
export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // not a browser (curl, scripts on the LAN): same trust as the LAN itself
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

// The pages (apps/web/src) also load the packages that run in the browser as well as in Node. The
// pages import them as `#i18n/…` and `#model/…`, like the server does; their import map points those
// at /packages/<name>/, served from packages/<name>/src.
const BROWSER_PACKAGES = ['i18n', 'model'];

/**
 * Serves the web pages from `root` (the repo, or the desktop app's copy of it), never anything
 * outside apps/web/src and the browser packages. `index` is what "/" shows.
 */
export async function serveWeb(res, url, root, index = 'index.html') {
  const [, pkg, rest] = url.pathname.match(/^\/packages\/([^/]+)(\/.*)$/) ?? [];
  if (BROWSER_PACKAGES.includes(pkg)) return serveFile(res, rest, path.join(root, 'packages', pkg, 'src'));
  return serveFile(res, url.pathname === '/' ? index : url.pathname, path.join(root, 'apps', 'web', 'src'));
}

async function serveFile(res, pathname, dir) {
  const file = path.join(dir, decodeURIComponent(pathname).replace(/^\/+/, ''));
  if (!file.startsWith(dir + path.sep)) return json(res, 403, { error: 'Forbidden' });
  const body = await fs.promises.readFile(file);
  // no-cache: the browser checks for a new version each load, so UI fixes show up after a plain reload.
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(body);
}
