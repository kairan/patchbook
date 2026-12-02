// Client for the Behringer WING OSC server (UDP 2223): queries values and subscribes to change events.
// Only apps/server/src/fixes.js and recorder.js send writes, after the user confirms them in the UI.
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { encode, decode, nativeValue } from './osc.js';

export const OSC_PORT = 2223;
export const DISCOVERY_PORT = 2222;

export class WingClient extends EventEmitter {
  constructor() {
    super();
    this.host = null;
    this.pending = new Map(); // address -> [{ resolve, timer }]
    this.subTimer = null;
    this.socket = dgram.createSocket('udp4');
    this.socket.on('message', (buf) => this.#onMessage(buf));
    this.socket.on('error', (err) => this.emit('error', err));
  }

  start() {
    return new Promise((resolve) => this.socket.bind(0, resolve));
  }

  setHost(host) {
    this.host = host || null;
  }

  send(address, args = []) {
    if (!this.host) return;
    this.socket.send(encode(address, args), OSC_PORT, this.host);
  }

  #queryOnce(address, timeout) {
    return new Promise((resolve) => {
      const entry = { resolve, timer: null };
      entry.timer = setTimeout(() => {
        const list = this.pending.get(address);
        if (list) {
          list.splice(list.indexOf(entry), 1);
          if (!list.length) this.pending.delete(address);
        }
        resolve(null);
      }, timeout);
      if (!this.pending.has(address)) this.pending.set(address, []);
      this.pending.get(address).push(entry);
      this.send(address);
    });
  }

  /** Query one leaf parameter. Resolves to the decoded message, or null if WING did not answer. */
  async query(address, { timeout = 400, retries = 2 } = {}) {
    if (!this.host) return null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const msg = await this.#queryOnce(address, timeout);
      if (msg) return msg;
    }
    return null;
  }

  async value(address, opts) {
    return nativeValue(await this.query(address, opts));
  }

  /** Query many addresses with bounded concurrency. Returns { address: nativeValue|null }. */
  async values(addresses, concurrency = 16) {
    const out = {};
    let i = 0;
    const worker = async () => {
      while (i < addresses.length) {
        const addr = addresses[i++];
        out[addr] = await this.value(addr);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, addresses.length) }, worker));
    return out;
  }

  /** Console identity: { ip, name, model, serial, firmware } or null. */
  async info() {
    const msg = await this.query('/?', { timeout: 600, retries: 1 });
    if (!msg || typeof msg.args[0] !== 'string') return null;
    return parseIdent(msg.args[0]);
  }

  /** Subscribe to change events (/*S). WING allows one OSC subscriber and drops it after 10 s. */
  startSubscription() {
    this.stopSubscription();
    const renew = () => this.send('/*S');
    renew();
    this.subTimer = setInterval(renew, 8000);
  }

  stopSubscription() {
    clearInterval(this.subTimer);
    this.subTimer = null;
  }

  #onMessage(buf) {
    let msg;
    try { msg = decode(buf); } catch { return; }
    // Firmware 3.x answers the "/?" identity query with address "/*".
    const key = msg.address === '/*' && this.pending.has('/?') ? '/?' : msg.address;
    const list = this.pending.get(key);
    if (list && list.length) {
      const entry = list.shift();
      if (!list.length) this.pending.delete(key);
      clearTimeout(entry.timer);
      entry.resolve(msg);
      return;
    }
    this.emit('event', msg.address, nativeValue(msg));
  }

  close() {
    this.stopSubscription();
    this.socket.close();
  }
}

export function parseIdent(str) {
  const [tag, ip, name, model, serial, firmware] = str.split(',');
  if (tag !== 'WING') return null;
  return { ip, name, model, serial, firmware };
}

// ---- finding the console on the network ---------------------------------------
const ipToInt = (ip) => ip.split('.').reduce((a, b) => ((a << 8) | Number(b)) >>> 0, 0);
const intToIp = (n) => [24, 16, 8, 0].map((sh) => (n >>> sh) & 255).join('.');

/**
 * Where to send "WING?": every network this computer is on, not just the main one.
 * A Mac on Wi-Fi with the WING on an Ethernet cable (169.254.x.x) only reaches the cable
 * through that network's own broadcast address. Small networks (up to /22) are also asked
 * host by host, for Wi-Fi routers that drop broadcasts.
 */
export function probeTargets(interfaces = os.networkInterfaces()) {
  const broadcasts = new Set(['255.255.255.255']);
  const hosts = new Set();
  for (const list of Object.values(interfaces)) {
    for (const a of list ?? []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || !a.netmask) continue;
      const ip = ipToInt(a.address);
      const mask = ipToInt(a.netmask);
      const net = (ip & mask) >>> 0;
      const size = (~mask >>> 0) + 1;
      if (size > 2) broadcasts.add(intToIp((net | ~mask) >>> 0)); // skip point-to-point links (VPNs)
      if (size > 2 && size <= 1024) for (let h = 1; h < size - 1; h++) if (net + h !== ip) hosts.add(intToIp(net + h));
    }
  }
  return { broadcasts: [...broadcasts], hosts: [...hosts] };
}

/**
 * Which console to connect to by itself after a search: the remembered one (by serial number), or,
 * when none is remembered yet, the only WING found. Never a different console than the remembered one.
 */
export function pickWing(found, serial) {
  return serial ? found.find((w) => w.serial === serial) ?? null : found.length === 1 ? found[0] : null;
}

/**
 * Asks every WING on the networks this computer is on to answer, for `ms` milliseconds.
 * `scan` false sends only the broadcasts (and `extraHosts`), not one packet per address.
 */
export function discover({ ms = 2000, extraHosts = [], scan = true } = {}) {
  return new Promise((resolve) => {
    const found = new Map();
    const sock = dgram.createSocket('udp4');
    const probe = Buffer.from('WING?');
    const timers = [];
    sock.on('message', (buf, rinfo) => {
      const ident = parseIdent(buf.toString('ascii'));
      if (ident) found.set(rinfo.address, { ...ident, ip: rinfo.address });
    });
    sock.on('error', () => {});
    sock.bind(0, () => {
      sock.setBroadcast(true);
      const { broadcasts, hosts } = probeTargets();
      const send = (host) => sock.send(probe, DISCOVERY_PORT, host, () => {});
      // Broadcasts three times (UDP can drop a packet), then each host of the small networks,
      // a few dozen at a time so the network buffer doesn't overflow.
      for (const delay of [0, 500, 1000]) timers.push(setTimeout(() => [...broadcasts, ...extraHosts].forEach(send), delay));
      for (let i = 0; scan && i < hosts.length; i += 64) timers.push(setTimeout(() => hosts.slice(i, i + 64).forEach(send), 50 + i / 4));
    });
    setTimeout(() => { timers.forEach(clearTimeout); sock.close(); resolve([...found.values()]); }, ms);
  });
}
