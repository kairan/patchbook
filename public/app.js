import { WING_COLORS, faderText, GROUP_LABELS, fxLabel } from './labels.js';
import { mixModel, withLive } from './mix.js';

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
  const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const when = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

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
  });
}
try { showView(localStorage.getItem('patchbook.view') || 'patch'); } catch { showView('patch'); }

// ---- header ---------------------------------------------------------------
function renderStatus() {
  const { status, settings, demo, snapshot } = state;
  const el = $('status');
  el.className = `status ${status.online && !serverDown ? 'online' : settings.wingIp || serverDown ? 'offline' : ''}`;
  const label = serverDown
    ? 'Patchbook stopped on the booth computer: start it again (node server.js)'
    : status.online
      ? state.offline
        ? `Offline copy of “${esc(state.offline.name)}” · practice only, nothing reaches the real WING`
        : `${esc(status.console?.name || 'WING')} · ${esc(settings.wingIp)}${demo ? ' · demo' : ''}`
      : settings.wingIp ? `Can't reach WING at ${esc(settings.wingIp)}` : 'No console set up';
  el.innerHTML = `<span class="dot"></span><span>${label}</span>`;
  $('synced').textContent = snapshot ? `Synced ${when(snapshot.at)}` : '';
  const btn = $('syncBtn');
  btn.disabled = !status.online || status.syncing;
  btn.textContent = status.syncing ? 'Syncing…' : 'Sync from WING';
}

$('syncBtn').addEventListener('click', async () => {
  try {
    const { changes } = await api('POST', '/api/sync');
    toast(changes.length ? `Synced — ${changes.length} change${changes.length > 1 ? 's' : ''} since last time (see Changes).` : 'Synced — nothing changed since last time.', true);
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
  const field = (r, key, label, ph) => editable
    ? `<td class="edit ${key === 'notes' ? 'notes-col' : ''}" data-label="${label}"><input class="cell-input" data-ch="${r.key}" data-key="${key}" value="${esc(r.note[key])}" placeholder="${ph}" aria-label="${r.kind === 'aux' ? 'Aux' : 'Ch'} ${r.n} ${label}"></td>`
    : `<td class="edit" data-label="${label}">${esc(r.note[key])}</td>`;
  return `
    <div class="print-title">${esc(title)}</div>
    <table class="sheet">
      <thead><tr><th>Ch</th><th>Name</th><th>Input</th><th>48V</th><th>Gain</th>${editable ? '<th class="live-col">Live</th>' : ''}<th>Mic / DI</th><th>Stand / where</th><th>Notes</th></tr></thead>
      <tbody>${rows.map((r, i) => `${r.kind === 'aux' && rows[i - 1]?.kind !== 'aux' ? `<tr class="group-row"><td colspan="${editable ? 9 : 8}">Aux inputs</td></tr>` : ''}
        <tr class="${r.patched ? '' : 'off'}" ${editable ? `data-row="${r.key}"` : ''}>
          <td class="chnum num" title="${r.kind === 'aux' ? `Aux input ${r.n}` : `Channel ${r.n}`}">${r.chLabel}</td>
          <td><div class="scribble"><span class="swatch" style="background:${WING_COLORS[r.color]?.hex ?? ''}" title="${esc(WING_COLORS[r.color]?.name ?? '')}"></span>${r.inherited
            ? `<span class="inherited" title="This channel has no name of its own. Like the console, Patchbook shows the input's name.">${esc(r.label)}</span>`
            : `<span>${esc(r.label) || '<span class="hint">—</span>'}</span>`}</div></td>
          <td class="src">${esc(r.srcLabel)}${r.stereo ? ' <span class="pill st" title="Stereo source: uses both inputs">ST</span>' : ''}${r.srcName && r.srcName !== r.label ? `<small>${esc(r.srcName)}</small>` : ''}</td>
          <td>${r.phantom ? '<span class="pill p48">48V</span>' : ''}</td>
          <td class="num">${r.gain != null && r.patched ? r.gain.toFixed(1) : ''}</td>
          ${editable ? `<td class="live live-col num" data-f="live">${liveHtml(r)}</td>` : ''}
          ${field(r, 'mic', 'Mic / DI', 'e.g. SM58')}
          ${field(r, 'stand', 'Stand / where', 'e.g. Pulpit')}
          ${field(r, 'notes', 'Notes', '')}
        </tr>`).join('')}
      </tbody>
    </table>
    ${rows.length ? '' : '<div class="empty"><p>No channels match.</p></div>'}`;
}

function renderPatch() {
  const body = $('patchBody');
  if (!state.snapshot) {
    body.innerHTML = `<div class="empty"><h2>No patch sheet yet</h2><p>${state.status.online
      ? 'Press <b>Sync from WING</b> to read the console.'
      : 'Go to <b>Settings</b> and enter your WING’s IP address.'}</p></div>`;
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
  body.innerHTML = sheetHtml(rows, { editable: true, title: `Patch sheet — ${state.status.console?.name || 'WING'} — ${when(state.snapshot.at)}` });
}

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
  } catch (err) { toast(`Couldn't save Ch ${ch}: ${err.message}`); }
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
    el.innerHTML = `<div class="empty"><h2>Nothing read yet</h2><p>${state.status.online ? 'Press <b>Sync from WING</b> to read the console.' : 'Go to <b>Settings</b> and enter your WING’s IP address.'}</p></div>`;
    return true;
  }
  if (!state.snapshot.buses) {
    el.innerHTML = '<div class="empty"><h2>Sync again to see this</h2><p>The last sync was made before Patchbook read buses, mains, matrices, DCAs and effects. Press <b>Sync from WING</b>.</p></div>';
    return true;
  }
  return false;
}

function procChips(x) {
  const c = [];
  if (x.mono === 1) c.push('<span class="chip">Mono</span>');
  if (x.mono === 0) c.push('<span class="chip">Stereo</span>');
  if (x.eq) c.push('<span class="chip">EQ</span>');
  if (x.dyn) c.push(`<span class="chip">${esc(x.dyn === 'COMP' ? 'Compressor' : x.dyn)}</span>`);
  if (x.inserts?.pre) c.push(`<span class="chip fx">${esc(x.inserts.pre)} pre</span>`);
  if (x.inserts?.post) c.push(`<span class="chip fx">${esc(x.inserts.post)} post</span>`);
  if (x.inserts?.emptyOn) c.push('<span class="chip warn" title="The insert is switched on but no effect is chosen, so it does nothing.">Insert on, no effect</span>');
  if (x.delay != null) c.push(`<span class="chip">Delay ${esc(x.delay)} ms</span>`);
  for (const o of x.outs ?? []) c.push(`<span class="chip out">→ ${esc(o.label)}${o.strip?.side && x.mono !== 1 ? ` (${o.strip.side})` : ''}</span>`);
  for (const r of x.returns ?? []) c.push(`<span class="chip">Returns on ${esc(r.label)}</span>`);
  return c.join('');
}

function feedList(feeds, { empty = 'Nothing sent here', showMode = true } = {}) {
  if (!feeds.length) return `<p class="none">${empty}</p>`;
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
      <h3>${esc(x.name) || '<span class="hint">no name</span>'}</h3>
      <span class="card-state">${stateHtml(x)}</span>
    </header>
    ${body}
  </article>`;
}

const notInUse = (list) => (list.length ? `<p class="hint idle">Not in use: ${list.map((x) => esc(x.label)).join(', ')}.</p>` : '');

// ---- stage box ------------------------------------------------------------
function renderStagebox() {
  const el = $('stagebox');
  const port = state.settings.stageboxPort;
  $('sbHint').textContent = `The S32 as the WING sees it on ${GROUP_LABELS[port]}: what each input jack feeds, and what each output jack carries.`;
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
      <span class="to">${j.feeds.length ? j.feeds.map((c) => `→ <b>${esc(c.label)}</b> ${esc(c.name)}${c.side ? ` <span class="hint">(${c.side})</span>` : ''}${c.alt ? ' <span class="hint">(alt)</span>' : ''}`).join('<br>') : 'Not used'}</span>
      ${color ? `<span class="bar" style="background:${color}"></span>` : ''}
    </div>`;
  }).join('');

  const outs = mix.stagebox.outputs;
  $('stageboxOuts').innerHTML = outs.length ? outs.map((o) => {
    const strip = o.strip ? { bus: mix.buses, main: mix.mains, mtx: mix.matrices }[o.strip.kind]?.[o.strip.n - 1] : null;
    return `<div class="jack ${o.src.grp === 'OFF' ? 'unused' : ''}">
      <span class="n">Out ${o.n}</span>
      <span class="nm">${o.src.grp === 'OFF' ? '<span class="hint">Off</span>' : esc(o.name) || '<span class="hint">no name</span>'}</span>
      <span class="to">${o.src.grp === 'OFF' ? 'Nothing assigned' : `← <b>${esc(o.srcLabel)}</b>`}</span>
      ${strip?.color ? `<span class="bar" style="background:${colorOf(strip.color)}"></span>` : ''}
    </div>`;
  }).join('') : '<p class="hint">Sync again to read the S32 outputs.</p>';

  const other = mix.otherOutputs.filter((o) => o.src.grp !== 'OFF');
  $('otherOuts').innerHTML = other.length ? `<h2 class="section-title">Other outputs in use</h2>
    <ul class="plain">${other.map((o) => `<li><b>${esc(o.label)}</b> ← ${esc(o.srcLabel)}${o.name ? ` · ${esc(o.name)}` : ''}</li>`).join('')}</ul>` : '';
}

// ---- buses, mains, matrix, DCA, effects ------------------------------------
function renderBuses() {
  const el = $('buses');
  if (needsSync(el)) return;
  const mix = currentMix();
  const used = mix.buses.filter((b) => b.name || b.feeds.length || b.outs.length);
  el.innerHTML = `<div class="cards">${used.map((b) => card(b, `
    <div class="chips">${procChips(b)}${b.mains.some((m) => m.on) ? `<span class="chip">To ${b.mains.map((m, i) => (m.on ? `Main ${i + 1}` : '')).filter(Boolean).join(', ')}</span>` : ''}</div>
    ${feedList(b.feeds)}`)).join('')}</div>
    ${notInUse(mix.buses.filter((b) => !used.includes(b)))}`;
}

function renderMains() {
  const el = $('mains');
  if (needsSync(el)) return;
  const mix = currentMix();
  el.innerHTML = `<div class="cards wide">${mix.mains.map((m) => card(m, `
    <div class="chips">${procChips(m)}${m.mtx.some((x) => x.on) ? `<span class="chip">To ${m.mtx.map((x, i) => (x.on ? `Matrix ${i + 1}` : '')).filter(Boolean).join(', ')}</span>` : ''}</div>
    ${feedList(m.feeds, { empty: 'Nothing assigned to this main', showMode: false })}`, { dim: !m.feeds.length && !m.outs.length })).join('')}</div>`;
}

function renderMatrix() {
  const el = $('matrix');
  if (needsSync(el)) return;
  const mix = currentMix();
  const used = mix.matrices.filter((x) => x.used);
  el.innerHTML = used.length
    ? `<div class="cards">${used.map((x) => card(x, `
        <div class="chips">${procChips(x)}${x.direct ? `<span class="chip">Direct in: ${esc(x.direct)}</span>` : ''}</div>
        ${feedList(x.feeds, { empty: 'Nothing sent to this matrix', showMode: false })}`)).join('')}</div>${notInUse(mix.matrices.filter((x) => !x.used))}`
    : '<div class="empty"><h2>No matrices in use</h2><p>None of the 8 matrices has a name, a source or an output. That’s normal when the PA is fed straight from the mains.</p></div>';
}

function memberChips(members) {
  return members.length
    ? `<div class="members">${members.map((m) => `<span class="member ${m.mute ? 'muted' : ''}">${who(m)}</span>`).join('')}</div>`
    : '<p class="none">No members</p>';
}

function renderDca() {
  const el = $('dca');
  if (needsSync(el)) return;
  const mix = currentMix();
  const dcas = mix.dcas.filter((d) => d.name || d.members.length);
  const groups = mix.muteGroups.filter((g) => g.name || g.members.length || g.mute);
  el.innerHTML = `
    <h2 class="section-title">DCAs</h2>
    <div class="cards">${dcas.map((d) => card(d, memberChips(d.members))).join('') || '<p class="hint">No DCAs set up.</p>'}</div>
    ${notInUse(mix.dcas.filter((d) => !dcas.includes(d)))}
    <h2 class="section-title">Mute groups</h2>
    <div class="cards">${groups.map((g) => `<article class="card ${g.mute ? 'active' : ''}">
      <header class="card-head"><span class="card-n">${esc(g.label)}</span><h3>${esc(g.name) || '<span class="hint">no name</span>'}</h3>
        <span class="card-state">${g.mute ? '<span class="pill mute" title="Every member is muted right now">ACTIVE</span>' : '<span class="hint">off</span>'}</span></header>
      ${memberChips(g.members)}</article>`).join('') || '<p class="hint">No mute groups set up.</p>'}</div>`;
}

function renderFx() {
  const el = $('fx');
  if (needsSync(el)) return;
  const mix = currentMix();
  const warn = mix.emptyInserts.length
    ? `<div class="diff-box warn-box">Insert switched on with no effect chosen (does nothing): ${mix.emptyInserts.map((r) => `<b>${esc(r.label)}</b> ${esc(r.name)}`).join(', ')}.</div>` : '';
  el.innerHTML = `${warn}<div class="cards">${mix.fx.map((f) => `<article class="card ${f.loaded ? '' : 'dim'}">
      <header class="card-head"><span class="card-n">FX ${f.n}</span><h3>${esc(fxLabel(f.model))}</h3>
        <span class="card-state">${f.loaded && f.model !== fxLabel(f.model) ? `<span class="hint num">${esc(f.model)}</span>` : ''}</span></header>
      ${f.loaded ? `<div class="chips"><span class="chip">Mix ${esc(f.mix ?? '?')}%</span>${f.users.length ? '' : '<span class="chip warn">Loaded, not used</span>'}</div>
        ${f.users.length ? `<ul class="plain">${f.users.map((u) => `<li>${who(u)} <span class="hint">· ${esc(u.where)}</span></li>`).join('')}</ul>` : ''}` : '<p class="none">Empty slot</p>'}
    </article>`).join('')}</div>`;
}

const MIX_VIEWS = { stagebox: renderStagebox, buses: renderBuses, mains: renderMains, matrix: renderMatrix, dca: renderDca, fx: renderFx };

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
const FIX_BANNER = $('fixBanner').innerHTML;
const STATUS = { fixable: 'Can fix', manual: 'Do on the desk', ok: 'OK now' };

async function checkFixes() {
  if (fixState.busy) return;
  fixState.busy = true;
  $('checkFixesBtn').disabled = true;
  $('checkFixesBtn').textContent = 'Checking…';
  try {
    const res = await api('GET', '/api/fixes');
    fixState.checkedAt = res.checkedAt;
    fixState.findings = res.findings;
    fixState.selected = new Set(res.findings.filter((f) => f.defaultOn).map((f) => f.id));
    if (res.lastFix) state.lastFix = res.lastFix;
  } catch (err) { toast(err.message); }
  fixState.busy = false;
  $('checkFixesBtn').disabled = false;
  $('checkFixesBtn').textContent = 'Check console';
  renderFixes();
}

function selectedChanges() {
  return fixState.findings.filter((f) => f.status === 'fixable' && fixState.selected.has(f.id)).flatMap((f) => f.changes);
}

function renderFixes() {
  const el = $('fixes');
  const online = state?.status?.online;
  $('fixesChecked').textContent = fixState.checkedAt ? `Checked ${when(fixState.checkedAt)}` : '';
  $('fixBanner').innerHTML = state?.offline
    ? `<b>Practice copy.</b> Fixes here change only the offline copy of “${esc(state.offline.name)}”, never the real WING. Use it to try fixes before doing them at church.`
    : FIX_BANNER;
  const lf = state?.lastFix;
  $('undoFixBtn').hidden = !lf || lf.undone;
  $('undoFixBtn').textContent = lf ? `Undo last fix (${lf.count} change${lf.count === 1 ? '' : 's'}, ${when(lf.at)})` : 'Undo last fix';
  const n = selectedChanges().length;
  $('applyFixesBtn').disabled = !online || !n || state?.status?.writing;
  $('applyFixesBtn').textContent = n ? `Apply selected fixes (${n} change${n === 1 ? '' : 's'})` : 'Apply selected fixes';
  if (!fixState.checkedAt) {
    el.innerHTML = `<div class="empty"><h2>Not checked yet</h2><p>${online ? 'Press <b>Check console</b> to compare the console with the review.' : 'The WING isn’t reachable right now.'}</p></div>`;
    return;
  }
  const order = { fixable: 0, manual: 1, ok: 2 };
  const list = [...fixState.findings].sort((a, b) => order[a.status] - order[b.status] || (a.report ?? 99) - (b.report ?? 99));
  el.innerHTML = `<div class="fix-list">${list.map((f) => `
    <article class="fix sev-${f.severity} st-${f.status}">
      <header class="fix-head">
        ${f.status === 'fixable' ? `<input type="checkbox" class="fix-check" id="fix-${f.id}" data-fix="${f.id}" ${fixState.selected.has(f.id) ? 'checked' : ''} aria-label="Fix: ${esc(f.title)}">` : '<span class="fix-check-spacer"></span>'}
        <label for="fix-${f.id}" class="fix-title">${f.report ? `<span class="fix-n">#${f.report}</span>` : ''}${esc(f.title)}</label>
        <span class="pill sev">${SEVERITY[f.severity]}</span>
        <span class="pill status">${STATUS[f.status]}</span>
      </header>
      ${f.status === 'ok' ? '' : `<p class="fix-why">${esc(f.why)}</p><p class="fix-what"><b>${f.status === 'fixable' ? 'Fix' : 'What to do'}:</b> ${esc(f.fix)}</p>`}
      ${f.changes.length ? `<table class="changes"><tbody>${f.changes.map((c) => `<tr><td>${esc(c.label)}</td><td class="num from">${esc(c.fromText)}</td><td class="arrow">→</td><td class="num to">${esc(c.toText)}</td></tr>`).join('')}</tbody></table>` : ''}
      ${f.items.length ? `<ul class="fix-items">${f.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}
    </article>`).join('')}</div>`;
}

function confirmDialog({ title, lead, items, ok }) {
  const dlg = $('fixDialog');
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
    title: 'Change the console?',
    lead: `Patchbook will write these ${changes.length} setting${changes.length === 1 ? '' : 's'} to the WING and read each one back. If one doesn’t take, everything is put back.`,
    items: changes.map((c) => `${esc(c.label)}: <span class="num">${esc(c.fromText)}</span> → <b class="num">${esc(c.toText)}</b>`),
    ok: `Yes, change ${changes.length} setting${changes.length === 1 ? '' : 's'}`,
  });
  if (!ok) return;
  $('applyFixesBtn').disabled = true;
  $('applyFixesBtn').textContent = 'Applying…';
  try {
    const res = await api('POST', '/api/fixes/apply', { confirm: true, changes: changes.map(({ address, from, to }) => ({ address, from, to })) });
    toast(`Done: ${res.applied} setting${res.applied === 1 ? '' : 's'} changed and checked. Undo is available.`, true);
  } catch (err) { toast(err.message); }
  await checkFixes();
});

$('undoFixBtn').addEventListener('click', async () => {
  const lf = state.lastFix;
  if (!lf) return;
  const ok = await confirmDialog({
    title: 'Undo the last fix?',
    lead: `This puts back the ${lf.count} setting${lf.count === 1 ? '' : 's'} changed ${when(lf.at)}. Settings changed again on the desk since then are left alone.`,
    items: [],
    ok: 'Yes, put the old values back',
  });
  if (!ok) return;
  try {
    const res = await api('POST', '/api/fixes/undo', { confirm: true });
    toast(`Put back ${res.restored} setting${res.restored === 1 ? '' : 's'}.${res.skipped.length ? ` Left alone (changed since): ${res.skipped.join('; ')}.` : ''}`, !res.skipped.length);
  } catch (err) { toast(err.message); }
  await checkFixes();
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
          <div class="meta"><b>${esc(p.name)}</b><span>Saved ${when(p.at)} · ${p.patched} channels patched${p.offlineReady ? ' · <span class="ready" title="Open at home with: node server.js --offline">offline copy</span>' : ''}</span></div>
          <div class="actions">
            <button class="btn" type="button" data-open="${p.id}">${p.id === openSavedId ? 'Close' : 'Open'}</button>
            <a class="btn" href="/api/saved/${p.id}/export.csv" download>CSV</a>
            <button class="btn danger" type="button" data-delete="${p.id}" data-name="${esc(p.name)}">Delete</button>
          </div>
        </li>`).join('')}</ul>`
    : '<div class="empty"><p>No saved patches yet. Sync, then save the patch with a name you’ll recognise later.</p></div>';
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
        ? `<div class="diff-box"><h3>Different on the console now (compared with this saved patch)</h3><ul>${p.diff.map((c) => `<li>${esc(c.text)}</li>`).join('')}</ul></div>`
        : '<div class="diff-box same">The console matches this saved patch.</div>'
      : '';
    const rows = rowsFor(p.snapshot, p.notes).filter((r) => r.patched || r.name || r.note.mic || r.note.notes);
    $('savedDetail').innerHTML = `
      <div class="detail-head"><h2>${esc(p.name)}</h2><span class="hint">Console as of ${when(p.snapshot.at)}</span>
        <span class="spacer"></span><button class="btn" type="button" id="printSaved">Print</button></div>
      ${diff}
      ${sheetHtml(rows, { editable: false, title: `${p.name} — ${when(p.snapshot.at)}` })}`;
    $('savedDetail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) { toast(err.message); }
}

$('savedList').addEventListener('click', async (e) => {
  const open = e.target.closest('[data-open]');
  if (open) return openSaved(open.dataset.open);
  const del = e.target.closest('[data-delete]');
  if (del && confirm(`Delete the saved patch “${del.dataset.name}”? This can’t be undone.`)) {
    try { await api('DELETE', `/api/saved/${del.dataset.delete}`); toast('Deleted.', true); }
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
    toast(`Saved “${p.name}”.`, true);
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
    ? h.map((e) => `<div class="sync-entry"><h3>${when(e.at)}</h3><ul>${e.changes.map((c) => `<li>${esc(c.text)}</li>`).join('')}</ul></div>`).join('')
    : '<div class="empty"><p>No changes recorded yet. They appear after your second sync.</p></div>';
}

// ---- settings -------------------------------------------------------------
function renderSettings() {
  if (document.activeElement?.id !== 'wingIp') $('wingIp').value = state.settings.wingIp;
  $('sbPort').value = state.settings.stageboxPort;
  const c = state.status.console;
  $('consoleInfo').textContent = c ? `Connected to ${c.name} (${c.model}), firmware ${c.firmware}, serial ${c.serial}.` : '';
}

$('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('POST', '/api/settings', { wingIp: $('wingIp').value, stageboxPort: $('sbPort').value });
    toast(res.status.online ? `Connected to ${res.status.console.name}.` : 'Saved, but the WING is not answering at that address.', res.status.online);
  } catch (err) { toast(err.message); }
});

$('findBtn').addEventListener('click', async () => {
  const btn = $('findBtn');
  btn.disabled = true;
  btn.textContent = 'Searching…';
  try {
    const { found } = await api('POST', '/api/discover');
    $('found').innerHTML = found.length
      ? found.map((f) => `<li><button class="btn" type="button" data-ip="${esc(f.ip)}"><span>${esc(f.name)}</span><span class="num">${esc(f.ip)}</span></button></li>`).join('')
      : '<li class="hint">No WING answered. Type the IP from the console’s Setup → Remote screen.</li>';
  } catch (err) { toast(err.message); }
  btn.disabled = false;
  btn.textContent = 'Find on network';
});
$('found').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ip]');
  if (b) $('wingIp').value = b.dataset.ip;
});

// ---- live updates ---------------------------------------------------------
function renderAll() {
  renderStatus();
  const active = document.activeElement;
  if (!active?.matches('.cell-input')) renderPatch();
  invalidateMix();
  MIX_VIEWS[visibleView()]?.(); // hidden mix views are drawn when their tab is opened
  renderFixes();
  renderSaved();
  renderChanges();
  renderSettings();
}

function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('open', () => { if (serverDown) { serverDown = false; if (state) renderStatus(); } });
  es.addEventListener('state', (e) => { serverDown = false; state = JSON.parse(e.data); renderAll(); });
  es.addEventListener('status', (e) => { state.status = JSON.parse(e.data); renderStatus(); renderSettings(); renderFixes(); });
  es.addEventListener('note', (e) => {
    const { ch, note } = JSON.parse(e.data);
    state.notes[ch] = note;
    for (const i of document.querySelectorAll(`.cell-input[data-ch="${ch}"]`)) {
      if (i !== document.activeElement) i.value = note[i.dataset.key] ?? '';
    }
  });
  es.addEventListener('live-strip', (e) => {
    const { key, field, value } = JSON.parse(e.data);
    ((state.liveStrips ??= {})[key] ??= {})[field] = value;
    invalidateMix();
    const aux = /^aux\/(\d+)$/.exec(key);
    const row = aux && document.querySelector(`tr[data-row="aux${aux[1]}"]`);
    if (row && (field === 'mute' || field === 'fader')) {
      const base = state.snapshot.aux?.[aux[1] - 1] ?? {};
      const lv = state.liveStrips[key];
      row.querySelector('[data-f="live"]').innerHTML = `<span class="flash">${liveHtml({ mute: lv.mute ?? base.mute, fader: lv.fader ?? base.fader })}</span>`;
    }
    scheduleMixRedraw();
  });
  es.addEventListener('live', (e) => {
    const { ch, field, value } = JSON.parse(e.data);
    (state.live[ch] ??= {})[field] = value;
    invalidateMix();
    scheduleMixRedraw();
    const row = document.querySelector(`tr[data-row="${ch}"]`);
    if (!row) return;
    if (field === 'mute' || field === 'fader') {
      const cell = row.querySelector('[data-f="live"]');
      const lv = state.live[ch];
      const base = state.snapshot.channels[ch - 1];
      cell.innerHTML = `<span class="flash">${liveHtml({ mute: lv.mute ?? base.mute, fader: lv.fader ?? base.fader })}</span>`;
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
