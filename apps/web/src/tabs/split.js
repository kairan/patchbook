// Split tracks and Join tracks: the page side, shared by Patchbook's "Split tracks" tab (app.js)
// and the Split tracks app (split-main.js, apps/desktop). The server side is packages/split/src/service.js.
import { t, tn, $, esc, when, toast, api, confirmDialog, LOCALE } from '../page.js';

/** The fixed part of the section: where to read from, where to save, and the boxes the lists go in. */
function skeleton(t) {
  return `<p class="hint">${t('Put the WING-LIVE SD card in this computer’s card reader or plug in the USB stick from the WING’s USB recorder, or add a folder where you already copied their files. Patchbook splits each recording into one WAV file per track, named after what fed each track. From a card or a stick it first copies the recording to the folder below. It only reads the card, the stick and the source folders: it never deletes or formats anything (clear them on the WING).')}</p>
    <div id="splitWing"></div>
    <div class="card split-settings">
      <label class="split-dest" for="splitSrc"><span>${t('Read from')}</span></label>
      <p class="hint">${t('A WING-LIVE card in the card reader, or a USB stick with recordings from the WING, shows up by itself. To use files already on this computer, add the folder they’re in (the copied X_LIVE folder, the recording folders, or the files from the stick).')}</p>
      <div class="row"><input id="splitSrc" autocomplete="off" spellcheck="false" placeholder="${navigator.userAgent.includes('Windows') ? 'D:\\…\\X_LIVE' : '/Users/…/X_LIVE'}"><button class="btn" type="button" id="splitSrcPick" hidden>${t('Choose…')}</button><button class="btn" type="button" id="splitSrcAdd">${t('Add folder')}</button></div>
    </div>
    <div class="card split-settings">
      <label class="split-dest" for="splitDest"><span>${t('Save in this folder (on this computer)')}</span></label>
      <div class="row"><input id="splitDest" autocomplete="off" spellcheck="false"><button class="btn" type="button" id="splitDestPick" hidden>${t('Choose…')}</button><button class="btn" type="button" id="splitDestSave">${t('Use this folder')}</button></div>
      <span class="hint inline" id="splitFree"></span>
      <label class="check"><input type="checkbox" id="splitVerify"> <span>${t('From a card or a stick: also check the copy byte by byte (reads it twice, so it takes longer)')}</span></label>
    </div>
    <div id="splitJob"></div>
    <div id="splitCards"></div>
    <h2 class="section-title">${t('Join tracks')}</h2>
    <p class="hint">${t('Put tracks from a split recording together in one stereo file, like MAIN L and MAIN R, plus SUB or anything else you want in. The file is saved in the recording’s folder; the tracks themselves stay as they are.')}</p>
    <div id="joinJob"></div>
    <div id="joinBox"></div>`;
}

/**
 * Draws Split tracks and Join tracks into `root` and keeps them up to date.
 * isVisible: () => is the section on screen.
 * Returns { load, onSplit, onJoin, onWing }: read everything again, and the server's events.
 */
export function initSplit(root, { isVisible }) {
  root.innerHTML = skeleton(t);

  // ---- split tracks -----------------------------------------------------------
  // A WING-LIVE card in this computer's reader: copy a recording off it and split it into one WAV per
  // track. The server does the work (packages/split/src/split.js); this shows the card, the names and the progress.
  const splitState = { data: null, error: null, open: null, names: {}, loading: false, finishedSeen: null };
  const GB = (b) => (b / 1e9).toLocaleString(LOCALE, { maximumFractionDigits: b >= 10e9 ? 0 : 1 });
  const sizeText = (b) => (b < 1e9 ? `${Math.max(1, Math.round(b / 1e6))} MB` : `${GB(b)} GB`);
  const hms = (sec) => (sec == null ? '—' : `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`);
  const aboutMin = (sec) => (sec == null ? '' : sec < 90 ? t('about 1 min') : sec < 3600 ? t('about {n} min', { n: Math.round(sec / 60) }) : t('about {h} h {m} min', { h: Math.floor(sec / 3600), m: Math.round((sec % 3600) / 60) }));
  // The console's clock, shown as it is ("2026-11-22T10:29:52" → "dom., 22 de nov. 10:29").
  const consoleTime = (s) => (s ? new Date(s).toLocaleString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
  const sessionKey = (card, id) => `${card}|${id}`;
  const PHASE = { copy: 'Copying to the computer', verify: 'Checking the copy', split: 'Splitting into tracks' };

  async function loadSplit() {
    if (splitState.loading) return;
    splitState.loading = true;
    try { splitState.data = await api('GET', '/api/split'); splitState.error = null; } catch (err) { splitState.error = err.message; }
    splitState.loading = false;
    if (splitState.data?.standalone && !wingState.shown) showWing();
    splitState.finishedSeen = splitState.data?.job.finished.length ?? null;
    renderSplit();
  }
  // While the tab is open, look for a card every 4 s (it can go in or out at any time).
  setInterval(() => { if (!document.hidden && isVisible()) { loadSplit(); if (!joinState.data) loadJoin(); } }, 4000);

  async function readNames(key) {
    const [card, id] = [key.slice(0, key.lastIndexOf('|')), key.slice(key.lastIndexOf('|') + 1)];
    let n;
    try { n = await api('GET', `/api/split/tracks?card=${encodeURIComponent(card)}&id=${encodeURIComponent(id)}`); }
    catch (err) { n = { error: err.message }; }
    if (splitState.names[key]?.edited) return; // typed in while it was read: keep theirs
    splitState.names[key] = n;
    renderSplit();
  }

  function splitEstimate(x) { return $('splitVerify').checked ? x.estimateVerifyS : x.estimateS; }

  function renderSplit() {
    const d = splitState.data;
    const job = d?.job;
    const running = job ? [job.current, ...job.queued].filter(Boolean).length : 0;
    if ($('splitCount')) { $('splitCount').hidden = !running; $('splitCount').textContent = running; }
    if (!d) { $('splitCards').innerHTML = splitState.error ? `<div class="empty"><h2>${t('Couldn’t look for the card or stick')}</h2><p>${esc(splitState.error)}</p></div>` : ''; return; }
    if (document.activeElement !== $('splitDest')) $('splitDest').value = d.dest;
    $('splitDestPick').hidden = !d.canChoose;
    $('splitSrcPick').hidden = !d.canChoose;
    $('splitFree').textContent = d.free != null ? t('{n} GB free on this disk.', { n: GB(d.free) }) : '';
    renderSplitJob();
    if (!d.sources.length) {
      $('splitCards').innerHTML = `<div class="empty"><h2>${t('No WING-LIVE card or USB stick in this computer')}</h2><p>${t('Put the SD card in the card reader or plug in the USB stick (they show up here by themselves), or add a folder with the files copied from them.')}</p></div>`;
      return;
    }
    // Don't redraw an open names list while someone is typing in it.
    if ($('splitCards').contains(document.activeElement) && document.activeElement.matches('input')) return;
    $('splitCards').innerHTML = d.sources.map((c) => {
      const disk = c.kind !== 'folder'; // a card or a USB stick: read only, copied first, can be ejected
      const button = disk
        ? (d.canEject ? `<button class="btn" type="button" data-eject="${esc(c.path)}" data-kind="${c.kind}" ${c.busy ? 'disabled' : ''}>${t('Eject')}</button>` : '')
        : `<button class="btn" type="button" data-unsource="${esc(c.path)}" ${c.busy ? 'disabled' : ''}>${t('Remove from the list')}</button>`;
      const empty = c.missing ? t('This folder isn’t there any more (moved, renamed, or on a disk that’s not connected).')
        : t({ card: 'No recordings on this card.', stick: 'No recordings on this USB stick.', folder: 'No recordings in this folder.' }[c.kind]);
      const title = { card: 'Card “{name}”', stick: 'USB stick “{name}”', folder: 'Folder “{name}”' }[c.kind];
      return `<article class="card split-card">
        <header class="card-head"><h3>${t(title, { name: esc(c.name) })}</h3><span class="card-n">${esc(c.path)}</span>${button}</header>
        ${!disk ? `<p class="hint">${t('Files already on this computer: they are split where they are, without copying.')}</p>` : ''}
        ${c.sessions.length ? c.sessions.map((x) => sessionHtml(c, x)).join('') : `<p class="hint">${empty}</p>`}
      </article>`;
    }).join('');
  }

  function sessionHtml(c, x) {
    const key = sessionKey(c.path, x.id);
    if (x.error) return `<div class="split-session"><div class="split-line"><b class="num">${esc(x.id)}</b> <span class="chip warn">${esc(x.error)}</span></div></div>`;
    const open = splitState.open === key;
    const facts = [...(x.file ? [x.file] : []), hms(x.seconds), t('{n} tracks, {rate} kHz', { n: x.channels, rate: x.rate / 1000 }), sizeText(x.bytes), ...(x.markers ? [tn(x.markers, '1 marker', '{n} markers')] : [])];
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
      none: splitState.data?.standalone ? t('No names for this recording: connect the WING above to use its names, or type them here (or leave them blank: files are then just numbered).')
        : t('The desk isn’t reachable and Patchbook has no names for this recording: type them, or leave them blank (files are then just numbered).'),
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
        <li>${t(r.copied ? 'The original files are in the “original” folder, and info.txt lists the peak of each track.' : 'info.txt lists the peak of each track.')}</li>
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
    if (cur?.key === b.dataset.cancel && !await confirmDialog({ title: t('Cancel this split?'), lead: t('What was copied or split so far is deleted.'), items: [], ok: t('Yes, cancel'), warn: t('The card or stick is not touched.') })) return;
    try { splitState.data.job = (await api('POST', '/api/split/cancel', { key: b.dataset.cancel })).job; renderSplit(); } catch (err) { toast(err.message); }
  });

  $('splitCards').addEventListener('click', async (e) => {
    const ej = e.target.closest('button[data-eject]');
    if (ej) {
      ej.disabled = true;
      try { await api('POST', '/api/split/eject', { card: ej.dataset.eject }); toast(t(ej.dataset.kind === 'stick' ? 'USB stick ejected. You can take it out.' : 'Card ejected. You can take it out.'), true); } catch (err) { toast(err.message); }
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
      if (splitState.open === key && !splitState.names[key]) await readNames(key);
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
  // The server does the work (packages/split/src/join.js); this picks the folder, the tracks, their side and level.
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

  // What the server will do (same rule as joinPlan in packages/split/src/join.js): exact copy, or a mix in 32-bit float.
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

  // ---- the WING (Split tracks app only) ---------------------------------------
  // Optional: with a WING on the network, the track names come from it (read-only). Patchbook itself
  // has its own connection to the console, so its Split tracks tab doesn't show this.
  const wingState = { shown: false, data: null };
  function showWing() {
    wingState.shown = true;
    $('splitWing').innerHTML = `<div class="card split-settings">
      <label class="split-dest" for="splitWingIp"><span>${t('The WING (optional): track names')}</span></label>
      <p class="hint" id="splitWingStatus"></p>
      <div class="row"><input id="splitWingIp" autocomplete="off" spellcheck="false" inputmode="decimal" placeholder="192.168.1.50"><button class="btn" type="button" id="splitWingUse">${t('Use this IP')}</button><button class="btn" type="button" id="splitWingFind">${t('Find on network')}</button></div>
    </div>`;
    const use = async () => {
      const b = $('splitWingUse');
      b.disabled = true;
      try {
        const w = await api('POST', '/api/split/wing', { ip: $('splitWingIp').value });
        renderWing(w);
        if (w.ip) toast(w.online ? t('Connected to {name}.', { name: w.name }) : t('Saved, but the WING is not answering at that address.'), w.online);
      } catch (err) { toast(err.message); }
      b.disabled = false;
    };
    $('splitWingUse').addEventListener('click', use);
    $('splitWingIp').addEventListener('keydown', (e) => { if (e.key === 'Enter') use(); });
    $('splitWingFind').addEventListener('click', async () => {
      const b = $('splitWingFind');
      b.disabled = true;
      b.textContent = t('Searching…');
      try {
        const w = await api('POST', '/api/split/wing/find');
        renderWing(w);
        if (!w.found.length) toast(t('No WING answered. Check the network cable or Wi-Fi, and that the console is on. You can also type the IP from the console’s Setup → Remote screen.'));
        else if (w.found.length > 1) toast(t('More than one WING answered: {list}. Type the IP of the one to use.', { list: w.found.map((f) => `${f.name} (${f.ip})`).join(', ') }));
        else toast(w.online ? t('Connected to {name}.', { name: w.name }) : t('Saved, but the WING is not answering at that address.'), w.online);
      } catch (err) { toast(err.message); }
      b.disabled = false;
      b.textContent = t('Find on network');
    });
    api('GET', '/api/split/wing').then(renderWing, () => {});
  }

  function renderWing(w) {
    const before = wingState.data;
    wingState.data = w;
    // The WING just answered (or it's another one): the open recording's names may come from it now.
    const n = splitState.open && splitState.names[splitState.open];
    if (w.online && (!before?.online || before.ip !== w.ip || before.name !== w.name) && n && !n.edited && n.from !== 'recording') readNames(splitState.open);
    if (!wingState.shown) return;
    if (document.activeElement !== $('splitWingIp')) $('splitWingIp').value = w.ip;
    $('splitWingStatus').textContent = w.online
      ? t('Connected to {name} ({ip}). The track names come from the console, and are noted when a card or the USB stick starts recording while this app is open. Patchbook only reads from the console.', { name: w.name, ip: w.ip })
      : w.ip ? t('No WING answers at {ip}. Check that this computer is on the console’s network. Until then, type the track names.', { ip: w.ip })
        : t('With this computer on the WING’s network, the track names come from the console. Patchbook only reads from it: it never changes anything on the desk.');
  }

  return {
    load() { loadSplit(); loadJoin(); },
    onWing(w) { renderWing(w); },
    onSplit(job) {
      if (!splitState.data) return loadSplit();
      splitState.data.job = job;
      // A split ended: read the card again so its recordings show "Already split".
      if (job.finished.length !== splitState.finishedSeen) { loadSplit(); loadJoin(); } else renderSplit();
    },
    onJoin(job) {
      if (!joinState.data) return loadJoin();
      joinState.data.job = job;
      // A join ended: read the folders again (the new file is there now).
      if (job.finished.length !== joinState.finishedSeen) loadJoin(); else renderJoin();
    },
  };
}
