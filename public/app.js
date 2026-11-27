import { WING_COLORS, faderText, GROUP_LABELS, fxLabel, fmtDuration, stateText } from './labels.js';
import { mixModel, withLive } from './mix.js';
import { translator, normLang, showMsg } from './i18n.js';
import { identityPlan, normalizePlan, moveSlot, currentInputs, planSteps } from './plan.js';

// Language: Portuguese unless this browser picked English in Settings.
let lang = 'pt';
try { lang = normLang(localStorage.getItem('patchbook.lang')); } catch {}
const t = translator(lang);
const LOCALE = lang === 'pt' ? 'pt-BR' : 'en';
/** Singular/plural: tn(n, '1 change', '{n} changes'). */
const tn = (n, one, many, vars = {}) => t(n === 1 ? one : many, { n, ...vars });

let state = null;
let serverDown = false; // the page lost its connection to the Patchbook server itself
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(text, good = false) {
  const el = $('toast');
  el.textContent = text;
  el.classList.toggle('good', good);
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), good ? 3500 : 8000);
}

async function api(method, url, body) {
  const headers = { 'x-lang': lang, ...(body ? { 'content-type': 'application/json' } : {}) };
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || t('Request failed ({code})', { code: res.status }));
  return data;
}

const when = (iso) => new Date(iso).toLocaleString(LOCALE, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// ---- fixed page text ---------------------------------------------------------
// Elements marked data-i18n keep their English text as the key (whitespace collapsed).
for (const el of document.querySelectorAll('[data-i18n]')) {
  el.dataset.i18nSrc = el.innerHTML.replace(/\s+/g, ' ').trim();
  el.innerHTML = t(el.dataset.i18nSrc);
}
for (const el of document.querySelectorAll('[data-i18n-ph]')) el.placeholder = t(el.placeholder);
document.documentElement.lang = LOCALE;
$('exportCsv').href = `/api/export.csv?lang=${lang}`;
$('langSel').value = lang;
$('langSel').addEventListener('change', () => {
  try { localStorage.setItem('patchbook.lang', $('langSel').value); } catch {}
  location.reload();
});

// ---- tabs -----------------------------------------------------------------
function showView(view) {
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.view === view));
  for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== `view-${view}`;
  try { localStorage.setItem('patchbook.view', view); } catch {}
}
for (const b of document.querySelectorAll('.tabs button')) {
  b.addEventListener('click', () => {
    showView(b.dataset.view);
    if (state) MIX_VIEWS[b.dataset.view]?.(); // pick up live changes made while the tab was hidden
    if (b.dataset.view === 'fixes' && state?.status?.online && !fixState.checkedAt) checkFixes();
    if (b.dataset.view === 'record') readRecorders(true);
    if (b.dataset.view === 'split') { loadSplit(); loadJoin(); }
  });
}
try { showView(localStorage.getItem('patchbook.view') || 'patch'); } catch { showView('patch'); }

// ---- header ---------------------------------------------------------------
function renderStatus() {
  const { status, settings, demo, snapshot } = state;
  const el = $('status');
  el.className = `status ${status.online && !serverDown ? 'online' : settings.wingIp || serverDown ? 'offline' : ''}`;
  const label = serverDown
    ? t('Patchbook stopped on the booth computer: start it again (node server.js)')
    : status.online
      ? state.offline
        ? t('Offline copy of “{name}” · practice only, nothing reaches the real WING', { name: esc(state.offline.name) })
        : `${esc(status.console?.name || 'WING')} · ${esc(settings.wingIp)}${demo ? ' · demo' : ''}`
      : settings.wingIp ? t('Can’t reach WING at {ip}', { ip: esc(settings.wingIp) }) : t('No console set up');
  el.innerHTML = `<span class="dot"></span><span>${label}</span>`;
  $('synced').textContent = snapshot ? t('Synced {when}', { when: when(snapshot.at) }) : '';
  const btn = $('syncBtn');
  btn.disabled = !status.online || status.syncing;
  btn.textContent = t(status.syncing ? 'Syncing…' : 'Sync from WING');
}

$('syncBtn').addEventListener('click', async () => {
  try {
    const { changes } = await api('POST', '/api/sync');
    toast(changes.length ? t(changes.length === 1 ? 'Synced — 1 change since last time (see Changes).' : 'Synced — {n} changes since last time (see Changes).', { n: changes.length }) : t('Synced — nothing changed since last time.'), true);
  } catch (err) { toast(err.message); }
});

// ---- patch sheet ----------------------------------------------------------
function rowsFor(snap, notes, live = {}, liveStrips = {}) {
  return mixModel(withLive(snap, live, liveStrips)).inputs.map((r) => {
    const key = r.kind === 'aux' ? `aux${r.n}` : String(r.n);
    return { ...r, key, chLabel: r.kind === 'aux' ? `A${r.n}` : String(r.n), label: r.display, note: notes[key] ?? {} };
  });
}

function sheetHtml(rows, { editable, title }) {
  const field = (r, key, label, ph) => (label = t(label), ph = ph && t(ph), editable)
    ? `<td class="edit ${key === 'notes' ? 'notes-col' : ''}" data-label="${label}"><input class="cell-input" data-ch="${r.key}" data-key="${key}" value="${esc(r.note[key])}" placeholder="${ph}" aria-label="${r.kind === 'aux' ? 'Aux' : 'Ch'} ${r.n} ${label}"></td>`
    : `<td class="edit" data-label="${label}">${esc(r.note[key])}</td>`;
  return `
    <div class="print-title">${esc(title)}</div>
    <table class="sheet">
      <thead><tr><th>Ch</th><th>${t('Name')}</th><th>${t('Input')}</th><th>48V</th><th>${t('Gain')}</th>${editable ? `<th class="live-col">${t('Live')}</th>` : ''}<th>${t('Mic / DI')}</th><th>${t('Stand / where')}</th><th>${t('Notes')}</th></tr></thead>
      <tbody>${rows.map((r, i) => `${r.kind === 'aux' && rows[i - 1]?.kind !== 'aux' ? `<tr class="group-row"><td colspan="${editable ? 9 : 8}">${t('Aux inputs')}</td></tr>` : ''}
        <tr class="${r.patched ? '' : 'off'}" ${editable ? `data-row="${r.key}"` : ''}>
          <td class="chnum num" title="${t(r.kind === 'aux' ? 'Aux input {n}' : 'Channel {n}', { n: r.n })}">${r.chLabel}</td>
          <td><div class="scribble"><span class="swatch" style="background:${WING_COLORS[r.color]?.hex ?? ''}" title="${esc(t(WING_COLORS[r.color]?.name ?? ''))}"></span>${r.inherited
            ? `<span class="inherited" title="${t('This channel shows the name of its input, as on the console.')}">${esc(r.label)}</span>`
            : `<span>${esc(r.label) || '<span class="hint">—</span>'}</span>`}</div></td>
          <td class="src">${esc(t(r.srcLabel))}${r.stereo ? ` <span class="pill st" title="${t('Stereo source: uses both inputs')}">ST</span>` : ''}${r.srcName && r.srcName !== r.label ? `<small>${esc(r.srcName)}</small>` : ''}</td>
          <td>${r.phantom ? '<span class="pill p48">48V</span>' : ''}</td>
          <td class="num">${r.gain != null && r.patched ? r.gain.toFixed(1) : ''}</td>
          ${editable ? `<td class="live live-col num" data-f="live">${liveHtml(r)}</td>` : ''}
          ${field(r, 'mic', 'Mic / DI', 'e.g. SM58')}
          ${field(r, 'stand', 'Stand / where', 'e.g. Pulpit')}
          ${field(r, 'notes', 'Notes', '')}
        </tr>`).join('')}
      </tbody>
    </table>
    ${rows.length ? '' : `<div class="empty"><p>${t('No channels match.')}</p></div>`}`;
}

function renderPatch() {
  const body = $('patchBody');
  if (!state.snapshot) {
    body.innerHTML = `<div class="empty"><h2>${t('No patch sheet yet')}</h2><p>${state.status.online
      ? t('Press <b>Sync from WING</b> to read the console.')
      : t('Go to <b>Settings</b> and enter your WING’s IP address.')}</p></div>`;
    return;
  }
  const q = $('search').value.trim().toLowerCase();
  const showEmpty = $('showEmpty').checked;
  const showAux = $('showAux').checked;
  const rows = rowsFor(state.snapshot, state.notes, state.live, state.liveStrips).filter((r) => {
    if (r.kind === 'aux' && !showAux) return false;
    if (!showEmpty && !r.patched && !r.name && !r.note.mic && !r.note.notes) return false;
    if (!q) return true;
    return [r.chLabel, r.label, r.name, r.srcLabel, r.srcName, r.note.mic, r.note.stand, r.note.notes].join(' ').toLowerCase().includes(q);
  });
  const title = `${t('Patch sheet')} — ${state.status.console?.name || 'WING'} — ${when(state.snapshot.at)}`;
  // Squares (like the stage box) on screen; the printed sheet is always the table.
  body.innerHTML = patchView === 'grid'
    ? `${gridHtml(rows)}<div class="print-only">${sheetHtml(rows, { editable: false, title })}</div>`
    : sheetHtml(rows, { editable: true, title });
  $('viewGrid').setAttribute('aria-pressed', String(patchView === 'grid'));
  $('viewTable').setAttribute('aria-pressed', String(patchView === 'table'));
}

// ---- channels as squares --------------------------------------------------
let patchView = 'grid';
try { patchView = localStorage.getItem('patchbook.patchView') === 'table' ? 'table' : 'grid'; } catch {}
for (const [id, v] of [['viewGrid', 'grid'], ['viewTable', 'table']]) {
  $(id).addEventListener('click', () => {
    patchView = v;
    try { localStorage.setItem('patchbook.patchView', v); } catch {}
    renderPatch();
  });
}

function tileHtml(r) {
  const color = WING_COLORS[r.color]?.hex;
  const note = [r.note.mic, r.note.stand].filter(Boolean).join(' · ');
  return `<div class="jack ch-tile ${r.patched ? '' : 'unused'}" data-row="${r.key}" data-edit="${r.key}" role="button" tabindex="0"
      title="${esc(r.note.notes || t('Tap to add mic, stand and notes'))}">
    <span class="n">${r.kind === 'aux' ? `Aux ${r.n}` : `Ch ${r.n}`}</span>
    <span class="badges">${r.stereo ? '<span class="pill st">ST</span>' : ''}${r.phantom ? '<span class="pill p48">48V</span>' : ''}</span>
    <span class="nm ${r.inherited ? 'inherited' : ''}">${esc(r.label) || '<span class="hint">—</span>'}</span>
    ${r.patched && r.gain != null ? `<span class="gain num">${r.gain.toFixed(1)} dB</span>` : ''}
    <span class="to">← <b>${esc(t(r.srcLabel))}</b>${r.srcName && r.srcName !== r.label ? ` ${esc(r.srcName)}` : ''}</span>
    <span class="fdr"><span class="lbl">${t('Fader')}</span> <span class="num" data-f="live">${liveHtml(r)}</span></span>
    ${note ? `<span class="note">${esc(note)}</span>` : ''}
    ${color ? `<span class="bar" style="background:${color}"></span>` : ''}
  </div>`;
}

function gridHtml(rows) {
  const ch = rows.filter((r) => r.kind === 'ch');
  const aux = rows.filter((r) => r.kind === 'aux');
  if (!rows.length) return `<div class="empty"><p>${t('No channels match.')}</p></div>`;
  return `${ch.length ? `<div class="stagebox ch-grid">${ch.map(tileHtml).join('')}</div>` : ''}
    ${aux.length ? `<h2 class="section-title">${t('Aux inputs')}</h2><div class="stagebox ch-grid">${aux.map(tileHtml).join('')}</div>` : ''}`;
}

// Tap a square to edit its mic, stand and notes.
let noteKey = null;
function openNote(key) {
  const r = rowsFor(state.snapshot, state.notes).find((x) => x.key === key);
  if (!r) return;
  noteKey = key;
  $('noteDialogTitle').textContent = `${r.kind === 'aux' ? `Aux ${r.n}` : `Ch ${r.n}`} ${r.label || ''}`.trim();
  $('noteDialogSub').textContent = r.patched ? t('{input} · gain {gain} dB', { input: t(r.srcLabel), gain: r.gain?.toFixed(1) ?? '—' }) : t(r.srcLabel);
  $('noteMic').value = r.note.mic ?? '';
  $('noteStand').value = r.note.stand ?? '';
  $('noteText').value = r.note.notes ?? '';
  $('noteMic').placeholder = t('e.g. SM58');
  $('noteStand').placeholder = t('e.g. Pulpit');
  $('noteDialog').returnValue = '';
  $('noteDialog').showModal();
}
$('patchBody').addEventListener('click', (e) => {
  const tile = e.target.closest('[data-edit]');
  if (tile) openNote(tile.dataset.edit);
});
$('patchBody').addEventListener('keydown', (e) => {
  const tile = e.target.closest?.('[data-edit]');
  if (tile && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openNote(tile.dataset.edit); }
});
$('noteDialog').addEventListener('close', async () => {
  if ($('noteDialog').returnValue !== 'ok' || !noteKey) return;
  const key = noteKey;
  const note = { mic: $('noteMic').value.trim(), stand: $('noteStand').value.trim(), notes: $('noteText').value.trim() };
  try {
    const res = await api('PUT', `/api/notes/${key}`, note);
    state.notes[key] = res.note;
    renderPatch();
    toast(t('Saved notes for {ch}.', { ch: $('noteDialogTitle').textContent }), true);
  } catch (err) { toast(t('Couldn’t save Ch {n}: {why}', { n: key, why: err.message })); }
});

const liveHtml = (r) => r.mute ? '<span class="pill mute">MUTE</span>' : faderText(r.fader);

$('search').addEventListener('input', renderPatch);
// Remember the patch sheet filters per browser (all channels shown unless you untick it).
for (const id of ['showEmpty', 'showAux']) {
  try { const saved = localStorage.getItem(`patchbook.${id}`); if (saved !== null) $(id).checked = saved === '1'; } catch {}
  $(id).addEventListener('change', () => {
    try { localStorage.setItem(`patchbook.${id}`, $(id).checked ? '1' : '0'); } catch {}
    renderPatch();
  });
}

// Save notes on change (blur or Enter). Debounced per input while typing.
const saveTimers = new Map();
$('patchBody').addEventListener('input', (e) => {
  const el = e.target.closest('.cell-input');
  if (!el) return;
  clearTimeout(saveTimers.get(el.dataset.ch));
  saveTimers.set(el.dataset.ch, setTimeout(() => saveNote(el.dataset.ch), 700));
});
$('patchBody').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('.cell-input')) e.target.blur();
});

async function saveNote(ch) {
  const inputs = document.querySelectorAll(`.cell-input[data-ch="${ch}"]`);
  const note = Object.fromEntries([...inputs].map((i) => [i.dataset.key, i.value.trim()]));
  try {
    const res = await api('PUT', `/api/notes/${ch}`, note);
    state.notes[ch] = res.note;
  } catch (err) { toast(t('Couldn’t save Ch {n}: {why}', { n: ch, why: err.message })); }
}

// ---- shared bits for the mix views ------------------------------------------
const colorOf = (i) => WING_COLORS[i]?.hex ?? '';
const who = (r) => `<b>${esc(r.label)}</b> ${esc(r.name)}`;
const levelPct = (db) => (db == null || db <= -144 ? 0 : Math.max(2, Math.min(100, ((db + 60) / 70) * 100)));
const levelText = (db) => (db == null ? '' : db <= -144 ? '−∞' : `${db > 0 ? '+' : ''}${db.toFixed(1)}`);
const stateHtml = (x) => (x.mute ? '<span class="pill mute">MUTE</span>' : `<span class="num">${faderText(x.fader)}</span>`);

// The mix is worked out once per change (new state or a live fader/mute move), not once per view.
let mixCache = null;
const invalidateMix = () => { mixCache = null; };
function currentMix() {
  if (!state.snapshot) return null;
  return (mixCache ??= mixModel(withLive(state.snapshot, state.live, state.liveStrips)));
}
const visibleView = () => document.querySelector('.tabs button[aria-selected="true"]')?.dataset.view;

function needsSync(el) {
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

function procChips(x) {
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

function feedList(feeds, { empty = 'Nothing sent here', showMode = true } = {}) {
  if (!feeds.length) return `<p class="none">${t(empty)}</p>`;
  return `<ul class="feeds">${feeds.map((f) => `
    <li class="${f.mute ? 'muted' : ''}">
      <span class="who">${who(f)}${f.mute ? ' <span class="pill mute">MUTE</span>' : ''}</span>
      <span class="meter" aria-hidden="true"><i style="width:${levelPct(f.lvl)}%"></i></span>
      <span class="lvl num">${levelText(f.lvl)}</span>
      ${showMode ? `<span class="mode">${esc(f.mode ?? '')}</span>` : ''}
    </li>`).join('')}</ul>`;
}

function card(x, body, { dim = false } = {}) {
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

const notInUse = (list) => (list.length ? `<p class="hint idle">${t('Not in use: {list}.', { list: list.map((x) => esc(x.label)).join(', ') })}</p>` : '');

// ---- stage box ------------------------------------------------------------
function renderStagebox() {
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

// ---- re-patch planner (plans only: nothing here is sent to the console) ---------
const planState = { slots: null, selected: null, mode: 'swap', undo: [], pending: false, drag: null };

// Dark text on light colours (yellow, olive), light text on dark ones, as on the desk.
function textOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#111' : '#fff';
}

function renderPlan() {
  const grid = $('planGrid');
  if (planState.drag != null) return; // redrawing mid-drag (a live fader move) would drop the tile being dragged
  if (needsSync(grid)) { $('planSteps').innerHTML = ''; $('planEdit').hidden = true; return; }
  const mix = currentMix();
  // Edits not saved yet win over the copy on the server; otherwise show the saved plan (shared by every device).
  if (!planState.slots || !planState.pending) planState.slots = normalizePlan(state.plan?.slots) ?? identityPlan();
  const slots = planState.slots;
  const now = currentInputs(state.snapshot, mix);
  const steps = planSteps(slots, state.snapshot, mix);
  const broken = new Set(steps.stereoProblems.flatMap((p) => [p.l, p.r]));

  grid.innerHTML = slots.map((s, i) => {
    const n = i + 1;
    const it = s.from != null && !s.removed ? now[s.from] : null;
    const name = s.name ?? it?.name ?? '';
    const free = !it || (it.free && !s.name);
    const out = s.removed && !now[s.from].free; // its cable comes out in the new layout
    const moved = it && !it.free && it.n !== n;
    const hex = !free ? colorOf(it?.color) : '';
    const feeds = it?.feeds ?? [];
    const cls = ['ptile', free && 'free', moved && 'moved', broken.has(n) && 'warn', planState.selected === i && 'sel'].filter(Boolean).join(' ');
    return `<div class="${cls}" draggable="true" tabindex="0" role="button" data-slot="${i}" aria-label="${esc(t('Input {n}', { n }))} ${esc(name)}">
      <div class="ph" ${hex ? `style="background:${hex};color:${textOn(hex)}"` : ''}>${esc(name) || '&nbsp;'}</div>
      <div class="pb">
        <span class="pn num">${n}${it?.side && !free ? `<small>${it.side}</small>` : ''}</span>
        <span class="badges">${it?.phantom ? '<span class="pill p48">48V</span>' : ''}</span>
        ${it && !free && it.gain != null ? `<span class="pg num">${it.gain.toFixed(1)} dB</span>` : ''}
        ${moved ? `<span class="pw">${esc(t('was {n}', { n: it.n }))}</span>` : ''}
        ${out ? `<span class="pw">${esc(t('unplugged (was {n})', { n: s.from }))}</span>` : ''}
        ${feeds.length ? `<span class="pf">${esc(feeds.map((f) => `${f.label}${f.alt ? ' (alt)' : ''}`).join(', '))}</span>` : ''}
      </div>
    </div>`;
  }).join('');

  // The name box for the selected input (left alone while someone is typing in it).
  if (document.activeElement?.id !== 'planName') {
    const sel = planState.selected;
    $('planEdit').hidden = sel == null;
    if (sel != null) {
      const s = slots[sel];
      const it = s.from != null && !s.removed ? now[s.from] : null;
      const canUnplug = s.from != null && !now[s.from].free;
      $('planEdit').innerHTML = `<label>${esc(t('Name of input {n} on the desk', { n: sel + 1 }))}
          <input id="planName" maxlength="16" value="${esc(s.name ?? it?.name ?? '')}" placeholder="${esc(it?.name || t('blank'))}"></label>
        ${canUnplug ? `<button class="btn" type="button" id="planUnplug">${esc(t(s.removed ? 'Plug it back in' : 'Nothing plugged in here (take this cable out)'))}</button>` : ''}
        <span class="hint">${esc(t('Now tap where it goes, or tap it again to let go.'))}</span>`;
    }
  }

  const sections = planSections(steps);
  $('planSteps').innerHTML = sections.length
    ? sections.map((sec) => `<h2 class="section-title">${esc(sec.title)}</h2><ul class="${sec.warn ? 'rec-warnings' : 'plan-list'}">${sec.items.map((x) => `<li class="${sec.warn ? 'warn' : ''}">${esc(x)}</li>`).join('')}</ul>`).join('')
      + (steps.cables.length ? `<p class="hint">${esc(t('The SD card tracks record by input number, so after the change each track records what is plugged into that number.'))}</p>` : '')
    : `<div class="diff-box same">${esc(t('Nothing moved yet. Drag an input onto another to start.'))}</div>`;
  $('planUndo').disabled = !planState.undo.length;
}

/** The steps as titled lists of plain sentences (shown on the page and copied as text). */
function planSections(steps) {
  const named = (s) => (s ? ` (${s})` : '');
  const out = [];
  if (steps.stereoProblems.length) {
    out.push({ warn: true, title: t('Check before re-patching'), items: steps.stereoProblems.map((p) => t('{name}: the stereo pair would be on inputs {l} and {r}. A stereo pair needs an odd input and the next one (7/8, 13/14…).', { name: p.name || t('Stereo input {l}/{r}', { l: p.was[0], r: p.was[1] }), l: p.l, r: p.r })) });
  }
  if (steps.cables.length || steps.unplugged.length) {
    out.push({ title: t('Move these cables on the stage box'), items: [
      ...steps.cables.map((c) => t('{name}: from input {from} to input {to}', { name: c.name || '—', from: c.from, to: c.to })),
      ...steps.unplugged.map((c) => t('{name}: take the cable out of input {from}', { name: c.name || '—', from: c.from })),
    ] });
  }
  if (steps.channels.length || steps.orphans.length) {
    out.push({ title: t('Point these channels to the new input (channel → Input)'), items: [
      ...steps.channels.map((c) => `${c.label}${c.name ? ` ${c.name}` : ''}${c.alt ? ' (ALT)' : ''}: ${c.from} → ${c.to}${c.broken ? ` ⚠ ${t('stereo pair split')}` : ''}`),
      ...steps.orphans.map((c) => `${c.label}${c.name ? ` ${c.name}` : ''}${c.alt ? ' (ALT)' : ''}: ${c.from} → ⚠ ${t('nothing plugged in there any more: point it to another input, or switch the channel off')}`),
    ] });
  }
  const phantom = [
    ...steps.phantomOn.map((x) => t('Turn 48V ON at input {n}{name}', { n: x.n, name: named(x.name) })),
    ...steps.phantomOff.map((x) => t('Turn 48V off at input {n}{name}', { n: x.n, name: named(x.name) })),
  ];
  if (phantom.length) out.push({ title: t('48V (it stays with the input number)'), items: phantom });
  if (steps.gains.length) out.push({ title: t('Gain (it stays with the input number)'), items: steps.gains.map((g) => t('Input {n}{name}: set {gain} dB (it has {now} dB now)', { n: g.n, name: named(g.name), gain: g.gain.toFixed(1), now: g.now.toFixed(1) })) });
  if (steps.names.length) out.push({ title: t('Input names'), items: steps.names.map((x) => t('Input {n}: “{from}” → “{to}”', { n: x.n, from: x.from || t('blank'), to: x.to || t('blank') })) });
  if (steps.modes.length) {
    const items = [];
    for (let i = 0; i < steps.modes.length; i++) {
      const m = steps.modes[i];
      const next = steps.modes[i + 1];
      const pair = m.n % 2 === 1 && next && next.n === m.n + 1 && next.stereo === m.stereo;
      const key = pair ? (m.stereo ? 'Inputs {n}: set to stereo (ST)' : 'Inputs {n}: set to mono') : (m.stereo ? 'Input {n}: set to stereo (ST)' : 'Input {n}: set to mono');
      items.push(t(key, { n: pair ? `${m.n}/${next.n}` : m.n }));
      if (pair) i++;
    }
    out.push({ title: t('Stereo setting of the inputs'), items });
  }
  // Number the steps in the order they're done (a step with nothing to do is left out).
  let step = 0;
  return out.map((sec) => (sec.warn ? sec : { ...sec, title: `${++step}. ${sec.title}` }));
}

function planCommit(next) {
  planState.undo.push(planState.slots);
  if (planState.undo.length > 50) planState.undo.shift();
  planState.slots = next;
  planState.pending = true;
  renderPlan();
  savePlanSoon();
}

let planTimer = null;
function savePlanSoon() {
  clearTimeout(planTimer);
  $('planSaved').textContent = t('Saving…');
  planTimer = setTimeout(async () => {
    const slots = planState.slots;
    try {
      const res = await api('POST', '/api/plan', { slots });
      state.plan = res.plan;
      if (planState.slots === slots) planState.pending = false;
      $('planSaved').textContent = t('Plan saved');
    } catch (err) { $('planSaved').textContent = ''; toast(err.message); }
  }, 400);
}

function planTap(i) {
  const sel = planState.selected;
  if (sel == null) planState.selected = i;
  else if (sel === i) planState.selected = null;
  else { planState.selected = null; planCommit(moveSlot(planState.slots, sel, i, planState.mode)); return; }
  renderPlan();
}

const planGrid = $('planGrid');
planGrid.addEventListener('click', (e) => {
  const tile = e.target.closest('.ptile');
  if (tile) planTap(Number(tile.dataset.slot));
});
planGrid.addEventListener('keydown', (e) => {
  const tile = e.target.closest('.ptile');
  if (tile && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); planTap(Number(tile.dataset.slot)); }
});
planGrid.addEventListener('dragstart', (e) => {
  const tile = e.target.closest('.ptile');
  if (!tile) return;
  planState.drag = Number(tile.dataset.slot);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', tile.dataset.slot);
  tile.classList.add('dragging');
});
planGrid.addEventListener('dragover', (e) => {
  const tile = e.target.closest('.ptile');
  if (!tile || planState.drag == null) return;
  e.preventDefault();
  for (const x of planGrid.querySelectorAll('.over')) if (x !== tile) x.classList.remove('over');
  tile.classList.add('over');
});
planGrid.addEventListener('drop', (e) => {
  const tile = e.target.closest('.ptile');
  if (!tile || planState.drag == null) return;
  e.preventDefault();
  const from = planState.drag;
  planState.drag = null;
  planState.selected = null;
  planCommit(moveSlot(planState.slots, from, Number(tile.dataset.slot), planState.mode));
});
planGrid.addEventListener('dragend', () => {
  planState.drag = null;
  for (const x of planGrid.querySelectorAll('.over, .dragging')) x.classList.remove('over', 'dragging');
});

$('planEdit').addEventListener('click', (e) => {
  if (e.target.id !== 'planUnplug' || planState.selected == null) return;
  const i = planState.selected;
  const next = planState.slots.map((x) => ({ ...x }));
  if (next[i].removed) delete next[i].removed;
  else next[i].removed = true;
  planCommit(next);
});
$('planEdit').addEventListener('input', (e) => {
  if (e.target.id !== 'planName' || planState.selected == null) return;
  const i = planState.selected;
  const s = planState.slots[i];
  const today = s.from != null ? currentInputs(state.snapshot, currentMix())[s.from].name : '';
  const value = e.target.value.trim();
  const next = planState.slots.map((x) => ({ ...x }));
  next[i].name = value === today ? null : value;
  planState.slots = next; // typing doesn't fill the undo list
  planState.pending = true;
  renderPlan();
  savePlanSoon();
});

for (const b of $('planMode').querySelectorAll('button')) {
  b.addEventListener('click', () => {
    planState.mode = b.dataset.mode;
    for (const x of $('planMode').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
  });
}
$('planUndo').addEventListener('click', () => {
  if (!planState.undo.length) return;
  planState.slots = planState.undo.pop();
  planState.selected = null;
  planState.pending = true;
  renderPlan();
  savePlanSoon();
});
$('planReset').addEventListener('click', async () => {
  const ok = await confirmDialog({ title: t('Start again from the console?'), lead: t('The plan goes back to how the stage box is patched on the console now.'), items: [], ok: t('Start again'), warn: t('Only the plan is erased. Nothing changes on the console.') });
  if (!ok) return;
  clearTimeout(planTimer);
  try {
    await api('DELETE', '/api/plan');
    state.plan = null;
    Object.assign(planState, { slots: identityPlan(), selected: null, undo: [], pending: false });
    $('planSaved').textContent = '';
    renderPlan();
  } catch (err) { toast(err.message); }
});
$('planCopy').addEventListener('click', async () => {
  if (!state?.snapshot?.buses || !planState.slots) return;
  const sections = planSections(planSteps(planState.slots, state.snapshot, currentMix()));
  const text = sections.length
    ? [t('Stage box re-patch'), ...sections.map((s) => `\n${s.title}\n${s.items.map((x) => `- ${x}`).join('\n')}`)].join('\n')
    : t('Nothing moved yet. Drag an input onto another to start.');
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Phones reach Patchbook over plain http, where the clipboard API is missing: copy the old way.
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(t('List copied. Paste it in a message or a note.'), true);
});

// ---- buses, mains, matrix, DCA, effects ------------------------------------
function renderBuses() {
  const el = $('buses');
  if (needsSync(el)) return;
  const mix = currentMix();
  const used = mix.buses.filter((b) => b.name || b.feeds.length || b.outs.length);
  el.innerHTML = `<div class="cards">${used.map((b) => card(b, `
    <div class="chips">${procChips(b)}${b.mains.some((m) => m.on) ? `<span class="chip">${t('To {list}', { list: b.mains.map((m, i) => (m.on ? `Main ${i + 1}` : '')).filter(Boolean).join(', ') })}</span>` : ''}</div>
    ${feedList(b.feeds)}`)).join('')}</div>
    ${notInUse(mix.buses.filter((b) => !used.includes(b)))}`;
}

function renderMains() {
  const el = $('mains');
  if (needsSync(el)) return;
  const mix = currentMix();
  el.innerHTML = `<div class="cards wide">${mix.mains.map((m) => card(m, `
    <div class="chips">${procChips(m)}${m.mtx.some((x) => x.on) ? `<span class="chip">${t('To {list}', { list: m.mtx.map((x, i) => (x.on ? `Matrix ${i + 1}` : '')).filter(Boolean).join(', ') })}</span>` : ''}</div>
    ${feedList(m.feeds, { empty: 'Nothing assigned to this main', showMode: false })}`, { dim: !m.feeds.length && !m.outs.length })).join('')}</div>`;
}

function renderMatrix() {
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

function renderDca() {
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

function renderFx() {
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

const MIX_VIEWS = { stagebox: renderStagebox, plan: renderPlan, buses: renderBuses, mains: renderMains, matrix: renderMatrix, dca: renderDca, fx: renderFx };

// Live fader/mute changes re-draw whichever mix view is on screen, at most a few times a second.
let mixRedraw = null;
function scheduleMixRedraw() {
  if (mixRedraw) return;
  mixRedraw = setTimeout(() => {
    mixRedraw = null;
    MIX_VIEWS[visibleView()]?.();
  }, 300);
}

// ---- fixes (the only part of the UI that writes to the console) -------------
const fixState = { checkedAt: null, findings: [], selected: new Set(), busy: false };
const SEVERITY = { hi: 'Important', mid: 'Improve', low: 'Tidy up', info: 'Note' };
const FIX_BANNER = () => t($('fixBanner').dataset.i18nSrc ?? $('fixBanner').innerHTML);
const STATUS = { fixable: 'Can fix', manual: 'Do on the desk', ok: 'OK now' };

async function checkFixes() {
  if (fixState.busy) return;
  fixState.busy = true;
  $('checkFixesBtn').disabled = true;
  $('checkFixesBtn').textContent = t('Checking…');
  try {
    const res = await api('GET', '/api/fixes');
    fixState.checkedAt = res.checkedAt;
    fixState.findings = res.findings;
    fixState.selected = new Set(res.findings.filter((f) => f.defaultOn).map((f) => f.id));
    if (res.lastFix) state.lastFix = res.lastFix;
  } catch (err) { toast(err.message); }
  fixState.busy = false;
  $('checkFixesBtn').disabled = false;
  $('checkFixesBtn').textContent = t('Check console');
  renderFixes();
}

function selectedChanges() {
  return fixState.findings.filter((f) => f.status === 'fixable' && fixState.selected.has(f.id)).flatMap((f) => f.changes);
}

function renderFixes() {
  const el = $('fixes');
  const online = state?.status?.online;
  $('fixesChecked').textContent = fixState.checkedAt ? t('Checked {when}', { when: when(fixState.checkedAt) }) : '';
  $('fixBanner').innerHTML = state?.offline
    ? t('<b>Practice copy.</b> Fixes here change only the offline copy of “{name}”, never the real WING. Use it to try fixes before doing them at church.', { name: esc(state.offline.name) })
    : FIX_BANNER();
  const lf = state?.lastFix;
  $('undoFixBtn').hidden = !lf || lf.undone;
  $('undoFixBtn').textContent = lf ? tn(lf.count, 'Undo last fix (1 change, {when})', 'Undo last fix ({n} changes, {when})', { when: when(lf.at) }) : t('Undo last fix');
  const n = selectedChanges().length;
  $('applyFixesBtn').disabled = !online || !n || state?.status?.writing;
  $('applyFixesBtn').textContent = n ? tn(n, 'Apply selected fixes (1 change)', 'Apply selected fixes ({n} changes)') : t('Apply selected fixes');
  if (!fixState.checkedAt) {
    el.innerHTML = `<div class="empty"><h2>${t('Not checked yet')}</h2><p>${t(online ? 'Press <b>Check console</b> to compare the console with the review.' : 'The WING isn’t reachable right now.')}</p></div>`;
    return;
  }
  const order = { fixable: 0, manual: 1, ok: 2 };
  const list = [...fixState.findings].sort((a, b) => order[a.status] - order[b.status] || (a.report ?? 99) - (b.report ?? 99));
  el.innerHTML = `<div class="fix-list">${list.map((f) => `
    <article class="fix sev-${f.severity} st-${f.status}">
      <header class="fix-head">
        ${f.status === 'fixable' ? `<input type="checkbox" class="fix-check" id="fix-${f.id}" data-fix="${f.id}" ${fixState.selected.has(f.id) ? 'checked' : ''} aria-label="${esc(f.title)}">` : '<span class="fix-check-spacer"></span>'}
        <label for="fix-${f.id}" class="fix-title">${f.report ? `<span class="fix-n">#${f.report}</span>` : ''}${esc(f.title)}</label>
        <span class="pill sev">${t(SEVERITY[f.severity])}</span>
        <span class="pill status">${t(STATUS[f.status])}</span>
      </header>
      ${f.status === 'ok' ? '' : `<p class="fix-why">${esc(f.why)}</p><p class="fix-what"><b>${t(f.status === 'fixable' ? 'Fix' : 'What to do')}:</b> ${esc(f.fix)}</p>`}
      ${f.changes.length ? `<table class="changes"><tbody>${f.changes.map((c) => `<tr><td>${esc(c.label)}</td><td class="num from">${esc(c.fromText)}</td><td class="arrow">→</td><td class="num to">${esc(c.toText)}</td></tr>`).join('')}</tbody></table>` : ''}
      ${f.items.length ? `<ul class="fix-items">${f.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}
    </article>`).join('')}</div>`;
}

function confirmDialog({ title, lead, items, ok, warn = t('This changes the live sound right away.') }) {
  const dlg = $('fixDialog');
  $('fixDialogWarn').textContent = warn;
  $('fixDialogTitle').textContent = title;
  $('fixDialogLead').textContent = lead;
  $('fixDialogList').innerHTML = items.map((i) => `<li>${i}</li>`).join('');
  $('fixDialogOk').textContent = ok;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true }));
}

$('checkFixesBtn').addEventListener('click', checkFixes);
$('fixes').addEventListener('change', (e) => {
  const box = e.target.closest('.fix-check');
  if (!box) return;
  if (box.checked) fixState.selected.add(box.dataset.fix); else fixState.selected.delete(box.dataset.fix);
  renderFixes();
});

$('applyFixesBtn').addEventListener('click', async () => {
  const changes = selectedChanges();
  if (!changes.length) return;
  const ok = await confirmDialog({
    title: t('Change the console?'),
    lead: tn(changes.length, 'Patchbook will write this setting to the WING and read it back. If it doesn’t take, it is put back.', 'Patchbook will write these {n} settings to the WING and read each one back. If one doesn’t take, everything is put back.'),
    items: changes.map((c) => `${esc(c.label)}: <span class="num">${esc(c.fromText)}</span> → <b class="num">${esc(c.toText)}</b>`),
    ok: tn(changes.length, 'Yes, change 1 setting', 'Yes, change {n} settings'),
  });
  if (!ok) return;
  $('applyFixesBtn').disabled = true;
  $('applyFixesBtn').textContent = t('Applying…');
  try {
    const res = await api('POST', '/api/fixes/apply', { confirm: true, changes: changes.map(({ address, from, to }) => ({ address, from, to })) });
    toast(tn(res.applied, 'Done: 1 setting changed and checked. Undo is available.', 'Done: {n} settings changed and checked. Undo is available.'), true);
  } catch (err) { toast(err.message); }
  await checkFixes();
});

$('undoFixBtn').addEventListener('click', async () => {
  const lf = state.lastFix;
  if (!lf) return;
  const ok = await confirmDialog({
    title: t('Undo the last fix?'),
    lead: tn(lf.count, 'This puts back the 1 setting changed {when}. Settings changed again on the desk since then are left alone.', 'This puts back the {n} settings changed {when}. Settings changed again on the desk since then are left alone.', { when: when(lf.at) }),
    items: [],
    ok: t('Yes, put the old values back'),
  });
  if (!ok) return;
  try {
    const res = await api('POST', '/api/fixes/undo', { confirm: true });
    toast(`${tn(res.restored, 'Put back 1 setting.', 'Put back {n} settings.')}${res.skipped.length ? ` ${t('Left alone (changed since): {list}.', { list: res.skipped.join('; ') })}` : ''}`, !res.skipped.length);
  } catch (err) { toast(err.message); }
  await checkFixes();
});

// ---- recording (presses the console's recorder buttons, after confirming) ---------
const recState = { model: null, error: null, busy: false, readAt: null, again: null };
const REC_BANNER = () => t($('recBanner').dataset.i18nSrc ?? $('recBanner').innerHTML);
const REC_TARGET = { sd1: 'SD card 1', sd2: 'SD card 2', stick: 'the USB stick' };
const recStateText = (st) => (st == null ? t('No answer') : t(stateText(st)).replace(/^./, (c) => c.toUpperCase()));
const clock = (ms) => {
  if (ms == null) return '—';
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
};

async function readRecorders(full = false) {
  if (!state?.status?.online) { renderRecording(); return; }
  // A read asked for while another runs (Read again, after a button) runs right after it, never dropped.
  if (recState.busy) { recState.again = recState.again || (full ? 'full' : 'status'); return; }
  recState.busy = true;
  try {
    recState.model = await api('GET', `/api/recorder${full ? '?full=1' : ''}`);
    recState.error = null;
    recState.readAt = new Date().toISOString();
  } catch (err) { recState.error = err.message; }
  recState.busy = false;
  renderRecording();
  if (recState.again) {
    const again = recState.again;
    recState.again = null;
    await readRecorders(again === 'full');
  }
}

// While the tab is open, read the recorders every 2 s (elapsed time, free space, state); on other
// tabs every 15 s, so the REC badge on the tab stays right. A poll is skipped while a read is still
// running, so a slow console doesn't pile up requests.
let recPolledAt = 0;
setInterval(() => {
  if (document.hidden || recState.busy || !state?.status?.online) return;
  if (visibleView() !== 'record' && Date.now() - recPolledAt < 15000) return;
  recPolledAt = Date.now();
  readRecorders();
}, 2000);

function recButtons(target, st, ready, actions) {
  if (!ready) return '';
  const b = (action, text, cls = '') => `<button class="btn ${cls}" type="button" data-rec="${target}" data-action="${action}" data-seen="${esc(st)}" ${state.status.writing ? 'disabled' : ''}>${t(text)}</button>`;
  // The server refuses everything but Marker on the card while auto input could switch to ALT (see the warning).
  if (actions.blocked) return st === 'REC' && actions.marker ? b('MARKER', 'Marker') : '';
  if (st === 'REC') return [b(actions.pause, 'Pause'), b('STOP', 'Stop', 'danger'), actions.marker ? b('MARKER', 'Marker') : ''].join('');
  if (st === 'PPAUSE' || st === 'PAUSE') return [b('REC', '● Resume', 'rec-btn'), b('STOP', 'Stop', 'danger')].join('');
  if (st === 'STOP') return b('REC', '● Record', 'rec-btn');
  return '';
}

function recorderCard({ target, title, st, elapsedMs, rows, ready, note, actions }) {
  return `<article class="card rec-card ${st === 'REC' ? 'recording' : ''}">
    <header class="card-head"><h3>${esc(title)}</h3><span class="card-state"><span class="pill rec-state st-${esc(st ?? 'none')}">${esc(recStateText(st))}</span></span></header>
    <div class="rec-clock num">${clock(elapsedMs)}</div>
    <dl class="rec-facts">${rows.map(([k, v]) => `<dt>${esc(t(k))}</dt><dd>${v}</dd>`).join('')}</dl>
    ${note ? `<p class="hint">${note}</p>` : ''}
    <div class="row">${target ? recButtons(target, st, ready, actions) : ''}</div>
  </article>`;
}

function trackTable(list, { showRecorded = true } = {}) {
  return `<table class="sheet rec-tracks"><thead><tr><th>${t('Track')}</th><th>${t('Source')}</th><th>${t('Name')}</th><th>${t('Feeds / note')}</th></tr></thead><tbody>${list.map((x) => {
    const note = x.off ? `<span class="hint">${t('silent')}</span>`
      : x.empty ? `<span class="chip warn">${t('Nothing plugged in')}</span>`
      : x.feeds?.length ? esc(x.feeds.map((f) => `→ ${f}`).join(', ')) : x.strip?.kind === 'main' ? `<span class="chip out">${t('Main mix')}</span>` : '';
    return `<tr class="${x.off || (showRecorded && x.recorded === false) ? 'off' : ''}"><td class="num">${x.track}</td><td class="src">${esc(t(x.label))}</td><td>${esc(x.name)}</td><td>${showRecorded && x.recorded === false ? `<span class="hint">${t('not recorded (track count)')}</span>` : note}</td></tr>`;
  }).join('')}</tbody></table>`;
}

function renderRecording() {
  const online = state?.status?.online;
  const m = recState.model;
  $('recCount').hidden = !(m && (m.cards.some((c) => c.state === 'REC') || m.stick.state === 'REC'));
  $('recBanner').innerHTML = state?.offline
    ? t('<b>Practice copy.</b> The recorder buttons here press a pretend recorder in the offline copy of “{name}”. Nothing is recorded and nothing reaches the real WING.', { name: esc(state.offline.name) })
    : REC_BANNER();
  $('recRead').textContent = recState.readAt ? t('Read {when}', { when: new Date(recState.readAt).toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit', second: '2-digit' }) }) : '';
  if (!online || !m) {
    $('recorders').innerHTML = `<div class="empty"><h2>${t(online ? (recState.error ? 'Couldn’t read the recorders' : 'Reading…') : 'The WING isn’t reachable')}</h2><p>${esc(recState.error ?? '')}</p></div>`;
    $('recWarnings').innerHTML = ''; $('recTracks').innerHTML = '';
    return;
  }
  const warn = [...m.warnings];
  if (m.routingMissing) warn.unshift({ level: 'info', text: t('This offline copy was saved before Patchbook read the recorders, so the track list below is a placeholder. Save the patch again at church to include it.') });
  $('recWarnings').innerHTML = warn.length ? `<ul class="rec-warnings">${warn.map((w) => `<li class="${w.level}">${esc(w.text)}</li>`).join('')}</ul>` : `<div class="diff-box same">${t('Recorders look ready.')}</div>`;

  const sdText = { NONE: 'No card', READY: 'Ready', PROTECT: 'Write-protected', ERASE: 'Erasing', ERROR: 'Error' };
  const cards = m.hasCard ? m.cards.map((c) => {
    const isFollower = m.linked && c.n === 2;
    return recorderCard({
      target: isFollower ? null : `sd${c.n}`,
      title: t('SD card {n}', { n: c.n }),
      st: c.state, elapsedMs: c.elapsedMs, ready: c.sd === 'READY' || c.state === 'REC' || c.state === 'PPAUSE',
      actions: { pause: 'PPAUSE', marker: true, blocked: m.cardBlocked },
      note: isFollower ? t('Linked to card 1 (64 tracks): it starts and stops with card 1.') : '',
      rows: [
        ['Card', `${esc(t(sdText[c.sd] ?? c.sd ?? '—'))}${c.sizeGb ? ` · ${c.sizeGb} GB` : ''}`],
        ['Time left', c.sd === 'READY' ? fmtDuration(c.freeMs) : '—'],
        ['Tracks', t('{n} (outputs WLIVE {from}–{to})', { n: c.tracks, from: (c.n - 1) * 32 + 1, to: (c.n - 1) * 32 + c.tracks })],
        ['Sessions on card', c.sessions ?? '—'],
        ...(c.state === 'REC' || c.state === 'PPAUSE' ? [['Markers', c.markers ?? 0]] : []),
      ],
    });
  }) : [];
  const k = m.stick;
  cards.push(recorderCard({
    target: 'stick', title: t('USB stick (front port)'), st: k.state, elapsedMs: k.elapsedS != null ? k.elapsedS * 1000 : null,
    ready: k.state !== 'ERROR' && k.state != null, actions: { pause: 'PAUSE', marker: false },
    rows: [['Tracks', `${k.tracks}${k.resolution ? ` · ${esc(k.resolution)} bits WAV` : ''}`], ['Folder', esc(k.path || '—')], ...(k.file ? [['File', esc(k.file)]] : [])],
  }));
  $('recorders').innerHTML = cards.join('');

  const sections = [];
  if (m.hasCard) {
    for (const c of m.cards) {
      const open = c.n === 1 || m.linked || c.sd === 'READY';
      sections.push(`<details class="rec-sec" ${open ? 'open' : ''}><summary>${t('SD card {n}', { n: c.n })} · ${t('{n} tracks', { n: c.tracks })}</summary>${trackTable(c.sources)}</details>`);
    }
  }
  sections.push(`<details class="rec-sec" open><summary>${t('USB stick')} · ${t('{n} tracks', { n: k.tracks })}</summary>${trackTable(k.sources)}</details>`);
  const usbUsed = m.usb.filter((t) => !t.off);
  sections.push(`<details class="rec-sec"><summary>${t('USB to the computer (Reaper etc.) · {n} of {total} channels carry a signal', { n: usbUsed.length, total: m.usb.length })}</summary>${m.usb.length ? trackTable(m.usb, { showRecorded: false }) : `<p class="hint">${t('Sync from the WING to read the USB outputs.')}</p>`}</details>`);
  $('recTracks').innerHTML = sections.join('');
}

$('recRefresh').addEventListener('click', () => readRecorders(true));
$('recorders').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-rec]');
  if (!btn) return;
  const { rec: target, action, seen } = btn.dataset;
  const where = t(REC_TARGET[target]);
  const text = {
    REC: ['Start recording on {where}?', 'The console starts recording on {where} now.', 'Yes, record'],
    PPAUSE: ['Pause {where}?', 'Recording pauses; Resume carries on in the same session.', 'Yes, pause'],
    PAUSE: ['Pause {where}?', 'Recording pauses; Resume carries on in the same file.', 'Yes, pause'],
    STOP: ['Stop recording on {where}?', 'The recording is closed and saved. Pressing Record again starts a new one.', 'Yes, stop'],
    MARKER: ['Add a marker on {where}?', 'Marks this moment in the recording (for example, the start of the sermon).', 'Yes, add marker'],
  }[action].map((x) => t(x, { where }));
  const ok = await confirmDialog({ title: text[0], lead: text[1], items: [], ok: text[2], warn: t(state.offline ? 'Practice copy: nothing reaches the real WING.' : 'This presses the button on the real console. The sound is not affected.') });
  if (!ok) return;
  btn.disabled = true;
  try {
    const res = await api('POST', '/api/recorder', { confirm: true, target, action, seen });
    toast(`${where[0].toUpperCase()}${where.slice(1)}: ${t(stateText(res.state))}${action === 'MARKER' ? ` ${t('(marker added)')}` : ''}.`, true);
  } catch (err) { toast(err.message); }
  await readRecorders();
});

// ---- split tracks -----------------------------------------------------------
// A WING-LIVE card in this computer's reader: copy a recording off it and split it into one WAV per
// track. The server does the work (lib/split.js); this shows the card, the names and the progress.
const splitState = { data: null, error: null, open: null, names: {}, loading: false, finishedSeen: null };
const GB = (b) => (b / 1e9).toLocaleString(LOCALE, { maximumFractionDigits: b >= 10e9 ? 0 : 1 });
const sizeText = (b) => (b < 1e9 ? `${Math.max(1, Math.round(b / 1e6))} MB` : `${GB(b)} GB`);
const hms = (sec) => (sec == null ? '—' : `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`);
const aboutMin = (sec) => (sec == null ? '' : sec < 90 ? t('about 1 min') : sec < 3600 ? t('about {n} min', { n: Math.round(sec / 60) }) : t('about {h} h {m} min', { h: Math.floor(sec / 3600), m: Math.round((sec % 3600) / 60) }));
// The console's clock, shown as it is ("2026-11-22T10:29:52" → "dom., 22 de nov. 10:29").
const consoleTime = (s) => (s ? new Date(s).toLocaleString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const sessionKey = (card, id) => `${card}|${id}`;
const PHASE = { copy: 'Copying from the card', verify: 'Checking the copy', split: 'Splitting into tracks' };

async function loadSplit() {
  if (splitState.loading) return;
  splitState.loading = true;
  try { splitState.data = await api('GET', '/api/split'); splitState.error = null; } catch (err) { splitState.error = err.message; }
  splitState.loading = false;
  splitState.finishedSeen = splitState.data?.job.finished.length ?? null;
  renderSplit();
}
// While the tab is open, look for a card every 4 s (it can go in or out at any time).
setInterval(() => { if (!document.hidden && visibleView() === 'split') { loadSplit(); if (!joinState.data) loadJoin(); } }, 4000);

function splitEstimate(x) { return $('splitVerify').checked ? x.estimateVerifyS : x.estimateS; }

function renderSplit() {
  const d = splitState.data;
  const job = d?.job;
  const running = job ? [job.current, ...job.queued].filter(Boolean).length : 0;
  $('splitCount').hidden = !running;
  $('splitCount').textContent = running;
  if (!d) { $('splitCards').innerHTML = splitState.error ? `<div class="empty"><h2>${t('Couldn’t look for the card')}</h2><p>${esc(splitState.error)}</p></div>` : ''; return; }
  if (document.activeElement !== $('splitDest')) $('splitDest').value = d.dest;
  $('splitDestPick').hidden = !d.canChoose;
  $('splitSrcPick').hidden = !d.canChoose;
  $('splitFree').textContent = d.free != null ? t('{n} GB free on this disk.', { n: GB(d.free) }) : '';
  renderSplitJob();
  if (!d.sources.length) {
    $('splitCards').innerHTML = `<div class="empty"><h2>${t('No WING-LIVE card in this computer')}</h2><p>${t('Put the SD card in the card reader (it shows up here by itself), or add a folder with the files copied from the card.')}</p></div>`;
    return;
  }
  // Don't redraw an open names list while someone is typing in it.
  if ($('splitCards').contains(document.activeElement) && document.activeElement.matches('input')) return;
  $('splitCards').innerHTML = d.sources.map((c) => {
    const card = c.kind === 'card';
    const button = card
      ? (d.canEject ? `<button class="btn" type="button" data-eject="${esc(c.path)}" ${c.busy ? 'disabled' : ''}>${t('Eject')}</button>` : '')
      : `<button class="btn" type="button" data-unsource="${esc(c.path)}" ${c.busy ? 'disabled' : ''}>${t('Remove from the list')}</button>`;
    const empty = c.missing ? t('This folder isn’t there any more (moved, renamed, or on a disk that’s not connected).')
      : t(card ? 'No recordings on this card.' : 'No recordings in this folder.');
    return `<article class="card split-card">
      <header class="card-head"><h3>${card ? t('Card “{name}”', { name: esc(c.name) }) : t('Folder “{name}”', { name: esc(c.name) })}</h3><span class="card-n">${esc(c.path)}</span>${button}</header>
      ${!card ? `<p class="hint">${t('Files already on this computer: they are split where they are, without copying.')}</p>` : ''}
      ${c.sessions.length ? c.sessions.map((x) => sessionHtml(c, x)).join('') : `<p class="hint">${empty}</p>`}
    </article>`;
  }).join('');
}

function sessionHtml(c, x) {
  const key = sessionKey(c.path, x.id);
  if (x.error) return `<div class="split-session"><div class="split-line"><b class="num">${esc(x.id)}</b> <span class="chip warn">${esc(x.error)}</span></div></div>`;
  const open = splitState.open === key;
  const facts = [hms(x.seconds), t('{n} tracks, {rate} kHz', { n: x.channels, rate: x.rate / 1000 }), sizeText(x.bytes), ...(x.markers ? [tn(x.markers, '1 marker', '{n} markers')] : [])];
  const status = x.queued ? `<span class="chip out">${t('In the queue')}</span>`
    : x.done ? `<span class="chip ok" title="${esc(x.done)}">${t('Already split')}</span>` : '';
  return `<div class="split-session ${open ? 'open' : ''}">
    <div class="split-line">
      <div class="split-when"><b>${esc(consoleTime(x.start) || x.id)}</b><span class="hint inline">${facts.map(esc).join(' · ')}</span></div>
      ${status}
      <span class="spacer"></span>
      <span class="hint inline">${esc(aboutMin(splitEstimate(x)))}</span>
      <button class="btn ${open ? '' : 'primary'}" type="button" data-open="${esc(key)}" ${x.queued ? 'disabled' : ''}>${t(open ? 'Close' : x.done ? 'Split again…' : 'Split…')}</button>
    </div>
    ${x.done ? `<p class="hint">${t('Saved in {path}', { path: `<code>${esc(x.done)}</code>` })}</p>` : ''}
    ${open ? namesHtml(c, x, key) : ''}
  </div>`;
}

function namesHtml(c, x, key) {
  const n = splitState.names[key];
  if (!n) return `<p class="hint">${t('Reading the track names…')}</p>`;
  if (n.error) return `<p class="hint">${esc(n.error)}</p>`;
  const from = {
    recording: t('Names from when this recording started ({when}).', { when: when(n.at) }),
    desk: t('Patchbook didn’t note the names when this was recorded, so these are the desk’s names now. If inputs moved since then, fix them here.'),
    lastKnown: t('The desk isn’t reachable, so these are the names it had the last time Patchbook read it ({when}). If inputs moved since then, fix them here.', { when: n.at ? when(n.at) : '' }),
    none: t('The desk isn’t reachable and Patchbook has no names for this recording: type them, or leave them blank (files are then just numbered).'),
  }[n.from];
  const chosen = n.tracks.filter((tr) => tr.include).length;
  return `<div class="split-names">
    <label class="split-title"><span>${t('Name of this recording (the folder the tracks go in)')}</span>
      <input class="cell-input" data-folder value="${esc(n.folder ?? x.folder)}" maxlength="80" placeholder="${esc(x.folder)}" aria-label="${esc(t('Name of this recording'))}"></label>
    <p class="hint">${esc(from)} ${t('Tracks switched off on the desk are left out; tick one to keep it anyway.')}</p>
    <div class="split-grid">${n.tracks.map((tr) => `<label class="split-track ${tr.include ? '' : 'skip'}">
      <input type="checkbox" data-inc="${tr.track}" ${tr.include ? 'checked' : ''}>
      <span class="num">${String(tr.track).padStart(2, '0')}</span>
      <input class="cell-input" data-name="${tr.track}" value="${esc(tr.name)}" maxlength="40" placeholder="${esc(tr.off ? t('off on the desk') : t('no name'))}" aria-label="${esc(t('Track {n} name', { n: tr.track }))}">
    </label>`).join('')}</div>
    <div class="row split-go">
      <button class="btn" type="button" data-all="1">${t('All tracks')}</button>
      <button class="btn" type="button" data-all="0">${t('None')}</button>
      <span class="spacer"></span>
      <span class="hint inline">${t('{n} of {total} tracks', { n: chosen, total: n.tracks.length })} · ${esc(aboutMin(splitEstimate(x)))}</span>
      <button class="btn primary" type="button" data-start="${esc(key)}" ${chosen ? '' : 'disabled'}>${t('Start')}</button>
    </div>
  </div>`;
}

function jobTitle(j) { return `${j.name ? `${j.name} · ` : ''}${consoleTime(j.start) || j.id} · ${hms(j.seconds)}`; }

function renderSplitJob() {
  const job = splitState.data?.job;
  if (!job) { $('splitJob').innerHTML = ''; return; }
  const parts = [];
  const cur = job.current;
  if (cur) {
    const pct = cur.total ? Math.min(100, (cur.done / cur.total) * 100) : 0;
    const steps = cur.phases.map((p) => {
      const i = cur.phases.indexOf(p), at = cur.phases.indexOf(cur.phase);
      return `<li class="${i < at ? 'past' : i === at ? 'now' : ''}">${t(PHASE[p])}</li>`;
    }).join('');
    parts.push(`<article class="card split-job">
      <header class="card-head"><h3>${esc(jobTitle(cur))}</h3><span class="card-state">${t('{n} tracks', { n: cur.tracks })}</span>
        <button class="btn danger" type="button" data-cancel="${esc(cur.key)}">${t('Cancel')}</button></header>
      <ol class="split-steps">${steps}</ol>
      <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><span style="width:${pct.toFixed(1)}%"></span></div>
      <div class="row"><span>${t(PHASE[cur.phase])}: <b class="num">${Math.floor(pct)}%</b></span><span class="spacer"></span>
        <span>${t('Time left: {t}', { t: esc(aboutMin(cur.leftS)) })}${job.queued.length ? ` · ${t('everything: {t}', { t: esc(aboutMin(job.leftS)) })}` : ''}</span></div>
      <p class="hint">${t('Saving in {path}', { path: `<code>${esc(cur.outDir)}</code>` })}</p>
    </article>`);
  }
  if (job.queued.length) {
    parts.push(`<ul class="rec-warnings">${job.queued.map((q) => `<li class="info">${t('Waiting')}: ${esc(jobTitle(q))} · ${esc(aboutMin(q.leftS))}
      <button class="btn" type="button" data-cancel="${esc(q.key)}">${t('Remove')}</button></li>`).join('')}</ul>`);
  }
  for (const f of job.finished.slice(0, 3)) parts.push(finishedHtml(f));
  $('splitJob').innerHTML = parts.join('');
}

function finishedHtml(f) {
  if (f.status === 'cancelled') return `<div class="diff-box"><b>${esc(jobTitle(f))}</b>: ${t('cancelled. Nothing was kept.')}</div>`;
  if (f.status === 'failed') return `<ul class="rec-warnings"><li class="warn"><b>${esc(jobTitle(f))}</b>: ${t('the split failed and nothing was kept.')} ${esc(f.error ?? '')}</li></ul>`;
  const r = f.result;
  const silent = r.tracks.filter((x) => x.peakDb == null || x.peakDb < -80);
  const hot = r.tracks.filter((x) => x.peakDb != null && x.peakDb > -1);
  const list = (xs) => xs.map((x) => esc(x.file.replace(/\.wav$/i, ''))).join(', ');
  return `<div class="diff-box split-done">
    <h3>${t('Done')}: ${esc(jobTitle(f))}</h3>
    <ul>
      <li>${t('{n} tracks in {path}', { n: r.tracks.length, path: `<code>${esc(f.outDir)}</code>` })} (${r.bits} bits${r.verified ? `, ${t('copy checked byte by byte')}` : ''}). ${t('Took {t}.', { t: esc(aboutMin(f.tookS)) })}</li>
      ${silent.length ? `<li>${t('Silent the whole time: {list}.', { list: list(silent) })}</li>` : ''}
      ${hot.length ? `<li class="warn-text">${t('Close to clipping (over −1 dBFS): {list}. Lower the gain on the S32 for these.', { list: list(hot) })}</li>` : ''}
      <li>${t(r.copied ? 'The original files from the card are in the “original” folder, and info.txt lists the peak of each track.' : 'info.txt lists the peak of each track.')}</li>
    </ul>
  </div>`;
}

$('splitVerify').addEventListener('change', renderSplit);
async function addSource(body, btn) {
  btn.disabled = true;
  try {
    const res = await api('POST', body ? '/api/split/sources' : '/api/split/choose-source', body ?? undefined);
    if (!res.cancelled) { $('splitSrc').value = ''; toast(t('Folder added.'), true); await loadSplit(); }
  } catch (err) { toast(err.message); }
  btn.disabled = false;
}
$('splitSrcPick').addEventListener('click', () => addSource(null, $('splitSrcPick')));
$('splitSrcAdd').addEventListener('click', () => addSource({ add: $('splitSrc').value }, $('splitSrcAdd')));
$('splitSrc').addEventListener('keydown', (e) => { if (e.key === 'Enter') addSource({ add: $('splitSrc').value }, $('splitSrcAdd')); });

$('splitDestPick').addEventListener('click', async () => {
  const b = $('splitDestPick');
  b.disabled = true;
  try {
    const res = await api('POST', '/api/split/choose-dest');
    if (!res.cancelled) {
      Object.assign(splitState.data, { dest: res.dest, free: res.free });
      $('splitDest').value = res.dest;
      toast(t('Tracks will be saved in {path}.', { path: res.dest }), true);
      renderSplit();
      loadJoin();
    }
  } catch (err) { toast(err.message); }
  b.disabled = false;
});
$('splitDestSave').addEventListener('click', async () => {
  try {
    const res = await api('POST', '/api/split/dest', { dest: $('splitDest').value });
    splitState.data.dest = res.dest; splitState.data.free = res.free;
    toast(t('Tracks will be saved in {path}.', { path: res.dest }), true);
    renderSplit();
    loadJoin();
  } catch (err) { toast(err.message); }
});

$('splitJob').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-cancel]');
  if (!b) return;
  const cur = splitState.data?.job.current;
  if (cur?.key === b.dataset.cancel && !await confirmDialog({ title: t('Cancel this split?'), lead: t('What was copied or split so far is deleted.'), items: [], ok: t('Yes, cancel'), warn: t('The card is not touched.') })) return;
  try { splitState.data.job = (await api('POST', '/api/split/cancel', { key: b.dataset.cancel })).job; renderSplit(); } catch (err) { toast(err.message); }
});

$('splitCards').addEventListener('click', async (e) => {
  const ej = e.target.closest('button[data-eject]');
  if (ej) {
    ej.disabled = true;
    try { await api('POST', '/api/split/eject', { card: ej.dataset.eject }); toast(t('Card ejected. You can take it out.'), true); } catch (err) { toast(err.message); }
    return loadSplit();
  }
  const un = e.target.closest('button[data-unsource]');
  if (un) {
    try { await api('POST', '/api/split/sources', { remove: un.dataset.unsource }); } catch (err) { toast(err.message); }
    return loadSplit();
  }
  const op = e.target.closest('button[data-open]');
  if (op) {
    const key = op.dataset.open;
    splitState.open = splitState.open === key ? null : key;
    renderSplit();
    if (splitState.open === key && !splitState.names[key]) {
      const [card, id] = [key.slice(0, key.lastIndexOf('|')), key.slice(key.lastIndexOf('|') + 1)];
      try { splitState.names[key] = await api('GET', `/api/split/tracks?card=${encodeURIComponent(card)}&id=${encodeURIComponent(id)}`); }
      catch (err) { splitState.names[key] = { error: err.message }; }
      renderSplit();
    }
    return;
  }
  const all = e.target.closest('button[data-all]');
  if (all && splitState.open) {
    for (const tr of splitState.names[splitState.open]?.tracks ?? []) tr.include = all.dataset.all === '1';
    return renderSplit();
  }
  const go = e.target.closest('button[data-start]');
  if (go) {
    const key = go.dataset.start;
    const n = splitState.names[key];
    const [card, id] = [key.slice(0, key.lastIndexOf('|')), key.slice(key.lastIndexOf('|') + 1)];
    go.disabled = true;
    try {
      const res = await api('POST', '/api/split', {
        card, id, dest: $('splitDest').value, verify: $('splitVerify').checked, namesFrom: n.from, namesEdited: !!n.edited, folder: n.folder ?? '',
        tracks: n.tracks.filter((tr) => tr.include).map((tr) => ({ track: tr.track, name: tr.name })),
      });
      splitState.open = null;
      delete splitState.names[key];
      toast(t('Started. Tracks go to {path}.', { path: res.outDir }), true);
    } catch (err) { toast(err.message); go.disabled = false; return; }
    loadSplit();
  }
});
$('splitCards').addEventListener('change', (e) => {
  const inc = e.target.closest('input[data-inc]');
  const n = splitState.open && splitState.names[splitState.open];
  if (!inc || !n) return;
  const tr = n.tracks.find((x) => x.track === Number(inc.dataset.inc));
  if (tr) tr.include = inc.checked;
  inc.blur();
  renderSplit();
});
$('splitCards').addEventListener('input', (e) => {
  const n = splitState.open && splitState.names[splitState.open];
  if (n && e.target.matches('input[data-folder]')) { n.folder = e.target.value; return; }
  const inp = e.target.closest('input[data-name]');
  if (!inp || !n) return;
  const tr = n.tracks.find((x) => x.track === Number(inp.dataset.name));
  if (tr) { tr.name = inp.value; n.edited = true; }
});

// ---- join tracks -------------------------------------------------------------
// Tracks from a split recording put together in one stereo file (MAIN L + MAIN R, plus SUB…).
// The server does the work (lib/join.js); this picks the folder, the tracks, their side and level.
const joinState = { data: null, error: null, folder: null, picks: {}, names: {}, loading: false, finishedSeen: null };
const SIDE_LABEL = { L: 'Left', R: 'Right', LR: 'Both' };

async function loadJoin() {
  if (joinState.loading) return;
  joinState.loading = true;
  try { joinState.data = await api('GET', '/api/join'); joinState.error = null; } catch (err) { joinState.error = err.message; }
  joinState.loading = false;
  joinState.finishedSeen = joinState.data?.job.finished.length ?? null;
  renderJoin();
}

// Each folder's choices, kept while the page is open: MAIN L / MAIN R ticked to start with.
function joinPicks(f) {
  return (joinState.picks[f.dir] ??= Object.fromEntries(f.tracks.map((x) => [x.file, { on: /(^|\s)MAIN [LR]$/i.test(x.name.replace(/^\d+\s+/, '')), side: x.side, gainDb: 0 }])));
}

// What the server will do (same rule as lib/join.js joinPlan): exact copy, or a mix in 32-bit float.
function joinSummary(f, picks) {
  const on = f.tracks.filter((x) => picks[x.file]?.on).map((x) => ({ ...x, ...picks[x.file] }));
  const side = (s) => on.filter((x) => x.side === 'LR' || x.side === s);
  const one = (xs) => xs.length === 1 && !Number(xs[0].gainDb);
  const exact = on.length && one(side('L')) && one(side('R')) && on.every((x) => x.bits === on[0].bits && x.float === on[0].float);
  const name = (n) => n.replace(/^\d+\s+/, '');
  let auto = on.map((x) => name(x.name)).join(' + ');
  if (on.length === 2 && / L$/.test(name(on[0].name)) && / R$/.test(name(on[1].name)) && name(on[0].name).slice(0, -2) === name(on[1].name).slice(0, -2)) auto = `${name(on[0].name).slice(0, -2)} LR`;
  return { on, exact, auto, leftEmpty: on.length && !side('L').length, rightEmpty: on.length && !side('R').length, seconds: Math.max(0, ...on.map((x) => x.seconds)) };
}

function renderJoin() {
  renderJoinJob();
  const d = joinState.data;
  if (!d) { $('joinBox').innerHTML = joinState.error ? `<p class="hint">${esc(joinState.error)}</p>` : ''; return; }
  if (!d.folders.length) { $('joinBox').innerHTML = `<p class="hint">${t('No split recordings in the save folder yet.')}</p>`; return; }
  if ($('joinBox').contains(document.activeElement) && document.activeElement.matches('input')) return; // someone is typing
  if (!d.folders.some((f) => f.dir === joinState.folder)) joinState.folder = d.folders[0].dir;
  const f = d.folders.find((x) => x.dir === joinState.folder);
  const picks = joinPicks(f);
  const sum = joinSummary(f, picks);
  const busy = !!d.job.current;
  const sideSelect = (x) => `<select data-jside="${esc(x.file)}" aria-label="${esc(t('Side for {name}', { name: x.name }))}">${Object.entries(SIDE_LABEL).map(([k, v]) => `<option value="${k}" ${picks[x.file].side === k ? 'selected' : ''}>${t(v)}</option>`).join('')}</select>`;
  $('joinBox').innerHTML = `<article class="card join-card">
    <label class="split-title"><span>${t('Recording')}</span>
      <select id="joinFolder">${d.folders.map((x) => `<option value="${esc(x.dir)}" ${x.dir === f.dir ? 'selected' : ''}>${esc(x.name)} · ${tn(x.tracks.length, '1 track', '{n} tracks')}</option>`).join('')}</select></label>
    <div class="join-grid">${f.tracks.map((x) => {
      const p = picks[x.file];
      return `<div class="join-track ${p.on ? '' : 'skip'}">
        <label><input type="checkbox" data-jon="${esc(x.file)}" ${p.on ? 'checked' : ''}> <span>${esc(x.name)}</span></label>
        ${p.on ? `${sideSelect(x)}<label class="join-gain"><input class="cell-input" type="number" step="0.5" min="-60" max="20" data-jgain="${esc(x.file)}" value="${p.gainDb}" aria-label="${esc(t('Level for {name} (dB)', { name: x.name }))}"> dB</label>` : ''}
      </div>`;
    }).join('')}</div>
    <label class="split-title"><span>${t('Name of the new file')}</span>
      <input class="cell-input" id="joinName" value="${esc(joinState.names[f.dir] ?? '')}" maxlength="80" placeholder="${esc(sum.auto || t('Choose the tracks above'))}"></label>
    <ul class="join-notes">
      ${!sum.on.length ? `<li>${t('Tick the tracks to put in the file.')}</li>`
        : sum.exact ? `<li>${t('Stereo file, an exact copy of the samples: nothing changes in the sound.')}</li>`
        : `<li>${t('Stereo file mixed in 32-bit float. If the mix goes over 0 dBFS, the whole file is lowered until its peak is at −0.1 dBFS.')}</li>`}
      ${sum.leftEmpty ? `<li class="warn-text">${t('Nothing goes to the left side: it will be silent.')}</li>` : ''}
      ${sum.rightEmpty ? `<li class="warn-text">${t('Nothing goes to the right side: it will be silent.')}</li>` : ''}
      <li>${t('“Both” puts the track in the left and right at the same level.')}</li>
    </ul>
    <div class="row split-go"><span class="spacer"></span>
      ${sum.on.length ? `<span class="hint inline">${tn(sum.on.length, '1 track', '{n} tracks')} · ${hms(sum.seconds)}</span>` : ''}
      <button class="btn primary" type="button" id="joinGo" ${sum.on.length && !busy ? '' : 'disabled'}>${t('Join')}</button></div>
  </article>`;
}

function renderJoinJob() {
  const job = joinState.data?.job;
  if (!job) { $('joinJob').innerHTML = ''; return; }
  const parts = [];
  const cur = job.current;
  if (cur) {
    const pct = cur.total ? Math.min(100, (cur.done / cur.total) * 100) : 0;
    parts.push(`<article class="card split-job">
      <header class="card-head"><h3>${esc(cur.file)}</h3><span class="card-state">${esc(cur.tracks.map((x) => x.name).join(' + '))}</span>
        <button class="btn danger" type="button" data-jcancel="${esc(cur.key)}">${t('Cancel')}</button></header>
      <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><span style="width:${pct.toFixed(1)}%"></span></div>
      <div class="row"><span>${t(cur.phase === 'level' ? 'Lowering the level' : 'Joining')}: <b class="num">${Math.floor(pct)}%</b></span></div>
      <p class="hint">${t('Saving in {path}', { path: `<code>${esc(cur.dir)}</code>` })}</p>
    </article>`);
  }
  for (const f of job.finished.slice(0, 3)) {
    if (f.status === 'cancelled') parts.push(`<div class="diff-box"><b>${esc(f.file)}</b>: ${t('cancelled. Nothing was kept.')}</div>`);
    else if (f.status === 'failed') parts.push(`<ul class="rec-warnings"><li class="warn"><b>${esc(f.file)}</b>: ${t('the join failed and nothing was kept.')} ${esc(f.error ?? '')}</li></ul>`);
    else {
      const r = f.result;
      const pk = r.peakDb.map((x) => (x == null ? '−∞' : x.toLocaleString(LOCALE).replace('-', '−'))).join(' / ');
      parts.push(`<div class="diff-box split-done">
        <h3>${t('Done')}: ${esc(r.file)}</h3>
        <ul>
          <li>${t('In {path}', { path: `<code>${esc(f.dir)}</code>` })}: ${esc(f.tracks.map((x) => `${x.name} → ${t(SIDE_LABEL[x.side])}${x.gainDb ? ` (${x.gainDb > 0 ? '+' : ''}${x.gainDb} dB)` : ''}`).join(', '))}.</li>
          <li>${r.exact ? t('Exact copy of the samples, {bits}-bit.', { bits: r.bits }) : t('Mixed, 32-bit float.')} ${t('Peak left / right: {pk} dBFS.', { pk })}</li>
          ${r.loweredDb ? `<li class="warn-text">${t('The mix went over 0 dBFS, so the whole file was lowered by {db} dB.', { db: r.loweredDb.toLocaleString(LOCALE) })}</li>` : ''}
        </ul>
      </div>`);
    }
  }
  $('joinJob').innerHTML = parts.join('');
}

$('joinBox').addEventListener('change', (e) => {
  const f = joinState.data?.folders.find((x) => x.dir === joinState.folder);
  if (e.target.id === 'joinFolder') { joinState.folder = e.target.value; e.target.blur(); return renderJoin(); }
  if (!f) return;
  const picks = joinPicks(f);
  const on = e.target.closest('input[data-jon]');
  if (on) { picks[on.dataset.jon].on = on.checked; on.blur(); return renderJoin(); }
  const side = e.target.closest('select[data-jside]');
  if (side) { picks[side.dataset.jside].side = side.value; side.blur(); return renderJoin(); }
  const gain = e.target.closest('input[data-jgain]');
  if (gain) { const v = Number(gain.value); picks[gain.dataset.jgain].gainDb = Number.isFinite(v) ? Math.max(-60, Math.min(20, v)) : 0; gain.blur(); return renderJoin(); }
});
$('joinBox').addEventListener('input', (e) => {
  if (e.target.id === 'joinName' && joinState.folder) joinState.names[joinState.folder] = e.target.value;
});
$('joinBox').addEventListener('click', async (e) => {
  const go = e.target.closest('#joinGo');
  if (!go) return;
  const f = joinState.data?.folders.find((x) => x.dir === joinState.folder);
  if (!f) return;
  // A level typed but not yet confirmed (no change event) still counts.
  const typing = document.activeElement?.closest?.('input[data-jgain]');
  if (typing) { const v = Number(typing.value); joinPicks(f)[typing.dataset.jgain].gainDb = Number.isFinite(v) ? Math.max(-60, Math.min(20, v)) : 0; }
  const picks = joinPicks(f);
  go.disabled = true;
  try {
    const res = await api('POST', '/api/join', {
      folder: f.dir, name: joinState.names[f.dir] ?? '',
      tracks: f.tracks.filter((x) => picks[x.file].on).map((x) => ({ file: x.file, side: picks[x.file].side, gainDb: picks[x.file].gainDb })),
    });
    joinState.data.job = res.job;
    delete joinState.names[f.dir];
    toast(t('Joining into {file}.', { file: res.file }), true);
    renderJoin();
  } catch (err) { toast(err.message); go.disabled = false; }
});
$('joinJob').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-jcancel]');
  if (!b) return;
  try { joinState.data.job = (await api('POST', '/api/join/cancel', { key: b.dataset.jcancel })).job; renderJoin(); } catch (err) { toast(err.message); }
});

// ---- saved patches --------------------------------------------------------
let openSavedId = null;

function renderSaved() {
  const list = state.saved;
  $('savedCount').hidden = !list.length;
  $('savedCount').textContent = list.length;
  $('savedList').innerHTML = list.length
    ? `<ul class="saved-list">${list.map((p) => `
        <li class="saved-item ${p.id === openSavedId ? 'open' : ''}">
          <div class="meta"><b>${esc(p.name)}</b><span>${t('Saved {when} · {n} channels patched', { when: when(p.at), n: p.patched })}${p.offlineReady ? ` · <span class="ready" title="${t('Open at home with: node server.js --offline')}">${t('offline copy')}</span>` : ''}</span></div>
          <div class="actions">
            <button class="btn" type="button" data-open="${p.id}">${t(p.id === openSavedId ? 'Close' : 'Open')}</button>
            <a class="btn" href="/api/saved/${p.id}/export.csv?lang=${lang}" download>CSV</a>
            <button class="btn danger" type="button" data-delete="${p.id}" data-name="${esc(p.name)}">${t('Delete')}</button>
          </div>
        </li>`).join('')}</ul>`
    : `<div class="empty"><p>${t('No saved patches yet. Sync, then save the patch with a name you’ll recognise later.')}</p></div>`;
  if (openSavedId && !list.some((p) => p.id === openSavedId)) { openSavedId = null; $('savedDetail').innerHTML = ''; }
}

async function openSaved(id) {
  if (openSavedId === id) { openSavedId = null; $('savedDetail').innerHTML = ''; renderSaved(); return; }
  try {
    const p = await api('GET', `/api/saved/${id}`);
    openSavedId = id;
    renderSaved();
    const diff = state.snapshot
      ? p.diff.length
        ? `<div class="diff-box"><h3>${t('Different on the console now (compared with this saved patch)')}</h3><ul>${p.diff.map((c) => `<li>${esc(showMsg(t, c))}</li>`).join('')}</ul></div>`
        : `<div class="diff-box same">${t('The console matches this saved patch.')}</div>`
      : '';
    const rows = rowsFor(p.snapshot, p.notes).filter((r) => r.patched || r.name || r.note.mic || r.note.notes);
    $('savedDetail').innerHTML = `
      <div class="detail-head"><h2>${esc(p.name)}</h2><span class="hint">${t('Console as of {when}', { when: when(p.snapshot.at) })}</span>
        <span class="spacer"></span><button class="btn" type="button" id="printSaved">${t('Print')}</button></div>
      ${diff}
      ${sheetHtml(rows, { editable: false, title: `${p.name} — ${when(p.snapshot.at)}` })}`;
    $('savedDetail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) { toast(err.message); }
}

$('savedList').addEventListener('click', async (e) => {
  const open = e.target.closest('[data-open]');
  if (open) return openSaved(open.dataset.open);
  const del = e.target.closest('[data-delete]');
  if (del && confirm(t('Delete the saved patch “{name}”? This can’t be undone.', { name: del.dataset.name }))) {
    try { await api('DELETE', `/api/saved/${del.dataset.delete}`); toast(t('Deleted.'), true); }
    catch (err) { toast(err.message); }
  }
});
$('savedDetail').addEventListener('click', (e) => {
  if (e.target.id === 'printSaved') window.print();
});

$('saveForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const p = await api('POST', '/api/saved', { name: $('saveName').value });
    $('saveName').value = '';
    toast(t('Saved “{name}”.', { name: p.name }), true);
  } catch (err) { toast(err.message); }
});
$('savePatchBtn').addEventListener('click', () => {
  showView('saved');
  $('saveName').focus();
});

// ---- changes --------------------------------------------------------------
function renderChanges() {
  const h = state.history;
  $('changeCount').hidden = !h.length;
  $('changeCount').textContent = h.length;
  $('changes').innerHTML = h.length
    ? h.map((e) => `<div class="sync-entry"><h3>${when(e.at)}</h3><ul>${e.changes.map((c) => `<li>${esc(showMsg(t, c))}</li>`).join('')}</ul></div>`).join('')
    : `<div class="empty"><p>${t('No changes recorded yet. They appear after your second sync.')}</p></div>`;
}

// ---- settings -------------------------------------------------------------
function renderSettings() {
  if (document.activeElement?.id !== 'wingIp') $('wingIp').value = state.settings.wingIp;
  $('sbPort').value = state.settings.stageboxPort;
  const c = state.status.console;
  $('consoleInfo').textContent = c ? t('Connected to {name} ({model}), firmware {fw}, serial {serial}.', { name: c.name, model: c.model, fw: c.firmware, serial: c.serial }) : '';
}

$('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('POST', '/api/settings', { wingIp: $('wingIp').value, stageboxPort: $('sbPort').value });
    toast(res.status.online ? t('Connected to {name}.', { name: res.status.console.name }) : t('Saved, but the WING is not answering at that address.'), res.status.online);
  } catch (err) { toast(err.message); }
});

// Find on network: one WING found → connect straight away; several → tap the right one.
async function connectTo(ip) {
  $('wingIp').value = ip;
  try {
    const res = await api('POST', '/api/settings', { wingIp: ip, stageboxPort: $('sbPort').value });
    toast(res.status.online ? t('Connected to {name}.', { name: res.status.console.name }) : t('Saved, but the WING is not answering at that address.'), res.status.online);
    return res.status.online;
  } catch (err) { toast(err.message); return false; }
}

$('findBtn').addEventListener('click', async () => {
  const btn = $('findBtn');
  btn.disabled = true;
  btn.textContent = t('Searching…');
  $('found').innerHTML = '';
  try {
    const { found, current: was } = await api('POST', '/api/discover');
    let current = was;
    if (found.length === 1 && found[0].ip !== current && !state.offline && !state.demo && await connectTo(found[0].ip)) current = found[0].ip;
    $('found').innerHTML = found.length
      ? `${found.length > 1 ? `<li class="hint">${t('More than one WING answered. Tap the one to use:')}</li>` : ''}${found.map((f) => `<li><button class="btn" type="button" data-ip="${esc(f.ip)}"><span>${esc(f.name)}${f.ip === current ? ` · ${t('connected')}` : ''}</span><span class="num">${esc(f.ip)}</span></button></li>`).join('')}`
      : `<li class="hint">${t('No WING answered. Check the network cable or Wi-Fi, and that the console is on. You can also type the IP from the console’s Setup → Remote screen.')}</li>`;
  } catch (err) { toast(err.message); }
  btn.disabled = false;
  btn.textContent = t('Find on network');
});
$('found').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ip]');
  // Tapping the current console again retries it (useful when it stopped answering).
  if (b && (b.dataset.ip !== state.settings.wingIp || !state.status.online)) connectTo(b.dataset.ip);
});

// ---- live updates ---------------------------------------------------------
function renderAll() {
  renderStatus();
  const active = document.activeElement;
  if (!active?.matches('.cell-input')) renderPatch();
  invalidateMix();
  MIX_VIEWS[visibleView()]?.(); // hidden mix views are drawn when their tab is opened
  renderFixes();
  renderRecording();
  renderSaved();
  renderChanges();
  renderSettings();
}

function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('open', () => { if (serverDown) { serverDown = false; if (state) renderStatus(); } });
  es.addEventListener('state', (e) => { serverDown = false; state = JSON.parse(e.data); renderAll(); });
  // A plan saved on another device: show it, unless this page has edits it hasn't saved yet.
  es.addEventListener('plan', (e) => {
    state.plan = JSON.parse(e.data);
    if (!planState.pending) { planState.slots = null; planState.undo = []; if (visibleView() === 'plan') renderPlan(); }
  });
  es.addEventListener('split', (e) => {
    if (!splitState.data) return loadSplit();
    splitState.data.job = JSON.parse(e.data);
    // A split ended: read the card again so its recordings show "Already split".
    if (splitState.data.job.finished.length !== splitState.finishedSeen) { loadSplit(); loadJoin(); } else renderSplit();
  });
  es.addEventListener('join', (e) => {
    if (!joinState.data) return loadJoin();
    joinState.data.job = JSON.parse(e.data);
    // A join ended: read the folders again (the new file is there now).
    if (joinState.data.job.finished.length !== joinState.finishedSeen) loadJoin(); else renderJoin();
  });
  es.addEventListener('status', (e) => { state.status = JSON.parse(e.data); renderStatus(); renderSettings(); renderFixes(); renderRecording(); });
  es.addEventListener('note', (e) => {
    const { ch, note } = JSON.parse(e.data);
    state.notes[ch] = note;
    for (const i of document.querySelectorAll(`.cell-input[data-ch="${ch}"]`)) {
      if (i !== document.activeElement) i.value = note[i.dataset.key] ?? '';
    }
    if (patchView === 'grid' && !$('noteDialog').open) renderPatch(); // notes show on the squares
  });
  es.addEventListener('live-strip', (e) => {
    const { key, field, value } = JSON.parse(e.data);
    ((state.liveStrips ??= {})[key] ??= {})[field] = value;
    invalidateMix();
    const aux = /^aux\/(\d+)$/.exec(key);
    if (aux && (field === 'mute' || field === 'fader')) {
      const base = state.snapshot.aux?.[aux[1] - 1] ?? {};
      const lv = state.liveStrips[key];
      for (const cell of document.querySelectorAll(`[data-row="aux${aux[1]}"] [data-f="live"]`)) cell.innerHTML = `<span class="flash">${liveHtml({ mute: lv.mute ?? base.mute, fader: lv.fader ?? base.fader })}</span>`;
    }
    scheduleMixRedraw();
  });
  es.addEventListener('live', (e) => {
    const { ch, field, value } = JSON.parse(e.data);
    (state.live[ch] ??= {})[field] = value;
    invalidateMix();
    scheduleMixRedraw();
    const cells = document.querySelectorAll(`[data-row="${ch}"] [data-f="live"]`);
    if (!cells.length) return;
    if (field === 'mute' || field === 'fader') {
      const lv = state.live[ch];
      const base = state.snapshot.channels[ch - 1];
      for (const cell of cells) cell.innerHTML = `<span class="flash">${liveHtml({ mute: lv.mute ?? base.mute, fader: lv.fader ?? base.fader })}</span>`;
    } else if (!document.activeElement?.matches('.cell-input')) {
      renderPatch();
    }
  });
  // EventSource reconnects by itself; until then, say the server is gone (not the console).
  es.onerror = () => {
    serverDown = true;
    if (state) { state.status = { ...state.status, online: false }; renderStatus(); }
  };
}
connect();
