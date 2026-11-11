import { sourceLabel, sourceKey, WING_COLORS, faderText, GROUP_LABELS } from './labels.js';

let state = null;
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
for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => showView(b.dataset.view));
try { showView(localStorage.getItem('patchbook.view') || 'patch'); } catch { showView('patch'); }

// ---- header ---------------------------------------------------------------
function renderStatus() {
  const { status, settings, demo, snapshot } = state;
  const el = $('status');
  el.className = `status ${status.online ? 'online' : settings.wingIp ? 'offline' : ''}`;
  const label = status.online
    ? `${esc(status.console?.name || 'WING')} · ${esc(settings.wingIp)}${demo ? ' · demo' : ''}`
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
function rowsFor(snap, notes, live = {}) {
  return snap.channels.map((c) => {
    const lv = live[c.ch] ?? {};
    const src = snap.sources[sourceKey(c.src.grp, c.src.in)];
    return {
      ...c,
      name: lv.name ?? c.name,
      color: lv.color ?? c.color,
      mute: lv.mute ?? c.mute,
      fader: lv.fader ?? c.fader,
      srcLabel: sourceLabel(c.src.grp, c.src.in, snap.stageboxPort),
      srcName: src?.name ?? '',
      phantom: src?.phantom,
      gain: src?.gain,
      patched: c.src.grp !== 'OFF',
      note: notes[c.ch] ?? {},
    };
  });
}

function sheetHtml(rows, { editable, title }) {
  const field = (r, key, label, ph) => editable
    ? `<td class="edit ${key === 'notes' ? 'notes-col' : ''}" data-label="${label}"><input class="cell-input" data-ch="${r.ch}" data-key="${key}" value="${esc(r.note[key])}" placeholder="${ph}" aria-label="Ch ${r.ch} ${label}"></td>`
    : `<td class="edit" data-label="${label}">${esc(r.note[key])}</td>`;
  return `
    <div class="print-title">${esc(title)}</div>
    <table class="sheet">
      <thead><tr><th>Ch</th><th>Name</th><th>Input</th><th>48V</th><th>Gain</th>${editable ? '<th class="live-col">Live</th>' : ''}<th>Mic / DI</th><th>Stand / where</th><th>Notes</th></tr></thead>
      <tbody>${rows.map((r) => `
        <tr class="${r.patched ? '' : 'off'}" ${editable ? `data-row="${r.ch}"` : ''}>
          <td class="chnum num">${r.ch}</td>
          <td><div class="scribble"><span class="swatch" style="background:${WING_COLORS[r.color]?.hex ?? ''}" title="${esc(WING_COLORS[r.color]?.name ?? '')}"></span><span>${esc(r.name) || '<span class="hint">—</span>'}</span></div></td>
          <td class="src">${esc(r.srcLabel)}${r.srcName && r.srcName !== r.name ? `<small>${esc(r.srcName)}</small>` : ''}</td>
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
  const rows = rowsFor(state.snapshot, state.notes, state.live).filter((r) => {
    if (!showEmpty && !r.patched && !r.name && !r.note.mic && !r.note.notes) return false;
    if (!q) return true;
    return [r.ch, r.name, r.srcLabel, r.srcName, r.note.mic, r.note.stand, r.note.notes].join(' ').toLowerCase().includes(q);
  });
  body.innerHTML = sheetHtml(rows, { editable: true, title: `Patch sheet — ${state.status.console?.name || 'WING'} — ${when(state.snapshot.at)}` });
}

const liveHtml = (r) => r.mute ? '<span class="pill mute">MUTE</span>' : faderText(r.fader);

$('search').addEventListener('input', renderPatch);
$('showEmpty').addEventListener('change', renderPatch);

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

// ---- stage box ------------------------------------------------------------
function renderStagebox() {
  const el = $('stagebox');
  const snap = state.snapshot;
  const port = state.settings.stageboxPort;
  $('sbHint').textContent = `S32 inputs as the WING sees them on ${GROUP_LABELS[port]}. Tiles show which channel each jack feeds.`;
  if (!snap) { el.innerHTML = ''; el.hidden = true; return; }
  el.hidden = false;
  const feeds = {};
  for (const c of snap.channels) {
    for (const s of [c.src, c.alt]) {
      if (s.grp === snap.stageboxPort) (feeds[s.in] ??= []).push(c);
    }
  }
  let html = '';
  for (let n = 1; n <= 32; n++) {
    const s = snap.sources[`${snap.stageboxPort}/${n}`] ?? {};
    const chs = feeds[n] ?? [];
    const color = WING_COLORS[chs[0]?.color]?.hex;
    html += `<div class="jack ${chs.length ? '' : 'unused'}">
      <span class="n">${n}</span>
      ${s.phantom ? '<span class="pill p48 phantom">48V</span>' : ''}
      <span class="nm">${esc(s.name) || '<span class="hint">—</span>'}</span>
      <span class="to">${chs.length ? chs.map((c) => `→ <b>Ch ${c.ch}</b> ${esc(c.name)}`).join('<br>') : 'Not used'}</span>
      ${color ? `<span class="bar" style="background:${color}"></span>` : ''}
    </div>`;
  }
  el.innerHTML = html;
}

// ---- saved patches --------------------------------------------------------
let openSavedId = null;

function renderSaved() {
  const list = state.saved;
  $('savedCount').hidden = !list.length;
  $('savedCount').textContent = list.length;
  $('savedList').innerHTML = list.length
    ? `<ul class="saved-list">${list.map((p) => `
        <li class="saved-item ${p.id === openSavedId ? 'open' : ''}">
          <div class="meta"><b>${esc(p.name)}</b><span>Saved ${when(p.at)} · ${p.patched} channels patched</span></div>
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
  renderStagebox();
  renderSaved();
  renderChanges();
  renderSettings();
}

function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('state', (e) => { state = JSON.parse(e.data); renderAll(); });
  es.addEventListener('status', (e) => { state.status = JSON.parse(e.data); renderStatus(); renderSettings(); });
  es.addEventListener('note', (e) => {
    const { ch, note } = JSON.parse(e.data);
    state.notes[ch] = note;
    for (const i of document.querySelectorAll(`.cell-input[data-ch="${ch}"]`)) {
      if (i !== document.activeElement) i.value = note[i.dataset.key] ?? '';
    }
  });
  es.addEventListener('live', (e) => {
    const { ch, field, value } = JSON.parse(e.data);
    (state.live[ch] ??= {})[field] = value;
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
  es.onerror = () => {
    if (state) { state.status = { ...state.status, online: false }; renderStatus(); }
  };
}
connect();
