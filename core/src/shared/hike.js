"use strict";
// Long walks: back home on foot where a server has no /home, or to a build. The pathfinder can only
// plan through the part of the world the bot sees, so this goes in legs, and round what is in the way.
// hike(bot, to, opts) -> { ok, why }
//   to { x, y, z } (y may be null) · within: close enough, in blocks · limit: doesn't start when it's further
//   tries: legs in a row that get it nowhere before it gives up
//   quiet: this close to the goal it never digs or places anything (homes and builds are there)
// Before each leg it looks over all the land the server shows and picks the way round (lookout.js; off with
// the setting core_walking_lookout). Where that finds no way, it goes by direction as before:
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
// Every long walk leaves one line in the log: how far, how it ended and how long it took. Never where.
async function hike(bot, to, opts) {
  const off = () => bot.entity ? Math.round(Math.hypot(to.x + 0.5 - bot.entity.position.x, to.z + 0.5 - bot.entity.position.z)) : null;
  const far = off(), t = Date.now(), r = await walkFar(bot, to, opts), left = off();
  if (far >= 48) try { bot.torikWalking?.log?.("info", `Long walk of ${far} blocks: ${r.ok ? "arrived" : r.why} after ${Math.round((Date.now() - t) / 1000)} s${r.ok || left === null ? "" : `, ${left} blocks to go`}`); } catch {}
  return r;
}
async function walkFar(bot, to, { within = 4, limit = LIMIT, tries = 16, quiet = 96, interrupted = () => false, say = () => {}, goals = null, plan = true } = {}) {
  goals = goals || require("mineflayer-pathfinder").goals;
  const pf = bot.pathfinder, world = worldOf(bot); if (!pf || !bot.entity) return { ok: false, why: "it can't walk right now" };
  const flat = () => Math.hypot(to.x + 0.5 - bot.entity.position.x, to.z + 0.5 - bot.entity.position.z);
  const there = () => flat() <= within + 0.8 && (to.y == null || Math.abs(bot.entity.position.y - to.y) <= Math.max(2, within));
  if (there()) return { ok: true };
  if (flat() > limit) return { ok: false, why: `${Math.round(flat())} blocks is further than it walks` };
  const before = pf.movements, think = pf.thinkTimeout, kinds = {}; let best = flat(), stuck = 0, told = 0;
  let eyes = null; if (plan && require("../utils/core-switches").on.lookout) try { eyes = require("./lookout").lookout(bot); } catch {}
  let blind = 0;   // legs to go without a plan, after one that didn't help
  const kind = dig => kinds[dig] ||= rules(bot, dig);
  // The end of the next leg: straight ahead, or off to a side when that didn't work.
  function legGoal() {
    const d = flat(), p = bot.entity.position;
    if (d <= 48) return to.y == null ? new goals.GoalNearXZ(to.x, to.z, within) : new goals.GoalNear(to.x, to.y, to.z, within);
    const turn = [0, 0, 0.6, -0.6, 1.2, -1.2, 1.9, -1.9][stuck % 8], len = Math.min(d, stuck ? 32 : 48), a = Math.atan2(to.z + 0.5 - p.z, to.x + 0.5 - p.x) + turn;
    return new goals.GoalNearXZ(Math.floor(p.x + Math.cos(a) * len), Math.floor(p.z + Math.sin(a) * len), 8);
  }
  const most = Math.min(40, tries * 3); let missed = 0, planned = 0;   // planned legs that failed in a row, and those since it last got nearer
  // The next stretch of a rough plan over all the land in view (lookout.js): about 40 blocks of way, less round corners.
  async function ahead() {
    pf.setMovements(kind(false));   // other plugins add their rules to it here, such as farms to stay out of
    const r = await eyes.plan(to, { within, stop: interrupted, rules: kind(false).exclusionAreasStep || [] }).catch(() => null); if (!r || r.way.length < 2 || !bot.entity) return null;
    const p = bot.entity.position, w = r.way; let i = 0, len = 0, to_ = 0, last = 0;
    for (i = 1; i < w.length; i++) { len += Math.hypot(w[i].x - w[i - 1].x, w[i].z - w[i - 1].z); if (len > 44) break; const straight = Math.hypot(w[i].x - w[0].x, w[i].z - w[0].z); if (len < 12 || len <= straight * 1.5) { to_ = i; last = len; } }
    if (!to_) return null;
    const e = w[to_], end = to_ === w.length - 1 && r.whole, left = q => Math.hypot(e.x + 0.5 - q.x, e.z + 0.5 - q.z);
    return { goal: end && to.y == null ? new goals.GoalNearXZ(to.x, to.z, within) : end ? new goals.GoalNear(to.x, to.y, to.z, within) : new goals.GoalNear(e.x, e.y, e.z, 2), left, len: Math.max(last, 1) };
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
      if (await bot.torikElytra?.trip?.(to, { interrupted })) { best = flat(); stuck = planned = 0; continue; }   // glided nearer (bot/elytra), and stands on natural ground; the rest on foot
      // Digging only from the second try on, never by a home, and not while somebody's place may be near.
      const next = eyes && !(blind > 0 && blind--) ? await ahead() : null;
      if (next) {
        const from = bot.entity.position.clone(), end = await leg(next.goal, kind(false));
        if (end === "interrupted") continue;
        if (end === "there" || bot.entity && next.left(bot.entity.position) < next.len / 2) { missed = 0; const left = flat(); if (left < best - 8) { best = left; stuck = 0; planned = 0; } else if (left > best + limit / 4 + 200) { best = left; planned = 0; } if (++planned > most) return { ok: false, why: `it got stuck ${Math.round(flat())} blocks away` }; continue; }
        if (bot.entity) eyes.avoid(bot.entity.position); if (++missed >= 3) { missed = 0; blind = 2; }
        if (!bot.entity || bot.entity.position.distanceTo(from) >= 1) continue;
      }
      if (!bot.entity || interrupted()) continue;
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
// To somewhere in a base that lies further off than the server shows. The pathfinder says "no way" there, though it knows which
// spot it can get to is closest. So there first, and then it looks again, until it sees the place. go(goal) walks and throws
// when it can't; the goal has to have x and z. What it throws once the place is in sight, or when it gets no nearer, is passed on.
async function stages(bot, goal, go, { goals = null, tries = 12 } = {}) {
  const me = () => bot.entity?.position, off = q => q ? Math.hypot(goal.x + 0.5 - q.x, goal.z + 0.5 - q.z) : Infinity;
  const seen = () => { try { return !!bot.world.getColumn(Math.floor(goal.x) >> 4, Math.floor(goal.z) >> 4); } catch { return true; } };
  if (!Number.isFinite(goal?.x) || !Number.isFinite(goal?.z)) return go(goal); goals = goals || require("mineflayer-pathfinder").goals;
  for (let n = 0; ; n++) {
    const from = off(me()); let end = null; const hear = r => { const p = r.path?.at(-1); if (p) end = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; }; bot.on("path_update", hear);
    let hidden = !seen();
    try { return await go(goal); } catch (e) {
      if (e.cancelled || e.hold || e.night || !hidden || !me() || n >= tries) throw e;
      if (!seen() && end && off(end) < off(me()) - 2) { bot.removeListener("path_update", hear); await go(new goals.GoalNear(end.x, end.y, end.z, 1)); }
      if (!(off(me()) < from - 4)) throw e;
    } finally { bot.removeListener("path_update", hear); }
  }
}
module.exports = { hike, stages, HIKE_LIMIT: LIMIT, NATURAL };
