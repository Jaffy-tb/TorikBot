// Finding natural trees. A group of touching logs counts as a tree when it stands on natural
// ground, carries leaves that grew there, and nothing built stands at its foot. So log cabins,
// pillars and planted decoration with placed leaves are left alone.
const { key, sleep } = require("./util");
const SPECIES = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak"];
const LOGS = new Set(SPECIES.map(s => `${s}_log`));
const SOIL = new Set(["grass_block", "dirt", "coarse_dirt", "rooted_dirt", "podzol", "mycelium", "mud", "moss_block", "pale_moss_block", "snow_block", "mangrove_roots", "muddy_mangrove_roots"]);
const BUILT = /(_planks|_fence|_fence_gate|_door|_trapdoor|_glass|_glass_pane|_stairs|_slab|_wall|_bricks|_bed|_sign|_carpet|_banner|shulker_box|_concrete|_terracotta|lantern|torch)$|^stripped_|^(glass|glass_pane|bricks|chest|trapped_chest|ender_chest|barrel|crafting_table|furnace|blast_furnace|smoker|ladder|scaffolding|bookshelf|lectern|composter|hopper|rail|farmland|iron_bars|campfire)$/;
const HOT = /^(lava|fire|soul_fire|magma_block|campfire|soul_campfire)$/;
const WET = /^(water|bubble_column|seagrass|tall_seagrass|kelp|kelp_plant)$/;
const LIMIT = 768, NEIGHBORS = [];
for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) for (let x = -1; x <= 1; x++) if ((x || y || z) && (y || Math.abs(x) + Math.abs(z) === 1)) NEIGHBORS.push([x, y, z]);

// "" where the world isn't loaded.
function nameAt(bot, p) {
  try { const id = bot.world?.getBlockStateId?.(p), n = id == null ? null : bot.registry.blocksByStateId?.[id]?.name; if (n && !/^(air|cave_air|void_air)$/.test(n)) return n; } catch {}
  try { return bot.blockAt(p, false)?.name || ""; } catch { return ""; }
}
const isTrue = v => v === true || v === "true";
const isLeaf = n => n.endsWith("_leaves");
// Leaves that grew there; placed ones are marked persistent by the game.
const grown = b => !!b && isLeaf(b.name) && !isTrue(b.getProperties?.().persistent);

// The tree a log belongs to, or null. why(reason) hears what was wrong with it.
function inspect(bot, start, { seen = new Set(), why = () => {} } = {}) {
  const name = nameAt(bot, start), no = r => { why(r); return null; };
  if (!LOGS.has(name)) return no("no log");
  const logs = [], roots = [], known = new Set([key(start)]), todo = [start];
  for (let i = 0; i < todo.length; i++) {
    const p = todo[i]; logs.push(p); seen.add(key(p));
    if (logs.length > LIMIT) return no("too big");
    if (SOIL.has(nameAt(bot, p.offset(0, -1, 0)))) roots.push(p);
    for (const [dx, dy, dz] of NEIGHBORS) {
      const q = p.offset(dx, dy, dz), k = key(q);
      if (known.has(k) || Math.abs(q.x - start.x) > 10 || Math.abs(q.z - start.z) > 10 || Math.abs(q.y - start.y) > 40) continue;
      known.add(k); if (nameAt(bot, q) === name) todo.push(q);
    }
  }
  if (logs.length < 3) return no("too small");
  if (!roots.length) return no("doesn't stand on natural ground");
  const low = (a, b) => a.y - b.y || a.x - b.x || a.z - b.z;
  roots.sort(low); logs.sort(low);
  const leaves = new Set();
  for (const tip of logs.slice(-8)) {
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = -1; y <= 2; y++) {
      const p = tip.offset(x, y, z); if (isLeaf(nameAt(bot, p)) && grown(bot.blockAt(p, false))) leaves.add(key(p));
    }
    if (leaves.size >= 4) break;
  }
  if (leaves.size < 4) return no("no leaves that grew there");
  for (const r of roots) for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = 0; y <= 2; y++) {
    const n = nameAt(bot, r.offset(x, y, z)); if (!n) return no("not loaded yet");
    if (BUILT.test(n)) return no("something built stands beside it");
  }
  if (danger(bot, logs)) return no("fire, lava or water");
  return { key: key(roots[0]), root: roots[0], logs, name };
}
// Fire or lava touching a log, or a log that holds water back.
function danger(bot, logs) {
  for (const p of logs) for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
    const n = nameAt(bot, p.offset(x, y, z)); if (HOT.test(n) || (y >= 0 && WET.test(n))) return true;
  }
  return false;
}
// Trees around the bot, nearest first. skip(tree) leaves some out. Gives other bots a turn in between.
async function scan(bot, find, { radius, names = LOGS, skip = () => false, max = 12, check = () => {} }) {
  const ids = [...names].map(n => bot.registry.blocksByName[n]?.id).filter(n => n != null), seen = new Set(), out = [], reasons = {};
  const here = bot.entity.position.clone(), points = ids.length ? find(bot, { matching: ids, point: here, maxDistance: radius, count: 2048 }) : [];
  let since = Date.now();
  for (const p of points) {
    if (seen.has(key(p))) continue;
    const t = inspect(bot, p, { seen, why: r => { reasons[r] = (reasons[r] || 0) + 1; } });
    if (t && !skip(t)) { out.push(t); if (out.length >= max) break; }
    if (Date.now() - since > 6) { await sleep(5); check(); since = Date.now(); }
  }
  return { trees: out.sort((a, b) => a.root.distanceTo(here) - b.root.distanceTo(here)), reasons, logs: points.length };
}
module.exports = { SPECIES, LOGS, inspect, scan, danger, nameAt, grown, isLeaf, HOT, WET };
