// Buses, Mains, Matrix, DCA and Effects: who feeds what, from the mix model.
import { fxLabel } from '#model/labels.js';
import { t, $, esc } from '../page.js';
import { currentMix } from '../store.js';
import { who, needsSync, procChips, feedList, card, notInUse } from './mix-parts.js';

export function renderBuses() {
  const el = $('buses');
  if (needsSync(el)) return;
  const mix = currentMix();
  const used = mix.buses.filter((b) => b.name || b.feeds.length || b.outs.length);
  el.innerHTML = `<div class="cards">${used.map((b) => card(b, `
    <div class="chips">${procChips(b)}${b.mains.some((m) => m.on) ? `<span class="chip">${t('To {list}', { list: b.mains.map((m, i) => (m.on ? `Main ${i + 1}` : '')).filter(Boolean).join(', ') })}</span>` : ''}</div>
    ${feedList(b.feeds)}`)).join('')}</div>
    ${notInUse(mix.buses.filter((b) => !used.includes(b)))}`;
}

export function renderMains() {
  const el = $('mains');
  if (needsSync(el)) return;
  const mix = currentMix();
  el.innerHTML = `<div class="cards wide">${mix.mains.map((m) => card(m, `
    <div class="chips">${procChips(m)}${m.mtx.some((x) => x.on) ? `<span class="chip">${t('To {list}', { list: m.mtx.map((x, i) => (x.on ? `Matrix ${i + 1}` : '')).filter(Boolean).join(', ') })}</span>` : ''}</div>
    ${feedList(m.feeds, { empty: 'Nothing assigned to this main', showMode: false })}`, { dim: !m.feeds.length && !m.outs.length })).join('')}</div>`;
}

export function renderMatrix() {
  const el = $('matrix');
  if (needsSync(el)) return;
  const mix = currentMix();
  const used = mix.matrices.filter((x) => x.used);
  el.innerHTML = used.length
    ? `<div class="cards">${used.map((x) => card(x, `
        <div class="chips">${procChips(x)}${x.direct ? `<span class="chip">${t('Direct in: {src}', { src: esc(x.direct) })}</span>` : ''}</div>
        ${feedList(x.feeds, { empty: 'Nothing sent to this matrix', showMode: false })}`)).join('')}</div>${notInUse(mix.matrices.filter((x) => !x.used))}`
    : `<div class="empty"><h2>${t('No matrices in use')}</h2><p>${t('None of the 8 matrices has a name, a source or an output. That’s normal when the PA is fed straight from the mains.')}</p></div>`;
}

function memberChips(members) {
  return members.length
    ? `<div class="members">${members.map((m) => `<span class="member ${m.mute ? 'muted' : ''}">${who(m)}</span>`).join('')}</div>`
    : `<p class="none">${t('No members')}</p>`;
}

export function renderDca() {
  const el = $('dca');
  if (needsSync(el)) return;
  const mix = currentMix();
  const dcas = mix.dcas.filter((d) => d.name || d.members.length);
  const groups = mix.muteGroups.filter((g) => g.name || g.members.length || g.mute);
  el.innerHTML = `
    <h2 class="section-title">DCAs</h2>
    <div class="cards">${dcas.map((d) => card(d, memberChips(d.members))).join('') || `<p class="hint">${t('No DCAs set up.')}</p>`}</div>
    ${notInUse(mix.dcas.filter((d) => !dcas.includes(d)))}
    <h2 class="section-title">${t('Mute groups')}</h2>
    <div class="cards">${groups.map((g) => `<article class="card ${g.mute ? 'active' : ''}">
      <header class="card-head"><span class="card-n">${esc(t(g.label.replace(/\d+$/, '{n}'), { n: g.n }))}</span><h3>${esc(g.name) || `<span class="hint">${t('no name')}</span>`}</h3>
        <span class="card-state">${g.mute ? `<span class="pill mute" title="${t('Every member is muted right now')}">${t('ACTIVE')}</span>` : `<span class="hint">${t('off')}</span>`}</span></header>
      ${memberChips(g.members)}</article>`).join('') || `<p class="hint">${t('No mute groups set up.')}</p>`}</div>`;
}

export function renderFx() {
  const el = $('fx');
  if (needsSync(el)) return;
  const mix = currentMix();
  const warn = mix.emptyInserts.length
    ? `<div class="diff-box warn-box">${t('Insert switched on with no effect chosen (does nothing): {list}.', { list: mix.emptyInserts.map((r) => `<b>${esc(r.label)}</b> ${esc(r.name)}`).join(', ') })}</div>` : '';
  el.innerHTML = `${warn}<div class="cards">${mix.fx.map((f) => `<article class="card ${f.loaded ? '' : 'dim'}">
      <header class="card-head"><span class="card-n">FX ${f.n}</span><h3>${esc(t(fxLabel(f.model)))}</h3>
        <span class="card-state">${f.loaded && f.model !== fxLabel(f.model) ? `<span class="hint num">${esc(f.model)}</span>` : ''}</span></header>
      ${f.loaded ? `<div class="chips"><span class="chip">${t('Mix {n}%', { n: esc(f.mix ?? '?') })}</span>${f.users.length ? '' : `<span class="chip warn">${t('Loaded, not used')}</span>`}</div>
        ${f.users.length ? `<ul class="plain">${f.users.map((u) => `<li>${who(u)} <span class="hint">· ${esc(t(u.where))}</span></li>`).join('')}</ul>` : ''}` : `<p class="none">${t('Empty slot')}</p>`}
    </article>`).join('')}</div>`;
}
