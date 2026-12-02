// WING-LIVE recordings on this computer (the Split tracks tab): finds a WING-LIVE SD card in the
// computer's card reader (or a folder where its files were already copied), lists its recordings,
// copies a recording off the card (optionally checking the copy byte by byte) and splits the copy
// into one mono WAV file per track. Files already on the computer are split where they are.
//
// The card is only ever read: nothing here writes to it, deletes from it or formats it. (Deleting
// sessions on the computer left the card in a state the WING wanted to format, 2026-11-22: clear the
// card on the WING itself.) Nothing here talks to the console either.
//
// Card layout (X-Live / WING-LIVE): X_LIVE/<session>/ holds SE_LOG.BIN and the audio, one
// multichannel WAV cut into pieces of at most 4 GB (00000001.WAV, 00000002.WAV…). The folder name is
// the session id, an 8-hex-digit FAT date-time of when the recording started (console clock).
// SE_LOG.BIN (little-endian 32-bit words): 0 session id, 1 channels, 2 sample rate, 3 date,
// 4 number of pieces, 5 number of markers, 6 length in sample frames, 7… the size of each piece
// (in 4-byte words), and from byte 0x41C the markers (frame positions). Checked against real cards.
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
    const h = Buffer.alloc(65536);
    const n = fs.readSync(fd, h, 0, h.length, 0);
    if (n < 12 || h.toString('ascii', 0, 4) !== 'RIFF' || h.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`${path.basename(file)} is not a WAV file`);
    let i = 12;
    let fmt = null;
    while (i + 8 <= n) {
      const id = h.toString('ascii', i, i + 4);
      const size = h.readUInt32LE(i + 4);
      if (id === 'fmt ') fmt = { format: h.readUInt16LE(i + 8), channels: h.readUInt16LE(i + 10), rate: h.readUInt32LE(i + 12), bits: h.readUInt16LE(i + 22) };
      if (id === 'data') {
        if (!fmt) break;
        // A piece still being written (or cut short) can say more than the file holds.
        const fileSize = fs.fstatSync(fd).size;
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
    id, dir, start, channels, rate, bits, frames,
    seconds: frames / rate,
    bytes: pieces.reduce((n, p) => n + p.size, 0) + (log ? fs.statSync(path.join(dir, 'SE_LOG.BIN')).size : 0),
    pieces: pieces.map(({ file, size, dataAt, dataBytes }) => ({ file, size, dataAt, dataBytes })),
    markers: (log?.markers ?? []).filter((f) => f > 0 && f < frames).map((f) => f / rate),
    hasLog: !!log,
  };
}

const hasPieces = (dir) => { try { return fs.readdirSync(dir).some((f) => PIECE.test(f)); } catch { return false; } };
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
  if (hasPieces(source)) return [{ id: path.basename(source), dir: source, strict: true }];
  return subdirs(source).filter((n) => hasPieces(path.join(source, n))).map((n) => ({ id: n, dir: path.join(source, n), strict: false }));
}

/** Every recording on a card (or in a folder of copied card files), newest first. Ones that can't be read come with their error. */
export function listSessions(source) {
  return sessionDirs(source).map(({ id, dir }) => {
    try { return readSession(dir); } catch (err) { return { id, dir, error: err.message }; }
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
    if (!n) throw msgError('A file ended early. Was the card taken out?');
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
        if (fs.fstatSync(b).size !== size) throw msgError('The copy of {file} has a different size from the one on the card.', { file: f });
        for (let pos = 0; pos < size; pos += BLOCK) {
          const len = Math.min(BLOCK, size - pos);
          readFully(a, buf, len, pos);
          readFully(b, other, len, pos);
          if (buf.compare(other, 0, len, 0, len) !== 0) throw msgError('The copy of {file} is different from the one on the card. Try again; if it happens again, the card or the reader may be failing.', { file: f });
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
