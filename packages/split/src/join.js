// Join tracks (the Split tracks tab): puts mono WAV files from a split recording together into one
// stereo WAV, e.g. MAIN L + MAIN R, or MAIN L + MAIN R + SUB. Each track goes to the left, the right
// or both sides, at a level the user picks.
//
// When every side gets exactly one track at 0 dB (MAIN L → left, MAIN R → right) the samples are
// copied as they are, in the tracks' own format: nothing changes. Anything else is mixed and written
// as 32-bit float, and if the mix goes over 0 dBFS the whole file is lowered so it peaks at −0.1 dBFS.
//
// Only reads the tracks; writes one new file next to them (first as a hidden ".part" file, renamed
// when finished), never replacing an existing one. Nothing here talks to the console.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { msgError } from '#i18n/i18n.js';
import { wavInfo, safeName } from './split.js';

export const SIDES = ['L', 'R', 'LR'];
const CEILING = 10 ** (-0.1 / 20); // −0.1 dBFS, where a mix that went over is brought down to
const FRAMES = 1 << 18; // frames per block

/** A mono WAV this can read (PCM 16/24/32-bit or 32-bit float), with its length; else null. */
export function monoTrack(file) {
  let w;
  try { w = wavInfo(file); } catch { return null; }
  const pcm = w.format === 1 && [16, 24, 32].includes(w.bits);
  const float = w.format === 3 && w.bits === 32;
  if (w.channels !== 1 || !(pcm || float)) return null;
  const bytes = w.bits / 8;
  return { file, format: w.format, bits: w.bits, rate: w.rate, dataAt: w.dataAt, frames: Math.floor(w.dataBytes / bytes), seconds: Math.floor(w.dataBytes / bytes) / w.rate };
}

/** The mono tracks in a folder (not its subfolders), by file name. */
export function folderTracks(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => /\.wav$/i.test(n) && !n.startsWith('.'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((n) => { const x = monoTrack(path.join(dir, n)); return x && { ...x, name: n.replace(/\.wav$/i, '') }; })
    .filter(Boolean);
}

/** Where a track goes by default: "… L" left, "… R" right, anything else (SUB, a voice) both. */
export const defaultSide = (name) => (/(^|[\s_-])L$/i.test(name) ? 'L' : /(^|[\s_-])R$/i.test(name) ? 'R' : 'LR');

/** "MAIN L", "MAIN R" → "MAIN LR"; otherwise the names joined with " + ". */
export function defaultJoinName(names) {
  const bare = names.map((n) => n.replace(/^\d+\s+/, ''));
  if (bare.length === 2 && /\sL$/.test(bare[0]) && /\sR$/.test(bare[1]) && bare[0].slice(0, -2) === bare[1].slice(0, -2)) return `${bare[0].slice(0, -2)} LR`;
  return bare.join(' + ');
}

/** The file to write: "<name>.wav" in the folder, or "<name> 2.wav", "<name> 3.wav"… if taken. */
export function joinFileName(dir, name) {
  const base = safeName(name) || 'JOINED';
  let file = `${base}.wav`;
  for (let k = 2; fs.existsSync(path.join(dir, file)); k++) file = `${base} ${k}.wav`;
  return file;
}

/**
 * The plan for a join: `tracks` = [{ file, side: 'L'|'R'|'LR', gainDb }] (files already checked by
 * monoTrack). Says whether it is an exact copy and how big the file will be.
 */
export function joinPlan(tracks) {
  const inputs = tracks.map((x) => ({ ...x, gain: 10 ** ((Number(x.gainDb) || 0) / 20) }));
  const sideOf = (s) => inputs.filter((x) => x.side === 'LR' || x.side === s);
  const left = sideOf('L'), right = sideOf('R');
  const one = (xs) => xs.length === 1 && !(Number(xs[0].gainDb) || 0);
  const first = inputs[0];
  const exact = one(left) && one(right) && inputs.every((x) => x.format === first.format && x.bits === first.bits);
  const frames = Math.max(...inputs.map((x) => x.frames));
  const sampleBytes = exact ? first.bits / 8 : 4;
  const header = exact ? 44 : 58;
  return { inputs, left, right, exact, frames, rate: first.rate, format: exact ? first.format : 3, bits: exact ? first.bits : 32, bytes: header + frames * 2 * sampleBytes };
}

function header({ format, bits, rate, frames }) {
  const sb = bits / 8, data = frames * 2 * sb;
  const float = format === 3;
  const b = Buffer.alloc(float ? 58 : 44);
  let i = 0;
  const w4 = (s) => { b.write(s, i, 'ascii'); i += 4; };
  const u32 = (v) => { b.writeUInt32LE(v, i); i += 4; };
  const u16 = (v) => { b.writeUInt16LE(v, i); i += 2; };
  w4('RIFF'); u32(b.length - 8 + data); w4('WAVE');
  w4('fmt '); u32(float ? 18 : 16); u16(format); u16(2); u32(rate); u32(rate * 2 * sb); u16(2 * sb); u16(bits);
  if (float) { u16(0); w4('fact'); u32(4); u32(frames); }
  w4('data'); u32(data);
  return b;
}

function readBlock(fd, x, buf, frame, n) {
  const sb = x.bits / 8;
  const avail = Math.max(0, Math.min(n, x.frames - frame)); // a shorter track runs out into silence
  buf.fill(0, 0, n * sb);
  let got = 0;
  while (got < avail * sb) {
    const r = fs.readSync(fd, buf, got, avail * sb - got, x.dataAt + frame * sb + got);
    if (!r) throw msgError('A file ended early: {file}', { file: path.basename(x.file) });
    got += r;
  }
}

// Sample k of a block as a float (−1…1).
function sampleReader(x, buf) {
  if (x.format === 3) return (k) => buf.readFloatLE(k * 4);
  if (x.bits === 16) return (k) => buf.readInt16LE(k * 2) / 32768;
  if (x.bits === 24) return (k) => buf.readIntLE(k * 3, 3) / 8388608;
  return (k) => buf.readInt32LE(k * 4) / 2147483648;
}

/**
 * Writes the join. `dir`: the folder; `file`: the new file's name (must not exist); `tracks` as in
 * joinPlan. `progress({ phase: 'join'|'level', done, total })`. Synchronous (the server runs it in a
 * worker thread). Returns { file, exact, bits, peakDb: [L, R] after any lowering, loweredDb }.
 */
export function joinTracks({ dir, file, tracks }, progress = () => {}) {
  const plan = joinPlan(tracks);
  if (plan.bytes > 0xffffffff) throw msgError('This would be over 4 GB, too big for one WAV file. Join fewer tracks or a shorter recording.');
  const out = path.join(dir, file);
  const part = path.join(dir, `.${file}.part`);
  const fds = plan.inputs.map((x) => fs.openSync(x.file, 'r'));
  let o = fs.openSync(part, 'w+'); // read back too, if the level has to come down
  const total = plan.frames;
  let last = 0;
  const tick = (phase, done, force) => { const now = Date.now(); if (force || now - last > 250) { last = now; progress({ phase, done, total }); } };
  let peak = [0, 0], lowered = 0;
  try {
    fs.writeSync(o, header(plan));
    const bufs = plan.inputs.map((x) => Buffer.alloc(FRAMES * (x.bits / 8)));
    const sb = plan.bits / 8;
    const ob = Buffer.alloc(FRAMES * 2 * sb);
    const readers = plan.inputs.map((x, i) => sampleReader(x, bufs[i]));
    const sides = [plan.left, plan.right].map((xs) => xs.map((x) => ({ i: plan.inputs.indexOf(x), gain: x.gain })));
    for (let f = 0; f < plan.frames; f += FRAMES) {
      const n = Math.min(FRAMES, plan.frames - f);
      plan.inputs.forEach((x, i) => readBlock(fds[i], x, bufs[i], f, n));
      if (plan.exact) {
        // Copy each side's samples byte for byte, interleaved.
        for (let s = 0; s < 2; s++) {
          const src = bufs[sides[s][0].i];
          for (let k = 0; k < n; k++) src.copy(ob, (2 * k + s) * sb, k * sb, (k + 1) * sb);
          const read = readers[sides[s][0].i];
          for (let k = 0; k < n; k += 8) { const v = Math.abs(read(k)); if (v > peak[s]) peak[s] = v; }
        }
      } else {
        for (let s = 0; s < 2; s++) {
          const parts = sides[s];
          let pk = peak[s];
          for (let k = 0; k < n; k++) {
            let v = 0;
            for (const p of parts) v += readers[p.i](k) * p.gain;
            ob.writeFloatLE(v, (2 * k + s) * 4);
            const a = Math.abs(v);
            if (a > pk) pk = a;
          }
          peak[s] = pk;
        }
      }
      fs.writeSync(o, ob, 0, n * 2 * sb);
      tick('join', f + n);
    }
    tick('join', total, true);
    // A mix that went over 0 dBFS: bring the whole file down so it peaks at −0.1 dBFS.
    const top = Math.max(...peak);
    if (!plan.exact && top > 1) {
      const scale = CEILING / top;
      lowered = Math.round(-200 * Math.log10(scale)) / 10;
      const at = header(plan).length;
      for (let f = 0; f < plan.frames; f += FRAMES) {
        const n = Math.min(FRAMES, plan.frames - f);
        fs.readSync(o, ob, 0, n * 8, at + f * 8);
        for (let k = 0; k < n * 2; k++) ob.writeFloatLE(ob.readFloatLE(k * 4) * scale, k * 4);
        fs.writeSync(o, ob, 0, n * 8, at + f * 8);
        tick('level', f + n);
      }
      tick('level', total, true);
      peak = peak.map((p) => p * scale);
    }
    fs.closeSync(o);
    o = null;
    if (fs.existsSync(out)) throw msgError('{file} already exists.', { file });
    fs.renameSync(part, out);
  } catch (err) {
    if (o != null) try { fs.closeSync(o); } catch {}
    try { fs.rmSync(part, { force: true }); } catch {}
    throw err;
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
  const db = (p) => (p ? Math.round(200 * Math.log10(p)) / 10 : null);
  return { file, exact: plan.exact, bits: plan.bits, float: plan.format === 3, frames: plan.frames, rate: plan.rate, peakDb: peak.map(db), loweredDb: lowered };
}

/**
 * One join at a time, in a worker thread, with progress for the page. `onChange(view)` is called as
 * it goes; `translate(lang)` turns a worker's message into the page's language.
 */
export class JoinJobs {
  constructor({ onChange = () => {}, translate, workerUrl = new URL('./join-worker.js', import.meta.url) }) {
    Object.assign(this, { onChange, translate, workerUrl, current: null, finished: [], lastSent: 0, timer: null });
  }

  /** Starts a join: { dir, name, tracks: [{ file (full path), side, gainDb }], lang }. */
  start({ dir, name, tracks, lang }) {
    const file = joinFileName(dir, name);
    const plan = joinPlan(tracks);
    const job = { key: Date.now().toString(36), dir, file, tracks: tracks.map((x) => ({ name: path.basename(x.file, path.extname(x.file)), side: x.side, gainDb: Number(x.gainDb) || 0 })),
      exact: plan.exact, seconds: plan.frames / plan.rate, bytes: plan.bytes, status: 'running', phase: 'join', done: 0, total: plan.frames, startedAt: Date.now(), lang };
    this.current = job;
    const worker = new Worker(this.workerUrl, { workerData: { dir, file, tracks } });
    job.worker = worker;
    let settled = false;
    const end = (status, extra) => {
      if (settled) return;
      settled = true;
      Object.assign(job, { status, endedAt: Date.now() }, extra);
      delete job.worker;
      this.finished.unshift(job);
      this.finished.length = Math.min(this.finished.length, 5);
      this.current = null;
      this.changed(true);
    };
    worker.on('message', (m) => {
      if (m.type === 'progress') { Object.assign(job, { phase: m.phase, done: m.done, total: m.total }); this.changed(); }
      else if (m.type === 'done') end('done', { result: m.result });
      else if (m.type === 'error') {
        const t = this.translate(lang);
        end('failed', { error: m.code === 'ENOSPC' ? t('The computer’s disk is full.') : m.msg ? t(m.msg.s, m.msg.v ?? undefined) : m.error });
      }
    });
    worker.on('error', (err) => end('failed', { error: err.message }));
    worker.on('exit', () => {
      if (job.cancelled) { try { fs.rmSync(path.join(dir, `.${file}.part`), { force: true }); } catch {} end('cancelled'); }
      else end('failed', { error: this.translate(lang)('The join stopped unexpectedly.') });
    });
    this.changed(true);
    return job;
  }

  cancel(key) {
    if (this.current?.key !== key) return false;
    this.current.cancelled = true;
    this.current.worker?.terminate();
    return true;
  }

  view() {
    const item = (j) => ({ key: j.key, dir: j.dir, file: j.file, tracks: j.tracks, exact: j.exact, seconds: j.seconds, status: j.status, phase: j.phase,
      done: j.done, total: j.total, error: j.error ?? null, result: j.result ?? null, tookS: j.endedAt ? Math.round((j.endedAt - j.startedAt) / 1000) : null });
    return { current: this.current ? item(this.current) : null, finished: this.finished.map(item) };
  }

  changed(now = false) {
    const send = () => { this.lastSent = Date.now(); this.timer = null; this.onChange(this.view()); };
    if (now) { clearTimeout(this.timer); return send(); }
    if (this.timer) return;
    this.timer = setTimeout(send, Math.max(0, 500 - (Date.now() - this.lastSent)));
  }
}
