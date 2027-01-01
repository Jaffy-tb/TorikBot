// To the Nether and back, for what is only found there.
//
// Ways in, the easiest first: a command the server has for it, a lit portal the bot can see or knows
// of, and only then a portal of its own. For that it needs ten obsidian and something to light it
// with. It takes them along from storage; obsidian that isn't there it goes and gets first. The
// portal is never built near a base: the bot teleports away (or walks, where it can't) before that.
//
// Every step can be broken off and picked up again: travel() looks at how things stand each time.
const { JobOver, between, across, ask } = require("./util");
const { createPortal, OBSIDIAN, LIGHTERS, FAR } = require("./portal");
const { createLavaPool } = require("./lava-pool");
const { HEADINGS } = require("./terrain");
const catalog = require("./catalog");

const NETHER = "the_nether", MINUTE = 60000;
const KNOWN = 400;            // a portal it remembers is worth a walk of this many blocks. On the way back any is
const DEEP = 8;               // so many blocks below the surface a portal is built
const GOLD = /^golden_(helmet|chestplate|leggings|boots)$/;

function createNether(o) {
  const { bot, id, run, cfg, lib, legs, burrow, digger, terrain, handling, tools, trips, base, goals, turnstile, memory, store, say, log, setStatus } = o;
  const worldOf = () => String(bot.game?.dimension || "").replace("minecraft:", "") || "overworld", here = () => worldOf() === NETHER;
  const usable = cmd => !!cmd && !ask(() => lib.teleport.missing(bot, cmd), false);
  const portal = createPortal({ bot, run, legs, digger, terrain, handling, finder: lib.finder, goals, worldOf });
  const pool = createLavaPool({ bot, run, legs, digger, burrow, terrain, handling, finder: lib.finder, turnstile, log, progress: o.progress });
  const m = memory.nether ||= { out: null, site: null, noCommand: 0, badGates: [], sites: 0, rtpLeaves: false, off: null };
  const have = portal.count, lighter = () => !!portal.held(LIGHTERS), kit = () => have("obsidian") >= OBSIDIAN && lighter();
  const home = () => cfg.wayHome && usable(cfg.wayHome) ? cfg.wayHome : null;

  // ---- What it takes ----
  // Flint and steel out of what it carries. It fits into the bot's own crafting grid.
  async function craftLighter() {
    if (lighter() || !have("flint") || !have("iron_ingot")) return lighter();
    const item = bot.registry.itemsByName.flint_and_steel, recipe = item && ask(() => bot.recipesFor(item.id, null, 1, null), [])?.[0]; if (!recipe) return false;
    try { await run.race(bot.craft(recipe, 1, null)); await run.pause(300); } catch (e) { run.rethrow(e); log("info", `flint and steel: ${e.message}`); }
    return lighter();
  }
  // At home: what storage has for the trip. Obsidian it doesn't have is collected out there.
  async function pack() {
    if (here() || way()) return;
    setStatus("at home", "taking along what a portal takes");
    if (!lighter()) {
      for (const n of LIGHTERS) if (!lighter()) await base.take(n, 1);
      if (!lighter() && await base.take("flint", 1) && await base.take("iron_ingot", 1)) await craftLighter();
    }
    if (have("obsidian") < OBSIDIAN) await base.take("obsidian", OBSIDIAN - have("obsidian"));
    if (have("obsidian") < OBSIDIAN) {
      if (!have("water_bucket")) await base.take("water_bucket", 1);
      await base.restockTools(catalog.resolve(bot.registry, ["obsidian"]));
    }
    // Piglins leave whoever wears gold alone. Combat puts it on over there.
    if (!golden()) for (const n of ["golden_boots", "golden_helmet"]) if (!golden() && await base.take(n, 1)) break;
  }
  const golden = () => [5, 6, 7, 8].some(s => GOLD.test(bot.inventory.slots[s]?.name || "")) || bot.inventory.items().some(i => GOLD.test(i.name));
  // Combat's Auto Armor does this too, but it may be switched off.
  const PLACES = { boots: ["feet", 8], helmet: ["head", 5], leggings: ["legs", 7], chestplate: ["torso", 6] }, stuck = i => !!i && ask(() => lib.enchants?.of(bot, i) || [], []).some(e => e.name === "binding_curse");
  async function wearGold() {
    if ([5, 6, 7, 8].some(s => GOLD.test(bot.inventory.slots[s]?.name || ""))) return;
    for (const [kind, [place, slot]] of Object.entries(PLACES)) {
      const item = bot.inventory.items().find(i => i.name === `golden_${kind}` && !stuck(i)), worn = bot.inventory.slots[slot]; if (!item || stuck(worn) || worn?.name === "elytra") continue;
      try { await run.race(bot.equip(item, place)); m.off = worn ? { kind, name: worn.name } : null; return; } catch (e) { run.rethrow(e); }
    }
  }
  // Back in the overworld: on with what the gold took the place of.
  async function dress() {
    const off = m.off; m.off = null; if (!off || !GOLD.test(bot.inventory.slots[PLACES[off.kind][1]]?.name || "")) return;
    const item = bot.inventory.items().find(i => i.name === off.name && !stuck(i)); if (!item) return;
    try { await run.race(bot.equip(item, PLACES[off.kind][0])); } catch (e) { run.rethrow(e); }
  }
  // What stays with the bot for as long as it still has to go there.
  const KEEP = ["obsidian", "flint_and_steel", "fire_charge", "flint", "iron_ingot", "water_bucket", "bucket", "lava_bucket", "golden_boots", "golden_helmet"];
  // ---- Ways that are there already ----
  const byCommand = () => usable(cfg.netherCommand) && m.noCommand < Date.now();
  const bad = p => m.badGates.some(b => b.until > Date.now() && b.world === worldOf() && between(b, p) < 6);
  function gate() {
    const seen = portal.find(FAR); if (seen && !bad(seen)) return seen;
    const me = bot.entity.position;
    return store.portals(worldOf()).filter(p => (here() || across(p, me) <= KNOWN) && !bad(p)).sort((a, b) => between(a, me) - between(b, me)).map(p => bot.entity.position.clone().set(p.x, p.y, p.z))[0] || null;
  }
  const way = () => byCommand() || !!gate();
  async function enter(p) {
    const from = worldOf(), start = bot.entity.position.clone(); setStatus("travelling", from === NETHER ? "back through the portal" : "to the Nether through a portal");
    if (between(p, bot.entity.position) > 6) try { await legs.walkFar(p, { range: 3, kind: base.nearHome() ? "plain" : "work" }); } catch (e) { run.rethrow(e); }
    // Not there yet: it is as good as before, and the rest of the way comes with the next try.
    if (between(p, bot.entity.position) > 16 && !portal.find(8)) { if (between(start, bot.entity.position) < 8) m.badGates.push({ x: p.x, y: p.y, z: p.z, world: from, until: Date.now() + (here() ? 3 : 20) * MINUTE }); return false; }
    const there = portal.find(8), floor = there ? null : portal.dark(p);
    if (floor && await relight(floor)) return enterAt(portal.find(8) || p, from);
    return enterAt(there || p, from);
  }
  const relight = async floor => { if (between(floor, bot.entity.position) > 3.5) try { await legs.walk(new goals.GoalNear(floor.x, floor.y + 1, floor.z, 1), { ms: 20000, kind: "work" }); } catch (e) { run.rethrow(e); } return portal.light(floor); };
  async function enterAt(p, from) {
    if (!here()) store.setOver(id, true);   // before it goes: it may be called away the moment it arrives. The next step of the job clears it when it didn't get there
    if (p && await portal.through(p)) {
      store.addPortal({ world: from, x: p.x, y: p.y, z: p.z }); m.site = null; await arrived();
      if (!here() || await ashore() || !usable(cfg.rtpCommand)) return true;
      // On a ledge in mid-air or over lava there is nothing to dig, and nowhere to go. Another portal comes out somewhere else.
      log("info", "that portal comes out in the open, with no way to solid ground; trying another place");
      m.badGates.push({ x: p.x, y: p.y, z: p.z, world: from, until: Date.now() + 60 * MINUTE }); m.site = null; m.out = null;
      if (await trips.random() && !here()) { const q = bot.entity.position; m.out = { x: q.x, y: q.y, z: q.z, world: worldOf() }; }
      return here();
    }
    if (p) { m.badGates.push({ x: p.x, y: p.y, z: p.z, world: from, until: Date.now() + 20 * MINUTE }); if (!portal.find(8)) store.dropPortal(from, p); log("info", "that portal didn't take the bot anywhere"); }
    return false;
  }
  async function arrived() {
    await trips.settle(); await run.pause(1000);
    const p = portal.find(16); if (p) { store.addPortal({ world: worldOf(), x: p.x, y: p.y, z: p.z }); await portal.stepOut(); }
    if (here()) { store.setOver(id, true); await wearGold(); say("is in the Nether", "info"); }
  }

  // Off the ledge a portal may stand on, to ground that goes on below. True when it is there.
  const firm = q => terrain.standable(q) && !legs.forbidden(q) && [2, 3, 4].every(d => terrain.isSolid(terrain.at(q.offset(0, -d, 0)))) && HEADINGS.filter(([x, z]) => terrain.isSolid(terrain.at(q.offset(x, -2, z)))).length >= 3;
  async function ashore() {
    const f = burrow.footing(); if (firm(f) || roofed()) return true;
    const spots = [];
    for (let r = 1; r <= 24 && spots.length < 3; r++) for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z += Math.abs(x) === r ? 1 : 2 * r) for (let y = 6; y >= -16; y--) { const q = f.offset(x, y, z); if (firm(q)) { spots.push(q); break; } }
    if (spots.length) setStatus("travelling", "to solid ground");
    for (const q of spots.sort((a, b) => between(a, f) - between(b, f)).slice(0, 3)) {
      try { await legs.walk(new goals.GoalNear(q.x, q.y, q.z, 1), { ms: 30000, think: 3000, kind: "work" }); } catch (e) { run.rethrow(e); }
      if (firm(burrow.footing()) || between(burrow.footing(), q) <= 1.5) return true;
    }
    return false;
  }

  // ---- Its own portal ----
  // Away from the base first, by random teleport, or on foot where there is none.
  async function away() {
    if (m.out && m.out.world === worldOf() && between(m.out, bot.entity.position) < 600 && !base.nearHome()) return true;
    const out = () => { const p = bot.entity.position; m.out = { x: p.x, y: p.y, z: p.z, world: worldOf() }; m.site = null; return true; };
    if (usable(cfg.rtpCommand)) { setStatus("travelling", cfg.rtpCommand); if (await trips.random()) return here() || (worldOf() === "overworld" && !base.nearHome() && out()); }
    if (usable(cfg.rtpCommand)) return false;   // it's there, but not now
    if (worldOf() !== "overworld") return false;
    if (!base.nearHome()) return out();
    setStatus("travelling", "walking away from the base, to build a portal");
    const start = bot.entity.position.clone();
    for (let i = 0; i < 12 && base.nearHome(); i++) {
      const [x, z] = HEADINGS[(m.heading ??= Math.floor(Math.random() * 4)) % 4], me = bot.entity.position;
      try { await legs.walk(new goals.GoalNearXZ(Math.floor(me.x + x * 32), Math.floor(me.z + z * 32), 6), { ms: 60000, think: 3000 }); } catch (e) { run.rethrow(e); if (between(me, bot.entity.position) < 8) m.heading++; }
    }
    if (base.nearHome()) { log("info", `couldn't walk away from the base (${Math.round(across(start, bot.entity.position))} blocks)`); return false; }
    return out();
  }
  async function build() {
    setStatus("travelling", "building a portal");
    const site = m.site;
    if (site && site.plan.frame.every(p => terrain.at(p)) && between(site.plan.from, bot.entity.position) < 40) {
      if (!burrow.footing().equals(site.plan.from)) try { await legs.walk(new goals.GoalBlock(site.plan.from.x, site.plan.from.y, site.plan.from.z), { ms: 30000 }); } catch (e) { run.rethrow(e); m.site = null; return false; }
    } else m.site = null;
    if (!m.site) {
      if (terrain.waterShare() >= 0.6 && burrow.footing().y > 50) { m.out = null; return false; }
      // Down into the rock, and on through it until there is a good spot. Where lava or caves are all around, up a few levels.
      const top = burrow.footing().y, floor = (bot.game?.minY ?? 0) + 8;
      for (let i = 0, blocked = 0; i < 30 && blocked < 8; i++) {
        const y = burrow.footing().y, deep = roofed(), plan = deep && portal.spotHere(burrow.footing()); if (plan) { m.site = { plan, tries: 0 }; break; }
        const way = HEADINGS[(m.dig ??= Math.floor(Math.random() * 4)) % 4], found = () => roofed() && !!portal.spotHere(burrow.footing());
        const r = !deep ? await burrow.toLevel(Math.max(Math.min(top, y) - DEEP, floor), way, { onStep: found }) : i % 5 === 4 ? await burrow.toLevel(y + DEEP, way, { onStep: found, maxSteps: 40 }) : await burrow.along(way, 3, { onStep: found });
        if (r === "blocked") { blocked++; m.dig++; }
      }
      if (!m.site) { log("info", `no solid rock for a portal here: ${burrow.surroundings()}`); if (++m.sites % 2 === 0) m.out = null; return false; }
    }
    const { plan } = m.site; m.site.tries++;
    if (!(await portal.build(plan))) { log("info", `the portal isn't finished (${plan.frame.filter(p => terrain.at(p)?.name === "obsidian").length} of ${OBSIDIAN} blocks stand)`); if (m.site.tries >= 3) { m.site = null; m.out = null; } return false; }
    if (!(await portal.light(plan.floor))) { log("info", "the portal couldn't be lit"); if (m.site.tries >= 3) { m.site = null; m.out = null; } return false; }
    say("built a portal", "info");
    return enterAt(portal.find(8), worldOf());
  }
  // Rock overhead, so nothing walks in from the surface.
  // Its own shaft is open above it, so the columns beside it count.
  const roofed = () => { const f = burrow.footing(); return HEADINGS.filter(([x, z]) => { let n = 0; for (let y = 3; y < 12; y++) if (terrain.isSolid(terrain.at(f.offset(x, y, z)))) n++; return n >= 4; }).length >= 3; };

  // One go at getting there. "there", "obsidian" (that has to be collected first), or null: try again in a while.
  async function travel() {
    if (here()) return "there";
    if (byCommand()) {
      setStatus("travelling", cfg.netherCommand); store.setOver(id, true);
      for (let i = 0; i < 2 && !here(); i++) await trips.still(cfg.netherCommand, (cfg.teleportWaitSeconds + 15) * 1000);
      run.check();   // called away in the middle of it says nothing about the command
      if (here()) { await arrived(); return "there"; }
      m.noCommand = Date.now() + 30 * MINUTE; say(`${cfg.netherCommand} didn't bring it to the Nether; it takes a portal now`, "alert");
    }
    let p = gate();
    if (p) { if (await enter(p)) return "there"; if (gate()) return null; }
    // Everything else needs a lighter, so that is asked for before it goes anywhere.
    if (!lighter() && !(await craftLighter())) throw new JobOver("it needs a flint and steel to light a portal to the Nether");
    if (have("obsidian") < OBSIDIAN && !built() && !tools.canWork(catalog.resolve(bot.registry, ["obsidian"]))) throw new JobOver(`it needs a diamond pickaxe to get obsidian for a portal (it has ${have("obsidian")} of ${OBSIDIAN})`);
    if (!(await away())) return null;
    if (here()) { await arrived(); return "there"; }
    if ((p = gate())) { log("info", "there is a lit portal here already"); if (await enter(p)) return "there"; }
    if (!kit() && !built()) return "obsidian";
    return await build() ? "there" : null;
  }
  const built = () => !!m.site && between(m.site.plan.from, bot.entity.position) < 40 && have("obsidian") + m.site.plan.frame.filter(p => terrain.at(p)?.name === "obsidian").length >= OBSIDIAN && lighter();

  // ---- And back ----
  // Out of the Nether. Close to the portal it walks; else a command is quicker. True when it is out.
  async function leave({ homeward = false } = {}) {
    if (!here()) return true;
    const near = p => p && between(p, bot.entity.position) <= 64;
    setStatus("travelling", "leaving the Nether");
    const walk = async () => { const p = gate(); return !!p && await enter(p) && !here(); };
    const command = async cmd => { if (!usable(cmd)) return false; await trips.still(cmd, (cfg.teleportWaitSeconds + 15) * 1000); run.check(); await trips.settle(); return !here(); };
    if (homeward && home() && await command(home())) return true;
    // A random teleport may stay in this world, and then the portal is out of reach. Without a way home that is no gamble to take.
    if ((near(gate()) || (!home() && !m.rtpLeaves)) && await walk()) return true;
    if (usable(cfg.rtpCommand) && (home() || m.rtpLeaves || !gate())) { m.rtpLeaves = await trips.random() && !here(); if (!here()) return true; }
    if (await walk()) return true;
    for (const cmd of [home(), "/spawn"]) if (cmd && await command(cmd)) return true;
    if (!gate() && kit() && await build() && !here()) return true;   // a new one, with what it still has
    if (!m.lost || Date.now() - m.lost > 5 * MINUTE) { m.lost = Date.now(); say("can't find a way out of the Nether; trying again", "alert"); }
    return false;
  }

  return {
    KEEP, canHome: () => !!home(), here, worldOf, travel, leave, dress, pack, way, kit, pool, wearsGold: () => [5, 6, 7, 8].some(s => GOLD.test(bot.inventory.slots[s]?.name || "")),
    enough: () => have("obsidian") >= OBSIDIAN, OBSIDIAN,
    gone() { m.out = null; m.site = null; }, landed() { const p = bot.entity.position; m.out = { x: p.x, y: p.y, z: p.z, world: worldOf() }; }
  };
}
module.exports = { createNether, NETHER };
