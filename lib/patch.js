// Reads the patch from the console and computes what changed between syncs.
import { sourceKey, sourceLabel, WING_COLORS } from '../public/labels.js';

export const CHANNELS = 40;
export const STAGEBOX_INPUTS = 32;

// Input groups that have /io/in/<grp>/<n>/name, and the subset with head amps (gain + 48V).
const NAMED_GROUPS = new Set(['LCL', 'AUX', 'A', 'B', 'C', 'SC', 'USB', 'CRD', 'MOD', 'PLAY', 'AES', 'USR']);
const HEADAMP_GROUPS = new Set(['LCL', 'A', 'B', 'C', 'SC']);

const CH_FIELDS = ['name', 'col', 'mute', 'fdr', 'in/conn/grp', 'in/conn/in', 'in/conn/altgrp', 'in/conn/altin'];

export async function readConsole(wing, { stageboxPort = 'A' } = {}) {
  const info = await wing.info();
  if (!info) throw new Error(`No reply from a WING at ${wing.host}. Check the IP address and that this computer is on the console's network.`);

  const chAddrs = [];
  for (let ch = 1; ch <= CHANNELS; ch++) for (const f of CH_FIELDS) chAddrs.push(`/ch/${ch}/${f}`);
  const v = await wing.values(chAddrs);

  const channels = [];
  for (let ch = 1; ch <= CHANNELS; ch++) {
    const g = (f) => v[`/ch/${ch}/${f}`];
    channels.push({
      ch,
      name: g('name') ?? '',
      color: g('col') ?? null,
      mute: g('mute') ?? null,
      fader: g('fdr') ?? null,
      src: { grp: g('in/conn/grp') ?? 'OFF', in: g('in/conn/in') ?? null },
      alt: { grp: g('in/conn/altgrp') ?? 'OFF', in: g('in/conn/altin') ?? null },
    });
  }
  if (channels.every((c) => c.name === '' && c.fader == null)) {
    throw new Error('The WING answered but returned no channel data. Is OSC enabled on the console?');
  }

  const keys = new Set();
  for (const c of channels) {
    for (const s of [c.src, c.alt]) {
      if (NAMED_GROUPS.has(s.grp) && s.in) keys.add(sourceKey(s.grp, s.in));
    }
  }
  for (let n = 1; n <= STAGEBOX_INPUTS; n++) keys.add(sourceKey(stageboxPort, n));

  const srcAddrs = [];
  for (const key of keys) {
    const grp = key.split('/')[0];
    srcAddrs.push(`/io/in/${key}/name`);
    if (HEADAMP_GROUPS.has(grp)) srcAddrs.push(`/io/in/${key}/vph`, `/io/in/${key}/g`);
  }
  const sv = await wing.values(srcAddrs);

  const sources = {};
  for (const key of keys) {
    const [grp, n] = key.split('/');
    sources[key] = {
      grp,
      in: Number(n),
      name: sv[`/io/in/${key}/name`] ?? '',
      phantom: sv[`/io/in/${key}/vph`] ?? null,
      gain: sv[`/io/in/${key}/g`] ?? null,
    };
  }

  return { at: new Date().toISOString(), console: info, stageboxPort, channels, sources };
}

/** Human-readable differences between two snapshots. */
export function diffSnapshots(prev, next) {
  if (!prev) return [];
  const port = next.stageboxPort;
  const changes = [];
  const prevCh = new Map(prev.channels.map((c) => [c.ch, c]));
  for (const c of next.channels) {
    const p = prevCh.get(c.ch);
    if (!p) continue;
    const where = `Ch ${c.ch}${c.name ? ` (${c.name})` : ''}`;
    if (p.name !== c.name) changes.push({ ch: c.ch, kind: 'name', text: `Ch ${c.ch} renamed “${p.name || 'blank'}” → “${c.name || 'blank'}”` });
    const ps = sourceLabel(p.src.grp, p.src.in, prev.stageboxPort);
    const ns = sourceLabel(c.src.grp, c.src.in, port);
    if (ps !== ns) changes.push({ ch: c.ch, kind: 'source', text: `${where} input moved ${ps} → ${ns}` });
    if (p.color !== c.color) {
      const name = (i) => WING_COLORS[i]?.name ?? 'none';
      changes.push({ ch: c.ch, kind: 'color', text: `${where} colour ${name(p.color)} → ${name(c.color)}` });
    }
  }
  for (const [key, s] of Object.entries(next.sources)) {
    const p = prev.sources[key];
    if (!p) continue;
    const label = sourceLabel(s.grp, s.in, port);
    if (p.name !== s.name) changes.push({ kind: 'input-name', text: `${label} renamed “${p.name || 'blank'}” → “${s.name || 'blank'}”` });
    if (p.phantom !== s.phantom && s.phantom != null) changes.push({ kind: 'phantom', text: `${label} 48V ${s.phantom ? 'turned ON' : 'turned off'}` });
  }
  return changes;
}
