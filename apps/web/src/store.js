// The page's copy of the server's state (it arrives over /api/events; see app.js), and which tab is open.
import { mixModel, withLive } from '#model/mix.js';

export let state = null;
export function setState(next) {
  state = next;
  mixCache = null;
}

// The mix is worked out once per change (new state or a live fader/mute move), not once per view.
let mixCache = null;
export const invalidateMix = () => { mixCache = null; };
export function currentMix() {
  if (!state.snapshot) return null;
  return (mixCache ??= mixModel(withLive(state.snapshot, state.live, state.liveStrips)));
}
export const visibleView = () => document.querySelector('.tabs button[aria-selected="true"]')?.dataset.view;

export function showView(view) {
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.view === view));
  for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== `view-${view}`;
  try { localStorage.setItem('patchbook.view', view); } catch {}
}
