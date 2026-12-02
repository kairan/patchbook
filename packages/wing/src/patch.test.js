import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WingClient } from './wing.js';
import { readConsole, diffSnapshots } from './patch.js';
import { fakeConsole } from './fake-wing.js';
import { outputSourceLabel, inputsUsed } from '#model/labels.js';
import { mixModel } from '#model/mix.js';

let fake, wing, sim;
before(async () => { sim = await fakeConsole(); ({ fake, wing } = sim); });
after(() => sim.close());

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

test('reads buses, mains, sends, outputs, effects, DCAs and aux inputs', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  assert.equal(snap.buses[0].name, 'Wedge Pastor');
  assert.equal(snap.buses[0].mono, 1);
  assert.deepEqual(snap.channels[0].sends[0], { on: 1, lvl: 0, mode: 'PRE' });
  assert.equal(snap.buses[12].inserts.pre, 'FX1');
  assert.equal(snap.fx[0].model, 'PLATE');
  assert.equal(snap.mains[1].delay, 4.5);
  assert.equal(snap.dcas[0].name, 'Vocals');
  assert.equal(snap.muteGroups[2].mute, 1);
  assert.equal(snap.aux[0].name, 'Laptop');
  const out1 = snap.outputs.find((o) => o.grp === 'A' && o.n === 1);
  assert.equal(outputSourceLabel(out1.src.grp, out1.src.in, 'A'), 'Bus 1 L');
  assert.deepEqual(inputsUsed(snap.channels[16].src, snap.sources), [17, 18]);
  assert.equal(snap.channels[38].sends, undefined, 'unused channels skip the detail read');
});

test('a channel linked to its source shows the input name, not its hidden own name', async () => {
  fake.params.set('/ch/14/clink', ['i', 1]);
  fake.params.set('/ch/14/$name', ['s', 'OH L']);
  fake.params.set('/ch/14/name', ['s', 'Old Name']);
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const ch = snap.channels[13];
  assert.equal(ch.name, 'OH L');
  assert.equal(ch.ownName, 'Old Name');
  assert.equal(ch.linked, 1);
  const row = mixModel(snap).inputs.find((r) => r.kind === 'ch' && r.n === 14);
  assert.equal(row.display, 'OH L');
  assert.equal(row.inherited, true);
  for (const k of ['clink', '$name']) fake.params.delete(`/ch/14/${k}`);
  fake.params.set('/ch/14/name', ['s', 'OH L']);
});

test('unreachable console gives a clear error', async () => {
  const w = new WingClient();
  await w.start();
  w.setHost('127.0.0.2');
  await assert.rejects(readConsole(w), /No reply from a WING/);
  w.close();
});
