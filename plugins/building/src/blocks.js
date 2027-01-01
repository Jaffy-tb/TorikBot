// What the builder has to know about blocks, read once per game version: shapes, light, which item
// makes a block, and which properties of a block depend on how it is placed.
const cache = new WeakMap();
const DIRS = Object.freeze({ down: [0, -1, 0], up: [0, 1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] });
const OPP = { down: "up", up: "down", north: "south", south: "north", west: "east", east: "west" };
const CW = { north: "east", east: "south", south: "west", west: "north" };
const CCW = { north: "west", west: "south", south: "east", east: "north" };
const AIR = new Set(["air", "cave_air", "void_air"]);
const FLUID = new Set(["water", "lava", "bubble_column"]);

// The item that makes a block, where the two names differ.
const ITEM = {
  redstone_wire: "redstone", tripwire: "string", water: "water_bucket", lava: "lava_bucket", powder_snow: "powder_snow_bucket",
  wheat: "wheat_seeds", carrots: "carrot", potatoes: "potato", beetroots: "beetroot_seeds", pumpkin_stem: "pumpkin_seeds", melon_stem: "melon_seeds",
  attached_pumpkin_stem: "pumpkin_seeds", attached_melon_stem: "melon_seeds", cocoa: "cocoa_beans", sweet_berry_bush: "sweet_berries", torchflower_crop: "torchflower_seeds",
  pitcher_crop: "pitcher_pod", farmland: "dirt", dirt_path: "dirt", cave_vines: "glow_berries", cave_vines_plant: "glow_berries", bamboo_sapling: "bamboo", kelp_plant: "kelp",
  weeping_vines_plant: "weeping_vines", twisting_vines_plant: "twisting_vines", big_dripleaf_stem: "big_dripleaf", water_cauldron: "cauldron", lava_cauldron: "cauldron", powder_snow_cauldron: "cauldron",
  fire: "flint_and_steel", tall_seagrass: "seagrass"
};
// Never placed by hand: the game makes them out of something else.
const SKIP = /^(piston_head|moving_piston|nether_portal|end_portal|end_gateway|soul_fire|fire|bubble_column|frosted_ice|structure_void|light|barrier|tall_seagrass)$/;
const INTERACTIVE = /(^|_)(chest|barrel|furnace|smoker|crafting_table|anvil|brewing_stand|enchanting_table|hopper|dispenser|dropper|crafter|lectern|stonecutter|loom|cartography_table|grindstone|smithing_table|bed|door|trapdoor|fence_gate|button|lever|repeater|comparator|note_block|jukebox|shulker_box|beacon|cauldron|composter|cake|daylight_detector|redstone_wire|sign|bell|respawn_anchor|candle|bookshelf|decorated_pot|shelf|beehive|bee_nest|dragon_egg|campfire)$|^(flower_pot|potted_.*|sweet_berry_bush|cave_vines.*)$/;
const REPLACEABLE = /^(air|cave_air|void_air|water|lava|bubble_column|short_grass|grass|fern|tall_grass|large_fern|dead_bush|vine|glow_lichen|fire|soul_fire|seagrass|tall_seagrass|snow|leaf_litter|short_dry_grass|tall_dry_grass|bush|crimson_roots|warped_roots|nether_sprouts|hanging_roots|light|structure_void)$/;
// Natural ground and plants: what clearing may dig away. Anything else in the way was put there by
// someone, and is reported instead of broken.
const NATURAL = /^(stone|granite|diorite|andesite|deepslate|tuff|calcite|dripstone_block|pointed_dripstone|dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mycelium|mud|clay|gravel|sand|red_sand|sandstone|red_sandstone|netherrack|basalt|smooth_basalt|blackstone|soul_sand|soul_soil|crimson_nylium|warped_nylium|magma_block|end_stone|snow|snow_block|ice|packed_ice|blue_ice|powder_snow|moss_block|moss_carpet|pale_moss_block|pale_moss_carpet|pale_hanging_moss|terracotta|(white|orange|yellow|red|brown|light_gray)_terracotta|cobweb|bamboo|bamboo_sapling|sugar_cane|cactus|cactus_flower|kelp|kelp_plant|sweet_berry_bush|melon|pumpkin|lily_pad|cocoa|big_dripleaf|big_dripleaf_stem|small_dripleaf|spore_blossom|azalea|flowering_azalea|mushroom_stem|(red|brown)_mushroom(_block)?|crimson_fungus|warped_fungus|weeping_vines(_plant)?|twisting_vines(_plant)?|cave_vines(_plant)?|sculk|sculk_vein|amethyst_block|budding_amethyst|amethyst_cluster|(small|medium|large)_amethyst_bud|glowstone|nether_wart_block|warped_wart_block|shroomlight|bone_block|resin_clump|(.+_)?(ore|leaves|sapling|coral|coral_block|coral_fan|coral_wall_fan|propagule)|(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak)_(log|wood)|(crimson|warped)_(stem|hyphae)|mangrove_roots|muddy_mangrove_roots|dandelion|poppy|blue_orchid|allium|azure_bluet|(red|orange|white|pink)_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|pink_petals|wildflowers|firefly_bush|closed_eyeblossom|open_eyeblossom|raw_(iron|copper)_block|water|lava|short_grass|grass|fern|tall_grass|large_fern|dead_bush|vine|glow_lichen|seagrass|tall_seagrass|leaf_litter|short_dry_grass|tall_dry_grass|bush|crimson_roots|warped_roots|nether_sprouts|hanging_roots|fire|soul_fire)$/;
// Natural too, but more likely somebody's farm: only dug away when the build says so.
const CROP = /^(wheat|carrots|potatoes|beetroots|(attached_)?(pumpkin|melon)_stem|nether_wart|sugar_cane|cactus|bamboo|cocoa|sweet_berry_bush|torchflower_crop|pitcher_crop|pumpkin|carved_pumpkin|melon|farmland)$/;
const GRAVITY = /^(sand|red_sand|gravel|suspicious_(sand|gravel)|(chipped_|damaged_)?anvil|dragon_egg|.*_concrete_powder)$/;
const PLANT = /^(wheat|carrots|potatoes|beetroots|(attached_)?(pumpkin|melon)_stem|nether_wart|sugar_cane|cactus|bamboo(_sapling)?|cocoa|sweet_berry_bush|torchflower_crop|pitcher_crop|.*_sapling|kelp|lily_pad)$/;

// Properties that must match when a block is checked. Others follow from neighbours, growth or power.
function strictProps(name) {
  if (/_stairs$/.test(name)) return ["facing", "half"];
  if (/_slab$/.test(name)) return ["type"];
  if (/^(trapped_)?chest$|copper_chest$/.test(name)) return ["facing", "type"];
  if (/_trapdoor$/.test(name)) return ["facing", "half", "open"];
  if (/_door$/.test(name)) return ["facing"];
  if (/_fence_gate$/.test(name)) return ["open"];
  if (/_bed$/.test(name)) return ["facing"];
  if (/anvil$/.test(name)) return [];
  if (name === "repeater") return ["facing", "delay"];
  if (name === "comparator") return ["facing", "mode"];
  if (/_button$|^lever$|^grindstone$/.test(name)) return ["face", "facing"];
  if (/lantern$/.test(name) && !/jack|sea/.test(name)) return ["hanging"];
  if (/candle$/.test(name)) return ["candles"];
  if (name === "snow") return ["layers"];
  if (name === "bell") return ["attachment", "facing"];
  if (/_wall$|_fence$|glass_pane$|bars$|^redstone_wire$|rail$|_sign$|_banner$|_head$|_skull$/.test(name)) return /wall_|^ladder$/.test(name) && !/_wall$/.test(name) ? ["facing"] : [];
  return ["facing", "axis"];
}

function facts(registry) {
  if (cache.has(registry)) return cache.get(registry);
  const max = Math.max(...registry.blocksArray.map(b => b.maxStateId ?? b.defaultState)) + 1;
  const info = new Array(max), cs = registry.blockCollisionShapes || { blocks: {}, shapes: {} };
  const byName = registry.blocksByName;
  function describe(sid) {
    if (info[sid]) return info[sid];
    let b = registry.blocksByStateId?.[sid] || registry.blocksArray.find(x => sid >= x.minStateId && sid <= x.maxStateId);
    if (!b) return info[sid] = { sid, name: "unknown", props: {}, boxes: [[0, 0, 0, 1, 1, 1]], air: false, fluid: false, unknown: true };
    let n = sid - b.minStateId; const props = {};
    for (let i = (b.states || []).length - 1; i >= 0; i--) {
      const s = b.states[i], v = n % s.num_values; n = Math.floor(n / s.num_values);
      props[s.name] = s.type === "bool" ? (v === 0 ? "true" : "false") : String(s.values ? s.values[v] : v);
    }
    let ref = cs.blocks[b.name]; if (Array.isArray(ref)) ref = ref[sid - b.minStateId];
    const boxes = ref === undefined ? (b.boundingBox === "block" ? [[0, 0, 0, 1, 1, 1]] : []) : (cs.shapes[ref] || []);
    return info[sid] = finish({ sid, name: b.name, props, boxes, emit: b.emitLight || 0, filter: b.filterLight || 0, hardness: b.hardness, id: b.id });
  }
  function finish(d) {
    const { name, props, boxes } = d;
    d.air = AIR.has(name); d.fluid = FLUID.has(name);
    d.wet = d.fluid || props.waterlogged === "true" || /^(seagrass|tall_seagrass|kelp|kelp_plant)$/.test(name);
    d.empty = !boxes.length;
    d.top = boxes.reduce((m, b) => Math.max(m, b[4]), 0);
    const covers = (list, i, j) => { // do the boxes in list cover the whole unit square of axes i, j?
      if (list.some(b => b[i] <= 0.001 && b[j] <= 0.001 && b[i + 3] >= 0.999 && b[j + 3] >= 0.999)) return true;
      for (let u = 1; u < 16; u += 2) for (let v = 1; v < 16; v += 2) if (!list.some(b => b[i] <= u / 16 && b[i + 3] >= u / 16 && b[j] <= v / 16 && b[j + 3] >= v / 16)) return false;
      return list.length > 0;
    };
    d.full = boxes.length === 1 && boxes[0].every((v, i) => Math.abs(v - (i < 3 ? 0 : 1)) < 0.001);
    d.sturdy = { up: covers(boxes.filter(b => b[4] > 0.999), 0, 2), down: covers(boxes.filter(b => b[1] < 0.001), 0, 2),
      north: covers(boxes.filter(b => b[2] < 0.001), 0, 1), south: covers(boxes.filter(b => b[5] > 0.999), 0, 1),
      west: covers(boxes.filter(b => b[0] < 0.001), 1, 2), east: covers(boxes.filter(b => b[3] > 0.999), 1, 2) };
    if (/_leaves$/.test(name)) for (const k in d.sturdy) d.sturdy[k] = false;
    if (name === "mud" || name === "soul_sand") for (const k in d.sturdy) d.sturdy[k] = true;
    // Something in the middle of the top or bottom face, enough for a torch or a lantern.
    d.rim = d.sturdy.up || name === "hopper";   // the edge is enough for rails, repeaters and comparators
    d.post = d.sturdy.up || (!/_leaves$/.test(name) && boxes.some(b => b[4] > 0.999 && b[0] <= 0.44 && b[3] >= 0.56 && b[2] <= 0.44 && b[5] >= 0.56));
    d.interactive = INTERACTIVE.test(name) || (props.waterlogged === undefined && /_bed$/.test(name));
    d.replaceable = REPLACEABLE.test(name) && !(name === "snow" && props.layers !== "1");
    d.natural = NATURAL.test(name) && !/^(cut_|chiseled_|smooth_sand|polished_)/.test(name);
    // Light: conservative. A block whose shape shuts a whole face is counted as shut.
    const lit = props.lit === "true", on = /furnace$|^smoker$|redstone_lamp$|copper_bulb$|_ore$/.test(name);
    d.light = on ? (lit ? (/lamp|bulb/.test(name) ? 8 : 7) : 0) : /candle$/.test(name) ? (lit ? 3 : 0) : name === "campfire" || name === "soul_campfire" ? (props.lit === "false" ? 0 : d.emit) : name === "light" ? 0 : d.emit;
    d.shutV = d.filter >= 15 || /_slab$|_stairs$|^(farmland|dirt_path)$|_carpet$/.test(name);
    d.shutH = d.filter >= 15 || (/_slab$/.test(name) && props.type === "double") || /_stairs$|^(farmland|dirt_path)$/.test(name);
    d.dim = Math.max(1, Math.min(14, d.filter || 0));
    d.spawn = spawnRules(d);
    return d;
  }
  const sid = new Map();
  // Name + properties -> state id (properties left out get the block's default).
  function stateId(name, props = {}) {
    const key = stateKey(name, props), had = sid.get(key); if (had !== undefined) return had;
    const b = byName[name]; if (!b) { sid.set(key, null); return null; }
    let n = 0; const base = describe(b.defaultState).props;
    for (const s of b.states || []) {
      const want = props[s.name] !== undefined ? String(props[s.name]) : base[s.name];
      let v = s.type === "bool" ? (want === "true" ? 0 : 1) : (s.values ? s.values.map(String).indexOf(want) : Number(want));
      if (!(v >= 0) || v >= s.num_values) v = s.type === "bool" ? 1 : (s.values ? s.values.map(String).indexOf(base[s.name]) : 0);
      n = n * s.num_values + v;
    }
    const id = b.minStateId + n; sid.set(key, id); return id;
  }
  const f = { registry, describe, stateId, of: (name, props) => { const id = stateId(name, props); return id == null ? null : describe(id); }, has: name => !!byName[name], maxState: max,
    itemFor: name => itemFor(name, registry) };
  cache.set(registry, f);
  return f;
}

// Can a monster appear standing on (floor) or inside (space) this block? Vanilla rules since 1.18:
// it needs a block below with a whole top face that isn't on the never list and gives off less than
// light 14, room to stand, no fluid, rail or redstone part, and block light 0.
const ALWAYS = /^(soul_sand|jack_o_lantern|mud)$/;
const NEVER = /glass$|_leaves$|copper_grate$|_trapdoor$|^(bedrock|barrier|scaffolding|magma_block|ice|frosted_ice|end_portal_frame)$/;
const SIGNAL = /_button$|_pressure_plate$|rail$|^(lever|redstone_wire|redstone_torch|redstone_wall_torch|repeater|comparator|tripwire_hook|observer|target|redstone_block|daylight_detector|lectern)$/;
const HURTS = /^(cactus|sweet_berry_bush|wither_rose|fire|soul_fire|campfire|soul_campfire|powder_snow|lava|magma_block|light)$/;
function spawnRules(d) {
  const floor = ALWAYS.test(d.name) || (d.sturdy.up && d.light < 14 && !NEVER.test(d.name));
  // The smallest monster (a small slime) is half a block wide and high, in the middle of the block.
  const blocked = d.boxes.some(b => b[0] < 0.75 && b[3] > 0.25 && b[2] < 0.75 && b[5] > 0.25 && b[1] < 0.52);
  return { floor, space: !blocked && !d.wet && !SIGNAL.test(d.name) && !HURTS.test(d.name) };
}

function itemFor(name, registry) {
  if (SKIP.test(name) || AIR.has(name)) return null;
  if (ITEM[name]) return ITEM[name];
  let n = name;
  if (/^potted_/.test(n)) return "flower_pot";
  if (/_candle_cake$|^candle_cake$/.test(n)) return "cake";
  n = n.replace(/_wall_(torch|sign|banner|fan|head|skull|hanging_sign)$/, "_$1").replace(/^wall_torch$/, "torch");
  return registry.itemsByName[n] ? n : registry.itemsByName[name] ? name : null;
}
function stateKey(name, props = {}) {
  const k = Object.keys(props).sort(); return k.length ? `${name}[${k.map(x => `${x}=${props[x]}`).join(",")}]` : name;
}
function parseState(text) {
  const m = /^(?:minecraft:)?([a-z0-9_]+)(?:\[(.*)\])?$/.exec(String(text).trim()); if (!m) return null;
  const props = {}; for (const p of (m[2] || "").split(",").filter(Boolean)) { const [k, v] = p.split("="); props[k.trim()] = String(v ?? "").trim(); }
  return { name: m[1], props };
}
module.exports = { facts, itemFor, strictProps, stateKey, parseState, DIRS, OPP, CW, CCW, AIR, FLUID, SKIP, GRAVITY, PLANT, NATURAL, REPLACEABLE, INTERACTIVE, CROP };
