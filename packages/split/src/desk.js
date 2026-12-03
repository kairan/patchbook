// The Split tracks app's own connection to a WING, optional, only to name the tracks (./names.js).
// It only reads: the console's identity, the card recorder's state and routing, and the source names.
// Patchbook's server has its own connection (apps/server/src/console.js) and doesn't use this.
import { WingClient, discover, pickWing } from '#wing/wing.js';
import { readConsole } from '#wing/patch.js';
import { json, readBody, str } from '#shared/http.js';
import { createTrackNames } from './names.js';

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;
const CHECK_EVERY = 10e3;
const SEARCH_EVERY = 60e3; // while no WING answers: one broadcast a minute, never host by host

/**
 * @param {object} o
 * @param {import('#shared/store.js').Store} o.store  settings.wingIp / wingSerial / wingIpManual
 * @param {(event: string, data) => void} o.broadcast  sends 'wing' to the page when the connection changes
 * @param {boolean} [o.search]  look for a WING on the network by itself (off in tests)
 */
export async function createDesk({ store, broadcast, search = true }) {
  const wing = new WingClient();
  wing.on('error', () => {}); // a failed send (no route to a typed IP): the check just finds it offline
  await wing.start();
  let closed = false;
  const s = store.data.settings;
  const desk = { ip: s.wingIp ?? '', online: false, name: null };
  const view = () => ({ ...desk });

  // The console as last read, for the source names. Read again at most once a minute. `gen` changes
  // with the console, so a read that was running when it changed isn't kept.
  let snap = null;
  let snapAt = 0; // last try, read or not: a console that fails the read isn't asked again for a minute
  let gen = 0;
  let reading = null; // one read at a time
  async function snapshot() {
    if (desk.online && !reading && Date.now() - snapAt > 60e3) {
      const g = gen;
      snapAt = Date.now();
      reading = readConsole(wing, { stageboxPort: s.stageboxPort ?? 'A' })
        .then((read) => { if (g === gen) snap = read; }, () => {})
        .finally(() => { reading = null; });
    }
    if (reading) await reading;
    return snap;
  }
  const names = createTrackNames({ store, wing, online: () => desk.online && !closed, snapshot });

  async function checkOnce() {
    if (closed) return;
    const ip = s.wingIp ?? '';
    wing.setHost(ip);
    const info = ip ? await wing.info() : null;
    const changed = !!info !== desk.online || (info?.name ?? null) !== desk.name || ip !== desk.ip;
    if (closed) return;
    if (changed) { snap = null; snapAt = 0; gen++; } // maybe another console: read its names fresh
    Object.assign(desk, { ip, online: !!info, name: info?.name ?? null });
    if (info && (s.wingSerial !== info.serial || s.wingIpManual)) {
      if (info.serial) s.wingSerial = info.serial; // to recognise this console if its IP changes
      delete s.wingIpManual;
      store.save();
    }
    if (changed) broadcast('wing', view());
    if (!info) await autoFind();
  }
  // One check at a time; one asked for meanwhile waits for it, then runs.
  let checking = Promise.resolve();
  const check = () => (checking = checking.then(checkOnce, checkOnce));

  // The same rule as Patchbook's: back to the console it knew (by serial number), or the only WING
  // found when none is remembered yet. Never over an IP the user typed that hasn't answered yet.
  let searchedAt = 0;
  async function autoFind() {
    if (!search || closed || s.wingIpManual || Date.now() - searchedAt < SEARCH_EVERY) return;
    searchedAt = Date.now();
    const ipBefore = s.wingIp;
    const pick = pickWing(await discover({ scan: false }), s.wingSerial);
    // The user may have typed an IP while the search ran: theirs wins.
    if (closed || !pick || pick.ip === s.wingIp || s.wingIp !== ipBefore || s.wingIpManual) return;
    s.wingIp = pick.ip;
    store.save();
    await checkOnce();
  }

  const timers = [
    setInterval(() => check().catch(() => {}), CHECK_EVERY),
    setInterval(() => names.noteRecorder(), 15e3),
  ];
  check().catch(() => {});

  async function useIp(ip, manual) {
    s.wingIp = ip;
    if (manual && ip) s.wingIpManual = true; else delete s.wingIpManual;
    store.save();
    await check();
  }

  /** The app's routes for the WING: GET/POST /api/split/wing, POST /api/split/wing/find. */
  async function handle(route, req, res, url, t) {
    if (route === 'GET /api/split/wing') return json(res, 200, view());
    if (route === 'POST /api/split/wing') {
      const ip = str((await readBody(req)).ip, 15).trim();
      if (ip && !IPV4.test(ip)) return json(res, 400, { error: t('Enter an IP address like 192.168.1.50') });
      await useIp(ip, true);
      return json(res, 200, view());
    }
    if (route === 'POST /api/split/wing/find') {
      const found = await discover({ extraHosts: s.wingIp ? [s.wingIp] : [] });
      if (found.length === 1) await useIp(found[0].ip, false); // even at the same IP: check it again now
      return json(res, 200, { ...view(), found });
    }
    return false;
  }

  return {
    handle,
    splitNames: names.splitNames,
    close() { closed = true; for (const x of timers) clearInterval(x); wing.close(); },
  };
}
