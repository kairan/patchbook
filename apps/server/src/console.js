// The connection to the WING: whether it answers, finding it on the network, live mute and fader
// changes, and sync (reading the whole console into a snapshot). Read-only.
import { discover, pickWing } from '#wing/wing.js';
import { readConsole, diffSnapshots } from '#wing/patch.js';
import { msg, msgError } from '#i18n/i18n.js';
import { publicState } from './state.js';

/** Fills ctx.status, live, liveStrips, recorderRouting, checkConnection and sync, and starts checking. */
export function startConsole(ctx) {
  const { store, wing, broadcast } = ctx;
  const { DEMO, OFFLINE } = ctx.mode;
  const status = ctx.status = { online: false, console: null, checkedAt: null, syncing: false, writing: false };
  const live = ctx.live = {}; // { [ch]: { mute, fader, name, color } } — changes since last sync
  const liveStrips = ctx.liveStrips = {}; // { 'bus/3': { mute, fader, name, color }, 'dca/1': …, 'mgrp/2': { mute } }
  const recorderRouting = ctx.recorderRouting = { v: null, at: 0 }; // last read of the recorder track routing

  wing.on('event', (address, value) => {
    const m = /^\/(ch|aux|bus|main|mtx|dca|mgrp)\/(\d+)\/(mute|fdr|name|col)$/.exec(address);
    if (!m) return;
    const n = Number(m[2]);
    const field = { fdr: 'fader', col: 'color' }[m[3]] ?? m[3];
    if (m[1] === 'ch') {
      (live[n] ??= {})[field] = value;
      broadcast('live', { ch: n, field, value });
    } else {
      const key = `${m[1]}/${n}`;
      (liveStrips[key] ??= {})[field] = value;
      broadcast('live-strip', { key, field, value });
    }
  });
  wing.on('error', (err) => console.error('WING socket error:', err.message));

  // One check at a time: a check asked for while one runs (the 5 s timer, Settings, auto-find) runs
  // once more right after it, so two checks never both see "was offline" and connect twice.
  let checking = null;
  let checkAgain = false;
  function checkConnection() {
    if (checking) { checkAgain = true; return checking; }
    checking = (async () => {
      do { checkAgain = false; await checkOnce(); } while (checkAgain);
    })().finally(() => { checking = null; });
    return checking;
  }

  async function checkOnce() {
    wing.setHost(store.data.settings.wingIp);
    const info = store.data.settings.wingIp ? await wing.info() : null;
    const wasOnline = status.online;
    status.online = !!info;
    status.console = info;
    status.checkedAt = new Date().toISOString();
    if (status.online && !wasOnline) {
      Object.assign(finding, { lastScan: 0, scanGap: SCAN_GAP_MIN });
      recorderRouting.v = null; // maybe another console: read the recorder routing fresh
      wing.startSubscription();
      if (!store.data.snapshot) sync().catch(() => {});
    }
    if (status.online && ((info.serial && store.data.settings.wingSerial !== info.serial) || store.data.settings.wingIpManual)) {
      if (info.serial) store.data.settings.wingSerial = info.serial; // to recognise this console if its IP changes
      delete store.data.settings.wingIpManual;
      store.save();
    }
    if (!status.online && wasOnline) wing.stopSubscription();
    if (status.online !== wasOnline) broadcast('status', status);
    if (!status.online) autoFind().catch(() => {});
  }

  // When the console doesn't answer (no IP yet, or its IP changed), look for it on the network and
  // connect by itself: to the same console as before (by serial number), or, when no console is
  // remembered yet, to the only WING found. It never switches by itself to a different console, and
  // never replaces an IP the user typed that hasn't answered yet (they may be setting up another console).
  // Broadcasts every 30 s are cheap; asking each address one by one (up to ~1000 packets) happens
  // less and less often while the console stays off: after 1, 2, 4… minutes, then every 30 minutes.
  const SCAN_GAP_MIN = 60e3;
  const SCAN_GAP_MAX = 30 * 60e3;
  const finding = { last: 0, lastScan: 0, scanGap: SCAN_GAP_MIN, running: false };
  async function autoFind() {
    if (DEMO || OFFLINE || finding.running || store.data.settings.wingIpManual || Date.now() - finding.last < 30000) return;
    finding.running = true;
    finding.last = Date.now();
    try {
      const s = store.data.settings;
      const ipBefore = s.wingIp;
      const scan = Date.now() - finding.lastScan >= finding.scanGap;
      if (scan) Object.assign(finding, { lastScan: Date.now(), scanGap: Math.min(finding.scanGap * 2, SCAN_GAP_MAX) });
      const found = await discover({ scan, extraHosts: s.wingIp ? [s.wingIp] : [] });
      const pick = pickWing(found, s.wingSerial);
      // The user may have typed an IP while the search ran: theirs wins.
      if (!pick || pick.ip === s.wingIp || s.wingIp !== ipBefore || s.wingIpManual) return;
      console.log(`Found ${pick.name} at ${pick.ip}; connecting.`);
      s.wingIp = pick.ip;
      store.data.history.unshift({ at: new Date().toISOString(), changes: [{ kind: 'connect', ...msg('Found {name} on the network at {ip} and connected to it.', { name: pick.name, ip: pick.ip }) }] });
      store.save();
      await checkConnection();
      broadcast('state', publicState(ctx));
    } finally {
      finding.running = false;
    }
  }
  setInterval(() => checkConnection().catch((err) => console.error('Connection check failed:', err.message)), 5000);
  checkConnection().catch(() => {});

  async function sync() {
    if (status.syncing) throw msgError('A sync is already running.');
    status.syncing = true;
    broadcast('status', status);
    try {
      const snapshot = await readConsole(wing, { stageboxPort: store.data.settings.stageboxPort });
      const changes = diffSnapshots(store.data.snapshot, snapshot);
      store.data.snapshot = snapshot;
      if (changes.length) {
        store.data.history.unshift({ at: snapshot.at, changes });
        store.data.history.length = Math.min(store.data.history.length, 200);
      }
      for (const k of Object.keys(live)) delete live[k];
      for (const k of Object.keys(liveStrips)) delete liveStrips[k];
      recorderRouting.v = null; // routing may have changed too: the Recording tab reads it fresh
      store.save();
      broadcast('state', publicState(ctx));
      return { changes };
    } finally {
      status.syncing = false;
      broadcast('status', status);
    }
  }

  ctx.checkConnection = checkConnection;
  ctx.sync = sync;
}
