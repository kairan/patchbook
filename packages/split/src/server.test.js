import { test } from 'node:test';
import assert from 'node:assert/strict';

test('split tracks app: only its own page and routes, only for this computer, and the folder rules', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { startSplitServer } = await import('./server.js');
  const { isInside, onThisComputer, onCard } = await import('./service.js');

  // Folder rules, also for Windows paths.
  assert.ok(isInside('/home/a/Music/x', '/home/a/Music'));
  assert.ok(!isInside('/home/a/Music2', '/home/a/Music'));
  assert.ok(isInside('/home/a/..backup', '/home/a')); // a name that starts with "..", not a way out
  assert.ok(!isInside('/home/b', '/home/a'));
  assert.ok(path.win32.relative('E:\\', 'e:\\X_LIVE') === 'X_LIVE'); // what isInside relies on for drive letters
  assert.ok(onThisComputer(path.join(os.homedir(), 'Music')));
  if (process.platform !== 'win32') assert.ok(!onThisComputer('/etc'));

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-app-'));

  // A link into the card is the card: no split is ever written through it.
  fs.mkdirSync(path.join(root, 'card', 'X_LIVE'), { recursive: true });
  fs.symlinkSync(path.join(root, 'card'), path.join(root, 'link'), 'junction');
  assert.ok(onCard(path.join(root, 'link', 'splits'), path.join(root, 'card')));
  assert.ok(!onCard(path.join(root, 'elsewhere', 'splits'), path.join(root, 'card')));
  const before = process.env.PATCHBOOK_CARD_ROOTS;
  process.env.PATCHBOOK_CARD_ROOTS = path.join(root, 'no-cards');
  const app = await startSplitServer({ root: path.join(import.meta.dirname, '..', '..', '..'), searchWing: false, dataFile: path.join(root, 'split-app.json') });
  const port = new URL(app.url).port;
  const req = (method, p, headers = {}, body) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    r.on('error', reject);
    r.end(body);
  });
  try {
    const page = await req('GET', '/');
    assert.equal(page.status, 200);
    assert.ok(page.data.includes('split-main.js'), 'the app shows the Split tracks page, not the full Patchbook');
    const d = JSON.parse((await req('GET', '/api/split')).data);
    assert.equal(d.standalone, true);
    assert.equal(d.canChoose, false); // no folder window given
    assert.deepEqual(d.sources, []);
    assert.equal((await req('GET', '/api/join')).status, 200);
    assert.equal((await req('GET', '/api/state')).status, 404, 'no console routes');
    assert.equal((await req('GET', '/api/split', { host: 'evil.example' })).status, 403, 'another host name is refused');
    const body = JSON.stringify({ dest: path.join(os.homedir(), 'x') });
    assert.equal((await req('POST', '/api/split/dest', { origin: 'http://evil.example', 'content-type': 'application/json' }, body)).status, 403, 'another site is refused');
    const names = JSON.parse((await req('GET', '/api/split/tracks?card=nope&id=1')).data);
    assert.ok(names.error);
  } finally {
    await app.close();
    if (before == null) delete process.env.PATCHBOOK_CARD_ROOTS; else process.env.PATCHBOOK_CARD_ROOTS = before;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('split tracks app: with a WING on the network, the track names come from it', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { startSplitServer } = await import('./server.js');
  const { startFakeWing } = await import('#wing/fake-wing.js');

  // A pretend card with one 4-track recording (one short piece and the log).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-app-wing-'));
  const id = '5D7653BA';
  const dir = path.join(root, 'cards', 'WINGLIVE', 'X_LIVE', id);
  fs.mkdirSync(dir, { recursive: true });
  const CH = 4, FRAMES = 4800, data = Buffer.alloc(FRAMES * CH * 4), h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(CH, 22);
  h.writeUInt32LE(48000, 24); h.writeUInt32LE(48000 * CH * 4, 28); h.writeUInt16LE(CH * 4, 32); h.writeUInt16LE(32, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(path.join(dir, '00000001.WAV'), Buffer.concat([h, data]));
  const log = Buffer.alloc(2048);
  [parseInt(id, 16), CH, 48000, parseInt(id, 16), 1, 1, 48000, FRAMES * CH].forEach((w, i) => log.writeUInt32LE(w, i * 4));
  fs.writeFileSync(path.join(dir, 'SE_LOG.BIN'), log);

  const before = process.env.PATCHBOOK_CARD_ROOTS;
  process.env.PATCHBOOK_CARD_ROOTS = path.join(root, 'cards');
  const fake = await startFakeWing({ host: '127.0.0.1' });
  const app = await startSplitServer({ root: path.join(import.meta.dirname, '..', '..', '..'), searchWing: false, dataFile: path.join(root, 'split-app.json') });
  const port = new URL(app.url).port;
  const req = (method, p, body) => new Promise((resolve, reject) => {
    const headers = body ? { 'content-type': 'application/json', origin: app.url } : {};
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(d) }));
    });
    r.on('error', reject);
    r.end(body && JSON.stringify(body));
  });
  try {
    const card = path.join(root, 'cards', 'WINGLIVE');
    const tracks = () => req('GET', `/api/split/tracks?card=${encodeURIComponent(card)}&id=${id}`);
    // No WING yet: the names are typed.
    assert.deepEqual((await req('GET', '/api/split/wing')).data, { ip: '', online: false, name: null });
    assert.equal((await tracks()).data.from, 'none');
    assert.equal((await req('POST', '/api/split/wing', { ip: 'not an ip' })).status, 400);

    // Connected: the names are the desk's (card track 1 records S32 1, "Pastor" on the demo WING).
    const w = await req('POST', '/api/split/wing', { ip: '127.0.0.1' });
    assert.deepEqual(w.data, { ip: '127.0.0.1', online: true, name: 'Demo WING' });
    const n = (await tracks()).data;
    assert.equal(n.from, 'desk');
    assert.equal(n.tracks[0].name, 'Pastor');
    assert.equal(n.tracks.length, CH);

    // The WING goes away: the names it had last time are still used.
    fake.close();
    await req('POST', '/api/split/wing', { ip: '127.0.0.1' });
    const last = (await tracks()).data;
    assert.equal(last.from, 'lastKnown');
    assert.equal(last.tracks[0].name, 'Pastor');
  } finally {
    try { fake.close(); } catch {} // already closed above, unless an assertion failed first
    await app.close();
    if (before == null) delete process.env.PATCHBOOK_CARD_ROOTS; else process.env.PATCHBOOK_CARD_ROOTS = before;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
