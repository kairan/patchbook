// Track names for Split tracks, read from the WING (read-only, like every poll). Used by Patchbook's
// server and by the Split tracks app's own server, each with its own WING connection.
//
// The tracks of a recording are named after what fed them when it was recorded. While a WING is
// reachable, the recorders' state is read every 15 s: when a card or the USB stick starts recording,
// the name of each track's source is noted (store.data.recordings, with `card` 1, 2 or 'usb', and the
// stick's file name); when it stops, the time. The recorders' track routing as last read is kept too
// (store.data.cardRouting: `names` for card 1, `stickNames` for the stick), so tracks can still be
// named the way the WING maps them when the console is off.
import { readRecorder, recorderModel } from '#wing/recorder.js';
import { namesFromSources, matchCapture } from './jobs.js';

// The console reports the stick's file as a path; the stick's file has the same name (letter case aside).
const baseName = (f) => String(f ?? '').split(/[\\/]/).pop();

/** The names noted for this USB recording's file: the take with that name that started closest to it, within a day. */
function sameFile(session, caps) {
  const start = new Date(session.start).getTime();
  const away = (c) => Math.abs(new Date(c.start).getTime() - start);
  return caps.filter((c) => c.card === 'usb' && c.file && c.file.toLowerCase() === session.file.toLowerCase() && away(c) < 24 * 3600e3)
    .sort((a, b) => away(a) - away(b))[0] ?? null;
}

/**
 * @param {object} o
 * @param {import('#shared/store.js').Store} o.store  recordings and cardRouting are kept in it
 * @param {import('#wing/wing.js').WingClient} o.wing
 * @param {() => boolean} o.online  is the WING answering now
 * @param {() => Promise<object|null>} o.snapshot  the console as last read (names of the sources)
 * @param {{ v: object|null, at: number }} [o.routing]  the last full recorder read, shared with whoever else reads it
 */
export function createTrackNames({ store, wing, online, snapshot, routing = { v: null, at: 0 } }) {
  let routingTriedAt = 0;
  async function readRouting() {
    routingTriedAt = Date.now();
    const r = await readRecorder(wing, { routing: true });
    Object.assign(routing, { v: r.v, at: Date.now() });
    await rememberRouting(r.v, r.at);
    return r;
  }

  // One recorder's routing ('/io/out/CRD/' or '/io/out/REC/'), keys sorted: the console's answers come
  // in any order. `ok`: every value came back (a timed-out query is null, not a routing).
  const side = (v, prefix) => {
    const keys = Object.keys(v ?? {}).filter((k) => k.startsWith(prefix)).sort();
    return { ok: keys.length > 0 && keys.every((k) => v[k] != null), v: Object.fromEntries(keys.map((k) => [k, v[k]])) };
  };
  const CRD = '/io/out/CRD/';
  const REC = '/io/out/REC/';

  async function rememberRouting(v, at) {
    const crd = side(v, CRD), rec = side(v, REC);
    if (!crd.ok && !rec.ok) return;
    const before = store.data.cardRouting;
    const same = (prefix, now) => JSON.stringify(side(before?.v, prefix).v) === JSON.stringify(now.v);
    // A recorder that didn't answer in full keeps what was known; one whose routing changed needs names.
    const needCard = crd.ok && !(before?.names && same(CRD, crd));
    const needStick = rec.ok && !(before?.stickNames && same(REC, rec));
    const complete = crd.ok && rec.ok;
    if (!needCard && !needStick) {
      if (before && complete) { before.at = at; store.save(); }
      return;
    }
    const snap = await snapshot();
    const now = store.data.cardRouting;
    if (now !== before && now?.names && now?.stickNames) return; // a newer read got there meanwhile
    const all = { ...(crd.ok ? crd.v : side(before?.v, CRD).v), ...(rec.ok ? rec.v : side(before?.v, REC).v) };
    const m = snap ? recorderModel({ ...all, at }, all, snap) : null;
    // Names need the console's source names. Without them, a recorder whose routing changed has none
    // until a read that has them (its old ones would name the wrong tracks), and `at` stays, so the
    // routing is read again (at most once a minute, see noteRecorder).
    store.data.cardRouting = {
      at: complete && m ? at : before?.at ?? null,
      v: all,
      names: needCard ? (m ? namesFromSources(m.cards[0].sources) : null) : before?.names ?? null,
      stickNames: needStick ? (m ? namesFromSources(m.stick.sources) : null) : before?.stickNames ?? null,
    };
    store.save();
  }

  const seen = { 1: undefined, 2: undefined, usb: undefined };
  const STICK = ['/rec/$actstate', '/rec/$actfile', '/rec/$time'];
  const lastElapsed = { 1: null, 2: null, usb: null };
  let watching = false;
  /** Notes the names when a card starts recording. `model`: a recorder read just made (Recording tab). */
  async function noteRecorder(model = null) {
    if (!online() || watching) return;
    watching = true;
    try {
      let m = model;
      let states = m ? { 1: m.cards[0].state, 2: m.cards[1].state, usb: m.stick.state } : null;
      let file = m ? m.stick.file : '';
      // How long each recorder's take has run (ms). It only grows during a take (a pause holds it),
      // so a smaller one means a new take, even if a stop and a start fell between two looks.
      let elapsed = m ? { 1: m.cards[0].elapsedMs, 2: m.cards[1].elapsedMs, usb: m.stick.elapsedS == null ? null : m.stick.elapsedS * 1000 } : null;
      if (!states) {
        const v = await wing.values(['/cards/wlive/1/$stat/state', '/cards/wlive/2/$stat/state', '/cards/wlive/1/$stat/etime', '/cards/wlive/2/$stat/etime', ...STICK], 7);
        states = { 1: v['/cards/wlive/1/$stat/state'], 2: v['/cards/wlive/2/$stat/state'], usb: v['/rec/$actstate'] };
        file = v['/rec/$actfile'] ?? '';
        const ms = (x, k = 1) => (x == null || !Number.isFinite(Number(x)) ? null : Number(x) * k);
        elapsed = { 1: ms(v['/cards/wlive/1/$stat/etime']), 2: ms(v['/cards/wlive/2/$stat/etime']), usb: ms(v['/rec/$time'], 1000) };
      }
      const caps = (store.data.recordings ??= []);
      // The card pauses as PPAUSE, the stick as PAUSE. A take ends at STOP, or at ERROR (the stick).
      const paused = (n) => (n === 'usb' ? 'PAUSE' : 'PPAUSE');
      for (const n of [1, 2, 'usb']) {
        const st = states[n] ?? null;
        if (st == null) continue; // no answer this time: nothing is known to have changed
        const before = seen[n];
        const open = caps.find((x) => x.card === n && !x.stop);
        const fileNow = n === 'usb' ? baseName(file) : '';
        const going = st === 'REC' || st === paused(n);
        // The take this process has been following. One left open by an earlier run isn't: file names
        // repeat, so a take first seen now is noted now (sameFile picks the closest start later).
        const following = !!open && (before === 'REC' || before === paused(n));
        // "NEW FILE" on the console: the same take goes on in another file (its time may start again).
        const newFile = following && n === 'usb' && st === 'REC' && !!fileNow && !!open.file && open.file !== fileNow;
        // A stop and a new start between two looks: while recording, the take's time fell well back.
        // Half, not a fixed amount: card etime is taken as ms and the stick's time as s, both unchecked.
        const e = elapsed[n];
        const restarted = following && st === 'REC' && !newFile && e != null && lastElapsed[n] != null && e < lastElapsed[n] / 2;
        const now = new Date().toISOString();
        if (going && (!following || restarted)) {
          if (!m || !model) {
            const r = await readRouting();
            m = recorderModel({ ...r.v, at: r.at }, r.v, await snapshot());
          }
          if (restarted) open.stop = now;
          const sources = n === 'usb' ? m.stick.sources.filter((x) => x.recorded) : m.cards[n - 1].sources;
          // `joined`: the take was already going when Patchbook first saw it.
          caps.unshift({ start: now, stop: null, card: n, ...(n === 'usb' ? { file: fileNow } : {}), joined: before === undefined || before === paused(n) || st === paused(n) || restarted, tracks: namesFromSources(sources) });
          caps.length = Math.min(caps.length, 100);
          store.save();
        } else if ((st === 'STOP' || st === 'ERROR') && following) {
          // Only a take seen ending here: one left open by an earlier run would get the wrong stop time.
          open.stop = now;
          store.save();
        } else if (following && n === 'usb' && fileNow && !open.file) {
          open.file = fileNow; // the file name came after the start
          store.save();
        } else if (newFile) {
          open.stop = now;
          caps.unshift({ ...open, start: now, stop: null, file: fileNow, joined: false });
          caps.length = Math.min(caps.length, 100);
          store.save();
        }
        seen[n] = st; // only once handled: if noting failed, the next poll tries again
        // The time to compare with: the last one read while recording (a pause may show 0; a missed answer is null).
        if (!going) lastElapsed[n] = null;
        else if (st === 'REC' && e != null) lastElapsed[n] = e;
      }
      // Keep the remembered routing fresh (every 10 min) even when nobody looks at the recorders.
      // A read that lacked the console's names keeps the old `at`: tried again, but at most once a minute.
      if (!model && Date.now() - new Date(store.data.cardRouting?.at ?? 0).getTime() > 10 * 60e3 && Date.now() - routingTriedAt > 60e3) await readRouting();
    } catch {} finally { watching = false; }
  }

  /** Names for a recording's tracks: noted when it started, else the desk's names now, else the last known. */
  async function splitNames(session) {
    const usb = session.recorder === 'usb';
    const caps = store.data.recordings ?? [];
    const cap = (usb && sameFile(session, caps)) || matchCapture(session, caps, usb ? 'usb' : 1);
    if (cap) return { from: 'recording', at: cap.start, tracks: cap.tracks };
    const names = (r) => (usb ? r?.stickNames : r?.names);
    if (online()) {
      try {
        const r = await readRouting();
        if (names(store.data.cardRouting)) return { from: 'desk', at: r.at, tracks: names(store.data.cardRouting) };
      } catch {}
    }
    const last = store.data.cardRouting;
    if (names(last)) return { from: 'lastKnown', at: last.at, tracks: names(last) };
    return { from: 'none', at: null, tracks: [] };
  }

  return { rememberRouting, noteRecorder, splitNames };
}
