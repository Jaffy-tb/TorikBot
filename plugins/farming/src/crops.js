// Every crop the farm knows, and the scan that turns a farm area into work.
// Kinds:
//   age     grows in place to `age` (wheat, carrots...): break it, plant the seed again on the soil.
//   stack   grows upward (sugar cane, cactus, bamboo): break the block above the bottom one; the
//           bottom one stays and grows again.
//   fruit   a stem grows a block next to it (melon, pumpkin): break the fruit, never the stem.
//   cocoa   pods on jungle logs: break at age 2, put a cocoa bean back on the same log face.
//   pick    right-click the bush when it's ripe (sweet berries); the bush stays.
//   berries right-click glowing cave vines (glow berries); the vine stays.
const { Vec3 } = require("vec3");

const CROPS = {
  wheat:         { label: "Wheat",        kind: "age",     blocks: ["wheat"], age: 7, seed: "wheat_seeds", item: "wheat", extra: ["wheat_seeds"], soil: ["farmland"] },
  carrots:       { label: "Carrots",      kind: "age",     blocks: ["carrots"], age: 7, seed: "carrot", item: "carrot", soil: ["farmland"] },
  potatoes:      { label: "Potatoes",     kind: "age",     blocks: ["potatoes"], age: 7, seed: "potato", item: "potato", extra: ["poisonous_potato"], soil: ["farmland"] },
  beetroot:      { label: "Beetroot",     kind: "age",     blocks: ["beetroots"], age: 3, seed: "beetroot_seeds", item: "beetroot", extra: ["beetroot_seeds"], soil: ["farmland"] },
  nether_wart:   { label: "Nether wart",  kind: "age",     blocks: ["nether_wart"], age: 3, seed: "nether_wart", item: "nether_wart", soil: ["soul_sand"] },
  sugar_cane:    { label: "Sugar cane",   kind: "stack",   blocks: ["sugar_cane"], item: "sugar_cane" },
  cactus:        { label: "Cactus",       kind: "stack",   blocks: ["cactus"], item: "cactus" },
  bamboo:        { label: "Bamboo",       kind: "stack",   blocks: ["bamboo"], item: "bamboo" },
  melon:         { label: "Melons",       kind: "fruit",   blocks: ["melon"], item: "melon_slice" },
  pumpkin:       { label: "Pumpkins",     kind: "fruit",   blocks: ["pumpkin"], item: "pumpkin" },
  cocoa:         { label: "Cocoa beans",  kind: "cocoa",   blocks: ["cocoa"], age: 2, seed: "cocoa_beans", item: "cocoa_beans" },
  sweet_berries: { label: "Sweet berries", kind: "pick",   blocks: ["sweet_berry_bush"], age: 3, item: "sweet_berries" },
  glow_berries:  { label: "Glow berries", kind: "berries", blocks: ["cave_vines", "cave_vines_plant"], item: "glow_berries" }
};
const SOILS = ["farmland", "soul_sand"];
const AIR = new Set(["air", "cave_air", "void_air"]);
const JUNGLE = /^(stripped_)?jungle_(log|wood)$/;
const DIRS = { north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] };

const key = p => `${p.x},${p.y},${p.z}`;
// Everything a farm makes (what goes to storage or the farm chests), crop by crop.
const itemsOf = c => [...new Set([c.item, c.seed, ...(c.extra || [])].filter(Boolean))];
const seedNames = () => new Set(Object.values(CROPS).map(c => c.seed).filter(Boolean));
const allItems = () => new Set(Object.values(CROPS).flatMap(itemsOf));

// The farm box from two corners. Plants sit up to 3 above the higher corner (tall
// sugar cane/bamboo above that is reached from its bottom), and soil 1 below the lower one.
function box(c1, c2) {
  const lo = { x: Math.min(c1.x, c2.x), y: Math.min(c1.y, c2.y) - 1, z: Math.min(c1.z, c2.z) };
  const hi = { x: Math.max(c1.x, c2.x), y: Math.max(c1.y, c2.y) + 3, z: Math.max(c1.z, c2.z) };
  return { lo, hi, inside: p => p.x >= lo.x && p.x <= hi.x && p.y >= lo.y && p.y <= hi.y && p.z >= lo.z && p.z <= hi.z,
    insideFlat: p => p.x >= lo.x && p.x <= hi.x + 0.999 && p.z >= lo.z && p.z <= hi.z + 0.999,
    center: new Vec3((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, (lo.z + hi.z) / 2),
    size: { x: hi.x - lo.x + 1, z: hi.z - lo.z + 1 } };
}
// Distance from p to the nearest point of the box (0 inside), ignoring height.
function flatDistance(b, p) {
  const dx = Math.max(b.lo.x - p.x, 0, p.x - (b.hi.x + 1)), dz = Math.max(b.lo.z - p.z, 0, p.z - (b.hi.z + 1));
  return Math.hypot(dx, dz);
}
// Several bots on one farm split it into strips along its longer side.
function strip(b, slice) {
  if (!slice || slice.count <= 1) return () => true;
  const axis = b.size.x >= b.size.z ? "x" : "z", len = b.size[axis], from = b.lo[axis];
  return p => Math.min(slice.count - 1, Math.floor((p[axis] - from) * slice.count / len)) === slice.index;
}

// Reads block names and properties by state id, cached (no Block object per block).
function reader(bot) {
  const props = new Map();
  const world = bot.world;
  const sidAt = p => { try { return world?.getBlockStateId ? world.getBlockStateId(p) : null; } catch { return null; } };
  function at(p) {
    const sid = sidAt(p);
    if (sid == null) { const b = bot.blockAt(p); return b ? { name: b.name, props: b.getProperties?.() || {} } : null; }
    let v = props.get(sid);
    if (!v) {
      const b = bot.blockAt(p);
      if (!b) return null;
      v = { name: b.name, props: b.getProperties?.() || {} };
      props.set(sid, v);
    }
    return v;
  }
  return { at };
}

const isAir = b => !b || AIR.has(b.name);
const age = b => Number(b?.props?.age ?? 0);

// Turn the farm into a list of jobs, nearest first.
//   want(cropName) -> true when that crop should be harvested now (enabled and under its stock target)
//   enabled: Set of crop names switched on for this farm (planting always happens for those)
//   plan(soil) -> the crop a building plan has for that soil: nothing else is planted there
//   memory: Map key -> crop name (what grew on each soil block), updated here
// Returns { jobs: [{ type, pos, crop, soil?, log? }], seen: { crop: { ripe, growing } }, truncated }
function scan(bot, { area, enabled, want, memory = new Map(), slice = null, finder, max = 4000, layout = "rows", rowAxis = "auto", plan = null }) {
  const b = area, mine = strip(b, slice), r = reader(bot);
  const row = layout === "rows" ? rowPlan(b, enabled, rowAxis) : () => null;
  const fits = soil => [...enabled].filter(n => CROPS[n]?.kind === "age" && CROPS[n].soil.includes(soil));
  const reg = bot.registry;
  const names = new Set();
  for (const n of enabled) for (const bl of CROPS[n]?.blocks || []) names.add(bl);
  const plantSoils = new Set();
  for (const n of enabled) if (CROPS[n]?.kind === "age") for (const s of CROPS[n].soil) plantSoils.add(s);
  for (const s of plantSoils) names.add(s);
  const ids = [...names].map(n => reg?.blocksByName?.[n]?.id).filter(id => id != null);
  const byBlock = new Map();
  for (const [name, c] of Object.entries(CROPS)) for (const bl of c.blocks) byBlock.set(bl, name);
  const seen = {};
  const note = (crop, ripe) => { const s = seen[crop] = seen[crop] || { ripe: 0, growing: 0 }; if (ripe) s.ripe++; else s.growing++; };
  if (!ids.length) return { jobs: [], seen, truncated: false };

  const radius = Math.ceil(Math.hypot(b.size.x / 2 + 1, b.size.z / 2 + 1, (b.hi.y - b.lo.y) / 2 + 1)) + 1;
  const found = (finder || bot.findBlocks.bind(bot))({ matching: ids, point: b.center, maxDistance: radius, count: max, budgetMs: 150 });
  const truncated = !!(finder?.lastTruncated) || found.length >= max;
  const jobs = [], emptySoil = [];
  for (const p of found) {
    if (!b.inside(p) || !mine(p)) continue;
    const blk = r.at(p); if (!blk) continue;
    if (SOILS.includes(blk.name)) { if (plantSoils.has(blk.name)) emptySoil.push({ p, soil: blk.name }); continue; }
    const crop = byBlock.get(blk.name), c = CROPS[crop];
    if (!c || !enabled.has(crop)) continue;
    if (c.kind === "age") {
      memory.set(key(p.offset(0, -1, 0)), crop);
      const ripe = age(blk) >= c.age; note(crop, ripe);
      // replant: the row layout's crop for this soil (the bot replants the same crop if it has no seed for it).
      const set = ripe && c.soil.includes("farmland") ? plan?.(p.offset(0, -1, 0)) || null : null;
      if (ripe && want(crop)) jobs.push({ type: "harvest", pos: p, crop, planned: !!set, replant: c.soil.includes("farmland") ? set || row(p.offset(0, -1, 0)) || crop : crop });
    } else if (c.kind === "stack") {
      // The bottom block of a column (inside the farm): break the one above it.
      const below = r.at(p.offset(0, -1, 0));
      if (below?.name === blk.name) continue;
      const above = r.at(p.offset(0, 1, 0)), ripe = above?.name === blk.name; note(crop, ripe);
      if (ripe && want(crop)) jobs.push({ type: "harvest", pos: p.offset(0, 1, 0), crop });
    } else if (c.kind === "fruit") {
      note(crop, true);
      if (want(crop)) jobs.push({ type: "harvest", pos: p, crop });
    } else if (c.kind === "cocoa") {
      const ripe = age(blk) >= c.age; note(crop, ripe);
      if (!ripe || !want(crop)) continue;
      const d = DIRS[blk.props.facing];
      const log = d ? p.offset(...d) : null;
      jobs.push({ type: "harvest", pos: p, crop, log: log && JUNGLE.test(r.at(log)?.name || "") ? log : null });
    } else if (c.kind === "pick") {
      const ripe = age(blk) >= c.age; note(crop, ripe);
      if (ripe && want(crop)) jobs.push({ type: "pick", pos: p, crop });
    } else if (c.kind === "berries") {
      const ripe = blk.props.berries === true || blk.props.berries === "true"; note(crop, ripe);
      if (ripe && want(crop)) jobs.push({ type: "pick", pos: p, crop });
    }
  }
  // Empty soil (air above it): plant what grew there before, else what most neighbours grow,
  // else the only enabled crop that fits that soil.
  for (const { p, soil } of emptySoil) {
    const up = p.offset(0, 1, 0);
    if (!b.inside(up) || !isAir(r.at(up))) continue;
    const set = plan?.(p); if (set) { if (enabled.has(set)) jobs.push({ type: "plant", pos: up, soil: p, crop: set, alts: [] }); continue; }
    const crop = (soil === "farmland" && row(p)) || pickCrop(memory, p, soil, enabled, r);
    if (crop) jobs.push({ type: "plant", pos: up, soil: p, crop, alts: fits(soil).filter(n => n !== crop) });
  }
  const me = bot.entity?.position;
  if (me) order(jobs, me);
  return { jobs, seen, truncated };
}
// Row layout (the owner, 2026-12-26: one crop per row, alternating rows, the fastest growth): rows
// run along the farm's longer side (or rowAxis "x"/"z"), and the farmland crops that are
// switched on take turns row by row, so no two rows next to each other hold the same crop.
const ROW_ORDER = ["wheat", "carrots", "potatoes", "beetroot"];
function rowPlan(b, enabled, rowAxis = "auto") {
  const list = ROW_ORDER.filter(n => enabled.has(n));
  if (!list.length) return () => null;
  const along = rowAxis === "x" || rowAxis === "z" ? rowAxis : (b.size.x >= b.size.z ? "x" : "z");
  const across = along === "x" ? "z" : "x";
  return p => list[(((p[across] - b.lo[across]) % list.length) + list.length) % list.length];
}
function pickCrop(memory, p, soil, enabled, r) {
  const m = memory.get(key(p));
  if (m && enabled.has(m)) return m;
  const votes = new Map();
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
    if (!dx && !dz) continue;
    const q = p.offset(dx, 0, dz), c = memory.get(key(q)) || cropOn(r, q);
    if (c && enabled.has(c) && CROPS[c].soil?.includes(soil)) votes.set(c, (votes.get(c) || 0) + 1);
  }
  if (votes.size) return [...votes].sort((a, b) => b[1] - a[1])[0][0];
  const fits = [...enabled].filter(n => CROPS[n]?.kind === "age" && CROPS[n].soil.includes(soil));
  return fits.length === 1 ? fits[0] : null;
}
function cropOn(r, soilPos) {
  const b = r.at(soilPos.offset(0, 1, 0)); if (!b) return null;
  for (const [n, c] of Object.entries(CROPS)) if (c.kind === "age" && c.blocks.includes(b.name)) return n;
  return null;
}
// Greedy nearest-next route from `from`, so the bot sweeps the field instead of zig-zagging.
function order(jobs, from) {
  const left = jobs.splice(0), out = [];
  let at = from;
  while (left.length) {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < left.length; i++) { const d = left[i].pos.distanceSquared(at); if (d < bd) { bd = d; bi = i; } }
    const j = left.splice(bi, 1)[0]; out.push(j); at = j.pos;
  }
  jobs.push(...out);
  return jobs;
}

module.exports = { CROPS, SOILS, box, flatDistance, strip, scan, order, rowPlan, itemsOf, seedNames, allItems, key, reader, DIRS };
