// Making things by hand, for a crew that is on its own: which raw things a list of items takes, and
// crafting and smelting them with a table and furnaces the bot sets up where it stands and takes
// along again. It never works at the build itself: whoever calls it has gone somewhere else first.
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const words = n => String(n).replace(/_/g, " ");
const sleep = ms => new Promise(r => setTimeout(r, ms));
// What a bot can find in the overworld, with the tool it takes.
const DIG = new Set(["cobblestone", "cobbled_deepslate", "andesite", "diorite", "granite", "tuff", "calcite", "dripstone_block", "sandstone", "coal", "raw_iron", "raw_copper", "raw_gold", "redstone", "lapis_lazuli", "diamond", "emerald", "obsidian"]);
const LOOSE = new Set(["dirt", "sand", "red_sand", "gravel", "clay_ball", "flint", "snowball", "sugar_cane", "cactus", "bamboo", "wheat_seeds", "wheat", "carrot", "potato", "beetroot_seeds", "beetroot", "pumpkin", "melon_slice", "kelp", "sweet_berries", "cocoa_beans", "string", "bone", "feather", "leather", "white_wool", "ink_sac", "egg", "vine", "moss_block", "mud", "ice", "packed_ice"]);
const LOG = /^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak)_log$/;
const isRaw = n => DIG.has(n) || LOOSE.has(n) || LOG.test(n);
const SMELT = { iron_ingot: "raw_iron", copper_ingot: "raw_copper", gold_ingot: "raw_gold", stone: "cobblestone", deepslate: "cobbled_deepslate", smooth_stone: "stone", glass: "sand", smooth_sandstone: "sandstone", brick: "clay_ball", terracotta: "clay", cracked_stone_bricks: "stone_bricks", cracked_deepslate_bricks: "deepslate_bricks", cracked_deepslate_tiles: "deepslate_tiles", charcoal: "oak_log", dried_kelp: "kelp", green_dye: "cactus", smooth_quartz: "quartz_block" };
const LIKED = ["cobblestone", "oak_planks", "oak_log", "coal", "iron_ingot", "stone", "sand"];
const PICKS = { wooden_pickaxe: 59, stone_pickaxe: 131, copper_pickaxe: 190, iron_pickaxe: 250, golden_pickaxe: 32, diamond_pickaxe: 1561, netherite_pickaxe: 2031 };
const PER_FURNACE = 16, MAX_FURNACES = 3; let SMELT_MS = 10000, pace = 100;
const kitCache = new WeakMap();

// All ways to make each item: name -> [{ count, cells: [{ x, y, name }], uses: Map, small }].
function recipesOf(reg) {
  let all = kitCache.get(reg); if (all) return all; all = new Map(); kitCache.set(reg, all);
  const name = id => reg.items[id]?.name;
  for (const list of Object.values(reg.recipes || {})) for (const r of list) {
    const result = name(r.result?.id); if (!result) continue; const cells = [];
    if (r.inShape) r.inShape.forEach((row, y) => row.forEach((id, x) => { if (id !== null && id !== undefined && id !== -1) cells.push({ x, y, name: name(id) }); }));
    else { const side = r.ingredients.length <= 4 ? 2 : 3; r.ingredients.forEach((id, i) => cells.push({ x: i % side, y: Math.floor(i / side), name: name(id) })); }
    if (!cells.length || cells.length > 9 || cells.some(c => !c.name)) continue;
    const uses = new Map(); for (const c of cells) uses.set(c.name, (uses.get(c.name) || 0) + 1);
    (all.get(result) || all.set(result, []).get(result)).push({ count: r.result.count || 1, cells, uses, small: cells.every(c => c.x < 2 && c.y < 2) });
  }
  return all;
}

// How to get from what is there to what is wanted: { steps, raw: Map, cannot: Map }.
// wanted: [{ item, count }]; have: Map of what may be used up. bench: the table and furnaces count too.
// bring: things nobody can find or make, but that come from elsewhere (the shop, or it has them): parts like any raw thing.
function plan(reg, wanted, have, { bench = true, bring = new Set(have.keys()) } = {}) {
  const all = recipesOf(reg), left = new Map(have), raw = new Map(), cannot = new Map(), steps = [], add = (m, k, n) => m.set(k, (m.get(k) || 0) + n), known = new Map();
  // Can it be made from raw things at all? In how many steps?
  // Parts from elsewhere only count where there is no other way: planks it has a few of are still made from logs.
  const alone = bring.size ? new Map() : null, gift = n => !!alone && bring.has(n) && (alone.has(n) ? alone.get(n) : alone.set(n, wayTo(n) === Infinity).get(n)), made = new Map();
  const wayTo = (n, path = []) => { if (isRaw(n) || n === "water_bucket") return 0; if (path.includes(n)) return Infinity; if (made.has(n)) return made.get(n); const on = [...path, n]; let best = SMELT[n] ? wayTo(SMELT[n], on) : Infinity; for (const r of all.get(n) || []) best = Math.min(best, Math.max(...[...r.uses.keys()].map(k => wayTo(k, on)))); if (!path.length || best < Infinity) made.set(n, best); return best; };
  const depth = (n, path = []) => {
    if (isRaw(n) || gift(n)) return 0; if (n === "water_bucket") return 1 + depth("bucket", path); if (path.includes(n)) return Infinity; if (known.has(n)) return known.get(n); let best = Infinity; const on = [...path, n];
    if (SMELT[n]) best = 1 + depth(SMELT[n], on);
    for (const r of all.get(n) || []) best = Math.min(best, 1 + Math.max(...[...r.uses.keys()].map(k => depth(k, on))));
    if (!path.length || best < Infinity) known.set(n, best); return best;
  };
  const score = r => { let s = 0; for (const [n, c] of r.uses) { const got = left.get(n) || 0, log = left.get(n.replace(/_planks$/, "_log")) || 0; s += depth(n) * 10 - Math.min(1, got / c) * 40 - (log && /_planks$/.test(n) ? 20 : 0) - (raw.has(n) ? 4 : 0) - (LIKED.includes(n) || n.startsWith("oak_") ? 5 : 0) + (n === "bamboo" ? 30 : 0); } return s / r.uses.size + r.cells.length / 100; };
  const take = (n, count) => { const got = Math.min(count, left.get(n) || 0); if (got) left.set(n, left.get(n) - got); return count - got; };
  function need(n, count) {
    count = take(n, count); if (!count) return;
    if (isRaw(n) || gift(n)) { add(raw, n, count); return; }
    if (depth(n) === Infinity) { add(cannot, n, count); return; }
    if (n === "water_bucket") { need("bucket", count); steps.push({ kind: "fill", item: n, count }); return; }   // filled at the nearest water
    if (SMELT[n] && depth(SMELT[n]) < Infinity) { need(SMELT[n], count); steps.push({ kind: "smelt", from: SMELT[n], item: n, count }); return; }
    const r = [...all.get(n)].filter(x => [...x.uses.keys()].every(k => depth(k, [n]) < Infinity)).sort((a, b) => score(a) - score(b))[0], times = Math.ceil(count / r.count);
    for (const [k, c] of r.uses) need(k, c * times);
    steps.push({ kind: "craft", item: n, times, recipe: r }); if (times * r.count > count) add(left, n, times * r.count - count);
  }
  if (bench) {   // table and furnaces are made first and come back after use, so they count once
    const { steps: main } = plan(reg, wanted, have, { bench: false, bring }), smelts = main.filter(s => s.kind === "smelt"), ovens = Math.max(0, ...smelts.map(s => Math.min(MAX_FURNACES, Math.ceil(s.count / PER_FURNACE))));
    if (main.some(s => s.kind === "craft" && !s.recipe.small) || (ovens && (have.get("furnace") || 0) < ovens)) need("crafting_table", 1);
    if (ovens) need("furnace", ovens);
    const burn = take("charcoal", smelts.reduce((n, s) => n + Math.ceil(s.count / 8) + (s.count > PER_FURNACE ? MAX_FURNACES : 0), 0)); if (burn) need("coal", burn);
  }
  for (const w of wanted) need(w.item, w.count);
  return { steps, raw, cannot };
}

const items = bot => bot.inventory.items();
const plain = it => { try { return lib("clicks").plain(it); } catch { return !it.customName; } };
const carriedBy = bot => { const m = new Map(); for (const it of items(bot)) if (plain(it)) m.set(it.name, (m.get(it.name) || 0) + it.count); return m; };
const amount = (bot, n) => items(bot).reduce((a, it) => a + (it.name === n ? it.count : 0), 0);
const lacking = p => [...p.raw].map(([item, count]) => ({ item, count })).concat([...p.cannot].map(([item, count]) => ({ item, count, cannot: true })));
const say_ = l => l.map(x => `${x.count} ${words(x.item)}`).join(", ");

// The raw things still to be gathered for `wanted` with `carried` (a Map or a list of { item | name, count }).
// Counts the table, furnaces, fuel and the pickaxes that wear out over it. What can't be made
// from anything in the overworld comes back with cannot: true.
function raw(reg, wanted, carried = new Map()) {
  const have = carried instanceof Map ? new Map(carried) : new Map(); if (!(carried instanceof Map)) for (const c of carried) { const n = c.item || c.name; have.set(n, (have.get(n) || 0) + c.count); }
  const first = plan(reg, wanted, have), dig = [...first.raw].reduce((n, [k, c]) => n + (DIG.has(k) ? c : 0), 0), spare = Math.ceil(Math.max(0, dig - (have.get("iron_pickaxe") || 0) * 200 - (have.get("diamond_pickaxe") || 0) * 1200 - (have.get("netherite_pickaxe") || 0) * 1600) / 120);
  return lacking(spare ? plan(reg, wanted.concat({ item: "stone_pickaxe", count: spare }), have) : first);
}

// How many blocks its pickaxes still dig, by what they can dig.
function picks(bot) {
  const left = { wood: 0, stone: 0, iron: 0 };
  for (const it of items(bot)) if (PICKS[it.name]) { const n = Math.max(0, PICKS[it.name] - (it.durabilityUsed || 0)); left[/^(wooden|golden)/.test(it.name) ? "wood" : /^(stone|copper)/.test(it.name) ? "stone" : "iron"] += n; }
  return left;
}
// Whether it has the pickaxe that digging this takes. What needs none is always fine.
function canDig(bot, item) {
  const left = picks(bot); if (/^(diamond|emerald|redstone|raw_gold|obsidian)$/.test(item)) return left.iron > 3;
  if (/^(raw_iron|raw_copper|lapis_lazuli)$/.test(item)) return left.iron + left.stone > 3;
  return !(DIG.has(item) || Object.keys(bot.registry.blocksByName?.[item]?.harvestTools || {}).some(id => /_pickaxe$/.test(bot.registry.items[id]?.name || ""))) || left.iron + left.stone + left.wood > 3;
}
// The next tool to make: { item, raw: [{ item, count }] }, or null when nothing is lacking.
function tools(bot) {
  const left = picks(bot);
  const next = left.iron > 40 ? null : left.stone <= 40 ? (left.wood + left.stone > 3 ? "stone_pickaxe" : "wooden_pickaxe") : "iron_pickaxe";
  return next && { item: next, raw: lacking(plan(bot.registry, [{ item: next, count: 1 }], carriedBy(bot))) };
}

// ---- Setting up, working, and taking everything along again
const FLOORLESS = /^(chest|trapped_chest|ender_chest|barrel|farmland|dirt_path|hopper|.*_(slab|stairs|door|trapdoor|leaves|bed|fence|wall|shulker_box)|magma_block|cactus|campfire|soul_campfire|sand|red_sand|gravel|soul_sand)$/;
const open = b => !!b && b.boundingBox === "empty" && !/water|lava|fire|snow$|portal|vine|web/.test(b.name);
// Flat spots beside the bot: whole ground below, two free above, in plain sight.
function spots(bot) {
  const p = bot.entity.position.floored(), out = [];
  for (let dy = 0; dy >= -1; dy--) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) < 1 || Math.abs(dx) + Math.abs(dz) > 3) continue; const t = p.offset(dx, dy, dz), here = bot.blockAt(t), under = bot.blockAt(t.offset(0, -1, 0));
    if (!here || here.name !== "air" && here.name !== "cave_air" || !open(bot.blockAt(t.offset(0, 1, 0))) || !under || under.boundingBox !== "block" || FLOORLESS.test(under.name) || (under.shapes || []).length !== 1 || under.shapes[0][4] !== 1) continue;
    if (Object.values(bot.entities).some(e => e.position && e !== bot.entity && !/item|orb/.test(e.name || "") && Math.abs(e.position.x - t.x - 0.5) < 1 && Math.abs(e.position.z - t.z - 0.5) < 1 && Math.abs(e.position.y - t.y) < 2)) continue;
    const eye = bot.entity.position.offset(0, 1.62, 0), top = t.offset(0.5, 0, 0.5), d = top.minus(eye), hit = bot.world.raycast(eye, d.scaled(1 / d.norm()), d.norm() + 0.1);
    if (hit && hit.position.equals(under.position) && hit.face === 1) out.push({ t, under, d: d.norm() });
  }
  return out.sort((a, b) => a.d - b.d);
}

// wait(ms) that calls check() at least once a second.
const waiter = check => async (until, ms, step = 100) => { const end = Date.now() + ms; for (;;) { check(); const r = typeof until === "function" ? until() : false; if (r) return r; if (Date.now() >= end) return false; await sleep(Math.min(step, Math.max(1, end - Date.now()))); } };

async function setUp(bot, name, set, wait, log) {
  for (let n = 0; n < 6; n++) {
    const s = spots(bot).filter(x => !set.some(o => o.t.equals(x.t)) && !(x.bad))[n % 3]; if (!s) break;
    const it = items(bot).find(i => i.name === name && plain(i)); if (!it) throw new Error(`no ${words(name)} to set up`);
    await bot.equip(it, "hand");
    const mine = { name, t: s.t }; set.push(mine);   // from now on, also when the answer comes late
    try { await bot._genericPlace(s.under, new Vec3(0, 1, 0), { swingArm: "right", forceLook: true }); } catch (e) { log("debug", `setting up: ${e.message}`); }
    if (await wait(() => bot.blockAt(s.t)?.name === name, 2500)) return bot.blockAt(s.t);
    set.splice(set.indexOf(mine), 1);
  }
  throw Object.assign(new Error(`no room here to set up a ${words(name)}`), { noRoom: true });
}
async function openIt(bot, block, check) {
  let last; for (let n = 0; n < 3; n++) { check(); try { const w = await bot.openBlock(block); if (w) return w; } catch (e) { last = e; } await sleep(300); }
  throw new Error(`the ${words(block.name)} doesn't open${last ? ` (${last.message})` : ""}`);
}
const close = (bot, w) => { try { if (bot.currentWindow === w) bot.closeWindow(w); } catch {} };

// Digs up what it set up. Never throws: it is the last thing to happen, also after a cancel.
async function takeAlong(bot, set, log) {
  const wait = waiter(() => {});
  for (const { name, t } of set.splice(0)) {
    const b = bot.blockAt(t); if (b?.name !== name) continue; const before = amount(bot, name);
    try {
      const pick = items(bot).filter(i => (name === "furnace" ? /_pickaxe$/ : /_axe$/).test(i.name)).sort((a, c) => PICKS[a.name] - PICKS[c.name])[0]; if (pick) await bot.equip(pick, "hand");
      await bot.dig(b, true); await wait(() => amount(bot, name) > before, 1200);
      if (amount(bot, name) <= before && bot.pathfinder) { const { goals } = require("mineflayer-pathfinder"); await Promise.race([bot.pathfinder.goto(new goals.GoalNear(t.x, t.y, t.z, 0)), sleep(5000)]).catch(() => {}); try { bot.pathfinder.stop(); } catch {} await wait(() => amount(bot, name) > before, 2000); }
      if (amount(bot, name) <= before) log("warn", `the ${words(name)} it had set up didn't come back`);
    } catch (e) { log("warn", `couldn't take the ${words(name)} along: ${e.message}`); }
  }
}

// What an earlier try left on the cursor and in the small grid goes back into the bag, or on the ground when that
// is full: closing the inventory does that. Left there it spoils every try after it.
async function tidy(bot, { check = () => {}, log = () => {} } = {}) {
  const w = bot.inventory; if (bot.currentWindow) close(bot, bot.currentWindow); if (!w.selectedItem && ![1, 2, 3, 4].some(s => w.slots[s])) return;
  bot._client.write("close_window", { windowId: 0 }); await sleep(400); check(); w.selectedItem = null; await lib("clicks").create(bot, w, { check, log }).sync();
}
// Makes `count` more of `item` right where the bot stands. Gives back how many were made. Throws
// with .lacking (raw things) when something is missing, with .noRoom without a flat spot, and with
// .noWater when a water bucket is wanted and there is no water within 32 blocks.
async function make(bot, item, count, { say = () => {}, check = () => {}, log = () => {} } = {}) {
  const have = carriedBy(bot); have.delete(item);
  const p = plan(bot.registry, [{ item, count }], have), short = lacking(p), wait = waiter(check), start = amount(bot, item), set = [];
  if (short.length) throw Object.assign(new Error(`can't make ${count} ${words(item)}: ${say_(short)} missing`), { lacking: short });
  const C = lib("clicks"), opts = { check, log, delayMs: pace };
  let table = null;
  const bench = async () => { if (!table) table = await setUp(bot, "crafting_table", set, wait, log); return table; };
  async function craft(s) {
    say(`making ${s.times * s.recipe.count} ${words(s.item)}`); const side = s.recipe.small ? 2 : 3;
    const step = { result: s.item, count: s.recipe.count, cells: s.recipe.cells.map(c => ({ slot: 1 + c.y * side + c.x, names: [c.name] })) };
    if (s.recipe.small) { if (bot.currentWindow) close(bot, bot.currentWindow); return C.craftStep(bot, bot.inventory, step, s.times, { ...opts, gridSlots: [1, 2, 3, 4] }); }
    const w = await openIt(bot, await bench(), check); try { return await C.craftStep(bot, w, step, s.times, opts); } finally { close(bot, w); await sleep(150); }
  }
  async function smelt(s) {
    const n = Math.max(1, Math.min(MAX_FURNACES, Math.ceil(s.count / PER_FURNACE), amount(bot, "furnace") + set.filter(x => x.name === "furnace").length)), ovens = set.filter(x => x.name === "furnace").map(x => bot.blockAt(x.t));
    while (ovens.length < n) { try { ovens.push(await setUp(bot, "furnace", set, wait, log)); } catch (e) { if (!ovens.length || !e.noRoom) throw e; break; } }
    const k = ovens.length, before = amount(bot, s.item), jobs = ovens.map((b, i) => ({ b, todo: Math.floor(s.count / k) + (i < s.count % k ? 1 : 0), got: 0, at: 0 })), total = s.count;
    const visit = async j => {   // out with what is done, in with the next load
      const w = await openIt(bot, j.b, check); try {
        const c = C.create(bot, w, opts); await c.sync(); if (w.slots[2]) j.got += await c.shift(2);
        const inside = w.slots[0]?.count || 0, more = j.todo - j.got - inside - (w.slots[2]?.count || 0); if (more > 0 && inside < 32) await c.fill(0, [s.from], Math.min(64, inside + more));
        const rest = (w.slots[0]?.count || 0), fuel = w.slots[1]?.count || 0, want = Math.ceil(rest / 8);
        if (rest && fuel < want) { const f = w.slots[1]?.name || (c.count("coal") ? "coal" : "charcoal"); await c.fill(1, [f], want); }
        if (rest && !w.slots[1] && !fuel) throw Object.assign(new Error("no coal left for the furnace"), { lacking: [{ item: "coal", count: want }] });
        j.at = Date.now() + Math.max(1500, Math.min(rest, 40) * SMELT_MS);
      } finally { close(bot, w); await sleep(150); }
    };
    const empty = async () => { for (const j of jobs) { if (bot.blockAt(j.b.position)?.name !== "furnace") continue; try { const w = await openIt(bot, j.b, () => {}); try { const c = C.create(bot, w, { ...opts, check: () => {} }); await c.sync(); for (const slot of [2, 0, 1]) if (w.slots[slot]) await c.shift(slot); } finally { close(bot, w); await sleep(150); } } catch (e) { log("warn", `emptying the furnace: ${e.message}`); } } };
    try {
      const end = Date.now() + (Math.ceil(total / k) * SMELT_MS) * 2 + 60000;
      while (jobs.some(j => j.got < j.todo)) {
        for (const j of jobs) if (j.got < j.todo && Date.now() >= j.at) await visit(j);
        const got = jobs.reduce((a, j) => a + j.got, 0); say(`smelting ${words(s.item)}, ${got} of ${total}`);
        if (Date.now() > end) throw new Error(`the furnace is too slow: ${got} of ${total} ${words(s.item)}`);
        await wait(() => jobs.every(j => j.got >= j.todo) || jobs.some(j => j.got < j.todo && Date.now() >= j.at), 60000, 500);
      }
    } finally { await empty(); }
    return amount(bot, s.item) - before;
  }
  async function fill(s) {
    const water = bot.registry.blocksByName.water.id, source = b => b.type === water && Number(b.getProperties?.().level ?? b.metadata) === 0 && bot.blockAt(b.position.offset(0, 1, 0))?.name === "air";
    for (let n = 0; n < s.count; n++) {
      say(`filling a bucket, ${n} of ${s.count}`); let done = false;
      for (const at of bot.findBlocks({ matching: water, useExtraInfo: source, maxDistance: 32, count: 8 })) {
        check(); const eye = () => bot.entity.position.offset(0, 1.62, 0), mid = at.offset(0.5, 0.85, 0.5);
        if (eye().distanceTo(mid) > 3.8) { const { goals } = require("mineflayer-pathfinder"); let over = false; const go = bot.pathfinder.goto(new goals.GoalNear(at.x, at.y + 1, at.z, 2)).catch(() => {}).then(() => { over = true; }); await wait(() => over, 20000); if (!over) { bot.pathfinder.stop(); await go; } }
        if (eye().distanceTo(mid) > 4.4) continue; const b = items(bot).find(i => i.name === "bucket"), had = amount(bot, "water_bucket"); if (!b) break;
        await bot.equip(b, "hand"); await bot.lookAt(mid, true); await sleep(120); bot.activateItem(); if (await wait(() => amount(bot, "water_bucket") > had, 2000)) { done = true; break; }
      }
      if (!done) throw Object.assign(new Error("no water near enough to fill a bucket"), { noWater: true });
    }
  }
  try { for (const s of p.steps) { check(); await (s.kind === "smelt" ? smelt(s) : s.kind === "fill" ? fill(s) : craft(s)); } }
  finally { if (bot.currentWindow) close(bot, bot.currentWindow); await sleep(150); if (bot.entity) await takeAlong(bot, set, log); }
  return amount(bot, item) - start;
}
module.exports = { raw, make, tidy, tools, canDig, plan, isRaw, _test: { fast: ms => { SMELT_MS = ms; pace = 5; } } };
