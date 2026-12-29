// Reads schematics: Litematica (.litematic), Sponge / WorldEdit (.schem) and vanilla structure
// blocks (.nbt). All are gzipped NBT. The result is a Blueprint. Entities (item frames, armor
// stands, mobs) and what is inside chests are left out.
const zlib = require("zlib");
const nbt = require("prismarine-nbt");
const { Blueprint, MAX_CELLS } = require("./blueprint");
const bad = msg => Object.assign(new Error(msg), { status: 400 });
const MAX_FILE = 128 * 1024 * 1024;

function read(buffer, fileName = "") {
  let raw = buffer;
  try { if (raw[0] === 0x1f && raw[1] === 0x8b) raw = zlib.gunzipSync(raw, { maxOutputLength: MAX_FILE }); }
  catch { throw bad("That file can't be unpacked (damaged, or far too big)"); }
  let root; try { root = nbt.parseUncompressed(raw, "big"); } catch { throw bad("That isn't a schematic this can read. Use a .litematic, .schem or .nbt file."); }
  let v = root.value; if (v.Schematic?.type === "compound") v = v.Schematic.value;
  let bp;
  if (v.Regions) bp = litematic(v);
  else if (v.Palette && v.BlockData || v.Blocks?.type === "compound") bp = sponge(v);
  else if (v.palette && v.blocks && v.size) bp = structure(v);
  else if (v.Blocks?.type === "byteArray") throw bad("That is the old .schematic format (Minecraft 1.12 and older). Open it in Litematica and save it as .litematic.");
  else throw bad("That file has no blocks this can read. Use a .litematic, .schem or .nbt file.");
  bp.label = String(v.Metadata?.value?.Name?.value || fileName.replace(/\.[^.]+$/, "") || "Schematic").slice(0, 60);
  if (!bp.count()) throw bad("That schematic is empty");
  return bp;
}
const stateOf = c => ({ name: String(c.Name.value).replace(/^minecraft:/, ""), props: Object.fromEntries(Object.entries(c.Properties?.value || {}).map(([k, p]) => [k, String(p.value)])) });
const longPair = l => Array.isArray(l) ? [l[0] >>> 0, l[1] >>> 0] : [Number((BigInt.asUintN(64, BigInt(l)) >> 32n)), Number(BigInt.asUintN(64, BigInt(l)) & 0xffffffffn)];

// Litematica packs palette numbers tightly into 64-bit longs; a number can cross into the next long.
function litematic(v) {
  const regions = Object.values(v.Regions.value).map(r => r.value).map(r => {
    const xyz = c => [c.value.x.value, c.value.y.value, c.value.z.value], pos = xyz(r.Position), size = xyz(r.Size);
    const lo = pos.map((p, i) => size[i] < 0 ? p + size[i] + 1 : p), dim = size.map(Math.abs);
    return { lo, dim, palette: r.BlockStatePalette.value.value.map(stateOf), longs: r.BlockStates.value };
  });
  const lo = [0, 1, 2].map(i => Math.min(...regions.map(r => r.lo[i]))), hi = [0, 1, 2].map(i => Math.max(...regions.map(r => r.lo[i] + r.dim[i])));
  const bp = new Blueprint(...hi.map((h, i) => h - lo[i]));
  for (const r of regions) {
    const codes = r.palette.map(p => bp.code(p.name === "structure_void" ? "any" : p.name, p.props)), bits = Math.max(2, 32 - Math.clz32(Math.max(1, r.palette.length - 1)));
    const words = new Uint32Array(r.longs.length * 2); r.longs.forEach((l, i) => { const [h, w] = longPair(l); words[i * 2] = w; words[i * 2 + 1] = h; });
    const total = r.dim[0] * r.dim[1] * r.dim[2]; if (total > MAX_CELLS) throw bad("That schematic is too big");
    if (words.length * 32 < total * bits) throw bad("That schematic is damaged (block data too short)");
    const mask = (2 ** bits) - 1;
    for (let i = 0; i < total; i++) {
      const bit = i * bits, w = Math.floor(bit / 32), s = bit % 32;
      let n = words[w] >>> s; if (s + bits > 32) n |= words[w + 1] << (32 - s);
      n = (n & mask) >>> 0; const code = codes[n] ?? 0;
      const y = Math.floor(i / (r.dim[0] * r.dim[2])), rest = i % (r.dim[0] * r.dim[2]), z = Math.floor(rest / r.dim[0]), x = rest % r.dim[0];
      const j = bp.at(x + r.lo[0] - lo[0], y + r.lo[1] - lo[1], z + r.lo[2] - lo[2]);
      if (code > 1 || !bp.cells[j]) bp.cells[j] = code;
    }
  }
  return bp;
}
function sponge(v) {
  const b = v.Blocks?.type === "compound" ? v.Blocks.value : v;   // version 3 keeps them one level down
  const u16 = n => n & 0xffff, bp = new Blueprint(u16(v.Width.value), u16(v.Height.value), u16(v.Length.value));
  const { parseState } = require("./blocks"), codes = [];
  for (const [k, n] of Object.entries(b.Palette.value)) { const s = parseState(k); codes[n.value] = s ? bp.code(s.name === "structure_void" ? "any" : s.name, s.props) : 0; }
  const data = (b.BlockData || b.Data).value; let i = 0;
  for (let c = 0; c < bp.cells.length; c++) {
    let n = 0, shift = 0, x; do { if (i >= data.length) throw bad("That schematic is damaged (block data too short)"); x = data[i++]; n |= (x & 127) << shift; shift += 7; } while (x & 128);
    bp.cells[c] = codes[n] ?? 0;
  }
  return bp;
}
function structure(v) {
  const list = c => c.value.value, [x, y, z] = list(v.size), bp = new Blueprint(x, y, z), codes = list(v.palette).map(stateOf).map(p => bp.code(p.name === "structure_void" ? "any" : p.name, p.props));
  for (const b of list(v.blocks)) { const [a, c, d] = list(b.pos); if (bp.inside(a, c, d)) bp.cells[bp.at(a, c, d)] = codes[b.state.value] ?? 0; }
  return bp;
}
module.exports = { read };
