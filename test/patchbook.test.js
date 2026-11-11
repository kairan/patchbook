import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, nativeValue } from '../lib/osc.js';
import { WingClient } from '../lib/wing.js';
import { readConsole, diffSnapshots } from '../lib/patch.js';
import { startFakeWing } from '../tools/fake-wing.js';

test('OSC encode/decode round-trip', () => {
  const buf = encode('/ch/1/name', [{ type: 's', value: 'Pastor' }, { type: 'f', value: 0.5 }, { type: 'i', value: 7 }]);
  assert.equal(buf.length % 4, 0);
  const msg = decode(buf);
  assert.equal(msg.address, '/ch/1/name');
  assert.deepEqual(msg.args, ['Pastor', 0.5, 7]);
  assert.equal(nativeValue(msg), 7);
});

let fake, wing;
before(async () => {
  fake = await startFakeWing({ host: '127.0.0.1' });
  wing = new WingClient();
  await wing.start();
  wing.setHost('127.0.0.1');
});
after(() => { wing.close(); fake.close(); });

test('reads channels and S32 inputs from the console', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  assert.equal(snap.console.name, 'Demo WING');
  assert.equal(snap.channels.length, 40);
  const ch1 = snap.channels[0];
  assert.equal(ch1.name, 'Pastor');
  assert.deepEqual(ch1.src, { grp: 'A', in: 1 });
  assert.equal(snap.sources['A/1'].phantom, 1);
  assert.equal(snap.channels[32].src.grp, 'USB');
  assert.equal(snap.sources['USB/1'].name, 'Walk-in L');
  assert.equal(Object.keys(snap.sources).filter((k) => k.startsWith('A/')).length, 32);
});

test('diff reports renames, re-patches and 48V changes', async () => {
  const before = await readConsole(wing, { stageboxPort: 'A' });
  fake.params.set('/ch/2/name', ['s', 'Lead Vox']);
  fake.params.set('/ch/3/in/conn/in', ['i', 27]);
  fake.params.set('/io/in/A/20/vph', ['i', 1]);
  const after = await readConsole(wing, { stageboxPort: 'A' });
  const texts = diffSnapshots(before, after).map((c) => c.text);
  assert.ok(texts.some((t) => t.includes('Ch 2 renamed “Worship Ld” → “Lead Vox”')), texts.join('\n'));
  assert.ok(texts.some((t) => t.includes('input moved S32 3 → S32 27')), texts.join('\n'));
  assert.ok(texts.some((t) => t === 'S32 20 48V turned ON'), texts.join('\n'));
  assert.equal(diffSnapshots(after, after).length, 0);
});

test('unreachable console gives a clear error', async () => {
  const w = new WingClient();
  await w.start();
  w.setHost('127.0.0.2');
  await assert.rejects(readConsole(w), /No reply from a WING/);
  w.close();
});
