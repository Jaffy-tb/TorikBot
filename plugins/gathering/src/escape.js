// Getting out of trouble: lava, fire, water, mobs, tree tops, open sea.
const { Vec3 } = require("vec3");
const { Interrupt, keyOf, showPos, between, across } = require("./util");
const { heldByOther } = require("./hold");
const { BUILDING, stacks } = require("./pack");
const { SIDES, isTreeBlock } = require("./terrain");
const { LAVA, WATER } = require("./cells");

function createEscape({ bot, run, cfg, goals, legs, digger, terrain, foes, trips, memory, say }) {
  // Flood outwards through places a body fits, up to `limit` cells, nearest first.
  // The place found carries the way there (`way`: every cell from the bot to it).
  function nearestPlace(accept, { limit = 1500, reach = 14, through = () => true, cell = () => true } = {}) {
    const start = bot.entity.position.floored(), queue = [start], seen = new Set([keyOf(start)]), from = new Map();
    for (let i = 0; i < queue.length && i < limit; i++) {
      const p = queue[i];
      if (i && accept(p)) { p.way = [p]; for (let c = from.get(p); c && c !== start; c = from.get(c)) p.way.unshift(c); return p; }
      for (const [x, y, z] of SIDES) {
        const n = p.offset(x, y, z), k = keyOf(n);
        if (seen.has(k) || between(n, start) > reach) continue;
        seen.add(k);
        const b = terrain.at(n);
        if (b && b.boundingBox === "empty" && through(b) && cell(n)) { from.set(n, p); queue.push(n); }
      }
    }
    return null;
  }
  const besideLava = p => SIDES.some(([x, y, z]) => terrain.isLava(terrain.at(p.offset(x, y, z))));
  const at = p => () => between(bot.entity.position, p.offset(0.5, 0, 0.5)) < 0.9;
  const inLiquid = () => { const b = terrain.at(bot.entity.position); return terrain.isWater(b) || terrain.isLava(b); };
  // Bobbing at the surface, its feet are out of the water now and then. That isn't ashore.
  const afloat = () => terrain.isWater(terrain.at(bot.entity.position)) || (!bot.entity.onGround && terrain.isWater(terrain.at(bot.entity.position.offset(0, -1, 0))));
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

  const headIn = p => terrain.at(p.offset(0, 1, 0)), airFor = p => { const b = headIn(p); return terrain.isOpen(b) && !terrain.isWater(b); };
  const gasping = () => terrain.isWater(terrain.at(bot.entity.position.offset(0, 1.6, 0)));
  // Swims cell by cell along a way found by nearestPlace, until enough() says so.
  async function swim(place, enough, ms) {
    const end = Date.now() + ms, me = () => bot.entity.position, off = c => Math.hypot(c.x + 0.5 - me().x, c.z + 0.5 - me().z);
    for (const [i, c] of place.way.entries()) {
      const next = place.way[i + 1], there = () => enough() || (off(c) < 0.3 && Math.abs(me().y - c.y) < 0.8);
      if (next && next.x === c.x && next.z === c.z && next.y > c.y && off(c) < 0.3) continue;   // straight up: on to where it turns
      if (Date.now() > end || !(await legs.push(c, there, { ms: 2500, jump: () => me().y < c.y + 0.4 }))) break;
      if (enough()) return true;
    }
    return enough() || await legs.push(place, enough, { ms: 1500 });
  }
  // To dry land. With its head above the water all the way, whatever that takes; only when there is
  // no such way and it has its breath, through a short stretch under water. It never plans a walk
  // here: such a route may lead along the bottom, and takes as long as it takes.
  const DIVE = 8;
  async function toLand() {
    const land = p => terrain.standable(p) && terrain.dry(p) && !besideLava(p), wide = { reach: 28, limit: 6000 };
    // Along the surface: in the water or right above it, or over ground. Not through the open air.
    const held = p => [p, p.offset(0, -1, 0)].some(c => terrain.isWater(terrain.at(c))) || !terrain.isOpen(terrain.at(p.offset(0, -1, 0)));
    let spot = nearestPlace(land, { ...wide, cell: p => airFor(p) && held(p) });
    if (!spot && (bot.oxygenLevel ?? 20) >= 18 && (spot = nearestPlace(land, { ...wide, cell: p => terrain.isOpen(headIn(p)) && held(p) }))) {
      let under = 0, longest = 0; for (const c of spot.way) longest = Math.max(longest, under = airFor(c) ? 0 : under + 1);
      if (longest > DIVE) spot = null;
    }
    if (!spot) return false;
    const out = () => !inLiquid() && bot.entity.onGround !== false;
    return await swim(spot, out, 4000 + spot.way.length * 700);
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

  // Up for air: swim up where it is open, dig where it isn't. A place it didn't get to is left out next time.
  const noAir = [];
  async function surface() {
    while (noAir.length && Date.now() - noAir[0].at > 30000) noAir.shift();
    const airy = () => nearestPlace(p => terrain.isOpen(terrain.at(p)) && !terrain.isWater(terrain.at(p)) && !noAir.some(n => between(n.p, p) < 1.5), { reach: 24, limit: 6000 });
    const up = async place => { if (await swim(place, () => !gasping(), 7000)) return true; noAir.push({ p: place, at: Date.now() }); return false; };
    for (let i = 0; i < 2 && gasping(); i++) { const air = airy(); if (!air || await up(air)) break; }
    for (let i = 0; i < 6 && gasping(); i++) {
      const me = bot.entity.position.floored(), above = [2, 3].map(y => me.offset(0, y, 0)).find(p => terrain.at(p)?.boundingBox === "block") || me.offset(0, 2, 0);
      const b = terrain.at(above);
      if (b?.boundingBox === "block" && terrain.bringsDown(above)) { if (!(await drain(airy))) return false; const out = airy(); return !!out && await up(out); }
      if (b && b.boundingBox === "block") { if (!terrain.mayBreak(b) || !legs.mayEdit(above)) return false; await digger.breakAt(above); }
      await legs.push(above, () => !gasping() || bot.entity.position.y > above.y - 1, { ms: 1500 });
    }
    return !gasping();
  }
  // Up there it takes its breath before anything else.
  async function breathe() {
    const here = bot.entity.position.floored();
    await legs.push(here, () => (bot.oxygenLevel ?? 20) >= 18 || !inLiquid(), { ms: 5000 });
  }

  // ---- Waiting in water ----
  // The highest cell of the water the bot is in, or null when there is no air right above it.
  function waterline() {
    const c = bot.entity.position.floored();
    for (let y = -2, wet = false; y <= 40; y++) {
      const f = terrain.look(c.x, c.y + y, c.z) & WATER;
      if (f) wet = true; else if (wet) return terrain.isOpen(terrain.at(c.offset(0, y, 0))) ? c.y + y - 1 : null; else if (y > 0) return null;
    }
    return null;
  }
  // Holds the bot at the surface, head out, until the returned function is called: with short jumps,
  // timed so that it stays within one block. Servers call a teleport off when the player moves.
  function keepUp() {
    let jumping = false;
    const jump = on => { if (on === jumping && on === !!bot.controlState?.jump) return; jumping = on; try { bot.setControlState("jump", on); } catch {} };
    const tick = () => {
      if (heldByOther(bot)) { jumping = false; return; }
      if (bot.pathfinder?.goal || !bot.entity || !afloat() || (bot.entity.onGround && !gasping())) { if (jumping) jump(false); return; }
      const top = waterline(), e = bot.entity;
      jump(top === null ? gasping() : e.position.y + e.velocity.y * 3 < top - 0.45);
    };
    bot.on("physicsTick", tick);
    return () => { bot.removeListener("physicsTick", tick); if (jumping && !heldByOther(bot)) jump(false); };
  }
  // In shallow water: a few blocks from the bottom up to right under the surface, to stand on with
  // the head in the air. The bot floats above each one while it places it.
  const SHALLOW = 6;
  async function stand() {
    const top = waterline(); if (top === null) return false;
    const c = bot.entity.position.floored(), up = y => new Vec3(c.x, y, c.z), solid = y => terrain.isSolid(terrain.at(up(y)));
    let y = top - 1; while (y > top - SHALLOW && terrain.isWater(terrain.at(up(y)))) y--;
    if (!solid(y)) return false;
    const blocks = () => stacks(bot).find(i => BUILDING.has(i.name));
    const steer = (level, when, ms) => legs.push(up(level), when, { ms, jump: () => bot.entity.position.y < level });
    for (y++; y < top; y++) {
      const item = blocks(), spot = up(y); if (!item || !legs.mayPlace(spot)) return false;
      for (let i = 0; i < 3 && !solid(y); i++) {
        const clear = () => bot.entity.position.y >= y + 1 && bot.entity.position.y < y + 2.7 && across(bot.entity.position, spot.offset(0.5, 0, 0.5)) < 0.6;
        if (!(await steer(Math.min(top + 0.2, y + 2.2), clear, 6000)) || heldByOther(bot)) return false;
        try { if (bot.heldItem?.name !== item.name) await run.race(bot.equip(item, "hand")); await run.race(bot.placeBlock(terrain.at(up(y - 1)), new Vec3(0, 1, 0))); }
        catch (e) { run.rethrow(e); await run.pause(150); }
      }
      if (!solid(y)) return false;
    }
    // Down onto it, in the middle.
    return legs.push(up(top), () => bot.entity.onGround && !gasping() && across(bot.entity.position, up(top).offset(0.5, 0, 0.5)) < 0.6, { ms: 4000, jump: false });
  }
  // To land further off that can be reached straight over the water, else a good way in one direction.
  const noLanding = [];   // where it got to and couldn't climb out
  async function swimFar() {
    const top = waterline(); if (top === null) return false;
    const me = bot.entity.position.floored(), R = 96, found = [];
    for (let x = -R; x <= R; x += 2) for (let z = -R; z <= R; z += 2) {
      if (terrain.look(me.x + x, top, me.z + z) & WATER) continue;
      const p = new Vec3(me.x + x, top + 1, me.z + z);
      if (terrain.standable(p) && terrain.dry(p) && !legs.forbidden(p) && !besideLava(p) && !noLanding.some(n => across(n, p) < 8)) found.push(p);
    }
    const free = p => {   // water all the way, up to a few blocks before it
      const dx = p.x - me.x, dz = p.z - me.z, n = Math.hypot(dx, dz);
      for (let i = 1; i < n - 3; i++) { const x = Math.floor(me.x + 0.5 + dx * i / n), z = Math.floor(me.z + 0.5 + dz * i / n); if (!(terrain.look(x, top, z) & WATER) || !terrain.isOpen(terrain.at(new Vec3(x, top + 1, z)))) return false; }
      return true;
    };
    const far = p => across(p, me), to = found.sort((a, b) => far(a) - far(b)).slice(0, 200).find(free);
    const heading = memory.swimTo ??= Math.floor(Math.random() * 4), goal = to || me.offset([64, -64, 0, 0][heading], 0, [0, 0, 64, -64][heading]);
    say(to ? `in water, and ${cfg.rtpCommand} doesn't work; swimming to land ${Math.round(far(to))} blocks away` : `in water, and ${cfg.rtpCommand} doesn't work; swimming on to look for land`, "info");
    let best = Infinity, at = Date.now();
    const there = () => {
      const left = far2(goal); if (left < best - 1) { best = left; at = Date.now(); }
      return left < 6 || !afloat() || Date.now() - at > 5000;   // there, ashore, or no headway
    };
    const far2 = p => across(p, bot.entity.position);
    await legs.push(new Vec3(goal.x, top, goal.z), there, { ms: 5000 + far(goal) * 700, sprint: true });
    if (!to && far2(goal) > 32) memory.swimTo = (heading + 1) % 4;
    if (!afloat() || await toLand()) return true;
    if (to) { noLanding.push(to); if (noLanding.length > 20) noLanding.shift(); }
    return false;
  }
  // Before waiting for a teleport: out of the water if there is a way. Floating will do on most
  // servers. After `failed` tries that came to nothing, onto something to stand on, or land further off.
  async function steady(failed = 0) {
    if (!afloat() || touchesLava()) return;
    const standing = () => bot.entity.onGround && !gasping();
    if (gasping()) { await run.during("breathe", surface); if (gasping()) return; }
    if (await toLand() || (failed >= 2 && await swimFar())) return;
    if (failed >= 1 && !standing()) await stand();
  }

  // Up on its own blocks, out of reach of whatever can only walk. Up a shaft too, or through a low roof.
  const REACH_UP = /spider|skeleton|stray|bogged|blaze|ghast|phantom|witch|pillager|vex|warden|enderman|breeze|creeper|slime|magma_cube|shulker|guardian|wither|illusioner|evoker|silverfish/;
  const block = () => stacks(bot).find(i => BUILDING.has(i.name)), blocks = () => stacks(bot).reduce((n, i) => n + (BUILDING.has(i.name) ? i.count : 0), 0);
  const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const mayOpen = p => { const b = terrain.at(p); return !!b && b.boundingBox === "block" && terrain.mayBreak(b) && terrain.safeToOpen(b) && !terrain.bringsDown(p) && legs.mayEdit(p); };
  // A few blocks out of the walls or the floor right beside it, when it carries none.
  async function quarry(n) {
    const c = bot.entity.position.floored(), end = Date.now() + 5000;
    for (const y of [1, 0, -1]) for (const [x, z] of AROUND) {
      if (blocks() >= n || Date.now() > end) return;
      const p = c.offset(x, y, z); if (!mayOpen(p) || !/stone|dirt|netherrack|deepslate|grass_block/.test(terrain.at(p).name) || (await digger.breakAt(p)) !== "mined") continue;
      const had = blocks(); for (let i = 0; i < 12 && blocks() === had; i++) await run.pause(100);
    }
  }
  // Shut in on all sides: for what climbs or shoots. Only the places nothing stands in.
  async function wallIn() {
    if (inLiquid() || blocks() < 2 || !bot.entity.onGround || foes.within(1.8).length) return false;   // not in with it
    const c = bot.entity.position.floored(), shut = p => !terrain.isOpen(terrain.at(p)), end = Date.now() + 6000;
    await legs.centre(c, 700);
    for (const [x, z] of AROUND) for (const y of [0, 1]) {
      const p = c.offset(x, y, z), under = p.offset(0, -1, 0); if (shut(p)) continue;
      if (Date.now() > end || !block() || !shut(under) || !legs.mayPlace(p)) return false;
      const item = block(); if (bot.heldItem?.name !== item.name) await run.race(bot.equip(item, "hand"));
      try { await run.race(bot.placeBlock(terrain.at(under), new Vec3(0, 1, 0))); } catch (e) { run.rethrow(e); }
      if (!shut(p)) return false;
    }
    return true;
  }
  async function rise(levels = 3) {
    if (inLiquid()) return false;
    if (blocks() < levels) await quarry(levels);
    if (blocks() < levels) return false;
    const end = Date.now() + 12000, c = bot.entity.position.floored(), up = y => new Vec3(c.x, c.y + y, c.z);
    if (!terrain.isSolid(terrain.at(up(-1)))) return false;
    for (let i = 0; i < levels; i++) {
      const roof = terrain.at(up(i + 2)); if (!legs.mayPlace(up(i))) return false;
      if (!terrain.isOpen(roof)) {
        if (!mayOpen(up(i + 2))) return i > 1;
        if (!/^(mined|gone)$/.test(await digger.breakAt(up(i + 2)))) return i > 1;
      } else if (terrain.isLava(roof) || terrain.isWater(roof)) return i > 1;
      for (let t = 0; t < 4 && !terrain.isSolid(terrain.at(up(i))); t++) {
        const item = block(); if (!item || Date.now() > end) return false;
        if (bot.heldItem?.name !== item.name) await run.race(bot.equip(item, "hand"));
        // Over the middle, or it bumps into the roof next to the hole. A blow pushes it aside, too.
        if (across(bot.entity.position, up(i).offset(0.5, 0, 0.5)) > 0.18) await legs.centre(up(i), 700);
        await bot.lookAt(up(i).offset(0.5, 0, 0.5), true);
        try {
          bot.setControlState("jump", true);
          for (let n = 0; n < 30 && bot.entity.position.y < c.y + i + 1.02; n++) await run.pause(20);
          bot.setControlState("jump", false);
          if (bot.entity.position.y >= c.y + i + 1) await run.race(bot.placeBlock(terrain.at(up(i - 1)), new Vec3(0, 1, 0)));
        } catch (e) { run.rethrow(e); } finally { if (!heldByOther(bot)) bot.setControlState("jump", false); }
        for (let n = 0; n < 20 && !bot.entity.onGround; n++) await run.pause(25);
      }
      if (!terrain.isSolid(terrain.at(up(i)))) return false;
    }
    return bot.entity.position.y > c.y + levels - 0.5;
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
    toLand, steady, keepUp, afloat, inLiquid, touchesLava, lavaNear, digOut,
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
        ok = await run.during("breathe", surface);
        if (ok && inLiquid()) { await run.during("breathe", breathe); await toLand(); }
      } else {
        const foe = foes.within(danger === "creeper" ? 6 : 8).sort((a, b) => between(a.position, bot.entity.position) - between(b.position, bot.entity.position))[0];
        // With more of them the way off is shut soon, and they can't follow it up. But not from what shoots or climbs.
        const here = bot.entity.position.floored(), noWay = AROUND.every(([x, z]) => !terrain.isOpen(terrain.at(here.offset(x, 0, z))) || !terrain.isOpen(terrain.at(here.offset(x, 1, z))));
        if (foe && !(danger === "mobs" && (noWay || !foes.within(8).some(f => REACH_UP.test(f.name))) && await rise())) {
          const off = await away(foe.position, danger === "creeper" ? 9 : 10);
          // Hurt, and it will be here again in a moment.
          if (danger === "mobs" && (bot.health ?? 20) < cfg.healthThreshold + 4 && (off || foes.within(16).length) && !(await wallIn()) && !off) await rise();   // cornered: up is still better than waiting
        }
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
