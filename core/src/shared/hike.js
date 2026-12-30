"use strict";
// Long walks: back home on foot where a server has no /home, or to a build. The pathfinder can only
// plan through the part of the world the bot sees, so this goes in legs, and round what is in the way.
// hike(bot, to, opts) -> { ok, why }
//   to { x, y, z } (y may be null) · within: close enough, in blocks · limit: doesn't start when it's further
//   tries: legs in a row that get it nowhere before it gives up
//   quiet: this close to the goal it never digs or places anything (homes and builds are there)
// Further out, and only when walking alone gets it nowhere, it digs through plain ground and puts blocks
// down in front of it. In the End it does neither: there is nothing under it there.
const { heldByOther } = require("./walk-limit");
const { worldOf } = require("./commands");
const LIMIT = 5000;
const NATURAL = /^(stone|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|grass_block|sand|red_sand|gravel|clay|mud|snow|snow_block|andesite|diorite|granite|tuff|calcite|deepslate|sandstone|red_sandstone|terracotta|netherrack|basalt|blackstone|moss_block|soul_soil|.*_leaves)$/;
const HELPERS = ["dirt", "cobblestone", "cobbled_deepslate", "netherrack", "stone", "andesite", "diorite", "granite", "tuff", "blackstone"];
const HARMFUL = /^(lava|fire|soul_fire|magma_block|campfire|soul_campfire|cactus|sweet_berry_bush|wither_rose|powder_snow|cobweb|end_portal|nether_portal|end_gateway)$/;
const wait = ms => new Promise(r => setTimeout(r, ms));

function rules(bot, dig) {
  const { Movements } = require("mineflayer-pathfinder"), m = new Movements(bot), reg = bot.registry;
  m.canDig = dig; m.allow1by1towers = dig; m.allowParkour = false; m.canOpenDoors = false; m.maxDropDown = 3; m.infiniteLiquidDropdownDistance = false; m.liquidCost = 3; m.digCost = 4; m.placeCost = 6;
  m.scafoldingBlocks = dig ? HELPERS.map(n => reg.itemsByName[n]?.id).filter(x => x !== undefined) : [];
  for (const b of reg.blocksArray || Object.values(reg.blocksByName)) { if (HARMFUL.test(b.name)) m.blocksToAvoid.add(b.id); if (dig && !NATURAL.test(b.name)) m.blocksCantBreak.add(b.id); }
  return m;
}
async function hike(bot, to, { within = 4, limit = LIMIT, tries = 16, quiet = 96, interrupted = () => false, say = () => {}, goals = null } = {}) {
  goals = goals || require("mineflayer-pathfinder").goals;
  const pf = bot.pathfinder, world = worldOf(bot); if (!pf || !bot.entity) return { ok: false, why: "it can't walk right now" };
  const flat = () => Math.hypot(to.x + 0.5 - bot.entity.position.x, to.z + 0.5 - bot.entity.position.z);
  const there = () => flat() <= within + 0.8 && (to.y == null || Math.abs(bot.entity.position.y - to.y) <= Math.max(2, within));
  if (there()) return { ok: true };
  if (flat() > limit) return { ok: false, why: `${Math.round(flat())} blocks is further than it walks` };
  const before = pf.movements, think = pf.thinkTimeout, kinds = {}; let best = flat(), stuck = 0, told = 0;
  const kind = dig => kinds[dig] ||= rules(bot, dig);
  // The end of the next leg: straight ahead, or off to a side when that didn't work.
  function legGoal() {
    const d = flat(), p = bot.entity.position;
    if (d <= 48) return to.y == null ? new goals.GoalNearXZ(to.x, to.z, within) : new goals.GoalNear(to.x, to.y, to.z, within);
    const turn = [0, 0, 0.6, -0.6, 1.2, -1.2, 1.9, -1.9][stuck % 8], len = Math.min(d, stuck ? 32 : 48), a = Math.atan2(to.z + 0.5 - p.z, to.x + 0.5 - p.x) + turn;
    return new goals.GoalNearXZ(Math.floor(p.x + Math.cos(a) * len), Math.floor(p.z + Math.sin(a) * len), 8);
  }
  try {
    for (;;) {
      if (!bot.entity || interrupted()) return { ok: false, why: "interrupted" };
      if (worldOf(bot) !== world) return { ok: false, why: "it ended up in another world" };
      if (heldByOther(bot)) { await wait(500); continue; }
      if (there()) return { ok: true };
      const d = flat(); if (Date.now() - told > 15000) { told = Date.now(); say(`walking, ${Math.round(d)} blocks to go`); }
      if (stuck >= tries) return { ok: false, why: `it got stuck ${Math.round(d)} blocks away` };
      if (await bot.torikFlight?.leg?.(legGoal())) continue;   // flew nearer, where that is allowed, and stands again
      // Digging only from the second try on, never by a home, and not while somebody's place may be near.
      const from = bot.entity.position.clone(), end = await leg(legGoal(), kind(stuck % 2 === 1 && d > quiet && world !== "the_end"));
      if (end === "interrupted") continue;
      if (end === "no way" && await bot.torikWalking?.surface?.()) continue;   // it was under water: from the surface it looks again
      const now = bot.entity ? flat() : d;
      if (now < best - 8) { best = now; stuck = 0; } else if (now > best + limit / 4 + 200) { best = now; }   // died, or was moved: it starts again from there
      else { stuck++; if (!bot.entity || bot.entity.position.distanceTo(from) < 1) await wait(500); }
    }
  } finally { try { pf.setGoal(null); bot.clearControlStates?.(); } catch {} pf.thinkTimeout = think; if (before) try { pf.setMovements(before); } catch {} }

  function leg(goal, m) {
    return new Promise(done => {
      let last = bot.entity.position.clone(), moved = Date.now(), t; const started = Date.now();
      const heard = { goal_reached: () => fin("there"), path_update: r => { if (r.status === "noPath" || r.status === "timeout" && !r.path.length) fin("no way"); }, end: () => fin("interrupted"), forcedMove: () => { if (bot.entity.position.distanceTo(last) > 32) fin("moved"); } };
      const walks = bot.torikWalking; if (walks && stuck) walks.loose = true;   // drops, doors and small jumps too, once the plain way got it nowhere
      const fin = why => { if (walks) walks.loose = false; clearInterval(t); for (const e in heard) bot.removeListener(e, heard[e]); try { pf.setGoal(null); } catch {} done(why); };
      for (const e in heard) bot.on(e, heard[e]);
      t = setInterval(() => {
        if (!bot.entity || interrupted() || heldByOther(bot)) return fin("interrupted");
        if (bot.entity.position.distanceTo(last) > 1) { last = bot.entity.position.clone(); moved = Date.now(); }
        if (Date.now() - moved > 15000 || Date.now() - started > 90000) fin("too long");
      }, 250);
      pf.thinkTimeout = 5000; pf.setMovements(m); pf.setGoal(goal);
    });
  }
}
module.exports = { hike, HIKE_LIMIT: LIMIT, NATURAL };
