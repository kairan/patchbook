// Patchbook — church sound patch sheet for a Behringer WING + S32 stage box.
// Runs on a booth computer; open it from any phone/tablet/laptop on the same network.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WingClient, discover } from './lib/wing.js';
import { readConsole, diffSnapshots, CHANNELS } from './lib/patch.js';
import { Store } from './lib/store.js';
import { sourceLabel } from './public/labels.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEMO = process.argv.includes('--demo');
const PORT = Number(process.env.PORT) || 4545;

const store = new Store(path.join(ROOT, 'data', DEMO ? 'demo.json' : 'patchbook.json'));
const wing = new WingClient();
await wing.start();

if (DEMO) {
  const { startFakeWing } = await import('./tools/fake-wing.js');
  await startFakeWing({ host: '127.0.0.1' });
  store.data.settings.wingIp = '127.0.0.1';
  store.save();
}

// ---- live state -------------------------------------------------------------
const status = { online: false, console: null, checkedAt: null, syncing: false };
const live = {}; // { [ch]: { mute, fader, name, color } } — changes since last sync
const clients = new Set();

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(payload);
}

wing.on('event', (address, value) => {
  const m = /^\/ch\/(\d+)\/(mute|fdr|name|col)$/.exec(address);
  if (!m) return;
  const ch = Number(m[1]);
  const field = { fdr: 'fader', col: 'color' }[m[2]] ?? m[2];
  (live[ch] ??= {})[field] = value;
  broadcast('live', { ch, field, value });
});
wing.on('error', (err) => console.error('WING socket error:', err.message));

async function checkConnection() {
  wing.setHost(store.data.settings.wingIp);
  const info = store.data.settings.wingIp ? await wing.info() : null;
  const wasOnline = status.online;
  status.online = !!info;
  status.console = info;
  status.checkedAt = new Date().toISOString();
  if (status.online && !wasOnline) {
    wing.startSubscription();
    if (!store.data.snapshot) sync().catch(() => {});
  }
  if (!status.online && wasOnline) wing.stopSubscription();
  if (status.online !== wasOnline) broadcast('status', status);
}
setInterval(checkConnection, 5000);
checkConnection();

async function sync() {
  if (status.syncing) throw new Error('A sync is already running.');
  status.syncing = true;
  broadcast('status', status);
  try {
    const snapshot = await readConsole(wing, { stageboxPort: store.data.settings.stageboxPort });
    const changes = diffSnapshots(store.data.snapshot, snapshot);
    store.data.snapshot = snapshot;
    if (changes.length) {
      store.data.history.unshift({ at: snapshot.at, changes });
      store.data.history.length = Math.min(store.data.history.length, 200);
    }
    for (const k of Object.keys(live)) delete live[k];
    store.save();
    broadcast('state', publicState());
    return { changes };
  } finally {
    status.syncing = false;
    broadcast('status', status);
  }
}

function publicState() {
  return { ...store.data, status, live, demo: DEMO };
}

// ---- CSV export ---------------------------------------------------------------
function csv() {
  const snap = store.data.snapshot;
  if (!snap) return 'No sync yet\n';
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Ch', 'Name', 'Input', 'Input name', '48V', 'Gain dB', 'Mic / DI', 'Stand / location', 'Notes']];
  for (const c of snap.channels) {
    const s = snap.sources[`${c.src.grp}/${c.src.in}`];
    const n = store.data.notes[c.ch] ?? {};
    rows.push([c.ch, c.name, sourceLabel(c.src.grp, c.src.in, snap.stageboxPort), s?.name, s?.phantom ? 'ON' : '',
      s?.gain != null ? s.gain.toFixed(1) : '', n.mic, n.stand, n.notes]);
  }
  return rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
}

// ---- HTTP ---------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new Error('Request too large');
  }
  return raw ? JSON.parse(raw) : {};
}

const str = (v, max) => String(v ?? '').slice(0, max);
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;

async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  if (route === 'GET /api/state') return json(res, 200, publicState());

  if (route === 'GET /api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`event: state\ndata: ${JSON.stringify(publicState())}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clients.delete(res); clearInterval(ping); });
    return;
  }

  if (route === 'POST /api/sync') {
    try { return json(res, 200, await sync()); }
    catch (err) { return json(res, 502, { error: err.message }); }
  }

  if (route === 'POST /api/settings') {
    const body = await readBody(req);
    const s = store.data.settings;
    if (body.wingIp !== undefined) {
      const ip = str(body.wingIp, 15).trim();
      if (ip && !IPV4.test(ip)) return json(res, 400, { error: 'Enter an IP address like 192.168.1.50' });
      s.wingIp = ip;
    }
    if (body.stageboxPort !== undefined) {
      if (!['A', 'B', 'C'].includes(body.stageboxPort)) return json(res, 400, { error: 'Stage box port must be A, B or C' });
      s.stageboxPort = body.stageboxPort;
    }
    store.save();
    status.online = false;
    await checkConnection();
    broadcast('state', publicState());
    return json(res, 200, { settings: s, status });
  }

  if (route === 'POST /api/discover') {
    return json(res, 200, { found: await discover({ extraHosts: DEMO ? ['127.0.0.1'] : [] }) });
  }

  const noteMatch = /^\/api\/notes\/(\d+)$/.exec(url.pathname);
  if (req.method === 'PUT' && noteMatch) {
    const ch = Number(noteMatch[1]);
    if (ch < 1 || ch > CHANNELS) return json(res, 404, { error: 'No such channel' });
    const body = await readBody(req);
    const note = { mic: str(body.mic, 80), stand: str(body.stand, 80), notes: str(body.notes, 500) };
    if (!note.mic && !note.stand && !note.notes) delete store.data.notes[ch];
    else store.data.notes[ch] = note;
    store.save();
    broadcast('note', { ch, note });
    return json(res, 200, { ch, note });
  }

  if (route === 'GET /api/export.csv') {
    const date = (store.data.snapshot?.at ?? new Date().toISOString()).slice(0, 10);
    res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': `attachment; filename="patch-sheet-${date}.csv"` });
    return res.end(csv());
  }

  json(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.join(ROOT, 'public', rel);
    if (!file.startsWith(path.join(ROOT, 'public') + path.sep)) return json(res, 403, { error: 'Forbidden' });
    const body = await fs.promises.readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch (err) {
    if (err.code === 'ENOENT') return json(res, 404, { error: 'Not found' });
    if (err instanceof SyntaxError) return json(res, 400, { error: 'Invalid JSON' });
    console.error(err);
    json(res, 500, { error: err.message });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\nPatchbook${DEMO ? ' (demo — simulated WING)' : ''} is running:`);
  console.log(`  This computer:  http://localhost:${PORT}`);
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  Phones/tablets: http://${a.address}:${PORT}`);
    }
  }
  console.log('');
});
