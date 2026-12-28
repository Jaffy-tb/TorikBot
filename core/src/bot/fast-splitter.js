"use strict";
// rc.94 (2026-12-27): minecraft-protocol's Splitter cuts each bot's incoming bytes into packets.
// After the last whole packet of a read it asks protodef's readVarInt for the next packet's
// length at the very end of the bytes, and readVarInt answers by throwing a PartialReadError, an
// Error that captures its stack trace twice. Nearly every network read ends on a packet boundary,
// so that was one thrown Error per read per bot: about 2.6% of TorikBot's CPU in the 12-26
// profiles. It also copied every read into a new buffer, even with nothing left over from the
// read before. This gives Splitter the same packets in the same order without either: the length
// is read without throwing, and a read is only copied when the last one left bytes over.
// TORIKBOT_FAST_SPLITTER=off in the environment keeps the library's own code.
const path = require("path");

const LEGACY_PING_PACKET_ID = 0xfe;

// protodef's readVarInt, step for step, without the throw: false where it throws.
// The answer goes in pv (value) and ps (size in bytes), so no object is made per packet.
let pv = 0, ps = 0;
function peekVarInt(buf, offset) {
  let result = 0, shift = 0, cursor = offset;
  for (;;) {
    if (cursor >= buf.length) return false;                // PartialReadError: wait for more bytes
    const byte = buf[cursor];
    result |= (byte & 0x7F) << shift;
    cursor++;
    if (!(byte & 0x80)) { pv = result; ps = cursor - offset; return true; }
    shift += 7;
    if (shift > 64) return false;                          // "varint is too big": also a PartialReadError
  }
}

function makeTransform(writeVarInt, sizeOfVarInt) {
  return function _transform(chunk, enc, cb) {
    const buf = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    this.buffer = buf;
    if (this.recognizeLegacyPing && buf[0] === LEGACY_PING_PACKET_ID) {
      // As the library does: the legacy server list ping has its own format.
      const header = Buffer.alloc(sizeOfVarInt(LEGACY_PING_PACKET_ID));
      writeVarInt(LEGACY_PING_PACKET_ID, header, 0);
      let payload = buf.slice(1);
      if (payload.length === 0) payload = Buffer.from("\0");
      this.push(Buffer.concat([header, payload]));
      return cb();
    }
    let offset = 0;
    while (peekVarInt(buf, offset) && buf.length >= offset + ps + pv) {
      const start = offset + ps, end = start + pv;
      offset = end;
      this.push(buf.slice(start, end));
    }
    this.buffer = offset ? buf.slice(offset) : buf;
    return cb();
  };
}

// Every copy of minecraft-protocol that is loaded or can be found from core and mineflayer.
function framingModules() {
  const out = new Set();
  const tryAdd = from => {
    try {
      const file = require.resolve("minecraft-protocol/src/transforms/framing.js", from ? { paths: [from] } : undefined);
      out.add(file);
    } catch {}
  };
  tryAdd(null);
  try { tryAdd(path.dirname(require.resolve("mineflayer/package.json"))); } catch {}
  for (const file of Object.keys(require.cache)) if (/[\\/]minecraft-protocol[\\/]src[\\/]transforms[\\/]framing\.js$/.test(file)) out.add(file);
  return [...out];
}

const stats = { patched: 0 };
function install({ env = process.env } = {}) {
  if (String(env.TORIKBOT_FAST_SPLITTER || "").toLowerCase() === "off") return 0;
  let n = 0;
  for (const file of framingModules()) {
    let framing, varint;
    try {
      framing = require(file);
      const protodef = require(require.resolve("protodef", { paths: [path.dirname(file)] }));
      varint = protodef.types.varint;
    } catch { continue; }
    if (!framing || typeof framing.createSplitter !== "function" || !Array.isArray(varint)) continue;
    const proto = Object.getPrototypeOf(framing.createSplitter());
    if (!proto || typeof proto._transform !== "function" || proto._transform.torikFast) continue;
    const fast = makeTransform(varint[1], varint[2]);
    fast.torikFast = true;
    fast.original = proto._transform;
    proto._transform = fast;
    n++;
  }
  stats.patched += n;
  return n;
}

module.exports = { install, stats, _peekVarInt: (buf, offset) => peekVarInt(buf, offset) ? { value: pv, size: ps } : null, _makeTransform: makeTransform };
