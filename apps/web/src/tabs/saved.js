// Saved: patches saved by name, opened to print or to compare with the console now.
import { showMsg } from '#i18n/i18n.js';
import { t, $, esc, when, toast, api, lang } from '../page.js';
import { state, showView } from '../store.js';
import { rowsFor, sheetHtml } from './patch.js';

let openSavedId = null;

export function renderSaved() {
  const list = state.saved;
  $('savedCount').hidden = !list.length;
  $('savedCount').textContent = list.length;
  $('savedList').innerHTML = list.length
    ? `<ul class="saved-list">${list.map((p) => `
        <li class="saved-item ${p.id === openSavedId ? 'open' : ''}">
          <div class="meta"><b>${esc(p.name)}</b><span>${t('Saved {when} · {n} channels patched', { when: when(p.at), n: p.patched })}${p.offlineReady ? ` · <span class="ready" title="${t('Open at home with: npm start -- --offline')}">${t('offline copy')}</span>` : ''}</span></div>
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
