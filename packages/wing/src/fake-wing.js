// A pretend WING for testing without the console. Answers the same OSC queries Patchbook sends,
// replies to "WING?" discovery, and pushes occasional fader/mute changes to the /*S subscriber.
// Run standalone with: node packages/wing/src/fake-wing.js   (then point Patchbook at 127.0.0.1)
import dgram from 'node:dgram';
import { encode, decode } from './osc.js';
import { WingClient } from './wing.js';

const S32 = [
  ['Pastor', 1], ['Worship Ld', 1], ['BV 1', 1], ['BV 2', 1], ['BV 3', 1], ['Choir L', 1], ['Choir R', 1], ['Pulpit', 1],
  ['Kick', 1], ['Snare', 1], ['Hi-Hat', 1], ['Tom 1', 1], ['Tom 2', 1], ['OH L', 1], ['OH R', 1], ['Bass DI', 1],
  ['Keys L', 1], ['Keys R', 1], ['AGtr DI', 1], ['EGtr', 0], ['Piano L', 1], ['Piano R', 1], ['Handheld 1', 0], ['Handheld 2', 0],
  ['Lapel 1', 0], ['Lapel 2', 0], ['', 0], ['', 0], ['', 0], ['', 0], ['Ambient L', 1], ['Ambient R', 1],
];
const COLORS = [9, 7, 7, 7, 7, 5, 5, 9, 2, 2, 2, 2, 2, 2, 2, 3, 12, 12, 8, 8, 12, 12, 10, 10, 10, 10, 1, 1, 1, 1, 4, 4];

function buildState() {
  const p = new Map();
  for (let n = 1; n <= 48; n++) {
    const [name, vph] = S32[n - 1] ?? ['', 0];
    p.set(`/io/in/A/${n}/name`, ['s', name]);
    p.set(`/io/in/A/${n}/vph`, ['i', vph]);
    p.set(`/io/in/A/${n}/g`, ['f', n <= 32 ? 20 + ((n * 7) % 25) : 0]);
    p.set(`/io/in/A/${n}/col`, ['i', COLORS[n - 1] ?? 1]);
  }
  for (let n = 1; n <= 8; n++) {
    p.set(`/io/in/LCL/${n}/name`, ['s', n === 1 ? 'Talkback' : '']);
    p.set(`/io/in/LCL/${n}/vph`, ['i', 0]);
    p.set(`/io/in/LCL/${n}/g`, ['f', 30]);
  }
  for (let n = 1; n <= 48; n++) p.set(`/io/in/USB/${n}/name`, ['s', n <= 2 ? ['Walk-in L', 'Walk-in R'][n - 1] : '']);
  for (let ch = 1; ch <= 40; ch++) {
    let grp = 'OFF', inp = 1, name = '', col = 1;
    if (ch <= 32 && S32[ch - 1][0]) { grp = 'A'; inp = ch; name = S32[ch - 1][0]; col = COLORS[ch - 1]; }
    else if (ch === 33 || ch === 34) { grp = 'USB'; inp = ch - 32; name = ['Walk-in L', 'Walk-in R'][ch - 33]; col = 6; }
    else if (ch === 35) { grp = 'LCL'; inp = 1; name = 'Talkback'; col = 11; }
    p.set(`/ch/${ch}/name`, ['s', name]);
    p.set(`/ch/${ch}/col`, ['i', col]);
    p.set(`/ch/${ch}/mute`, ['i', name ? 0 : 1]);
    p.set(`/ch/${ch}/fdr`, ['f', name ? -10 + ((ch * 3) % 10) : -144]);
    p.set(`/ch/${ch}/in/conn/grp`, ['s', grp]);
    p.set(`/ch/${ch}/in/conn/in`, ['i', inp]);
    p.set(`/ch/${ch}/in/conn/altgrp`, ['s', 'OFF']);
    p.set(`/ch/${ch}/in/conn/altin`, ['i', 1]);
  }
  // Keys L/R (S32 17/18) are one stereo source feeding channel 17.
  p.set('/io/in/A/17/mode', ['s', 'ST']);
  p.set('/io/in/A/18/mode', ['s', 'ST']);
  p.set('/ch/17/name', ['s', 'Keys']);
  p.set('/ch/18/name', ['s', '']);
  p.set('/ch/18/in/conn/grp', ['s', 'OFF']);
  p.set('/ch/18/fdr', ['f', -144]);
  // Walk-in music: USB 1/2 as one stereo source on channel 33.
  for (const n of [1, 2]) p.set(`/io/in/USB/${n}/mode`, ['s', 'ST']);
  p.set('/ch/33/name', ['s', 'Walk-in']);
  p.set('/ch/34/name', ['s', '']);
  p.set('/ch/34/in/conn/grp', ['s', 'OFF']);
  p.set('/ch/34/fdr', ['f', -144]);
  p.set('/aux/1/name', ['s', 'Laptop']);
  p.set('/aux/1/in/conn/grp', ['s', 'AUX']);
  p.set('/aux/1/fdr', ['f', -5]);

  // Monitor mixes, a vocal reverb, and the PA.
  const buses = ['Wedge Pastor', 'Wedge Band', 'IEM Drums', 'IEM Keys', 'IEM Vox 1', 'IEM Vox 2', '', '', '', '', '', 'Stream', 'Vocal Verb'];
  buses.forEach((name, i) => {
    const b = i + 1;
    p.set(`/bus/${b}/name`, ['s', name]);
    p.set(`/bus/${b}/fdr`, ['f', name ? 0 : -144]);
    p.set(`/bus/${b}/busmono`, ['i', b <= 6 ? 1 : 0]);
    if (b <= 6) p.set(`/io/out/A/${b}/grp`, ['s', 'BUS']), p.set(`/io/out/A/${b}/in`, ['i', 2 * b - 1]);
  });
  p.set('/bus/13/preins/on', ['i', 1]);
  p.set('/bus/13/preins/ins', ['s', 'FX1']);
  p.set('/bus/13/main/1/on', ['i', 1]);
  p.set('/bus/13/main/1/lvl', ['f', -6]);
  p.set('/fx/1/mdl', ['s', 'PLATE']);
  p.set('/fx/1/fxmix', ['i', 100]);
  p.set('/fx/2/mdl', ['s', 'HALL']);
  const sends = { 1: [[1, 0], [2, -5], [5, -12]], 2: [[2, -2], [5, -6], [13, -10]], 9: [[3, 0], [2, -15]], 10: [[3, -3]], 17: [[4, 0], [2, -8]] };
  for (const [ch, list] of Object.entries(sends)) {
    for (const [b, lvl] of list) {
      p.set(`/ch/${ch}/send/${b}/on`, ['i', 1]);
      p.set(`/ch/${ch}/send/${b}/lvl`, ['f', lvl]);
      p.set(`/ch/${ch}/send/${b}/mode`, ['s', b === 13 ? 'POST' : 'PRE']);
    }
  }
  for (let ch = 1; ch <= 26; ch++) for (const m of [1, 2]) p.set(`/ch/${ch}/main/${m}/on`, ['i', 1]), p.set(`/ch/${ch}/main/${m}/lvl`, ['f', 0]);
  const tags = (from, to, t) => { for (let ch = from; ch <= to; ch++) p.set(`/ch/${ch}/tags`, ['s', t]); };
  tags(1, 8, '#D1'); tags(9, 15, '#D4,#M3'); tags(16, 16, '#D2,#M1'); tags(17, 22, '#D3,#M2'); tags(23, 26, '#D5');
  ['PA', 'Sub', 'Stream', ''].forEach((name, i) => p.set(`/main/${i + 1}/name`, ['s', name]));
  p.set('/main/1/fdr', ['f', 0]);
  p.set('/main/2/fdr', ['f', -3]);
  p.set('/main/2/busmono', ['i', 1]);
  p.set('/main/2/dly/on', ['i', 1]);
  p.set('/main/2/dly/dly', ['f', 4.5]);
  for (const [n, grp, inp] of [[15, 'MAIN', 1], [16, 'MAIN', 2], [14, 'MAIN', 3]]) p.set(`/io/out/A/${n}/grp`, ['s', grp]), p.set(`/io/out/A/${n}/in`, ['i', inp]);
  ['Vocals', 'Band', 'Keys', 'Drums', 'Speech', '', '', '', '', '', '', '', '', '', '', 'PA'].forEach((name, i) => {
    p.set(`/dca/${i + 1}/name`, ['s', name]);
    if (name) p.set(`/dca/${i + 1}/fdr`, ['f', 0]);
  });
  ['Band', 'Keys', 'Drums'].forEach((name, i) => p.set(`/mgrp/${i + 1}/name`, ['s', name]));
  p.set('/mgrp/3/mute', ['i', 1]);
  // Recorders: the SD card takes the 32 S32 inputs, the USB stick the PA (Main 1 L/R).
  for (let n = 1; n <= 32; n++) p.set(`/io/out/CRD/${n}/grp`, ['s', 'A']), p.set(`/io/out/CRD/${n}/in`, ['i', n]);
  for (const n of [1, 2]) p.set(`/io/out/REC/${n}/grp`, ['s', 'MAIN']), p.set(`/io/out/REC/${n}/in`, ['i', n]);
  return p;
}

// The WING-LIVE card and USB stick recorder: answers their status and obeys Record/Pause/Stop/Marker.
// Seeded from an offline image when it has recorder values; nothing is ever really recorded.
function recorderSim(image) {
  const raw = (a) => image?.params?.[a]?.a;
  const str = (a, d) => (raw(a) ? String(raw(a)[0]) : d);
  const nb = (a, d) => (raw(a) ? Number(raw(a).length >= 3 ? raw(a)[2] : raw(a)[0]) : d);
  const C = '/cards/wlive';
  const sim = {
    type: str('/cards/$type', 'WLIVE'), sdlink: str(`${C}/sdlink`, 'IND'), autoin: str(`${C}/autoin`, 'OFF'),
    auto_rec: str(`${C}/auto_rec`, 'KEEP'), auto_stop: str(`${C}/auto_stop`, 'KEEP'),
    cards: [1, 2].map((n) => ({
      state: 'STOP', start: null, acc: 0,
      sd: str(`${C}/${n}/$stat/sdstate`, n === 1 ? 'READY' : 'NONE'),
      size: nb(`${C}/${n}/$stat/sdsize`, n === 1 ? 64 : 0),
      free: nb(`${C}/${n}/$stat/sdfree`, n === 1 ? 2.8 * 3600e3 : 0),
      sessions: nb(`${C}/${n}/$stat/sessions`, n === 1 ? 2 : 0), markers: 0,
      tracks: str(`${C}/${n}/cfg/rectracks`, '32'),
    })),
    stick: { state: 'STOP', start: null, acc: 0, file: '', path: str('/rec/path', '/RECORDINGS'), resolution: str('/rec/resolution', '24'), channels: str('/rec/channels', '2'), files: 0 },
  };
  const elapsed = (r) => r.acc + (r.state === 'REC' && r.start ? Date.now() - r.start : 0);
  const press = (r, cmd, paused) => {
    if (cmd === 'REC' && r.state !== 'REC') {
      if (r.state === 'STOP') { r.acc = 0; r.onNew?.(); }
      r.state = 'REC'; r.start = Date.now();
    } else if (cmd === paused && r.state === 'REC') { r.acc = elapsed(r); r.start = null; r.state = paused; }
    else if (cmd === 'STOP' && r.state !== 'STOP') { r.free = Math.max(0, (r.free ?? 0) - elapsed(r)); r.acc = 0; r.start = null; r.state = 'STOP'; }
  };
  sim.cards.forEach((c) => (c.onNew = () => { c.sessions++; c.markers = 0; }));
  sim.stick.onNew = () => { sim.stick.files++; sim.stick.file = `${sim.stick.path}/REC${String(sim.stick.files).padStart(3, '0')}.WAV`; };

  // Returns [type, value] for a query, or null if the address isn't a recorder one.
  sim.get = (a) => {
    if (a === '/cards/$type') return ['s', sim.type];
    let m = /^\/cards\/wlive\/(sdlink|autoin|auto_rec|auto_stop)$/.exec(a);
    if (m) return ['s', sim[m[1]]];
    m = /^\/cards\/wlive\/([12])\/(\$stat\/\w+|cfg\/rectracks)$/.exec(a);
    if (m) {
      const c = sim.cards[m[1] - 1];
      return {
        '$stat/state': ['s', c.state], '$stat/sdstate': ['s', c.sd], '$stat/sdsize': ['i', c.size],
        '$stat/etime': ['f', elapsed(c)], '$stat/sdfree': ['f', Math.max(0, c.free - elapsed(c))],
        '$stat/sessions': ['i', c.sessions], '$stat/markers': ['i', c.markers], '$stat/errormessage': ['s', ''],
        'cfg/rectracks': ['s', c.tracks],
      }[m[2]] ?? null;
    }
    const k = sim.stick;
    return { '/rec/$actstate': ['s', k.state], '/rec/$actfile': ['s', k.file], '/rec/path': ['s', k.path], '/rec/resolution': ['s', k.resolution],
      '/rec/channels': ['s', k.channels], '/rec/$time': ['f', elapsed(k) / 1000] }[a] ?? null;
  };
  // Handles a write; returns true if it was a recorder command.
  sim.set = (a, value) => {
    const m = /^\/cards\/wlive\/([12])\/\$ctl\/(control|setmarker)$/.exec(a);
    if (m) {
      const cards = sim.sdlink === 'PAR' ? sim.cards : [sim.cards[m[1] - 1]];
      for (const c of cards) {
        if (c.sd !== 'READY' && c.state === 'STOP') continue; // a session already open carries on
        if (m[2] === 'setmarker') { if (c.state === 'REC') c.markers++; }
        else if (['REC', 'PPAUSE', 'STOP'].includes(String(value))) press(c, String(value), 'PPAUSE');
      }
      return true;
    }
    if (a === '/rec/$action') { if (['REC', 'PAUSE', 'STOP'].includes(String(value))) press(sim.stick, String(value), 'PAUSE'); return true; }
    return /^\/(cards|rec)\//.test(a);
  };
  return sim;
}

// Anything Patchbook asks for that the demo didn't set gets the console's default.
function fallback(address) {
  if (!/^\/(ch|aux|bus|main|mtx|dca|mgrp|fx|io)\//.test(address)) return null;
  const leaf = address.slice(address.lastIndexOf('/') + 1);
  if (address.startsWith('/io/in/') && leaf === 'mode') return ['s', 'M'];
  if (address.endsWith('/dir/in')) return ['s', 'OFF'];
  if (/^[lh1-6][gfq]$/.test(leaf)) return ['f', leaf.endsWith('g') ? 0 : leaf.endsWith('q') ? 1 : 1000]; // EQ band gain/freq/Q
  switch (leaf) {
    case 'name': case 'tags': return ['s', ''];
    case 'grp': case 'altgrp': return ['s', 'OFF'];
    case 'ins': return ['s', 'NONE'];
    case 'mdl': return ['s', address.startsWith('/fx/') ? 'NONE' : 'COMP'];
    case 'mode': return ['s', 'PRE'];
    case 'fdr': case 'lvl': return ['f', -144];
    case 'dly': case 'g': case 'pan': return ['f', 0];
    case 'thr': return ['f', -40];
    case 'att': return ['f', 10];
    case 'rel': return ['f', 200];
    case 'ratio': return ['f', 3];
    case 'lcf': return ['f', 80];
    case 'fxmix': return ['i', 100];
    case 'in': case 'altin': case 'col': return ['i', 1];
    default: return ['i', 0];
  }
}

// WING query replies are ",s" for strings and ",sff"/",sfi" (text, 0..1 raw, native) for numbers.
// 'raw' params come from an offline image: the console's exact reply, replayed as-is.
function reply(address, [type, value]) {
  if (type === 'raw') return encode(address, value.a.map((v, i) => ({ type: value.t[i], value: v })));
  if (type === 's') return encode(address, [{ type: 's', value }]);
  const text = type === 'f' ? (value <= -144 ? '-oo' : value.toFixed(1)) : String(value);
  return encode(address, [{ type: 's', value: text }, { type: 'f', value: 0 }, { type, value }]);
}

const fmtFloat = (v) => (v <= -144 ? '-oo' : Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(2)}k` : v.toFixed(1));

/**
 * image: an offline image (apps/server/src/image.js) to replay instead of the demo console.
 * simulate: push random fader/mute moves to subscribers (the demo does; an offline copy shouldn't).
 */
export async function startFakeWing({ host = '0.0.0.0', name = 'Demo WING', image = null, simulate = !image } = {}) {
  const params = image ? new Map(Object.entries(image.params).map(([k, v]) => [k, ['raw', v]])) : buildState();
  if (image) name = `${image.console?.name ?? 'WING'} (offline copy)`;
  const clamps = new Map(); // address -> max value, to mimic a console that won't take some values
  const recorder = recorderSim(image);
  const c = image?.console;
  const ident = `WING,${host === '0.0.0.0' ? '127.0.0.1' : host},${name},${c?.model ?? 'ngc-full'},${c?.serial ?? 'DEMO0001'},${c?.firmware ?? '3.1.0'}`;
  let subscriber = null; // { port, address, until }

  const osc = dgram.createSocket('udp4');
  osc.on('message', (buf, rinfo) => {
    let msg;
    try { msg = decode(buf); } catch { return; }
    // Real firmware 3.x replies to "/?" with address "/*".
    if (msg.address === '/?') return osc.send(encode('/*',[{ type: 's', value: ident }]), rinfo.port, rinfo.address);
    if (msg.address === '/*S') { subscriber = { ...rinfo, until: Date.now() + 10000 }; return; }
    if (/^\/(cards|rec)\//.test(msg.address)) {
      if (msg.args.length) return void recorder.set(msg.address, msg.args[0]);
      const r = recorder.get(msg.address);
      if (r) osc.send(reply(msg.address, r), rinfo.port, rinfo.address);
      return;
    }
    // The demo has no "link to source": the desk shows the channel's own name and colour.
    const shown = /\/\$(name|col)$/.test(msg.address) ? params.get(msg.address.replace('/$', '/')) : null;
    const v = params.get(msg.address) ?? shown ?? fallback(msg.address);
    // A message with a value is a write (the real console doesn't echo it back).
    if (msg.args.length) {
      if (!v) return;
      const [type] = v;
      const raw = msg.args[0];
      if (type === 'raw') {
        // Keep the console's reply format; only the text and the native value change.
        const { t, a } = v[1];
        const num = Number(raw);
        const next = t === 's' ? [String(raw)] : t === 'sff' ? [fmtFloat(num), a[1], num] : [String(Math.round(num)), a[1], Math.round(num)];
        params.set(msg.address, ['raw', { t, a: next }]);
        return;
      }
      let value = type === 's' ? String(raw) : type === 'i' ? Math.round(Number(raw)) : Number(raw);
      if (clamps.has(msg.address)) value = Math.min(value, clamps.get(msg.address));
      params.set(msg.address, [type, value]);
      return;
    }
    if (v) osc.send(reply(msg.address, v), rinfo.port, rinfo.address);
  });

  const disc = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  disc.on('message', (buf, rinfo) => {
    if (buf.toString('ascii') === 'WING?') disc.send(Buffer.from(ident), rinfo.port, rinfo.address);
  });

  // Simulate an engineer moving things around.
  const timer = setInterval(() => {
    if (!simulate || !subscriber || Date.now() > subscriber.until) return;
    const ch = 1 + Math.floor(Math.random() * 26);
    if (Math.random() < 0.8) {
      const fdr = Math.max(-40, Math.min(5, params.get(`/ch/${ch}/fdr`)[1] + (Math.random() * 6 - 3)));
      params.set(`/ch/${ch}/fdr`, ['f', fdr]);
      osc.send(encode(`/ch/${ch}/fdr`, [{ type: 'f', value: fdr }]), subscriber.port, subscriber.address);
    } else {
      const mute = params.get(`/ch/${ch}/mute`)[1] ? 0 : 1;
      params.set(`/ch/${ch}/mute`, ['i', mute]);
      osc.send(encode(`/ch/${ch}/mute`, [{ type: 'i', value: mute }]), subscriber.port, subscriber.address);
    }
  }, 700);
  timer.unref();

  await Promise.all([
    new Promise((r) => osc.bind(2223, host, r)),
    new Promise((r) => disc.bind(2222, host, r)),
  ]);
  return { params, clamps, recorder, close: () => { clearInterval(timer); osc.close(); disc.close(); } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startFakeWing();
  console.log('Fake WING listening on UDP 2223 (OSC) and 2222 (discovery).');
}

/** For tests: a simulated console on 127.0.0.1 and a client already pointed at it. */
export async function fakeConsole(opts = {}) {
  const fake = await startFakeWing({ host: '127.0.0.1', ...opts });
  const wing = new WingClient();
  await wing.start();
  wing.setHost('127.0.0.1');
  return { fake, wing, close() { wing.close(); fake.close(); } };
}
