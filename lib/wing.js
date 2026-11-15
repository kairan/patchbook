// Read-only client for the Behringer WING OSC server (UDP 2223).
// Patchbook never writes console parameters: it only queries values and subscribes to change events.
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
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

/** Broadcast "WING?" on the LAN and collect replies for `ms` milliseconds. */
export function discover({ ms = 1500, extraHosts = [] } = {}) {
  return new Promise((resolve) => {
    const found = new Map();
    const sock = dgram.createSocket('udp4');
    sock.on('message', (buf, rinfo) => {
      const ident = parseIdent(buf.toString('ascii'));
      if (ident) found.set(rinfo.address, { ...ident, ip: rinfo.address });
    });
    sock.on('error', () => {});
    sock.bind(0, () => {
      sock.setBroadcast(true);
      const probe = Buffer.from('WING?');
      for (const host of ['255.255.255.255', ...extraHosts]) {
        sock.send(probe, DISCOVERY_PORT, host, () => {});
      }
    });
    setTimeout(() => { sock.close(); resolve([...found.values()]); }, ms);
  });
}
