import { test } from 'node:test';
import assert from 'node:assert/strict';

test('join tracks: MAIN L + MAIN R copied exactly, + SUB mixed in float and kept under 0 dBFS', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { folderTracks, defaultSide, defaultJoinName, joinFileName, joinPlan, joinTracks, JoinJobs } = await import('./join.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-join-'));
  const frames = 300001; // more than one block of the joiner (2^18 frames)
  const mono24 = (fn) => {
    const data = Buffer.alloc(frames * 3);
    for (let i = 0; i < frames; i++) data.writeIntLE(fn(i), i * 3, 3);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(48000, 24); h.writeUInt32LE(48000 * 3, 28); h.writeUInt16LE(3, 32); h.writeUInt16LE(24, 34);
    h.write('data', 36); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
  };
  const FULL = 8388607;
  fs.writeFileSync(path.join(root, '29 MAIN L.wav'), mono24((i) => (i % 2 ? FULL : -FULL))); // full scale
  fs.writeFileSync(path.join(root, '30 MAIN R.wav'), mono24((i) => (i % 100) * 1000 - 50000));
  fs.writeFileSync(path.join(root, '31 SUB.wav'), mono24((i) => (i % 2 ? FULL >> 1 : -(FULL >> 1))));
  fs.writeFileSync(path.join(root, 'notes.txt'), 'x');

  const tracks = folderTracks(root);
  assert.deepEqual(tracks.map((x) => x.name), ['29 MAIN L', '30 MAIN R', '31 SUB']);
  assert.deepEqual(tracks.map((x) => defaultSide(x.name)), ['L', 'R', 'LR']);
  assert.equal(defaultJoinName(['29 MAIN L', '30 MAIN R']), 'MAIN LR');
  assert.equal(defaultJoinName(['29 MAIN L', '30 MAIN R', '31 SUB']), 'MAIN L + MAIN R + SUB');
  const [L, R, SUB] = tracks;

  // 1. Left and right, one track each at 0 dB: the samples are copied as they are (24-bit).
  const file = joinFileName(root, 'MAIN LR');
  const phases = new Set();
  const a = joinTracks({ dir: root, file, tracks: [{ ...L, side: 'L', gainDb: 0 }, { ...R, side: 'R', gainDb: 0 }] }, (p) => phases.add(p.phase));
  assert.equal(a.exact, true);
  assert.equal(a.bits, 24);
  assert.deepEqual([...phases], ['join']);
  const out = fs.readFileSync(path.join(root, 'MAIN LR.wav'));
  assert.equal(out.readUInt16LE(22), 2); // stereo
  assert.equal(out.length, 44 + frames * 6);
  const src = (t) => fs.readFileSync(t.file).subarray(44);
  const l = src(L), r = src(R);
  for (const i of [0, 1, 12345, frames - 1]) {
    assert.ok(out.subarray(44 + i * 6, 47 + i * 6).equals(l.subarray(i * 3, i * 3 + 3)));
    assert.ok(out.subarray(47 + i * 6, 50 + i * 6).equals(r.subarray(i * 3, i * 3 + 3)));
  }
  assert.equal(joinFileName(root, 'MAIN LR'), 'MAIN LR 2.wav'); // never replaces a file
  assert.equal(folderTracks(root).length, 3); // the stereo file isn't offered as a track

  // 2. SUB in both sides: a mix, written as float; it went over 0 dBFS, so it was brought down to −0.1.
  const b = joinTracks({ dir: root, file: joinFileName(root, 'MAIN + SUB'), tracks: [{ ...L, side: 'L', gainDb: 0 }, { ...R, side: 'R', gainDb: 0 }, { ...SUB, side: 'LR', gainDb: -6 }] }, (p) => phases.add(p.phase));
  assert.equal(b.exact, false);
  assert.equal(b.float, true);
  assert.ok(b.loweredDb > 0);
  assert.ok(phases.has('level'));
  assert.equal(Math.max(...b.peakDb), -0.1);
  const m = fs.readFileSync(path.join(root, 'MAIN + SUB.wav'));
  assert.equal(m.readUInt16LE(20), 3); // IEEE float
  assert.equal(m.toString('ascii', 50, 54), 'data');
  const at = 58;
  let peak = 0;
  for (let k = 0; k < frames * 2; k++) peak = Math.max(peak, Math.abs(m.readFloatLE(at + k * 4)));
  assert.ok(peak <= 10 ** (-0.1 / 20) + 1e-6 && peak > 0.98);
  assert.ok(!fs.readdirSync(root).some((n) => n.endsWith('.part')));

  // 3. A gain on a single track per side is a mix too; the plan says so before anything is written.
  assert.equal(joinPlan([{ ...L, side: 'L', gainDb: -3 }, { ...R, side: 'R', gainDb: 0 }]).exact, false);
  assert.equal(joinPlan([{ ...SUB, side: 'LR', gainDb: 0 }]).exact, true); // the same track in both sides

  // 4. Through the job runner (worker thread), as the server does it.
  const views = [];
  const jobs = new JoinJobs({ onChange: (v) => views.push(v), translate: () => (s) => s });
  await new Promise((resolve) => {
    jobs.onChange = (v) => { views.push(v); if (!v.current && v.finished.length) resolve(); };
    jobs.start({ dir: root, name: 'MAIN LR', tracks: [{ ...L, side: 'L', gainDb: 0 }, { ...R, side: 'R', gainDb: 0 }], lang: 'en' });
  });
  assert.equal(jobs.finished[0].status, 'done', jobs.finished[0].error);
  assert.equal(jobs.finished[0].result.file, 'MAIN LR 2.wav');
  fs.rmSync(root, { recursive: true, force: true });
});
