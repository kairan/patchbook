import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { identityPlan, normalizePlan, moveSlot, planSteps, planIsEmpty } from './plan.js';
import { mixModel } from './mix.js';
import { readConsole } from '#wing/patch.js';
import { fakeConsole } from '#wing/fake-wing.js';

let fake, wing, sim;
before(async () => { sim = await fakeConsole(); ({ fake, wing } = sim); });
after(() => sim.close());

test('re-patch planner: cables, channels to repoint, 48V, gain and stereo pairs', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const mix = mixModel(snap);
  assert.equal(Number(snap.sources['A/1'].color), 9); // the input's own colour, as in Routing → Inputs
  const id = identityPlan();
  assert.ok(planIsEmpty(planSteps(id, snap, mix)));

  // Swap Pastor (input 1, 48V) with EGtr (input 20, no 48V).
  let s = planSteps(moveSlot(id, 0, 19), snap, mix);
  assert.deepEqual(s.cables.map((c) => [c.name, c.from, c.to]), [['EGtr', 20, 1], ['Pastor', 1, 20]]);
  assert.ok(s.channels.some((c) => c.label === 'Ch 1' && c.from === 'S32 1' && c.to === 'S32 20' && !c.alt));
  assert.deepEqual([s.phantomOn.map((x) => x.n), s.phantomOff.map((x) => x.n)], [[20], [1]]); // 48V stays with the input number
  assert.deepEqual(s.gains.map((g) => [g.n, g.gain, g.now]), [[1, 35, 27], [20, 27, 35]]);
  assert.equal(s.stereoProblems.length, 0);

  // Pushing everything one input along puts Keys L/R (17/18) on 18/19: not a stereo pair any more.
  let p = moveSlot(id, 31, 0, 'insert');
  s = planSteps(p, snap, mix);
  assert.deepEqual(s.stereoProblems.map((x) => [x.l, x.r]), [[18, 19]]);
  assert.ok(s.channels.find((c) => c.label === 'Ch 17' && !c.alt).broken);
  // One more along: 19/20 is a pair again, and the desk's stereo setting moves with it.
  p = moveSlot(p, 31, 0, 'insert');
  s = planSteps(p, snap, mix);
  assert.equal(s.stereoProblems.length, 0);
  assert.deepEqual(s.modes.filter((m) => m.stereo).map((m) => m.n), [19, 20]);
  assert.deepEqual(s.modes.filter((m) => !m.stereo).map((m) => m.n), [17, 18]);

  // Taking a cable out: nothing moves for it, and the channels that used it are listed to sort out.
  const out = identityPlan().map((x) => (x.from === 1 ? { ...x, removed: true } : x));
  s = planSteps(normalizePlan(out), snap, mix);
  assert.deepEqual(s.unplugged.map((c) => [c.name, c.from]), [['Pastor', 1]]);
  assert.ok(s.orphans.some((c) => c.label === 'Ch 1' && c.from === 'S32 1'));
  assert.deepEqual(s.phantomOff.map((x) => x.n), [1]);
  assert.equal(s.cables.length, 0);

  // A plan can't use an input twice or lose one.
  assert.deepEqual(normalizePlan(p), p);
  assert.equal(normalizePlan(id.map((x, i) => (i === 1 ? { from: 1, name: null } : x))), null);
  assert.equal(normalizePlan(id.slice(1)), null);
});
