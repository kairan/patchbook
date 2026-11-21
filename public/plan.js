// Re-patch planner: where each cable on the stage box goes in a new layout, and what then has to be
// changed on the desk. Planning only: Patchbook never changes the console's patch, a person does it
// on the desk following the list. Shared by the page (Re-patch tab), the server (checks a saved plan)
// and the tests.
import { inputsUsed, sourceKey, stripLabel } from './labels.js';

export const SLOTS = 32;

/**
 * A plan is 32 slots, one per stage box input in the new layout: { from, name, removed }.
 * `from` is the input whose cable goes here (its number today), or null for an empty input;
 * `name` is the name to give the input on the desk, or null to keep the name it has today;
 * `removed` means that cable is unplugged in the new layout (nothing plugged in here).
 */
export function identityPlan() {
  return Array.from({ length: SLOTS }, (_, i) => ({ from: i + 1, name: null }));
}

/** A plan from the page or from storage, checked. Returns null if it isn't a valid plan. */
export function normalizePlan(slots) {
  if (!Array.isArray(slots) || slots.length !== SLOTS) return null;
  const seen = new Set();
  const out = [];
  for (const s of slots) {
    const from = s?.from == null ? null : Number(s.from);
    if (from != null && (!Number.isInteger(from) || from < 1 || from > SLOTS || seen.has(from))) return null;
    if (from != null) seen.add(from);
    const name = s?.name == null ? null : String(s.name).slice(0, 16);
    out.push(from != null && s?.removed ? { from, name, removed: true } : { from, name });
  }
  // Every cable has to be somewhere: a plan can't lose an input.
  if (seen.size + out.filter((s) => s.from == null).length !== SLOTS) return null;
  return out;
}

/** Moves the cable in slot `a` to slot `b`: 'swap' trades the two; 'insert' pushes the ones between along. */
export function moveSlot(slots, a, b, mode = 'swap') {
  const next = slots.map((s) => ({ ...s }));
  if (a === b) return next;
  if (mode === 'insert') {
    const [moved] = next.splice(a, 1);
    next.splice(b, 0, moved);
    return next;
  }
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

/**
 * What each stage box input carries today: name, colour, 48V, gain, stereo side and the channels it feeds.
 * `free` means nothing seems plugged in (no name and no channel uses it).
 */
export function currentInputs(snap, mix) {
  const port = snap.stageboxPort ?? 'A';
  const out = {};
  for (const j of mix.stagebox.inputs) {
    const src = snap.sources?.[sourceKey(port, j.n)] ?? {};
    const first = j.feeds[0] && mix.inputs.find((s) => s.kind === j.feeds[0].kind && s.n === j.feeds[0].n);
    const side = j.stereo ? (j.n % 2 ? 'L' : 'R') : null;
    out[j.n] = {
      n: j.n, name: j.name, color: src.color ?? first?.color ?? null, phantom: !!j.phantom, gain: j.gain,
      stereo: j.stereo, side, partner: side ? (side === 'L' ? j.n + 1 : j.n - 1) : null,
      feeds: j.feeds, free: !j.name && !j.feeds.length,
    };
  }
  return out;
}

const pairLabel = (ins) => (ins.length === 2 ? `S32 ${ins[0]}/${ins[1]}` : `S32 ${ins[0]}`);

/**
 * Everything to do on the desk (and on the stage box) to go from today's layout to the plan.
 * Returns lists; each is empty when nothing of that kind needs doing.
 */
export function planSteps(slots, snap, mix) {
  const port = snap.stageboxPort ?? 'A';
  const now = currentInputs(snap, mix);
  const newPos = {}; // old input → new input
  slots.forEach((s, i) => { if (s.from != null) newPos[s.from] = i + 1; });
  const removed = new Set(slots.filter((s) => s.removed).map((s) => s.from));
  const wanted = (i) => { const s = slots[i - 1]; return s.from != null && !s.removed ? now[s.from] : null; };
  const nameAt = (i) => { const s = slots[i - 1]; return s.name ?? (s.from != null && !s.removed ? now[s.from].name : ''); };

  // 1. Cables that move on the stage box, and cables that come out.
  const cables = [];
  const unplugged = [];
  for (const [from, to] of Object.entries(newPos)) {
    const it = now[from];
    // An input with no name is told by the channel it feeds ("Ch 16 TALK JONAS").
    const fed = it.feeds.map((f) => `${f.label} ${f.name ?? ''}`.trim()).join(', ');
    if (removed.has(Number(from))) { if (!it.free) unplugged.push({ name: it.name || fed, from: Number(from) }); continue; }
    if (Number(from) !== to && !it.free) cables.push({ name: nameAt(to) || it.name || fed, from: Number(from), to });
  }
  cables.sort((a, b) => a.to - b.to);
  unplugged.sort((a, b) => a.from - b.from);

  // A stereo pair stays a pair only if its left input lands on an odd number with the right one just after it.
  const stereoProblems = [];
  const pairOk = {};
  for (const it of Object.values(now)) {
    if (it.side !== 'L' || removed.has(it.n) || removed.has(it.partner)) continue;
    const l = newPos[it.n];
    const r = newPos[it.partner];
    const ok = l % 2 === 1 && r === l + 1;
    pairOk[it.n] = ok;
    if (!ok) stereoProblems.push({ name: it.name || now[it.partner]?.name || '', l, r, was: [it.n, it.partner] });
  }

  // 2. Channels (and aux inputs) to point at their new input: main source and ALT source.
  // A channel whose input is unplugged has nothing to follow: it's listed apart (orphans).
  const channels = [];
  const orphans = [];
  for (const s of mix.inputs) {
    for (const which of ['src', 'alt']) {
      const src = s[which];
      if (!src || src.grp !== port || !src.in) continue;
      const used = inputsUsed(src, snap.sources);
      if (used.some((n) => removed.has(n))) { orphans.push({ label: stripLabel(s.kind, s.n), name: s.display || s.name || '', alt: which === 'alt', from: pairLabel(used) }); continue; }
      const moved = used.map((n) => newPos[n]);
      if (moved.every((n, i) => n === used[i])) continue;
      channels.push({ label: stripLabel(s.kind, s.n), name: s.display || s.name || '', alt: which === 'alt', from: pairLabel(used), to: pairLabel(moved), ch: moved[0], broken: used.length === 2 && !(moved[0] % 2 === 1 && moved[1] === moved[0] + 1) });
    }
  }
  channels.sort((a, b) => a.ch - b.ch || Number(a.alt) - Number(b.alt));

  // 3-6. Settings that belong to the input number, not to the cable: 48V, gain, name, stereo mode.
  const phantomOn = [];
  const phantomOff = [];
  const gains = [];
  const names = [];
  const modes = [];
  for (let i = 1; i <= SLOTS; i++) {
    const it = wanted(i);
    const here = now[i];
    const need = !!it?.phantom;
    if (need && !here.phantom) phantomOn.push({ n: i, name: nameAt(i) });
    if (!need && here.phantom) phantomOff.push({ n: i, name: nameAt(i) });
    if (it && !it.free && it.n !== i && it.gain != null && here.gain != null && Math.abs(it.gain - here.gain) >= 0.05) {
      gains.push({ n: i, name: nameAt(i), gain: it.gain, now: here.gain });
    }
    if ((nameAt(i) ?? '') !== (here.name ?? '')) names.push({ n: i, from: here.name ?? '', to: nameAt(i) ?? '' });
    // The desk's stereo setting: on for both inputs of a pair that stays together, off elsewhere.
    const st = !!it?.side && pairOk[it.side === 'L' ? it.n : it.partner];
    if (st !== !!here.stereo) modes.push({ n: i, stereo: st });
  }

  return { cables, unplugged, channels, orphans, phantomOn, phantomOff, gains, names, modes, stereoProblems };
}

/** True when the plan is the same as today's layout (nothing to do). */
export function planIsEmpty(steps) {
  return Object.values(steps).every((list) => !list.length);
}
