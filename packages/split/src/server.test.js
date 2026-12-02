import { test } from 'node:test';
import assert from 'node:assert/strict';

test('split tracks app: only its own page and routes, only for this computer, and the folder rules', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const http = await import('node:http');
  const { startSplitServer } = await import('./server.js');
  const { isInside, onThisComputer } = await import('./service.js');

  // Folder rules, also for Windows paths.
  assert.ok(isInside('/home/a/Music/x', '/home/a/Music'));
  assert.ok(!isInside('/home/a/Music2', '/home/a/Music'));
  assert.ok(path.win32.relative('E:\\', 'e:\\X_LIVE') === 'X_LIVE'); // what isInside relies on for drive letters
  assert.ok(onThisComputer(path.join(os.homedir(), 'Music')));
  if (process.platform !== 'win32') assert.ok(!onThisComputer('/etc'));

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-app-'));
  const before = process.env.PATCHBOOK_CARD_ROOTS;
  process.env.PATCHBOOK_CARD_ROOTS = path.join(root, 'no-cards');
  const app = await startSplitServer({ root: path.join(import.meta.dirname, '..', '..', '..'), dataFile: path.join(root, 'split-app.json') });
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
