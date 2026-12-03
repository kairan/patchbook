import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeConsole } from '#wing/fake-wing.js';
import { createTrackNames } from './names.js';

test('track names: noted when the WING’s USB stick starts recording, by file, and the card’s still work', async () => {
  const sim = await fakeConsole();
  try {
    const store = { data: { settings: {} }, save() {} };
    const names = createTrackNames({ store, wing: sim.wing, online: () => true, snapshot: async () => ({ sources: {} }) });
    const press = (address, value) => sim.fake.recorder.set(address, value); // the simulator only; nothing is sent

    await names.noteRecorder(); // everything stopped
    press('/rec/$action', 'REC');
    await names.noteRecorder();
    const [usb] = store.data.recordings;
    assert.equal(usb.card, 'usb');
    assert.equal(usb.file, 'REC001.WAV'); // the console gives a path; the name is kept
    assert.equal(usb.tracks.length, 2); // the stick records 2 tracks here (/rec/channels)
    assert.equal(usb.stop, null);
    assert.equal(store.data.cardRouting.stickNames.length, 4);

    press('/rec/$action', 'PAUSE');
    await names.noteRecorder();
    press('/rec/$action', 'REC');
    await names.noteRecorder();
    assert.equal(store.data.recordings.length, 1, 'a pause goes on in the same take');
    press('/rec/$action', 'STOP');
    await names.noteRecorder();
    assert.ok(usb.stop);

    press('/cards/wlive/1/$ctl/control', 'REC');
    await names.noteRecorder();
    assert.equal(store.data.recordings[0].card, 1);
    assert.equal(store.data.recordings[0].tracks.length, 32);

    // A split of that file gets the names noted for it.
    const p = (n) => String(n).padStart(2, '0');
    const d = new Date(usb.start);
    const session = { recorder: 'usb', file: 'REC001.WAV', seconds: 5, start: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` };
    const n = await names.splitNames(session);
    assert.equal(n.from, 'recording');
    assert.equal(n.at, usb.start);
  } finally { sim.close(); }
});

test('track names: the stick’s takes, also when Patchbook starts mid-take or misses an answer', async () => {
  const store = { data: { settings: {} }, save() {} };
  const names = createTrackNames({ store, wing: null, online: () => true, snapshot: async () => null });
  const src = (name) => [{ track: 1, name, src: { grp: 'A', in: 1 } }, { track: 2, name: '', off: true, src: { grp: 'OFF', in: null } }];
  // What the Recording tab hands over (a recorder read it just made).
  const model = (usb, file = '', name = 'PASTOR') => ({ cards: [{ state: 'STOP', sources: [] }, { state: 'STOP', sources: [] }], stick: { state: usb, file, sources: src(name).map((x) => ({ ...x, recorded: true })) } });
  const usbCaps = () => store.data.recordings.filter((c) => c.card === 'usb');

  // First seen paused (started before Patchbook): noted then, as joined; resuming is the same take.
  await names.noteRecorder(model('PAUSE', '/R/REC001.WAV'));
  await names.noteRecorder(model('REC', '/R/REC001.WAV'));
  assert.equal(usbCaps().length, 1);
  assert.equal(usbCaps()[0].joined, true);
  assert.equal(usbCaps()[0].file, 'REC001.WAV');

  // A poll with no answer changes nothing; the take goes on.
  await names.noteRecorder(model(null, ''));
  await names.noteRecorder(model('REC', '/R/REC001.WAV'));
  assert.equal(usbCaps().length, 1);

  // An error on the stick ends the take; a later STOP doesn't touch it again.
  await names.noteRecorder(model('ERROR'));
  const ended = usbCaps()[0].stop;
  assert.ok(ended);
  await names.noteRecorder(model('STOP'));
  assert.equal(usbCaps()[0].stop, ended);

  // The same file name again later that day: each recording gets the take that started closest to it.
  await names.noteRecorder(model('REC', '/R/REC001.WAV', 'CORAL'));
  assert.equal(usbCaps().length, 2);
  const local = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  const morning = new Date(Date.now() - 5 * 3600e3);
  usbCaps()[1].start = morning.toISOString();
  assert.equal((await names.splitNames({ recorder: 'usb', file: 'rec001.wav', seconds: 60, start: local(morning) })).tracks[0].name, 'PASTOR');
  assert.equal((await names.splitNames({ recorder: 'usb', file: 'REC001.WAV', seconds: 60, start: local(new Date()) })).tracks[0].name, 'CORAL');

  // The same file name after a restart is a new take: an earlier run left the morning one open.
  const fresh = createTrackNames({ store, wing: null, online: () => true, snapshot: async () => null });
  store.data.recordings = [{ start: morning.toISOString(), stop: null, card: 'usb', file: 'REC001.WAV', tracks: [{ track: 1, name: 'MORNING' }] }];
  await fresh.noteRecorder(model('REC', '/R/REC001.WAV', 'EVENING'));
  await fresh.noteRecorder(model('STOP'));
  assert.deepEqual(usbCaps().map((c) => [c.tracks[0].name, !!c.stop]), [['EVENING', true], ['MORNING', false]]);

  // A stop and a new start between two looks (or hidden by a missed answer): the take's time fell back.
  const timed = (state, ms, name, f = '/R/REC009.WAV') => { const x = model(state, f, name); x.stick.elapsedS = ms == null ? null : ms / 1000; return x; };
  const take = () => usbCaps()[0];
  await fresh.noteRecorder(timed('REC', 600e3, 'FIRST'));
  await fresh.noteRecorder(timed('REC', null, 'FIRST')); // no time this once: the last one is kept
  await fresh.noteRecorder(timed('REC', 900e3, 'FIRST'));
  await fresh.noteRecorder(timed('PAUSE', 0, 'FIRST')); // a pause may show 0
  await fresh.noteRecorder(timed('REC', 905e3, 'FIRST'));
  assert.equal(take().tracks[0].name, 'FIRST', 'one take through a missed time and a pause');
  const first = take();
  await fresh.noteRecorder(timed('REC', 20e3, 'SECOND'));
  assert.equal(take().tracks[0].name, 'SECOND');
  assert.ok(first.stop, 'the take that ended between two looks is closed');

  // NEW FILE: the time starts again in the new file, and it's still the same take, with its names.
  await fresh.noteRecorder(timed('REC', 1e3, 'OTHER', '/R/REC010.WAV'));
  assert.equal(take().file, 'REC010.WAV');
  assert.equal(take().tracks[0].name, 'SECOND');
  assert.equal(take().joined, false);
  assert.ok(usbCaps()[1].stop);

  // Routing without the console's source names: no made-up names, known ones kept, tried again later.
  const R = (crd, rec = 'A') => ({ '/io/out/CRD/1/in': 1, '/io/out/CRD/1/grp': crd, '/io/out/REC/1/in': 1, '/io/out/REC/1/grp': rec });
  const known = { names: [{ track: 1, name: 'BUMBO' }], stickNames: [{ track: 1, name: 'MAIN L' }] };
  store.data.cardRouting = { at: 'x', v: R('A'), ...known };
  await names.rememberRouting({ ...R('A'), '/io/out/CRD/1/grp': 'A' }, 'y'); // same routing, answers in another order
  assert.equal(store.data.cardRouting.at, 'y');
  assert.equal(store.data.cardRouting.names[0].name, 'BUMBO');
  await names.rememberRouting(R('B'), 'z'); // the card's routing changed
  assert.equal(store.data.cardRouting.names, null);
  assert.equal(store.data.cardRouting.stickNames[0].name, 'MAIN L', 'the stick’s routing didn’t change');
  assert.equal(store.data.cardRouting.at, 'y', 'tried again later');
  // A missed answer isn't a routing: that recorder keeps what was known.
  store.data.cardRouting = { at: 'x', v: R('A'), ...known };
  await names.rememberRouting({ ...R('A'), '/io/out/CRD/1/in': null }, 'w');
  assert.equal(store.data.cardRouting.names[0].name, 'BUMBO');
  assert.equal(store.data.cardRouting.v['/io/out/CRD/1/in'], 1);
  // A record from before the stick was read (only the card's routing) keeps its card names.
  store.data.cardRouting = { at: 'x', v: { '/io/out/CRD/1/grp': 'A', '/io/out/CRD/1/in': 1 }, names: known.names };
  await names.rememberRouting(R('A'), 'v');
  assert.equal(store.data.cardRouting.names[0].name, 'BUMBO');
  assert.equal(store.data.cardRouting.stickNames, null);
});
