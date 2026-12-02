// Pieces shared by the mix tabs (stage box, re-patch, buses, mains, matrix, DCA, effects).
import { WING_COLORS, faderText } from '#model/labels.js';
import { t, esc } from '../page.js';
import { state } from '../store.js';

export const colorOf = (i) => WING_COLORS[i]?.hex ?? '';
export const who = (r) => `<b>${esc(r.label)}</b> ${esc(r.name)}`;
export const levelPct = (db) => (db == null || db <= -144 ? 0 : Math.max(2, Math.min(100, ((db + 60) / 70) * 100)));
export const levelText = (db) => (db == null ? '' : db <= -144 ? '−∞' : `${db > 0 ? '+' : ''}${db.toFixed(1)}`);
export const stateHtml = (x) => (x.mute ? '<span class="pill mute">MUTE</span>' : `<span class="num">${faderText(x.fader)}</span>`);

export function needsSync(el) {
  if (!state.snapshot) {
    el.innerHTML = `<div class="empty"><h2>${t('Nothing read yet')}</h2><p>${t(state.status.online ? 'Press <b>Sync from WING</b> to read the console.' : 'Go to <b>Settings</b> and enter your WING’s IP address.')}</p></div>`;
    return true;
  }
  if (!state.snapshot.buses) {
    el.innerHTML = `<div class="empty"><h2>${t('Sync again to see this')}</h2><p>${t('The last sync was made before Patchbook read buses, mains, matrices, DCAs and effects. Press <b>Sync from WING</b>.')}</p></div>`;
    return true;
  }
  return false;
}

export function procChips(x) {
  const c = [];
  if (x.mono === 1) c.push(`<span class="chip">${t('Mono')}</span>`);
  if (x.mono === 0) c.push(`<span class="chip">${t('Stereo')}</span>`);
  if (x.eq) c.push('<span class="chip">EQ</span>');
  if (x.dyn) c.push(`<span class="chip">${esc(x.dyn === 'COMP' ? t('Compressor') : x.dyn)}</span>`);
  if (x.inserts?.pre) c.push(`<span class="chip fx">${esc(x.inserts.pre)} pre</span>`);
  if (x.inserts?.post) c.push(`<span class="chip fx">${esc(x.inserts.post)} post</span>`);
  if (x.inserts?.emptyOn) c.push(`<span class="chip warn" title="${t('The insert is switched on but no effect is chosen, so it does nothing.')}">${t('Insert on, no effect')}</span>`);
  if (x.delay != null) c.push(`<span class="chip">${t('Delay {ms} ms', { ms: esc(x.delay) })}</span>`);
  for (const o of x.outs ?? []) c.push(`<span class="chip out">→ ${esc(o.label)}${o.strip?.side && x.mono !== 1 ? ` (${o.strip.side})` : ''}</span>`);
  for (const r of x.returns ?? []) c.push(`<span class="chip">${t('Returns on {where}', { where: esc(r.label) })}</span>`);
  return c.join('');
}

export function feedList(feeds, { empty = 'Nothing sent here', showMode = true } = {}) {
  if (!feeds.length) return `<p class="none">${t(empty)}</p>`;
  return `<ul class="feeds">${feeds.map((f) => `
    <li class="${f.mute ? 'muted' : ''}">
      <span class="who">${who(f)}${f.mute ? ' <span class="pill mute">MUTE</span>' : ''}</span>
      <span class="meter" aria-hidden="true"><i style="width:${levelPct(f.lvl)}%"></i></span>
      <span class="lvl num">${levelText(f.lvl)}</span>
      ${showMode ? `<span class="mode">${esc(f.mode ?? '')}</span>` : ''}
    </li>`).join('')}</ul>`;
}

export function card(x, body, { dim = false } = {}) {
  return `<article class="card ${dim ? 'dim' : ''}">
    <header class="card-head">
      <span class="swatch" style="background:${colorOf(x.color)}"></span>
      <span class="card-n">${esc(x.label)}</span>
      <h3>${esc(x.name) || `<span class="hint">${t('no name')}</span>`}</h3>
      <span class="card-state">${stateHtml(x)}</span>
    </header>
    ${body}
  </article>`;
}

export const notInUse = (list) => (list.length ? `<p class="hint idle">${t('Not in use: {list}.', { list: list.map((x) => esc(x.label)).join(', ') })}</p>` : '');
