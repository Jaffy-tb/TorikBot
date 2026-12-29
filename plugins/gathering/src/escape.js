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

  // Its head is in a block, mostly sand or gravel that came down on it. Out to a side where a body
  // fits, which goes quickest, else dig the head free for as long as more comes down.
  async function digOut() {
    const end = Date.now() + 20000, shut = () => terrain.buriedIn(), free = () => !shut().length;
    const fits = p => [0, 1].every(y => { const b = terrain.at(p.offset(0, y, 0)); return terrain.isOpen(b) && !terrain.harmful(b); }) && !terrain.isLoose(terrain.at(p.offset(0, 2, 0))) && !terrain.falling(p) && terrain.fallFrom(p) <= 3;
    for (let i = 0; Date.now() < end && !free(); i++) {
      const me = bot.entity.position.floored(), side = i < 4 && [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].map(([x, y, z]) => me.offset(x, y, z)).find(fits);
      if (side && await legs.push(side, free, { ms: 900, jump: side.y > me.y })) break;
      for (const b of shut()) if (terrain.mayBreak(b) && legs.mayEdit(b.position)) await digger.breakAt(b.position, { anyway: true });
      await run.pause(50);
    }
    return free();
  }
  // Sand over a pocket under water: taking it away from below would bring it down on the bot. From
  // beside it can be drained: the lowest block of the next column goes, and what lies on it follows,
  // until there is a way up through the hole. The side with the least to dig comes first. Should the
  // sand over the bot come down with it, it digs itself out: that costs less than staying under water.
  async function drain(found) {
    const me = bot.entity.position.floored(), sides = [];
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const hole = me.offset(x, 1, z); let n = 0, y = 0;
      for (; y < 12; y++) { const b = terrain.at(hole.offset(0, y, 0)); if (!b || terrain.isLava(b)) { n = 99; break; } if (terrain.isOpen(b)) { if (n) break; continue; } if (!terrain.isLoose(b)) { n = 99; break; } n++; }
      if (n && n < 12) sides.push({ hole, n });
    }
    for (const { hole, n } of sides.sort((a, b) => a.n - b.n)) {
      for (let i = 0; i < n * 2 && !found(); i++) {
        const c = [0, 1, 2].map(y => hole.offset(0, y, 0)).find(p => !terrain.isOpen(terrain.at(p)));
        if (!c) { if (terrain.falling(hole)) { await run.pause(100); continue; } break; }
        if (!terrain.mayBreak(terrain.at(c)) || !legs.mayEdit(c) || !/^(mined|gone)$/.test(await digger.breakAt(c, { anyway: true }))) break;
        await run.pause(150);
      }
      if (found()) return true;
    }
    return false;
  }

  // Up for air: swim up where it is open, dig where it isn't.
  async function surface() {
    const gasping = () => terrain.isWater(terrain.at(bot.entity.position.offset(0, 1.6, 0)));
    const airy = () => nearestPlace(p => terrain.isOpen(terrain.at(p)) && !terrain.isWater(terrain.at(p)), { reach: 24, limit: 6000 });
    // Along the way found: straight at the air it would only bump into what hangs over it.
    const swim = async air => {
      const end = Date.now() + 7000;
      for (const [i, c] of air.way.entries()) {
        const next = air.way[i + 1], me = () => bot.entity.position, ahead = () => !gasping() || (Math.hypot(c.x + 0.5 - me().x, c.z + 0.5 - me().z) < 0.3 && Math.abs(me().y - c.y) < 0.8);
        if (next && next.x === c.x && next.z === c.z && next.y > c.y && Math.hypot(c.x + 0.5 - me().x, c.z + 0.5 - me().z) < 0.3) continue;   // straight up: on to where it turns
        if (Date.now() > end || !(await legs.push(c, ahead, { ms: 2500, jump: c.y > me().y - 0.4 }))) break;
        if (!gasping()) return true;
      }
      return !gasping() || await legs.push(air, () => !gasping(), { ms: 1500 });
    };
    const air = airy();
    if (air && await swim(air)) return true;
    for (let i = 0; i < 6 && gasping(); i++) {
      const me = bot.entity.position.floored(), above = [2, 3].map(y => me.offset(0, y, 0)).find(p => terrain.at(p)?.boundingBox === "block") || me.offset(0, 2, 0);
      const b = terrain.at(above);
      if (b?.boundingBox === "block" && terrain.bringsDown(above)) { if (!(await drain(airy))) return false; const out = airy(); return !!out && await swim(out); }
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
    toLand, inLiquid, touchesLava, lavaNear, digOut,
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
        return await trips.random({ quick: true });   // true: it is somewhere else now
      }
      return false;
    },

    // Down from a tree: one search in which leaves and logs may be broken covers climbing down,
    // cutting through and going down the trunk alike. First without falls that hurt. If there is no
    // such way, with one deeper fall, and only as deep as leaves the bot in good health: a route
    // ends after it, because several of them add up.
    async offTree(since) {
      const G = goals.Goal, health = () => bot.health ?? 20, patient = Date.now() - since < 45000;
      const ground = n => { const under = terrain.at(new Vec3(n.x, n.y - 1, n.z)); return !!under && terrain.isSolid(under) && !isTreeBlock(under.name); };
      const down = async (maxDrop, enough) => {
        const startY = Math.floor(bot.entity.position.y);
        const goal = Object.assign(Object.create(G.prototype), {
          heuristic: n => Math.max(0, n.y - (startY - 4)) * 0.5,
          isEnd: n => n.y < startY && (ground(n) || startY - n.y >= enough),
          hasChanged: () => false, isValid: () => true
        });
        try { await legs.walk(goal, { kind: "tree", maxDrop, ms: 40000, think: 1500 }); } catch (e) { if (e instanceof Interrupt) throw e; }
        return bot.entity.position.y < startY - 0.5;
      };
      if (await down(3, Infinity)) return !terrain.onTree();
      const deepest = Math.min(11, 3 + Math.floor(health() - (patient ? 12 : 10)));
      if (deepest > 3) await down(deepest, 4);
      return !terrain.onTree();
    }
  };
}
module.exports = { createEscape };
