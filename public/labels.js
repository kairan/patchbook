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
  return `${GROUP_LABELS[grp] ?? grp} ${n}`;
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

export function faderText(db) {
  if (db == null || Number.isNaN(db)) return '—';
  if (db <= -144) return '−∞';
  return `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
}
