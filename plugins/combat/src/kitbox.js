// Finished kits: a shulker box out of the Kits plugin's output chest is put on the floor,
// emptied, broken again and put away.
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const items = require("./items");
const { at, plainPos } = require("./text");
const { distSq } = require("./nearby");
const { print } = require("./hands");
const isBox = name => /(^|_)shulker_box$/.test(String(name || ""));
const ROUND = 12, UP = 3, SPOTS = 5, APART = 3;
const NO_FLOOR = /chest|barrel|shulker|anvil|table|furnace|smoker|hopper|slab|stairs|pane|leaves|farmland|door|_bed$|piston|spawner|vault|^sand$|red_sand|suspicious|gravel|powder|button|pressure_plate|dispenser|dropper|observer|crafter|loom|grindstone|stonecutter|lectern|composter|cauldron|brewing|beacon|bookshelf|jukebox|note_block|campfire|magma|ice$|carpet|glass|fence|wall|chain|lantern|slime|honey|tnt|sculk|scaffolding|cactus|bell|conduit|pot$|head$|skull|sign$|bars$|dragon_egg/;

// Things inside a shulker box item.
function contents(item) {
  const raw = items.component(item, "container");
  const list = Array.isArray(raw) ? raw : [raw?.contents, raw?.items, raw?.value].find(Array.isArray) || [];
  return list.filter(x => x && (x.itemCount ?? x.count ?? x.item?.count ?? 1) > 0).length;
}
const spotOf = s => s && [s.x, s.y, s.z].every(v => Number.isFinite(v)) ? new Vec3(Math.floor(s.x), Math.floor(s.y), Math.floor(s.z)) : null;

// Every place around the bot, the best first: near, and rather on the same floor.
let around = null;
function offsets() {
  if (around) return around;
  around = [];
  for (let x = -ROUND; x <= ROUND; x++) for (let z = -ROUND; z <= ROUND; z++) for (let y = -UP; y <= UP; y++) if (x || z) around.push([x, y, z, Math.hypot(x, z) + Math.abs(y) * 4]);
  return around.sort((a, b) => a[3] - b[3]);
}

function createKits(guard, claims) {
  const { bot, id, hold, saved, hands } = guard;
  const say = text => guard.log("info", `Gear: ${text}`);
  const chest = () => { if (guard.shared().storages?.idOf(guard.id) != null) return null; const c = saved.table("kits_config"); return c.output === "chest" ? spotOf(c.outputChest) : null; };
  const seen = () => saved.peek("combat_kits_seen");
  const mayHave = () => !!chest() && seen()?.kits !== 0;
  const go = () => ({ goals: guard.goals, walk: guard.walk, say, check: guard.check });
  const boxes = name => hands.carried().filter(i => name ? i.name === name : isBox(i.name));

  async function takeOne() {
    const trade = lib("trade");
    if (trade.inventory.emptyInventorySlots(bot) < 10) throw new Error("too full to unpack a kit");
    const mine = new Set(boxes().map(b => b.name));
    const r = await trade.chests.useChest(bot, chest(), { ...go(), label: "finished kits chest" }, async w => {
      const top = () => w.slots.slice(0, w.inventoryStart).filter(i => isBox(i?.name));
      if (!top().length) return null;
      // A box that looks like one the bot carries itself couldn't be told apart later.
      const pick = top().find(b => !mine.has(b.name));
      if (!pick) throw new Error("it already carries a box like the ones in the kits chest");
      const count = () => trade.inventory.countInWindow(w, pick.name);
      for (let i = 0; i < 3; i++) {
        guard.check();
        const slot = w.slots.findIndex((it, s) => s < w.inventoryStart && it?.name === pick.name);
        if (slot < 0) break;
        await bot.clickWindow(slot, 0, 1);
        await trade.inventory.sync(bot, w);
        if (count() > 0) return pick.name;
      }
      throw new Error("the server didn't hand over the kit (3 tries)");
    });
    return r.value || null;
  }

  // ---- where to put it ----
  function keepClear() {
    const kits = saved.table("kits_config"), out = [kits.packSpot, kits.anvil, kits.outputChest];
    try { out.push(guard.shared().anvil?.config?.()?.anvil); } catch {}
    for (const j of Object.values(saved.table("xpfarm_jobs"))) out.push(j?.spot, j?.grinder?.spot, j?.infestation?.spot);
    for (const [who, p] of claims) if (who !== id) out.push(p);
    return out.map(spotOf).filter(Boolean);
  }
  const free = b => !!b && b.boundingBox === "empty" && !/water|lava|fire|vine|web|powder_snow|rail|wire|carpet|torch|button|plate|string|tripwire|portal/.test(b.name);
  const solid = b => !!b && b.boundingBox === "block" && !NO_FLOOR.test(b.name) && (!Array.isArray(b.shapes) || (b.shapes.length === 1 && b.shapes[0][4] === 1 && b.shapes[0][0] === 0 && b.shapes[0][3] === 1));
  function floorSpots() {
    const me = bot.entity.position.floored(), clear = keepClear(), found = [], floors = new Map();
    const block = p => bot.blockAt(p);
    for (const [x, y, z] of offsets()) {
      const p = me.offset(x, y, z);
      if (found.some(f => f.distanceTo(p) < APART)) continue;
      if (!free(block(p)) || !free(block(p.offset(0, 1, 0)))) continue;
      const below = block(p.offset(0, -1, 0));
      if (!solid(below)) { if (below && below.boundingBox === "block") floors.set(below.name, (floors.get(below.name) || 0) + 1); continue; }
      if (clear.some(c => c.distanceTo(p) < 2)) continue;
      const beside = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => free(block(p.offset(dx, 0, dz))) && free(block(p.offset(dx, 1, dz))) && block(p.offset(dx, -1, dz))?.boundingBox === "block");
      if (!beside || occupied(p)) continue;
      found.push(p);
      if (found.length >= SPOTS) break;
    }
    const kinds = [...floors].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, k]) => `${k}x ${n}`).join(", ");
    return { found, why: `found no free floor within ${ROUND} blocks to put the kit down on${kinds ? ` (floor there: ${kinds})` : ""}` };
  }
  function occupied(p) {
    const middle = p.offset(0.5, 0.5, 0.5);
    for (const k in bot.entities) { const e = bot.entities[k]; if (e?.position && Math.abs(e.position.x - middle.x) < 1 && Math.abs(e.position.z - middle.z) < 1 && Math.abs(e.position.y - p.y) < 2) return true; }
    return false;
  }
  async function putDown(name, state, save) {
    const standing = b => isBox(b?.name);
    const place = async p => {
      claims.set(id, plainPos(p));
      try { await lib("anvil").placeItemAt(bot, p, { names: [name], isPlaced: standing, what: "kit box", ...go() }); }
      catch (e) { if (!standing(bot.blockAt(p))) throw e; }
      state.box = { x: p.x, y: p.y, z: p.z, name }; state.carry = null; save();
      return p;
    };
    try {
      const { found, why } = floorSpots(); let last = null;
      for (const p of found) { guard.check(); try { return await place(p); } catch (e) { guard.check(); last = e; } }
      const spare = spotOf(saved.table("kits_config").packSpot);
      if (spare) {
        // The Kits plugin packs there: wait until it's free and nobody is around.
        const calm = () => free(bot.blockAt(spare)) && ![...guard.people.around(24)].some(e => distSq(e.position, spare) < 25);
        if (distSq(spare, bot.entity.position) > 16 * 16) { try { await guard.walk(new guard.goals.GoalNear(spare.x, spare.y, spare.z, 4), "the kits packing spot", 60000); } catch (e) { guard.check(); last ||= e; } }
        for (let i = 0; i < 60 && !calm(); i++) { guard.check(); await guard.nap(1000); }
        if (calm()) { try { return await place(spare); } catch (e) { guard.check(); last = e; } }
      }
      throw new Error(found.length ? `couldn't put the kit down in ${found.length} places: ${last?.message}` : why);
    } finally { claims.delete(id); }
  }

  // ---- empty, break, put away ----
  // Resolves to { pieces, gear, left }.
  async function unpack(p) {
    const block = bot.blockAt(p);
    if (!isBox(block?.name)) throw Object.assign(new Error(`no shulker box at ${at(p)} any more`), { gone: true });
    const inv = lib("trade").inventory;
    await lib("hands").holdSafe(bot);
    const w = await lib("open").openChest(bot, p, { goals: guard.goals, walk: guard.walk, say, label: `kit box at ${at(p)}` });
    let pieces = 0, gear = 0, left = 0;
    try {
      const inside = () => w.slots.slice(0, w.inventoryStart).map((it, slot) => it && { it, slot }).filter(Boolean);
      const first = inside();
      gear = first.filter(({ it }) => items.kindOf(it.name)).length;
      for (let round = 0; round < 3 && inside().length; round++) {
        for (const { slot } of inside()) { guard.check(); await bot.clickWindow(slot, 0, 1); await lib.pace(bot, "click", 120); }
        await inv.sync(bot, w);
      }
      left = inside().length; pieces = first.length - left;
    } finally { inv.closeWin(bot, w); await lib.pace(bot, "window", 250); }
    say(`took ${pieces} pieces out of the kit`);
    return { pieces, gear, left };
  }
  async function breakUp(p, name) {
    if (bot.entity.position.distanceTo(p.offset(0.5, 0.5, 0.5)) > 4) await guard.walk(new guard.goals.GoalNear(p.x, p.y, p.z, 2), "the kit box", 60000);
    const had = boxes(name).length;
    for (let i = 0; i < 3 && isBox(bot.blockAt(p)?.name); i++) {
      guard.check();
      try { await guard.limited(bot.dig(bot.blockAt(p), true), 20000, "breaking the kit box"); } catch (e) { guard.check(); if (i === 2) throw new Error(`couldn't break the kit box at ${at(p)}: ${e.message}`); }
      await guard.nap(500);
    }
    if (isBox(bot.blockAt(p)?.name)) throw new Error(`couldn't break the kit box at ${at(p)}`);
    for (let i = 0; i < 20 && boxes(name).length <= had; i++) {
      guard.check();
      if (i % 4 === 1) {
        const lying = Object.values(bot.entities).filter(e => e?.name === "item" && e.position && distSq(e.position, p) < 64 && droppedName(e) !== undefined && (droppedName(e) === null || isBox(droppedName(e)))).sort((a, b) => distSq(a.position, p) - distSq(b.position, p))[0];
        const q = (lying?.position || p).floored();
        try { await guard.walk(new guard.goals.GoalBlock(q.x, q.y, q.z), "the box on the ground", 10000); } catch { guard.check(); }
      }
      await guard.nap(300);
    }
    return boxes(name).length > had;
  }
  const droppedName = e => { try { return e.getDroppedItem()?.name ?? null; } catch { return null; } };
  const sameBox = name => i => i.name === name;
  async function putBack(name) {
    const inv = lib("trade").inventory;
    await lib("trade").chests.useChest(bot, chest(), { ...go(), label: "finished kits chest" }, w => inv.putIntoChest(bot, w, sameBox(name), { check: guard.check }));
  }
  async function toDump(pick) {
    const chests = lib("trade").chests, db = guard.db, name = chests.dumpChestName(db);
    const r = await chests.depositNamed(bot, { pick, name, known: chests.namedSpots(db, name), probeRadius: 24, probeMax: 32, ...go() });
    if (r.left) throw new Error(`${r.left} items didn't go into the "${name}" chest${r.problems.length ? `: ${r.problems[r.problems.length - 1]}` : ""}`);
    return r.stored;
  }

  // One whole kit. state.box / state.carry say how far an earlier try came. Resolves to true
  // when gear came out of a box.
  async function use(state, save, problem) {
    if (!state.box) {
      let name = state.carry && boxes(state.carry).length ? state.carry : null;
      if (!name) {
        if (!mayHave()) return false;
        name = await takeOne();
        if (!name) return false;
        state.carry = name; save();
      }
      try { await putDown(name, state, save); }
      catch (e) {
        guard.check(); problem(e.message);
        await putBack(name); state.carry = null; save();
        return false;
      }
    }
    const p = new Vec3(state.box.x, state.box.y, state.box.z), name = state.box.name || bot.blockAt(p)?.name;
    if (name !== state.box.name) { state.box.name = name; save(); }
    if (distSq(p, bot.entity.position) > 24 * 24) await guard.walk(new guard.goals.GoalNear(p.x, p.y, p.z, 3), "the kit box", 90000);
    let got;
    try { got = await unpack(p); }
    catch (e) { if (e.gone && bot.blockAt(p)) { state.box = null; save(); } throw e; }
    const kept = await breakUp(p, name);
    state.box = null; save();
    if (!kept) problem(`the kit box broke but the bot didn't pick it up (${at(p)})`);
    await guard.armor.wearBest(guard.check);
    if (kept) {
      if (got.left && chest()) await putBack(name);
      else if (!got.left) { try { await toDump(i => i.name === name && !contents(i)); } catch (e) { guard.check(); problem(e.message); } }
    }
    if (got.gear) guard.tell("Got new gear from a finished kit", "info");
    return got.gear > 0;
  }

  // One loose sword (never a box) out of the kits chest, for the XP farm. Runs as its caller.
  async function finishedSword({ better = () => true, walk, say: tellCaller = say, check = () => {} } = {}) {
    const p = chest(), last = seen();
    if (!p || !bot.entity) return false;
    if (last && !(last.swords || []).some(s => better(s))) return false;
    const trade = lib("trade"), rate = i => items.swordFacts(i, bot.registry);
    const r = await trade.chests.useChest(bot, p, { goals: guard.goals, walk: walk || lib("hands").walker(bot), say: tellCaller, label: "finished kits chest" }, async w => {
      check();
      let best = -1;
      for (let s = 0; s < w.inventoryStart; s++) {
        const it = w.slots[s];
        if (items.kindOf(it?.name) !== "sword" || !better(rate(it))) continue;
        if (best < 0 || items.compare(items.byXp(rate(it)), items.byXp(rate(w.slots[best]))) > 0) best = s;
      }
      if (best < 0) return false;
      const want = print(w.slots[best]), have = () => trade.inventory.playerSlots(w).filter(s => print(w.slots[s]) === want).length, before = have();
      for (let i = 0; i < 3; i++) {
        check();
        if (print(w.slots[best]) !== want) break;
        await bot.clickWindow(best, 0, 1); await trade.inventory.sync(bot, w);
        if (have() > before) return true;
      }
      return have() > before;
    });
    return r.value === true;
  }
  return { use, chest, seen, mayHave, toDump, finishedSword, boxes };
}

// What a closed kits chest holds: { at, kits, swords }.
function countKits(content, registry) {
  const swords = content.filter(i => items.kindOf(i?.name) === "sword").map(i => { const f = items.swordFacts(i, registry); return { name: i.name, sharp: f.sharp, xp: f.xp, tier: f.tier }; });
  return { at: Date.now(), kits: content.filter(i => isBox(i?.name)).length, swords };
}
module.exports = { createKits, countKits, isBox, contents, spotOf };
