import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readConsole } from '#wing/patch.js';
import { fakeConsole } from '#wing/fake-wing.js';
import { readRecorder, recorderModel } from '#wing/recorder.js';
import { recorderAction } from './recorder.js';

let fake, wing, sim;
before(async () => { sim = await fakeConsole(); ({ fake, wing } = sim); });
after(() => sim.close());

test('recorders: status, track sources and buttons that only press from the right state', async () => {
  const snap = await readConsole(wing, { stageboxPort: 'A' });
  const r = await readRecorder(wing);
  const m = recorderModel(r.v, r.v, snap);
  assert.equal(m.hasCard, true);
  assert.equal(m.cards[0].sd, 'READY');
  assert.equal(m.cards[1].sd, 'NONE');
  assert.deepEqual([m.cards[0].sources[0].label, m.cards[0].sources[0].feeds[0]], ['S32 1', 'Ch 1 Pastor']);
  assert.deepEqual(m.stick.sources.slice(0, 2).map((s) => [s.label, s.name]), [['Main 1 L', 'PA'], ['Main 1 R', 'PA']]);
  assert.ok(m.warnings.some((w) => /nothing is plugged into/.test(w.text)));

  // A stale screen (the desk was used meanwhile) or a button that makes no sense sends nothing.
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'STOP', seen: 'REC' })).code, 409);
  assert.equal(fake.recorder.cards[0].state, 'STOP');
  assert.equal((await recorderAction(wing, { target: 'sd2', action: 'REC', seen: 'STOP' })).ok, false); // no card
  // Without the state the user saw, nothing is sent.
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'REC' })).code, 400);
  assert.equal(fake.recorder.cards[0].state, 'STOP');
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'PLAY' })).code, 400); // never plays back

  assert.deepEqual(await recorderAction(wing, { target: 'sd1', action: 'REC', seen: 'STOP' }), { ok: true, before: 'STOP', after: 'REC' });
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'MARKER', seen: 'REC' })).ok, true);
  assert.equal(fake.recorder.cards[0].markers, 1);
  // Resume a paused session even if the card no longer reports READY; a new recording needs READY.
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'PPAUSE', seen: 'REC' })).after, 'PPAUSE');
  fake.recorder.cards[0].sd = 'PROTECT';
  try {
    assert.equal((await recorderAction(wing, { target: 'sd1', action: 'REC', seen: 'PPAUSE' })).after, 'REC');
  } finally { fake.recorder.cards[0].sd = 'READY'; }
  assert.equal((await recorderAction(wing, { target: 'sd1', action: 'STOP', seen: 'REC' })).after, 'STOP');
  fake.recorder.cards[0].sd = 'PROTECT';
  try {
    assert.equal((await recorderAction(wing, { target: 'sd1', action: 'REC', seen: 'STOP' })).code, 409);
  } finally { fake.recorder.cards[0].sd = 'READY'; }
  assert.equal((await recorderAction(wing, { target: 'stick', action: 'REC', seen: 'STOP' })).after, 'REC');
  assert.equal((await recorderAction(wing, { target: 'stick', action: 'STOP', seen: 'REC' })).after, 'STOP');

  // If Record/Stop would switch channel inputs (to ALT, or back to main), Patchbook refuses to press it.
  for (const auto_rec of ['ALT', 'MAIN']) {
    Object.assign(fake.recorder, { autoin: '1', auto_rec });
    try {
      const res = await recorderAction(wing, { target: 'sd1', action: 'REC', seen: 'STOP' });
      assert.equal(res.code, 409, auto_rec);
      assert.equal(fake.recorder.cards[0].state, 'STOP');
    } finally {
      Object.assign(fake.recorder, { autoin: 'OFF', auto_rec: 'KEEP' });
    }
  }

  // Cards linked on the desk after the page was drawn: a card 2 button sends nothing.
  Object.assign(fake.recorder, { sdlink: 'PAR' });
  try {
    assert.equal((await recorderAction(wing, { target: 'sd2', action: 'REC', seen: 'STOP' })).code, 409);
    assert.equal(fake.recorder.cards[0].state, 'STOP');
  } finally {
    Object.assign(fake.recorder, { sdlink: 'IND' });
  }
});
