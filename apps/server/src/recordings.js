// Track names for Split tracks, noted while the WING records (see docs/internals/06_split-tracks.md).
// Read-only, like every poll.
import { readRecorder, recorderModel } from './recorder.js';
import { namesFromSources, matchCapture } from '#split/jobs.js';

/** Fills ctx.rememberRouting, noteRecorder and splitNames, and starts watching the card recorder. */
export function startRecordingWatch(ctx) {
  const { store, wing, status, recorderRouting } = ctx;
  // The tracks of a WING-LIVE recording are named after what fed them when it was recorded. Patchbook
  // reads the card recorder's state every 15 s (and on each Recording tab read): when a card starts
  // recording, it notes each track's source name; when it stops, the time. Read-only, like every poll.
  // The card's track routing as last read from the console (kept on disk), so a split can name the
  // tracks the way the WING maps them even when the console is off.
  function rememberRouting(v, at) {
    const routing = Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith('/io/out/CRD/')));
    if (!Object.keys(routing).length) return;
    const before = store.data.cardRouting;
    const same = before && JSON.stringify(before.v) === JSON.stringify(routing);
    store.data.cardRouting = { at, v: routing, names: same ? before.names : null };
    if (!same || !before.names) {
      const m = recorderModel({ ...routing, at }, routing, store.data.snapshot);
      store.data.cardRouting.names = namesFromSources(m.cards[0].sources);
    }
    store.save();
  }

  const recSeen = { 1: undefined, 2: undefined };
  let recWatching = false;
  async function noteRecorder(model = null) {
    if (!status.online || recWatching) return;
    recWatching = true;
    try {
      let m = model;
      let states = m ? { 1: m.cards[0].state, 2: m.cards[1].state } : null;
      if (!states) {
        const v = await wing.values(['/cards/wlive/1/$stat/state', '/cards/wlive/2/$stat/state'], 2);
        states = { 1: v['/cards/wlive/1/$stat/state'], 2: v['/cards/wlive/2/$stat/state'] };
      }
      const caps = (store.data.recordings ??= []);
      for (const n of [1, 2]) {
        const st = states[n] ?? null;
        const before = recSeen[n];
        recSeen[n] = st;
        if (st === 'REC' && before !== 'REC' && before !== 'PPAUSE') {
          if (!m || !model) {
            const r = await readRecorder(wing, { routing: true });
            Object.assign(recorderRouting, { v: r.v, at: Date.now() });
            rememberRouting(r.v, r.at);
            m = recorderModel({ ...r.v, at: r.at }, r.v, store.data.snapshot);
          }
          // `joined`: Patchbook (re)started while this card was already recording.
          caps.unshift({ start: new Date().toISOString(), stop: null, card: n, joined: before === undefined, tracks: namesFromSources(m.cards[n - 1].sources) });
          caps.length = Math.min(caps.length, 100);
          store.save();
        } else if (st === 'STOP' && (before === 'REC' || before === 'PPAUSE')) {
          const c = caps.find((x) => x.card === n && !x.stop);
          if (c) { c.stop = new Date().toISOString(); store.save(); }
        }
      }
      // Keep the remembered routing fresh (every 10 min) even when nobody opens the Recording tab.
      if (!model && Date.now() - new Date(store.data.cardRouting?.at ?? 0).getTime() > 10 * 60e3) {
        const r = await readRecorder(wing, { routing: true });
        Object.assign(recorderRouting, { v: r.v, at: Date.now() });
        rememberRouting(r.v, r.at);
      }
    } catch {} finally { recWatching = false; }
  }
  setInterval(() => noteRecorder(), 15000);

  /** Names for a recording's tracks: noted when it started, else the console's current names. */
  async function splitNames(session) {
    const cap = matchCapture(session, store.data.recordings ?? []);
    if (cap) return { from: 'recording', at: cap.start, tracks: cap.tracks };
    if (status.online) {
      try {
        const r = await readRecorder(wing, { routing: true });
        Object.assign(recorderRouting, { v: r.v, at: Date.now() });
        rememberRouting(r.v, r.at);
        return { from: 'desk', at: r.at, tracks: store.data.cardRouting.names };
      } catch {}
    }
    const last = store.data.cardRouting;
    if (last?.names) return { from: 'lastKnown', at: last.at, tracks: last.names };
    return { from: 'none', at: null, tracks: [] };
  }

  Object.assign(ctx, { rememberRouting, noteRecorder, splitNames });
}
