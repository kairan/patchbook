// Shared by the server (change history) and the browser (display).

export const GROUP_LABELS = {
  LCL: 'Local', AUX: 'Aux in', A: 'AES50 A', B: 'AES50 B', C: 'AES50 C', SC: 'StageConnect',
  USB: 'USB', CRD: 'Card', MOD: 'Module', PLAY: 'Player', AES: 'AES/EBU', USR: 'User signal',
  OSC: 'Oscillator', BUS: 'Bus', MAIN: 'Main', MTX: 'Matrix',
};

export function sourceKey(grp, n) {
  return grp && grp !== 'OFF' && n ? `${grp}/${n}` : null;
}

export function sourceLabel(grp, n, stageboxPort) {
  if (!grp || grp === 'OFF') return 'Not patched';
  if (grp === stageboxPort) return `S32 ${n}`;
  const pair = outputStrip(grp, n); // e.g. an aux input fed from a bus (a reverb return)
  if (pair) return `${stripLabel(pair.kind, pair.n)} ${pair.side}`;
  return `${GROUP_LABELS[grp] ?? grp} ${n}`;
}

/**
 * The name WING shows for a channel: its own name, or, when that is blank,
 * the name of the input patched to it. `inherited` is true in the second case.
 */
export function channelLabel(chName, srcName) {
  if (chName) return { text: chName, inherited: false };
  return { text: srcName || '', inherited: Boolean(srcName) };
}

// WING colour indexes 1..12 (approximate on-screen tones).
export const WING_COLORS = [
  null,
  { name: 'Gray blue', hex: '#7d8fa6' },
  { name: 'Medium blue', hex: '#3d7be0' },
  { name: 'Dark blue', hex: '#3b4cc4' },
  { name: 'Turquoise', hex: '#21b5b0' },
  { name: 'Green', hex: '#3fbf4a' },
  { name: 'Olive green', hex: '#9aaa2c' },
  { name: 'Yellow', hex: '#e8cc2e' },
  { name: 'Orange', hex: '#ec8a2a' },
  { name: 'Red', hex: '#e2453c' },
  { name: 'Coral', hex: '#ee7a6e' },
  { name: 'Pink', hex: '#e35ca8' },
  { name: 'Mauve', hex: '#9b6bd6' },
];

/** A recorder state in words (translate with t()). */
export function stateText(s) {
  return { REC: 'recording', STOP: 'stopped', PPAUSE: 'paused', PAUSE: 'paused', PLAY: 'playing back', ERROR: 'in error' }[s] ?? String(s ?? 'unknown');
}

/** Recording time: "45 min", "2 h 05 min". */
export function fmtDuration(ms) {
  if (ms == null) return '—';
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
}

export function faderText(db) {
  if (db == null || Number.isNaN(db)) return '—';
  if (db <= -144) return '−∞';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
}

// ---- strips, outputs, tags ---------------------------------------------------

const STRIP_NAMES = { ch: 'Ch', aux: 'Aux', bus: 'Bus', main: 'Main', mtx: 'Matrix', dca: 'DCA' };
export function stripLabel(kind, n) {
  return `${STRIP_NAMES[kind] ?? kind} ${n}`;
}

// In output routing, buses/mains/matrices count in L/R pairs: Bus 1 = 1 (L) and 2 (R), Bus 2 = 3 and 4…
const PAIRED = { BUS: 'bus', MAIN: 'main', MTX: 'mtx' };
export function outputStrip(grp, n) {
  const kind = PAIRED[grp];
  return kind && n ? { kind, n: Math.ceil(n / 2), side: n % 2 ? 'L' : 'R' } : null;
}

export function outputSourceLabel(grp, n, stageboxPort) {
  if (!grp || grp === 'OFF') return 'Off';
  const s = outputStrip(grp, n);
  if (s) return `${stripLabel(s.kind, s.n)} ${s.side}`;
  if (grp === 'MON') return `Monitor ${n % 2 ? 'L' : 'R'}`;
  return sourceLabel(grp, n, stageboxPort);
}

const OUT_GROUPS = { LCL: 'Local out', AUX: 'Aux out', A: 'AES50 A out', B: 'AES50 B out', C: 'AES50 C out', USB: 'USB out' };
export function outputLabel(grp, n, stageboxPort) {
  return grp === stageboxPort ? `S32 out ${n}` : `${OUT_GROUPS[grp] ?? grp} ${n}`;
}

/** "#D1,#M2" → { dca: [1], mgrp: [2] } */
export function parseTags(tags) {
  const out = { dca: [], mgrp: [] };
  for (const m of String(tags ?? '').matchAll(/#([DM])(\d+)/g)) out[m[1] === 'D' ? 'dca' : 'mgrp'].push(Number(m[2]));
  return out;
}

/** Input numbers a strip really uses: a stereo source (mode ST) also takes the next input. */
export function inputsUsed(src, sources) {
  if (!src || src.grp === 'OFF' || !src.in) return [];
  if (sources?.[sourceKey(src.grp, src.in)]?.mode !== 'ST') return [src.in];
  // Stereo sources pair odd with even: 9/10, 13/14…
  return src.in % 2 ? [src.in, src.in + 1] : [src.in - 1, src.in];
}

/** "S32 9/10" for a stereo source, "S32 9" otherwise. */
export function inputLabel(src, sources, stageboxPort) {
  const used = inputsUsed(src, sources);
  if (used.length < 2) return sourceLabel(src?.grp, src?.in, stageboxPort);
  return `${sourceLabel(src.grp, used[0], stageboxPort)}/${used[1]}`;
}

const FX_MODELS = { NONE: 'Empty', PLATE: 'Plate reverb', HALL: 'Hall reverb', ROOM: 'Room reverb', CHAMBER: 'Chamber reverb' };
export function fxLabel(model) {
  return FX_MODELS[model] ?? model ?? '—';
}
