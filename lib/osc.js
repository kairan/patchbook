// Minimal OSC 1.0 encoder/decoder (messages only — WING does not use bundles).

function padLen(n) { return (n + 3) & ~3; }

function encodeString(str) {
  const raw = Buffer.from(str, 'utf8');
  const buf = Buffer.alloc(padLen(raw.length + 1));
  raw.copy(buf);
  return buf;
}

export function encode(address, args = []) {
  const parts = [encodeString(address), encodeString(',' + args.map(a => a.type).join(''))];
  for (const { type, value } of args) {
    if (type === 's') parts.push(encodeString(String(value)));
    else if (type === 'i') { const b = Buffer.alloc(4); b.writeInt32BE(value); parts.push(b); }
    else if (type === 'f') { const b = Buffer.alloc(4); b.writeFloatBE(value); parts.push(b); }
    else throw new Error(`Unsupported OSC type ${type}`);
  }
  return Buffer.concat(parts);
}

function readString(buf, offset) {
  let end = buf.indexOf(0, offset);
  if (end === -1) end = buf.length;
  return { value: buf.toString('utf8', offset, end), next: padLen(end + 1) };
}

export function decode(buf) {
  const addr = readString(buf, 0);
  const msg = { address: addr.value, types: '', args: [] };
  let off = addr.next;
  if (off >= buf.length || buf[off] !== 0x2c /* ',' */) return msg;
  const tags = readString(buf, off);
  off = tags.next;
  msg.types = tags.value.slice(1);
  for (const t of msg.types) {
    if (t === 's') { const s = readString(buf, off); msg.args.push(s.value); off = s.next; }
    else if (t === 'i') { msg.args.push(buf.readInt32BE(off)); off += 4; }
    else if (t === 'f') { msg.args.push(buf.readFloatBE(off)); off += 4; }
    else if (t === 'b') { const n = buf.readInt32BE(off); msg.args.push(buf.subarray(off + 4, off + 4 + n)); off += padLen(4 + n); }
    else break;
  }
  return msg;
}

// WING answers queries as ",s" (string/enum), ",sff" (text, 0..1 raw, float) or ",sfi" (text, raw, int).
// Subscription events from /*S arrive as a single native-typed argument.
export function nativeValue(msg) {
  if (!msg || msg.args.length === 0) return null;
  // Integer params come back as "sfi": display string, normalized float, 0-based index.
  // The string is the real (1-based) value, e.g. ["11", 0.158, 10] for input 11.
  if (msg.types === 'sfi' && msg.args[0] !== '' && Number.isFinite(Number(msg.args[0]))) return Number(msg.args[0]);
  if (msg.args.length >= 3) return msg.args[2];
  return msg.args[0];
}
