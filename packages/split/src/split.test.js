import { test } from 'node:test';
import assert from 'node:assert/strict';

test('split tracks: reads a WING-LIVE card, copies, checks and splits into one WAV per track', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { findCards, listSessions, processSession, fatTime, trackFileName, sessionFolderName } = await import('./split.js');
  const { namesFromSources, matchCapture, estimateSeconds } = await import('./jobs.js');

  // A pretend card: one recording of 4 tracks in two pieces, 32-bit samples with the low byte unused.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-card-'));
  const id = '5D7653BA'; // 2026-11-22 10:29:52
  const dir = path.join(root, 'WINGLIVE', 'X_LIVE', id);
  fs.mkdirSync(dir, { recursive: true });
  const CH = 4, RATE = 48000;
  const piece = (frames, startFrame) => {
    const data = Buffer.alloc(frames * CH * 4);
    for (let f = 0; f < frames; f++) for (let c = 0; c < CH; c++) {
      const v = c === 2 ? 0 : ((startFrame + f) * (c + 1)) % 100000 - 50000; // track 3 silent
      data.writeInt32LE(v * 256, (f * CH + c) * 4); // 24-bit value in the top three bytes
    }
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(CH, 22);
    h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * CH * 4, 28); h.writeUInt16LE(CH * 4, 32); h.writeUInt16LE(32, 34);
    h.write('data', 36); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
  };
  fs.writeFileSync(path.join(dir, '00000001.WAV'), piece(30000, 0));
  fs.writeFileSync(path.join(dir, '00000002.WAV'), piece(18000, 30000));
  const log = Buffer.alloc(2048);
  [parseInt(id, 16), CH, RATE, parseInt(id, 16), 2, 1, 48000, 30000 * CH, 18000 * CH].forEach((w, i) => log.writeUInt32LE(w, i * 4));
  log.writeUInt32LE(24000, 0x41c); // a marker half a second in
  fs.writeFileSync(path.join(dir, 'SE_LOG.BIN'), log);

  assert.equal(fatTime(parseInt(id, 16)), '2026-11-22T10:29:52');
  assert.deepEqual(findCards([root]).map((c) => c.name), ['WINGLIVE']);
  const [s] = listSessions(path.join(root, 'WINGLIVE'));
  assert.equal(s.start, '2026-11-22T10:29:52');
  assert.equal(s.frames, 48000);
  assert.equal(s.seconds, 1);
  assert.deepEqual(s.markers, [0.5]);
  assert.equal(sessionFolderName(s), '2026-11-22 10h29 (1 min)');
  assert.equal(trackFileName(17, 'PAD/VS'), '17 PAD-VS.wav');

  const out = path.join(root, 'out', sessionFolderName(s));
  const phases = new Set();
  const r = processSession({ session: s, outDir: out, verify: true, tracks: [{ track: 1, name: 'BUMBO' }, { track: 3, name: 'CAIXA' }, { track: 4, name: '' }] }, (p) => phases.add(p.phase));
  assert.deepEqual([...phases], ['copy', 'verify', 'split']);
  assert.equal(r.verified, true);
  assert.equal(r.bits, 24);
  assert.equal(r.lowBitsLost, 0);
  assert.deepEqual(fs.readdirSync(out).sort(), ['01 BUMBO.wav', '03 CAIXA.wav', '04.wav', 'original']);
  // The originals are copied exactly.
  for (const f of ['00000001.WAV', '00000002.WAV', 'SE_LOG.BIN']) assert.ok(fs.readFileSync(path.join(out, 'original', f)).equals(fs.readFileSync(path.join(dir, f))));
  // Each track file holds that channel's samples, across both pieces, as 24-bit mono.
  const wav = fs.readFileSync(path.join(out, '04.wav'));
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readUInt32LE(40), 48000 * 3);
  for (const f of [0, 29999, 30000, 47999]) assert.equal(wav.readIntLE(44 + f * 3, 3), (f * 4) % 100000 - 50000);
  assert.equal(r.tracks.find((x) => x.track === 3).peakDb, null); // silent
  // It never overwrites: the same folder again is refused.
  assert.throws(() => processSession({ session: s, outDir: out, tracks: [{ track: 1, name: 'BUMBO' }] }));

  // Names: a stereo pair sharing one name becomes L / R.
  const names = namesFromSources([
    { track: 1, name: 'BUMBO', src: { grp: 'A', in: 1 } },
    { track: 2, name: 'TECLAS', src: { grp: 'A', in: 13 } }, { track: 3, name: 'TECLAS', src: { grp: 'A', in: 14 } },
    { track: 4, name: '', label: 'Off', off: true, src: { grp: 'OFF', in: 1 } },
  ]);
  assert.deepEqual(names.map((x) => x.name), ['BUMBO', 'TECLAS L', 'TECLAS R', '']);
  // The names noted when recording started are found by time, or by length if the console clock is off.
  const local = (iso) => new Date(iso).toISOString();
  const caps = [
    { start: local('2026-11-22T09:00:00'), stop: local('2026-11-22T09:30:00'), card: 1, tracks: [] },
    { start: local('2026-11-22T10:30:05'), stop: null, card: 1, tracks: [{ track: 1, name: 'RIGHT' }] },
  ];
  assert.equal(matchCapture(s, caps).tracks[0].name, 'RIGHT');
  const long = { ...s, start: '2026-11-22T13:00:00', seconds: 1800 }; // console clock 4 h off
  assert.equal(matchCapture(long, caps), caps[0]);
  assert.equal(matchCapture({ ...s, start: '2026-11-23T10:00:00' }, caps), null);
  assert.ok(estimateSeconds(85e6, true) > estimateSeconds(85e6, false));
  fs.rmSync(root, { recursive: true, force: true });
});

test('split tracks: recordings already copied to the computer are found and split where they are', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { sessionDirs, listSessions, processSession } = await import('./split.js');
  const { phasesFor, estimateSeconds } = await import('./jobs.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-copied-'));
  const wav = (ch, frames) => {
    const data = Buffer.alloc(frames * ch * 4);
    for (let i = 0; i < frames * ch; i++) data.writeInt32LE(((i % 97) - 48) * 65536, i * 4);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(ch, 22);
    h.writeUInt32LE(48000, 24); h.writeUInt32LE(48000 * ch * 4, 28); h.writeUInt16LE(ch * 4, 32); h.writeUInt16LE(32, 34);
    h.write('data', 36); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
  };
  // Three ways the files may have been copied: the whole X_LIVE folder, loose session folders, one session.
  const mk = (dir) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, '00000001.WAV'), wav(2, 1000)); return dir; };
  mk(path.join(root, 'whole', 'X_LIVE', '5D7653BA'));
  mk(path.join(root, 'loose', '5D7653BA'));
  mk(path.join(root, 'loose', '5D7658D3'));
  fs.mkdirSync(path.join(root, 'loose', 'already split')); // a folder with no card audio is skipped
  fs.writeFileSync(path.join(root, 'loose', 'already split', '01 BUMBO.wav'), wav(1, 10));
  const one = mk(path.join(root, 'one', '5D74A5EA'));
  assert.deepEqual(sessionDirs(path.join(root, 'whole')).map((x) => x.id), ['5D7653BA']);
  assert.deepEqual(sessionDirs(path.join(root, 'loose')).map((x) => x.id).sort(), ['5D7653BA', '5D7658D3']);
  assert.deepEqual(sessionDirs(one).map((x) => x.id), ['5D74A5EA']);
  assert.deepEqual(sessionDirs(path.join(root, 'nothing-here')), []);

  const [s] = listSessions(one);
  const before = fs.readdirSync(one);
  const out = path.join(root, 'out', 'x');
  fs.mkdirSync(path.dirname(out));
  const phases = new Set();
  const r = processSession({ session: s, outDir: out, copy: false, verify: true, tracks: [{ track: 2, name: 'R' }] }, (p) => phases.add(p.phase));
  assert.deepEqual([...phases], ['split']); // no copy, so no check either
  assert.equal(r.copied, false);
  assert.deepEqual(fs.readdirSync(out), ['02 R.wav']);
  assert.deepEqual(fs.readdirSync(one), before); // the source folder is left as it was
  assert.deepEqual(phasesFor(false, true), ['split']);
  assert.ok(estimateSeconds(1e9, false, undefined, false) < estimateSeconds(1e9, false));
  fs.rmSync(root, { recursive: true, force: true });
});

test('split tracks: reads recordings from the WING’s USB stick recorder, and names them', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { findCards, findSticks, listSessions, processSession } = await import('./split.js');
  const { createTrackNames } = await import('./names.js');

  // A pretend stick: a 4-track 24-bit take in the REC PATH folder, plus what else a stick holds.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-stick-'));
  const stick = path.join(root, 'STICK');
  const wav = (ch, bits, frames, value) => {
    const b = bits / 8;
    const data = Buffer.alloc(frames * ch * b);
    for (let f = 0; f < frames; f++) for (let c = 0; c < ch; c++) data.writeIntLE(value(f, c), (f * ch + c) * b, b);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(ch, 22);
    h.writeUInt32LE(48000, 24); h.writeUInt32LE(48000 * ch * b, 28); h.writeUInt16LE(ch * b, 32); h.writeUInt16LE(bits, 34);
    h.write('data', 36); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
  };
  fs.mkdirSync(path.join(stick, 'RECORDINGS'), { recursive: true });
  const take = path.join(stick, 'RECORDINGS', 'REC001.WAV');
  fs.writeFileSync(take, wav(4, 24, 48000, (f, c) => (c + 1) * 1000 + (f % 100)));
  const when = new Date(2026, 10, 29, 10, 0, 1); // ends 1 s after 10:00:00, the console's clock
  fs.utimesSync(take, when, when);
  fs.writeFileSync(path.join(stick, 'RECORDINGS', '._REC001.WAV'), 'Mac junk');
  fs.writeFileSync(path.join(stick, 'mono.wav'), wav(1, 16, 100, () => 0)); // not a recorder file
  fs.mkdirSync(path.join(stick, 'a', 'b', 'c'), { recursive: true });
  fs.writeFileSync(path.join(stick, 'a', 'b', 'c', 'deep.wav'), wav(2, 16, 100, () => 0)); // too deep to look
  fs.mkdirSync(path.join(root, 'EMPTY'));

  assert.deepEqual(findCards([root]), []);
  assert.deepEqual(findSticks([root]), [], 'only disks: these pretend sticks are folders on the computer’s own disk');
  assert.deepEqual(findSticks([root], [], { anyFolder: true }).map((x) => x.name), ['STICK']);
  assert.deepEqual(findSticks([root], [stick], { anyFolder: true }), [], 'a disk already listed as a card is not listed again');
  const [s] = listSessions(stick);
  assert.equal(listSessions(stick).length, 1);
  assert.equal(s.id, 'RECORDINGS/REC001.WAV');
  assert.equal(s.recorder, 'usb');
  assert.equal(s.file, 'REC001.WAV');
  assert.equal(s.start, '2026-11-29T10:00:00');
  assert.equal(s.channels, 4);
  assert.equal(s.seconds, 1);

  // Copied off the stick, then split: 24-bit mono files with each track's samples.
  const out = path.join(root, 'out', 'take');
  const r = processSession({ session: s, outDir: out, tracks: [{ track: 2, name: 'VOZ' }, { track: 4, name: '' }] });
  assert.equal(r.bits, 24);
  assert.deepEqual(fs.readdirSync(out).sort(), ['02 VOZ.wav', '04.wav', 'original']);
  assert.ok(fs.readFileSync(path.join(out, 'original', 'REC001.WAV')).equals(fs.readFileSync(take)));
  const voz = fs.readFileSync(path.join(out, '02 VOZ.wav'));
  assert.equal(voz.readUInt16LE(22), 1);
  assert.equal(voz.readIntLE(44 + 3 * 7, 3), 2000 + 7);
  assert.equal(voz.length, 44 + 48000 * 3);

  // Names: noted for this file when the stick started recording; else the stick's routing as last read.
  const data = { recordings: [], cardRouting: { at: '2026-11-29T09:00:00.000Z', names: [{ track: 1, name: 'CARD 1' }], stickNames: [{ track: 1, name: 'MAIN L' }, { track: 2, name: 'MAIN R' }] } };
  const store = { data, save() {} };
  const names = createTrackNames({ store, wing: null, online: () => false, snapshot: async () => null });
  assert.deepEqual((await names.splitNames(s)).tracks.map((x) => x.name), ['MAIN L', 'MAIN R']);
  data.recordings.push({ start: new Date(2026, 10, 29, 9, 59, 58).toISOString(), stop: null, card: 'usb', file: 'rec001.wav', tracks: [{ track: 1, name: 'PASTOR' }] });
  const n = await names.splitNames(s);
  assert.equal(n.from, 'recording');
  assert.deepEqual(n.tracks.map((x) => x.name), ['PASTOR']);


  // A WAV whose audio comes after a big chunk (over 64 KB) is still read.
  const junk = Buffer.alloc(70000 + 8);
  junk.write('JUNK', 0); junk.writeUInt32LE(70000, 4);
  const plain = wav(2, 16, 4800, () => 1);
  const padded = Buffer.concat([plain.subarray(0, 12), junk, plain.subarray(12)]);
  padded.writeUInt32LE(padded.length - 8, 4);
  fs.writeFileSync(path.join(stick, 'RECORDINGS', 'REC002.WAV'), padded);
  // A copy stamps its creation and last write together: the start is its last write less its length.
  const copied = listSessions(stick).find((x) => x.file === 'REC002.WAV');
  assert.equal(copied.seconds, 0.1);
  const mtime = fs.statSync(path.join(stick, 'RECORDINGS', 'REC002.WAV')).mtimeMs;
  assert.ok(Math.abs(new Date(copied.start).getTime() - (mtime - 100)) < 1000, copied.start);

  // A split saved on the stick's own disk keeps a copy in "original": that isn't another recording.
  fs.mkdirSync(path.join(stick, 'Take', 'original'), { recursive: true });
  fs.copyFileSync(take, path.join(stick, 'Take', 'original', 'REC001.WAV'));
  assert.deepEqual(listSessions(stick).map((x) => x.id).sort(), ['RECORDINGS/REC001.WAV', 'RECORDINGS/REC002.WAV']);

  // 8-digit names alone don't make a WING-LIVE recording: without SE_LOG.BIN, a session folder name or
  // 32-bit samples, each such file is a take of its own, and nothing below it is hidden.
  fs.writeFileSync(path.join(stick, '00000001.WAV'), wav(2, 16, 100, () => 0));
  fs.mkdirSync(path.join(stick, 'Sunday'));
  fs.writeFileSync(path.join(stick, 'Sunday', '00000001.WAV'), wav(4, 24, 100, () => 0));
  fs.writeFileSync(path.join(stick, 'Sunday', '00000002.WAV'), wav(2, 16, 100, () => 0));
  const all = listSessions(stick);
  assert.deepEqual(all.map((x) => x.id).sort(), ['00000001.WAV', 'RECORDINGS/REC001.WAV', 'RECORDINGS/REC002.WAV', 'Sunday/00000001.WAV', 'Sunday/00000002.WAV']);
  assert.ok(all.every((x) => x.recorder === 'usb' && !x.error));

  // A file that couldn't be read once (a stick still mounting) is read again next time.
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const later = path.join(stick, 'RECORDINGS', 'REC003.WAV');
    fs.writeFileSync(later, wav(2, 24, 4800, () => 3));
    fs.chmodSync(later, 0);
    assert.ok(!listSessions(stick).some((x) => x.file === 'REC003.WAV'));
    fs.chmodSync(later, 0o644);
    assert.ok(listSessions(stick).some((x) => x.file === 'REC003.WAV'));
  }
  fs.rmSync(root, { recursive: true, force: true });
});
