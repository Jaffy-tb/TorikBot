"use strict";
// Before a long trip: an elytra and rockets out of the storage chests close by. Only for bots that may glide. Rockets
// that aren't there are made in the bag, from paper and gunpowder out of storage. Nothing is bought, ordered or
// waited for: when storage can't give all it takes, the bot goes without and walks, and nothing is touched.
//   plan(bot, gear, least)               what it would take: { why } or { wings, rockets, make }; null: it has all it needs
//   fetch(bot, gear, plan, { walk, check })   takes it, as far as it gets
const { harmless, usable } = require("./gear");
const WANT = 16, LOW = 8;             // rockets it leaves with, and with fewer it takes more. One is good for 400 blocks or more
const NEAR = 64, KEEP_FREE = 2;       // blocks from the chests; places in the bag that stay free
const CHEST = /^(chest|trapped_chest|barrel)$/;
const ROCKET = { cells: [{ slot: 1, names: ["paper"] }, { slot: 2, names: ["gunpowder"] }], count: 3, result: "firework_rocket" };
const free = bot => { let n = 0; for (let i = 9; i <= 44; i++) if (!bot.inventory?.slots?.[i]) n++; return n; };

// The chests this bot takes from: its own storage's, else the main one's or those on the Your chests page.
function storageOf(bot) {
  const s = globalThis.TorikBotShared || {}, own = s.storages, id = own?.idOfBot?.(bot);
  const api = id != null && own.idOf(id) != null ? own.of(id) : bot.torikAlone?.() ? bot.torikStorage?.() : s.storage;
  return typeof api?.sources === "function" && typeof api.reportContents === "function" && api.storageBot?.() !== bot ? api : null;
}
// Rows of the storage's list, only of chests that stand here (another world has the same numbers).
function rows(bot, api, name, ok) {
  const { Vec3 } = require("vec3"), me = bot.entity.position, seen = new Map();
  const here = c => { if (!seen.has(c.id)) { const p = new Vec3(c.x, c.y, c.z); seen.set(c.id, p.distanceTo(me) <= NEAR && CHEST.test(bot.blockAt(p)?.name || "")); } return seen.get(c.id); };
  return api.sources(name, { plain: false }).filter(r => r.count > 0 && ok(r) && here(r.chest));
}
const itemOf = r => ({ name: r.desc?.name, components: r.desc?.components, nbt: r.desc?.nbt, maxDurability: r.desc?.maxDurability, durabilityUsed: r.desc?.damage });
const sum = l => l.reduce((n, r) => n + r.count, 0);

function plan(bot, gear, least) {
  const wings = !gear.wings(), short = gear.rockets() < LOW ? WANT - gear.rockets() : 0; if (!wings && !short) return null;
  const api = storageOf(bot); if (!api) return { why: "it has no storage to take from" };
  // A plain one first. One with a name is somebody's, and one with a curse can't be taken off again.
  const good = rows(bot, api, "elytra", r => usable(itemOf(r)) && !r.desc?.customName && !(r.desc?.enchants || []).some(e => /curse/i.test(e.name))), plain = good.filter(r => r.plain);
  if (wings && !good.length) return { why: "there is no good elytra in the chests close by" };
  const rockets = short ? rows(bot, api, "firework_rocket", r => harmless(itemOf(r)) && !r.desc?.customName) : [], left = Math.max(0, short - sum(rockets));
  const paper = left ? rows(bot, api, "paper", r => r.plain) : [], powder = left ? rows(bot, api, "gunpowder", r => r.plain) : [], make = Math.min(Math.ceil(left / 3), sum(paper), sum(powder));
  if (gear.rockets() + sum(rockets) + make * 3 < least) return { why: "there are no rockets without stars in the chests close by, and nothing to make them of" };
  if (free(bot) < KEEP_FREE + (wings ? 1 : 0) + (rockets.length ? 1 : 0) + (make ? 3 : 0)) return { why: "its bag is too full" };
  return { api, wings: wings ? (plain.length ? plain : good) : null, plain: plain.length > 0, rockets, paper, powder, make, short };
}

async function fetch(bot, gear, p, { walk, check, least = 3, log = () => {} }) {
  const { goals } = require("mineflayer-pathfinder"), { takeFromNetwork, putIntoNetwork } = require("../../shared/trade/chests"), clicks = require("../../shared/clicks"), enchants = require("../../shared/enchants");
  const io = { api: p.api, goals, walk, check, by: "elytra", keepFree: KEEP_FREE, exact: true }, said = [];
  const take = async (item, need, from, pick) => { const r = await takeFromNetwork(bot, { ...io, item, need, pick, chests: [...new Map(from.map(x => [x.chest.id, x.chest])).values()] }); if (r.got) said.push(`${r.got} ${item}`); return r.got; };
  // The rockets first: an elytra without them is of no use.
  if (p.rockets.length) await take("firework_rocket", p.short, p.rockets, i => harmless(i) && !i.customName);
  if (p.make && gear.rockets() < LOW) {
    const count = async (item, from) => take(item, p.make, from, i => clicks.plain(i)), n = Math.min(await count("gunpowder", p.powder), await count("paper", p.paper)); check();
    if (n) { const made = await clicks.craftStep(bot, bot.inventory, ROCKET, n, { gridSlots: [1, 2, 3, 4], check, log }); said.push(`made ${made * 3} rockets`); }
  }
  if (p.wings && gear.rockets() >= least) {
    const cursed = i => enchants.of(bot, i).some(e => /curse/i.test(e.name || ""));
    if (await take("elytra", 1, p.wings, i => usable(i) && !i.customName && !cursed(i) && (!p.plain || clicks.plain(i)))) {
      // The worn one it carried goes where the good one came from, if there are others in there still.
      const old = i => i.name === "elytra" && !usable(i) && !i.customName;
      if (bot.inventory.items().some(i => i.slot >= 9 && old(i)) && rows(bot, p.api, "elytra", () => true).length) await putIntoNetwork(bot, { ...io, item: "elytra", pick: old, maxVisits: 1 });
    }
  }
  if (said.length) log("info", `Elytra: got ready for a long trip out of storage (${said.join(", ")})`);
}
module.exports = { plan, fetch, storageOf, WANT, LOW, NEAR };
