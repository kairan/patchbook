// The full Patchbook page (index.html): the header, the tabs and the live updates from the server.
// Each tab is its own file in tabs/; page.js and store.js are what they share.
import { t, $, esc, when, toast, api, lang } from './page.js';
import { state, setState, invalidateMix, visibleView, showView } from './store.js';
import { renderPatch, liveHtml, onNote } from './tabs/patch.js';
import { renderStagebox } from './tabs/stagebox.js';
import { renderPlan, onPlan } from './tabs/plan.js';
import { renderBuses, renderMains, renderMatrix, renderDca, renderFx } from './tabs/mix.js';
import { renderFixes, showFixes } from './tabs/fixes.js';
import { renderRecording, readRecorders } from './tabs/recording.js';
import { initSplit } from './tabs/split.js';
import { renderSaved } from './tabs/saved.js';
import { renderChanges } from './tabs/changes.js';
import { renderSettings } from './tabs/settings.js';

let serverDown = false; // the page lost its connection to the Patchbook server itself
$('exportCsv').href = `/api/export.csv?lang=${lang}`;

// The mix tabs are drawn only while on screen (live fader moves would redraw them all the time).
const MIX_VIEWS = { stagebox: renderStagebox, plan: renderPlan, buses: renderBuses, mains: renderMains, matrix: renderMatrix, dca: renderDca, fx: renderFx };
const split = initSplit($('view-split'), { isVisible: () => visibleView() === 'split' });
const ON_SHOW = { fixes: showFixes, record: () => readRecorders(true), split: () => split.load() };

// ---- tabs -----------------------------------------------------------------
for (const b of document.querySelectorAll('.tabs button')) {
  b.addEventListener('click', () => {
    showView(b.dataset.view);
    if (state) MIX_VIEWS[b.dataset.view]?.(); // pick up live changes made while the tab was hidden
    ON_SHOW[b.dataset.view]?.();
  });
}
try { showView(localStorage.getItem('patchbook.view') || 'patch'); } catch { showView('patch'); }

// ---- header ---------------------------------------------------------------
function renderStatus() {
  const { status, settings, demo, snapshot } = state;
  const el = $('status');
  el.className = `status ${status.online && !serverDown ? 'online' : settings.wingIp || serverDown ? 'offline' : ''}`;
  const label = serverDown
    ? t('Patchbook stopped on the booth computer: start it again (npm start)')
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

// Live fader/mute changes re-draw whichever mix view is on screen, at most a few times a second.
let mixRedraw = null;
function scheduleMixRedraw() {
  if (mixRedraw) return;
  mixRedraw = setTimeout(() => {
    mixRedraw = null;
    MIX_VIEWS[visibleView()]?.();
  }, 300);
}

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
  es.addEventListener('state', (e) => { serverDown = false; setState(JSON.parse(e.data)); renderAll(); });
  es.addEventListener('plan', (e) => onPlan(JSON.parse(e.data), visibleView() === 'plan'));
  es.addEventListener('split', (e) => split.onSplit(JSON.parse(e.data)));
  es.addEventListener('join', (e) => split.onJoin(JSON.parse(e.data)));
  es.addEventListener('status', (e) => { state.status = JSON.parse(e.data); renderStatus(); renderSettings(); renderFixes(); renderRecording(); });
  es.addEventListener('note', (e) => { const { ch, note } = JSON.parse(e.data); onNote(ch, note); });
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
