// Recording: the WING-LIVE SD card recorder and the USB stick recorder. Presses Record / Pause /
// Stop / Marker on the console, only after the user confirms (see docs/internals/02_console-writes.md).
import { stateText, fmtDuration } from '#model/labels.js';
import { t, $, esc, toast, api, confirmDialog, LOCALE } from '../page.js';
import { state, visibleView } from '../store.js';

const recState = { model: null, error: null, busy: false, readAt: null, again: null };
const REC_BANNER = () => t($('recBanner').dataset.i18nSrc ?? $('recBanner').innerHTML);
const REC_TARGET = { sd1: 'SD card 1', sd2: 'SD card 2', stick: 'the USB stick' };
const recStateText = (st) => (st == null ? t('No answer') : t(stateText(st)).replace(/^./, (c) => c.toUpperCase()));
const clock = (ms) => {
  if (ms == null) return '—';
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
};

export async function readRecorders(full = false) {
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

export function renderRecording() {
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
