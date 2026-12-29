// Ready-made rooms. Every room is drawn the same way: x across, z away from the door, the door in
// the front wall (z = 0), y = 1 the floor (y = 0 is a hidden layer for water beds and hoppers).
// The shell depends on the way the base is spawnproofed: slab floors and roofs when blocks have to
// do it, whole blocks when light has to. Each design says what the owner still has to do.
const { Blueprint } = require("./blueprint");
const FL = 1;                                    // the floor layer
const clampOdd = (n, lo, hi) => { n = Math.max(lo, Math.min(hi, Math.round(Number(n) || lo))); return n % 2 ? n : n + 1; };
const num = (n, lo, hi, d) => { n = Math.round(Number(n)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

// style: { wall, slab, glass, fence, blocks: bool (slab floors and roofs) }
function shell(style, w, h, d, { floor = true } = {}) {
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
  const pairs = num(o.length, 1, 12, 4), tiers = num(o.tiers, 1, 4, 3), aisles = num(o.aisles, 1, 5, 1), barrel = o.container === "barrel";
  const inner = aisles * 5, w = clampOdd(inner + 2, 7, 27), depth = pairs * 2 + (aisles > 1 ? 2 : 1), h = Math.max(tiers + 1, 3) + 2;
  const bp = shell(style, w, h, depth + 2), z0 = aisles > 1 ? 2 : 1;
  for (let a = 0; a < aisles; a++) for (const [x, facing] of [[1 + a * 5, "east"], [5 + a * 5, "west"]]) for (let k = 0; k < pairs; k++) for (let t = 1; t <= tiers; t++) {
    const z = z0 + k * 2;
    if (barrel) { bp.on(x, FL + t, z, "barrel", { facing }); bp.on(x, FL + t, z + 1, "barrel", { facing }); } else chestPair(bp, x, FL + t, z, facing);
  }
  if (aisles > 1) for (let x = 1; x < w - 1; x++) bp.reserve(x, FL + 1, 1).reserve(x, FL + 2, 1);
  bp.label = "Storage room"; const doubles = pairs * tiers * aisles * 2;
  bp.notes = [barrel ? `${doubles * 2} barrels` : `${doubles} double chests`, "Register the chests on the storage pages (or let the storage bot find them)."];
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
  bp.label = "Furnace room"; bp.notes = [`${list.length} furnaces${auto ? `, ${auto} self-feeding smelters (top chest: what to smelt, chest beside it: fuel, bottom chest: result)` : ""}`];
  return bp;
}
// ---- Villager trading hall: a cell for each villager, its job block in front, trade over the top of it.
const STATIONS = { librarian: "lectern", farmer: "composter", fletcher: "fletching_table", cleric: "brewing_stand", toolsmith: "smithing_table", weaponsmith: "grindstone", armorer: "blast_furnace", mason: "stonecutter", cartographer: "cartography_table", shepherd: "loom", leatherworker: "cauldron", butcher: "smoker", fisherman: "barrel" };
function trading(style, o) {
  const jobs = Array.isArray(o.jobs) ? o.jobs.filter(j => STATIONS[j]) : [], n = Math.max(2, Math.min(60, num(o.villagers, 2, 60, Math.max(8, jobs.length)))), per = Math.ceil(n / 2);
  const bp = shell(style, 9, 5, per * 2 + 1), list = Array.from({ length: n }, (_, i) => jobs.length ? jobs[i % jobs.length] : "librarian");
  for (const [cell, front, facing] of [[1, 2, "east"], [7, 6, "west"]]) {
    for (let z = 2; z < per * 2; z += 2) for (const x of [cell, front]) { bp.pad(x, z); bp.fill(x, FL + 1, z, x, FL + 3, z, style.wall); }
    for (let k = 0; k < per; k++) {
      const z = 1 + k * 2, job = list[k * 2 + (cell === 1 ? 0 : 1)];
      bp.set(front, FL + 3, z, style.wall);
      if (!job) { bp.pad(front, z); bp.fill(front, FL + 1, z, front, FL + 2, z, style.wall); bp.pad(cell, z); bp.fill(cell, FL + 1, z, cell, FL + 3, z, style.wall); continue; }
      const block = STATIONS[job], props = block === "grindstone" ? { face: "floor", facing } : /^(lectern|blast_furnace|stonecutter|loom|smoker|barrel)$/.test(block) ? { facing } : {};
      bp.on(front, FL + 1, z, block, props);
      for (const [x, y] of [[front, FL + 2], [cell, FL + 1], [cell, FL + 2]]) bp.reserve(x, y, z);
    }
  }
  bp.label = "Villager trading hall";
  bp.notes = [`${n} villager cells`, "To put a villager in: take out the job block in front, push the villager into the cell, put the block back. Trade over the top of it."];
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
  for (let r = 0; r < rows; r++) for (const [head, foot, facing] of [[1, 2, "west"], [7, 6, "east"]]) if (i++ < n) { const z = 1 + r * 2; bp.on(foot, FL + 1, z, "red_bed", { facing, part: "foot" }); bp.on(head, FL + 1, z, "red_bed", { facing, part: "head" }); }
  bp.on(4, FL + 1, depth, "ender_chest", { facing: "north" }); bp.label = "Bedroom"; bp.notes = [`${n} beds, an ender chest`];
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

// name -> { label, about, make(style, options), options for the page }
const N = (key, label, def, min, max) => ({ key, label, type: "number", def, min, max });
const ROOMS = {
  storage: { label: "Storage room", make: storage, options: [N("length", "Double chests along each wall", 4, 1, 12), N("tiers", "Chests stacked", 3, 1, 4), N("aisles", "Aisles", 1, 1, 5), { key: "container", label: "Made of", type: "select", def: "chest", choices: ["chest", "barrel"] }] },
  trading: { label: "Villager trading hall", make: trading, options: [N("villagers", "Villagers", 10, 2, 60), { key: "jobs", label: "Jobs, repeated in this order", type: "multi", def: ["librarian"], choices: Object.keys(STATIONS) }] },
  mobtower: { label: "Mob tower (XP farm)", make: mobTower, options: [] },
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
