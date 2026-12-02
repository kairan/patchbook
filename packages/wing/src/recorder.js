// The WING's own recorders, read only: the WING-LIVE card (two SD cards, up to 64 tracks), the USB
// stick recorder (up to 4 tracks), and what goes to the computer over USB audio. Pressing their
// buttons is apps/server/src/recorder.js; nothing here sends anything to the console.
//
// OSC paths: "WING Remote Protocols" (Maillot), Cards Settings and USB Player/Recorder pages.
import { sourceKey, outputStrip, outputSourceLabel, fmtDuration, stateText } from '#model/labels.js';
import { mixModel } from '#model/mix.js';
import { translator } from '#i18n/i18n.js';
import { range } from './patch.js';

export { stateText };

const EN = translator('en');

export const CARD_TRACKS = 64;
export const STICK_TRACKS = 4;

export const CARD = '/cards/wlive';
const cardStat = (n) => ['state', 'etime', 'sdfree', 'sdsize', 'sdstate', 'sessions', 'markers', 'errormessage'].map((f) => `${CARD}/${n}/$stat/${f}`);

/** Values that change while recording (read every couple of seconds while the tab is open). */
export function statusAddresses() {
  return [
    '/cards/$type', `${CARD}/sdlink`, `${CARD}/autoin`, `${CARD}/auto_rec`, `${CARD}/auto_stop`,
    ...[1, 2].flatMap((n) => [...cardStat(n), `${CARD}/${n}/cfg/rectracks`]),
    '/rec/$actstate', '/rec/$actfile', '/rec/path', '/rec/resolution', '/rec/channels', '/rec/$time',
  ];
}

/** What each recorder track is fed from (output routing groups CRD and REC). */
export function routingAddresses() {
  return [
    ...range(CARD_TRACKS).flatMap((n) => [`/io/out/CRD/${n}/grp`, `/io/out/CRD/${n}/in`]),
    ...range(STICK_TRACKS).flatMap((n) => [`/io/out/REC/${n}/grp`, `/io/out/REC/${n}/in`]),
  ];
}

export const recorderAddresses = () => [...statusAddresses(), ...routingAddresses()];

/** Reads the recorders. `routing` false skips the 136 routing values (reuse the last ones). */
export async function readRecorder(wing, { routing = true } = {}) {
  const addrs = routing ? recorderAddresses() : statusAddresses();
  return { at: new Date().toISOString(), v: await wing.values(addrs, 32), routing };
}

// ---- model: what the tab shows -----------------------------------------------------
// Times: $stat/sdfree is in ms (checked on a WING, firmware 3.1.1: the console's own display matches);
// $stat/etime is taken as ms too.
// /rec/$time has no range in the doc; like the USB player's position (0..35,999) it is taken as seconds.
const num = (x) => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));

function trackSource(grp, n, snap, mix) {
  const port = snap?.stageboxPort ?? 'A';
  const src = { grp: grp ?? 'OFF', in: num(n) };
  if (src.grp === 'OFF' || !src.in) return { src, label: 'Off', name: '', off: true };
  const strip = outputStrip(src.grp, src.in);
  if (strip) {
    const list = { bus: mix?.buses, main: mix?.mains, mtx: mix?.matrices }[strip.kind];
    return { src, label: outputSourceLabel(src.grp, src.in, port), name: list?.[strip.n - 1]?.name ?? '', strip };
  }
  const label = outputSourceLabel(src.grp, src.in, port);
  if (src.grp === port && mix) {
    const jack = mix.stagebox.inputs[src.in - 1];
    const feeds = jack?.feeds ?? [];
    return { src, label, name: jack?.name ?? '', feeds: feeds.map((f) => `${f.label} ${f.name}`.trim()), empty: !feeds.length && !jack?.name };
  }
  return { src, label, name: snap?.sources?.[sourceKey(src.grp, src.in)]?.name ?? '' };
}

// The mix only changes when a sync replaces the snapshot; polls every 2 s reuse it.
const mixes = new WeakMap();
function mixOf(snap) {
  if (!snap?.buses) return null;
  if (!mixes.has(snap)) mixes.set(snap, mixModel(snap));
  return mixes.get(snap);
}

/**
 * Turns raw values into what the Recording tab shows, with warnings to read before a service.
 * `routingV` is the last full read (routing changes rarely); `snap` gives names for the sources.
 */
export function recorderModel(statusV, routingV, snap, t = EN) {
  const v = { ...routingV, ...statusV };
  const mix = mixOf(snap);
  const hasCard = v['/cards/$type'] === 'WLIVE';
  const linked = v[`${CARD}/sdlink`] === 'PAR';
  const autoIn = v[`${CARD}/autoin`] ?? null;
  const autoSwitch = (when) => (autoIn !== 'OFF' ? v[`${CARD}/auto_${when}`] ?? null : 'KEEP');
  const inputRisk = cardInputRisk(v);

  const cards = [1, 2].map((n) => {
    const g = (f) => v[`${CARD}/${n}/$stat/${f}`];
    const tracks = num(v[`${CARD}/${n}/cfg/rectracks`]) ?? 32;
    const first = (n - 1) * 32;
    return {
      n,
      state: g('state') ?? null, // STOP, PPAUSE, PLAY, REC
      sd: g('sdstate') ?? null, // NONE, READY, PROTECT, ERASE, ERROR
      sizeGb: num(g('sdsize')),
      elapsedMs: num(g('etime')),
      freeMs: num(g('sdfree')),
      sessions: num(g('sessions')),
      markers: num(g('markers')),
      error: g('errormessage') || '',
      tracks,
      // Card 1 records outputs CRD 1-32, card 2 records CRD 33-64.
      sources: range(32).map((i) => ({ track: i, out: first + i, recorded: i <= tracks, ...trackSource(v[`/io/out/CRD/${first + i}/grp`], v[`/io/out/CRD/${first + i}/in`], snap, mix) })),
    };
  });

  const stickTracks = num(v['/rec/channels']) ?? 2;
  const stick = {
    state: v['/rec/$actstate'] ?? null, // STOP, REC, PAUSE, ERROR
    file: v['/rec/$actfile'] || '',
    path: v['/rec/path'] || '',
    resolution: v['/rec/resolution'] ?? null,
    tracks: stickTracks,
    elapsedS: num(v['/rec/$time']),
    sources: range(STICK_TRACKS).map((i) => ({ track: i, recorded: i <= stickTracks, ...trackSource(v[`/io/out/REC/${i}/grp`], v[`/io/out/REC/${i}/in`], snap, mix) })),
  };

  // USB audio to the computer comes from the last sync (outputs USB 1-48).
  const usb = (snap?.outputs ?? []).filter((o) => o.grp === 'USB').map((o) => ({ track: o.n, ...trackSource(o.src.grp, o.src.in, snap, mix) }));

  const warnings = [];
  const isMain = (s) => s.strip?.kind === 'main';
  if (!hasCard) warnings.push({ level: 'info', text: v['/cards/$type'] ? t('The expansion slot has a {card} card, not WING-LIVE, so there is no SD recorder.', { card: v['/cards/$type'] }) : t('The console didn’t report a WING-LIVE card.') });
  for (const c of hasCard ? cards : []) {
    const name = t('SD card {n}', { n: c.n });
    if (c.n === 2 && !linked && c.sd === 'NONE') continue; // a second card is optional
    if (c.sd === 'NONE') warnings.push({ level: 'warn', text: t('{card}: no card in the slot.', { card: name }) });
    if (c.sd === 'PROTECT') warnings.push({ level: 'warn', text: t('{card} is write-protected (the little lock switch on the card).', { card: name }) });
    if (c.sd === 'ERROR') warnings.push({ level: 'warn', text: t('{card} has an error{detail}. Try formatting it on the computer as FAT32 (32 kB clusters).', { card: name, detail: c.error ? `: ${c.error}` : '' }) });
    if (c.sd !== 'READY') continue;
    if (c.freeMs != null && c.freeMs < 2 * 3600e3) warnings.push({ level: c.freeMs < 3600e3 ? 'warn' : 'info', text: t('{card}: about {time} of recording left. Copy old sessions to a computer and delete them.', { card: name, time: fmtDuration(c.freeMs) }) });
    const rec = c.sources.filter((s) => s.recorded);
    const off = rec.filter((s) => s.off).map((s) => s.track);
    const empty = rec.filter((s) => s.empty).map((s) => s.track);
    if (off.length === rec.length) warnings.push({ level: 'warn', routing: true, text: t('{card}: no track has a source. Set them under Routing → Outputs → WLIVE REC.', { card: name }) });
    else if (off.length) warnings.push({ level: 'info', routing: true, text: t('{card}: tracks {list} have no source and will be silent.', { card: name, list: listNums(off) }) });
    if (empty.length) warnings.push({ level: 'info', routing: true, text: t('{card}: tracks {list} record S32 inputs that nothing is plugged into. They could record the main mix instead.', { card: name, list: listNums(empty) }) });
  }
  // Only cards with a ready SD card record anything (card 2 empty or missing records nothing).
  const recording = cards.filter((c) => c.sd === 'READY').flatMap((c) => c.sources.filter((s) => s.recorded && !s.off));
  if (hasCard && cards[0].sd === 'READY' && recording.length && !recording.some(isMain)) {
    warnings.push({ level: 'info', routing: true, text: t('The SD recording has the separate inputs but not the main mix (what the PA played).') });
  }
  if (hasCard && inputRisk) warnings.push({ level: 'warn', text: inputRiskText(inputRisk, t) });
  if (stick.state === 'ERROR') warnings.push({ level: 'warn', text: t('USB stick recorder: error. Is a stick plugged into the front USB port, formatted FAT32?') });
  if (stick.sources.filter((s) => s.recorded).every((s) => s.off)) warnings.push({ level: 'info', routing: true, text: t('USB stick recorder: no track has a source (Routing → Outputs → RECORDER).') });

  return { at: statusV.at ?? null, hasCard, linked, autoIn, autoRec: autoSwitch('rec'), autoStop: autoSwitch('stop'), cardBlocked: !!inputRisk, cards, stick, usb, warnings };
}

/**
 * Whether pressing Record/Stop on the card could switch channel inputs (WING-LIVE auto input), which
 * would change the live sound: 'ALT' (to their ALT inputs), 'MAIN' (back to their main inputs, which
 * changes any channel running on its ALT input), 'UNKNOWN' (a setting didn't answer or has a value
 * Patchbook doesn't know), or null when nothing switches (auto input off, or KEEP for both).
 * Used by both the page (warning, buttons) and the server (refusal), so they always agree.
 */
export function cardInputRisk(v) {
  if (v[`${CARD}/autoin`] === 'OFF') return null;
  const when = [v[`${CARD}/auto_rec`], v[`${CARD}/auto_stop`]];
  if (when.includes('ALT')) return 'ALT';
  if (when.every((w) => w === 'KEEP')) return null; // whatever autoin is
  if (when.every((w) => w === 'KEEP' || w === 'MAIN')) return 'MAIN';
  return 'UNKNOWN';
}

/** The one text for a cardInputRisk, shown as a warning on the page and as the server's refusal. */
export function inputRiskText(risk, t = EN) {
  return t({
    ALT: 'The card is set to switch the channels to their ALT inputs when recording starts or stops. That changes the live sound. Patchbook won’t press Record/Stop on the card until this is set back on the desk (WING-LIVE settings).',
    MAIN: 'The card is set to put every channel back on its main input when recording starts or stops (WING-LIVE auto input). If any channel is on its ALT input, that changes the live sound. Patchbook won’t press Record/Stop on the card until this is set to KEEP on the desk (WING-LIVE settings).',
    UNKNOWN: 'Patchbook couldn’t read (or doesn’t recognise) the WING-LIVE auto input setting, so it won’t press Record/Stop on the card (it might switch channels to their ALT inputs). Press “Read again”, or check the setting on the desk.',
  }[risk]);
}

function listNums(nums) {
  const out = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    out.push(j > i ? `${nums[i]}–${nums[j]}` : String(nums[i]));
    i = j;
  }
  return out.join(', ');
}
