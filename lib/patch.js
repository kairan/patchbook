// Reads the console (read-only) and computes what changed between syncs.
import { sourceKey, sourceLabel, stripLabel, outputLabel, outputSourceLabel, WING_COLORS } from '../public/labels.js';
import { msg } from '../public/i18n.js';

export const CHANNELS = 40;
export const AUX_INPUTS = 8;
export const BUSES = 16;
export const MAINS = 4;
export const MATRICES = 8;
export const DCAS = 16;
export const MUTE_GROUPS = 8;
export const FX_SLOTS = 16;
export const STAGEBOX_INPUTS = 32;
export const STAGEBOX_OUTPUTS = 16;

// Input groups that have /io/in/<grp>/<n>/name, and the subset with head amps (gain + 48V).
const NAMED_GROUPS = new Set(['LCL', 'AUX', 'A', 'B', 'C', 'SC', 'USB', 'CRD', 'MOD', 'PLAY', 'AES', 'USR']);
const HEADAMP_GROUPS = new Set(['LCL', 'A', 'B', 'C', 'SC']);

/** [1, 2, …, n] */
export const range = (n) => Array.from({ length: n }, (_, i) => i + 1);

// First pass: enough to know whether a strip is in use.
// `$name`/`$col` are what the desk shows. With `clink` on ("link to source"), that is the input's
// name and colour, and the channel's own `name`/`col` stay hidden.
const INPUT_BASE = ['name', '$name', 'col', '$col', 'clink', 'mute', 'fdr', 'in/conn/grp', 'in/conn/in'];
const CH_BASE = [...INPUT_BASE, 'in/conn/altgrp', 'in/conn/altin'];
// Second pass, only for strips in use: routing and processing.
const MAIN_SENDS = range(MAINS).flatMap((m) => [`main/${m}/on`, `main/${m}/lvl`]);
const BUS_SENDS = range(BUSES).flatMap((b) => [`send/${b}/on`, `send/${b}/lvl`, `send/${b}/mode`]);
const CH_DETAIL = ['tags', 'preins/on', 'preins/ins', 'postins/on', 'postins/ins', ...MAIN_SENDS, ...BUS_SENDS];
const AUX_DETAIL = ['tags', 'preins/on', 'preins/ins', ...MAIN_SENDS, ...BUS_SENDS];
const OUT_STRIP = ['name', 'col', 'mute', 'fdr', 'tags', 'eq/on', 'dyn/on', 'dyn/mdl', 'preins/on', 'preins/ins', 'postins/on', 'postins/ins', 'dly/on', 'dly/dly'];
const BUS_FIELDS = [...OUT_STRIP, 'busmono', ...MAIN_SENDS, ...range(MATRICES).flatMap((x) => [`send/${x}/on`, `send/${x}/lvl`])];
const MAIN_FIELDS = [...OUT_STRIP, 'busmono', ...range(MATRICES).flatMap((x) => [`send/MX${x}/on`, `send/MX${x}/lvl`])];
const MTX_FIELDS = [...OUT_STRIP, 'dir/on', 'dir/in'];

const addrsFor = (prefix, nums, fields) => nums.flatMap((n) => fields.map((f) => `/${prefix}/${n}/${f}`));

function inserts(g) {
  return {
    pre: g('preins/on') && g('preins/ins') && g('preins/ins') !== 'NONE' ? g('preins/ins') : null,
    post: g('postins/on') && g('postins/ins') && g('postins/ins') !== 'NONE' ? g('postins/ins') : null,
    // An insert switched on with no effect chosen does nothing; worth pointing out.
    emptyOn: (g('preins/on') && g('preins/ins') === 'NONE') || (g('postins/on') && g('postins/ins') === 'NONE') ? true : undefined,
  };
}

function inputStrip(g, n, kind) {
  return {
    [kind === 'ch' ? 'ch' : 'n']: n,
    name: g('$name') ?? g('name') ?? '', // the name on the desk
    ownName: g('name') ?? '', // typed into the channel; hidden while linked to the source
    linked: g('clink') ?? null,
    color: g('$col') ?? g('col') ?? null,
    mute: g('mute') ?? null,
    fader: g('fdr') ?? null,
    src: { grp: g('in/conn/grp') ?? 'OFF', in: g('in/conn/in') ?? null },
    ...(kind === 'ch' ? { alt: { grp: g('in/conn/altgrp') ?? 'OFF', in: g('in/conn/altin') ?? null } } : {}),
  };
}

function addDetail(strip, g, { postins = true } = {}) {
  strip.tags = g('tags') ?? '';
  strip.inserts = inserts(postins ? g : (f) => (f.startsWith('postins') ? null : g(f)));
  strip.mains = range(MAINS).map((m) => ({ on: g(`main/${m}/on`) ?? 0, lvl: g(`main/${m}/lvl`) ?? null }));
  strip.sends = range(BUSES).map((b) => ({ on: g(`send/${b}/on`) ?? 0, lvl: g(`send/${b}/lvl`) ?? null, mode: g(`send/${b}/mode`) ?? null }));
}

function outputStripFrom(g, n, extra = {}) {
  return {
    n,
    name: g('name') ?? '',
    color: g('col') ?? null,
    mute: g('mute') ?? null,
    fader: g('fdr') ?? null,
    tags: g('tags') ?? '',
    eq: g('eq/on') ?? 0,
    dyn: g('dyn/on') ? g('dyn/mdl') ?? 'ON' : null,
    inserts: inserts(g),
    delay: g('dly/on') ? Math.round((g('dly/dly') ?? 0) * 10) / 10 : null,
    ...extra,
  };
}

const inUse = (s) => s.src.grp !== 'OFF' || s.name !== '' || (s.fader != null && s.fader > -144);

function outputList(stageboxPort) {
  return [
    ...range(STAGEBOX_OUTPUTS).map((n) => [stageboxPort, n]),
    ...range(8).map((n) => ['LCL', n]),
    ...range(8).map((n) => ['AUX', n]),
    ...range(48).map((n) => ['USB', n]),
  ];
}

function pass1Addresses(stageboxPort) {
  return [
    ...addrsFor('ch', range(CHANNELS), CH_BASE),
    ...addrsFor('aux', range(AUX_INPUTS), INPUT_BASE),
    ...addrsFor('bus', range(BUSES), BUS_FIELDS),
    ...addrsFor('main', range(MAINS), MAIN_FIELDS),
    ...addrsFor('mtx', range(MATRICES), MTX_FIELDS),
    ...addrsFor('dca', range(DCAS), ['name', 'col', 'mute', 'fdr']),
    ...addrsFor('mgrp', range(MUTE_GROUPS), ['name', 'mute']),
    ...addrsFor('fx', range(FX_SLOTS), ['mdl', 'fxmix']),
    ...outputList(stageboxPort).flatMap(([grp, n]) => [`/io/out/${grp}/${n}/grp`, `/io/out/${grp}/${n}/in`]),
  ];
}

function sourceKeys(stageboxPort, strips) {
  const keys = new Set(range(STAGEBOX_INPUTS).map((n) => sourceKey(stageboxPort, n)));
  for (const s of strips) {
    for (const x of [s.src, s.alt].filter(Boolean)) if (NAMED_GROUPS.has(x.grp) && x.in) keys.add(sourceKey(x.grp, x.in));
  }
  return keys;
}

function pass2Addresses(chNums, auxNums, keys) {
  const a = [...addrsFor('ch', chNums, CH_DETAIL), ...addrsFor('aux', auxNums, AUX_DETAIL)];
  for (const key of keys) {
    a.push(`/io/in/${key}/name`, `/io/in/${key}/mode`, `/io/in/${key}/col`);
    if (HEADAMP_GROUPS.has(key.split('/')[0])) a.push(`/io/in/${key}/vph`, `/io/in/${key}/g`);
  }
  return a;
}

/** Every address a sync of this snapshot reads (used to take an offline copy of the console). */
export function syncAddresses(snap) {
  const strips = [...snap.channels, ...(snap.aux ?? [])];
  return [
    ...pass1Addresses(snap.stageboxPort),
    ...pass2Addresses(snap.channels.filter(inUse).map((c) => c.ch), (snap.aux ?? []).filter(inUse).map((a) => a.n), sourceKeys(snap.stageboxPort, strips)),
  ];
}

export async function readConsole(wing, { stageboxPort = 'A' } = {}) {
  const info = await wing.info();
  if (!info) throw msgError('No reply from a WING at {ip}. Check the IP address and that this computer is on the console’s network.', { ip: wing.host });

  // Pass 1: channel and aux basics, plus everything on the output side.
  const outputs = outputList(stageboxPort);
  const v = await wing.values(pass1Addresses(stageboxPort), 32);
  const getter = (prefix, n) => (f) => v[`/${prefix}/${n}/${f}`];

  const channels = range(CHANNELS).map((ch) => inputStrip(getter('ch', ch), ch, 'ch'));
  if (channels.every((c) => c.name === '' && c.fader == null)) {
    throw msgError('The WING answered but returned no channel data. Is OSC enabled on the console?');
  }
  const aux = range(AUX_INPUTS).map((n) => inputStrip(getter('aux', n), n, 'aux'));

  // Pass 2: sends, main assigns, inserts and tags for strips in use; input names, gain, 48V, mono/stereo.
  const keys = sourceKeys(stageboxPort, [...channels, ...aux]);
  const detailAddrs = pass2Addresses(channels.filter(inUse).map((c) => c.ch), aux.filter(inUse).map((a) => a.n), keys);
  Object.assign(v, await wing.values(detailAddrs, 32));

  for (const c of channels) if (inUse(c)) addDetail(c, getter('ch', c.ch));
  for (const a of aux) if (inUse(a)) addDetail(a, getter('aux', a.n), { postins: false });

  const sources = {};
  for (const key of keys) {
    const [grp, n] = key.split('/');
    sources[key] = {
      grp,
      in: Number(n),
      name: v[`/io/in/${key}/name`] ?? '',
      mode: v[`/io/in/${key}/mode`] ?? null,
      phantom: v[`/io/in/${key}/vph`] ?? null,
      gain: v[`/io/in/${key}/g`] ?? null,
      color: v[`/io/in/${key}/col`] ?? null, // the input's own colour (Routing → Inputs), 1..12
    };
  }

  const buses = range(BUSES).map((n) => {
    const g = getter('bus', n);
    return outputStripFrom(g, n, {
      mono: g('busmono') ?? null,
      mains: range(MAINS).map((m) => ({ on: g(`main/${m}/on`) ?? 0, lvl: g(`main/${m}/lvl`) ?? null })),
      mtx: range(MATRICES).map((x) => ({ on: g(`send/${x}/on`) ?? 0, lvl: g(`send/${x}/lvl`) ?? null })),
    });
  });
  const mains = range(MAINS).map((n) => {
    const g = getter('main', n);
    return outputStripFrom(g, n, {
      mono: g('busmono') ?? null,
      mtx: range(MATRICES).map((x) => ({ on: g(`send/MX${x}/on`) ?? 0, lvl: g(`send/MX${x}/lvl`) ?? null })),
    });
  });
  const matrices = range(MATRICES).map((n) => {
    const g = getter('mtx', n);
    return outputStripFrom(g, n, { direct: g('dir/on') && g('dir/in') && g('dir/in') !== 'OFF' ? g('dir/in') : null });
  });
  const dcas = range(DCAS).map((n) => {
    const g = getter('dca', n);
    return { n, name: g('name') ?? '', color: g('col') ?? null, mute: g('mute') ?? null, fader: g('fdr') ?? null };
  });
  const muteGroups = range(MUTE_GROUPS).map((n) => ({ n, name: v[`/mgrp/${n}/name`] ?? '', mute: v[`/mgrp/${n}/mute`] ?? null }));
  const fx = range(FX_SLOTS).map((n) => ({ n, model: v[`/fx/${n}/mdl`] ?? null, mix: v[`/fx/${n}/fxmix`] ?? null }));
  const outs = outputs.map(([grp, n]) => ({
    grp, n, src: { grp: v[`/io/out/${grp}/${n}/grp`] ?? 'OFF', in: v[`/io/out/${grp}/${n}/in`] ?? null },
  }));

  return {
    at: new Date().toISOString(), console: info, stageboxPort,
    channels, aux, sources, buses, mains, matrices, dcas, muteGroups, fx, outputs: outs,
  };
}

/** An Error whose message the server can translate (err.msg). */
export function msgError(s, vars) {
  const m = msg(s, vars);
  return Object.assign(new Error(m.text), { msg: m.msg });
}

/** Human-readable differences between two snapshots. Older snapshots may lack the newer sections. */
export function diffSnapshots(prev, next) {
  if (!prev) return [];
  const port = next.stageboxPort;
  const changes = [];
  const colour = (i) => ({ t: WING_COLORS[i]?.name ?? 'none' });
  const named = (x) => (x ? x : { t: 'blank' });

  const inputDiff = (kind, prevList, nextList, id) => {
    if (!prevList || !nextList) return;
    const prevMap = new Map(prevList.map((s) => [s[id], s]));
    for (const s of nextList) {
      const p = prevMap.get(s[id]);
      if (!p) continue;
      const label = stripLabel(kind, s[id]);
      const where = `${label}${s.name ? ` (${s.name})` : ''}`;
      const extra = kind === 'ch' ? { ch: s.ch } : {};
      const comparable = ('linked' in p) === ('linked' in s); // older snapshots stored the hidden name/colour
      if (comparable && p.name !== s.name) changes.push({ ...extra, kind: 'name', ...msg('{what} renamed “{from}” → “{to}”', { what: label, from: named(p.name), to: named(s.name) }) });
      const ps = sourceLabel(p.src.grp, p.src.in, prev.stageboxPort);
      const ns = sourceLabel(s.src.grp, s.src.in, port);
      if (ps !== ns) changes.push({ ...extra, kind: 'source', ...msg('{what} input moved {from} → {to}', { what: where, from: { t: ps }, to: { t: ns } }) });
      if (comparable && p.color !== s.color) changes.push({ ...extra, kind: 'color', ...msg('{what} colour {from} → {to}', { what: where, from: colour(p.color), to: colour(s.color) }) });
    }
  };
  inputDiff('ch', prev.channels, next.channels, 'ch');
  inputDiff('aux', prev.aux, next.aux, 'n');

  for (const [key, s] of Object.entries(next.sources)) {
    const p = prev.sources[key];
    if (!p) continue;
    const label = sourceLabel(s.grp, s.in, port);
    if (p.name !== s.name) changes.push({ kind: 'input-name', ...msg('{what} renamed “{from}” → “{to}”', { what: label, from: named(p.name), to: named(s.name) }) });
    if (p.phantom !== s.phantom && s.phantom != null) changes.push({ kind: 'phantom', ...msg(s.phantom ? '{what} 48V turned ON' : '{what} 48V turned off', { what: label }) });
  }

  for (const [kind, list] of [['bus', 'buses'], ['main', 'mains'], ['mtx', 'matrices'], ['dca', 'dcas']]) {
    if (!prev[list] || !next[list]) continue;
    for (const s of next[list]) {
      const p = prev[list][s.n - 1];
      if (p && p.name !== s.name) changes.push({ kind: 'name', ...msg('{what} renamed “{from}” → “{to}”', { what: stripLabel(kind, s.n), from: named(p.name), to: named(s.name) }) });
    }
  }
  if (prev.fx && next.fx) {
    for (const f of next.fx) {
      const p = prev.fx[f.n - 1];
      if (p && p.model !== f.model) changes.push({ kind: 'fx', ...msg('FX {n} changed {from} → {to}', { n: f.n, from: p.model ?? { t: 'empty' }, to: f.model ?? { t: 'empty' } }) });
    }
  }
  if (prev.outputs && next.outputs) {
    const prevOut = new Map(prev.outputs.map((o) => [`${o.grp}/${o.n}`, o]));
    for (const o of next.outputs) {
      const p = prevOut.get(`${o.grp}/${o.n}`);
      if (p && (p.src.grp !== o.src.grp || p.src.in !== o.src.in)) {
        const was = outputSourceLabel(p.src.grp, p.src.in, prev.stageboxPort);
        changes.push({ kind: 'output', ...msg('{what} now fed from {to} (was {from})', { what: outputLabel(o.grp, o.n, port), to: { t: outputSourceLabel(o.src.grp, o.src.in, port) }, from: { t: was } }) });
      }
    }
  }
  return changes;
}
