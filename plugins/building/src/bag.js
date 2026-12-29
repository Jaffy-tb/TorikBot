// What a bot of a crew on its own can do without. A full bag stops everything: nothing it digs up comes
// in, and a click that swaps two stacks at the table has nowhere to put the second one.
const { Vec3 } = require("vec3"), kit = require("./kit");
const STONE = /^(cobblestone|dirt|andesite|granite|diorite|tuff|cobbled_deepslate|stone|gravel|sand|netherrack)$/, BAD_FOOD = /rotten|spider_eye|poison|puffer|suspicious|^chicken$/;
const ALWAYS = new Set(["crafting_table", "furnace", "coal", "charcoal", "stick", "raw_iron", "iron_ingot", "diamond", "bucket", "water_bucket", "ender_pearl"]);
const nap = ms => new Promise(r => setTimeout(r, ms));

// Every name that takes part in making what is on the list, from the raw things up.
function useful(reg, list, plan) {
  const s = new Set(list.map(x => x.item)); let p; try { p = plan(reg, list, new Map(), { bench: false }); } catch { return s; }
  for (const n of p.raw.keys()) s.add(n);
  for (const x of p.steps) { s.add(x.item); if (x.from) s.add(x.from); for (const c of x.recipe?.cells || []) s.add(c.name); }
  return s;
}
// The stacks to throw away, for `want` free slots. First what is of no use at all, then stone and dirt beyond two stacks of a kind.
// stoneToo: also of the kinds that are of use, as there is always more of it (not when it was sent for them).
// hard: when that isn't enough, materials for the build go too, from the biggest heaps: a full bag can't even make a
// pickaxe. spare: what is needed right now, the last stack of that always stays.
function junk(bot, { keep = new Set(), want = 6, plain = i => !i.customName, stoneToo = false, hard = false, spare = new Set(), need = () => 0 } = {}) {
  const items = bot.inventory.items().filter(plain), foods = bot.registry.foodsByName || {}, out = [], seen = new Map(), stone = [];
  const nth = (k, i) => { const n = (seen.get(k) || 0) + 1; seen.set(k, n); return n; };
  const old = new Set(kit.surplus(bot, items)), good = items.some(i => foods[i.name] && !BAD_FOOD.test(i.name));
  for (const i of [...items].sort((a, b) => b.count - a.count)) {
    if (kit.isGear(i.name)) { if (old.has(i)) out.push(i); continue; }
    if (ALWAYS.has(i.name)) { if (nth(i.name) > (/coal/.test(i.name) ? 2 : i.name === "water_bucket" || i.name === "diamond" ? 36 : 1) && !keep.has(i.name)) out.push(i); continue; }
    if (/_(slab|stairs|wall)$/.test(i.name)) { const n = nth(i.name); if (n > Math.ceil((need(i.name) + 32) / 64)) out.push(i); else if (n > 2) stone.push(i); continue; }   // it makes these itself, sometimes more than are left to place
    if (foods[i.name]) { if (!keep.has(i.name) && (BAD_FOOD.test(i.name) ? nth("bad food") > (good ? 0 : 1) : nth("food") > 4)) out.push(i); continue; }
    if (STONE.test(i.name)) { if (nth(i.name) > 2) stone.push(i); else if (!keep.has(i.name) && nth("stone") > 3) out.push(i); continue; }
    if (/_(log|planks)$/.test(i.name)) { if (!keep.has(i.name) && nth("wood") > 2) out.push(i); continue; }
    if (!keep.has(i.name)) out.push(i);
  }
  const short = want - bot.inventory.emptySlotCount() - out.length; if (short > 0) out.push(...stone.filter(i => stoneToo || !keep.has(i.name)).sort((a, b) => keep.has(a.name) - keep.has(b.name) || a.count - b.count).slice(0, short));
  const more = want - bot.inventory.emptySlotCount() - out.length;
  if (hard && more > 0) {
    const last = n => ALWAYS.has(n) || spare.has(n) || /_(log|planks)$|^cobble(stone|d_deepslate)$/.test(n), left = items.filter(i => !out.includes(i) && !kit.isGear(i.name) && !foods[i.name] && i.name !== "water_bucket"), n = {}; for (const i of left) n[i.name] = (n[i.name] || 0) + 1;
    for (let k = 0; k < more; k++) { const i = left.filter(i => !out.includes(i) && (n[i.name] > 1 || !last(i.name))).sort((a, b) => n[b.name] - n[a.name] || a.count - b.count)[0]; if (!i) break; out.push(i); n[i.name]--; }
  }
  return out;
}
// The direction in which thrown things land furthest away, best over an edge: { yaw, far, dx, dz }.
function openSide(bot) {
  const p = bot.entity.position.floored(), air = q => bot.blockAt(q)?.boundingBox === "empty"; let best = null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { let far = 0; while (far < 5 && air(p.offset(dx * (far + 1), 1, dz * (far + 1)))) far++; if (far >= 3 && [2, 3, 4].every(k => [0, -1, -2, -3, -4, -5, -6].every(y => air(p.offset(dx * k, y, dz * k))))) far = 9; if (!best || far > best.far) best = { far, dx, dz, yaw: Math.atan2(-dx, -dz) }; }
  return best;
}
// Throws them away. clear(dx, dz): makes room on that side when it is shut in. Gives back how many stacks went.
async function empty(bot, list, { check = () => {}, clear = null, plain = i => !i.customName } = {}) {
  if (!list.length) return 0; let side = openSide(bot); if (side.far < 3 && clear) { await clear(side.dx, side.dz); check(); side = openSide(bot); }
  let n = 0; for (const i of list) {
    check(); const now = bot.inventory.slots[i.slot]; if (!now || now.type !== i.type) continue;
    if (kit.isGear(now.name) && !kit.surplus(bot, bot.inventory.items().filter(plain)).includes(now)) continue;   // a better one may have broken since
    await bot.look(side.yaw, 0.1, true); await nap(60); await bot.tossStack(now); n++; await nap(200);
  }
  return n;
}
module.exports = { useful, junk, empty, openSide };
