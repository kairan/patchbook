// Findings from the mix review, checked live against the console, and the ONLY code in
// Patchbook that writes to the WING. Writes happen only through applyChanges()/undo, which the
// server calls after the user confirms in the Fixes tab. Every write is verified by reading it back.
import { stripLabel, parseTags } from '../public/labels.js';
import { mixModel } from '../public/mix.js';

const BANDS = ['l', '1', '2', '3', '4', 'h'];
const REVERBS = new Set(['PLATE', 'HALL', 'ROOM', 'CHAMBER', 'AMBI', 'VSS3', 'LEXHALL', 'LEXPLATE']);
const range = (n) => Array.from({ length: n }, (_, i) => i + 1);

// ---- typed reads --------------------------------------------------------------
// WING replies ,sff (text, raw 0..1, float) for floats, ,sfi (text, raw, int) for ints and ,s for
// strings/enums. We keep the type so a write uses the same one (,f -20 means -20 dB, not 0..1).
function typed(msg) {
  if (!msg || !msg.args.length) return null;
  if (msg.types === 'sff') return { type: 'f', value: msg.args[2], text: String(msg.args[0]) };
  if (msg.types === 'sfi') return { type: 'i', value: msg.args[2], text: String(msg.args[0]) };
  return { type: 's', value: String(msg.args[0]), text: String(msg.args[0]) };
}

export async function readTyped(wing, addrs, concurrency = 32) {
  const out = {};
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, addrs.length) }, async () => {
    while (i < addrs.length) {
      const a = addrs[i++];
      out[a] = typed(await wing.query(a, { timeout: 400, retries: 2 }));
    }
  }));
  return out;
}

function sameValue(a, b, type) {
  if (type === 's') return String(a) === String(b);
  if (a == null || b == null) return false;
  return Math.abs(a - b) <= Math.max(0.05, Math.abs(b) * 0.02); // the console snaps some values to its own steps
}

// ---- what to read for the checks ---------------------------------------------
export function checkAddresses(snap) {
  const a = [];
  const chIn = snap.channels.filter((c) => c.sends).map((c) => c.ch);
  for (const ch of chIn) {
    for (const f of ['pan', 'gate/on', 'gate/thr', 'gate/att', 'gate/rel', 'dyn/on', 'dyn/mdl', 'dyn/thr', 'dyn/ratio', 'flt/lc', 'flt/lcf', 'eq/on',
      ...BANDS.flatMap((b) => [`eq/${b}g`, `eq/${b}f`]), 'preins/on', 'preins/ins', 'postins/on', 'postins/ins', 'tags', 'name', ...range(4).map((m) => `main/${m}/on`)]) {
      a.push(`/ch/${ch}/${f}`);
    }
  }
  for (const x of (snap.aux ?? []).filter((s) => s.sends)) for (const f of ['preins/on', 'preins/ins', 'tags', ...range(4).map((m) => `main/${m}/on`)]) a.push(`/aux/${x.n}/${f}`);
  for (const [p, list] of [['bus', snap.buses], ['main', snap.mains], ['mtx', snap.matrices]]) {
    for (const s of list ?? []) for (const f of ['preins/on', 'preins/ins', 'postins/on', 'postins/ins', 'dyn/on']) a.push(`/${p}/${s.n}/${f}`);
  }
  for (const f of snap.fx ?? []) a.push(`/fx/${f.n}/fxmix`);
  for (let n = 1; n <= 32; n++) a.push(`/io/in/${snap.stageboxPort}/${n}/g`);
  return a;
}

// ---- the findings ---------------------------------------------------------------
// Each finding: { id, report, severity, title, why, fix, status: 'fixable'|'manual'|'ok', defaultOn (always false), changes, items }
// A change: { address, label, type, from, to, fromText, toText }.
export function findings(snap, st) {
  const mix = mixModel(snap);
  const v = (addr) => st[addr]?.value;
  const name = (s) => `${stripLabel(s.kind, s.n)}${s.display || s.name ? ` ${s.display || s.name}` : ''}`;
  const prefix = (s) => `/${s.kind}/${s.n}`;
  const inputs = mix.inputs.filter((s) => s.sends);
  const channels = inputs.filter((s) => s.kind === 'ch');
  const change = (address, label, to, toText) => {
    const cur = st[address];
    if (!cur) return null;
    const val = cur.type === 's' ? String(to) : Number(to);
    if (sameValue(cur.value, val, cur.type)) return null;
    const onOff = cur.type === 'i' && /\/on$/.test(address);
    return { address, label, type: cur.type, from: cur.value, to: val, fromText: onOff ? (cur.value ? 'on' : 'off') : cur.text, toText: toText ?? String(to) };
  };
  const out = [];
  const add = (f) => {
    const changes = (f.changes ?? []).filter(Boolean);
    const status = changes.length ? 'fixable' : f.items?.length ? 'manual' : 'ok';
    // Nothing is pre-selected: the person ticks each fix they want.
    out.push({ ...f, changes, items: f.items ?? [], status, defaultOn: false });
  };
  const dcaNamed = (re) => new Set(mix.dcas.filter((d) => re.test(d.name)).map((d) => d.n));

  // 1. Voices and speech mics sent to the subwoofer.
  const sub = mix.mains.find((m) => /SUB/i.test(m.name));
  const vocalDcas = dcaNamed(/VOZ|VOCAL|PREG|SPEECH|FALA/i);
  // A voice comes from a mic input (stage box or local), not from playback such as the projector or a computer.
  const MIC_GROUPS = new Set(['A', 'B', 'C', 'SC', 'LCL']);
  const isVoice = (s) => MIC_GROUPS.has(s.src.grp)
    && (/VOZ|VOCAL|TALK|CORAL|CHOIR|^SF |PASTOR|PREG/i.test(s.display) || parseTags(v(`${prefix(s)}/tags`) ?? s.tags).dca.some((d) => vocalDcas.has(d)));
  add({
    id: 'voices-in-sub', report: 1, severity: 'hi',
    title: `Voices and speech mics are sent to the ${sub ? sub.name : 'sub'}`,
    why: 'Voices have no useful low end for a subwoofer. Sending them there muddies the sound, raises the risk of low-frequency feedback and uses the power the sub needs for kick and bass.',
    fix: `Turn off the send to ${sub ? stripLabel('main', sub.n) + ' (' + sub.name + ')' : 'the sub'} on these channels.`,
    changes: sub ? channels.filter((s) => isVoice(s) && v(`${prefix(s)}/main/${sub.n}/on`)).map((s) => change(`${prefix(s)}/main/${sub.n}/on`, `${name(s)}: send to ${sub.name}`, 0, 'off')) : [],
  });

  // 2. Drum gates that open slowly or close instantly.
  add({
    id: 'gate-timing', report: 2, severity: 'hi',
    title: 'Gates that open slowly or slam shut',
    why: 'A slow gate attack eats the start of each hit (the punch). A release of a few milliseconds cuts the sound off abruptly and can click.',
    fix: 'Attack to 1 ms, and release to 150 ms where it is shorter than 100 ms.',
    changes: channels.filter((s) => v(`${prefix(s)}/gate/on`) && (v(`${prefix(s)}/gate/att`) >= 40 || v(`${prefix(s)}/gate/rel`) < 100)).flatMap((s) => [
      v(`${prefix(s)}/gate/att`) >= 40 ? change(`${prefix(s)}/gate/att`, `${name(s)}: gate attack`, 1, '1 ms') : null,
      v(`${prefix(s)}/gate/rel`) < 100 ? change(`${prefix(s)}/gate/rel`, `${name(s)}: gate release`, 150, '150 ms') : null,
    ]),
  });

  // 3. Click (or anything) pinned at +10 dB in several monitor mixes.
  const maxed = inputs.filter((s) => s.sends.filter((x) => x.on && x.lvl >= 9.5).length >= 3);
  add({
    id: 'maxed-sends', report: 3, severity: 'hi',
    title: 'Sends at maximum (+10 dB) in several monitor mixes',
    why: 'If a musician asks for more, there is nowhere left to go. It usually means the signal arrives too quietly at the console.',
    fix: 'Raise the level at the source (phone, laptop or click app), then bring these sends down towards 0 dB. Patchbook can’t do this for you: lowering the sends alone would make it quieter.',
    items: maxed.map((s) => `${name(s)}: ${s.sends.filter((x) => x.on && x.lvl >= 9.5).length} sends at +10 dB`),
  });

  // 4. Inserts switched on with no effect chosen.
  const allStrips = [...inputs, ...mix.buses, ...mix.mains, ...mix.matrices];
  add({
    id: 'empty-insert', report: 4, severity: 'hi',
    title: 'Insert switched on with no effect chosen',
    why: 'It does nothing, and it hides the fact that an effect someone set up is missing. (Report item 4, Bus 13 VIOLAO REVERB, was fixed on the desk at about 10:00 — it now has FX8.)',
    fix: 'Switch the empty insert off. If an effect should be there, choose it on the desk instead.',
    changes: allStrips.flatMap((s) => ['preins', 'postins'].map((k) =>
      v(`${prefix(s)}/${k}/on`) && v(`${prefix(s)}/${k}/ins`) === 'NONE' ? change(`${prefix(s)}/${k}/on`, `${name(s)}: ${k === 'preins' ? 'pre' : 'post'} insert`, 0, 'off') : null)),
  });

  // 5. Stream / LIVE main.
  const liveMain = mix.mains.find((m) => /LIVE|STREAM/i.test(m.name));
  const usbInputs = channels.filter((s) => s.src.grp === 'USB');
  add({
    id: 'live-main', report: 5, severity: 'hi',
    title: `The ${liveMain?.name ?? 'stream'} output is almost silent, and computer playback doesn’t reach it`,
    why: 'If you stream or record from this main, it is muted right now, and music or videos from the computer would not be in the stream.',
    fix: 'Send the computer channel to the stream main (only if you stream from it). Raise its fader by hand before the service: Patchbook won’t move a main fader.',
    changes: liveMain ? usbInputs.filter((s) => !v(`${prefix(s)}/main/${liveMain.n}/on`)).map((s) => change(`${prefix(s)}/main/${liveMain.n}/on`, `${name(s)}: send to ${liveMain.name}`, 1, 'on')) : [],
    items: liveMain && liveMain.fader != null && liveMain.fader < -60 ? [`${stripLabel('main', liveMain.n)} ${liveMain.name} fader is at ${liveMain.fader.toFixed(1)} dB`] : [],
  });

  // 6. Kick, snare and surdo panned off centre.
  // Judge by the channel's own name when it has one; the input label may be out of date.
  const centreable = channels.filter((s) => /BUMBO|KICK|CAIXA|SNARE|ESTEIRA|SURDO/i.test(s.name || s.srcName) && Math.abs(v(`${prefix(s)}/pan`) ?? 0) > 10);
  add({
    id: 'kit-pan', report: 6, severity: 'mid',
    title: 'Kick, snare and surdo panned to one side',
    why: 'The kit sits centre stage, but these channels are panned right, so one side of the room hears less drums.',
    fix: 'Pan them to the centre.',
    changes: centreable.map((s) => change(`${prefix(s)}/pan`, `${name(s)}: pan`, 0, 'centre')),
  });

  // 7. Reverb inserted straight into an input channel.
  const reverbInserts = inputs.flatMap((s) => ['pre', 'post'].map((k) => s.inserts?.[k]).filter(Boolean).map((slot) => ({ s, slot: Number(slot.replace('FX', '')) })))
    .filter(({ slot }) => REVERBS.has(snap.fx?.[slot - 1]?.model) && (v(`/fx/${slot}/fxmix`) ?? 0) > 30);
  add({
    id: 'reverb-insert', report: 7, severity: 'mid',
    title: 'Reverb inserted directly on a channel',
    why: 'The reverb can’t be controlled apart from the channel, goes to the monitors too, and at this mix the channel is mostly reverb.',
    fix: 'Bring the effect mix down to 20%. (Moving it to a reverb bus, like the vocals use, is better but has to be done on the desk.)',
    changes: reverbInserts.map(({ s, slot }) => change(`/fx/${slot}/fxmix`, `FX ${slot} (on ${name(s)}): mix`, 20, '20%')),
  });

  // 8. Two channels on the same mic with gates that open at different points.
  const pairs = [];
  const bySource = {};
  for (const s of channels.filter((x) => x.patched && v(`${prefix(x)}/gate/on`))) (bySource[`${s.src.grp}/${s.src.in}`] ??= []).push(s);
  for (const group of Object.values(bySource).filter((g) => g.length > 1)) {
    const ref = [...group].sort((a, b) => (b.fader ?? -144) - (a.fader ?? -144))[0];
    if (v(`${prefix(ref)}/gate/thr`) == null || v(`${prefix(ref)}/gate/att`) == null) continue;
    for (const s of group.filter((x) => x !== ref)) {
      pairs.push(change(`${prefix(s)}/gate/thr`, `${name(s)}: gate threshold (match ${stripLabel('ch', ref.n)})`, v(`${prefix(ref)}/gate/thr`), `${v(`${prefix(ref)}/gate/thr`)} dB`));
      pairs.push(change(`${prefix(s)}/gate/att`, `${name(s)}: gate attack (match ${stripLabel('ch', ref.n)})`, v(`${prefix(ref)}/gate/att`), `${v(`${prefix(ref)}/gate/att`)} ms`));
    }
  }
  add({
    id: 'split-gates', report: 8, severity: 'mid',
    title: 'Channels on the same mic whose gates open at different points',
    why: 'On soft hits only one of them opens, so the sound changes with how hard the drum is played.',
    fix: 'Give the quieter channel the same gate threshold and attack as the main one.',
    changes: pairs,
  });

  // 9. Compressor switched on with a threshold it never reaches.
  add({
    id: 'idle-comp', report: 9, severity: 'mid',
    title: 'Compressor switched on but never working',
    why: 'With the threshold at 0 dB the voice never reaches it, so there is no automatic level control.',
    fix: 'Set the threshold to −20 dB, like the other voices, then adjust by ear.',
    changes: channels.filter((s) => v(`${prefix(s)}/dyn/on`) && v(`${prefix(s)}/dyn/mdl`) === 'COMP' && v(`${prefix(s)}/dyn/thr`) >= -2)
      .map((s) => change(`${prefix(s)}/dyn/thr`, `${name(s)}: compressor threshold`, -20, '−20 dB')),
  });

  // 10. Compressor used as a brick-wall limiter on an instrument.
  add({
    id: 'heavy-ratio', report: 10, severity: 'mid',
    title: 'Instrument squashed by a very high compressor ratio',
    why: 'At 100:1 everything above the threshold comes out at the same level, so the instrument loses its dynamics.',
    fix: 'Set the ratio to 4:1.',
    changes: channels.filter((s) => v(`${prefix(s)}/dyn/on`) && v(`${prefix(s)}/dyn/ratio`) >= 20).map((s) => change(`${prefix(s)}/dyn/ratio`, `${name(s)}: compressor ratio`, 4, '4:1')),
  });

  // 11. EQ boosting frequencies that the low cut removes anyway.
  add({
    id: 'eq-under-lowcut', report: 11, severity: 'mid',
    title: 'EQ boosting below the low-cut filter',
    why: 'The two settings cancel out; the boost was probably set there by accident.',
    fix: 'Set that EQ band back to 0 dB.',
    changes: channels.filter((s) => v(`${prefix(s)}/eq/on`) && v(`${prefix(s)}/flt/lc`)).flatMap((s) => BANDS.filter((b) => b !== 'l' && b !== 'h')
      .filter((b) => v(`${prefix(s)}/eq/${b}g`) > 0.5 && v(`${prefix(s)}/eq/${b}f`) < v(`${prefix(s)}/flt/lcf`))
      .map((b) => change(`${prefix(s)}/eq/${b}g`, `${name(s)}: EQ band ${b} (+${v(`${prefix(s)}/eq/${b}g`).toFixed(1)} dB at ${Math.round(v(`${prefix(s)}/eq/${b}f`))} Hz)`, 0, '0 dB'))),
  });

  // 12. No limiter on monitor mixes.
  const monitors = mix.buses.filter((b) => b.mono === 1 && b.outs.length && !v(`/bus/${b.n}/dyn/on`));
  add({
    id: 'monitor-limiters', report: 12, severity: 'mid',
    title: 'No limiter on the monitor mixes or the PA',
    why: 'A dropped mic or a burst of feedback goes straight to the musicians’ ears (especially in-ears) and the speakers.',
    fix: 'Set up a limiter on each in-ear mix on the desk. Patchbook doesn’t do this: the right limiter depends on the in-ears and has to be set by ear.',
    items: monitors.map((b) => `${b.label} ${b.name}`),
  });

  // 13. Channel names that belong to a different mic.
  // With "link to source" on, the desk shows the input's name and the channel's own name stays hidden.
  // A leftover hidden name reappears (wrongly) if someone switches the link off.
  add({
    id: 'hidden-names', report: 13, severity: 'low',
    title: 'Old hidden names on channels linked to their input',
    why: 'These channels show the input’s name on the desk, which is right. Their own name is an old leftover that stays hidden, but it comes back if someone switches off “link to source”.',
    fix: 'Clear the channel’s own name on the desk, or leave it if nobody switches the link off.',
    items: channels.filter((s) => s.linked && s.ownName && s.ownName !== s.name)
      .map((s) => `${stripLabel('ch', s.n)} shows ${s.name || '(no name)'} from ${s.srcLabel}; its hidden own name is ${s.ownName}`),
  });

  // 14. A DCA named after a channel that isn't in it.
  const dcaFixes = [];
  for (const s of channels.filter((x) => x.patched && x.display)) {
    const tags = v(`${prefix(s)}/tags`) ?? '';
    const missing = mix.dcas.filter((d) => d.name && !parseTags(tags).dca.includes(d.n) && d.name.toUpperCase().split(/\s+/)
      .filter((w) => w.length >= 5).some((w) => s.display.toUpperCase().startsWith(w.slice(0, 6))));
    if (!missing.length) continue;
    const added = missing.map((d) => `#D${d.n}`).join(',');
    dcaFixes.push(change(`${prefix(s)}/tags`, `${name(s)}: add to ${missing.map((d) => `${d.label} ${d.name}`).join(', ')}`,
      tags ? `${tags},${added}` : added, `in ${missing.map((d) => d.label).join(', ')}`));
  }
  add({
    id: 'dca-member', report: 14, severity: 'low',
    title: 'A DCA named after a channel that isn’t in it',
    why: 'Raising the DCA does nothing to that channel.',
    fix: 'Add the channel to the DCA.',
    changes: dcaFixes,
  });

  // 15. Unused stage box inputs with gain left up.
  const routedDirect = new Set((snap.outputs ?? []).filter((o) => o.grp !== 'USB' && o.src.grp === snap.stageboxPort).map((o) => o.src.in));
  const idleHot = mix.stagebox.inputs.filter((j) => !j.feeds.length && !routedDirect.has(j.n) && (v(`/io/in/${snap.stageboxPort}/${j.n}/g`) ?? 0) > 20);
  add({
    id: 'idle-gain', report: 15, severity: 'low',
    title: 'Unused stage box inputs with the gain left up',
    why: 'Leftovers make the desk harder to read, and an unused input with high gain is noise waiting to be patched in.',
    fix: 'Set the gain of these unused inputs to 0 dB.',
    changes: idleHot.map((j) => change(`/io/in/${snap.stageboxPort}/${j.n}/g`, `S32 ${j.n}${j.name ? ` (${j.name})` : ''}: gain`, 0, '0 dB')),
  });

  // 16. Effects loaded but unused.
  add({
    id: 'fx-unused', report: 16, severity: 'low',
    title: 'Effects loaded but not used',
    why: 'Harmless, but it makes it hard to know which effect does what.',
    fix: 'Clear them on the desk if nobody needs them. Patchbook leaves them alone: a scene may rely on them.',
    items: mix.fx.filter((f) => f.loaded && !f.users.length).map((f) => `FX ${f.n}: ${f.model}`),
  });

  // 17. USB recording.
  const recorded = new Set((snap.outputs ?? []).filter((o) => o.grp === 'USB' && o.src.grp === snap.stageboxPort).map((o) => o.src.in));
  const unrecorded = mix.stagebox.inputs.filter((j) => j.feeds.length && !recorded.has(j.n));
  add({
    id: 'usb-recording', report: 17, severity: 'low',
    title: 'Inputs in use that are not sent to USB for recording',
    why: 'If you record multitrack on the computer, these inputs are not recorded. (The report said only S32 1–8 were recorded; that was wrong: USB 1–32 carry all 32 S32 inputs.)',
    fix: 'If you record, route these inputs to USB on the desk.',
    items: recorded.size ? unrecorded.map((j) => `S32 ${j.n}${j.name ? ` (${j.name})` : ''}`) : [],
  });

  // Not in the report: mute groups active right now.
  const active = mix.muteGroups.filter((g) => g.mute);
  add({
    id: 'mute-groups', report: null, severity: 'info',
    title: 'Mute groups active right now',
    why: 'Every member is muted. Normal outside a service; check before you start.',
    fix: 'Release them on the desk when the service starts.',
    items: active.map((g) => `${g.label} ${g.name}${g.members.length ? ` (${g.members.length} channels)` : ' (no channels)'}`),
  });

  const claimed = new Map();
  for (const f of out) {
    const keep = [];
    for (const c of f.changes) {
      if (claimed.has(c.address)) f.items.push(`${c.label} is already changed by fix #${claimed.get(c.address)}`);
      else { claimed.set(c.address, f.report ?? f.id); keep.push(c); }
    }
    f.changes = keep;
    if (!keep.length && f.status === 'fixable') f.status = f.items.length ? 'manual' : 'ok';
  }
  return out;
}

export async function checkConsole(wing, snap) {
  const st = await readTyped(wing, checkAddresses(snap));
  return { checkedAt: new Date().toISOString(), findings: findings(snap, st) };
}

// ---- writing ------------------------------------------------------------------------
const encodeArg = (type, value) => ({ type, value: type === 's' ? String(value) : type === 'i' ? Math.round(value) : Number(value) });

async function writeAndVerify(wing, address, type, value) {
  wing.send(address, [encodeArg(type, value)]);
  const back = typed(await wing.query(address, { timeout: 500, retries: 2 }));
  return { ok: !!back && sameValue(back.value, type === 's' ? String(value) : value, type), back };
}

/**
 * Proves the console takes our writes the way we expect, on a parameter that can't be heard:
 * the gate threshold of a channel with no input, no name and the fader down. Restores it after.
 */
async function selfTest(wing, snap) {
  const spare = [...snap.channels].reverse().find((c) => c.src.grp === 'OFF' && !c.name && (c.fader == null || c.fader <= -144));
  if (!spare) return { ok: false, error: 'No empty channel to run the safety test on (needs one with no input, no name and the fader down).' };
  const live = await readTyped(wing, [`/ch/${spare.ch}/in/conn/grp`, `/ch/${spare.ch}/name`, `/ch/${spare.ch}/fdr`]);
  if (live[`/ch/${spare.ch}/in/conn/grp`]?.value !== 'OFF' || live[`/ch/${spare.ch}/name`]?.value !== '' || !(live[`/ch/${spare.ch}/fdr`]?.value <= -144)) {
    return { ok: false, error: `Ch ${spare.ch} is no longer empty, so the safety test can’t run on it. Press “Check console” and try again.` };
  }
  const address = `/ch/${spare.ch}/gate/thr`;
  const cur = typed(await wing.query(address));
  if (!cur || cur.type !== 'f') return { ok: false, error: `The console didn’t answer the safety test on ${address}.` };
  const test = cur.value > -70 ? cur.value - 5 : cur.value + 5;
  const w = await writeAndVerify(wing, address, 'f', test);
  const r = await writeAndVerify(wing, address, 'f', cur.value);
  if (!w.ok || !r.ok) return { ok: false, error: `Safety test failed on ${address}: wrote ${test}, read back ${w.back?.text ?? 'nothing'}. Nothing else was changed.` };
  return { ok: true, address };
}

/**
 * Applies changes the user confirmed. Each must still have its "from" value (nobody changed it on the
 * desk since the check). Stops and rolls back everything already written if any write doesn't stick.
 */
export async function applyChanges(wing, snap, changes) {
  const now = await readTyped(wing, changes.map((c) => c.address));
  const moved = changes.filter((c) => !now[c.address] || !sameValue(now[c.address].value, c.from, c.type));
  if (moved.length) {
    return { ok: false, error: `Changed on the desk since the check: ${moved.map((c) => c.label).join('; ')}. Press “Check console” and try again.` };
  }
  const test = await selfTest(wing, snap);
  if (!test.ok) return { ok: false, error: test.error };

  const done = [];
  for (const c of changes) {
    const r = await writeAndVerify(wing, c.address, c.type, c.to);
    if (!r.ok) {
      // The console may have taken a different (clamped) value for this one, so put it back as well.
      const toRestore = [c, ...done.reverse()];
      const notBack = [];
      for (const d of toRestore) if (!(await writeAndVerify(wing, d.address, d.type, d.from)).ok) notBack.push(d.label);
      return {
        ok: false,
        error: `${c.label}: the console didn’t take the new value (read back ${r.back?.text ?? 'nothing'}). ${notBack.length
          ? `These could not be put back, check them on the desk: ${notBack.join('; ')}.`
          : `Everything was put back as it was${done.length ? ` (${done.length + 1} settings)` : ''}.`}`,
      };
    }
    done.push(c);
  }
  return { ok: true, applied: done };
}

/** Puts back the values from a previous apply, skipping any that were changed again since. */
export async function undoChanges(wing, changes) {
  const now = await readTyped(wing, changes.map((c) => c.address));
  const restored = [];
  const skipped = []; // changed again on the desk since the fix: left alone on purpose
  const failed = []; // console didn't answer or didn't take the old value: can be retried
  for (const c of [...changes].reverse()) {
    if (!now[c.address]) { failed.push(c); continue; }
    if (!sameValue(now[c.address].value, c.to, c.type)) { skipped.push(c); continue; }
    const r = await writeAndVerify(wing, c.address, c.type, c.from);
    (r.ok ? restored : failed).push(c);
  }
  return { restored, skipped, failed };
}
