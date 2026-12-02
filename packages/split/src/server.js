// The Split tracks app's own little server: only Split tracks and Join tracks (./service.js), on this
// computer only (127.0.0.1), with no console. The desktop app (apps/desktop) starts it and shows it
// in its window; `npm run split` (apps/server/src/split-app.js) runs it for a browser instead.
import http from 'node:http';
import { Store } from '#shared/store.js';
import { createSplitService } from './service.js';
import { json, sameOrigin, serveWeb } from '#shared/http.js';
import { translator } from '#i18n/i18n.js';

/**
 * @param {object} o
 * @param {string} o.root  the folder with apps/web/src and packages/ (the repo, or the desktop app's copy)
 * @param {string} o.dataFile  where the app keeps its settings and split log (JSON)
 * @param {number} [o.port]  0 = any free port
 * @param {((start, prompt) => Promise<{path}|{cancelled}|{error}>)|null} [o.chooseFolder]  the system's folder window
 * @returns {Promise<{ url: string, service, close: () => Promise<void> }>}
 */
export async function startSplitServer({ root, dataFile, port = 0, chooseFolder = null }) {
  const store = new Store(dataFile);
  const clients = new Set();
  const broadcast = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(payload);
  };
  // No console here: the page asks for the names (or leaves the files numbered).
  const names = async () => ({ from: 'none', at: null, tracks: [] });
  const service = createSplitService({ store, broadcast, names, chooseFolder, canChoose: () => true, standalone: true });

  let origin = '';
  let hosts = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const t = translator(req.headers['x-lang'] ?? url.searchParams.get('lang'));
    try {
      // Only this app's own page: the address must be ours (a web page can't point a made-up name at
      // 127.0.0.1 and read it), and changes must come from our page.
      if (!hosts.includes(req.headers.host)) return json(res, 403, { error: 'Forbidden' });
      if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: t('Requests must come from the Patchbook page.') });
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': hello\n\n');
        clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 20000);
        req.on('close', () => { clients.delete(res); clearInterval(ping); });
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        if (await service.handle(`${req.method} ${url.pathname}`, req, res, url, t) === false) json(res, 404, { error: 'Not found' });
        return;
      }
      await serveWeb(res, url, root, 'split.html');
    } catch (err) {
      if (err.code === 'ENOENT') return json(res, 404, { error: 'Not found' });
      if (err instanceof SyntaxError) return json(res, 400, { error: 'Invalid JSON' });
      console.error(err);
      json(res, 500, { error: err.message });
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const p = server.address().port;
  origin = `http://127.0.0.1:${p}`;
  hosts = [`127.0.0.1:${p}`, `localhost:${p}`];
  return {
    url: origin,
    service,
    close: () => new Promise((resolve) => {
      for (const res of clients) res.end();
      server.close(() => resolve());
    }),
  };
}
