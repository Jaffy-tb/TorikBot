// What a bot of a crew on its own can do without. A full bag stops everything: nothing it digs up comes
// in, and a click that swaps two stacks at the table has nowhere to put the second one.
const { Vec3 } = require("vec3"), kit = require("./kit");
const STONE = /^(cobblestone|dirt|andesite|granite|diorite|tuff|cobbled_deepslate|stone|gravel|sand|netherrack)$/, BAD_FOOD = /rotten|spider_eye|poison|puffer|suspicious|^chicken$/;
const ALWAYS = new Set(["crafting_table", "furnace", "coal", "charcoal", "stick", "raw_iron", "iron_ingot", "diamond", "bucket", "water_bucket", "ender_pearl", "flint_and_steel"]);
const nap = ms => new Promise(r => setTimeout(r, ms));

// Blocks from a newer version of the game than the bot speaks look like sandstone or granite with a made-up name.
// They are plain rock that gets dug up on the way, not something a server gave out.
const odd = i => /^(sandstone|granite|stone)$/.test(i.name) && /vb\.(item|block)\.(sulfur|cinnabar)/.test(JSON.stringify(i.customName ?? ""));

// Every name that takes part in making what is on the list, from the raw things up.
function useful(reg, list, plan) {
  const s = new Set(list.map(x => x.item)); let p; try { p = plan(reg, list, new Map(), { bench: false }); } catch { return s; }
  for (const n of p.raw?.keys() || []) s.add(n);
  if (p.cannot?.size) for (const n of [...p.cannot.keys(), ...require("./handmade").parts(reg, p.cannot.keys())]) s.add(n);
  for (const x of p.steps) { s.add(x.item); if (x.from) s.add(x.from); for (const c of x.recipe?.cells || []) s.add(c.name); }
  return s;
}
// How many logs one of these takes: a chest is made of planks and those of logs, but the plan only names the chest.
const LOG = /_log$/;
function logsIn(reg, item, plan) { let n = 0; try { for (const [k, c] of plan(reg, [{ item, count: 16 }], new Map(), { bench: false }).raw) if (LOG.test(k)) n += c; } catch {} return n / 16; }
// How many of this kind of log stay when `left` logs of whatever kind are still needed: the kinds it has most of come first.
function logsKept(name, items, left) {
  const m = new Map(); for (const i of items) if (LOG.test(i.name)) m.set(i.name, (m.get(i.name) || 0) + i.count);
  for (const [k, c] of [...m].sort((a, b) => b[1] - a[1])) { const n = Math.min(left, c); if (k === name) return n; left -= n; } return left;
}
// The same for a bot of a crew: what the build takes beyond the wood in the storage, but never fewer than it was sent out for, whatever
// came in there meanwhile and whichever kind grew where it landed. Three bots cut hundreds of logs and threw them away again, over
// and over. Ten stacks at most: with more of it there is no room for anything else, and it goes home before that.
const woodKept = (name, items, { build = 0, trip = 0 }) => logsKept(name, items, Math.min(640, Math.max(trip, build)));
// The logs it is out for: those of this trip, and what it still has of the load of the one before when it hasn't been home since.
const woodOut = (items, { before = 0, asked = 0 }) => Math.min(640, asked + Math.min(before, items.reduce((n, i) => n + (LOG.test(i.name) ? i.count : 0), 0)));
// The stacks with what the plan still needs, the biggest first, up to that number.
function planned(bot, items, need) {
  const left = new Map(), out = new Set();
  for (const i of [...items].sort((a, b) => b.count - a.count)) { if (kit.isGear(i.name)) continue; if (!left.has(i.name)) left.set(i.name, need(i.name)); const n = left.get(i.name); if (n > 0) { out.add(i); left.set(i.name, n - i.count); } }
  return out;
}
// The stacks to throw away, for `want` free slots. First what is of no use at all, then stone and dirt beyond two stacks of a kind.
// stoneToo: also of the kinds that are of use, as there is always more of it (not when it was sent for them).
// hard: when that isn't enough, materials for the build go too, from the biggest heaps: a full bag can't even make a
// pickaxe. spare: what is needed right now, the last stack of that always stays. done(name): finished things the build
// needs, which don't go: thrown away, they only have to be made again. last: without a pickaxe even those, when nothing else
// is left and there aren't three free slots. need(name): how many the plan still takes. That many never go, whatever the bag
// looks like: with a full one it goes home (13 stacks of deepslate and slabs the walls waited for). trip: names this trip is about; then only other things go.
function junk(bot, { keep = new Set(), want = 6, plain = i => !i.customName, stoneToo = false, hard = false, spare = new Set(), need = () => 0, done = () => false, last = false, trip = null } = {}) {
  const held = bot.inventory.items().filter(plain), kept = planned(bot, held, need), items = held.filter(i => !kept.has(i)), foods = bot.registry.foodsByName || {}, out = bot.inventory.items().filter(i => odd(i) && !plain(i)), seen = new Map(), stone = [];
  for (const i of kept) seen.set(i.name, (seen.get(i.name) || 0) + 1);
  const nth = (k, i) => { const n = (seen.get(k) || 0) + 1; seen.set(k, n); return n; };
  const fine = new Set(kit.spares(bot, held)), old = new Set(kit.surplus(bot, held).filter(i => !fine.has(i))), good = held.some(i => foods[i.name] && !BAD_FOOD.test(i.name));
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
    // Logs are all the same to it, and so are planks: of all their kinds together only the biggest stack has to stay (two on a trip that takes wood).
    const kind = n => /_log$/.test(n) ? "log" : /_planks$/.test(n) ? "planks" : /^cobble(stone|d_deepslate)$/.test(n) ? "cobble" : n, wood = trip && [...trip].some(x => /_log$/.test(x)) ? 2 : 1;
    const all = items.filter(i => !out.includes(i)), count = f => { const n = {}; for (const i of all) n[f(i)] = (n[f(i)] || 0) + 1; return n; }, names = count(i => i.name), kinds = count(i => kind(i.name));
    const stays = i => { const n = i.name, k = kind(n); return spare.has(n) && names[n] <= 1 || ALWAYS.has(n) && names[n] <= 1 || /^(log|planks|cobble)$/.test(k) && kinds[k] <= (k === "log" ? wood : 1); };
    const left = all.filter(i => !kit.isGear(i.name) && !foods[i.name] && i.name !== "water_bucket" && (!trip?.has(i.name) || /^(log|planks)$/.test(kind(i.name))));
    const go = (list, most) => { for (let k = 0; k < most; k++) { const i = list.filter(i => !out.includes(i) && !stays(i)).sort((a, b) => kinds[kind(b.name)] - kinds[kind(a.name)] || a.count - b.count)[0]; if (!i) break; out.push(i); names[i.name]--; kinds[kind(i.name)]--; } };
    go(left.filter(i => !done(i.name)), more);
    if (last) { const all_ = left.filter(i => done(i.name)).concat([...kept].filter(i => !trip?.has(i.name))); for (const i of kept) { names[i.name] = (names[i.name] || 0) + 1; kinds[kind(i.name)] = (kinds[kind(i.name)] || 0) + 1; } go(all_, Math.min(3, want) - bot.inventory.emptySlotCount() - out.length); }
  }
  return out;
}
// The direction in which thrown things land furthest away, best over an edge: { yaw, far, dx, dz }.
function openSide(bot) {
  const p = bot.entity.position.floored(), air = q => bot.blockAt(q)?.boundingBox === "empty"; let best = null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { let far = 0; while (far < 5 && air(p.offset(dx * (far + 1), 1, dz * (far + 1)))) far++; if (far >= 3 && [2, 3, 4].every(k => [0, -1, -2, -3, -4, -5, -6].every(y => air(p.offset(dx * k, y, dz * k))))) far = 9; if (!best || far > best.far) best = { far, dx, dz, yaw: Math.atan2(-dx, -dz) }; }
  return best;
}
// The one way anything is thrown away here. What has a name or data of its own (a server's keys are paper with a
// name) never goes: the slot is looked at again right before, as things move between choosing and throwing.
async function toss(bot, item, plain = i => !i.customName) {
  const now = bot.inventory.slots[item.slot]; if (!now || now.type !== item.type || !odd(now) && (now.customName || !plain(now))) return false;
  await bot.tossStack(now); return true;
}
// Throws them away. clear(dx, dz): makes room on that side when it is shut in. Gives back how many stacks went.
// gone: gets what really went, as { name, count }.
async function empty(bot, list, { check = () => {}, clear = null, plain = i => !i.customName, gone = [] } = {}) {
  if (!list.length) return 0; let side = openSide(bot); if (side.far < 3 && clear) { await clear(side.dx, side.dz); check(); side = openSide(bot); }
  let n = 0; for (const i of list) {
    check(); const now = bot.inventory.slots[i.slot]; if (!now || now.type !== i.type || !plain(now) && !odd(now)) continue;
    if (kit.isGear(now.name) && !kit.surplus(bot, bot.inventory.items().filter(plain)).includes(now)) continue;   // a better one may have broken since
    await bot.look(side.yaw, 0.1, true); await nap(60); const { name, count } = now; if (await toss(bot, now, plain)) { n++; gone.push({ name, count }); } await nap(200);
  }
  return n;
}
// For the log: what went and why. need(name): how many the plan takes, keep: names that are of use for something it is after.
function told(gone, { need = () => 0, keep = new Set() } = {}) {
  const sum = new Map(); for (const g of gone) sum.set(g.name, (sum.get(g.name) || 0) + g.count); const l = { over: [], use: [], no: [] };
  for (const [n, c] of sum) l[need(n) > 0 ? "over" : keep.has(n) ? "use" : "no"].push(`${c} ${n.replace(/_/g, " ")}`);
  return [["over", "more than the build takes now"], ["use", "of use, but there was no room for it"], ["no", "of no use here"]].filter(([k]) => l[k].length).map(([k, why]) => `${l[k].join(", ")} (${why})`).join("; ");
}
module.exports = { told, useful, logsIn, logsKept, woodKept, woodOut, planned, junk, empty, toss, openSide };
