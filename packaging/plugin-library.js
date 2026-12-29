#!/usr/bin/env node
// Makes the plugin library: one zip per plugin and an index.json with versions and checksums.
//   node packaging/plugin-library.js <output folder>
// The same source gives the same zips, byte for byte, so anyone can check them against the source.
const fs = require("fs"), path = require("path"), zlib = require("zlib"), crypto = require("crypto");
const ROOT = path.resolve(__dirname, ".."), SKIP = /^(test|scripts|README\.md|node_modules|\..*)$/;

const crc = (() => { const t = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  return b => { let c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }; })();
function zip(files) {
  const body = [], dir = []; let at = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), z = zlib.deflateRawSync(data, { level: 9 }), h = Buffer.alloc(26);
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x0800, 2); h.writeUInt16LE(8, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(0x21, 8);   // 1980-01-01
    h.writeUInt32LE(crc(data), 10); h.writeUInt32LE(z.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22);
    body.push(Buffer.from("PK\x03\x04", "latin1"), h, n, z);
    const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10);
    dir.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), h, tail, n);
    at += 30 + n.length + z.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1"); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...body, d, end]);
}
function filesOf(dir, base) {
  return fs.readdirSync(dir, { withFileTypes: true }).filter(e => !SKIP.test(e.name)).sort((a, b) => a.name < b.name ? -1 : 1)
    .flatMap(e => e.isDirectory() ? filesOf(path.join(dir, e.name), `${base}/${e.name}`) : [[`${base}/${e.name}`, fs.readFileSync(path.join(dir, e.name))]]);
}
function build(out, pluginsDir = path.join(ROOT, "plugins")) {
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  // Texts and recommendations for the Get plugins page. A plugin without them is still added.
  const texts = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, "store/plugins.json"), "utf8")).plugins; } catch { return {}; } })();
  const titleOf = n => { try { return JSON.parse(fs.readFileSync(path.join(pluginsDir, n, "package.json"), "utf8")).torikbot?.title || n; } catch { return n; } };
  const plugins = fs.readdirSync(pluginsDir).filter(n => !n.startsWith(".") && fs.existsSync(path.join(pluginsDir, n, "index.js"))).sort().map(name => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pluginsDir, name, "package.json"), "utf8")), t = pkg.torikbot || {};
    const data = zip(filesOf(path.join(pluginsDir, name), name)), file = `${name}-${pkg.version}.zip`;
    fs.writeFileSync(path.join(out, file), data);
    return { name, title: t.title || name, version: pkg.version, description: pkg.description || "", needs: t.needs || [], worksWith: t.worksWith || [], without: t.without || {}, group: texts[name]?.group || "", summary: texts[name]?.summary || "", about: texts[name]?.about || "",
      recommends: Object.entries(texts[name]?.recommends || {}).filter(([n]) => fs.existsSync(path.join(pluginsDir, n, "index.js"))).map(([n, why]) => ({ name: n, title: titleOf(n), why })), file, sha256: crypto.createHash("sha256").update(data).digest("hex") };
  });
  fs.writeFileSync(path.join(out, "index.json"), JSON.stringify({ plugins }, null, 2) + "\n");
  return plugins;
}
module.exports = { build };
if (require.main === module) {
  if (!process.argv[2]) { console.error("Usage: node packaging/plugin-library.js <output folder>"); process.exit(1); }
  console.log(`${build(path.resolve(process.argv[2])).length} plugins in ${process.argv[2]}`);
}
