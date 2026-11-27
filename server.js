// Patchbook — church sound patch sheet for a Behringer WING + S32 stage box.
// Runs on a booth computer; open it from any phone/tablet/laptop on the same network.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { WingClient, discover, pickWing } from './lib/wing.js';
import { readConsole, diffSnapshots, msgError, CHANNELS, AUX_INPUTS } from './lib/patch.js';
import { Store } from './lib/store.js';
import { checkConsole, applyChanges, undoChanges, storedText } from './lib/fixes.js';
import { readImage } from './lib/image.js';
import { readRecorder, recorderModel, recorderAction, actionsFor, stateText } from './lib/recorder.js';
import { fxLabel } from './public/labels.js';
import { translator, msg } from './public/i18n.js';
import { mixModel, withLive } from './public/mix.js';
import { normalizePlan } from './public/plan.js';
import { findCards, listSessions, sessionDirs, readSession, defaultRoots, freeSpace, spaceNeeded, sessionFolderName, safeName } from './lib/split.js';
import { SplitJobs, estimateSeconds, namesFromSources, matchCapture, defaultSplitDir } from './lib/split-jobs.js';
import { JoinJobs, folderTracks, defaultSide, defaultJoinName, joinPlan, SIDES } from './lib/join.js';
import { execFile } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEMO = process.argv.includes('--demo');
// --offline [saved patch name or id]: practise at home on a copy of a saved patch, without the console.
const OFFLINE_AT = process.argv.indexOf('--offline');
const OFFLINE = OFFLINE_AT !== -1;
const PORT = Number(process.env.PORT) || 4545;

const realFile = path.join(ROOT, 'data', 'patchbook.json');
let offlinePatch = null;
if (OFFLINE) {
  // Practice happens in its own file, rebuilt from the real data at every start, so nothing done
  // offline (notes, fixes, history) ever touches the real patch book.
  const real = new Store(realFile).data;
  const wanted = process.argv[OFFLINE_AT + 1] && !process.argv[OFFLINE_AT + 1].startsWith('--') ? process.argv[OFFLINE_AT + 1] : null;
  const ready = real.saved.filter((p) => p.image);
  offlinePatch = wanted ? ready.find((p) => p.id === wanted || p.name.toLowerCase() === wanted.toLowerCase()) : ready[0];
  if (!offlinePatch) {
    console.error(ready.length
      ? `No saved patch called "${wanted}" has an offline copy. Ones that do: ${ready.map((p) => `"${p.name}" (${p.id})`).join(', ')}.`
      : 'No saved patch has an offline copy yet. At church, with the WING connected, use Saved → "Save current patch"; that now keeps an offline copy too.');
    process.exit(1);
  }
  fs.rmSync(path.join(ROOT, 'data', 'offline.json'), { force: true });
}

const store = new Store(path.join(ROOT, 'data', DEMO ? 'demo.json' : OFFLINE ? 'offline.json' : 'patchbook.json'));
const wing = new WingClient();
await wing.start();

if (DEMO || OFFLINE) {
  const { startFakeWing } = await import('./tools/fake-wing.js');
  await startFakeWing({ host: '127.0.0.1', image: offlinePatch?.image ?? null });
  store.data.settings.wingIp = '127.0.0.1';
  if (OFFLINE) {
    store.data.settings.stageboxPort = offlinePatch.image.stageboxPort ?? 'A';
    store.data.notes = structuredClone(offlinePatch.notes ?? {});
    store.data.saved = new Store(realFile).data.saved; // browse every saved patch; saving offline stays in offline.json
  }
  store.save();
}

// ---- live state -------------------------------------------------------------
const status = { online: false, console: null, checkedAt: null, syncing: false, writing: false };
const live = {}; // { [ch]: { mute, fader, name, color } } — changes since last sync
const liveStrips = {}; // { 'bus/3': { mute, fader, name, color }, 'dca/1': …, 'mgrp/2': { mute } }
const clients = new Set();
const recorderRouting = { v: null, at: 0 }; // last read of the recorder track routing

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(payload);
}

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
    broadcast('state', publicState());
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
    broadcast('state', publicState());
    return { changes };
  } finally {
    status.syncing = false;
    broadcast('status', status);
  }
}

// ---- Split tracks: names noted when a recording starts ----------------------------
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

const splitJobs = new SplitJobs({ store, onChange: (v) => broadcast('split', v) });
const cardRoots = () => (process.env.PATCHBOOK_CARD_ROOTS ? process.env.PATCHBOOK_CARD_ROOTS.split(path.delimiter) : defaultRoots());
const splitDir = () => store.data.settings.splitDir || defaultSplitDir();
const joinJobs = new JoinJobs({ onChange: (v) => broadcast('join', v), translate: translator });

// Folders of split tracks that can be joined: the ones in the save folder, and the ones splits went to.
function joinFolders() {
  const dirs = new Set();
  const dest = splitDir();
  try { for (const n of fs.readdirSync(dest)) if (!n.startsWith('.') && fs.statSync(path.join(dest, n)).isDirectory()) dirs.add(path.join(dest, n)); } catch {}
  for (const l of store.data.splitLog ?? []) if (l.outDir && fs.existsSync(l.outDir)) dirs.add(l.outDir);
  return [...dirs].map((dir) => ({ dir, tracks: folderTracks(dir) })).filter((x) => x.tracks.length)
    .sort((a, b) => b.dir.localeCompare(a.dir, undefined, { numeric: true }));
}

// Where split tracks may be written: a folder in this user's home, or on another disk (/Volumes,
// /media), never on the card itself.
function destProblem(dest, cards) {
  if (!dest || !path.isAbsolute(dest)) return 'Type the full path of a folder on this computer, like {example}.';
  const d = path.resolve(dest);
  const home = os.homedir();
  const disks = ['/Volumes/', '/media/', '/run/media/', '/mnt/'];
  if (!(d === home || d.startsWith(home + path.sep) || disks.some((x) => d.startsWith(x)))) return 'Choose a folder inside your home folder ({home}) or on another disk.';
  if (cards.some((c) => d === c.path || d.startsWith(c.path + path.sep))) return 'That folder is on the card itself. Choose one on the computer.';
  try { if (fs.existsSync(d) && !fs.statSync(d).isDirectory()) return 'That is a file, not a folder.'; } catch {}
  return null;
}

// The Mac's own folder dialog (Finder's), only for a page open on this computer: on a phone the
// dialog would pop up on the Mac's screen instead.
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const canChooseFolder = (req) => process.platform === 'darwin' && isLocal(req);
function chooseFolder(start, prompt) {
  const q = (x) => `"${String(x).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const script = `activate\nPOSIX path of (choose folder with prompt ${q(prompt)} default location (POSIX file ${q(start)}))`;
  return new Promise((resolve) => execFile('osascript', ['-e', script], { timeout: 10 * 60e3 }, (err, stdout, stderr) => {
    if (err) return resolve(/-128/.test(stderr) ? { cancelled: true } : { error: (stderr || err.message).trim() });
    resolve({ path: stdout.trim().replace(/\/$/, '') || '/' });
  }));
}

// Where recordings come from: WING-LIVE cards in the reader (found by themselves) and folders on the
// computer where the card's files were already copied (added on the page, settings.splitSources).
function splitSources() {
  const cards = findCards(cardRoots()).map((c) => ({ ...c, kind: 'card' }));
  const folders = (store.data.settings.splitSources ?? []).filter((p) => !cards.some((c) => c.path === p))
    .map((p) => ({ path: p, name: path.basename(p) || p, kind: 'folder', missing: !fs.existsSync(p) }));
  return [...cards, ...folders];
}

function sourceProblem(dir) {
  if (!dir || !path.isAbsolute(dir)) return 'Type the full path of a folder on this computer, like {example}.';
  const d = path.resolve(dir);
  const home = os.homedir();
  if (!(d === home || d.startsWith(home + path.sep) || ['/Volumes/', '/media/', '/run/media/', '/mnt/'].some((x) => d.startsWith(x)))) return 'Choose a folder inside your home folder ({home}) or on another disk.';
  try { if (!fs.statSync(d).isDirectory()) return 'That is a file, not a folder.'; } catch { return 'That folder doesn’t exist.'; }
  if (!sessionDirs(d).length) return 'No WING-LIVE recordings in that folder. Choose the folder with the files copied from the card (X_LIVE, or the recording folders inside it).';
  return null;
}

function findSession(sourcePath, id) {
  const card = splitSources().find((c) => c.path === sourcePath && !c.missing);
  if (!card || typeof id !== 'string') return null;
  const dir = sessionDirs(card.path).find((x) => x.id === id)?.dir;
  if (!dir) return null;
  try { return { card, session: readSession(dir) }; } catch (err) { return { card, error: err.message }; }
}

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

function publicState() {
  const { saved, ...rest } = store.data;
  const { fixLog, recordings, splitLog, cardRouting, ...shown } = rest; // the Split tracks tab reads its own
  return { ...shown, saved: saved.map(savedSummary), status, live, liveStrips, lastFix: lastFix(), demo: DEMO,
    offline: OFFLINE ? { name: offlinePatch.name, at: offlinePatch.at } : null };
}

// The last confirmed fix, for the Undo button.
function lastFix() {
  const f = store.data.fixLog?.[0];
  return f ? { id: f.id, at: f.at, undone: !!f.undone, count: f.changes.length } : null;
}

function savedSummary(p) {
  return { id: p.id, name: p.name, at: p.at, syncedAt: p.snapshot.at, patched: p.snapshot.channels.filter((c) => c.src.grp !== 'OFF').length, offlineReady: !!p.image };
}

// ---- CSV export ---------------------------------------------------------------
function csv(snap = store.data.snapshot, notes = store.data.notes, t = translator('en')) {
  if (!snap) return `${t('No sync yet')}\n`;
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Ch', 'Name', 'Input', 'Input name', '48V', 'Gain dB', 'Mic / DI', 'Stand / location', 'Notes'].map((h) => t(h))];
  for (const r of mixModel(snap).inputs) {
    const n = notes[noteKey(r)] ?? {};
    rows.push([r.kind === 'ch' ? r.n : r.label, r.display, r.srcLabel, r.srcName, r.phantom ? 'ON' : '',
      r.gain != null ? r.gain.toFixed(1) : '', n.mic, n.stand, n.notes]);
  }
  return rows.map((r) => r.map(esc).join(',')).join('\n') + '\n';
}

const noteKey = (r) => (r.kind === 'aux' ? `aux${r.n}` : r.n);

// ---- plain-text overview (for people or AI assistants reading the mixer) ----
function overviewMarkdown() {
  const snap = store.data.snapshot;
  const s = store.data.settings;
  const out = ['# Mixer overview', ''];
  out.push(status.online
    ? `Console: **${status.console.name}** (${status.console.model}, firmware ${status.console.firmware}) at ${s.wingIp}. Online.`
    : `Console: **not reachable**${s.wingIp ? ` at ${s.wingIp}` : ' (no IP set)'}. Data below is from the last sync.`);
  if (!snap) return out.concat('', 'No sync yet.').join('\n') + '\n';
  out.push(`Last sync: ${snap.at}. S32 stage box on AES50 ${snap.stageboxPort}. Live mute/fader values are current.`);
  if (!snap.buses) out.push('', '> This sync predates bus/main/matrix/DCA/FX reading. Sync again for the full picture.');

  const mix = mixModel(withLive(snap, live, liveStrips));
  const cell = (v) => String(v ?? '').replace(/\|/g, '/');
  const fdr = (db) => (db == null ? '' : db <= -144 ? '-inf' : db.toFixed(1));
  const nm = (r) => `${r.label}${r.name ? ` ${r.name}` : ''}`;
  const mute = (r) => (r.mute ? ' MUTED' : '');

  out.push('', '## Channels and aux inputs', '', '| Ch | Name | Input | 48V | Gain dB | Mute | Fader dB | Mic / DI | Where | Notes |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const r of mix.inputs.filter((x) => x.patched || x.name)) {
    const note = store.data.notes[noteKey(r)] ?? {};
    const name = r.inherited ? `${r.display} (input name)` : r.display;
    out.push(`| ${r.kind === 'ch' ? r.n : r.label} | ${cell(name)} | ${cell(r.srcLabel)}${r.stereo ? ' (stereo)' : ''} | ${r.phantom ? 'ON' : ''} | ${r.gain != null ? r.gain.toFixed(1) : ''} | ${r.mute ? 'MUTED' : ''} | ${fdr(r.fader)} | ${cell(note.mic)} | ${cell(note.stand)} | ${cell(note.notes)} |`);
  }

  const sb = mix.stagebox;
  const idle = sb.inputs.filter((j) => !j.feeds.length);
  out.push('', '## Stage box', '', `S32 inputs not feeding any channel: ${idle.length ? idle.map((j) => `${j.n}${j.name ? ` (${j.name})` : ''}`).join(', ') : 'none'}.`);
  const hot48 = idle.filter((j) => j.phantom);
  if (hot48.length) out.push(`48V is ON for unused S32 inputs: ${hot48.map((j) => j.n).join(', ')}.`);
  const sbOuts = sb.outputs.filter((o) => o.src.grp !== 'OFF');
  if (sbOuts.length) out.push(`S32 outputs: ${sbOuts.map((o) => `${o.n} ← ${o.srcLabel}${o.name ? ` (${o.name})` : ''}`).join('; ')}.`);
  const other = mix.otherOutputs.filter((o) => o.src.grp !== 'OFF');
  if (other.length) out.push(`Other outputs: ${other.map((o) => `${o.label} ← ${o.srcLabel}${o.name ? ` (${o.name})` : ''}`).join('; ')}.`);

  const proc = (x) => [x.mono === 1 ? 'mono' : x.mono === 0 ? 'stereo' : '', x.eq ? 'EQ on' : '', x.dyn ? `dynamics ${x.dyn}` : '',
    x.inserts?.pre ? `pre insert ${x.inserts.pre}` : '', x.inserts?.post ? `post insert ${x.inserts.post}` : '', x.inserts?.emptyOn ? 'insert ON with no effect' : '',
    x.delay != null ? `delay ${x.delay} ms` : ''].filter(Boolean).join(', ');
  const outsTxt = (x) => (x.outs.length ? `out on ${x.outs.map((o) => o.label).join(', ')}` : 'not routed to an output');
  const feedTxt = (f) => `${nm(f)} ${fdr(f.lvl)}${f.mode ? ` ${f.mode.toLowerCase()}` : ''}${mute(f)}`;

  if (mix.buses.length) {
    out.push('', '## Buses', '');
    for (const b of mix.buses.filter((x) => x.name || x.feeds.length || x.outs.length)) {
      out.push(`- **${nm(b)}**: fader ${fdr(b.fader)}${mute(b)}; ${[proc(b), outsTxt(b)].filter(Boolean).join('; ')}${b.returns.length ? `; returns on ${b.returns.map(nm).join(', ')}` : ''}.`);
      out.push(`  - Mix: ${b.feeds.length ? b.feeds.map(feedTxt).join(', ') : 'nothing sent'}.`);
    }
  }
  if (mix.mains.length) {
    out.push('', '## Mains', '');
    for (const m of mix.mains) {
      out.push(`- **${nm(m)}**: fader ${fdr(m.fader)}${mute(m)}; ${[proc(m), outsTxt(m)].filter(Boolean).join('; ')}.`);
      out.push(`  - Fed by: ${m.feeds.length ? m.feeds.map(feedTxt).join(', ') : 'nothing'}.`);
    }
  }
  const usedMtx = mix.matrices.filter((x) => x.used);
  if (mix.matrices.length) {
    out.push('', '## Matrices', '', usedMtx.length ? '' : 'None in use.');
    for (const x of usedMtx) out.push(`- **${nm(x)}**: fader ${fdr(x.fader)}${mute(x)}; ${outsTxt(x)}; fed by ${x.feeds.length ? x.feeds.map(feedTxt).join(', ') : 'nothing'}${x.direct ? `; direct input ${x.direct}` : ''}.`);
  }
  if (mix.dcas.length) {
    out.push('', '## DCAs', '');
    for (const d of mix.dcas.filter((x) => x.name || x.members.length)) out.push(`- **${nm(d)}**: fader ${fdr(d.fader)}${mute(d)}; ${d.members.length ? d.members.map(nm).join(', ') : 'no members'}.`);
    out.push('', '## Mute groups', '');
    for (const g of mix.muteGroups.filter((x) => x.members.length || x.mute)) out.push(`- **${g.label}${g.name ? ` ${g.name}` : ''}**: ${g.mute ? 'ACTIVE (members muted)' : 'off'}; ${g.members.length ? g.members.map(nm).join(', ') : 'no members'}.`);
  }
  if (mix.fx.length) {
    out.push('', '## Effects', '');
    for (const f of mix.fx.filter((x) => x.loaded)) out.push(`- **FX ${f.n}** ${fxLabel(f.model)} (mix ${f.mix ?? '?'}%): ${f.users.length ? f.users.map((u) => `${nm(u)} ${u.where}`).join(', ') : 'loaded but not used'}.`);
    if (mix.emptyInserts.length) out.push(`- Insert switched on with no effect chosen: ${mix.emptyInserts.map(nm).join(', ')}.`);
  }

  const recent = store.data.history.slice(0, 3);
  if (recent.length) {
    out.push('', '## Recent changes');
    for (const h of recent) out.push('', `${h.at}:`, ...h.changes.map((c) => `- ${c.text}`));
  }
  if (store.data.saved.length) {
    out.push('', '## Saved patches', '', ...store.data.saved.map((p) => `- ${p.name} (id ${p.id}, saved ${p.at})`));
  }
  return out.join('\n') + '\n';
}

// ---- HTTP ---------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 100_000) throw new Error('Request too large');
  }
  return raw ? JSON.parse(raw) : {};
}

const str = (v, max) => String(v ?? '').slice(0, max);
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;

// Requests that change something must come from Patchbook's own page. Browsers always send Origin
// on cross-site POSTs, so a page on another site can't make the booth computer change anything.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // not a browser (curl, scripts on the LAN): same trust as the LAN itself
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  // The page sends its language; links (CSV) pass ?lang=. Portuguese unless told otherwise.
  const t = translator(req.headers['x-lang'] ?? url.searchParams.get('lang'));
  const errText = (err) => (err.msg ? t(err.msg.s, err.msg.v ?? undefined) : err.message);
  if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: t('Requests must come from the Patchbook page.') });

  if (route === 'GET /api/state') return json(res, 200, publicState());

  if (route === 'GET /api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`event: state\ndata: ${JSON.stringify(publicState())}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clients.delete(res); clearInterval(ping); });
    return;
  }

  if (route === 'POST /api/sync') {
    try { return json(res, 200, await sync()); }
    catch (err) { return json(res, 502, { error: errText(err) }); }
  }

  if (route === 'POST /api/settings') {
    const body = await readBody(req);
    const s = store.data.settings;
    if (body.wingIp !== undefined && (OFFLINE || DEMO) && body.wingIp !== store.data.settings.wingIp) {
      return json(res, 403, { error: t('This is a practice copy, so it can’t connect to a real console. Start Patchbook normally (node server.js) for that.') });
    }
    if (body.wingIp !== undefined) {
      const ip = str(body.wingIp, 15).trim();
      if (ip && !IPV4.test(ip)) return json(res, 400, { error: t('Enter an IP address like 192.168.1.50') });
      // An IP the user typed is kept (no automatic switching) until a console has answered there.
      if (ip !== s.wingIp) s.wingIpManual = !!ip;
      s.wingIp = ip;
    }
    if (body.stageboxPort !== undefined) {
      if (!['A', 'B', 'C'].includes(body.stageboxPort)) return json(res, 400, { error: t('Stage box port must be A, B or C') });
      s.stageboxPort = body.stageboxPort;
    }
    store.save();
    status.online = false;
    await checkConnection();
    broadcast('state', publicState());
    return json(res, 200, { settings: s, status });
  }

  if (route === 'POST /api/discover') {
    return json(res, 200, { found: await discover({ extraHosts: DEMO || OFFLINE ? ['127.0.0.1'] : [] }), current: store.data.settings.wingIp });
  }

  // Notes are keyed by channel number ("12") or aux input ("aux3").
  const noteMatch = /^\/api\/notes\/(aux)?(\d+)$/.exec(url.pathname);
  if (req.method === 'PUT' && noteMatch) {
    const num = Number(noteMatch[2]);
    if (num < 1 || num > (noteMatch[1] ? AUX_INPUTS : CHANNELS)) return json(res, 404, { error: t('No such channel') });
    const ch = noteMatch[1] ? `aux${num}` : num;
    const body = await readBody(req);
    const note = { mic: str(body.mic, 80), stand: str(body.stand, 80), notes: str(body.notes, 500) };
    if (!note.mic && !note.stand && !note.notes) delete store.data.notes[ch];
    else store.data.notes[ch] = note;
    store.save();
    broadcast('note', { ch, note });
    return json(res, 200, { ch, note });
  }

  if (route === 'POST /api/saved') {
    const body = await readBody(req);
    const name = str(body.name, 80).trim();
    if (!name) return json(res, 400, { error: t('Give the patch a name, e.g. “Easter Sunday”.') });
    if (!store.data.snapshot) return json(res, 400, { error: t('Sync from the WING first — there is no patch to save yet.') });
    const entry = {
      id: randomUUID().slice(0, 8),
      name,
      at: new Date().toISOString(),
      snapshot: structuredClone(store.data.snapshot),
      notes: structuredClone(store.data.notes),
    };
    // Keep an exact copy of the console's values too, so this patch can be opened at home (--offline).
    if (status.online) {
      try { entry.image = await readImage(wing, store.data.snapshot); } catch (err) { console.warn('Offline copy failed:', err.message); }
    }
    store.data.saved.unshift(entry);
    store.save();
    broadcast('state', publicState());
    return json(res, 201, savedSummary(entry));
  }

  const savedMatch = /^\/api\/saved\/([\w-]+)(\/export\.csv)?$/.exec(url.pathname);
  if (savedMatch) {
    const idx = store.data.saved.findIndex((p) => p.id === savedMatch[1]);
    if (idx === -1) return json(res, 404, { error: t('That saved patch no longer exists.') });
    const entry = store.data.saved[idx];
    if (req.method === 'GET' && savedMatch[2]) {
      const safe = entry.name.replace(/[^\w -]+/g, '').trim() || 'patch';
      res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': `attachment; filename="${safe}.csv"` });
      return res.end(csv(entry.snapshot, entry.notes, t));
    }
    if (req.method === 'GET') {
      // "diff" lists what is different on the console now compared with this saved patch.
      const diff = store.data.snapshot ? diffSnapshots(entry.snapshot, store.data.snapshot) : [];
      return json(res, 200, { ...entry, diff });
    }
    if (req.method === 'DELETE') {
      store.data.saved.splice(idx, 1);
      store.save();
      broadcast('state', publicState());
      return json(res, 200, { deleted: entry.id });
    }
  }

  // ---- Re-patch plan: a layout the user is planning for the stage box. Stored in Patchbook's own
  // file only; nothing here talks to the console (the person re-patches on the desk).
  if (route === 'POST /api/plan') {
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: t('Send JSON.') });
    const body = await readBody(req);
    const slots = normalizePlan(body.slots);
    if (!slots) return json(res, 400, { error: t('That plan isn’t valid (each input can be used only once).') });
    store.data.plan = { at: new Date().toISOString(), slots };
    store.save();
    broadcast('plan', store.data.plan);
    return json(res, 200, { plan: store.data.plan });
  }
  if (route === 'DELETE /api/plan') {
    delete store.data.plan;
    store.save();
    broadcast('plan', null);
    return json(res, 200, { plan: null });
  }

  // ---- Fixes: the only routes that write to the console ----
  if (route === 'GET /api/fixes') {
    if (!status.online) return json(res, 503, { error: t('The WING is not reachable, so the fixes can’t be checked.') });
    try { await sync(); } catch { /* a sync already running is fine; use the latest snapshot */ }
    if (!store.data.snapshot?.buses) return json(res, 409, { error: t('Sync from the WING first.') });
    const result = await checkConsole(wing, store.data.snapshot, t);
    return json(res, 200, { ...result, lastFix: lastFix() });
  }

  if (route === 'POST /api/fixes/apply' || route === 'POST /api/fixes/undo') {
    // JSON only: a cross-site form or text/plain request can't be sent without a CORS preflight.
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: t('Send JSON.') });
    const body = await readBody(req);
    if (body.confirm !== true) return json(res, 400, { error: t('Confirm the change first.') });
    if (!status.online) return json(res, 503, { error: t('The WING is not reachable.') });
    if (status.writing) return json(res, 409, { error: t('Patchbook is sending something else to the console right now. Try again in a moment.') });
    status.writing = true;
    broadcast('status', status);
    try {
      if (route === 'POST /api/fixes/undo') {
        const entry = store.data.fixLog?.[0];
        if (!entry || entry.undone) return json(res, 400, { error: t('There is no fix to undo.') });
        const { restored, skipped, failed } = await undoChanges(wing, entry.changes);
        const at = new Date().toISOString();
        // Keep whatever couldn't be put back, so Undo stays available to retry it.
        entry.changes = failed;
        if (!failed.length) entry.undone = at;
        if (restored.length || skipped.length) {
          store.data.history.unshift({ at, changes: [
            ...restored.map((c) => ({ kind: 'fix', ...msg('Undo: {what} back to {from}', storedText(c)) })),
            ...skipped.map((c) => ({ kind: 'fix', ...msg('Undo skipped (changed again since): {what}', storedText(c)) })),
          ] });
        }
        store.save();
        await sync().catch(() => {});
        if (failed.length) {
          return json(res, 502, { error: t('The console didn’t answer for {n} setting(s), so they were not put back: {list}. Undo is still available to try again.', { n: failed.length, list: failed.map((c) => t('{what}', storedText(c))).join('; ') }) });
        }
        return json(res, 200, { restored: restored.length, skipped: skipped.map((c) => t('{what}', storedText(c))) });
      }

      // Only changes that a fresh check of the console still proposes, with the same before/after
      // values the user saw, may be written. Nothing else can be sent through this route.
      const wanted = Array.isArray(body.changes) ? body.changes : [];
      if (!wanted.length) return json(res, 400, { error: t('Choose at least one fix.') });
      // Re-read the whole console first, so names, routing and the empty test channel are current.
      try { await sync(); } catch (err) { return json(res, 409, { error: t('Couldn’t re-read the console before writing: {why}', { why: errText(err) }) }); }
      const fresh = await checkConsole(wing, store.data.snapshot, t);
      const allowed = new Map(fresh.findings.flatMap((f) => f.changes).map((c) => [c.address, c]));
      const same = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 : String(a) === String(b));
      const plan = [];
      for (const w of wanted) {
        const c = allowed.get(w?.address);
        if (!c) return json(res, 400, { error: t('{what} is not one of the proposed fixes, so Patchbook won’t write it.', { what: w?.address ?? '?' }) });
        if (!same(c.to, w.to) || !same(c.from, w.from)) {
          return json(res, 409, { error: t('The console changed since you checked. Press “Check console” and review the fixes again.') });
        }
        plan.push(c);
      }
      const result = await applyChanges(wing, store.data.snapshot, plan, t);
      if (!result.ok) return json(res, 409, { error: result.error });
      const at = new Date().toISOString();
      (store.data.fixLog ??= []).unshift({ id: randomUUID().slice(0, 8), at, changes: result.applied });
      store.data.fixLog.length = Math.min(store.data.fixLog.length, 20);
      store.data.history.unshift({ at, changes: result.applied.map((c) => ({ kind: 'fix', ...msg('Fixed: {what}: {from} → {to}', storedText(c)) })) });
      store.save();
      await sync().catch(() => {});
      return json(res, 200, { applied: result.applied.length });
    } finally {
      status.writing = false;
      broadcast('status', status);
    }
  }

  // ---- Recording: read the WING's SD card and USB stick recorders, and press their buttons ----
  if (route === 'GET /api/recorder') {
    if (!status.online) return json(res, 503, { error: t('The WING is not reachable, so the recorders can’t be read.') });
    // Routing changes rarely: read it on open (?full) and every 30 s; status on every poll.
    const full = url.searchParams.has('full') || !recorderRouting.v || Date.now() - recorderRouting.at > 30000;
    const r = await readRecorder(wing, { routing: full });
    if (full) { Object.assign(recorderRouting, { v: r.v, at: Date.now() }); rememberRouting(r.v, r.at); }
    const model = recorderModel({ ...r.v, at: r.at }, recorderRouting.v, store.data.snapshot, t);
    // Offline copies saved before Patchbook read the recorders don't have their routing.
    model.routingMissing = OFFLINE && !offlinePatch.image.params['/io/out/CRD/1/grp'];
    if (model.routingMissing) model.warnings = model.warnings.filter((w) => !w.routing);
    if (full) noteRecorder(model).catch(() => {}); // a card that just started: note its track names
    return json(res, 200, model);
  }

  if (route === 'POST /api/recorder') {
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: t('Send JSON.') });
    const body = await readBody(req);
    if (body.confirm !== true) return json(res, 400, { error: t('Confirm first.') });
    const target = String(body.target ?? '');
    const action = String(body.action ?? '');
    if (!actionsFor(target)?.[action]) return json(res, 400, { error: t('Unknown recorder button.') });
    if (!status.online) return json(res, 503, { error: t('The WING is not reachable.') });
    if (status.writing) return json(res, 409, { error: t('Patchbook is sending something else to the console right now. Try again in a moment.') });
    status.writing = true;
    broadcast('status', status);
    try {
      const result = await recorderAction(wing, { target, action, seen: body.seen ? str(body.seen, 10) : null }, t);
      // Every command that reached the console is logged, confirmed or not.
      if (result.ok || result.sent) {
        const what = { t: target === 'stick' ? 'the USB stick recorder' : `SD card ${target.slice(2)}` }; // 'SD card 1' carries its article in Portuguese
        const vars = { button: { t: actionsFor(target)[action].label }, what, state: { t: stateText(result.after) } };
        store.data.history.unshift({ at: new Date().toISOString(), changes: [{ kind: 'rec', ...(result.ok
          ? msg('Recording: pressed {button} on {what} from Patchbook (now {state})', vars)
          : msg('Recording: pressed {button} on {what} from Patchbook, but the console didn’t confirm it (still {state})', vars)) }] });
        store.data.history.length = Math.min(store.data.history.length, 200);
        store.save();
        broadcast('state', publicState());
      }
      if (!result.ok) return json(res, result.code ?? 502, { error: result.error });
      return json(res, 200, { state: result.after });
    } finally {
      status.writing = false;
      broadcast('status', status); // the state sent above still said "writing"
    }
  }

  // ---- Split tracks: WING-LIVE card in this computer's reader → one WAV per track ----
  // Reads the card only (never writes, deletes or formats it) and never talks to the console.
  if (route === 'GET /api/split') {
    const log = store.data.splitLog ?? [];
    const sp = splitJobs.speeds;
    return json(res, 200, {
      dest: splitDir(), free: freeSpace(splitDir()), canEject: process.platform === 'darwin', canChoose: canChooseFolder(req),
      sources: splitSources().map((c) => ({
        ...c,
        busy: splitJobs.busyWith(c.path),
        sessions: c.missing ? [] : listSessions(c.path).map((x) => x.error ? { id: x.id, error: x.error } : {
          id: x.id, start: x.start, seconds: x.seconds, channels: x.channels, rate: x.rate, bits: x.bits, bytes: x.bytes,
          pieces: x.pieces.length, markers: x.markers.length, folder: sessionFolderName(x),
          queued: splitJobs.has(c.path, x.id),
          done: log.filter((l) => l.id === x.id && l.start === x.start && fs.existsSync(l.outDir)).map((l) => l.outDir)[0] ?? null,
          estimateS: Math.round(estimateSeconds(x.bytes, false, sp, c.kind === 'card')), estimateVerifyS: Math.round(estimateSeconds(x.bytes, true, sp, c.kind === 'card')),
        }),
      })),
      job: splitJobs.view(),
    });
  }

  if (route === 'GET /api/split/tracks') {
    const found = findSession(url.searchParams.get('card'), url.searchParams.get('id'));
    if (!found) return json(res, 404, { error: t('That recording isn’t on a card in this computer any more.') });
    if (found.error) return json(res, 422, { error: found.error });
    const names = await splitNames(found.session);
    const byTrack = new Map(names.tracks.map((x) => [x.track, x]));
    return json(res, 200, {
      from: names.from, at: names.at,
      tracks: Array.from({ length: found.session.channels }, (_, i) => {
        const x = byTrack.get(i + 1);
        return { track: i + 1, name: x?.name ?? '', off: !!x?.off, include: names.from === 'none' ? true : !!x && !x.off };
      }),
    });
  }

  if (route === 'POST /api/split') {
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: t('Send JSON.') });
    const body = await readBody(req);
    const found = findSession(String(body.card ?? ''), body.id);
    if (!found) return json(res, 404, { error: t('That recording isn’t on a card in this computer any more.') });
    if (found.error) return json(res, 422, { error: found.error });
    if (splitJobs.has(found.card.path, found.session.id)) return json(res, 409, { error: t('That recording is already being split.') });
    const dest = path.resolve(str(body.dest ?? splitDir(), 1024).trim() || splitDir());
    const problem = destProblem(dest, findCards(cardRoots()));
    if (problem) return json(res, 400, { error: t(problem, { example: defaultSplitDir(), home: os.homedir() }) });
    const tracks = (Array.isArray(body.tracks) ? body.tracks : [])
      .map((x) => ({ track: Number(x?.track), name: str(x?.name, 40).trim() }))
      .filter((x, i, all) => Number.isInteger(x.track) && x.track >= 1 && x.track <= found.session.channels && all.findIndex((y) => y.track === x.track) === i);
    if (!tracks.length) return json(res, 400, { error: t('Choose at least one track.') });
    // Room for the copy and the tracks of this one and of the ones already waiting.
    const copy = found.card.kind === 'card'; // files already on the computer are split where they are
    const waiting = [splitJobs.current, ...splitJobs.queue].filter(Boolean).reduce((n, j) => n + spaceNeeded(j.session, j.tracks.length, j.copy), 0);
    const need = spaceNeeded(found.session, tracks.length, copy) + waiting;
    const free = freeSpace(dest);
    if (free != null && free < need * 1.02) return json(res, 507, { error: t('Not enough room on the computer: this needs {need} GB and {free} GB are free.', { need: (need / 1e9).toFixed(1), free: (free / 1e9).toFixed(1) }) });
    const namesFrom = ['recording', 'desk', 'lastKnown', 'none'].includes(body.namesFrom) && !body.namesEdited ? body.namesFrom : 'typed';
    store.data.settings.splitDir = dest;
    store.save();
    // A name for the recording (the folder the tracks go in); the automatic one when left as it was.
    const folder = safeName(str(body.folder, 80));
    const job = splitJobs.add({ card: found.card.path, session: found.session, folder: folder && folder !== sessionFolderName(found.session) ? folder : null, dest, copy, verify: copy && body.verify === true, tracks, namesFrom, lang: req.headers['x-lang'] ?? 'pt' });
    return json(res, 200, { key: job.key, outDir: job.outDir, job: splitJobs.view() });
  }

  if (route === 'POST /api/split/cancel') {
    const body = await readBody(req);
    if (!splitJobs.cancel(String(body.key ?? ''))) return json(res, 404, { error: t('Nothing to cancel.') });
    return json(res, 200, { job: splitJobs.view() });
  }

  if (route === 'POST /api/split/dest') {
    const body = await readBody(req);
    const dest = path.resolve(str(body.dest, 1024).trim());
    const problem = destProblem(dest, findCards(cardRoots()));
    if (problem) return json(res, 400, { error: t(problem, { example: defaultSplitDir(), home: os.homedir() }) });
    store.data.settings.splitDir = dest;
    store.save();
    return json(res, 200, { dest, free: freeSpace(dest) });
  }

  if (route === 'POST /api/split/sources') {
    const body = await readBody(req);
    const list = (store.data.settings.splitSources ??= []);
    if (body.remove != null) {
      const p = String(body.remove);
      if (splitJobs.busyWith(p)) return json(res, 409, { error: t('A split is still reading this folder. Wait for it, or cancel it first.') });
      store.data.settings.splitSources = list.filter((x) => x !== p);
    } else {
      const d = path.resolve(str(body.add, 1024).trim() || '.');
      const problem = sourceProblem(str(body.add, 1024).trim() && d);
      if (problem) return json(res, 400, { error: t(problem, { example: path.join(os.homedir(), 'Music'), home: os.homedir() }) });
      if (!list.includes(d)) list.push(d);
    }
    store.save();
    return json(res, 200, { sources: store.data.settings.splitSources });
  }

  if (route === 'POST /api/split/choose-source') {
    if (!canChooseFolder(req)) return json(res, 403, { error: t('The folder window only opens on the computer running Patchbook. Type the path instead.') });
    const pick = await chooseFolder(os.homedir(), t('Choose the folder with the files copied from the WING-LIVE card'));
    if (pick.cancelled) return json(res, 200, { cancelled: true });
    if (pick.error) return json(res, 500, { error: t('Couldn’t open the folder window: {why}', { why: pick.error }) });
    const problem = sourceProblem(pick.path);
    if (problem) return json(res, 400, { error: t(problem, { example: path.join(os.homedir(), 'Music'), home: os.homedir() }) });
    const list = (store.data.settings.splitSources ??= []);
    if (!list.includes(pick.path)) list.push(pick.path);
    store.save();
    return json(res, 200, { added: pick.path });
  }

  if (route === 'POST /api/split/choose-dest') {
    if (!canChooseFolder(req)) return json(res, 403, { error: t('The folder window only opens on the computer running Patchbook. Type the path instead.') });
    const now = splitDir();
    const start = fs.existsSync(now) ? now : os.homedir();
    const pick = await chooseFolder(start, t('Where should the split tracks be saved?'));
    if (pick.cancelled) return json(res, 200, { cancelled: true });
    if (pick.error) return json(res, 500, { error: t('Couldn’t open the folder window: {why}', { why: pick.error }) });
    const problem = destProblem(pick.path, findCards(cardRoots()));
    if (problem) return json(res, 400, { error: t(problem, { example: defaultSplitDir(), home: os.homedir() }) });
    store.data.settings.splitDir = pick.path;
    store.save();
    return json(res, 200, { dest: pick.path, free: freeSpace(pick.path) });
  }

  // Ejects the card from the computer (macOS), so it can be pulled out safely. Never while a split reads it.
  if (route === 'POST /api/split/eject') {
    const body = await readBody(req);
    const card = splitSources().find((c) => c.kind === 'card' && c.path === String(body.card ?? ''));
    if (!card) return json(res, 404, { error: t('That card isn’t in this computer any more.') });
    if (process.platform !== 'darwin') return json(res, 501, { error: t('Eject the card from the computer’s file manager.') });
    if (splitJobs.busyWith(card.path)) return json(res, 409, { error: t('A split is still reading this card. Wait for it, or cancel it first.') });
    const out = await new Promise((resolve) => execFile('diskutil', ['eject', card.path], { timeout: 30000 }, (err, stdout, stderr) => resolve({ err, text: `${stdout}${stderr}`.trim() })));
    if (out.err) return json(res, 500, { error: t('The computer couldn’t eject the card: {why}', { why: out.text || out.err.message }) });
    return json(res, 200, { ok: true });
  }

  // ---- Join tracks: mono WAVs from a split recording → one stereo WAV in the same folder ----
  if (route === 'GET /api/join') {
    return json(res, 200, {
      folders: joinFolders().map((f) => ({
        dir: f.dir, name: path.basename(f.dir),
        tracks: f.tracks.map((x) => ({ file: path.basename(x.file), name: x.name, seconds: x.seconds, rate: x.rate, bits: x.bits, float: x.format === 3, side: defaultSide(x.name) })),
      })),
      job: joinJobs.view(),
    });
  }

  if (route === 'POST /api/join') {
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: t('Send JSON.') });
    const body = await readBody(req);
    if (joinJobs.current) return json(res, 409, { error: t('A join is still running. Wait for it, or cancel it first.') });
    const folder = joinFolders().find((f) => f.dir === String(body.folder ?? ''));
    if (!folder) return json(res, 404, { error: t('That folder isn’t there any more.') });
    const byFile = new Map(folder.tracks.map((x) => [path.basename(x.file), x]));
    const tracks = [];
    for (const x of Array.isArray(body.tracks) ? body.tracks : []) {
      const tr = byFile.get(String(x?.file ?? ''));
      const gainDb = Number(x?.gainDb ?? 0);
      if (!tr || !SIDES.includes(x.side) || !Number.isFinite(gainDb) || gainDb < -60 || gainDb > 20) return json(res, 400, { error: t('Check the tracks: one of them isn’t in this folder, or its side or level is off.') });
      if (!tracks.some((y) => y.file === tr.file)) tracks.push({ ...tr, side: x.side, gainDb: Math.round(gainDb * 10) / 10 });
    }
    if (!tracks.length) return json(res, 400, { error: t('Choose at least one track.') });
    if (tracks.some((x) => x.rate !== tracks[0].rate)) return json(res, 400, { error: t('These tracks have different sample rates, so they can’t go in one file.') });
    const plan = joinPlan(tracks);
    if (plan.bytes > 0xffffffff) return json(res, 400, { error: t('This would be over 4 GB, too big for one WAV file. Join fewer tracks or a shorter recording.') });
    const free = freeSpace(folder.dir);
    if (free != null && free < plan.bytes * 1.02) return json(res, 507, { error: t('Not enough room on the computer: this needs {need} GB and {free} GB are free.', { need: (plan.bytes / 1e9).toFixed(1), free: (free / 1e9).toFixed(1) }) });
    const name = str(body.name, 80).trim() || defaultJoinName(tracks.map((x) => x.name));
    const job = joinJobs.start({ dir: folder.dir, name, tracks: tracks.map((x) => ({ file: x.file, format: x.format, bits: x.bits, rate: x.rate, dataAt: x.dataAt, frames: x.frames, side: x.side, gainDb: x.gainDb })), lang: req.headers['x-lang'] ?? 'pt' });
    return json(res, 200, { file: job.file, job: joinJobs.view() });
  }

  if (route === 'POST /api/join/cancel') {
    const body = await readBody(req);
    if (!joinJobs.cancel(String(body.key ?? ''))) return json(res, 404, { error: t('Nothing to cancel.') });
    return json(res, 200, { job: joinJobs.view() });
  }

  if (route === 'GET /api/overview.md') {
    let note = '';
    if (url.searchParams.has('sync') && status.online) {
      try { await sync(); } catch (err) { note = `> Sync failed: ${err.message}\n\n`; }
    }
    res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
    return res.end(note + overviewMarkdown());
  }

  if (route === 'GET /api/export.csv') {
    const date = (store.data.snapshot?.at ?? new Date().toISOString()).slice(0, 10);
    res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': `attachment; filename="patch-sheet-${date}.csv"` });
    return res.end(csv(undefined, undefined, t));
  }

  json(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.join(ROOT, 'public', rel);
    if (!file.startsWith(path.join(ROOT, 'public') + path.sep)) return json(res, 403, { error: 'Forbidden' });
    const body = await fs.promises.readFile(file);
    // no-cache: the browser checks for a new version each load, so UI fixes show up after a plain reload.
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch (err) {
    if (err.code === 'ENOENT') return json(res, 404, { error: 'Not found' });
    if (err instanceof SyntaxError) return json(res, 400, { error: 'Invalid JSON' });
    console.error(err);
    json(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => { // all addresses, IPv4 and IPv6 (browsers may try ::1 for localhost)
  console.log(`\nPatchbook${DEMO ? ' (demo — simulated WING)' : OFFLINE ? ` (offline — practising on "${offlinePatch.name}", nothing reaches the real WING)` : ''} is running:`);
  console.log(`  This computer:  http://localhost:${PORT}`);
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  Phones/tablets: http://${a.address}:${PORT}`);
    }
  }
  console.log('');
});
