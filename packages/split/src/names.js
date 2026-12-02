// Track names for Split tracks, read from the WING (read-only, like every poll). Used by Patchbook's
// server and by the Split tracks app's own server, each with its own WING connection.
//
// The tracks of a WING-LIVE recording are named after what fed them when it was recorded. While a
// WING is reachable, the card recorder's state is read every 15 s: when a card starts recording, the
// name of each track's source is noted (store.data.recordings); when it stops, the time. The card's
// track routing as last read is kept too (store.data.cardRouting), so tracks can still be named the
// way the WING maps them when the console is off.
import { readRecorder, recorderModel } from '#wing/recorder.js';
import { namesFromSources, matchCapture } from './jobs.js';

/**
 * @param {object} o
 * @param {import('#shared/store.js').Store} o.store  recordings and cardRouting are kept in it
 * @param {import('#wing/wing.js').WingClient} o.wing
 * @param {() => boolean} o.online  is the WING answering now
 * @param {() => Promise<object|null>} o.snapshot  the console as last read (names of the sources)
 * @param {{ v: object|null, at: number }} [o.routing]  the last full recorder read, shared with whoever else reads it
 */
export function createTrackNames({ store, wing, online, snapshot, routing = { v: null, at: 0 } }) {
  async function readRouting() {
    const r = await readRecorder(wing, { routing: true });
    Object.assign(routing, { v: r.v, at: Date.now() });
    await rememberRouting(r.v, r.at);
    return r;
  }

  async function rememberRouting(v, at) {
    const cards = Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith('/io/out/CRD/')));
    if (!Object.keys(cards).length) return;
    const before = store.data.cardRouting;
    const same = before && JSON.stringify(before.v) === JSON.stringify(cards);
    const routing = { at, v: cards, names: same ? before.names : null };
    store.data.cardRouting = routing;
    if (!same || !before.names) {
      const m = recorderModel({ ...cards, at }, cards, await snapshot());
      // Onto this read's routing: a newer read may have replaced it meanwhile (then it's dropped).
      routing.names = namesFromSources(m.cards[0].sources);
    }
    store.save();
  }

  const seen = { 1: undefined, 2: undefined };
  let watching = false;
  /** Notes the names when a card starts recording. `model`: a recorder read just made (Recording tab). */
  async function noteRecorder(model = null) {
    if (!online() || watching) return;
    watching = true;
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
        const before = seen[n];
        seen[n] = st;
        if (st === 'REC' && before !== 'REC' && before !== 'PPAUSE') {
          if (!m || !model) {
            const r = await readRouting();
            m = recorderModel({ ...r.v, at: r.at }, r.v, await snapshot());
          }
          // `joined`: the server (re)started while this card was already recording.
          caps.unshift({ start: new Date().toISOString(), stop: null, card: n, joined: before === undefined, tracks: namesFromSources(m.cards[n - 1].sources) });
          caps.length = Math.min(caps.length, 100);
          store.save();
        } else if (st === 'STOP' && (before === 'REC' || before === 'PPAUSE')) {
          const c = caps.find((x) => x.card === n && !x.stop);
          if (c) { c.stop = new Date().toISOString(); store.save(); }
        }
      }
      // Keep the remembered routing fresh (every 10 min) even when nobody looks at the recorders.
      if (!model && Date.now() - new Date(store.data.cardRouting?.at ?? 0).getTime() > 10 * 60e3) await readRouting();
    } catch {} finally { watching = false; }
  }

  /** Names for a recording's tracks: noted when it started, else the desk's names now, else the last known. */
  async function splitNames(session) {
    const cap = matchCapture(session, store.data.recordings ?? []);
    if (cap) return { from: 'recording', at: cap.start, tracks: cap.tracks };
    if (online()) {
      try {
        const r = await readRouting();
        if (store.data.cardRouting?.names) return { from: 'desk', at: r.at, tracks: store.data.cardRouting.names };
      } catch {}
    }
    const last = store.data.cardRouting;
    if (last?.names) return { from: 'lastKnown', at: last.at, tracks: last.names };
    return { from: 'none', at: null, tracks: [] };
  }

  return { rememberRouting, noteRecorder, splitNames };
}
