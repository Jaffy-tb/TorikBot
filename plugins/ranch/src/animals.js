// The animals the ranch knows, which of them stand in a pen, and what to do about it.
// Only animals in this table are ever touched: armadillos, villagers, pets, tamed
// or saddled horses and everything else in or near the pen are left alone, whatever the settings say.
const COLORS = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
const WOOL = COLORS.map(c => `${c}_wool`);

// products: by "kill" (dropped when killed), "shear", or "lay" (lies on the floor by itself).
// Meat counts raw and cooked: the Fire Aspect sword cooks it. food = it can answer a food request.
// No feed: the bot can't breed it (horses and llamas must be tamed first, squid don't breed), so
// it only kills the grown ones over the breeding stock.
const meat = (label, raw) => ({ label: `${label} (raw or cooked)`, items: [`cooked_${raw}`, raw], by: "kill", food: true });
const drop = (label, ...items) => ({ label, items, by: "kill" });
const leather = drop("Leather", "leather");
const ANIMALS = {
  cow:        { label: "Cows",        feed: ["wheat"], products: { leather, beef: meat("Beef", "beef") } },
  mooshroom:  { label: "Mooshrooms",  feed: ["wheat"], products: { leather, beef: meat("Beef", "beef") } },
  sheep:      { label: "Sheep",       feed: ["wheat"], products: { wool: { label: "Wool (all colors)", items: WOOL, by: "shear" }, mutton: meat("Mutton", "mutton") } },
  pig:        { label: "Pigs",        feed: ["carrot", "potato", "beetroot"], products: { porkchop: meat("Porkchop", "porkchop") } },
  chicken:    { label: "Chickens",    feed: ["wheat_seeds", "beetroot_seeds", "melon_seeds", "pumpkin_seeds"], products: { egg: { label: "Eggs", items: ["egg", "brown_egg", "blue_egg"], by: "lay" }, chicken: meat("Chicken", "chicken"), feather: drop("Feathers", "feather") } },
  rabbit:     { label: "Rabbits",     feed: ["carrot", "dandelion"], products: { rabbit: meat("Rabbit", "rabbit"), rabbit_hide: drop("Rabbit hide", "rabbit_hide"), rabbit_foot: drop("Rabbit's foot", "rabbit_foot") } },
  strider:    { label: "Striders",    feed: ["warped_fungus"], products: { string: drop("String", "string") } },
  llama:      { label: "Llamas",      feed: [], products: { leather } },
  horse:      { label: "Horses",      feed: [], products: { leather } },
  donkey:     { label: "Donkeys",     feed: [], products: { leather } },
  mule:       { label: "Mules",       feed: [], products: { leather } },
  turtle:     { label: "Turtles",     feed: [], products: { seagrass: drop("Seagrass", "seagrass") } },
  panda:      { label: "Pandas",      feed: [], products: { bamboo: drop("Bamboo", "bamboo") } },
  squid:      { label: "Squid",       feed: [], products: { ink_sac: drop("Ink sacs", "ink_sac") } },
  glow_squid: { label: "Glow squid",  feed: [], products: { glow_ink_sac: drop("Glow ink sacs", "glow_ink_sac") } }
};
const RIDDEN = new Set(["llama", "horse", "donkey", "mule"]);
const MEAT = new Set(Object.values(ANIMALS).flatMap(a => Object.values(a.products).filter(p => p.food).flatMap(p => p.items)));
const FEED = new Set(Object.values(ANIMALS).flatMap(a => a.feed));
const PRODUCTS = new Set(Object.values(ANIMALS).flatMap(a => Object.values(a.products).flatMap(p => p.items)));

// The pen from two corners: 1 below the lower corner to 3 above the higher one.
function box(c1, c2) {
  const lo = { x: Math.min(c1.x, c2.x), y: Math.min(c1.y, c2.y) - 1, z: Math.min(c1.z, c2.z) };
  const hi = { x: Math.max(c1.x, c2.x), y: Math.max(c1.y, c2.y) + 3, z: Math.max(c1.z, c2.z) };
  return { lo, hi, inside: p => p.x >= lo.x && p.x < hi.x + 1 && p.y >= lo.y && p.y < hi.y + 1 && p.z >= lo.z && p.z < hi.z + 1,
    center: { x: (lo.x + hi.x + 1) / 2, z: (lo.z + hi.z + 1) / 2 }, floor: Math.min(c1.y, c2.y) };
}
const flatDistance = (b, p) => Math.hypot(Math.max(b.lo.x - p.x, 0, p.x - (b.hi.x + 1)), Math.max(b.lo.z - p.z, 0, p.z - (b.hi.z + 1)));

function meta(bot, e, key) {
  const i = bot.registry?.entitiesByName?.[e.name]?.metadataKeys?.indexOf(key) ?? -1;
  return i < 0 ? { known: false } : { known: true, value: e.metadata?.[i] };
}
// "adult" | "baby" | "unknown". The server only sends "baby" when it is true, so no value means
// adult; an entity this version's data can't read, or an odd value, is unknown and left alone.
function ageOf(bot, e) {
  const m = meta(bot, e, "baby");
  if (!m.known || (m.value !== undefined && typeof m.value !== "boolean")) return "unknown";
  return m.value ? "baby" : "adult";
}
// Sheep: bits 0-3 of "wool" are the color, 0x10 = sheared. Nothing sent = white with its wool on.
function hasWool(bot, e) {
  const m = meta(bot, e, "wool");
  if (!m.known) return false;
  return m.value === undefined || (typeof m.value === "number" && !(m.value & 0x10));
}
// Tamed (0x02) or saddled (0x04) horses and llamas are somebody's, not farm animals.
const isOwned = (bot, e) => { if (!RIDDEN.has(e.name)) return false; const v = meta(bot, e, "flags").value; return typeof v === "number" && !!(v & 0x06); };
const isDead = (bot, e) => { const v = meta(bot, e, "health").value; return typeof v === "number" && v <= 0; };

// Every ranch animal in the pen: { cow: { adults: [e], babies: [e], unknown: [e] } }.
//   nameOf(bot, e) -> name tag text, or null when it can't be read (a tagged animal is then left alone)
//   settled(e) -> false while the entity is so new its data may not have arrived
function census(bot, area, { protect = [], nameOf = null, settled = () => true } = {}) {
  const out = {}, never = new Set(protect.map(n => n.toLowerCase()));
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false || !Object.hasOwn(ANIMALS, e.name) || !area.inside(e.position) || isDead(bot, e)) continue;
    const s = out[e.name] = out[e.name] || { adults: [], babies: [], unknown: [] };
    const tag = meta(bot, e, "custom_name").value;
    let name = "";
    if (tag) { try { name = nameOf ? nameOf(bot, e) : null; } catch { name = null; } }
    if (name === null || never.has(String(name).toLowerCase()) || !settled(e) || isOwned(bot, e)) { s.unknown.push(e); continue; }
    const a = ageOf(bot, e);
    (a === "adult" ? s.adults : a === "baby" ? s.babies : s.unknown).push(e);
  }
  return out;
}

// The server allows only so many animals in a chunk. Everything counts: babies, other kinds,
// named ones, and animals outside the pen but in the same chunk.
const chunkOf = p => `${Math.floor(p.x / 16)},${Math.floor(p.z / 16)}`;
function inChunk(bot, key) {
  return Object.values(bot.entities || {}).filter(e => e?.position && e.isValid !== false && (e.type === "animal" || Object.hasOwn(ANIMALS, e.name)) && chunkOf(e.position) === key && !isDead(bot, e)).length;
}
// How many more animals fit in the chunks the pen touches.
function roomIn(bot, area, limit) {
  let n = 0;
  for (let x = Math.floor(area.lo.x / 16); x <= Math.floor(area.hi.x / 16); x++) for (let z = Math.floor(area.lo.z / 16); z <= Math.floor(area.hi.z / 16); z++) n += Math.max(0, limit - inChunk(bot, `${x},${z}`));
  return n;
}

// Does this way of getting products (kill, shear, lay) still have something to bring in? Products
// with a stock target decide; when none has one, there is no limit. food: meat still asked for,
// which is worth killing for even with every target met.
function wanted(species, cfg, by, stock, food = 0) {
  const list = Object.entries(ANIMALS[species].products).filter(([, p]) => p.by === by);
  if (!list.length) return false;
  if (food > 0 && list.some(([, p]) => p.food)) return true;
  const aimed = list.filter(([k]) => cfg.targets?.[k] > 0);
  return !aimed.length || aimed.some(([k, p]) => stock(p.items) < cfg.targets[k]);
}
// What one species needs now, from its settings { on, keep, max, kill, shear, breed, targets }.
// room: how many more animals the chunk limit allows.
//   breed: babies to make; kill: adults over the breeding stock; shear: whether to shear
function plan(species, cfg, { adults, babies, unknown = 0 }, stock, food = 0, room = Infinity) {
  const kill = cfg.kill && wanted(species, cfg, "kill", stock, food);
  const total = adults + babies + unknown;
  // Nothing to kill for: grow to the breeding stock and stop there.
  const goal = kill ? cfg.max : cfg.keep;
  // A breeding stock as big as the chunk limit would leave no room for calves, and nothing to kill.
  const keep = Math.min(cfg.keep, Math.max(2, total + room - 2));
  return { breed: cfg.breed && ANIMALS[species].feed.length && adults >= 2 ? Math.max(0, Math.min(goal - total, room)) : 0, keep,
    kill: kill ? Math.max(0, adults - keep) : 0,
    shear: !!cfg.shear && wanted(species, cfg, "shear", stock), full: total >= goal, wantKill: kill };
}
module.exports = { ANIMALS, FEED, MEAT, PRODUCTS, WOOL, box, flatDistance, chunkOf, inChunk, roomIn, census, plan, wanted, ageOf, hasWool, isDead };
