// One bot digging out a box together with others (the box itself: site.js).
//
// Each round does one thing: fill a spot of water or lava, dig a block within reach, or walk to
// the next one. Digging, the look at what is dangerous, walking and trips home are the same as
// for every gathering bot. Blocks outside the box are only touched to dig a way there, and never
// within the wide circle around home.
const { Vec3 } = require("vec3");
const { keyOf, between, ask, pretty } = require("./util");
const { SIDES } = require("./terrain");
const { stacks, BUILDING } = require("./pack");
const { distanceTo, plainName } = require("./boxes");

const AIR = /^(air|cave_air|void_air)$/, LIQUID = /^(water|flowing_water|bubble_column|lava|flowing_lava)$/;
// What water and lava are filled with, and missing stairs made of: it must not fall or burn.
const FILL = /^(end_stone|andesite|diorite|granite|tuff|blackstone|basalt|calcite|sandstone|red_sandstone)$/;
const isFill = name => BUILDING.has(name) || FILL.test(name);
// They hold somebody's things or make something: these stay as well, like chests (terrain.js) do.
const HOLDS = /^(hopper|dropper|dispenser|crafter|brewing_stand|enchanting_table|lectern|jukebox|decorated_pot|beehive|bee_nest|conduit|lodestone|.*_shelf|chiseled_bookshelf)$/;
const NEAR = 3.9;                 // walks until a block is this close to its eyes
const TRICKLE_MS = 15000;         // water without a source nearby gets this long to run dry
const STALE_MS = 60000;
const DONE = { act: "stay", why: "stairs" };

// o: { bot, id, run, cfg, site, live() (is this box still to be dug by this bot?), terrain, legs, digger, tools, handling, loot,
//   trips, base, goals, speed, turnstile, nearBase(p) (close to anybody's home place), allTeleport() (every bot here has a home command), zoneOf(p) (name of a keep-out zone or null), setStatus, say, log, aimAt(p), waiting(on), active() }
function createDig(o) {
  const { bot, id, run, cfg, site, terrain, legs, digger, tools, handling, goals, speed, setStatus, say, log } = o;
  const { box, min, max } = site;
  const avoid = new Map();        // patch number -> not again before
  let saidBlocks = 0, arrived = false, homeTried = false, wayTries = 0, saidWay = 0, homeSeen = 0;

  // ---- What is to be done at a place ----
  const zoned = p => o.zoneOf(p) || (legs.guarded(p) ? "keep-out zone" : null);
  const isSource = b => Number(b._properties?.level ?? b.metadata ?? 0) === 0;
  const whole = b => b.boundingBox === "block" && b.shapes?.length === 1 && b.shapes[0][4] === 1;
  const flows = b => terrain.isLava(b) || terrain.isWater(b);
  const outsideFlow = p => SIDES.some(([x, y, z]) => { const n = p.offset(x, y, z); return y >= 0 && !site.inside(n) && flows(terrain.at(n)); });
  // null: nothing left to do · { act: "dig" | "fill" | "later" | "far" | "tool" } · { act: "stay", why, name }
  function judge(p) {
    const b = terrain.at(p); if (!b) return { act: "far" };
    const step = site.isStep(p);
    if (AIR.test(b.name)) return step && site.building && !site.isLeft(p) && !zoned(p) && against(p) ? { act: "fill" } : null;   // a gap in the stairs
    const zone = zoned(p); if (zone) return { act: "stay", why: "zone", name: zone };
    if (LIQUID.test(b.name)) {
      if (site.isLeft(p)) return { act: "stay", why: terrain.isLava(b) ? "lava" : "water" };
      // What only runs down from somewhere dries up once that is shut. If not, it is filled as well.
      if (isSource(b) || step || outsideFlow(p)) return { act: "fill", first: true };
      return site.wetFor(p) > TRICKLE_MS ? { act: "fill" } : { act: "later" };
    }
    site.dry(p);
    if (step && whole(b) && !terrain.isLoose(b)) return DONE;
    if (!terrain.mayBreak(b) || HOLDS.test(b.name)) return { act: "stay", why: "kept", name: b.name };
    if (site.postponed.has(keyOf(p))) return { act: "stay", why: "reach" };
    const soaked = terrain.isWater(b); let later = false;
    for (const [x, y, z] of SIDES) {
      if (y < 0) continue;
      const n = p.offset(x, y, z), nb = terrain.at(n); if (!nb) { if (site.inside(n)) return { act: "far" }; continue; }
      const lava = terrain.isLava(nb); if (!lava && (soaked || !terrain.isWater(nb))) continue;
      // Inside the box it is filled first. Outside, this block is the wall that holds it back.
      if (site.inside(n) && !site.isLeft(n) && !zoned(n)) later = true; else return { act: "stay", why: lava ? "lava" : "water" };
    }
    // Sand and gravel come down once this one goes. What of it has to stay, stays only on top of this.
    const top = p.offset(0, 1, 0); if (terrain.isLoose(terrain.at(top))) { const v = judge(top); if (v?.act === "stay" && v.why !== "reach" && v.why !== "tool") return v; if (v?.act === "later") later = true; }
    // Right over lava that stays: this block is the floor that covers it.
    const below = p.offset(0, -1, 0); if (terrain.isLava(terrain.at(below)) && (!site.inside(below) || site.isLeft(below) || zoned(below))) return { act: "stay", why: "lava" };
    if (later) return { act: "later" };
    site.kinds.add(b.name);
    if (b.harvestTools && !tools.forBlock(b).ok) return tools.carried("pickaxe").length ? { act: "stay", why: "tool", name: tools.simplest(b) } : { act: "tool", block: b };
    return { act: "dig" };
  }

  // The quick look, without making a block of it.
  const isAir = p => { try { return bot.world.getColumn(p.x >> 4, p.z >> 4).getBlockStateId({ x: p.x & 15, y: p.y, z: p.z & 15 }) === 0; } catch { return false; } };

  // Sand and gravel right on top of the box would fall in: dug as well. Up to where?
  const HEAP = 48;
  function heapOver(x, z) { let y = max.y; while (y < max.y + HEAP && terrain.isLoose(terrain.at(new Vec3(x, y + 1, z)))) y++; return y; }
  const rock = b => b.boundingBox === "block" && !terrain.isLoose(b);
  // Is there rock right over the box here? Then the bot can't stand on the top layer.
  function roofed(q) {
    if (q.roofed !== null) return q.roofed;
    let shut = 0, seen = 0;
    for (let x = q.x0; x <= q.x1; x++) for (let z = q.z0; z <= q.z1; z++) { const b = terrain.at(new Vec3(x, max.y + 1, z)); if (b) { seen++; if (rock(b)) shut++; } }
    return seen ? q.roofed = shut * 2 > seen : false;
  }
  const depth = q => q.layer === max.y && q.layer > min.y && roofed(q) ? 1 : 0;
  function survey(q) {
    const found = { dig: [], fill: [], later: 0, far: 0, tool: null };
    const look = p => {
      if (isAir(p) && !site.isStep(p)) return;
      const v = judge(p); if (!v) return;
      if (v.act === "dig") found.dig.push(p); else if (v.act === "fill") found.fill.push({ p, first: !!v.first });
      else if (v.act === "stay") { if (v !== DONE) site.stays.set(keyOf(p), v); } else if (v.act === "tool") found.tool = v.block; else found[v.act]++;
    };
    if (q.layer === max.y) for (let x = q.x0; x <= q.x1; x++) for (let z = q.z0; z <= q.z1; z++) for (let y = heapOver(x, z); y > max.y; y--) look(new Vec3(x, y, z));
    for (let y = Math.min(max.y, q.layer + 3); y >= q.layer - depth(q); y--) for (let x = q.x0; x <= q.x1; x++) for (let z = q.z0; z <= q.z1; z++) look(new Vec3(x, y, z));
    return found;
  }
  const anything = f => f.dig.length + f.fill.length + f.later + f.far > 0 || !!f.tool;

  // The patch to work on, with what there is to do. Layers with nothing left are passed on the way.
  function choose() {
    const me = bot.entity.position, now = Date.now();
    const mine = site.patches.find(q => site.holder(q) === id), way = q => Math.hypot((q.x0 + q.x1 + 1) / 2 - me.x, (q.z0 + q.z1 + 1) / 2 - me.z);
    const free = site.patches.filter(q => q !== mine && !site.holder(q) && !(avoid.get(q.n) > now)).sort((a, b) => way(a) - way(b));
    let waits = null, needs = null;
    for (const q of [mine, ...free]) {
      if (!q || avoid.get(q.n) > now || (!site.workable(q) && now - (q.looked || 0) < 3000)) continue;
      q.looked = now;
      while (q.layer >= min.y) {
        if (Date.now() - now > 12) return { more: true };   // the rest in the next round: other bots want to think as well
        const f = survey(q);
        if (!anything(f)) { q.layer -= 1 + depth(q); site.touch(); continue; }
        if (!site.workable(q)) break;
        if (f.dig.length || f.fill.length || f.far) { site.claim(q, id); return { q, f }; }
        if (f.tool) { needs ||= f.tool; if (q === mine) site.release(id); break; }   // left to bots that have the tool
        waits ||= q; break;
      }
    }
    return { waits, needs };
  }

  // ---- Digging and filling ----
  // Seen from here? A look at its middle alone would miss most of a level floor.
  function seen(p) {
    const eye = digger.eye(), b = terrain.at(p); if (!b) return false;
    if (b.boundingBox === "empty") return true;
    const c = p.offset(0.5, 0.5, 0.5);
    for (const [x, y, z] of SIDES) {
      if ((eye.x - c.x) * x + (eye.y - c.y) * y + (eye.z - c.z) * z <= 0.5) continue;
      const to = c.offset(x * 0.49, y * 0.49, z * 0.49), d = to.minus(eye), hit = ask(() => bot.world.raycast(eye, d.scaled(1 / d.norm()), d.norm() + 0.3));
      if (!hit || hit.position.equals(p)) return true;
    }
    return false;
  }
  const under = (p, me) => Math.abs(me.x - p.x - 0.5) < 0.8 && Math.abs(me.z - p.z - 0.5) < 0.8 && p.y === Math.floor(me.y - 0.01);
  // Whoever stands on it falls one block, not more, and not into water or lava.
  const softLanding = p => { const b = terrain.at(p.offset(0, -1, 0)); return !!b && terrain.isSolid(b) && !flows(b); };
  const others = () => Object.values(bot.players || {}).map(p => p.entity).filter(e => e?.position && e !== bot.entity);
  const mayTake = p => (softLanding(p) || (!under(p, bot.entity.position) && !others().some(e => under(p, e.position)))) && !digger.overDrop(p) && !terrain.bringsDown(p);

  // A block next to it to place against, best one whose side can be seen.
  function against(p) {
    const eye = digger.eye(), c = p.offset(0.5, 0.5, 0.5); let any = null;
    for (const [x, y, z] of SIDES) {
      const n = p.offset(x, y, z), b = terrain.at(n); if (!b || !terrain.isSolid(b) || !whole(b)) continue;
      const it = { block: b, face: new Vec3(-x, -y, -z) }, faces = (eye.x - c.x - x / 2) * -x + (eye.y - c.y - y / 2) * -y + (eye.z - c.z - z / 2) * -z > 0;
      if (faces) return it; any ||= it;
    }
    return any;
  }
  const inTheWay = p => [bot.entity, ...others()].some(e => Math.abs(e.position.x - p.x - 0.5) < 0.82 && Math.abs(e.position.z - p.z - 0.5) < 0.82 && e.position.y < p.y + 1 && e.position.y + 1.8 > p.y);
  const filler = () => stacks(bot).filter(i => isFill(i.name)).sort((a, b) => a.count - b.count)[0];
  async function fill(p) {
    const on = against(p), item = filler(); if (!on || !item) return false;
    if (!(await run.race(handling.hold(item)))) return false;
    try { await run.race(bot.placeBlock(on.block, on.face)); } catch (e) { run.rethrow(e); }
    await speed.wait(bot, "click", 150);
    const ok = whole(terrain.at(p) || {}) && !flows(terrain.at(p));
    if (ok) { site.worked("filled", p); o.active(); } else speed.report?.(bot, "ghost", "a placed block wasn't there");
    return ok;
  }
  async function dig(p) {
    const b = terrain.at(p); setStatus("working", `digging out ${box.name}: ${pretty(b.name)}`);
    const r = await digger.breakAt(p);
    if (r === "mined") { site.worked("dug", p); o.loot.dug(p); o.active(); return true; }
    if (r === "gone") return true;
    if (r === "far") return false;
    site.failed(p); return false;
  }

  // ---- Walking ----
  // To where p is within reach. Not on top of it, and not into the place that is to be filled.
  // below: from further down only, so that a bot that takes the stairs away doesn't cut itself off.
  async function approach(p, filling, below = false) {
    const tries = site.tries(p), reach = tries ? 2.6 : NEAR;
    const tried = new Set(), cell = n => `${n.x},${n.y},${n.z}`;
    const goal = () => Object.assign(new goals.GoalNear(p.x, p.y, p.z, 2), {
      isEnd: n => !tried.has(cell(n)) && (!below || n.y <= p.y) && Math.hypot(n.x - p.x, n.y + 1.12 - p.y, n.z - p.z) <= reach && !(n.x === p.x && n.z === p.z && (filling ? n.y <= p.y && n.y > p.y - 2 || n.y > p.y : n.y > p.y)) });
    const ready = () => digger.inReach(p) && (!below || bot.entity.position.y < p.y + 0.3) && (filling ? !inTheWay(p) : mayTake(p) && seen(p)), from = bot.entity.position.clone();
    setStatus("working", `digging out ${box.name}: going to the next block`);
    for (const kind of ["plain", "work"]) for (let i = 0; i < 4; i++) {
      let there = true;
      try { await legs.walk(goal(), { kind, ms: 15000 + Math.round(between(from, p) * 1500), think: kind === "plain" ? 1500 : 3000 }); } catch (e) { run.rethrow(e); there = false; }
      if (ready()) return true;
      if (!there) break;
      tried.add(cell(bot.entity.position.floored()));   // close enough, but it can't be dug from here
    }
    return false;
  }
  // The box and one block around it. Inside, nothing but the box itself is ever opened.
  const inPit = () => { const p = bot.entity.position.floored(); return site.inside(p) && p.y < max.y; };
  const within = p => distanceTo(box, p.floored()) <= 2.1;
  async function travel() {
    if (plainName(bot.game?.dimension) === box.dimension && within(bot.entity.position)) { arrived = true; homeTried = false; wayTries = 0; return true; }
    setStatus("travelling", `to ${box.name}`);
    const here = () => plainName(bot.game?.dimension) === box.dimension, off = () => here() ? distanceTo(box, bot.entity.position) : Infinity;
    if (off() > 96 && box.command) { await o.asWait(() => o.trips.still(box.command, (cfg.teleportWaitSeconds + 20) * 1000)); run.check(); await o.trips.settle(); }
    else if (off() > 96 && !homeTried && cfg.homeMethod === "command" && cfg.homeCommand && o.base.isHome() !== true) { homeTried = true; await o.trips.home(); run.check(); }
    if (!here()) return stranded(`it is in another world than ${box.name}. Set a command that brings bots there, such as a home`);
    if (off() > 48) {
      try { await legs.walkFar({ x: Math.floor((min.x + max.x) / 2), y: null, z: Math.floor((min.z + max.z) / 2) }, { range: Math.ceil(Math.max(max.x - min.x, max.z - min.z) / 2) + 6 }); }
      catch (e) { run.rethrow(e); if (off() > 48) return stranded(`couldn't walk to ${box.name}: ${e.message}. A command that brings bots there helps`); }
    }
    for (const kind of ["plain", "work"]) {
      const goal = Object.assign(Object.create(goals.Goal.prototype), { heuristic: n => distanceTo(box, n), isEnd: n => distanceTo(box, n) <= 1, hasChanged: () => false, isValid: () => true });
      try { await legs.walk(goal, { kind, ms: 60000 + Math.round(off() * 2000), think: 6000 }); } catch (e) { run.rethrow(e); }
      if (within(bot.entity.position)) { arrived = true; wayTries = 0; return true; }
    }
    return stranded(o.nearBase(bot.entity.position) ? `there is no way to walk to ${box.name}, and near home it digs nothing outside the box. Make a way to one of its sides` : `found no way to ${box.name}`);
  }
  async function stranded(why) {
    wayTries++; if (Date.now() - saidWay > 5 * 60000) { saidWay = Date.now(); say(why, "alert"); }
    setStatus("waiting", why); await o.asWait(() => run.pause(Math.min(60000, 10000 * wayTries))); return false;
  }

  // Where the stairs start: at the side of the box where the ground is as high as its top.
  function decideStairs() {
    if (site.stairs) return true;
    if (box.stairs) { site.decideStairs(box.stairs); return true; }
    const high = max.y - min.y + 1; let shut = 0, known = 0, best = null; const me = bot.entity.position;
    for (const q of site.patches) { const x = (q.x0 + q.x1) >> 1, z = (q.z0 + q.z1) >> 1, b = terrain.at(new Vec3(x, max.y + 1, z)); if (b) { known++; if (rock(b)) shut++; } }
    if (!known) return false;
    const room = shut * 2 > known;           // a room under rock, not a pit
    const teleports = cfg.homeMethod === "command" && !!cfg.homeCommand;
    if (!room && !site.ring.length && high > 1 && !teleports) return { over: `${box.name} is one block wide, so no stairs fit in, and without a home command the bot couldn't get out again` };
    // Ways in from the side, lowest first: a room under rock has no other.
    const doors = []; if (room) for (const [i, [x, z]] of site.ring.entries()) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let y = min.y; y < max.y; y++) { const p = new Vec3(x + dx, y, z + dz); if (!site.inside(p) && terrain.standable(p)) doors.push({ i, y }); }
    const door = doors.sort((a, b) => a.y - b.y)[0], turn = site.ring.length;
    if (!turn || high < 2 || (door && door.y <= min.y + 1) || (room && !door && high < 5)) site.decideStairs({ none: true });
    else if (door) site.decideStairs({ from: ((door.i - (max.y - door.y)) % turn + turn) % turn });   // the step in front of that way in
    else {
      for (const [i, [x, z]] of site.ring.entries()) {
        let ground = 0; for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const p = new Vec3(x + dx, max.y + 1, z + dz); if (!site.inside(new Vec3(p.x, max.y, p.z)) && terrain.standable(p)) ground = 1; }
        const d = Math.hypot(x + 0.5 - me.x, z + 0.5 - me.z) - ground * 1000; if (!best || d < best.d) best = { d, i };
      }
      site.decideStairs({ from: best.i });
    }
    o.remember({ stairs: site.stairs });
    return true;
  }

  // ---- One round ----
  const byWay = list => { const me = bot.entity.position; return list.sort((a, b) => b.y - a.y || under(a, me) - under(b, me) || a.distanceTo(me) - b.distanceTo(me)); };
  async function work({ q, f, below = false }) {
    if (f.far && !f.dig.length && !f.fill.length) {   // that part of the world isn't loaded yet
      setStatus("travelling", `to its part of ${box.name}`);
      try { await legs.walk(new goals.GoalNearXZ((q.x0 + q.x1) >> 1, (q.z0 + q.z1) >> 1, 4), { ms: 60000 }); } catch (e) { run.rethrow(e); avoid.set(q.n, Date.now() + 20000); }
      return;
    }
    // Water and lava first, from the edge inwards: only where there is something to place against.
    const fills = f.fill.filter(x => against(x.p)).sort((a, b) => b.first - a.first || a.p.distanceTo(bot.entity.position) - b.p.distanceTo(bot.entity.position)).map(x => x.p);
    if (fills.length && filler()) {
      const p = fills.find(p => digger.inReach(p) && !inTheWay(p)) || fills[0]; o.aimAt(p);
      setStatus("working", `digging out ${box.name}: filling ${pretty(terrain.at(p)?.name || "a gap")}`);
      if (!(digger.inReach(p) && !inTheWay(p)) && !(await approach(p, true))) { if (site.failed(p)) { site.postponed.delete(keyOf(p)); site.leave(p); } return; }
      if (!(await fill(p)) && site.failed(p)) { site.postponed.delete(keyOf(p)); site.leave(p); }
      return;
    }
    if (f.dig.length) {
      const now = byWay(f.dig.filter(p => digger.inReach(p) && (!below || bot.entity.position.y < p.y + 0.3) && mayTake(p) && seen(p)))[0];
      if (now) { o.aimAt(now); return void await dig(now); }
      const p = byWay(f.dig)[0], next = f.dig.filter(x => x.y >= p.y - depth(q)).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[0]; o.aimAt(next);
      if (await approach(next, false, below)) return;
      // Close by and still no way: that one later. Far off, the whole patch can wait.
      if (between(bot.entity.position, next) < 7) site.failed(next); else { avoid.set(q.n, Date.now() + 20000); site.release(id); }
      return;
    }
    if (f.fill.length) {
      if (filler()) return void await stuckLiquid(f);
      if (Date.now() - saidBlocks > 5 * 60000) { saidBlocks = Date.now(); say(`it needs blocks to fill water, lava or stairs in ${box.name}: give it some cobblestone or dirt`, "alert"); }
      setStatus("waiting", "for cobblestone or dirt to fill with"); await o.asWait(() => run.pause(3000));
      if (site.idleFor() > 5 * STALE_MS) for (const x of f.fill) site.leave(x.p);
    }
  }
  // Nothing to place against anywhere, for a minute: then it stays, and what is beside it as well.
  async function stuckLiquid(f) { setStatus("waiting", "for the water or lava beside it to be filled"); if (site.idleFor() > STALE_MS) for (const x of f.fill) site.leave(x.p); await o.asWait(() => run.pause(1000)); }

  // "working", "waiting", "out" (nothing more to do for this bot) or "done" (the box is finished).
  // needsTool: a block nothing it carries can break.
  async function round() {
    if (!o.live()) return "out";
    if (site.phase === "done") return "done";
    if (site.phase === "stairs" && site.patches.some(q => { const h = site.holder(q); return h !== null && h !== id; })) return "out";
    if (!arrived || !within(bot.entity.position) && distanceTo(box, bot.entity.position) > 12) { arrived = false; if (!(await travel())) return "working"; if (!o.live()) return "out"; }
    const plan = decideStairs(); if (!plan) { await run.pause(500); return "working"; }
    if (plan.over) return plan;
    // Is there anything to do at all but stairs? If not, no missing steps are built for it.
    if (site.phase === "dig" && !site.building) {
      const found = await o.asWait(() => site.scan({ judge, isAir, inTurn: o.turnstile }));
      if (found === "busy") { await run.pause(300); return "working"; }
      if (!found) return await finishing();
    }
    if (site.phase === "stairs") {
      // Not under the feet of those who are still on their way out.
      if (site.idleFor() < 60000 && others().some(e => site.inside(e.position.floored()))) { site.claim(site.patches[0], id); setStatus("waiting", `until the others are out of ${box.name}`); await o.asWait(() => run.pause(1000)); return "waiting"; }
      for (const p of steps()) if (judge(p)?.act === "dig") { site.claim(site.patchAt(p), id); await work({ q: site.patchAt(p), f: { dig: [p], fill: [] }, below: true }); return "working"; }
    }
    const c = choose();
    if (c.more) { await run.pause(20); return "working"; }
    if (c.q) {
      await work(c); return "working";
    }
    if (site.dugDown()) return await finishing();
    if (c.needs) return { needsTool: c.needs };
    // All patches are taken, or wait for one beside them.
    if (c.waits && site.idleFor() > STALE_MS) { const f = survey(c.waits); if (!f.dig.length && !f.fill.length && f.later) leaveLiquids(c.waits); }
    if (site.idleFor() > 3 * STALE_MS && !site.patches.some(q => site.holder(q) !== null && site.holder(q) !== id)) { site.touch(); say(`it can't get to what is left of ${box.name}. It keeps trying`, "alert"); arrived = false; }
    setStatus("waiting", site.patches.some(q => site.holder(q) !== null && site.holder(q) !== id) ? `for its turn in ${box.name}: other bots are at work there` : `for a way to the rest of ${box.name}`); await o.asWait(() => run.pause(1500));
    return "waiting";
  }
  function leaveLiquids(q) {
    for (let y = Math.min(max.y, q.layer + 3); y >= q.layer; y--) for (let x = q.x0 - 1; x <= q.x1 + 1; x++) for (let z = q.z0 - 1; z <= q.z1 + 1; z++) { const p = new Vec3(x, y, z); if (site.inside(p) && LIQUID.test(terrain.at(p)?.name || "")) site.leave(p); }
    site.touch();
  }
  async function finishing() {
    setStatus("working", `looking over ${box.name}`);
    const r = await o.asWait(() => site.sweep({ judge, isAir, inTurn: o.turnstile }));
    if (r === "busy") { await o.asWait(() => run.pause(1000)); return "waiting"; }
    if (r === "again") return "working";
    if (r.unseen) {   // too far away to be loaded: go there and look
      const q = r.unseen; setStatus("travelling", `to look over the rest of ${box.name}`); site.looked(q);
      try { await legs.walk(new goals.GoalNearXZ((q.x0 + q.x1) >> 1, (q.z0 + q.z1) >> 1, 6), { ms: 60000 }); } catch (e) { run.rethrow(e); }
      return "working";
    }
    if (site.phase === "dig" && site.hasSteps() && box.takeStairs && o.allTeleport()) {
      // Nobody walks out of here afterwards. So first see that this bot's way home works.
      if (!o.base.landed && !o.landing()) { 
        if (site.tester && site.tester.id !== id && Date.now() - site.tester.at < 120000) { setStatus("waiting", `for the last look at ${box.name}`); await o.asWait(() => run.pause(2000)); return "waiting"; }
        if (homeSeen++ < 2) { site.tester = { id, at: Date.now() }; return { goHome: true }; }
        site.finish(); return "done";
      }
 site.takeStairs(); site.claim(site.patches[0], id); o.remember({ ending: true }); return "working"; }
    site.finish(); return "done";
  }
  function* steps() { for (let y = max.y - 1; y >= min.y; y--) { const [x, z] = site.ring[(site.stairs.from + max.y - 1 - y) % site.ring.length]; yield new Vec3(x, y, z); } }

  return {
    round, judge, within, inPit,
    // Another bot at work in here is closer to this drop: it gets it, unless it leaves it lying.
    theirs: (p, since) => Date.now() - since < 90000 && site.inside(p.floored()) && others().some(e => within(e.position) && between(e.position, p) < between(bot.entity.position, p)),
    leave: () => site.release(id), lost: () => { arrived = false; },
    // Where it may dig and place while walking: in the box, but not the stairs and what has to stay.
    // Outside only on the way there, and never near home.
    closed: p => site.inside(p) ? site.isStep(p) || judge(p)?.act === "stay" : arrived || o.nearBase(p)
  };
}
module.exports = { createDig, isFill };
