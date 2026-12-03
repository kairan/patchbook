// The Split tracks queue: one recording at a time goes through ./split.js in a worker thread
// (copy off the card → optional byte-by-byte check → one WAV per track), with progress and a time
// estimate for the page. Also works out track names: the ones Patchbook noted when the recording
// started (see noteRecorder in ./names.js), else the console's names now.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { sessionFolderName } from './split.js';
import { translator } from '#i18n/i18n.js';

// Speeds to start from (bytes/s), measured on 2026-11-22 with a 64 GB card in a MacBook's reader:
// reading the card ran at about 85 MB/s. Each finished step refines them (settings.splitSpeeds).
export const DEFAULT_SPEEDS = { card: 85e6, local: 300e6 };
const PHASE_SPEED = { copy: 'card', verify: 'card', split: 'local' };

export const defaultSplitDir = () => path.join(os.homedir(), 'Music', 'WING Gravações');

/** The steps of a split: from a card, copy (and maybe check) first; files already on the computer are split straight away. */
export const phasesFor = (copy, verify) => (copy ? ['copy', ...(verify ? ['verify'] : []), 'split'] : ['split']);

/** Seconds a recording of `bytes` should take: copy and check read the card, the split reads the computer's disk. */
export function estimateSeconds(bytes, verify, speeds = DEFAULT_SPEEDS, copy = true) {
  return phasesFor(copy, verify).reduce((n, p) => n + bytes / speeds[PHASE_SPEED[p]], 0);
}

/**
 * Track names from the Recording tab's model of a card (recorderModel().cards[n]): the source's name,
 * with L / R added to the two halves of a stereo input pair that share one name.
 */
export function namesFromSources(sources) {
  const out = sources.map((x) => ({ track: x.track, name: x.off ? '' : (x.name || x.label || ''), off: !!x.off }));
  for (let i = 0; i + 1 < sources.length; i++) {
    const a = sources[i], b = sources[i + 1];
    if (a.off || b.off || !a.name || a.name !== b.name || a.src?.grp !== b.src?.grp) continue;
    if (a.src.in % 2 === 1 && b.src.in === a.src.in + 1) { out[i].name = `${a.name} L`; out[i + 1].name = `${b.name} R`; i++; }
  }
  return out;
}

/**
 * The names Patchbook noted when this recording started. `captures` = [{ start, stop, card, tracks }]
 * (computer clock); `session.start` is the console's clock, which can be off. A capture counts if it
 * started inside the recording (allowing 10 min of clock difference); failing that, one whose length
 * matches within 90 s on the same day.
 */
export function matchCapture(session, captures, card = 1) {
  if (!session.start) return null;
  const start = new Date(session.start).getTime();
  const end = start + session.seconds * 1000;
  const slack = 10 * 60e3;
  const mine = captures.filter((c) => (c.card ?? 1) === card);
  const inside = mine.filter((c) => { const at = new Date(c.start).getTime(); return at >= start - slack && at <= end + slack; });
  if (inside.length) return inside.sort((a, b) => Math.abs(new Date(a.start) - start) - Math.abs(new Date(b.start) - start))[0];
  const byLength = mine.filter((c) => c.stop && Math.abs((new Date(c.stop) - new Date(c.start)) / 1000 - session.seconds) <= 90
    && Math.abs(new Date(c.start) - start) <= 14 * 3600e3);
  return byLength.sort((a, b) => Math.abs((new Date(a.stop) - new Date(a.start)) / 1000 - session.seconds) - Math.abs((new Date(b.stop) - new Date(b.start)) / 1000 - session.seconds))[0] ?? null;
}

const clockText = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

export class SplitJobs {
  /** `store`: Patchbook's store (settings.splitSpeeds, splitLog). `onChange(view)`: progress for the page. */
  constructor({ store, onChange = () => {}, workerUrl = new URL('./split-worker.js', import.meta.url) }) {
    this.store = store;
    this.onChange = onChange;
    this.workerUrl = workerUrl;
    this.queue = [];
    this.current = null;
    this.finished = []; // this run's finished, failed or cancelled items, newest first
    this.lastSent = 0;
    this.sendTimer = null;
  }

  get speeds() { return { ...DEFAULT_SPEEDS, ...(this.store.data.settings.splitSpeeds ?? {}) }; }

  /** Is this recording (card path + session id) already queued or running? */
  has(card, id) { return [this.current, ...this.queue].some((x) => x && x.card === card && x.session.id === id); }
  busyWith(card) { return [this.current, ...this.queue].some((x) => x && x.card === card); }

  /**
   * Queues a recording. `item`: { card, session (readSession), dest, verify, tracks: [{ track, name }],
   * namesFrom, lang }. The output folder is chosen now (a new one, never an existing folder).
   */
  add(item) {
    // The name typed on the page (already made safe), else "2026-11-22 10h29 (33 min)"; " 2", " 3"… if taken.
    const base = item.folder || sessionFolderName(item.session);
    let outDir = path.join(item.dest, base);
    for (let k = 2; fs.existsSync(outDir) || [this.current, ...this.queue].some((x) => x?.outDir === outDir); k++) {
      outDir = path.join(item.dest, `${base} ${k}`);
    }
    const job = { ...item, key: `${item.session.id}-${Date.now().toString(36)}`, outDir, status: 'queued', queuedAt: new Date().toISOString() };
    this.queue.push(job);
    this.changed(true);
    if (!this.current) this.next();
    return job;
  }

  cancel(key) {
    const q = this.queue.findIndex((x) => x.key === key);
    if (q !== -1) {
      const [job] = this.queue.splice(q, 1);
      this.finish(job, 'cancelled');
      return true;
    }
    if (this.current?.key === key) {
      this.current.cancelled = true;
      this.current.worker?.terminate();
      return true;
    }
    return false;
  }

  next() {
    const job = this.queue.shift();
    if (!job) { this.current = null; this.changed(true); return; }
    this.current = job;
    Object.assign(job, { status: 'running', startedAt: Date.now(), phases: phasesFor(job.copy !== false, job.verify), phase: phasesFor(job.copy !== false, job.verify)[0], done: 0, total: job.session.bytes, phaseAt: Date.now() });
    try { fs.mkdirSync(job.dest, { recursive: true }); } catch (err) { return this.fail(job, err.message); }
    const worker = new Worker(this.workerUrl, {
      workerData: { session: job.session, outDir: job.outDir, verify: job.verify, copy: job.copy !== false, tracks: job.tracks },
    });
    job.worker = worker;
    let settled = false;
    worker.on('message', (m) => {
      if (m.type === 'progress') {
        if (m.phase !== job.phase) { this.learn(job); Object.assign(job, { phase: m.phase, phaseAt: Date.now(), done: 0 }); }
        job.done = m.done;
        job.total = m.total;
        if (m.done >= m.total) this.learn(job);
        this.changed();
      } else if (m.type === 'done') {
        settled = true;
        this.learn(job);
        job.result = m.result;
        try { fs.writeFileSync(path.join(job.outDir, 'info.txt'), this.infoText(job)); } catch {}
        this.finish(job, 'done');
      } else if (m.type === 'error') {
        settled = true;
        const t = translator(job.lang);
        this.fail(job, m.code === 'ENOSPC' ? t('The computer’s disk is full.') : m.msg ? t(m.msg.s, m.msg.v ?? undefined) : m.error);
      }
    });
    worker.on('error', (err) => { if (!settled) { settled = true; this.fail(job, err.message); } });
    worker.on('exit', () => {
      if (settled) return;
      settled = true;
      if (job.cancelled) { this.removeOutput(job); this.finish(job, 'cancelled'); } else this.fail(job, translator(job.lang)('The split stopped unexpectedly.'));
    });
  }

  fail(job, error) {
    job.error = error;
    this.removeOutput(job);
    this.finish(job, 'failed');
  }

  // A failed or cancelled split leaves nothing half-written: its folder is new (see add), so it goes.
  removeOutput(job) {
    if (!job.outDir || path.dirname(job.outDir) !== path.resolve(job.dest)) return;
    try { fs.rmSync(job.outDir, { recursive: true, force: true }); } catch {}
  }

  finish(job, status) {
    job.status = status;
    job.endedAt = Date.now();
    delete job.worker;
    this.finished.unshift(job);
    this.finished.length = Math.min(this.finished.length, 20);
    if (status === 'done') {
      const log = (this.store.data.splitLog ??= []);
      log.unshift({ id: job.session.id, start: job.session.start, card: path.basename(job.card), outDir: job.outDir, at: new Date().toISOString(), verified: !!job.result?.verified });
      log.length = Math.min(log.length, 100);
      this.store.save();
    }
    if (this.current === job) this.next();
    else this.changed(true);
  }

  // After a step, keep its measured speed (steps shorter than 5 s say little).
  learn(job) {
    const secs = (Date.now() - job.phaseAt) / 1000;
    if (secs < 5 || !job.done || job.learned?.[job.phase]) return;
    (job.learned ??= {})[job.phase] = true;
    const kind = PHASE_SPEED[job.phase];
    const rate = job.done / secs;
    const s = this.speeds;
    this.store.data.settings.splitSpeeds = { ...s, [kind]: Math.round(s[kind] ? (s[kind] + rate) / 2 : rate) };
    this.store.save();
  }

  /** Seconds left for a job: the current step at its measured speed, the rest at the learned speeds. */
  remaining(job) {
    const sp = this.speeds;
    const phaseSecs = (p, bytes) => bytes / sp[PHASE_SPEED[p]];
    if (job.status !== 'running') return estimateSeconds(job.session.bytes, job.verify, sp, job.copy !== false);
    const i = job.phases.indexOf(job.phase);
    const el = (Date.now() - job.phaseAt) / 1000;
    const rate = el > 3 && job.done > 0 ? job.done / el : sp[PHASE_SPEED[job.phase]];
    let left = Math.max(0, job.total - job.done) / rate;
    for (const p of job.phases.slice(i + 1)) left += phaseSecs(p, job.session.bytes);
    return left;
  }

  view() {
    const item = (j) => ({
      key: j.key, id: j.session.id, start: j.session.start, name: j.folder || null, seconds: j.session.seconds, card: j.card, outDir: j.outDir,
      verify: j.verify, status: j.status, error: j.error ?? null, tracks: j.tracks.length,
      phase: j.phase ?? null, phases: j.phases ?? null, done: j.done ?? 0, total: j.total ?? j.session.bytes,
      leftS: j.status === 'running' || j.status === 'queued' ? Math.round(this.remaining(j)) : null,
      tookS: j.endedAt && j.startedAt ? Math.round((j.endedAt - j.startedAt) / 1000) : null,
      result: j.result ?? null,
    });
    const cur = this.current ? item(this.current) : null;
    if (cur) cur.elapsedS = Math.round((Date.now() - this.current.startedAt) / 1000);
    const queued = this.queue.map(item);
    return { current: cur, queued, finished: this.finished.map(item), leftS: [cur, ...queued].reduce((n, x) => n + (x?.leftS ?? 0), 0), speeds: this.speeds };
  }

  // Progress goes to the page at most twice a second; starts, ends and queue changes straight away.
  changed(now = false) {
    const send = () => { this.lastSent = Date.now(); this.sendTimer = null; this.onChange(this.view()); };
    if (now) { clearTimeout(this.sendTimer); return send(); }
    if (this.sendTimer) return;
    this.sendTimer = setTimeout(send, Math.max(0, 500 - (Date.now() - this.lastSent)));
  }

  infoText(job) {
    const t = translator(job.lang);
    const s = job.session;
    const r = job.result;
    const names = { recording: 'the ones on the desk when the recording started', desk: 'the ones on the desk when it was split', lastKnown: 'the ones on the desk the last time Patchbook read it', typed: 'typed in Patchbook', none: 'none (the files are just numbered)' }[job.namesFrom] ?? 'typed in Patchbook';
    const lines = [
      t(s.recorder === 'usb' ? 'WING USB stick recording, split by Patchbook' : 'WING-LIVE recording, split by Patchbook'),
      ...(job.folder ? [`${t('Name')}: ${job.folder}`] : []),
      '',
      `${t('Started (console clock)')}: ${s.start ? s.start.replace('T', ' ') : '—'}`,
      `${t('Length')}: ${clockText(s.seconds)}`,
      `${t('Recorded')}: ${t('{n} tracks, {rate} kHz', { n: s.channels, rate: s.rate / 1000 })}; ${t('these files: {bits}-bit mono WAV', { bits: r.bits })}`,
      ...(r.copied
        ? [`${t(s.recorder === 'usb' ? 'On the stick' : 'Card folder')}: ${s.recorder === 'usb' ? s.id : path.relative(path.dirname(job.card), s.dir)}`, `${t('Copy checked byte by byte')}: ${t(r.verified ? 'yes' : 'no')}`]
        : [`${t('Split from the files in')}: ${s.dir}`]),
      `${t('Track names')}: ${t(names)}`,
      ...(s.markers.length ? [`${t('Markers')}: ${s.markers.map(clockText).join(', ')}`] : []),
      '',
      ...r.tracks.map((x) => `${x.file}  ${t('peak')} ${x.peakDb == null ? '−∞' : x.peakDb} dBFS${x.peakDb == null || x.peakDb < -80 ? ` (${t('silent')})` : x.peakDb > -1 ? ` (${t('close to clipping')})` : ''}`),
      '',
      ...(r.copied ? [t(s.recorder === 'usb' ? 'The folder “original” holds the file exactly as it was on the stick.' : 'The folder “original” holds the files exactly as they were on the card.')] : []),
    ];
    return lines.join('\n') + '\n';
  }
}
