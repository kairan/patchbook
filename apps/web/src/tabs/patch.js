// Channels: the patch sheet (squares or a table), notes per channel, live mute and fader.
import { WING_COLORS, faderText } from '#model/labels.js';
import { mixModel, withLive } from '#model/mix.js';
import { t, $, esc, when, toast, api } from '../page.js';
import { state } from '../store.js';

export function rowsFor(snap, notes, live = {}, liveStrips = {}) {
  return mixModel(withLive(snap, live, liveStrips)).inputs.map((r) => {
    const key = r.kind === 'aux' ? `aux${r.n}` : String(r.n);
    return { ...r, key, chLabel: r.kind === 'aux' ? `A${r.n}` : String(r.n), label: r.display, note: notes[key] ?? {} };
  });
}

export function sheetHtml(rows, { editable, title }) {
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

export function renderPatch() {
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
export let patchView = 'grid';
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

export const liveHtml = (r) => r.mute ? '<span class="pill mute">MUTE</span>' : faderText(r.fader);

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

/** A note saved on another device. */
export function onNote(ch, note) {
  state.notes[ch] = note;
  for (const i of document.querySelectorAll(`.cell-input[data-ch="${ch}"]`)) {
    if (i !== document.activeElement) i.value = note[i.dataset.key] ?? '';
  }
  if (patchView === 'grid' && !$('noteDialog').open) renderPatch(); // notes show on the squares
}
