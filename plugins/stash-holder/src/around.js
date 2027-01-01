// The blocks around a stash's chests, kept so that a later visit shows what somebody changed.
const { Vec3 } = require("vec3");
const REACH = 3, MOST = 60000;
// Blocks that come and go by themselves, and blocks that turn into each other.
const SOFT = /^(air|cave_air|void_air|water|lava|bubble_column|fire|soul_fire|snow|ice|frosted_ice|light|moving_piston)$|_leaves$|_sapling$|^(short_grass|grass|tall_grass|fern|large_fern|dead_bush|vine|cave_vines|cave_vines_plant|glow_lichen|kelp|kelp_plant|seagrass|tall_seagrass|sugar_cane|cactus|cactus_flower|bamboo|bamboo_sapling|wheat|carrots|potatoes|beetroots|nether_wart|sweet_berry_bush|cocoa|melon|pumpkin|melon_stem|pumpkin_stem|attached_melon_stem|attached_pumpkin_stem|twisting_vines|twisting_vines_plant|weeping_vines|weeping_vines_plant|chorus_plant|chorus_flower|pointed_dripstone|brown_mushroom|red_mushroom|hanging_moss|pale_hanging_moss|leaf_litter|bush|firefly_bush|dandelion|poppy|small_amethyst_bud|medium_amethyst_bud|large_amethyst_bud|amethyst_cluster|turtle_egg|frogspawn|big_dripleaf|big_dripleaf_stem|small_dripleaf|sculk_vein)$/;
const EARTH = /^(dirt|grass_block|podzol|mycelium|farmland|dirt_path)$/;
const same = n => EARTH.test(n) ? "dirt" : n.replace(/^(waxed_)?(exposed_|weathered_|oxidized_)?(?=.*copper)/, "").replace(/^(lit_|unlit_)/, "").replace(/_concrete_powder$/, "_concrete");

// A picture of the cells within REACH blocks of the chests: { names, reach, cells: { "x,y,z": number } }.
// Chests themselves are followed one by one, so they are left out here. null cells aren't loaded.
function look(bot, chests, skip = () => false) {
  const names = [], number = new Map(), cells = {}, at = new Vec3(0, 0, 0);
  let reach = REACH; while (reach > 1 && chests.length * (2 * reach + 1) ** 3 > MOST * 6) reach--;
  let n = 0;
  for (const c of chests) for (let y = c.y - reach; y <= c.y + reach; y++) for (let x = c.x - reach; x <= c.x + reach; x++) for (let z = c.z - reach; z <= c.z + reach; z++) {
    const k = `${x},${y},${z}`; if (k in cells) continue;
    if (n >= MOST) return { names, reach, cells };
    at.x = x; at.y = y; at.z = z;
    const b = bot.blockAt(at, false); if (!b || skip(b.name, k)) continue;
    let i = number.get(b.name); if (i === undefined) { i = names.push(b.name) - 1; number.set(b.name, i); }
    cells[k] = i; n++;
  }
  return { names, reach, cells };
}
// What differs between two pictures, where both saw something.
function compare(before, after) {
  const out = { broken: 0, placed: 0, changed: 0, kinds: {} };
  if (!before || !after) return out;
  const note = (what, name) => { out[what]++; const k = `${what}:${name}`; out.kinds[k] = (out.kinds[k] || 0) + 1; };
  for (const [k, i] of Object.entries(after.cells)) {
    const j = before.cells[k]; if (j === undefined) continue;
    const was = before.names[j], is = after.names[i]; if (was === is) continue;
    const soft = SOFT.test(was), softNow = SOFT.test(is);
    if ((soft && softNow) || same(was) === same(is)) continue;
    if (softNow) note("broken", was); else if (soft) note("placed", is); else note("changed", is);
  }
  return out;
}
module.exports = { look, compare, SOFT, same };
