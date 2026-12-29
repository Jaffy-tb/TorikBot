// Getting out of trouble: lava, fire, water, mobs, tree tops, open sea.
const { Vec3 } = require("vec3");
const { Interrupt, keyOf, showPos, between, across } = require("./util");
const { SIDES, isTreeBlock } = require("./terrain");
const { LAVA } = require("./cells");

function createEscape({ bot, run, cfg, goals, legs, digger, terrain, foes, trips, memory, say }) {
  // Flood outwards through places a body fits, up to `limit` cells, nearest first.
  // The place found carries the way there (`way`: every cell from the bot to it).
  function nearestPlace(accept, { limit = 1500, reach = 14, through = () => true } = {}) {
    const start = bot.entity.position.floored(), queue = [start], seen = new Set([keyOf(start)]), from = new Map();
    for (let i = 0; i < queue.length && i < limit; i++) {
      const p = queue[i];
      if (i && accept(p)) { p.way = [p]; for (let c = from.get(p); c && c !== start; c = from.get(c)) p.way.unshift(c); return p; }
      for (const [x, y, z] of SIDES) {
        const n = p.offset(x, y, z), k = keyOf(n);
        if (seen.has(k) || between(n, start) > reach) continue;
        seen.add(k);
        const b = terrain.at(n);
        if (b && b.boundingBox === "empty" && through(b)) { from.set(n, p); queue.push(n); }
      }
    }
    return null;
  }
  const besideLava = p => SIDES.some(([x, y, z]) => terrain.isLava(terrain.at(p.offset(x, y, z))));
  const at = p => () => between(bot.entity.position, p.offset(0.5, 0, 0.5)) < 0.9;
  const inLiquid = () => { const b = terrain.at(bot.entity.position); return terrain.isWater(b) || terrain.isLava(b); };
  const failures = { lava: 0, drowning: 0 };
  // In lava counts with any part of the body: standing on the edge of a pool still burns.
  const touchesLava = () => {
    const p = bot.entity.position;
    return !!bot.entity.isInLava || [-0.3, 0.3].some(x => [-0.3, 0.3].some(z => [0.1, 1].some(y => terrain.isLava(terrain.at(p.offset(x, y, z))))));
  };
  // Cell by cell along the way found, not straight at its end: that could lead through more lava.
  async function follow(place, sprint = true) {
    const flat = c => Math.hypot(c.x + 0.5 - bot.entity.position.x, c.z + 0.5 - bot.entity.position.z);
    for (const c of place.way) {
      const last = c === place, close = () => flat(c) < (last ? 0.25 : 0.45) && Math.abs(bot.entity.position.y - c.y) < 1.1;
      if (!close() && !(await legs.push(c, close, { ms: 1800, sprint: sprint && !last }))) return false;
    }
    return true;
  }

  async function toLand() {
    const spot = nearestPlace(p => terrain.standable(p) && terrain.dry(p), { reach: 28, limit: 6000 });
    if (!spot) return false;
    try { await legs.walk(new goals.GoalBlock(spot.x, spot.y, spot.z), { ms: 20000 }); } catch (e) { if (e instanceof Interrupt) throw e; }
    if (inLiquid()) await legs.push(spot, () => !inLiquid() && bot.entity.onGround !== false, { ms: 8000 });
    return !inLiquid();
  }

  // Up for air: swim up where it is open, dig where it isn't.
  async function surface() {
    const gasping = () => terrain.isWater(terrain.at(bot.entity.position.offset(0, 1.6, 0)));
    const air = nearestPlace(p => terrain.isOpen(terrain.at(p)) && !terrain.isWater(terrain.at(p)), { reach: 24, limit: 6000 });
    if (air && await legs.push(air, () => !gasping(), { ms: 7000 })) return true;
    for (let i = 0; i < 6 && gasping(); i++) {
      const above = new Vec3(Math.floor(bot.entity.position.x), Math.floor(bot.entity.position.y) + 2, Math.floor(bot.entity.position.z));
      const b = terrain.at(above);
      if (b && b.boundingBox === "block") { if (!terrain.mayBreak(b) || !legs.mayEdit(above)) return false; await digger.breakAt(above); }
      await legs.push(above, () => !gasping() || bot.entity.position.y > above.y - 1, { ms: 1500 });
    }
    return !gasping();
  }

  async function away(from, distance) {
    const me = bot.entity.position, dx = me.x - from.x, dz = me.z - from.z, l = Math.hypot(dx, dz) || 1;
    for (const turn of [0, 0.8, -0.8, 1.6, -1.6]) {
      const x = dx / l * Math.cos(turn) - dz / l * Math.sin(turn), z = dx / l * Math.sin(turn) + dz / l * Math.cos(turn);
      const goal = new goals.GoalNearXZ(Math.floor(me.x + x * distance), Math.floor(me.z + z * distance), 2);
      try { await legs.walk(goal, { ms: 6000, think: 600 }); return true; } catch (e) { if (e instanceof Interrupt) throw e; }
      if (across(bot.entity.position, from) > distance * 0.8) return true;
    }
    return false;
  }

  // Lava within a few blocks of where the bot stands, a little below it too.
  function lavaNear(r = 5) {
    const p = bot.entity.position.floored();
    for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) for (let y = -3; y <= 2; y++) if (terrain.look(p.x + x, p.y + y, p.z + z) & LAVA) return true;
    return false;
  }

  return {
    toLand, inLiquid, touchesLava, lavaNear,
    async from(danger) {
      let ok = true;
      if (danger === "lava") {
        const spot = nearestPlace(p => terrain.standable(p) && terrain.dry(p) && !besideLava(p)) || nearestPlace(p => terrain.standable(p) && terrain.dry(p));
        if (spot) await follow(spot);
        ok = !touchesLava();
      } else if (danger === "fire" || danger === "burning") {
        const hot = p => [0, 1, -1].some(y => /fire|lava|magma_block/.test(terrain.at(p.offset(0, y, 0))?.name || ""));
        const cool = p => terrain.standable(p) && !hot(p), clear = p => cool(p) && !terrain.fireBy(p), way = { reach: 8, limit: 600 }, around = { ...way, through: b => !terrain.isFire(b) };
        // Not to a place beside the fire, and not through more of it, if there is a choice.
        const spot = nearestPlace(clear, around) || nearestPlace(clear, way) || nearestPlace(cool, way);
        if (spot) await follow(spot);
        const water = (bot.health ?? 20) <= 10 && nearestPlace(p => terrain.isWater(terrain.at(p)), { reach: 8, limit: 600 });
        if (water && !water.way.some(besideLava)) await follow(water);
      } else if (danger === "drowning") {
        ok = await surface();
        if (ok && inLiquid()) await toLand();
      } else {
        const foe = foes.within(danger === "creeper" ? 6 : 8).sort((a, b) => between(a.position, bot.entity.position) - between(b.position, bot.entity.position))[0];
        if (foe) await away(foe.position, danger === "creeper" ? 9 : 10);
      }
      if (!(danger in failures)) return false;
      if (ok) { failures[danger] = 0; return false; }
      failures[danger]++;
      const boxedIn = danger === "drowning" && (bot.oxygenLevel ?? 20) <= 2;
      if ((failures[danger] >= (danger === "lava" ? 8 : 3) || boxedIn) && Date.now() - (memory.lastRtp || 0) > 60000) {
        failures[danger] = 0;
        say(`can't get out of the ${danger === "lava" ? "lava" : "water"} at ${showPos(bot.entity.position)}; using ${cfg.rtpCommand}`, "alert");
        return await trips.random();   // true: it is somewhere else now
      }
      return false;
    },

    // Down from a tree: one search in which leaves and logs may be broken and falls are as deep
    // as health allows covers dropping, cutting through and going down the trunk alike.
    async offTree(since) {
      const health = bot.health ?? 20;
      let drop = Math.min(10, 3 + Math.max(0, Math.floor(health - 10)));
      if (Date.now() - since > 45000 && health >= 16) drop = Math.max(drop, Math.floor(health) - 3);
      const G = goals.Goal, startY = Math.floor(bot.entity.position.y);
      const down = Object.assign(Object.create(G.prototype), {
        heuristic: n => Math.max(0, n.y - (startY - 4)) * 0.5,
        isEnd: n => { const under = terrain.at(new Vec3(n.x, n.y - 1, n.z)); return n.y < startY && !!under && terrain.isSolid(under) && !isTreeBlock(under.name); },
        hasChanged: () => false, isValid: () => true
      });
      try { await legs.walk(down, { kind: "tree", maxDrop: drop, ms: 40000, think: 1500 }); } catch (e) { if (e instanceof Interrupt) throw e; }
      return !terrain.onTree();
    }
  };
}
module.exports = { createEscape };
