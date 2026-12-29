// Ready-made rooms. Every room is drawn the same way: x across, z away from the door, the door in
// the front wall (z = 0), y = 1 the floor (y = 0 is a hidden layer for water beds and hoppers).
// The shell depends on the way the base is spawnproofed: slab floors and roofs when blocks have to
// do it, whole blocks when light has to. Each design says what the owner still has to do.
const { Blueprint } = require("./blueprint");
const FL = 1;                                    // the floor layer
const clampOdd = (n, lo, hi) => { n = Math.max(lo, Math.min(hi, Math.round(Number(n) || lo))); return n % 2 ? n : n + 1; };
const words = n => String(n).replace(/_/g, " ");
const num = (n, lo, hi, d) => { n = Math.round(Number(n)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

// style: { wall, slab, glass, fence, blocks: bool (slab floors and roofs) }
// low: rooms for the End, two blocks high inside. An enderman needs three free ones to teleport in.
function shell(style, w, h, d, { floor = true, low = 4 } = {}) {
  if (style.low && h <= 6) h = low;
  const bp = new Blueprint(w, FL + h, d), top = FL + h - 1;
  bp.fill(0, FL, 0, w - 1, top, d - 1, "air");
  if (floor) style.blocks ? bp.fill(1, FL, 1, w - 2, FL, d - 2, style.slab, { type: "bottom" }) : bp.fill(1, FL, 1, w - 2, FL, d - 2, style.wall);
  for (let y = FL; y < top; y++) { bp.fill(0, y, 0, w - 1, y, 0, style.wall); bp.fill(0, y, d - 1, w - 1, y, d - 1, style.wall); bp.fill(0, y, 0, 0, y, d - 1, style.wall); bp.fill(w - 1, y, 0, w - 1, y, d - 1, style.wall); }
  roof(bp, style, 0, top, 0, w - 1, d - 1);
  bp.door = { x: Math.floor(w / 2), y: FL, z: 0 }; bp.top = top;
  bp.pad = (x, z) => bp.set(x, FL, z, style.wall);
  bp.on = (x, y, z, name, props) => { if (y === FL + 1) bp.pad(x, z); return bp.set(x, y, z, name, props); };
  return bp;
}
const roof = (bp, style, x1, y, z1, x2, z2) => style.blocks ? bp.fill(x1, y, z1, x2, y, z2, style.slab, { type: "bottom" }) : bp.fill(x1, y, z1, x2, y, z2, style.wall);

// Two chests side by side along z. facing: the way they open.
function chestPair(bp, x, y, z, facing) {
  const left = facing === "east" ? z : z + 1, right = facing === "east" ? z + 1 : z;   // the left half's partner is clockwise of the front
  bp.on(x, y, left, "chest", { facing, type: "left" }); bp.on(x, y, right, "chest", { facing, type: "right" });
}
function chestPairX(bp, x, y, z, facing) {
  const left = facing === "north" ? x : x + 1, right = facing === "north" ? x + 1 : x;
  bp.on(left, y, z, "chest", { facing, type: "left" }); bp.on(right, y, z, "chest", { facing, type: "right" });
}

// ---- Storage: walls of double chests on both sides of each aisle.
function storage(style, o) {
  const pairs = num(o.length, 1, 12, 4), tiers = Math.min(num(o.tiers, 1, 4, 3), style.low ? 2 : 4), aisles = num(o.aisles, 1, 5, 1), barrel = o.container === "barrel";
  const inner = aisles * 5, w = clampOdd(inner + 2, 7, 27), gaps = style.low ? Math.floor((pairs - 1) / 4) : 0, depth = pairs * 2 + gaps + (aisles > 1 ? 2 : 1), h = Math.max(tiers + 1, 3) + 2;   // gaps: a piece of wall every four chests, for a torch
  const bp = shell(style, w, h, depth + 2), z0 = aisles > 1 ? 2 : 1;
  for (let a = 0; a < aisles; a++) for (const [x, facing] of [[1 + a * 5, "east"], [5 + a * 5, "west"]]) for (let k = 0; k < pairs; k++) for (let t = 1; t <= tiers; t++) {
    const z = z0 + k * 2 + (gaps && Math.floor(k / 4));
    if (gaps && k && k % 4 === 0) bp.on(x, FL + t, z - 1, style.wall);
    if (barrel) { bp.on(x, FL + t, z, "barrel", { facing }); bp.on(x, FL + t, z + 1, "barrel", { facing }); } else chestPair(bp, x, FL + t, z, facing);
  }
  if (aisles > 1) for (let x = 1; x < w - 1; x++) bp.reserve(x, FL + 1, 1).reserve(x, FL + 2, 1);
  bp.label = "Storage room"; const doubles = pairs * tiers * aisles * 2;
  bp.notes = [barrel ? `${doubles * 2} barrels` : `${doubles} double chests`, "Register the chests on the storage pages (or let the storage bot find them).", ...(style.low ? ["In the End chests stand two high at most: a higher room would let endermen teleport in."] : [])];
  return bp;
}
// ---- Furnaces along both walls, and self-feeding smelters at the far end if asked for.
function furnaces(style, o) {
  const list = [["furnace", num(o.furnaces, 0, 64, 16)], ["blast_furnace", num(o.blastFurnaces, 0, 32, 0)], ["smoker", num(o.smokers, 0, 32, 0)]].flatMap(([n, c]) => Array(c).fill(n));
  const auto = num(o.autoSmelters, 0, 12, 0), rows = Math.max(1, Math.ceil(list.length / 4)), autoLen = Math.ceil(auto / 2) * 2;
  const depth = (list.length ? rows : 0) + autoLen + 3, h = auto ? 8 : 6, bp = shell(style, 7, h, depth + 2);
  let i = 0;
  for (let r = 0; r < rows && i < list.length; r++) for (const [x, facing] of [[1, "east"], [5, "west"]]) for (const t of [1, 2]) if (i < list.length) bp.on(x, FL + t, 1 + r, list[i++], { facing, lit: "false" });
  // One smelter is two blocks wide: input chest, hopper, furnace, hopper, output chest in a stack,
  // and next to it a fuel chest over a hopper that feeds the furnace from the side.
  for (let k = 0; k < auto; k++) {
    const [x, facing] = k % 2 ? [5, "west"] : [1, "east"], z = (list.length ? rows : 0) + 1 + Math.floor(k / 2) * 2;
    bp.on(x, FL + 1, z, "chest", { facing, type: "single" }); bp.set(x, FL + 2, z, "hopper", { facing: "down" });
    bp.set(x, FL + 3, z, "furnace", { facing, lit: "false" }); bp.set(x, FL + 4, z, "hopper", { facing: "down" }); bp.set(x, FL + 5, z, "chest", { facing, type: "single" });
    bp.on(x, FL + 1, z + 1, style.wall); bp.set(x, FL + 2, z + 1, style.wall); bp.set(x, FL + 3, z + 1, "hopper", { facing: "north" }); bp.set(x, FL + 4, z + 1, "chest", { facing, type: "single" });
  }
  chestPairX(bp, 2, FL + 1, depth, "north"); bp.on(4, FL + 1, depth, "crafting_table");
  if (auto) for (let x = 2; x <= 4; x++) for (let z = 1; z <= depth; z++) bp.reserve(x, FL + 3, z);   // nothing between you and the chests on top
  bp.label = "Furnace room"; bp.notes = [`${list.length} furnaces${auto ? `, ${auto} self-feeding smelters (top chest: what to smelt, chest beside it: fuel, bottom chest: result)` : ""}`];
  return bp;
}
// ---- Villager trading hall: a cell for each villager, its job block in front, trade over the top of it.
const STATIONS = { librarian: "lectern", farmer: "composter", fletcher: "fletching_table", cleric: "brewing_stand", toolsmith: "smithing_table", weaponsmith: "grindstone", armorer: "blast_furnace", mason: "stonecutter", cartographer: "cartography_table", shepherd: "loom", leatherworker: "cauldron", butcher: "smoker", fisherman: "barrel" };
// perChunk: servers allow only so many villagers in a chunk. The spots repeat every 16 blocks, so no
// 16 x 16 area, wherever the chunk borders are, holds more than that.
function trading(style, o, { stations = true, supplies = false } = {}) {
  const jobs = Array.isArray(o.jobs) ? o.jobs.filter(j => STATIONS[j]) : [], n = Math.max(2, Math.min(200, num(o.villagers, 2, 200, Math.max(8, jobs.length)))), per = Math.ceil(n / 2);
  const side = Math.max(1, Math.min(8, Math.floor(num(o.perChunk, 2, 16, 16) / 2))), spots = new Map(Array.from({ length: per }, (_, k) => [1 + Math.floor(k * 16 / side), k])), last = Math.max(...spots.keys());
  const bp = shell(style, 9, 5, last + 2 + (supplies ? 1 : 0)), list = Array.from({ length: n }, (_, i) => jobs.length ? jobs[i % jobs.length] : "librarian");
  for (const [cell, front, facing] of [[1, 2, "east"], [7, 6, "west"]]) for (let z = 1; z <= last + (supplies ? 1 : 0); z++) {
    const k = spots.get(z), job = k === undefined ? null : list[k * 2 + (cell === 1 ? 0 : 1)];
    if (!job) { for (const x of [cell, front]) { bp.pad(x, z); bp.fill(x, FL + 1, z, x, style.low ? FL + 2 : FL + 3, z, style.wall); } continue; }
    if (!style.low) bp.set(front, FL + 3, z, style.wall); if (stations) bp.pad(front, z);
    if (!stations) style.blocks ? bp.set(cell, FL, z, style.glass) : bp.pad(cell, z);   // nothing appears on glass or a slab while the cell is empty
    // A trapdoor closes the upper half: with the job block taken out no grown villager fits through what is left.
    bp.set(front, FL + 2, z, `${style.wood || "oak"}_trapdoor`, { facing: "south", half: "top", open: "false" });
    const block = STATIONS[job], props = block === "grindstone" ? { face: "floor", facing } : /^(lectern|blast_furnace|stonecutter|loom|smoker|barrel)$/.test(block) ? { facing } : {};
    if (stations) bp.on(front, FL + 1, z, block, props); else bp.reserve(front, FL + 1, z);
    for (const y of [FL + 1, FL + 2]) bp.reserve(cell, y, z);
  }
  if (supplies) chestPairX(bp, 3, FL + 1, last + 1, "north");
  bp.villagers = [...spots.keys()].flatMap(z => [[1, z], [7, z]]).slice(0, n);
  bp.label = supplies ? "Librarian hall" : "Villager trading hall";
  bp.notes = [`${n} villager cells, at most ${side * 2} in any chunk`, stations ? "To put a villager in: take out the job block in front, open the trapdoor over it, push the villager into the cell, close both again. Trade through the gap." : "To put a villager in: open the trapdoor and push it into the cell, then close it. There are no lecterns yet: a free one would be taken by the wrong villager. Put them in when a villager is in its cell, or let the plugin that rerolls librarians do it. Its supplies go in the chest at the end."];
  return bp;
}
// ---- Villagers that breed by themselves: beds, a field, and a farmer who shares what it grows.
// Each bed is room for one villager. When one is moved out, another is born.
const FIELD = { wheat: "wheat", carrots: "carrots", potatoes: "potatoes", beetroots: "beetroots" };
function breeder(style, o) {
  const beds = num(o.beds, 3, 9, 9), crop = FIELD[o.crop] || "wheat", bp = shell(style, 11, 6, 18, { low: 5 }), first = 4;
  for (let x = 1; x <= 9; x++) { bp.pad(x, 3); bp.set(x, FL + 1, 3, x >= 4 && x <= 6 ? style.gate : style.fence, x >= 4 && x <= 6 ? { facing: "south", open: "false" } : {}); }
  for (let x = 1; x <= 9; x++) for (let j = 0; j < 9; j++) {
    const z = first + j; bp.reserve(x, FL + 1, z);
    if (x === 5 && j === 4) { bp.fill(4, 0, z, 6, 0, z, style.wall); bp.set(5, 0, z - 1, style.wall).set(5, 0, z + 1, style.wall); bp.set(x, FL, z, "water", { level: "0" }); continue; }
    bp.set(x, FL, z, "farmland", { moisture: "0" }); bp.set(x, FL + 1, z, crop, SEED_BLOCK[crop]?.[1]); bp.bright.set(bp.at(x, FL + 1, z), 9);
  }
  // A walk between field and beds, with the farmer's composter at both ends.
  for (const x of [1, 9]) bp.on(x, FL + 1, 13, "composter"); for (let x = 2; x <= 8; x++) for (const y of [FL + 1, FL + 2]) bp.reserve(x, y, 13);
  for (let x = 1; x <= 9; x++) { if (x > beds) { bp.pad(x, 14); bp.pad(x, 15); continue; } bp.on(x, FL + 1, 14, "white_bed", { facing: "south", part: "foot" }); bp.on(x, FL + 1, 15, "white_bed", { facing: "south", part: "head" }); for (const z of [14, 15]) for (const y of [FL + 2, FL + 3]) bp.reserve(x, y, z); }
  for (let x = 1; x <= 9; x++) bp.set(x, FL + 1, 16, style.wall);   // nobody falls behind the beds
  bp.villagers = Array.from({ length: beds }, (_, i) => [1 + i, 14]);
  bp.label = "Villager breeding room";
  bp.notes = [`${beds} beds, so up to ${beds} villagers, and a field of ${words(crop)} that feeds them`, "Bring the first two villagers in through the gates. They farm, share the food and breed by themselves. Move the young ones out when they have grown up and new ones are born.", "In the End and the Nether a bed blows up when a player clicks it, also to wake a villager. The villagers themselves can sleep there."];
  return bp;
}
// ---- Brewing: stands along the walls, water that never runs out at the far end.
function brewing(style, o) {
  const n = num(o.stands, 1, 24, 6), rows = Math.ceil(n / 2), depth = rows + 3, bp = shell(style, 7, 5, depth + 2);
  let i = 0; for (let r = 0; r < rows; r++) for (const x of [1, 5]) if (i++ < n) bp.on(x, FL + 1, 1 + r, "brewing_stand");
  chestPair(bp, 1, FL + 1, rows + 1, "east"); chestPair(bp, 5, FL + 1, rows + 1, "west");
  bp.fill(1, 0, depth - 1, 5, 0, depth, style.wall); for (const x of [2, 3, 4]) { bp.set(x, FL, depth, "water", { level: "0" }); }
  for (const x of [1, 5]) bp.pad(x, depth);
  bp.label = "Brewing room"; bp.notes = [`${n} brewing stands and a water pool for bottles`];
  return bp;
}
// ---- Enchanting: the table with 15 bookshelves (level 30), air left free between them.
function enchanting(style) {
  const bp = shell(style, 9, 5, 9);
  for (let x = 2; x <= 6; x++) for (let z = 2; z <= 6; z++) if ((x === 2 || x === 6 || z === 2 || z === 6) && !(x === 4 && z === 2)) bp.on(x, FL + 1, z, "bookshelf");
  bp.on(4, FL + 1, 4, "enchanting_table");
  for (let x = 3; x <= 5; x++) for (let z = 3; z <= 5; z++) for (const y of [FL + 1, FL + 2]) bp.reserve(x, y, z);
  bp.reserve(4, FL + 1, 2).reserve(4, FL + 2, 2);
  bp.on(1, FL + 1, 1, "grindstone", { face: "floor", facing: "south" }); bp.on(7, FL + 1, 1, "anvil", { facing: "north" }); bp.on(1, FL + 1, 7, "chest", { facing: "east", type: "single" });
  bp.label = "Enchanting room"; bp.notes = ["Enchanting table with 15 bookshelves: full level 30 enchants", "Put lapis in the chest."];
  return bp;
}
function anvils(style, o) {
  const n = num(o.anvils, 1, 12, 5), w = clampOdd(n + 2, 7, 15), bp = shell(style, w, 5, 7);
  const from = Math.floor((w - n) / 2); for (let i = 0; i < n; i++) bp.on(from + i, FL + 1, 5, "anvil", { facing: "west" });
  chestPair(bp, 1, FL + 1, 1, "east"); chestPair(bp, w - 2, FL + 1, 1, "west"); bp.on(1, FL + 1, 3, "grindstone", { face: "floor", facing: "east" });
  bp.label = "Anvil room"; bp.notes = [`${n} anvils in a row, chests for books and gear`];
  return bp;
}
function workshop(style) {
  const bp = shell(style, 7, 5, 9), left = ["crafting_table", "stonecutter", "smithing_table", "loom", "cartography_table"], right = ["crafting_table", "fletching_table", "furnace", "blast_furnace", "smoker"];
  left.forEach((n, i) => bp.on(1, FL + 1, 1 + i, n, /stonecutter|loom/.test(n) ? { facing: "east" } : {})); right.forEach((n, i) => bp.on(5, FL + 1, 1 + i, n, /furnace|smoker/.test(n) ? { facing: "west", lit: "false" } : {}));
  chestPairX(bp, 2, FL + 1, 7, "north"); bp.label = "Workshop"; bp.notes = ["One of every work block"];
  return bp;
}
function bedroom(style, o) {
  const n = num(o.beds, 1, 16, 4), rows = Math.ceil(n / 2), depth = rows * 2 + 1, bp = shell(style, 9, 5, depth + 2); let i = 0;
  for (let r = 0; r < rows; r++) for (const [head, foot, facing] of [[1, 2, "west"], [7, 6, "east"]]) if (i++ < n) { const z = 1 + r * 2; bp.on(foot, FL + 1, z, "white_bed", { facing, part: "foot" }); bp.on(head, FL + 1, z, "white_bed", { facing, part: "head" }); }
  bp.on(4, FL + 1, depth, "ender_chest", { facing: "north" }); bp.label = "Bedroom"; bp.notes = [`${n} beds, an ender chest`, "In the End and the Nether beds blow up when somebody clicks them."];
  return bp;
}
// ---- A pen for animals: a fence and a gate across the front. The owner brings the animals.
function pen(style, o) {
  const w = clampOdd(num(o.width, 5, 31, 9) + 2, 7, 33), inner = num(o.length, 3, 32, 9), bp = shell(style, w, 5, inner + 5), g = Math.floor(w / 2);
  for (let x = 1; x < w - 1; x++) { bp.pad(x, 3); bp.set(x, FL + 1, 3, x === g ? style.gate : style.fence, x === g ? { facing: "south", open: "false" } : {}); }
  bp.label = "Animal pen"; bp.notes = [`Pen of ${w - 2} x ${inner} blocks behind a fence gate`, "Lead the animals in through the gate, then add the pen on the Animal farming page."];
  return bp;
}

// ---- Farms
const SEED_BLOCK = { wheat: ["wheat", { age: "0" }], carrots: ["carrots", { age: "0" }], potatoes: ["potatoes", { age: "0" }], beetroot: ["beetroots", { age: "0" }], pumpkin: ["pumpkin_stem", { age: "0" }], melon: ["melon_stem", { age: "0" }] };
// Crops in 9 x 9 plots around a water block, one crop per row. The farm bot harvests them.
function crops(style, o) {
  const plots = num(o.plots, 1, 6, 1), list = (Array.isArray(o.crops) ? o.crops : ["wheat"]).filter(c => SEED_BLOCK[c]); if (!list.length) list.push("wheat");
  const depth = 1 + plots * 9, bp = shell(style, 11, 6, depth + 2);
  for (let k = 0; k < plots; k++) for (let x = 1; x <= 9; x++) for (let j = 0; j < 9; j++) {
    const z = 2 + k * 9 + j;
    if (x === 5 && j === 4) { bp.fill(4, 0, z, 6, 0, z, style.wall); bp.set(5, 0, z - 1, style.wall).set(5, 0, z + 1, style.wall); bp.set(x, FL, z, "water", { level: "0" }); bp.reserve(x, FL + 1, z); continue; }
    const crop = list[(x - 1) % list.length], fruit = crop === "pumpkin" || crop === "melon";
    bp.reserve(x, FL + 1, z);
    if (fruit && (list.length === 1 ? x % 2 === 0 : j % 2 === 1)) { bp.set(x, FL, z, "dirt"); bp.bright.set(bp.at(x, FL + 1, z), 9); continue; }   // room for the fruit
    bp.set(x, FL, z, "farmland", { moisture: "0" }); if (o.plant !== false) bp.set(x, FL + 1, z, ...SEED_BLOCK[crop]);
    bp.bright.set(bp.at(x, FL + 1, z), 9);
  }
  bp.label = "Crop farm"; bp.notes = [`${plots} plot${plots > 1 ? "s" : ""} of 9 x 9: ${list.join(", ")}`, "Add it on the Farming page: corners are the first and last farmland blocks."];
  bp.cropFarm = true;
  return bp;
}
// The part the three automatic farms share: a stream in the floor that carries drops to the front,
// hoppers under its end, chests in front of the glass. Water runs from z = LAST to z = FIRST.
const FIRST = 4, LAST = 11;
function streamFarm(style, w, h) {
  const bp = shell(style, w, h, 13, { floor: true });
  bp.fill(1, FL + 2, 3, w - 2, bp.top - 1, 3, style.glass);           // glass between the aisle and the farm
  bp.lateFill(1, FL + 3, 3, w - 2, bp.top - 1, 3, 8); bp.sealed.push({ x1: 1, x2: w - 2, y1: FL + 1, y2: bp.top - 1, z1: 4, z2: 11 });
  bp.fill(1, FL + 1, 3, w - 2, FL + 1, 3, style.wall); for (let x = 1; x < w - 1; x++) bp.pad(x, 3);
  return bp;
}
function stream(bp, style, x) {
  for (let z = FIRST + 1; z <= LAST; z++) bp.set(x, FL + 1, z, style.wall);
  bp.set(x, FL + 1, FIRST, "hopper", { facing: "north" });
  for (let z = FIRST; z < LAST; z++) bp.set(x, FL + 2, z, "water", { flow: "true" });
  bp.set(x, FL + 2, LAST, "water", { level: "0" });
}
// Cactus grows into a fence and breaks itself; the pieces fall past it into the water.
function cactus(style, o) {
  const cols = Math.max(2, Math.min(12, num(o.columns, 2, 12, 4))), even = cols + cols % 2, w = even * 2 + 3, bp = streamFarm(style, w, 9);
  for (let x = 1; x < w - 1; x++) { stream(bp, style, x); }
  for (let x = 1; x + 1 < w - 1; x += 2) chestPairX(bp, x, FL + 1, 3, "north"); if ((w - 2) % 2) bp.on(w - 2, FL + 1, 3, "chest", { facing: "north", type: "single" });
  for (let c = 1; c <= even; c++) for (const z of [6, 8, 10]) { bp.set(c * 2, FL + 3, z, style.wall); bp.set(c * 2, FL + 4, z, "sand"); bp.set(c * 2, FL + 5, z, "cactus", { age: "0" }); bp.reserve(c * 2, FL + 6, z); }
  for (let x = 3; x < w - 1; x += 4) for (let z = FIRST; z <= LAST; z++) bp.set(x, FL + 6, z, style.fence);
  bp.label = "Cactus farm"; bp.notes = [`${even * 3} cactus plants, works by itself while somebody is close enough to keep the area loaded`, "Some pieces fall back onto a cactus and are lost. That is normal for this kind of farm."];
  return bp;
}
// Pistons pushed by observers. kind: pumpkin, melon or sugar_cane. Each unit is two rows with one stream.
function pistonFarm(style, kind, o) {
  const units = num(o.rows, 1, 3, 1), w = units * 7 + 2, cane = kind === "sugar_cane", bp = streamFarm(style, w, cane ? 8 : 7);
  const P = cane ? FL + 4 : FL + 3;                                    // the level of the pistons
  for (let u = 0; u < units; u++) {
    const c = 4 + u * 7;                                               // the stream in the middle
    stream(bp, style, c);
    bp.set(c, FL + 1, 3, "chest", { facing: "north", type: "single" });
    for (const side of [-1, 1]) {
      const a = c + side * 3, b = c + side * 2, p = c + side, facing = side < 0 ? "east" : "west";
      for (let z = FIRST; z <= LAST; z++) {
        bp.fill(p, FL + 1, z, p, FL + 1, z, style.wall);
        if (cane) {
          bp.set(p, FL + 2, z, "dirt"); bp.set(p, FL + 3, z, "sugar_cane", { age: "0" }); bp.reserve(p, FL + 4, z).reserve(p, FL + 5, z); bp.bright.set(bp.at(p, FL + 3, z), 9);
          bp.set(b, FL + 3, z, style.wall); bp.set(b, P, z, "piston", { facing, extended: "false" }); bp.set(b, P + 1, z, "observer", { facing, powered: "false" });
          bp.set(a, P, z, style.wall); bp.set(a, P + 1, z, "redstone_wire");
        } else {
          const stem = z % 2 === 1;
          if (stem) { bp.set(p, FL + 2, z, "farmland", { moisture: "0" }); bp.set(p, FL + 3, z, ...SEED_BLOCK[kind]); bp.bright.set(bp.at(p, FL + 3, z), 9); bp.set(b, P, z, "observer", { facing, powered: "false" }); }
          else { bp.set(p, FL + 2, z, "dirt"); bp.reserve(p, FL + 3, z); bp.bright.set(bp.at(p, FL + 3, z), 9); bp.set(b, P, z, "piston", { facing, extended: "false" }); }
          bp.set(b, FL + 2, z, style.wall); bp.set(a, P, z, style.wall); bp.set(a, P + 1, z, "redstone_wire");
        }
        // Closed in underneath, so nothing can stand in there.
        for (const x of [a, b]) for (let y = FL + 1; y < P; y++) if (bp.isAir(x, y, z)) bp.set(x, y, z, style.wall);
      }
      for (let z = FIRST; z <= LAST; z++) bp.reserve(c, FL + 3, z);
    }
  }
  const label = { pumpkin: "Pumpkin farm", melon: "Melon farm", sugar_cane: "Sugar cane farm" }[kind];
  bp.label = label; bp.notes = [`${units * 16} ${cane ? "canes" : "places: half stems, half fruit"}, harvested by pistons into the chest at the front`];
  return bp;
}
// ---- Mob tower for XP: monsters appear in the dark room on top, water pushes them down a 22-block
// drop that leaves zombies, skeletons and creepers with half a heart, and they are hit through a gap at the bottom.
function mobTower(style) {
  const W = 20, D = 27, canal = FL + 21, bp = new Blueprint(W, canal + 5, D), off = 7;   // the tower's own z starts at off
  const Z = z => z + off, top = canal + 4;
  // The room at the bottom: x 7..12, z 0..Z(8)
  bp.fill(7, FL, 0, 12, FL + 4, Z(8), "air");
  for (let y = FL; y < FL + 4; y++) { bp.fill(7, y, 0, 7, y, Z(8), style.wall); bp.fill(12, y, 0, 12, y, Z(8), style.wall); bp.fill(8, y, 0, 11, y, 0, style.wall); bp.fill(8, y, Z(8), 11, y, Z(8), style.wall); }
  style.blocks ? bp.fill(8, FL, 1, 11, FL, Z(7), style.slab, { type: "bottom" }) : bp.fill(8, FL, 1, 11, FL, Z(7), style.wall);
  roof(bp, style, 7, FL + 4, 0, 12, Z(8));
  // The shaft, 2 x 2 inside.
  for (let y = FL; y < canal; y++) { bp.fill(8, y, Z(8), 11, y, Z(11), style.wall); if (y > FL) bp.fill(9, y, Z(9), 10, y, Z(10), "air"); }
  // Drops: hoppers under the landing spot, a double chest in the floor in front.
  for (const x of [9, 10]) { for (const z of [Z(10), Z(9), Z(8)]) bp.set(x, FL, z, "hopper", { facing: "north" }); bp.set(x, FL + 1, Z(8), style.slab, { type: "top" }); }
  bp.set(9, FL, Z(7), "chest", { facing: "north", type: "left" }); bp.set(10, FL, Z(7), "chest", { facing: "north", type: "right" });
  for (const x of [9, 10]) bp.reserve(x, FL + 1, Z(7)).reserve(x, FL + 2, Z(7));
  bp.lateFill(9, FL, Z(7), 10, FL, Z(10), 1);   // together with the walls: nobody gets to them once the shaft stands
  // The dark room: four pads, water canals in a cross between them.
  bp.fill(0, canal, Z(0), 19, top, Z(19), "air");
  const lane = v => v === 9 || v === 10;
  for (let x = 0; x < 20; x++) for (let z = 0; z < 20; z++) {
    const edge = x === 0 || z === 0 || x === 19 || z === 19, hole = lane(x) && lane(z);
    if (edge) { bp.fill(x, canal, Z(z), x, top - 1, Z(z), style.wall); continue; }
    if (hole) continue;
    if (lane(x) || lane(z)) {
      bp.set(x, canal, Z(z), style.wall);
      const far = lane(x) ? (z === 1 || z === 18) : (x === 1 || x === 18);
      bp.set(x, canal + 1, Z(z), "water", far ? { level: "0" } : { flow: "true" });
    } else bp.set(x, canal + 1, Z(z), style.wall);
  }
  roof(bp, style, 0, top, Z(0), 19, Z(19));
  bp.lateFill(0, top, Z(0), 19, top, Z(19), 8); bp.sealed.push({ x1: 1, x2: 18, y1: canal, y2: top - 1, z1: Z(1), z2: Z(18) });
  bp.dark.push({ x1: 0, x2: 19, y1: canal + 1, y2: top - 1, z1: Z(0), z2: Z(19) }, { x1: 9, x2: 10, y1: FL + 1, y2: canal, z1: Z(9), z2: Z(10) });
  bp.door = { x: 9, y: FL, z: 0 }; bp.top = top; bp.label = "Mob tower (XP)";
  bp.notes = ["Stand in front of the gap at the bottom and hit the monsters' feet. They arrive with half a heart left.", "The room on top is dark on purpose: it is the only place in the base where monsters can appear. Other dark places within 128 blocks slow it down."];
  return bp;
}

// ---- Enderman grinder, for the End only. Endermen spawn on an open pad high above, walk about, step on
// open trapdoors in the middle (mobs take those for floor) and drop down a shaft. The player stands under a
// ceiling of 2 1/2 blocks, which an enderman (2.9 tall) can't get under, and hits their legs from there.
// Heights: nothing spawns within 24 blocks of a player, and mobs over 32 blocks away stand still. Without a
// lure the whole pad has to lie between the two. With an endermite in the middle of the hole they come from
// far, and the pad goes up to 42, where the fall leaves them almost dead.
function enderGrinder(style, o) {
  const lure = o.lure === "endermite", W = 19, C = 9, pad = FL + (lure ? 42 : 27), front = 8, back = 10, bp = new Blueprint(W, pad + 4, W);   // hole and shaft: x 8..10, z 8..10
  // The way to the stand: a normal doorway, then the low ceiling.
  bp.fill(7, FL, 0, 11, FL + 4, front - 1, "air");
  for (let y = FL; y < FL + 4; y++) { bp.fill(7, y, 0, 7, y, front - 1, style.wall).fill(11, y, 0, 11, y, front - 1, style.wall).fill(8, y, 0, 10, y, 0, style.wall); }
  style.blocks ? bp.fill(8, FL, 1, 10, FL, front - 1, style.slab, { type: "bottom" }) : bp.fill(8, FL, 1, 10, FL, front - 1, style.wall);
  roof(bp, style, 7, FL + 4, 0, 11, front - 1); bp.fill(8, FL + 3, style.low ? 1 : 2, 10, FL + 3, front - 1, style.wall);
  // The shaft. Its corners stay out: nothing gets through there.
  for (let y = FL; y < pad; y++) {
    bp.fill(7, y, front, 7, y, back, style.wall).fill(11, y, front, 11, y, back, style.wall).fill(8, y, back + 1, 10, y, back + 1, style.wall);
    if (y > FL + 2) bp.fill(8, y, front - 1, 10, y, front - 1, style.wall);
    if (y > FL) bp.fill(8, y, front, 10, y, back, "air");
  }
  // Where they land: hoppers under slabs, into a double chest in the floor in front of it.
  if (o.collect !== false) {
    for (const x of [8, 9]) for (let z = front; z <= back; z++) bp.set(x, FL, z, "hopper", { facing: "north" });
    for (let z = front; z <= back; z++) bp.set(10, FL, z, "hopper", { facing: "west" });
    bp.set(8, FL, front - 1, "chest", { facing: "north", type: "left" }).set(9, FL, front - 1, "chest", { facing: "north", type: "right" });
    for (const x of [8, 9]) bp.reserve(x, FL + 1, front - 1).reserve(x, FL + 2, front - 1);
    bp.lateFill(8, FL, front - 1, 10, FL, back, 1);   // before the shaft closes over it
  } else bp.fill(8, FL, front, 10, FL, back, style.wall);
  bp.fill(8, FL + 1, front, 10, FL + 1, back, style.slab, { type: "bottom" }); bp.lateFill(8, FL + 1, front, 10, FL + 1, back, 1);
  for (let z = 1; z < front; z++) for (const y of [FL + 1, FL + 2]) bp.reserve(C, y, z);
  // The pad, with a rim they can't step over and nothing spawns on.
  bp.fill(0, pad, 0, W - 1, pad, W - 1, style.wall).fill(0, pad + 1, 0, W - 1, pad + 3, W - 1, "air");
  for (let i = 0; i < W; i++) bp.set(i, pad + 1, 0, style.rim).set(i, pad + 1, W - 1, style.rim).set(0, pad + 1, i, style.rim).set(W - 1, pad + 1, i, style.rim);
  for (let x = 8; x <= 10; x++) for (let z = front; z <= back; z++) {
    if (x === C && z === C) { lure ? bp.set(x, pad, z, style.wall) : bp.set(x, pad, z, "air"); continue; }
    const facing = z === front ? "south" : z === back ? "north" : x === 8 ? "east" : "west";
    bp.set(x, pad, z, `${style.wood}_trapdoor`, { facing, half: "top", open: "true" });
  }
  bp.dark.push({ x1: 0, x2: W - 1, y1: pad + 1, y2: pad + 3, z1: 0, z2: W - 1 }, { x1: 8, x2: 10, y1: FL + 1, y2: pad, z1: front, z2: back });
  bp.door = { x: C, y: FL, z: 0 }; bp.top = pad + 3; bp.label = "Enderman grinder (XP)";
  bp.notes = ["Stand two blocks back from the shaft, under the low ceiling, and hit their legs. Don't look at their heads.",
    lure ? "Put a named endermite in a minecart or boat on the block in the middle of the hole. Endermen come to it and arrive almost dead. Without one hardly any fall." : "It needs no endermite. Stay at the stand: endermen only walk about while a player is within 32 blocks. They arrive with a bit less than half their health.",
    "The pad on top is dark on purpose. End islands within 128 blocks slow it down, because endermen also spawn there."];
  return bp;
}

// name -> { label, about, make(style, options), options for the page }
const N = (key, label, def, min, max) => ({ key, label, type: "number", def, min, max });
const ROOMS = {
  storage: { label: "Storage room", make: storage, options: [N("length", "Double chests along each wall", 4, 1, 12), N("tiers", "Chests stacked", 3, 1, 4), N("aisles", "Aisles", 1, 1, 5), { key: "container", label: "Made of", type: "select", def: "chest", choices: ["chest", "barrel"] }] },
  trading: { label: "Villager trading hall", make: trading, options: [N("villagers", "Villagers", 10, 2, 200), N("perChunk", "At most in one chunk", 16, 2, 16), { key: "jobs", label: "Jobs, repeated in this order", type: "multi", def: ["librarian"], choices: Object.keys(STATIONS) }] },
  librarians: { label: "Librarian hall", make: (s, o) => trading(s, { ...o, jobs: ["librarian"] }, { stations: false, supplies: true }), options: [N("villagers", "Librarians", 46, 2, 200), N("perChunk", "At most in one chunk", 12, 2, 16)] },
  breeder: { label: "Villager breeding room", make: breeder, options: [N("beds", "Beds (one for each villager)", 9, 3, 9), { key: "crop", label: "Field", type: "select", def: "wheat", choices: Object.keys(FIELD) }] },
  mobtower: { label: "Mob tower (XP farm)", make: mobTower, not: "end", why: "only endermen spawn in the End, and they don't fit in it. Add the Enderman grinder instead", options: [] },
  endgrinder: { label: "Enderman grinder (XP farm)", make: enderGrinder, only: "end", apart: 40, options: [{ key: "lure", label: "Made for", type: "select", def: "no endermite", choices: ["no endermite", "endermite"] }, { key: "collect", label: "Collect what they drop", type: "check", def: true }] },
  crops: { label: "Crop farm", make: crops, options: [N("plots", "Plots of 9 x 9", 1, 1, 6), { key: "crops", label: "Crops, one per row", type: "multi", def: ["wheat", "carrots", "potatoes"], choices: Object.keys(SEED_BLOCK) }, { key: "plant", label: "Plant it too", type: "check", def: true }] },
  cactus: { label: "Cactus farm (automatic)", make: cactus, options: [N("columns", "Columns", 4, 2, 12)] },
  pumpkin: { label: "Pumpkin farm (automatic)", make: (s, o) => pistonFarm(s, "pumpkin", o), options: [N("rows", "Double rows", 1, 1, 3)] },
  melon: { label: "Melon farm (automatic)", make: (s, o) => pistonFarm(s, "melon", o), options: [N("rows", "Double rows", 1, 1, 3)] },
  sugarcane: { label: "Sugar cane farm (automatic)", make: (s, o) => pistonFarm(s, "sugar_cane", o), options: [N("rows", "Double rows", 1, 1, 3)] },
  furnace: { label: "Furnace room", make: furnaces, options: [N("furnaces", "Furnaces", 16, 0, 64), N("blastFurnaces", "Blast furnaces", 0, 0, 32), N("smokers", "Smokers", 0, 0, 32), N("autoSmelters", "Self-feeding smelters", 0, 0, 12)] },
  brewing: { label: "Brewing room", make: brewing, options: [N("stands", "Brewing stands", 6, 1, 24)] },
  enchanting: { label: "Enchanting room", make: enchanting, options: [] },
  anvil: { label: "Anvil room", make: anvils, options: [N("anvils", "Anvils", 5, 1, 12)] },
  workshop: { label: "Workshop", make: workshop, options: [] },
  pen: { label: "Animal pen", make: pen, options: [N("width", "Width", 9, 5, 31), N("length", "Length", 9, 3, 32)] },
  bedroom: { label: "Bedroom", make: bedroom, options: [N("beds", "Beds", 4, 1, 16)] }
};
module.exports = { ROOMS, FL, shell, roof, num };
