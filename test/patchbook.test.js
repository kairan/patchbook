import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, nativeValue } from '../lib/osc.js';
import { WingClient } from '../lib/wing.js';
import { readConsole, diffSnapshots } from '../lib/patch.js';
import { checkConsole, applyChanges, undoChanges } from '../lib/fixes.js';
import { mixModel } from '../public/mix.js';
import { readImage } from '../lib/image.js';
import { startFakeWing } from '../tools/fake-wing.js';
import { channelLabel, outputSourceLabel, sourceLabel, inputsUsed, parseTags } from '../public/labels.js';

test('OSC encode/decode round-trip', () => {
  const buf = encode('/ch/1/name', [{ type: 's', value: 'Pastor' }, { type: 'f', value: 0.5 }, { type: 'i', value: 7 }]);
  assert.equal(buf.length % 4, 0);
  const msg = decode(buf);
  assert.equal(msg.address, '/ch/1/name');
  assert.deepEqual(msg.args, ['Pastor', 0.5, 7]);
  assert.equal(nativeValue(msg), 7);
});

test('unnamed channels show the input name, like the console', () => {
  assert.deepEqual(channelLabel('TOM', 'ESTEIRA'), { text: 'TOM', inherited: false });
  assert.deepEqual(channelLabel('', 'BUMBO'), { text: 'BUMBO', inherited: true });
  assert.deepEqual(channelLabel('', ''), { text: '', inherited: false });
  assert.deepEqual(channelLabel('', undefined), { text: '', inherited: false });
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

test('labels: paired outputs, bus-fed inputs, tags', () => {
  assert.equal(outputSourceLabel('BUS', 25, 'A'), 'Bus 13 L');
  assert.equal(outputSourceLabel('MAIN', 4, 'A'), 'Main 2 R');
  assert.equal(sourceLabel('BUS', 23, 'A'), 'Bus 12 L');
  assert.equal(sourceLabel('A', 7, 'A'), 'S32 7');
  assert.deepEqual(parseTags('#D1,#M1,#D16'), { dca: [1, 16], mgrp: [1] });
  const st = { 'A/9': { mode: 'ST' }, 'A/10': { mode: 'ST' } };
  assert.deepEqual(inputsUsed({ grp: 'A', in: 9 }, st), [9, 10]);
  assert.deepEqual(inputsUsed({ grp: 'A', in: 10 }, st), [9, 10]);
});

test('fixes: check, apply with read-back, refuse stale changes, undo', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const { findings } = await checkConsole(wing, snap);
  const sub = findings.find((f) => f.id === 'voices-in-sub');
  assert.equal(sub.status, 'fixable');
  assert.ok(sub.changes.some((c) => c.address === '/ch/1/main/2/on' && c.from === 1 && c.to === 0), JSON.stringify(sub.changes));
  assert.equal(findings.find((f) => f.id === 'maxed-sends').status, 'ok');

  // A value changed on the desk after the check: nothing is written.
  const plan = sub.changes.slice(0, 2);
  fake.params.set(plan[0].address, ['i', 0]);
  const stale = await applyChanges(wing, snap, plan);
  assert.equal(stale.ok, false);
  assert.match(stale.error, /Changed on the desk/);
  assert.equal(fake.params.get(plan[1].address)[1], 1, 'second change must not have been written');
  fake.params.set(plan[0].address, ['i', 1]);

  const res = await applyChanges(wing, snap, plan);
  assert.equal(res.ok, true, res.error);
  for (const c of plan) assert.equal(fake.params.get(c.address)[1], 0);
  assert.equal(fake.params.get('/ch/40/gate/thr')?.[1] ?? -40, -40, 'safety test must leave the spare channel as it was');

  const undo = await undoChanges(wing, res.applied);
  assert.equal(undo.restored.length, 2);
  for (const c of plan) assert.equal(fake.params.get(c.address)[1], 1);
});

test('fixes: two findings never target the same setting', async () => {
  // Ch 9 and 10 share a mic; ch 10's gate is both slow (fix #2) and different from ch 9's (fix #8).
  fake.params.set('/ch/10/in/conn/in', ['i', 9]);
  for (const [ch, thr, att] of [[9, -20, 10], [10, -30, 50]]) {
    fake.params.set(`/ch/${ch}/gate/on`, ['i', 1]);
    fake.params.set(`/ch/${ch}/gate/thr`, ['f', thr]);
    fake.params.set(`/ch/${ch}/gate/att`, ['f', att]);
  }
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const { findings } = await checkConsole(wing, snap);
  const addrs = findings.flatMap((f) => f.changes.map((c) => c.address));
  assert.equal(new Set(addrs).size, addrs.length, `duplicate targets: ${addrs.join(', ')}`);
  const att = findings.find((f) => f.id === 'gate-timing').changes.find((c) => c.address === '/ch/10/gate/att');
  assert.equal(att.to, 1);
  assert.ok(findings.find((f) => f.id === 'split-gates').items.some((i) => i.includes('already changed by fix #2')));
  fake.params.set('/ch/10/in/conn/in', ['i', 10]);
});

test('fixes: a value the console won’t take is put back, along with everything before it', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const before = fake.params.get('/ch/1/main/2/on')[1];
  fake.params.set('/ch/9/gate/rel', ['f', 50]);
  fake.clamps.set('/ch/9/gate/rel', 100); // asks for 150, console stops at 100
  const plan = [
    { address: '/ch/1/main/2/on', label: 'Ch 1 sub', type: 'i', from: before, to: 0, fromText: 'on', toText: 'off' },
    { address: '/ch/9/gate/rel', label: 'Ch 9 release', type: 'f', from: 50, to: 150, fromText: '50', toText: '150' },
  ];
  const res = await applyChanges(wing, snap, plan);
  fake.clamps.clear();
  assert.equal(res.ok, false);
  assert.match(res.error, /Everything was put back/);
  assert.equal(fake.params.get('/ch/1/main/2/on')[1], before);
  assert.equal(fake.params.get('/ch/9/gate/rel')[1], 50, 'the clamped setting itself must be restored');
});

test('fixes: undo with the console unreachable keeps the changes for a retry', async () => {
  const dead = new WingClient();
  await dead.start();
  dead.setHost('127.0.0.2');
  const res = await undoChanges(dead, [{ address: '/ch/1/main/2/on', label: 'x', type: 'i', from: 1, to: 0 }]);
  dead.close();
  assert.equal(res.restored.length, 0);
  assert.equal(res.failed.length, 1);
  assert.equal(res.skipped.length, 0);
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
  const { findings } = await checkConsole(wing, snap);
  assert.ok(findings.find((f) => f.id === 'hidden-names').items.some((i) => i.includes('hidden own name is Old Name')));
  for (const k of ['clink', '$name']) fake.params.delete(`/ch/14/${k}`);
  fake.params.set('/ch/14/name', ['s', 'OH L']);
});

test('an offline copy replays the console exactly', async () => {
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
    fake = await startFakeWing({ host: '127.0.0.1' });
  }
});

test('unreachable console gives a clear error', async () => {
  const w = new WingClient();
  await w.start();
  w.setHost('127.0.0.2');
  await assert.rejects(readConsole(w), /No reply from a WING/);
  w.close();
});
