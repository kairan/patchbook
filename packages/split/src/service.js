// Split tracks and Join tracks, as HTTP routes: shared by Patchbook's server (apps/server, the
// "Split tracks" tab) and the Split tracks desktop app (./server.js, apps/desktop).
// Reads WING-LIVE cards, USB sticks from the WING's USB recorder and copied folders only: it never
// writes, deletes or formats a card or a stick, and never talks to the console. Track names come from `names(session)`, which the caller provides
// (Patchbook knows the desk's names; the desktop app doesn't).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findCards, findSticks, listSessions, recordingsIn, readRecording, defaultRoots, freeSpace, spaceNeeded, sessionFolderName, safeName } from './split.js';
import { SplitJobs, estimateSeconds, defaultSplitDir } from './jobs.js';
import { JoinJobs, folderTracks, defaultSide, defaultJoinName, joinPlan, SIDES } from './join.js';
import { canEject, ejectCard } from './os-tools.js';
import { json, readBody, str } from '#shared/http.js';
import { translator } from '#i18n/i18n.js';

const DISKS = ['/Volumes/', '/media/', '/run/media/', '/mnt/'];

/** Is `dir` inside `parent` (or the same folder)? Works with Windows drive letters and case. */
export function isInside(dir, parent) {
  const rel = path.relative(parent, dir);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

const WINDOWS_SYSTEM = () => [
  process.env.SystemRoot ?? 'C:\\Windows', process.env.ProgramFiles ?? 'C:\\Program Files',
  process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', process.env.ProgramData ?? 'C:\\ProgramData',
];

/**
 * Folders Split tracks may use: on a Mac or Linux, the user's home or another disk; on Windows,
 * any drive. Never the system's own folders.
 */
export function onThisComputer(dir) {
  if (process.platform === 'win32') {
    return (/^[a-z]:\\/i.test(dir) || dir.startsWith('\\\\')) && !WINDOWS_SYSTEM().some((x) => isInside(dir, x));
  }
  const home = os.homedir();
  return isInside(dir, home) || DISKS.some((x) => dir.startsWith(x));
}

/** The nearest part of `dir` that exists (a folder about to be made doesn't yet). */
function existingPart(dir) {
  let d = dir;
  while (!fs.existsSync(d)) { const up = path.dirname(d); if (up === d) return null; d = up; }
  return d;
}

/**
 * Would writing into `dir` write on `card`? Not just by the path as typed: a link into the card,
 * another spelling (case or accents on a Mac, \\?\E:\ or \\localhost\E$ on Windows) lands there too.
 * So: the real path the system resolves, and the disk itself.
 */
export function onCard(dir, card) {
  if (isInside(dir, card)) return true;
  const at = existingPart(dir);
  if (!at) return false;
  try {
    if (isInside(fs.realpathSync.native(at), fs.realpathSync.native(card))) return true;
    // A card is a whole disk (its folder is the disk's top): anywhere on that disk is on the card.
    const cardDisk = fs.statSync(card).dev;
    const top = path.dirname(card) === card || fs.statSync(path.dirname(card)).dev !== cardDisk;
    return top && fs.statSync(at).dev === cardDisk;
  } catch { return false; }
}

/**
 * @param {object} o
 * @param {import('#shared/store.js').Store} o.store  settings.splitDir / splitSources / splitSpeeds, splitLog
 * @param {(event: string, data: any) => void} o.broadcast  progress for the page ('split', 'join')
 * @param {(session) => Promise<{from, at, tracks}>} o.names  track names for a recording
 * @param {((start, prompt) => Promise<{path}|{cancelled}|{error}>)|null} o.chooseFolder  the system's folder window
 * @param {(req) => boolean} o.canChoose  may this request open the folder window (a page on this computer)
 * @param {boolean} o.standalone  the desktop app (no console): the page words some things differently
 */
export function createSplitService({ store, broadcast = () => {}, names, chooseFolder = null, canChoose = () => false, standalone = false }) {
  const splitJobs = new SplitJobs({ store, onChange: (v) => broadcast('split', v) });
  const joinJobs = new JoinJobs({ onChange: (v) => broadcast('join', v), translate: translator });
  const cardRoots = () => (process.env.PATCHBOOK_CARD_ROOTS ? process.env.PATCHBOOK_CARD_ROOTS.split(path.delimiter) : defaultRoots());
  const splitDir = () => store.data.settings.splitDir || defaultSplitDir();

  // Folders of split tracks that can be joined: the ones in the save folder, and the ones splits went to.
  function joinFolders() {
    const dirs = new Set();
    const dest = splitDir();
    try { for (const n of fs.readdirSync(dest)) if (!n.startsWith('.') && fs.statSync(path.join(dest, n)).isDirectory()) dirs.add(path.join(dest, n)); } catch {}
    for (const l of store.data.splitLog ?? []) if (l.outDir && fs.existsSync(l.outDir)) dirs.add(l.outDir);
    return [...dirs].map((dir) => ({ dir, tracks: folderTracks(dir) })).filter((x) => x.tracks.length)
      .sort((a, b) => b.dir.localeCompare(a.dir, undefined, { numeric: true }));
  }

  // Where split tracks may be written: a folder on this computer or another disk, never on the card itself.
  function destProblem(dest, cards) {
    if (!dest || !path.isAbsolute(dest)) return 'Type the full path of a folder on this computer, like {example}.';
    const d = path.resolve(dest);
    if (!onThisComputer(d)) return 'Choose a folder inside your home folder ({home}) or on another disk.';
    const on = cards.find((c) => onCard(d, c.path));
    if (on) return on.kind === 'stick' ? 'That folder is on the USB stick itself. Choose one on the computer.' : 'That folder is on the card itself. Choose one on the computer.';
    try { if (fs.existsSync(d) && !fs.statSync(d).isDirectory()) return 'That is a file, not a folder.'; } catch {}
    return null;
  }

  // Where recordings come from: WING-LIVE cards in the reader and USB sticks from the WING's USB
  // recorder (found by themselves), and folders on the computer where their files were already copied
  // (added on the page, settings.splitSources). Cards and sticks are read only, and copied first.
  function removable() {
    const roots = cardRoots();
    const cards = findCards(roots).map((c) => ({ ...c, kind: 'card' }));
    // PATCHBOOK_CARD_ROOTS is for tests, whose pretend sticks are folders, not disks.
    return [...cards, ...findSticks(roots, cards.map((c) => c.path), { anyFolder: !!process.env.PATCHBOOK_CARD_ROOTS }).map((c) => ({ ...c, kind: 'stick' }))];
  }
  function splitSources() {
    const disks = removable();
    const folders = (store.data.settings.splitSources ?? []).filter((p) => !disks.some((c) => c.path === p))
      .map((p) => ({ path: p, name: path.basename(p) || p, kind: 'folder', missing: !fs.existsSync(p) }));
    return [...disks, ...folders];
  }

  function sourceProblem(dir) {
    if (!dir || !path.isAbsolute(dir)) return 'Type the full path of a folder on this computer, like {example}.';
    const d = path.resolve(dir);
    if (!onThisComputer(d)) return 'Choose a folder inside your home folder ({home}) or on another disk.';
    try { if (!fs.statSync(d).isDirectory()) return 'That is a file, not a folder.'; } catch { return 'That folder doesn’t exist.'; }
    if (!recordingsIn(d).length) return 'No WING recordings in that folder. Choose the folder with the files copied from the card (X_LIVE, or the recording folders inside it) or from the USB stick.';
    return null;
  }

  function findSession(sourcePath, id) {
    const card = splitSources().find((c) => c.path === sourcePath && !c.missing);
    if (!card || typeof id !== 'string') return null;
    const ref = recordingsIn(card.path).find((x) => x.id === id);
    if (!ref) return null;
    try { return { card, session: readRecording(card.path, ref) }; } catch (err) { return { card, error: err.message }; }
  }

  function addSource(d) {
    const list = (store.data.settings.splitSources ??= []);
    if (!list.includes(d)) list.push(d);
    store.save();
  }

  /** Answers a Split/Join route. Returns false when `route` isn't one of them. */
  async function handle(route, req, res, url, t) {
    const srcExample = { example: path.join(os.homedir(), 'Music'), home: os.homedir() };
    const destExample = { example: defaultSplitDir(), home: os.homedir() };

    if (route === 'GET /api/split') {
      const log = store.data.splitLog ?? [];
      const sp = splitJobs.speeds;
      return json(res, 200, {
        dest: splitDir(), free: freeSpace(splitDir()), canEject: canEject(), canChoose: !!chooseFolder && canChoose(req), standalone,
        sources: splitSources().map((c) => ({
          ...c,
          busy: splitJobs.busyWith(c.path),
          sessions: c.missing ? [] : listSessions(c.path).map((x) => x.error ? { id: x.id, error: x.error } : {
            id: x.id, recorder: x.recorder, file: x.recorder === 'usb' ? x.id : null, start: x.start, seconds: x.seconds, channels: x.channels, rate: x.rate, bits: x.bits, bytes: x.bytes,
            pieces: x.pieces.length, markers: x.markers.length, folder: sessionFolderName(x),
            queued: splitJobs.has(c.path, x.id),
            done: log.filter((l) => l.id === x.id && l.start === x.start && fs.existsSync(l.outDir)).map((l) => l.outDir)[0] ?? null,
            estimateS: Math.round(estimateSeconds(x.bytes, false, sp, c.kind !== 'folder')), estimateVerifyS: Math.round(estimateSeconds(x.bytes, true, sp, c.kind !== 'folder')),
          }),
        })),
        job: splitJobs.view(),
      });
    }

    if (route === 'GET /api/split/tracks') {
      const found = findSession(url.searchParams.get('card'), url.searchParams.get('id'));
      if (!found) return json(res, 404, { error: t('That recording isn’t on a card or USB stick in this computer any more.') });
      if (found.error) return json(res, 422, { error: found.error });
      const n = await names(found.session);
      const byTrack = new Map(n.tracks.map((x) => [x.track, x]));
      return json(res, 200, {
        from: n.from, at: n.at,
        tracks: Array.from({ length: found.session.channels }, (_, i) => {
          const x = byTrack.get(i + 1);
          return { track: i + 1, name: x?.name ?? '', off: !!x?.off, include: n.from === 'none' ? true : !!x && !x.off };
        }),
      });
    }

    if (route === 'POST /api/split') {
      if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: t('Send JSON.') });
      const body = await readBody(req);
      const found = findSession(String(body.card ?? ''), body.id);
      if (!found) return json(res, 404, { error: t('That recording isn’t on a card or USB stick in this computer any more.') });
      if (found.error) return json(res, 422, { error: found.error });
      if (splitJobs.has(found.card.path, found.session.id)) return json(res, 409, { error: t('That recording is already being split.') });
      const dest = path.resolve(str(body.dest ?? splitDir(), 1024).trim() || splitDir());
      const problem = destProblem(dest, removable());
      if (problem) return json(res, 400, { error: t(problem, destExample) });
      const tracks = (Array.isArray(body.tracks) ? body.tracks : [])
        .map((x) => ({ track: Number(x?.track), name: str(x?.name, 40).trim() }))
        .filter((x, i, all) => Number.isInteger(x.track) && x.track >= 1 && x.track <= found.session.channels && all.findIndex((y) => y.track === x.track) === i);
      if (!tracks.length) return json(res, 400, { error: t('Choose at least one track.') });
      // Room for the copy and the tracks of this one and of the ones already waiting.
      const copy = found.card.kind !== 'folder'; // files already on the computer are split where they are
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
      const problem = destProblem(dest, removable());
      if (problem) return json(res, 400, { error: t(problem, destExample) });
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
        store.save();
      } else {
        const d = path.resolve(str(body.add, 1024).trim() || '.');
        const problem = sourceProblem(str(body.add, 1024).trim() && d);
        if (problem) return json(res, 400, { error: t(problem, srcExample) });
        addSource(d);
      }
      return json(res, 200, { sources: store.data.settings.splitSources });
    }

    if (route === 'POST /api/split/choose-source') {
      if (!chooseFolder || !canChoose(req)) return json(res, 403, { error: t('The folder window only opens on the computer running Patchbook. Type the path instead.') });
      const pick = await chooseFolder(os.homedir(), t('Choose the folder with the files copied from the WING-LIVE card or the USB stick'));
      if (pick.cancelled) return json(res, 200, { cancelled: true });
      if (pick.error) return json(res, 500, { error: t('Couldn’t open the folder window: {why}', { why: pick.error }) });
      const problem = sourceProblem(pick.path);
      if (problem) return json(res, 400, { error: t(problem, srcExample) });
      addSource(pick.path);
      return json(res, 200, { added: pick.path });
    }

    if (route === 'POST /api/split/choose-dest') {
      if (!chooseFolder || !canChoose(req)) return json(res, 403, { error: t('The folder window only opens on the computer running Patchbook. Type the path instead.') });
      const now = splitDir();
      const pick = await chooseFolder(fs.existsSync(now) ? now : os.homedir(), t('Where should the split tracks be saved?'));
      if (pick.cancelled) return json(res, 200, { cancelled: true });
      if (pick.error) return json(res, 500, { error: t('Couldn’t open the folder window: {why}', { why: pick.error }) });
      const problem = destProblem(pick.path, removable());
      if (problem) return json(res, 400, { error: t(problem, destExample) });
      store.data.settings.splitDir = pick.path;
      store.save();
      return json(res, 200, { dest: pick.path, free: freeSpace(pick.path) });
    }

    // Ejects the card from the computer, so it can be pulled out safely. Never while a split reads it.
    if (route === 'POST /api/split/eject') {
      const body = await readBody(req);
      const card = removable().find((c) => c.path === String(body.card ?? ''));
      if (!card) return json(res, 404, { error: t('That card or USB stick isn’t in this computer any more.') });
      if (!canEject()) return json(res, 501, { error: t('Eject the card or stick from the computer’s file manager.') });
      // Also a split reading a folder on it that was added by hand.
      if ([splitJobs.current, ...splitJobs.queue].some((j) => j && isInside(j.card, card.path))) return json(res, 409, { error: t('A split is still reading this card or stick. Wait for it, or cancel it first.') });
      const why = await ejectCard(card.path);
      if (why) return json(res, 500, { error: t('The computer couldn’t eject it: {why}', { why }) });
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

    return false;
  }

  /** Is a split or join running (the desktop app asks before quitting)? */
  const busy = () => !!(splitJobs.current || splitJobs.queue.length || joinJobs.current);

  /** Stops everything (the desktop app is quitting): what was written so far is deleted, as with Cancel. */
  function cancelAll() {
    for (const j of [...splitJobs.queue]) splitJobs.cancel(j.key);
    if (splitJobs.current) splitJobs.cancel(splitJobs.current.key);
    if (joinJobs.current) joinJobs.cancel(joinJobs.current.key);
  }

  return { handle, splitJobs, joinJobs, busy, cancelAll };
}
