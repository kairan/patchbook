// Fixes: the mix review, and the settings it can change on the console. With Recording, the only
// part of the page that writes to the console, and only after the user confirms (see
// docs/internals/02_console-writes.md).
import { t, tn, $, esc, when, toast, api, confirmDialog } from '../page.js';
import { state } from '../store.js';

export const fixState = { checkedAt: null, findings: [], selected: new Set(), busy: false };
const SEVERITY = { hi: 'Important', mid: 'Improve', low: 'Tidy up', info: 'Note' };
const FIX_BANNER = () => t($('fixBanner').dataset.i18nSrc ?? $('fixBanner').innerHTML);
const STATUS = { fixable: 'Can fix', manual: 'Do on the desk', ok: 'OK now' };

export async function checkFixes() {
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

export function renderFixes() {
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
    warn: t('This changes the live sound right away.'),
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
    warn: t('This changes the live sound right away.'),
  });
  if (!ok) return;
  try {
    const res = await api('POST', '/api/fixes/undo', { confirm: true });
    toast(`${tn(res.restored, 'Put back 1 setting.', 'Put back {n} settings.')}${res.skipped.length ? ` ${t('Left alone (changed since): {list}.', { list: res.skipped.join('; ') })}` : ''}`, !res.skipped.length);
  } catch (err) { toast(err.message); }
  await checkFixes();
});

/** Opening the tab checks the console the first time. */
export function showFixes() {
  if (state?.status?.online && !fixState.checkedAt) checkFixes();
}
