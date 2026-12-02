import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WingClient } from '#wing/wing.js';
import { readConsole } from '#wing/patch.js';
import { fakeConsole } from '#wing/fake-wing.js';
import { checkConsole, applyChanges, undoChanges } from './fixes.js';

let fake, wing, sim;
before(async () => { sim = await fakeConsole(); ({ fake, wing } = sim); });
after(() => sim.close());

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

test('fixes: a channel linked to its source lists its hidden own name', async () => {
  fake.params.set('/ch/14/clink', ['i', 1]);
  fake.params.set('/ch/14/$name', ['s', 'OH L']);
  fake.params.set('/ch/14/name', ['s', 'Old Name']);
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const { findings } = await checkConsole(wing, snap);
  assert.ok(findings.find((f) => f.id === 'hidden-names').items.some((i) => i.includes('hidden own name is Old Name')));
  for (const k of ['clink', '$name']) fake.params.delete(`/ch/14/${k}`);
  fake.params.set('/ch/14/name', ['s', 'OH L']);
});
