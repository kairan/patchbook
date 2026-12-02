import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WingClient } from '#wing/wing.js';
import { readConsole } from '#wing/patch.js';
import { startFakeWing } from '#wing/fake-wing.js';
import { checkConsole, applyChanges } from './fixes.js';
import { readImage } from './image.js';

test('an offline copy replays the console exactly', async () => {
  const fake = await startFakeWing({ host: '127.0.0.1' });
  const wing = new WingClient();
  await wing.start();
  wing.setHost('127.0.0.1');
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const { findings } = await checkConsole(wing, snap);
  const image = await readImage(wing, snap);
  assert.ok(Object.keys(image.params).length > 1000);

  fake.close();
  const copy = await startFakeWing({ host: '127.0.0.1', image });
  try {
    const again = await readConsole(wing, { stageboxPort: 'A' });
    assert.match(again.console.name, /offline copy/);
    const strip = (x) => JSON.stringify({ ...x, at: null, console: null });
    assert.equal(strip(again), strip(snap));
    const recheck = await checkConsole(wing, again);
    assert.deepEqual(recheck.findings.map((f) => [f.id, f.status, f.changes.length]), findings.map((f) => [f.id, f.status, f.changes.length]));
    // Practising a fix changes the copy and reads back like the real console.
    const c = recheck.findings.flatMap((f) => f.changes)[0];
    if (c) assert.equal((await applyChanges(wing, again, [c])).ok, true);
  } finally {
    copy.close();
    wing.close();
  }
});
