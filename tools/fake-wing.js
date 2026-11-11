// A pretend WING for testing without the console. Answers the same OSC queries Patchbook sends,
// replies to "WING?" discovery, and pushes occasional fader/mute changes to the /*S subscriber.
// Run standalone with: node tools/fake-wing.js   (then point Patchbook at 127.0.0.1)
import dgram from 'node:dgram';
import { encode, decode } from '../lib/osc.js';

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
  return p;
}

// WING query replies are ",s" for strings and ",sff"/",sfi" (text, 0..1 raw, native) for numbers.
function reply(address, [type, value]) {
  if (type === 's') return encode(address, [{ type: 's', value }]);
  const text = type === 'f' ? (value <= -144 ? '-oo' : value.toFixed(1)) : String(value);
  return encode(address, [{ type: 's', value: text }, { type: 'f', value: 0 }, { type, value }]);
}

export async function startFakeWing({ host = '0.0.0.0', name = 'Demo WING' } = {}) {
  const params = buildState();
  const ident = `WING,${host === '0.0.0.0' ? '127.0.0.1' : host},${name},ngc-full,DEMO0001,3.1.0`;
  let subscriber = null; // { port, address, until }

  const osc = dgram.createSocket('udp4');
  osc.on('message', (buf, rinfo) => {
    let msg;
    try { msg = decode(buf); } catch { return; }
    if (msg.address === '/?') return osc.send(encode('/?', [{ type: 's', value: ident }]), rinfo.port, rinfo.address);
    if (msg.address === '/*S') { subscriber = { ...rinfo, until: Date.now() + 10000 }; return; }
    const v = params.get(msg.address);
    if (v) osc.send(reply(msg.address, v), rinfo.port, rinfo.address);
  });

  const disc = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  disc.on('message', (buf, rinfo) => {
    if (buf.toString('ascii') === 'WING?') disc.send(Buffer.from(ident), rinfo.port, rinfo.address);
  });

  // Simulate an engineer moving things around.
  const timer = setInterval(() => {
    if (!subscriber || Date.now() > subscriber.until) return;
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
  return { params, close: () => { clearInterval(timer); osc.close(); disc.close(); } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startFakeWing();
  console.log('Fake WING listening on UDP 2223 (OSC) and 2222 (discovery).');
}
