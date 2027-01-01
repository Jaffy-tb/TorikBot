// Obsidian from a lava lake with one bucket of water, for when none is lying about.
//
// The bot never lets water run over the lake: that carries it, and all it digs, out into the lava.
// It stands on the shore and digs two small pits behind itself instead. The water goes into the far
// one. Lava from the lake, put into the near one, touches the water and is obsidian at once; what
// that drops stays in the pit, right beside the bot. One bucket is enough for all of it.
const { between, keyOf } = require("./util");
const { HEADINGS } = require("./terrain");

const LOOK_AGAIN_MS = 8000, REACH = 64, ARM = 4.2, ENOUGH = 11;   // ENOUGH: lava blocks in reach that make a shore worth it

function createLavaPool({ bot, run, legs, digger, burrow, terrain, handling, finder, turnstile, log, progress = () => {} }) {
  const id = bot.registry.blocksByName.lava?.id, bad = new Set();
  let seen = { at: 0, from: null, spot: null }, begun = null;   // begun: where its water stands, when it was called away
  const at = p => terrain.at(p), open = p => { const b = at(p); return !!b && terrain.isOpen(b) && !terrain.isWater(b); }, solid = p => terrain.isSolid(at(p)), water = p => terrain.isWater(at(p)), name = p => at(p)?.name || "";
  const spring = p => { const b = at(p); return terrain.isLava(b) && Number(b.getProperties?.().level ?? b.metadata) === 0; };
  const count = () => bot.inventory.items().reduce((n, i) => n + (i.name === "obsidian" ? i.count : 0), 0);
  const held = n => bot.inventory.items().find(i => i.name === n);

  // Lava the bot can scoop up from there: nothing in between, and in reach of its arm.
  function lavaFrom(edge) {
    const eye = edge.offset(0.5, 1.55, 0.5), out = [];
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) for (const y of [-1, -2]) {
      const p = edge.offset(x, y, z), to = p.offset(0.5, 0.85, 0.5), far = eye.distanceTo(to); if (far > ARM || !spring(p) || (y === -2 && spring(p.offset(0, 1, 0)))) continue;
      let free = true; for (let d = 0.4; d < far - 0.3 && free; d += 0.3) { const c = eye.plus(to.minus(eye).scaled(d / far)).floored(); free = c.equals(p) || (!solid(c) && !spring(c)); }
      if (free) out.push({ p, far });
    }
    return out.sort((a, b) => a.far - b.far).map(o => o.p);
  }
  // A place to stand on level with the lake, with rock behind it for the two pits.
  function shoreAt(p) {
    if (!spring(p) || !open(p.offset(0, 1, 0))) return null;
    const room = c => !legs.forbidden(c) && legs.mayPlace(c) && [0, 1].every(y => { const n = c.offset(0, y, 0), b = at(n); return b && !terrain.isLoose(b) && !terrain.isLoose(at(n.offset(0, 1, 0))) && !terrain.isWater(b) && !terrain.isLava(b) && (terrain.isOpen(b) || (terrain.safeToOpen(b) && legs.mayEdit(n))); });
    const pit = c => { const b = at(c); return solid(c) && terrain.safeToOpen(b) && legs.mayEdit(c) && solid(c.offset(0, -1, 0)); };
    for (const [x, z] of HEADINGS) {
      const edge = p.offset(-x, 1, -z), stand = p.offset(-2 * x, 1, -2 * z); if (bad.has(keyOf(edge)) || !solid(edge.offset(0, -1, 0)) || !room(edge) || !room(stand)) continue;
      const near = stand.offset(0, -1, 0); if (!pit(near)) continue;
      for (const [i, k] of [[-x, -z], [z, x], [-z, -x]]) {
        const over = stand.offset(i, 0, k), far = over.offset(0, -1, 0); if (!room(over) || !pit(far)) continue;
        if (![...HEADINGS.map(([a, b]) => near.offset(a, 0, b)), ...HEADINGS.map(([a, b]) => far.offset(a, 0, b))].every(solid)) continue;   // the water must not get out
        if (lavaFrom(edge).length >= ENOUGH) return { edge, stand, over, near, far };
      }
    }
    return null;
  }
  // The nearest one, remembered for a moment.
  async function find() {
    const me = bot.entity.position; if (begun && between(begun.edge, me) < 24 && water(begun.far)) return begun;
    if (seen.from && between(seen.from, me) < 8 && Date.now() - seen.at < LOOK_AGAIN_MS && !(seen.spot && bad.has(keyOf(seen.spot.edge)))) return seen.spot;
    let spot = null;
    await turnstile(() => {
      if (!bot.entity) return;
      const o = { matching: [id], point: me.clone(), maxDistance: REACH, count: 1500, budgetMs: 40 }, until = Date.now() + 60;
      for (const p of finder ? finder.findBlocks(bot, o) : bot.findBlocks(o)) if ((spot = shoreAt(p)) || Date.now() > until) break;
    });
    seen = { at: Date.now(), from: me.clone(), spot }; return spot;
  }

  // Uses a bucket on a point, until the bot holds what it should turn into.
  async function use(from, into, point) {
    for (let i = 0; i < 4 && held(from) && !held(into); i++) {
      if (!(await run.race(handling.hold(held(from))))) { await run.pause(200); continue; }
      await run.race(bot.lookAt(point, true)); await run.pause(100);
      bot.activateItem(); for (let w = 0; w < 10 && !held(into); w++) await run.pause(60);
    }
    return !!held(into);
  }
  const off = c => Math.hypot(c.x + 0.5 - bot.entity.position.x, c.z + 0.5 - bot.entity.position.z);
  const clear = async c => open(c) || (/^(mined|gone)$/.test(await digger.breakAt(c)) && !solid(c));
  const bottom = p => p.offset(0.5, 0.02, 0.5);

  // Goes to the shore and makes obsidian there until it carries `need`. True when it got any.
  async function work(s, need) {
    const had = count(), give = why => { bad.add(keyOf(s.edge)); begun = null; log("info", `obsidian from lava: ${why}`); return count() > had; };
    const there = () => burrow.footing().equals(s.edge);
    if (!there()) {
      const r = await burrow.go({ left: c => Math.abs(c.x - s.edge.x) + Math.abs(c.z - s.edge.z) + Math.abs(c.y - s.edge.y) * 1.05, done: there }, { maxSteps: 200 });
      if (r !== "done") return give("no safe way to the shore");
    }
    if (!(await legs.centre(s.edge))) return give("no room to stand on the shore");
    for (const c of [s.stand.offset(0, 1, 0), s.stand, s.over.offset(0, 1, 0), s.over]) if (!(await clear(c))) return give("the shore can't be cleared");
    if (!water(s.far)) {
      for (const c of [s.near, s.far]) if (!(await clear(c))) return give("the pits can't be dug");
      if (!held("water_bucket") || !(await use("water_bucket", "bucket", bottom(s.far))) || !water(s.far)) return give("the water couldn't be poured");
    }
    begun = s;
    for (let failed = 0; count() < need && failed < 4;) {
      run.check(); progress();
      if (off(s.edge) > 0.35 && !(await legs.centre(s.edge))) return give("it was pushed off the shore");
      if (name(s.near) !== "obsidian") {
        if (!held("lava_bucket")) { const from = lavaFrom(s.edge)[0]; if (!from) break; if (!(await use("bucket", "lava_bucket", from.offset(0.5, 0.85, 0.5)))) { failed++; continue; } }
        if (!(await use("lava_bucket", "bucket", bottom(s.near)))) { failed++; continue; }
        for (let i = 0; i < 10 && name(s.near) !== "obsidian"; i++) await run.pause(100);
        if (name(s.near) !== "obsidian") { failed++; continue; }
      }
      const before = count(); if (await digger.breakAt(s.near) !== "mined") { failed++; await run.pause(200); continue; }
      for (let i = 0; i < 30 && count() <= before; i++) await run.pause(100);
      if (count() > before) { failed = 0; continue; }
      failed++;
    }
    // The water comes along: to the next shore, or for a fire.
    await use("bucket", "water_bucket", s.far.offset(0.5, 0.8, 0.5));
    bad.add(keyOf(s.edge)); begun = null; seen.at = 0;
    return count() > had;
  }
  return { find, work, ready: () => id !== undefined && (!!held("water_bucket") || (!!begun && between(begun.edge, bot.entity.position) < 24 && water(begun.far))), shoreAt };
}
module.exports = { createLavaPool };
