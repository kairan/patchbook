// WING recordings on this computer (the Split tracks tab): finds a WING-LIVE SD card in the computer's
// card reader or a USB stick from the WING's USB recorder (or a folder where their files were already
// copied), lists the recordings, copies one to the computer (optionally checking the copy byte by
// byte) and splits the copy into one mono WAV file per track. Files already on the computer are
// split where they are.
//
// Cards and sticks are only ever read: nothing here writes to them, deletes from them or formats them. (Deleting
// sessions on the computer left the card in a state the WING wanted to format, 2026-11-22: clear the
// card on the WING itself.) Nothing here talks to the console either.
//
// Card layout (X-Live / WING-LIVE): X_LIVE/<session>/ holds SE_LOG.BIN and the audio, one
// multichannel WAV cut into pieces of at most 4 GB (00000001.WAV, 00000002.WAV…). The folder name is
// the session id, an 8-hex-digit FAT date-time of when the recording started (console clock).
// SE_LOG.BIN (little-endian 32-bit words): 0 session id, 1 channels, 2 sample rate, 3 date,
// 4 number of pieces, 5 number of markers, 6 length in sample frames, 7… the size of each piece
// (in 4-byte words), and from byte 0x41C the markers (frame positions). Checked against real cards.
//
// USB stick (the WING's 4-track USB recorder): one WAV per recording, 2 or 4 tracks, 16 or 24-bit, in
// the folder chosen on the console (REC PATH). The manual doesn't give the file names, so a recording
// is any WAV with that layout, at most two folders down; "NEW FILE" on the console starts a new one.
import fs from 'node:fs';
import path from 'node:path';
import { msgError } from '#i18n/i18n.js';

export const CARD_FOLDER = 'X_LIVE';
const SESSION_ID = /^[0-9A-F]{8}$/i;
const PIECE = /^\d{8}\.WAV$/i;
const MARKERS_AT = 0x41c;

/** Where removable cards show up: /Volumes on a Mac, /media and /run/media on Linux. */
export function defaultRoots() {
  if (process.platform === 'darwin') return ['/Volumes'];
  if (process.platform === 'win32') return 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`);
  const user = process.env.USER ?? '';
  return [`/media/${user}`, `/run/media/${user}`, '/media', '/mnt'];
}

/** Cards (or folders) that hold a WING-LIVE X_LIVE folder: [{ path, name }]. */
export function findCards(roots = defaultRoots()) {
  const out = [];
  const seen = new Set();
  const consider = (dir) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    try { if (fs.statSync(path.join(dir, CARD_FOLDER)).isDirectory()) out.push({ path: dir, name: path.basename(dir) || dir }); } catch {}
  };
  for (const root of roots) {
    if (process.platform === 'win32') { consider(root); continue; }
    let names = [];
    try { names = fs.readdirSync(root); } catch { continue; }
    for (const n of names) if (!n.startsWith('.')) consider(path.join(root, n));
  }
  return out;
}

// Disks bigger than this aren't searched for USB recordings by themselves (the WING wants a FAT32
// stick): an external drive full of music would otherwise fill the list. Add its folder instead.
const STICK_MAX_BYTES = 512e9;
const STICK_DEPTH = 2;
const STICK_MAX_FOLDERS = 200;

/**
 * Disks with recordings from the WING's USB recorder: [{ path, name }]. `skip`: paths already listed
 * (cards). Only disks: a folder under /media or /mnt that is on the computer's own disk isn't one
 * (`anyFolder` lifts that, for tests, whose pretend sticks are folders).
 */
export function findSticks(roots = defaultRoots(), skip = [], { anyFolder = false } = {}) {
  const out = [];
  for (const root of roots) {
    const disks = process.platform === 'win32' ? [root] : (() => { try { return fs.readdirSync(root).filter((n) => !n.startsWith('.')).map((n) => path.join(root, n)); } catch { return []; } })();
    for (const dir of disks) {
      if (skip.includes(dir) || out.some((x) => x.path === dir)) continue;
      try {
        if (fs.lstatSync(dir).isSymbolicLink()) continue; // the Mac's own disk shows up in /Volumes as a link
        const up = path.dirname(dir);
        if (!anyFolder && up !== dir && fs.statSync(up).dev === fs.statSync(dir).dev) continue; // not a disk of its own
        const st = fs.statfsSync(dir);
        if (!anyFolder && st.blocks * st.bsize > STICK_MAX_BYTES) continue; // a folder's statfs is its host disk's
      } catch { continue; }
      if (stickFiles(dir).length) out.push({ path: dir, name: path.basename(dir) || dir });
    }
  }
  return out;
}

// A WAV's header, kept while the file doesn't change: the page asks every 4 s, and reading every
// header each time would hold up the server (it also talks to the console).
const headers = new Map();
function cachedWavInfo(file, st = fs.statSync(file)) {
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = headers.get(file);
  if (hit?.key === key) return hit.info;
  let info = null;
  // A file that isn't a WAV stays known; one that couldn't be read (still mounting, EIO, EACCES) is read again next time.
  try { info = wavInfo(file); } catch (err) { if (err.code) return null; }
  headers.delete(file);
  if (headers.size >= 2000) headers.delete(headers.keys().next().value); // the oldest
  headers.set(file, { key, info });
  return info;
}

/** Is this the WING USB recorder's kind of file: plain PCM, 2 or 4 tracks, 16 or 24-bit? */
const isStickWav = (w) => !!w && (w.format === 1 || w.format === 0xfffe) && [2, 4].includes(w.channels) && [16, 24].includes(w.bits) && w.dataBytes > 0;

/** USB recorder files in `source` and its folders, at most STICK_DEPTH down. WING-LIVE folders are left out. */
export function stickFiles(source) {
  const out = [];
  let folders = 0;
  const walk = (dir, depth) => {
    if (++folders > STICK_MAX_FOLDERS) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const live = isLiveSession(dir);
    for (const e of entries) {
      if (e.name.startsWith('.')) continue; // also the Mac's "._" files
      const p = path.join(dir, e.name);
      // The pieces of a WING-LIVE recording belong to it (sessionDirs), not to the stick.
      if (e.isFile() && /\.wav$/i.test(e.name) && !(live && PIECE.test(e.name))) { try { if (isStickWav(cachedWavInfo(p))) out.push(p); } catch {} }
      // `original`: where a split keeps its copy of the stick's file; that copy isn't another stick.
      else if (e.isDirectory() && depth < STICK_DEPTH && e.name !== CARD_FOLDER && e.name !== 'original') walk(p, depth + 1);
    }
  };
  walk(source, 0);
  return out;
}

const localTime = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/**
 * One recording from the USB recorder, shaped like a card's (readSession), with one piece. Its start
 * is the file's creation time (the console's clock, kept by the stick) when that is at least the
 * recording's length before its last write (a pause makes the gap longer); otherwise, as after a
 * copy that stamped both with the copy's time, its last write less its length. `id`: its path
 * inside `source`, with "/".
 */
export function readStickRecording(source, file) {
  const st = fs.statSync(file);
  const w = cachedWavInfo(file, st);
  if (!isStickWav(w)) throw new Error(`${path.basename(file)}: not a recording from the WING's USB recorder`);
  const frames = Math.floor(w.dataBytes / (w.channels * (w.bits / 8)));
  const seconds = frames / w.rate;
  const gap = (st.mtimeMs - st.birthtimeMs) / 1000;
  const born = st.birthtimeMs > 0 && gap >= seconds - 2 && gap < seconds + 12 * 3600 ? st.birthtimeMs : st.mtimeMs - seconds * 1000;
  return {
    id: path.relative(source, file).split(path.sep).join('/'),
    recorder: 'usb', file: path.basename(file), dir: path.dirname(file), start: localTime(new Date(born)),
    channels: w.channels, rate: w.rate, bits: w.bits, frames, seconds, bytes: st.size,
    pieces: [{ file: path.basename(file), size: st.size, dataAt: w.dataAt, dataBytes: w.dataBytes }],
    markers: [], hasLog: false,
  };
}

/** A FAT date-time word as local console time, 'YYYY-MM-DDTHH:MM:SS' (no time zone: the console's clock). */
export function fatTime(word) {
  const d = word >>> 16;
  const t = word & 0xffff;
  const p = (n) => String(n).padStart(2, '0');
  const year = 1980 + (d >> 9), month = (d >> 5) & 15, day = d & 31;
  const h = t >> 11, m = (t >> 5) & 63, s = (t & 31) * 2;
  if (!month || month > 12 || !day || h > 23 || m > 59 || s > 59) return null;
  return `${year}-${p(month)}-${p(day)}T${p(h)}:${p(m)}:${p(s)}`;
}

/** The fmt and data chunks of a WAV piece. */
export function wavInfo(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const fileSize = fs.fstatSync(fd).size;
    const h = Buffer.alloc(24);
    const read = (pos, len) => fs.readSync(fd, h, 0, len, pos);
    if (read(0, 12) < 12 || h.toString('ascii', 0, 4) !== 'RIFF' || h.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`${path.basename(file)} is not a WAV file`);
    // Chunk by chunk from the start, wherever they are (some files put a big JUNK or bext chunk first).
    let i = 12;
    let fmt = null;
    for (let k = 0; k < 1000 && i + 8 <= fileSize; k++) {
      read(i, 8);
      const id = h.toString('ascii', 0, 4);
      const size = h.readUInt32LE(4);
      if (id === 'fmt ' && read(i + 8, 16) === 16) fmt = { format: h.readUInt16LE(0), channels: h.readUInt16LE(2), rate: h.readUInt32LE(4), bits: h.readUInt16LE(14) };
      if (id === 'data') {
        if (!fmt) break;
        // A piece still being written (or cut short) can say more than the file holds.
        return { ...fmt, dataAt: i + 8, dataBytes: Math.min(size, fileSize - (i + 8)) };
      }
      i += 8 + size + (size & 1);
    }
    throw new Error(`${path.basename(file)}: no audio found in the WAV header`);
  } finally {
    fs.closeSync(fd);
  }
}

function readLog(file) {
  try {
    const b = fs.readFileSync(file);
    if (b.length < 28) return null;
    const w = (k) => b.readUInt32LE(k * 4);
    const markers = [];
    for (let k = 0; k < Math.min(w(5), 100) && MARKERS_AT + k * 4 + 4 <= b.length; k++) markers.push(b.readUInt32LE(MARKERS_AT + k * 4));
    return { id: w(0), channels: w(1), rate: w(2), pieces: w(4), frames: w(6), markers };
  } catch { return null; }
}

/** One recording on the card: when it started, its length, tracks, pieces and markers. */
export function readSession(dir) {
  const id = path.basename(dir);
  const pieces = fs.readdirSync(dir).filter((f) => PIECE.test(f)).sort().map((f) => {
    const file = path.join(dir, f);
    return { file: f, size: fs.statSync(file).size, ...wavInfo(file) };
  });
  if (!pieces.length) throw new Error(`${id}: no audio files`);
  const { channels, rate, bits, format } = pieces[0];
  if (pieces.some((p) => p.channels !== channels || p.rate !== rate || p.bits !== bits)) throw new Error(`${id}: the audio files don’t all have the same format`);
  if (format !== 1 && format !== 0xfffe) throw new Error(`${id}: not plain PCM audio`);
  if (![16, 24, 32].includes(bits) || !channels || channels > 64) throw new Error(`${id}: ${channels} channels of ${bits}-bit audio isn’t a WING-LIVE recording`);
  const frameBytes = channels * (bits / 8);
  const frames = pieces.reduce((n, p) => n + Math.floor(p.dataBytes / frameBytes), 0);
  const log = fs.existsSync(path.join(dir, 'SE_LOG.BIN')) ? readLog(path.join(dir, 'SE_LOG.BIN')) : null;
  const start = (SESSION_ID.test(id) && fatTime(parseInt(id, 16))) || null;
  return {
    id, recorder: 'card', dir, start, channels, rate, bits, frames,
    seconds: frames / rate,
    bytes: pieces.reduce((n, p) => n + p.size, 0) + (log ? fs.statSync(path.join(dir, 'SE_LOG.BIN')).size : 0),
    pieces: pieces.map(({ file, size, dataAt, dataBytes }) => ({ file, size, dataAt, dataBytes })),
    markers: (log?.markers ?? []).filter((f) => f > 0 && f < frames).map((f) => f / rate),
    hasLog: !!log,
  };
}

const pieceNames = (dir) => { try { return fs.readdirSync(dir).filter((f) => PIECE.test(f)).sort(); } catch { return []; } };

/**
 * Is `dir` a WING-LIVE recording (or a copy of one)? Its files are named 00000001.WAV…, but a stick's
 * might be too, so the name alone isn't enough: it also has SE_LOG.BIN, or the session's folder name
 * (8 hex digits), or the card's 32-bit samples.
 */
function isLiveSession(dir) {
  const pieces = pieceNames(dir);
  if (!pieces.length) return false;
  if (fs.existsSync(path.join(dir, 'SE_LOG.BIN')) || SESSION_ID.test(path.basename(dir))) return true;
  try { return cachedWavInfo(path.join(dir, pieces[0]))?.bits === 32; } catch { return false; }
}
const subdirs = (dir) => { try { return fs.readdirSync(dir).filter((n) => !n.startsWith('.') && fs.statSync(path.join(dir, n)).isDirectory()); } catch { return []; } };

/**
 * The recording folders in a card or in a folder on the computer where the card's files were copied:
 * its X_LIVE folder's sessions (a card, or a copy of the whole card), the folder itself (a copy of one
 * session), or its subfolders that hold WING-LIVE audio (copies of several sessions). [{ id, dir, strict }]:
 * `strict` folders are listed even when they can't be read (with the error); others only if they hold audio.
 */
export function sessionDirs(source) {
  const xlive = path.join(source, CARD_FOLDER);
  if (fs.existsSync(xlive)) return subdirs(xlive).map((n) => ({ id: n, dir: path.join(xlive, n), strict: true }));
  if (isLiveSession(source)) return [{ id: path.basename(source), dir: source, strict: true }];
  return subdirs(source).filter((n) => isLiveSession(path.join(source, n))).map((n) => ({ id: n, dir: path.join(source, n), strict: false }));
}

/** The recordings in a card, a USB stick or a folder of copied files: WING-LIVE sessions and USB recorder files. [{ id, dir?, file? }] */
export function recordingsIn(source) {
  const sticks = stickFiles(source).map((file) => ({ id: path.relative(source, file).split(path.sep).join('/'), file }));
  return [...sessionDirs(source), ...sticks];
}

/** Reads one entry of recordingsIn. */
export const readRecording = (source, ref) => (ref.file ? readStickRecording(source, ref.file) : readSession(ref.dir));

/** Every recording on a card, a stick or in a folder, newest first. Ones that can't be read come with their error. */
export function listSessions(source) {
  return recordingsIn(source).map((ref) => {
    try { return readRecording(source, ref); } catch (err) { return { id: ref.id, dir: ref.dir, error: err.message }; }
  }).sort((a, b) => String(b.start ?? b.id).localeCompare(String(a.start ?? a.id)));
}

/** Text made safe for a file or folder name: characters a name can't have become "-"; no leading dots. */
export const safeName = (s) => String(s ?? '').replace(/[/\\:*?"<>|\x00-\x1f]/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim();

/** A file name for a track: 01 BUMBO.wav. */
export function trackFileName(track, name) {
  const clean = safeName(name);
  return `${String(track).padStart(2, '0')}${clean ? ` ${clean}` : ''}.wav`;
}

/** Folder name for a recording: "2026-11-22 10h29 (33 min)". */
export function sessionFolderName(s) {
  const mins = Math.max(1, Math.round(s.seconds / 60));
  const len = mins >= 60 ? `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}` : `${mins} min`;
  return s.start ? `${s.start.slice(0, 10)} ${s.start.slice(11, 13)}h${s.start.slice(14, 16)} (${len})` : `${s.id} (${len})`;
}

function wavHeader(bytes, rate, sampleBytes) {
  const b = Buffer.alloc(44);
  b.write('RIFF', 0); b.writeUInt32LE(36 + bytes, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * sampleBytes, 28); b.writeUInt16LE(sampleBytes, 32); b.writeUInt16LE(sampleBytes * 8, 34);
  b.write('data', 36); b.writeUInt32LE(bytes, 40);
  return b;
}

const BLOCK = 8 * 1024 * 1024;

function readFully(fd, buf, len, pos) {
  let got = 0;
  while (got < len) {
    const n = fs.readSync(fd, buf, got, len - got, pos + got);
    if (!n) throw msgError('A file ended early. Was the card or stick taken out?');
    got += n;
  }
}

/**
 * Copies a recording off the card, optionally checks the copy byte by byte, then splits the copy
 * into one WAV per track. Runs synchronously (the server runs it in a worker thread).
 * `tracks`: [{ track, name }] to write (1-based). `progress({ phase, done, total })` is called as it goes.
 * Writes only inside `outDir`, which must not exist yet. Returns what it found (peak level per track…).
 */
export function processSession({ session, outDir, verify = false, copy = true, tracks }, progress = () => {}) {
  const s = session;
  // From a card: copy first, then split the copy. From files already on the computer: split them where they are.
  const original = copy ? path.join(outDir, 'original') : s.dir;
  if (copy) fs.mkdirSync(original, { recursive: true });
  else fs.mkdirSync(outDir);
  const files = [...s.pieces.map((p) => p.file), ...(s.hasLog ? ['SE_LOG.BIN'] : [])];
  const total = files.reduce((n, f) => n + fs.statSync(path.join(s.dir, f)).size, 0);
  const buf = Buffer.allocUnsafe(BLOCK);
  const other = Buffer.allocUnsafe(BLOCK);
  let last = 0;
  const tick = (phase, done, force) => {
    const now = Date.now();
    if (force || now - last > 250) { last = now; progress({ phase, done, total }); }
  };

  // 1. Copy every file of the recording, as it is on the card.
  let done = 0;
  for (const f of copy ? files : []) {
    const from = fs.openSync(path.join(s.dir, f), 'r');
    const to = fs.openSync(path.join(original, f), 'wx');
    try {
      const size = fs.fstatSync(from).size;
      for (let pos = 0; pos < size; pos += BLOCK) {
        const len = Math.min(BLOCK, size - pos);
        readFully(from, buf, len, pos);
        fs.writeSync(to, buf, 0, len, pos);
        done += len;
        tick('copy', done);
      }
      fs.fsyncSync(to);
    } finally { fs.closeSync(from); fs.closeSync(to); }
  }
  if (copy) tick('copy', total, true);

  // 2. Optional: read the card again and compare with the copy.
  let verified = false;
  if (copy && verify) {
    done = 0;
    for (const f of files) {
      const a = fs.openSync(path.join(s.dir, f), 'r');
      const b = fs.openSync(path.join(original, f), 'r');
      try {
        const size = fs.fstatSync(a).size;
        if (fs.fstatSync(b).size !== size) throw msgError('The copy of {file} has a different size from the original.', { file: f });
        for (let pos = 0; pos < size; pos += BLOCK) {
          const len = Math.min(BLOCK, size - pos);
          readFully(a, buf, len, pos);
          readFully(b, other, len, pos);
          if (buf.compare(other, 0, len, 0, len) !== 0) throw msgError('The copy of {file} is different from the original. Try again; if it happens again, the card, the stick or the reader may be failing.', { file: f });
          done += len;
          tick('verify', done);
        }
      } finally { fs.closeSync(a); fs.closeSync(b); }
    }
    verified = true;
    tick('verify', total, true);
  }

  // 3. Split the copy: one mono WAV per chosen track.
  const inBytes = s.bits / 8;
  const frameBytes = s.channels * inBytes;
  const pieces = s.pieces.map((p) => ({ ...p, file: path.join(original, p.file) }));
  // The WING-LIVE stores 24-bit audio in 32-bit samples (the lowest byte stays 0). If that holds,
  // the tracks are written as 24-bit, which loses nothing and saves a quarter of the space.
  const outBytes = inBytes === 4 && lowByteSilent(pieces, frameBytes, buf) ? 3 : inBytes;
  const skip = inBytes - outBytes;
  const dataBytes = s.frames * outBytes;
  if (dataBytes + 36 > 0xffffffff) throw msgError('This recording is too long for one WAV file per track (each would be over 4 GB).');
  const want = tracks.filter((x) => x.track >= 1 && x.track <= s.channels);
  const out = want.map((x) => {
    const file = path.join(outDir, trackFileName(x.track, x.name));
    const fd = fs.openSync(file, 'wx');
    fs.writeSync(fd, wavHeader(dataBytes, s.rate, outBytes));
    return { ...x, file, fd, peak: 0 };
  });
  const framesPerBlock = Math.floor(BLOCK / frameBytes);
  const outBuf = Buffer.allocUnsafe(framesPerBlock * outBytes);
  const splitTotal = pieces.reduce((n, p) => n + Math.floor(p.dataBytes / frameBytes) * frameBytes, 0);
  let lowBits = 0;
  done = 0;
  try {
    for (const p of pieces) {
      const fd = fs.openSync(p.file, 'r');
      try {
        let left = Math.floor(p.dataBytes / frameBytes) * frameBytes;
        let pos = p.dataAt;
        while (left > 0) {
          const len = Math.min(left, framesPerBlock * frameBytes);
          readFully(fd, buf, len, pos);
          const nf = len / frameBytes;
          for (const o of out) {
            let src = (o.track - 1) * inBytes;
            let d = 0;
            let pk = o.peak;
            for (let f = 0; f < nf; f++, src += frameBytes) {
              if (skip && buf[src]) lowBits++;
              for (let k = skip; k < inBytes; k++) outBuf[d++] = buf[src + k];
              // Peak from the top two bytes, on every 8th frame: enough to tell silence and clipping.
              if ((f & 7) === 0) { const v = Math.abs(buf.readInt16LE(src + inBytes - 2)); if (v > pk) pk = v; }
            }
            o.peak = pk;
            fs.writeSync(o.fd, outBuf, 0, nf * outBytes);
          }
          pos += len; left -= len; done += len;
          tick('split', Math.round((done / splitTotal) * total));
        }
      } finally { fs.closeSync(fd); }
    }
  } finally {
    for (const o of out) fs.closeSync(o.fd);
  }
  tick('split', total, true);
  return {
    verified,
    copied: copy,
    bits: outBytes * 8,
    lowBitsLost: lowBits, // > 0 would mean the card had real 32-bit detail (never seen on a WING-LIVE)
    tracks: out.map((o) => ({ track: o.track, name: o.name, file: path.basename(o.file), peakDb: o.peak ? Math.round(200 * Math.log10(o.peak / 32768)) / 10 : null })),
  };
}

// Samples a few blocks spread over the recording: is the lowest byte of every sample 0?
function lowByteSilent(pieces, frameBytes, buf) {
  for (const p of pieces) {
    const fd = fs.openSync(p.file, 'r');
    try {
      const usable = Math.floor(p.dataBytes / frameBytes) * frameBytes;
      for (let k = 0; k < 5; k++) {
        const len = Math.min(1024 * 1024 - ((1024 * 1024) % frameBytes), usable);
        if (len <= 0) break;
        const at = p.dataAt + Math.floor(((usable - len) * k) / 4 / frameBytes) * frameBytes;
        readFully(fd, buf, len, at);
        for (let i = 0; i < len; i += 4) if (buf[i]) return false;
      }
    } finally { fs.closeSync(fd); }
  }
  return true;
}

/** Free space (bytes) on the disk that holds `dir` (or its nearest existing parent). */
export function freeSpace(dir) {
  let d = path.resolve(dir);
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  try { const st = fs.statfsSync(d); return st.bavail * st.bsize; } catch { return null; }
}

/** Bytes a split will write: the copy of the card files (when copying) plus the track files. */
export function spaceNeeded(s, trackCount, copy = true) {
  const outBytes = s.bits === 32 ? 3 : s.bits / 8; // 24-bit when the low byte is unused (the usual case)
  return (copy ? s.bytes : 0) + s.frames * outBytes * trackCount + trackCount * 44;
}
