// Minimal zip reader (stored and deflated entries), so plugin uploads need no new
// dependency. Refuses encrypted, zip64 and symlink entries.
const zlib = require("zlib");
const MAX_TOTAL = 300 * 1024 * 1024, MAX_ENTRIES = 20000;

function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("That file is not a zip");
  const count = buf.readUInt16LE(eocd + 10), cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error("Zip64 files are not supported");
  if (count > MAX_ENTRIES) throw new Error("Too many files in the zip");
  const entries = []; let p = cdOffset, total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Damaged zip (central directory)");
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const madeBy = buf.readUInt16LE(p + 4) >> 8, attrs = buf.readUInt32LE(p + 38), local = buf.readUInt32LE(p + 42);
    const name = buf.toString(flags & 0x800 ? "utf8" : "latin1", p + 46, p + 46 + nameLen).replace(/\\/g, "/");
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 1) throw new Error("Encrypted zips are not supported");
    if (madeBy === 3 && ((attrs >>> 16) & 0o170000) === 0o120000) throw new Error(`Links are not allowed in plugin zips (${name})`);
    total += usize; if (total > MAX_TOTAL) throw new Error("The zip unpacks to more than 300 MB");
    const isDir = name.endsWith("/");
    entries.push({ name, isDir, data() {
      if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("Damaged zip (local header)");
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(start, start + csize);
      if (method === 0) return raw;
      if (method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) });
      throw new Error(`Unsupported compression in ${name}`);
    } });
  }
  return entries;
}
module.exports = { readZip };
