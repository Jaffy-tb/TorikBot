// Nether portals: finding a lit one, building one out of sight inside solid rock, lighting it and going through.
//
// It isn't built in the open. The bot stands in a tunnel, opens a gap two wide and three high in the
// rock in front of it, and swaps the ten blocks around that gap for obsidian. Everything is within
// reach from one spot, nothing has to be climbed, and no mob or ghast gets a look at it.
const { Vec3 } = require("vec3");
const { between } = require("./util");
const { HEADINGS, SIDES } = require("./terrain");

const OBSIDIAN = 10, LIGHTERS = ["flint_and_steel", "fire_charge"];
const FAR = 96;               // how far away a lit portal is worth the walk
const THROUGH_MS = 15000;     // standing in it: four seconds, and then the other world has to load

// Every place that matters, seen from the cell the bot stands in: the gap, and the frame around it.
function layout(from, [x, z], side) {
  const sx = -z * side, sz = x * side, at = (across, up) => from.offset(x + sx * across, up, z + sz * across);
  const inside = [at(0, 1), at(0, 0), at(0, 2), at(1, 1), at(1, 0), at(1, 2)];
  const frame = [at(0, -1), at(1, -1), at(-1, 0), at(-1, 1), at(-1, 2), at(2, 0), at(2, 1), at(2, 2), at(0, 3), at(1, 3)];
  return { from, inside, frame, foot: at(0, 0), floor: at(0, -1) };
}

function createPortal({ bot, run, legs, digger, terrain, handling, finder, goals, worldOf }) {
  const name = p => terrain.at(p)?.name || "", same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
  const held = names => bot.inventory.items().find(i => names.includes(i.name));
  const count = n => bot.inventory.items().reduce((sum, i) => sum + (i.name === n ? i.count : 0), 0);

  // Can the gap and its frame be made here without letting anything in or bringing anything down?
  function fits(plan) {
    const outer = p => SIDES.some(([x, y, z]) => { const n = p.offset(x, y, z); return terrain.isSolid(terrain.at(n)) && !plan.inside.some(i => same(i, n)); });
    const quiet = p => !terrain.isLoose(terrain.at(p.offset(0, 1, 0)));
    for (const p of plan.inside) { const b = terrain.at(p); if (!b || !quiet(p) || terrain.isLoose(b) || terrain.harmful(b) || terrain.isWater(b)) return false; if (!terrain.isOpen(b) && (!terrain.safeToOpen(b) || !legs.mayEdit(p))) return false; }
    for (const p of plan.frame) {
      const b = terrain.at(p); if (!b) return false; if (b.name === "obsidian") continue;
      if (!terrain.isSolid(b) || terrain.isLoose(b) || !quiet(p) || !terrain.safeToOpen(b) || !legs.mayEdit(p) || !legs.mayPlace(p) || !outer(p)) return false;
    }
    return true;
  }
  function spotHere(from) {
    for (const h of HEADINGS) for (const side of [1, -1]) { const plan = layout(from, h, side); if (fits(plan)) return plan; }
    return null;
  }

  async function open(p) {
    for (let i = 0; i < 4; i++) { const b = terrain.at(p); if (b && terrain.isOpen(b)) return true; if (!b || terrain.isLava(b) || terrain.isWater(b)) return false; const r = await digger.breakAt(p); if (r === "notool") throw Object.assign(new Error("no tool for the rock in the way"), { needsTool: b }); if (r === "failed") await run.pause(200); }
    return terrain.isOpen(terrain.at(p));
  }
  async function put(p, plan) {
    for (let i = 0; i < 3 && name(p) !== "obsidian"; i++) {
      const item = held(["obsidian"]); if (!item) return false;
      if (!(await run.race(handling.hold(item)))) { await run.pause(300); continue; }
      const side = SIDES.map(([x, y, z]) => new Vec3(x, y, z)).filter(d => { const n = p.plus(d); return terrain.isSolid(terrain.at(n)) && !plan.inside.some(c => same(c, n)); })
        // The face it can see best is the one across the gap from it.
        .sort((a, b) => between(p.plus(b), plan.from) - between(p.plus(a), plan.from))[0];
      if (!side) return false;
      try { await run.race(bot.placeBlock(terrain.at(p.plus(side)), side.scaled(-1))); } catch (e) { run.rethrow(e); await run.pause(300); }
    }
    return name(p) === "obsidian";
  }
  // Builds the frame, or goes on where it was broken off. True when all of it stands.
  async function build(plan) {
    if (!(await legs.centre(plan.from))) return false;
    for (const p of plan.inside) if (!(await open(p))) return false;
    for (const p of plan.frame) {
      if (name(p) === "obsidian") continue;
      run.check();
      if (!(await open(p)) || !(await put(p, plan))) return false;
    }
    return true;
  }
  const lit = p => name(p) === "nether_portal";
  // Sets fire to the floor of a frame. floor: the obsidian under the gap.
  async function light(floor) {
    for (let i = 0; i < 4 && !lit(floor.offset(0, 1, 0)); i++) {
      const item = held(LIGHTERS); if (!item) return false;
      if (!(await run.race(handling.hold(item)))) { await run.pause(300); continue; }
      try { await run.race(bot.activateBlock(terrain.at(floor), new Vec3(0, 1, 0))); } catch (e) { run.rethrow(e); }
      for (let w = 0; w < 10 && !lit(floor.offset(0, 1, 0)); w++) await run.pause(100);
    }
    return lit(floor.offset(0, 1, 0));
  }

  // The nearest lit portal, as the lowest place inside it with room to walk in; null without one.
  function find(max = FAR) {
    const id = bot.registry.blocksByName.nether_portal?.id; if (id === undefined || !bot.entity) return null;
    const opts = { matching: [id], point: bot.entity.position, maxDistance: max, count: 64 }, list = finder ? finder.findBlocks(bot, opts) : bot.findBlocks(opts);
    return list.filter(p => !lit(p.offset(0, -1, 0))).sort((a, b) => between(a, bot.entity.position) - between(b, bot.entity.position))[0] || null;
  }
  // Is there a frame here that went out? Its floor, or null.
  function dark(near) {
    const list = finder ? finder.findBlocks(bot, { matching: [bot.registry.blocksByName.obsidian.id], point: near, maxDistance: 6, count: 64 }) : [];
    const is = p => name(p) === "obsidian", gap = p => terrain.isOpen(terrain.at(p));
    for (const f of list) for (const [x, z] of [[1, 0], [0, 1]]) {
      const at = (a, u) => f.offset(x * a, u, z * a);
      if (is(at(1, 0)) && [0, 1].every(a => [1, 2, 3].every(u => gap(at(a, u))) && is(at(a, 4))) && [1, 2, 3].every(u => is(at(-1, u)) && is(at(2, u)))) return f;
    }
    return null;
  }

  // Out of the portal it stands in, so that no later step takes it back.
  async function stepOut() {
    const inIt = () => [-0.3, 0.3].some(x => [-0.3, 0.3].some(z => lit(bot.entity.position.offset(x, 0.1, z).floored())));
    for (let i = 0; i < 3 && inIt(); i++) {
      const me = bot.entity.position.floored(), side = [1, 2].flatMap(d => HEADINGS.map(([x, z]) => me.offset(x * d, 0, z * d))).find(c => terrain.standable(c) && !lit(c)); if (side) { await legs.push(side, () => !inIt(), { ms: 2000, jump: false }); continue; }
      // The rock is right in front of it: open that.
      for (const [x, z] of HEADINGS) { const c = me.offset(x, 0, z); if (lit(c) || !terrain.isSolid(terrain.at(c.offset(0, -1, 0))) || !(await open(c.offset(0, 1, 0))) || !(await open(c))) continue; break; }
    }
    return !inIt();
  }
  // Into the portal, and stand there until the world changes. True when it did.
  async function through(p) {
    const world = worldOf(), gone = () => worldOf() !== world, inIt = () => lit(bot.entity.position.floored());
    for (let i = 0; i < 3 && !gone(); i++) {
      if (!lit(p)) return false;
      // Just come out of one: that has to wear off first, and only does so outside.
      if (i && inIt()) { await stepOut(); await run.pause(1500); }
      if (between(bot.entity.position, p.offset(0.5, 0, 0.5)) > 1.8) { try { await legs.walk(new goals.GoalNear(p.x, p.y, p.z, 1), { ms: legs.timeFor(p), kind: "work" }); } catch (e) { run.rethrow(e); } }
      const middle = () => gone() || (inIt() && Math.hypot(p.x + 0.5 - bot.entity.position.x, p.z + 0.5 - bot.entity.position.z) < 0.3);
      if (between(bot.entity.position, p.offset(0.5, 0, 0.5)) > 4 || !(await legs.push(p, middle, { ms: 2500, jump: () => bot.entity.position.y < p.y - 0.4 })) && !inIt()) { await run.pause(500); continue; }
      for (const end = Date.now() + THROUGH_MS; Date.now() < end && !gone() && inIt();) await run.pause(200);
    }
    return gone();
  }

  return { layout, fits, spotHere, build, light, find, dark, through, stepOut, lit, count, held };
}
module.exports = { createPortal, layout, OBSIDIAN, LIGHTERS, FAR };
