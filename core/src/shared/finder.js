// Shared by several plugins (core/src/shared, via ctx.lib).
// Fast block search for the miner. Mineflayer's bot.findBlocks builds a full Block object
// (biome, light, block entity) for every one of the 4096 blocks of every chunk section it
// can't rule out, and it can't rule out sections made of ONE block (all air, all stone):
// those have no palette, so it reads them block by block. A 64-block X-ray search, repeated
// several times a second, then froze the whole TorikBot process for minutes (the owner's
// [freeze] trace: findBlocks -> blockAt -> getBlockLight).
// This reads state ids straight from the section data, skips sections whose palette (or
// single value) holds none of the wanted blocks, and never builds Block objects.
// rc.91 (2026-12-26): a section that can't be skipped is read straight from its packed bits
// (see scanPacked) instead of through data.get(i) and a Set lookup for each of its 4096 blocks.
// The gatherers' block search was 8% of all CPU in the 12-26 23:00 profile, nearly all of it in
// that loop.
const { Vec3 } = require("vec3");

function stateIds(bot, blockIds) {
  const set = new Set();
  for (const id of blockIds) {
    const b = bot.registry?.blocks?.[id];
    if (!b) continue;
    const lo = b.minStateId ?? b.defaultState, hi = b.maxStateId ?? lo;
    if (lo == null) continue;
    for (let s = lo; s <= hi; s++) set.add(s);
  }
  return set;
}

// ---- packed section reading (rc.91) ----
// A palette section keeps one small number per block (its palette index), packed into 64-bit
// longs stored as two 32-bit words (low word first), never split across longs: prismarine-chunk's
// BitArrayNoSpan. The wanted palette indices go into a table, then the words are read in order,
// so each block costs a shift, a mask and a table read. Every section read this way is first
// checked against data.get() at a few spots; if one ever differs (a prismarine-chunk update that
// packs blocks another way), the packed reading turns itself off for good and the search reads
// every block through data.get(), as before.
const packed = { on: true, sections: 0, slow: 0, mismatch: null };
const SPOTS = [0, 1, 15, 16, 255, 256, 1365, 2047, 2730, 4095];
function packedLayout(data) {
  const pal = data?.palette, ba = data?.data;
  if (!Array.isArray(pal) || !ba || !(ba.data instanceof Uint32Array)) return null;
  const bpv = ba.bitsPerValue, vpl = ba.valuesPerLong, mask = ba.valueMask, words = ba.data;
  if (!(bpv >= 1 && bpv <= 16) || vpl !== Math.floor(64 / bpv) || mask !== (1 << bpv) - 1) return null;
  if (ba.capacity !== 4096 || words.length < Math.ceil(4096 / vpl) * 2) return null;
  return { pal, bpv, vpl, mask, words };
}
function packedAt(L, i) {
  const w = Math.floor(i / L.vpl) * 2, off = (i % L.vpl) * L.bpv;
  if (off >= 32) return (L.words[w + 1] >>> (off - 32)) & L.mask;
  if (off + L.bpv <= 32) return (L.words[w] >>> off) & L.mask;
  return ((L.words[w] >>> off) | (L.words[w + 1] << (32 - off))) & L.mask;
}
// Calls visit(i) for every block index whose state is wanted. false: can't read this section
// packed (the caller reads it block by block).
function scanPacked(data, wanted, visit) {
  if (!packed.on) return false;
  const L = packedLayout(data);
  if (!L) return false;
  for (const i of SPOTS) {
    if (L.pal[packedAt(L, i)] !== data.get(i)) {
      packed.on = false;
      packed.mismatch = { index: i, packed: L.pal[packedAt(L, i)], get: data.get(i), bitsPerValue: L.bpv };
      try { require("../utils/logger").log("warn", "Block search: packed section reading turned off (a section read differently than data.get); reading block by block from now on", packed.mismatch); } catch {}
      return false;
    }
  }
  packed.sections++;
  const want = new Uint8Array(L.mask + 1);
  let any = false;
  for (let k = 0; k < L.pal.length && k <= L.mask; k++) if (wanted.has(L.pal[k])) { want[k] = 1; any = true; }
  if (!any) return true;
  const { words, bpv, vpl, mask } = L;
  let i = 0;
  for (let w = 0; i < 4096; w += 2) {
    const lo = words[w], hi = words[w + 1];
    for (let k = 0, off = 0; k < vpl && i < 4096; k++, off += bpv, i++) {
      const v = off >= 32 ? (hi >>> (off - 32)) & mask : off + bpv <= 32 ? (lo >>> off) & mask : ((lo >>> off) | (hi << (32 - off))) & mask;
      if (want[v] === 1) visit(i);
    }
  }
  return true;
}

// { matching: [block ids], point, maxDistance, count } like bot.findBlocks.
// Falls back to bot.findBlocks when the world can't be read directly (tests, other versions).
// budgetMs: stop searching after this long and return what was found (nearest columns
// first), so a search can never hold up the rest of TorikBot.
function findBlocks(bot, { matching, point, maxDistance = 16, count = 1, budgetMs = 100 }) {
  const started = Date.now();
  const world = bot.world;
  const minY = bot.game?.minY ?? -64, height = bot.game?.height ?? 384;
  const ids = [].concat(matching);
  const wanted = stateIds(bot, ids);
  if (!world?.getColumn || !wanted.size) return bot.findBlocks({ matching: ids, point, maxDistance, count });
  const p = (point || bot.entity.position).floored();
  const r2 = maxDistance * maxDistance;
  const cr = Math.ceil(maxDistance / 16);
  const pcx = p.x >> 4, pcz = p.z >> 4;
  // Columns nearest first, so the search can stop early once enough is found.
  const cols = [];
  for (let dx = -cr; dx <= cr; dx++) for (let dz = -cr; dz <= cr; dz++) cols.push([pcx + dx, pcz + dz, dx * dx + dz * dz]);
  cols.sort((a, b) => a[2] - b[2]);
  const sLo = Math.max(0, (p.y - maxDistance - minY) >> 4), sHi = Math.min((height >> 4) - 1, (p.y + maxDistance - minY) >> 4);
  const out = [];
  let ring = -1;
  findBlocks.lastTruncated = false;
  for (const [cx, cz, d] of cols) {
    if (d !== ring) { if (out.length >= count * 4) break; ring = d; }
    if (Date.now() - started > budgetMs) { findBlocks.lastTruncated = true; break; }
    let column; try { column = world.getColumn(cx, cz); } catch { column = null; }
    if (!column?.sections) continue;
    const bx = cx * 16, bz = cz * 16;
    // Skip the whole column if its nearest point is out of range.
    const nx = Math.max(bx, Math.min(p.x, bx + 15)) - p.x, nz = Math.max(bz, Math.min(p.z, bz + 15)) - p.z;
    if (nx * nx + nz * nz > r2) continue;
    for (let s = sLo; s <= sHi; s++) {
      const section = column.sections[s];
      const data = section?.data;
      if (!data || typeof data.get !== "function") continue;
      if (data.value !== undefined && !data.palette) { if (!wanted.has(data.value)) continue; }   // one block everywhere
      else if (Array.isArray(data.palette) && !data.palette.some(v => wanted.has(v))) continue;
      const by = minY + s * 16;
      const visit = i => {
        const x = bx + (i & 15), z = bz + ((i >> 4) & 15), y = by + (i >> 8);
        const ddx = x - p.x, ddy = y - p.y, ddz = z - p.z;
        if (ddx * ddx + ddy * ddy + ddz * ddz <= r2) out.push(new Vec3(x, y, z));
      };
      if (scanPacked(data, wanted, visit)) continue;
      packed.slow++;
      for (let i = 0; i < 4096; i++) if (wanted.has(data.get(i))) visit(i);
    }
  }
  out.sort((a, b) => a.distanceSquared(p) - b.distanceSquared(p));
  return out.slice(0, count);
}
findBlocks.packed = packed;

module.exports = { findBlocks, stateIds, scanPacked, packedStats: () => ({ ...packed }) };
