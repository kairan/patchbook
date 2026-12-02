// Patchbook — church sound patch sheet for a Behringer WING + S32 stage box.
// Runs on a booth computer; open it from any phone/tablet/laptop on the same network.
// This file starts it: the mode (real console, --demo, --offline), the data file, the console
// connection, and the HTTP server. Each feature's routes are in routes/.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WingClient } from '#wing/wing.js';
import { Store } from '#shared/store.js';
import { translator } from '#i18n/i18n.js';
import { createSplitService } from '#split/service.js';
import { createTrackNames } from '#split/names.js';
import { macChooseFolder } from '#split/os-tools.js';
import { json, sameOrigin, serveWeb } from '#shared/http.js';
import { startConsole } from './console.js';
import { consoleRoutes } from './routes/console.js';
import { notesRoutes } from './routes/notes.js';
import { savedRoutes } from './routes/saved.js';
import { planRoutes } from './routes/plan.js';
import { fixesRoutes } from './routes/fixes.js';
import { recorderRoutes } from './routes/recorder.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..'); // the repo (data/ is kept there)
const DEMO = process.argv.includes('--demo');
// --offline [saved patch name or id]: practise at home on a copy of a saved patch, without the console.
const OFFLINE_AT = process.argv.indexOf('--offline');
const OFFLINE = OFFLINE_AT !== -1;
const PORT = Number(process.env.PORT) || 4545;

const realFile = path.join(ROOT, 'data', 'patchbook.json');
let offlinePatch = null;
if (OFFLINE) {
  // Practice happens in its own file, rebuilt from the real data at every start, so nothing done
  // offline (notes, fixes, history) ever touches the real patch book.
  const real = new Store(realFile).data;
  const wanted = process.argv[OFFLINE_AT + 1] && !process.argv[OFFLINE_AT + 1].startsWith('--') ? process.argv[OFFLINE_AT + 1] : null;
  const ready = real.saved.filter((p) => p.image);
  offlinePatch = wanted ? ready.find((p) => p.id === wanted || p.name.toLowerCase() === wanted.toLowerCase()) : ready[0];
  if (!offlinePatch) {
    console.error(ready.length
      ? `No saved patch called "${wanted}" has an offline copy. Ones that do: ${ready.map((p) => `"${p.name}" (${p.id})`).join(', ')}.`
      : 'No saved patch has an offline copy yet. At church, with the WING connected, use Saved → "Save current patch"; that now keeps an offline copy too.');
    process.exit(1);
  }
  fs.rmSync(path.join(ROOT, 'data', 'offline.json'), { force: true });
}

const store = new Store(path.join(ROOT, 'data', DEMO ? 'demo.json' : OFFLINE ? 'offline.json' : 'patchbook.json'));
const wing = new WingClient();
await wing.start();

if (DEMO || OFFLINE) {
  const { startFakeWing } = await import('#wing/fake-wing.js');
  await startFakeWing({ host: '127.0.0.1', image: offlinePatch?.image ?? null });
  store.data.settings.wingIp = '127.0.0.1';
  if (OFFLINE) {
    store.data.settings.stageboxPort = offlinePatch.image.stageboxPort ?? 'A';
    store.data.notes = structuredClone(offlinePatch.notes ?? {});
    store.data.saved = new Store(realFile).data.saved; // browse every saved patch; saving offline stays in offline.json
  }
  store.save();
}

// What every part of the server shares. startConsole and createTrackNames add their parts.
const clients = new Set(); // pages listening on /api/events
const ctx = {
  store, wing, clients,
  mode: { DEMO, OFFLINE, offlinePatch },
  broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(payload);
  },
};
startConsole(ctx);
// Track names for Split tracks, noted while the WING records.
Object.assign(ctx, createTrackNames({ store, wing, online: () => ctx.status.online, snapshot: async () => store.data.snapshot, routing: ctx.recorderRouting }));
setInterval(() => ctx.noteRecorder(), 15000);

// Split tracks and Join tracks (packages/split, shared with the desktop app in apps/desktop).
// The Mac's folder window opens only for a page on this computer: on a phone it would pop up on the Mac's screen.
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const splitService = createSplitService({
  store, broadcast: ctx.broadcast, names: ctx.splitNames,
  chooseFolder: process.platform === 'darwin' ? macChooseFolder : null,
  canChoose: isLocal,
});

// ---- HTTP ---------------------------------------------------------------------
// Each feature answers its own routes and returns false for the others.
const ROUTES = [
  consoleRoutes, notesRoutes, savedRoutes, planRoutes, fixesRoutes, recorderRoutes,
  (_, route, req, res, url, t) => splitService.handle(route, req, res, url, t), // Split tracks and Join tracks
];

async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  // The page sends its language; links (CSV) pass ?lang=. Portuguese unless told otherwise.
  const t = translator(req.headers['x-lang'] ?? url.searchParams.get('lang'));
  if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: t('Requests must come from the Patchbook page.') });
  for (const handle of ROUTES) if (await handle(ctx, route, req, res, url, t) !== false) return;
  json(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    await serveWeb(res, url, ROOT);
  } catch (err) {
    if (err.code === 'ENOENT') return json(res, 404, { error: 'Not found' });
    if (err instanceof SyntaxError) return json(res, 400, { error: 'Invalid JSON' });
    console.error(err);
    json(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => { // all addresses, IPv4 and IPv6 (browsers may try ::1 for localhost)
  console.log(`\nPatchbook${DEMO ? ' (demo — simulated WING)' : OFFLINE ? ` (offline — practising on "${offlinePatch.name}", nothing reaches the real WING)` : ''} is running:`);
  console.log(`  This computer:  http://localhost:${PORT}`);
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  Phones/tablets: http://${a.address}:${PORT}`);
    }
  }
  console.log('');
});
