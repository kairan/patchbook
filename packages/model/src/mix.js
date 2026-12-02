// Works out the mix from a snapshot: who feeds each bus/main/matrix, where each one goes out,
// DCA and mute group members, which effects are used where, and what each S32 jack does.
// Shared by the server (overview) and the browser (tabs). Read-only: nothing here talks to the console.
import { sourceKey, sourceLabel, stripLabel, outputStrip, outputSourceLabel, outputLabel, parseTags, inputsUsed, inputLabel, channelLabel } from './labels.js';

const OFF = -144;
const audible = (send) => send && send.on && send.lvl != null && send.lvl > OFF;

/** Overlay live mute/fader/name/colour changes (since the last sync) on a snapshot. */
export function withLive(snap, liveCh = {}, liveStrips = {}) {
  const merge = (s, lv) => (lv ? { ...s, ...lv } : s);
  const list = (arr, kind) => arr?.map((s) => merge(s, liveStrips[`${kind}/${s.n}`]));
  return {
    ...snap,
    channels: snap.channels.map((c) => merge(c, liveCh[c.ch])),
    aux: list(snap.aux, 'aux'),
    buses: list(snap.buses, 'bus'),
    mains: list(snap.mains, 'main'),
    matrices: list(snap.matrices, 'mtx'),
    dcas: list(snap.dcas, 'dca'),
    muteGroups: list(snap.muteGroups, 'mgrp'),
  };
}

export function mixModel(snap) {
  const port = snap.stageboxPort;
  const busName = (n) => snap.buses?.[n - 1]?.name ?? '';

  // Every input strip (channels, then aux) with the name the console would show.
  const inputs = [
    ...snap.channels.map((c) => ({ ...c, kind: 'ch', n: c.ch })),
    ...(snap.aux ?? []).map((a) => ({ ...a, kind: 'aux' })),
  ].map((s) => {
    const src = snap.sources[sourceKey(s.src.grp, s.src.in)];
    const pair = outputStrip(s.src.grp, s.src.in);
    const srcName = src?.name ?? (pair?.kind === 'bus' ? busName(pair.n) : '');
    // s.name is what the desk shows; when the channel is linked to its source, that's the input's name.
    const nm = s.linked != null ? { text: s.name || '', inherited: !!s.linked && !!s.name } : channelLabel(s.name, srcName);
    return {
      ...s,
      label: stripLabel(s.kind, s.n),
      display: nm.text,
      inherited: nm.inherited,
      srcName,
      srcLabel: inputLabel(s.src, snap.sources, port),
      phantom: src?.phantom ?? null,
      gain: src?.gain ?? null,
      stereo: inputsUsed(s.src, snap.sources).length === 2,
      patched: s.src.grp !== 'OFF',
    };
  });
  const ref = (s) => ({ kind: s.kind, n: s.n, label: s.label ?? stripLabel(s.kind, s.n), name: s.display ?? s.name ?? '', mute: s.mute, fader: s.fader });

  // Physical outputs, grouped by the bus/main/matrix that feeds them.
  const outsOf = {};
  const outputs = (snap.outputs ?? []).map((o) => {
    const strip = outputStrip(o.src.grp, o.src.in);
    const row = { ...o, label: outputLabel(o.grp, o.n, port), srcLabel: outputSourceLabel(o.src.grp, o.src.in, port), strip };
    if (strip) (outsOf[`${strip.kind}/${strip.n}`] ??= []).push(row);
    return row;
  });

  const buses = (snap.buses ?? []).map((b) => {
    const feeds = inputs.filter((s) => audible(s.sends?.[b.n - 1])).map((s) => ({ ...ref(s), lvl: s.sends[b.n - 1].lvl, mode: s.sends[b.n - 1].mode }));
    const returns = inputs.filter((s) => outputStrip(s.src.grp, s.src.in)?.kind === 'bus' && outputStrip(s.src.grp, s.src.in).n === b.n).map(ref);
    return { ...b, kind: 'bus', label: stripLabel('bus', b.n), feeds, outs: outsOf[`bus/${b.n}`] ?? [], returns };
  });

  const mains = (snap.mains ?? []).map((m) => {
    const fromInputs = inputs.filter((s) => s.mains?.[m.n - 1]?.on).map((s) => ({ ...ref(s), lvl: s.mains[m.n - 1].lvl }));
    const fromBuses = buses.filter((b) => b.mains?.[m.n - 1]?.on).map((b) => ({ ...ref(b), lvl: b.mains[m.n - 1].lvl }));
    return { ...m, kind: 'main', label: stripLabel('main', m.n), feeds: [...fromInputs, ...fromBuses], outs: outsOf[`main/${m.n}`] ?? [] };
  });

  const matrices = (snap.matrices ?? []).map((x) => {
    const feeds = [
      ...buses.filter((b) => audible(b.mtx?.[x.n - 1])).map((b) => ({ ...ref(b), lvl: b.mtx[x.n - 1].lvl })),
      ...mains.filter((m) => audible(m.mtx?.[x.n - 1])).map((m) => ({ ...ref(m), lvl: m.mtx[x.n - 1].lvl })),
    ];
    const outs = outsOf[`mtx/${x.n}`] ?? [];
    return { ...x, kind: 'mtx', label: stripLabel('mtx', x.n), feeds, outs, used: feeds.length > 0 || outs.length > 0 || !!x.direct || !!x.name };
  });

  // DCA and mute group membership comes from each strip's tags (#D1, #M2…).
  const tagged = [...inputs, ...buses, ...mains, ...matrices].map((s) => ({ s, t: parseTags(s.tags) }));
  const dcas = (snap.dcas ?? []).map((d) => ({ ...d, kind: 'dca', label: stripLabel('dca', d.n), members: tagged.filter((x) => x.t.dca.includes(d.n)).map((x) => ref(x.s)) }));
  const muteGroups = (snap.muteGroups ?? []).map((g) => ({ ...g, label: `Mute group ${g.n}`, members: tagged.filter((x) => x.t.mgrp.includes(g.n)).map((x) => ref(x.s)) }));

  // Effects: a slot is "used" when some strip has it as a pre or post insert.
  const fx = (snap.fx ?? []).map((f) => {
    const users = [];
    for (const s of [...inputs, ...buses, ...mains, ...matrices]) {
      if (s.inserts?.pre === `FX${f.n}`) users.push({ ...ref(s), where: 'pre insert' });
      if (s.inserts?.post === `FX${f.n}`) users.push({ ...ref(s), where: 'post insert' });
    }
    return { ...f, users, loaded: !!f.model && f.model !== 'NONE' };
  });
  const emptyInserts = [...inputs, ...buses, ...mains, ...matrices].filter((s) => s.inserts?.emptyOn).map(ref);

  // The S32: what each input jack feeds (stereo pairs count both jacks) and what each output carries.
  const jackFeeds = {};
  for (const s of inputs) {
    for (const src of [s.src, s.alt].filter(Boolean)) {
      if (src.grp !== port) continue;
      const used = inputsUsed(src, snap.sources);
      used.forEach((n, i) => (jackFeeds[n] ??= []).push({ ...ref(s), side: used.length === 2 ? (i ? 'R' : 'L') : null, alt: src === s.alt }));
    }
  }
  const stripByRef = (r) => ({ bus: buses, main: mains, mtx: matrices }[r.kind]?.[r.n - 1]);
  const stagebox = {
    inputs: Array.from({ length: 32 }, (_, i) => {
      const n = i + 1;
      const src = snap.sources[sourceKey(port, n)] ?? {};
      return { n, label: sourceLabel(port, n, port), name: src.name ?? '', phantom: src.phantom, gain: src.gain, stereo: src.mode === 'ST', feeds: jackFeeds[n] ?? [] };
    }),
    outputs: outputs.filter((o) => o.grp === port).map((o) => ({ ...o, name: o.strip ? stripByRef(o.strip)?.name ?? '' : '' })),
  };
  const otherOutputs = outputs.filter((o) => o.grp !== port && o.grp !== 'USB').map((o) => ({ ...o, name: o.strip ? stripByRef(o.strip)?.name ?? '' : '' }));

  return { inputs, buses, mains, matrices, dcas, muteGroups, fx, emptyInserts, stagebox, otherOutputs };
}
