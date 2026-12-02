import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readConsole } from '#wing/patch.js';
import { fakeConsole } from '#wing/fake-wing.js';
import { readRecorder, recorderModel, recorderAction, cardInputRisk } from './recorder.js';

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

test('recorders: the page and the server read the WING-LIVE auto input setting the same way', () => {
  const C = '/cards/wlive';
  const base = { '/cards/$type': 'WLIVE', [`${C}/1/$stat/sdstate`]: 'READY', [`${C}/1/$stat/state`]: 'STOP' };
  const cases = [
    [{ [`${C}/autoin`]: 'OFF' }, null],
    [{ [`${C}/autoin`]: '1', [`${C}/auto_rec`]: 'KEEP', [`${C}/auto_stop`]: 'KEEP' }, null],
    [{ [`${C}/autoin`]: '1', [`${C}/auto_rec`]: 'ALT', [`${C}/auto_stop`]: 'KEEP' }, 'ALT'],
    [{ [`${C}/auto_rec`]: 'KEEP', [`${C}/auto_stop`]: 'KEEP' }, null], // autoin didn't answer, but nothing switches
    [{ [`${C}/auto_rec`]: 'ALT' }, 'ALT'],
    [{}, 'UNKNOWN'], // none of the three answered
    [{ [`${C}/autoin`]: '1', [`${C}/auto_rec`]: 'MAIN', [`${C}/auto_stop`]: 'KEEP' }, 'MAIN'], // would take channels off their ALT input
    [{ [`${C}/autoin`]: '1', [`${C}/auto_rec`]: 2, [`${C}/auto_stop`]: 'KEEP' }, 'UNKNOWN'], // a value Patchbook doesn't know is never taken as safe
    [{ [`${C}/autoin`]: '1', [`${C}/auto_rec`]: 'alt', [`${C}/auto_stop`]: 'KEEP' }, 'UNKNOWN'],
    [{ [`${C}/autoin`]: '1', [`${C}/auto_stop`]: 'KEEP' }, 'UNKNOWN'],
  ];
  for (const [v, risk] of cases) {
    assert.equal(cardInputRisk({ ...base, ...v }), risk);
    const m = recorderModel({ ...base, ...v }, {}, null);
    assert.equal(m.cardBlocked, !!risk);
    assert.equal(m.warnings.some((w) => /ALT/.test(w.text)), !!risk);
  }
});

test('recorders: the main mix on an empty card 2 doesn’t count as recorded', () => {
  const C = '/cards/wlive';
  const v = { '/cards/$type': 'WLIVE', [`${C}/sdlink`]: 'IND', [`${C}/autoin`]: 'OFF', [`${C}/1/$stat/sdstate`]: 'READY', [`${C}/2/$stat/sdstate`]: 'NONE',
    '/io/out/CRD/1/grp': 'A', '/io/out/CRD/1/in': 1, '/io/out/CRD/33/grp': 'MAIN', '/io/out/CRD/33/in': 1 };
  const noMain = (x) => recorderModel(x, {}, null).warnings.some((w) => /not the main mix/.test(w.text));
  assert.equal(noMain(v), true);
  assert.equal(noMain({ ...v, [`${C}/2/$stat/sdstate`]: 'READY' }), false);
  assert.equal(noMain({ ...v, '/io/out/CRD/1/grp': 'OFF' }), false); // card 1 records nothing at all: the "no source" warning says it
});
