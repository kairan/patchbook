// Stage box: what each S32 jack feeds, and what each output jack carries.
import { GROUP_LABELS } from '#model/labels.js';
import { t, $, esc } from '../page.js';
import { state, currentMix } from '../store.js';
import { colorOf } from './mix-parts.js';

export function renderStagebox() {
  const el = $('stagebox');
  const port = state.settings.stageboxPort;
  $('sbHint').textContent = t('The S32 as the WING sees it on {port}: what each input jack feeds, and what each output jack carries.', { port: GROUP_LABELS[port] });
  const mix = currentMix();
  if (!mix) { el.innerHTML = ''; $('stageboxOuts').innerHTML = ''; $('otherOuts').innerHTML = ''; return; }
  el.innerHTML = mix.stagebox.inputs.map((j) => {
    const first = j.feeds[0] && mix.inputs.find((s) => s.kind === j.feeds[0].kind && s.n === j.feeds[0].n);
    const color = colorOf(first?.color);
    return `<div class="jack ${j.feeds.length ? '' : 'unused'}">
      <span class="n">${j.n}</span>
      <span class="badges">${j.stereo ? '<span class="pill st">ST</span>' : ''}${j.phantom ? '<span class="pill p48">48V</span>' : ''}</span>
      <span class="nm">${esc(j.name) || '<span class="hint">—</span>'}</span>
      ${j.gain != null && j.feeds.length ? `<span class="gain num">${j.gain.toFixed(1)} dB</span>` : ''}
      <span class="to">${j.feeds.length ? j.feeds.map((c) => `→ <b>${esc(c.label)}</b> ${esc(c.name)}${c.side ? ` <span class="hint">(${c.side})</span>` : ''}${c.alt ? ' <span class="hint">(alt)</span>' : ''}`).join('<br>') : t('Not used')}</span>
      ${color ? `<span class="bar" style="background:${color}"></span>` : ''}
    </div>`;
  }).join('');

  const outs = mix.stagebox.outputs;
  $('stageboxOuts').innerHTML = outs.length ? outs.map((o) => {
    const strip = o.strip ? { bus: mix.buses, main: mix.mains, mtx: mix.matrices }[o.strip.kind]?.[o.strip.n - 1] : null;
    return `<div class="jack ${o.src.grp === 'OFF' ? 'unused' : ''}">
      <span class="n">${t('Out {n}', { n: o.n })}</span>
      <span class="nm">${o.src.grp === 'OFF' ? `<span class="hint">${t('Off')}</span>` : esc(o.name) || `<span class="hint">${t('no name')}</span>`}</span>
      <span class="to">${o.src.grp === 'OFF' ? t('Nothing assigned') : `← <b>${esc(o.srcLabel)}</b>`}</span>
      ${strip?.color ? `<span class="bar" style="background:${colorOf(strip.color)}"></span>` : ''}
    </div>`;
  }).join('') : `<p class="hint">${t('Sync again to read the S32 outputs.')}</p>`;

  const other = mix.otherOutputs.filter((o) => o.src.grp !== 'OFF');
  $('otherOuts').innerHTML = other.length ? `<h2 class="section-title">${t('Other outputs in use')}</h2>
    <ul class="plain">${other.map((o) => `<li><b>${esc(o.label)}</b> ← ${esc(o.srcLabel)}${o.name ? ` · ${esc(o.name)}` : ''}</li>`).join('')}</ul>` : '';
}
