// Changes: what changed on the console between syncs.
import { showMsg } from '#i18n/i18n.js';
import { t, $, esc, when } from '../page.js';
import { state } from '../store.js';

export function renderChanges() {
  const h = state.history;
  $('changeCount').hidden = !h.length;
  $('changeCount').textContent = h.length;
  $('changes').innerHTML = h.length
    ? h.map((e) => `<div class="sync-entry"><h3>${when(e.at)}</h3><ul>${e.changes.map((c) => `<li>${esc(showMsg(t, c))}</li>`).join('')}</ul></div>`).join('')
    : `<div class="empty"><p>${t('No changes recorded yet. They appear after your second sync.')}</p></div>`;
}
