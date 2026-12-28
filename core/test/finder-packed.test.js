// rc.91: the block search reads palette sections from their packed bits. These tests build real
// prismarine-chunk columns with sections of every palette size (1 to 8 bits, direct, single
// value), run the rc.90 search (data.get on every block) and the new one, and need the same
// blocks in the same order.
// The mismatch test makes the finder log a warning: keep that out of the real database.
process.env.DB_PATH = require('path').join(require('os').tmpdir(), `finder-packed-${process.pid}.db`);
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const finder = require('../src/shared/finder');
after(() => { for (const s of ['', '-wal', '-shm']) try { require('fs').unlinkSync(process.env.DB_PATH + s); } catch {} });

let registry, Chunk, version = '26.1';
try { registry = require('prismarine-registry')(version); Chunk = require('prismarine-chunk')(registry); new Chunk({ minY: -64, worldHeight: 384 }); }
catch { version = '1.21.4'; registry = require('prismarine-registry')(version); Chunk = require('prismarine-chunk')(registry); }

// The rc.90 search, unchanged: every block of a section that can't be skipped through data.get.
function reference(bot, { matching, point, maxDistance = 16, count = 1 }) {
  const world = bot.world, minY = bot.game.minY, height = bot.game.height;
  const wanted = finder.stateIds(bot, [].concat(matching));
  const p = (point || bot.entity.position).floored();
  const r2 = maxDistance * maxDistance, cr = Math.ceil(maxDistance / 16), pcx = p.x >> 4, pcz = p.z >> 4;
  const cols = [];
  for (let dx = -cr; dx <= cr; dx++) for (let dz = -cr; dz <= cr; dz++) cols.push([pcx + dx, pcz + dz, dx * dx + dz * dz]);
  cols.sort((a, b) => a[2] - b[2]);
  const sLo = Math.max(0, (p.y - maxDistance - minY) >> 4), sHi = Math.min((height >> 4) - 1, (p.y + maxDistance - minY) >> 4);
  const out = []; let ring = -1;
  for (const [cx, cz, d] of cols) {
    if (d !== ring) { if (out.length >= count * 4) break; ring = d; }
    const column = world.getColumn(cx, cz); if (!column?.sections) continue;
    const bx = cx * 16, bz = cz * 16;
    const nx = Math.max(bx, Math.min(p.x, bx + 15)) - p.x, nz = Math.max(bz, Math.min(p.z, bz + 15)) - p.z;
    if (nx * nx + nz * nz > r2) continue;
    for (let s = sLo; s <= sHi; s++) {
      const data = column.sections[s]?.data;
      if (!data || typeof data.get !== 'function') continue;
      if (data.value !== undefined && !data.palette) { if (!wanted.has(data.value)) continue; }
      else if (Array.isArray(data.palette) && !data.palette.some(v => wanted.has(v))) continue;
      const by = minY + s * 16;
      for (let i = 0; i < 4096; i++) {
        if (!wanted.has(data.get(i))) continue;
        const x = bx + (i & 15), z = bz + ((i >> 4) & 15), y = by + (i >> 8);
        const ddx = x - p.x, ddy = y - p.y, ddz = z - p.z;
        if (ddx * ddx + ddy * ddy + ddz * ddz <= r2) out.push(new Vec3(x, y, z));
      }
    }
  }
  out.sort((a, b) => a.distanceSquared(p) - b.distanceSquared(p));
  return out.slice(0, count);
}

function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const B = n => registry.blocksByName[n];
const solid = Object.values(registry.blocks).filter(b => b.boundingBox === 'block' && b.minStateId != null).map(b => b.defaultState);
// One section filled with `kinds` different states (a share `oreShare` of them `ore`).
function fill(col, sectionIndex, kinds, rand, ore, oreShare = 0.01) {
  const base = B('deepslate').defaultState, pool = solid.slice(0, Math.max(1, kinds));
  const y0 = -64 + sectionIndex * 16;
  for (let y = 0; y < 16; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
    const r = rand();
    const s = ore && r < oreShare ? ore : kinds <= 1 ? base : pool[Math.floor(rand() * pool.length)];
    col.setBlockStateId(new Vec3(x, y0 + y, z), s);
  }
}
function world(build) {
  const cols = new Map();
  for (let cx = -2; cx <= 2; cx++) for (let cz = -2; cz <= 2; cz++) { const c = new Chunk({ minY: -64, worldHeight: 384 }); build(c, cx, cz); cols.set(`${cx},${cz}`, c); }
  return cols;
}
const botFor = (cols, pos) => ({ registry, world: { getColumn: (cx, cz) => cols.get(`${cx},${cz}`) || null }, game: { minY: -64, height: 384 }, entity: { position: pos }, findBlocks: () => { throw new Error('no fallback expected'); } });
const key = list => list.map(v => `${v.x},${v.y},${v.z}`);

const diamond = B('deepslate_diamond_ore'), iron = B('deepslate_iron_ore');
const sizes = [2, 3, 5, 9, 17, 33, 65, 129, 200, 300];   // 1 to 8 bits, then direct (300 kinds)
const cols = world((c, cx, cz) => {
  const rand = rng(1000 + cx * 37 + cz * 101);
  sizes.forEach((kinds, s) => fill(c, s, kinds, rand, (s + cx + cz) % 3 === 0 ? diamond.defaultState : iron.defaultState, 0.004 + 0.01 * (s % 3)));
  // section 12 (y 128..143) stays one block everywhere (air); section 13 gets 3 kinds with diamonds;
  // section 14 (y 160..175) is one block everywhere, and that block is a wanted one
  fill(c, 13, 3, rand, diamond.defaultState, 0.02);
  c.sections[14] = new Chunk.section({ singleValue: diamond.defaultState, maxBitsPerBlock: c.maxBitsPerBlock, noSizePrefix: c.sections[0].noSizePrefix, hasFluidCount: c.sections[0].hasFluidCount });
});

test(`same blocks as the rc.90 search on every palette size (${version})`, () => {
  const before = finder.packedStats();
  const layouts = new Set();
  for (const s of cols.get('0,0').sections) if (s?.data?.data?.bitsPerValue && Array.isArray(s.data.palette)) layouts.add(s.data.data.bitsPerValue);
  assert.ok([1, 2, 3, 4, 5, 6, 7, 8].filter(b => layouts.has(b)).length >= 5, `palette sections of several sizes (got ${[...layouts]})`);
  assert.ok(cols.get('0,0').sections.some(s => s?.data && !Array.isArray(s.data.palette) && s.data.value === undefined), 'a direct section too');
  const cases = [];
  for (const matching of [[diamond.id], [iron.id], [diamond.id, iron.id], [B('stone').id], solid.slice(150, 160).map(sid => registry.blocksByStateId[sid].id), [B('deepslate').id]])
    for (const [point, maxDistance, count] of [[new Vec3(3, -50, 5), 16, 1], [new Vec3(3, -50, 5), 33, 64], [new Vec3(-7, -20, 12), 64, 256], [new Vec3(20, 0, -9), 48, 1024], [new Vec3(5, 85, 5), 24, 1000], [new Vec3(-3, 70, 9), 20, 64], [new Vec3(0, 140, 0), 24, 10], [new Vec3(3, 166, 3), 12, 50]])
      cases.push({ matching, point, maxDistance, count });
  let found = 0;
  for (const c of cases) {
    const bot = botFor(cols, c.point);
    const want = reference(bot, c), got = finder.findBlocks(bot, { ...c, budgetMs: 1e9 });
    assert.deepEqual(key(got), key(want), JSON.stringify({ ...c, point: c.point.toString() }));
    found += got.length;
  }
  assert.ok(found > 1000, `the cases find blocks (${found})`);
  const after = finder.packedStats();
  assert.ok(after.sections > before.sections, 'palette sections were read packed');
  assert.ok(after.slow > before.slow, 'direct and single-value sections were read block by block');
  assert.ok(cases.some(c => c.point.y > 160 && reference(botFor(cols, c.point), c).length > 0), 'the all-diamond section is found');
  assert.equal(after.on, true); assert.equal(after.mismatch, null);
});

test('changed blocks are read right afterwards (set, palette growth, conversion to direct)', () => {
  const c = new Chunk({ minY: -64, worldHeight: 384 }); const cs = new Map([['0,0', c]]);
  const rand = rng(7); fill(c, 4, 3, rand, null);
  const bot = botFor(cs, new Vec3(8, 8, 8)), q = { matching: [diamond.id], maxDistance: 40, count: 500, budgetMs: 1e9 };
  assert.deepEqual(key(finder.findBlocks(bot, q)), []);
  for (let k = 0; k < 40; k++) c.setBlockStateId(new Vec3(Math.floor(rand() * 16), Math.floor(rand() * 16), Math.floor(rand() * 16)), diamond.defaultState);
  assert.deepEqual(key(finder.findBlocks(bot, q)), key(reference(bot, q)));
  for (let k = 0; k < 400; k++) c.setBlockStateId(new Vec3(k % 16, Math.floor(k / 16) % 16, 3), solid[(k * 7) % solid.length]);   // more kinds: palette grows, then goes direct
  assert.deepEqual(key(finder.findBlocks(bot, q)), key(reference(bot, q)));
});

test('speed: packed reading against data.get on ore sections (logged, not judged)', () => {
  const bot = botFor(cols, new Vec3(0, -40, 0)), q = { matching: [diamond.id, iron.id], maxDistance: 40, count: 1e6, budgetMs: 1e9 };
  const time = fn => { fn(); const t0 = process.hrtime.bigint(); for (let k = 0; k < 20; k++) fn(); return Number(process.hrtime.bigint() - t0) / 20e6; };
  const a = time(() => reference(bot, q)), b = time(() => finder.findBlocks(bot, q));
  console.log(`# search over ${cols.size} columns: data.get ${a.toFixed(2)} ms, packed ${b.toFixed(2)} ms (${(a / b).toFixed(1)}x)`);
  assert.deepEqual(key(finder.findBlocks(bot, q)), key(reference(bot, q)));
});

test('a section that reads differently than data.get turns packed reading off and still finds the right blocks', () => {
  const c = new Chunk({ minY: -64, worldHeight: 384 }); const cs = new Map([['0,0', c]]);
  const rand = rng(99); fill(c, 4, 5, rand, diamond.defaultState, 0.05);
  const data = c.sections[4].data;
  assert.ok(Array.isArray(data.palette));
  // data.get answers for the block one further along: no longer what the packed bits say.
  const real = data.get.bind(data);
  data.get = i => real((i + 1) % 4096);
  const bot = botFor(cs, new Vec3(8, 8, 8)), q = { matching: [diamond.id], maxDistance: 30, count: 1000, budgetMs: 1e9 };   // section 4 is y 0..15
  const got = finder.findBlocks(bot, q);
  assert.ok(got.length > 50, `the tampered section is searched (${got.length} found)`);
  assert.deepEqual(key(got), key(reference(bot, q)), 'same blocks as data.get says');
  const st = finder.packedStats();
  assert.equal(st.on, false); assert.ok(st.mismatch && st.mismatch.bitsPerValue >= 1);
  finder.findBlocks.packed.on = true; finder.findBlocks.packed.mismatch = null;   // for any later test
});
