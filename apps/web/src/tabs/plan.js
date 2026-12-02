// Re-patch: plan a new layout of the S32 inputs and list what to do. Plans only: nothing here is
// sent to the console (the plan is kept on the server, shared by every device).
import { identityPlan, normalizePlan, moveSlot, currentInputs, planSteps } from '#model/plan.js';
import { t, $, esc, toast, api, confirmDialog } from '../page.js';
import { state, currentMix } from '../store.js';
import { colorOf, needsSync } from './mix-parts.js';

const planState = { slots: null, selected: null, mode: 'swap', undo: [], pending: false, drag: null };

// Dark text on light colours (yellow, olive), light text on dark ones, as on the desk.
function textOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#111' : '#fff';
}

export function renderPlan() {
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

/** A plan saved on another device: show it, unless this page has edits it hasn't saved yet. */
export function onPlan(plan, visible) {
  state.plan = plan;
  if (!planState.pending) { planState.slots = null; planState.undo = []; if (visible) renderPlan(); }
}
