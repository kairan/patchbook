// The patch sheet as CSV, and the plain-text overview (for people or AI assistants reading the mixer).
import { fxLabel } from '#model/labels.js';
import { mixModel, withLive } from '#model/mix.js';
import { translator } from '#i18n/i18n.js';

export function csv(snap, notes, t = translator('en')) {
  if (!snap) return `${t('No sync yet')}\n`;
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Ch', 'Name', 'Input', 'Input name', '48V', 'Gain dB', 'Mic / DI', 'Stand / location', 'Notes'].map((h) => t(h))];
  for (const r of mixModel(snap).inputs) {
    const n = notes[noteKey(r)] ?? {};
    rows.push([r.kind === 'ch' ? r.n : r.label, r.display, r.srcLabel, r.srcName, r.phantom ? 'ON' : '',
      r.gain != null ? r.gain.toFixed(1) : '', n.mic, n.stand, n.notes]);
  }
  return rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
}

const noteKey = (r) => (r.kind === 'aux' ? `aux${r.n}` : r.n);

// ---- plain-text overview ----
export function overviewMarkdown(ctx) {
  const { store, status, live, liveStrips } = ctx;
  const snap = store.data.snapshot;
  const s = store.data.settings;
  const out = ['# Mixer overview', ''];
  out.push(status.online
    ? `Console: **${status.console.name}** (${status.console.model}, firmware ${status.console.firmware}) at ${s.wingIp}. Online.`
    : `Console: **not reachable**${s.wingIp ? ` at ${s.wingIp}` : ' (no IP set)'}. Data below is from the last sync.`);
  if (!snap) return out.concat('', 'No sync yet.').join('\n') + '\n';
  out.push(`Last sync: ${snap.at}. S32 stage box on AES50 ${snap.stageboxPort}. Live mute/fader values are current.`);
  if (!snap.buses) out.push('', '> This sync predates bus/main/matrix/DCA/FX reading. Sync again for the full picture.');

  const mix = mixModel(withLive(snap, live, liveStrips));
  const cell = (v) => String(v ?? '').replace(/\|/g, '/');
  const fdr = (db) => (db == null ? '' : db <= -144 ? '-inf' : db.toFixed(1));
  const nm = (r) => `${r.label}${r.name ? ` ${r.name}` : ''}`;
  const mute = (r) => (r.mute ? ' MUTED' : '');

  out.push('', '## Channels and aux inputs', '', '| Ch | Name | Input | 48V | Gain dB | Mute | Fader dB | Mic / DI | Where | Notes |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const r of mix.inputs.filter((x) => x.patched || x.name)) {
    const note = store.data.notes[noteKey(r)] ?? {};
    const name = r.inherited ? `${r.display} (input name)` : r.display;
    out.push(`| ${r.kind === 'ch' ? r.n : r.label} | ${cell(name)} | ${cell(r.srcLabel)}${r.stereo ? ' (stereo)' : ''} | ${r.phantom ? 'ON' : ''} | ${r.gain != null ? r.gain.toFixed(1) : ''} | ${r.mute ? 'MUTED' : ''} | ${fdr(r.fader)} | ${cell(note.mic)} | ${cell(note.stand)} | ${cell(note.notes)} |`);
  }

  const sb = mix.stagebox;
  const idle = sb.inputs.filter((j) => !j.feeds.length);
  out.push('', '## Stage box', '', `S32 inputs not feeding any channel: ${idle.length ? idle.map((j) => `${j.n}${j.name ? ` (${j.name})` : ''}`).join(', ') : 'none'}.`);
  const hot48 = idle.filter((j) => j.phantom);
  if (hot48.length) out.push(`48V is ON for unused S32 inputs: ${hot48.map((j) => j.n).join(', ')}.`);
  const sbOuts = sb.outputs.filter((o) => o.src.grp !== 'OFF');
  if (sbOuts.length) out.push(`S32 outputs: ${sbOuts.map((o) => `${o.n} ← ${o.srcLabel}${o.name ? ` (${o.name})` : ''}`).join('; ')}.`);
  const other = mix.otherOutputs.filter((o) => o.src.grp !== 'OFF');
  if (other.length) out.push(`Other outputs: ${other.map((o) => `${o.label} ← ${o.srcLabel}${o.name ? ` (${o.name})` : ''}`).join('; ')}.`);

  const proc = (x) => [x.mono === 1 ? 'mono' : x.mono === 0 ? 'stereo' : '', x.eq ? 'EQ on' : '', x.dyn ? `dynamics ${x.dyn}` : '',
    x.inserts?.pre ? `pre insert ${x.inserts.pre}` : '', x.inserts?.post ? `post insert ${x.inserts.post}` : '', x.inserts?.emptyOn ? 'insert ON with no effect' : '',
    x.delay != null ? `delay ${x.delay} ms` : ''].filter(Boolean).join(', ');
  const outsTxt = (x) => (x.outs.length ? `out on ${x.outs.map((o) => o.label).join(', ')}` : 'not routed to an output');
  const feedTxt = (f) => `${nm(f)} ${fdr(f.lvl)}${f.mode ? ` ${f.mode.toLowerCase()}` : ''}${mute(f)}`;

  if (mix.buses.length) {
    out.push('', '## Buses', '');
    for (const b of mix.buses.filter((x) => x.name || x.feeds.length || x.outs.length)) {
      out.push(`- **${nm(b)}**: fader ${fdr(b.fader)}${mute(b)}; ${[proc(b), outsTxt(b)].filter(Boolean).join('; ')}${b.returns.length ? `; returns on ${b.returns.map(nm).join(', ')}` : ''}.`);
      out.push(`  - Mix: ${b.feeds.length ? b.feeds.map(feedTxt).join(', ') : 'nothing sent'}.`);
    }
  }
  if (mix.mains.length) {
    out.push('', '## Mains', '');
    for (const m of mix.mains) {
      out.push(`- **${nm(m)}**: fader ${fdr(m.fader)}${mute(m)}; ${[proc(m), outsTxt(m)].filter(Boolean).join('; ')}.`);
      out.push(`  - Fed by: ${m.feeds.length ? m.feeds.map(feedTxt).join(', ') : 'nothing'}.`);
    }
  }
  const usedMtx = mix.matrices.filter((x) => x.used);
  if (mix.matrices.length) {
    out.push('', '## Matrices', '', usedMtx.length ? '' : 'None in use.');
    for (const x of usedMtx) out.push(`- **${nm(x)}**: fader ${fdr(x.fader)}${mute(x)}; ${outsTxt(x)}; fed by ${x.feeds.length ? x.feeds.map(feedTxt).join(', ') : 'nothing'}${x.direct ? `; direct input ${x.direct}` : ''}.`);
  }
  if (mix.dcas.length) {
    out.push('', '## DCAs', '');
    for (const d of mix.dcas.filter((x) => x.name || x.members.length)) out.push(`- **${nm(d)}**: fader ${fdr(d.fader)}${mute(d)}; ${d.members.length ? d.members.map(nm).join(', ') : 'no members'}.`);
    out.push('', '## Mute groups', '');
    for (const g of mix.muteGroups.filter((x) => x.members.length || x.mute)) out.push(`- **${g.label}${g.name ? ` ${g.name}` : ''}**: ${g.mute ? 'ACTIVE (members muted)' : 'off'}; ${g.members.length ? g.members.map(nm).join(', ') : 'no members'}.`);
  }
  if (mix.fx.length) {
    out.push('', '## Effects', '');
    for (const f of mix.fx.filter((x) => x.loaded)) out.push(`- **FX ${f.n}** ${fxLabel(f.model)} (mix ${f.mix ?? '?'}%): ${f.users.length ? f.users.map((u) => `${nm(u)} ${u.where}`).join(', ') : 'loaded but not used'}.`);
    if (mix.emptyInserts.length) out.push(`- Insert switched on with no effect chosen: ${mix.emptyInserts.map(nm).join(', ')}.`);
  }

  const recent = store.data.history.slice(0, 3);
  if (recent.length) {
    out.push('', '## Recent changes');
    for (const h of recent) out.push('', `${h.at}:`, ...h.changes.map((c) => `- ${c.text}`));
  }
  if (store.data.saved.length) {
    out.push('', '## Saved patches', '', ...store.data.saved.map((p) => `- ${p.name} (id ${p.id}, saved ${p.at})`));
  }
  return out.join('\n') + '\n';
}
